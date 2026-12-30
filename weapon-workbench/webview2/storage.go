package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const (
	mib             = 1024 * 1024
	chunkSize       = 512 * 1024
	maxAsset        = 128 * mib
	maxProject      = 8 * mib
	maxExport       = 264 * mib
	maxMaster       = 512 * mib
	maxNIF          = 32 * mib
	projectFilename = "gunkit-project.json"
)

var (
	modID        = regexp.MustCompile(`^[a-z0-9-]{3,40}$`)
	reservedName = regexp.MustCompile(`^(con|prn|aux|nul|com[1-9]|lpt[1-9])$`)
	assetID      = regexp.MustCompile(`^[a-f0-9]{64}$`)
	exportName   = regexp.MustCompile(`(?i)^[^/\\:*?"<>|\x00-\x1f]+\.(zip|nif)$`)
	drivePath    = regexp.MustCompile(`(?i)^[a-z]:[/\\]`)
)

type dialogs interface {
	folder(title string) (string, error)
	open(title, kind, pattern string) (string, error)
	save(title, name, kind, pattern string) (string, error)
}

type gameSource struct {
	Master string `json:"master"`
	Folder bool   `json:"folder"`
}
type gameFile struct {
	Key      string `json:"key"`
	Size     int64  `json:"size"`
	Name     string `json:"name"`
	Relative string `json:"relative,omitempty"`
}
type gameFiles struct {
	Master    *gameFile            `json:"master"`
	Archives  map[string]*gameFile `json:"archives"`
	Directory string               `json:"directory,omitempty"`
}

type diskWrite struct {
	file          *os.File
	size, written int64
	digest        hash.Hash
	destination   string
}

type storage struct {
	dialogs                           dialogs
	project, pendingSave, pendingOpen string
	pendingManifest                   string
	libraryPath                       string
	library                           projectLibrary
	assetWrite, exportWrite           *diskWrite
	verifiedAssetFolder               string
	verifiedAssets                    map[string]os.FileInfo
	readFile                          *os.File
	readRemaining                     int64
	extractionFolder                  string
	game                              map[string]string
	gameRoots                         map[string]string
}

func (s *storage) close() {
	if s.readFile != nil {
		_ = s.readFile.Close()
	}
	s.assetWrite.discard()
	s.exportWrite.discard()
}

func newWrite(folder string, size int64) (*diskWrite, error) {
	temp, err := os.CreateTemp(folder, ".gunkit-*.tmp")
	if err != nil {
		return nil, err
	}
	return &diskWrite{file: temp, size: size, digest: sha256.New()}, nil
}

func (w *diskWrite) discard() {
	if w == nil {
		return
	}
	_ = w.file.Close()
	_ = os.Remove(w.file.Name())
}

func (w *diskWrite) append(data []byte) error {
	if w == nil || len(data) > chunkSize || w.written+int64(len(data)) > w.size {
		return errors.New("invalid GunKit file transfer")
	}
	count, err := w.file.Write(data)
	if err != nil {
		return err
	}
	_, _ = w.digest.Write(data)
	w.written += int64(count)
	return nil
}

func (w *diskWrite) complete() error {
	if w == nil || w.written != w.size {
		return errors.New("the GunKit file transfer is incomplete")
	}
	return w.file.Close()
}

func writeAtomic(name string, data []byte) error {
	w, err := newWrite(filepath.Dir(name), int64(len(data)))
	if err != nil {
		return err
	}
	defer w.discard()
	if _, err = w.file.Write(data); err != nil {
		return err
	}
	w.written = int64(len(data))
	if err = w.complete(); err != nil {
		return err
	}
	return os.Rename(w.file.Name(), name)
}

const maxLanguageSettings = mib

func (s *storage) loadLanguages() (string, error) {
	if s.libraryPath == "" {
		return "", nil
	}
	path := filepath.Join(filepath.Dir(s.libraryPath), "languages.json")
	file, _, err := regularFile(path, maxLanguageSettings)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxLanguageSettings+1))
	if len(data) > maxLanguageSettings {
		return "", errors.New("invalid GunKit language settings")
	}
	return string(data), err
}

func (s *storage) saveLanguages(data string) error {
	if s.libraryPath == "" || len(data) > maxLanguageSettings || !json.Valid([]byte(data)) {
		return errors.New("invalid GunKit language settings")
	}
	folder := filepath.Dir(s.libraryPath)
	if err := os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	return writeAtomic(filepath.Join(folder, "languages.json"), []byte(data))
}

func localPath(path string) bool {
	return filepath.IsAbs(path) && (runtime.GOOS != "windows" || drivePath.MatchString(path))
}

func inside(root, candidate string) bool {
	relative, err := filepath.Rel(root, candidate)
	return err == nil && relative != "." && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func projectAssets(project string, create bool) (string, error) {
	root, err := filepath.EvalSymlinks(filepath.Dir(project))
	if err != nil {
		return "", err
	}
	assets := filepath.Join(root, "assets")
	if create {
		if err = os.Mkdir(assets, 0700); err != nil && !os.IsExist(err) {
			return "", err
		}
	}
	real, err := filepath.EvalSymlinks(assets)
	if err != nil {
		return "", err
	}
	if !strings.EqualFold(assets, real) {
		return "", errors.New("the project assets folder must be inside the project")
	}
	return assets, nil
}

func regularFile(path string, limit int64) (*os.File, int64, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, 0, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, 0, errors.New("file is not regular or exceeds the allowed size")
	}
	file, err := os.Open(path)
	return file, info.Size(), err
}

func (s *storage) beginSave(name string) (bool, error) {
	if s.project != "" {
		s.pendingSave = s.project
		return true, nil
	}
	return s.beginNewSave(name, "Choose where to create the GunKit project folder")
}

func (s *storage) beginSaveAs(name string) (bool, error) {
	return s.beginNewSave(name, "Choose where to save a copy of the GunKit project")
}

func (s *storage) beginNewSave(name, title string) (bool, error) {
	parent, err := s.dialogs.folder(title)
	if err != nil || parent == "" {
		return false, err
	}
	if !modID.MatchString(name) || reservedName.MatchString(name) {
		name = "gunkit-project"
	}
	folder := filepath.Join(parent, name)
	if err = os.Mkdir(folder, 0700); os.IsExist(err) {
		folder, err = os.MkdirTemp(parent, name+"-")
	}
	if err != nil {
		return false, err
	}
	s.pendingSave = filepath.Join(folder, projectFilename)
	return true, nil
}

func (s *storage) cancelSave() {
	s.assetWrite.discard()
	s.assetWrite = nil
	s.pendingSave = ""
}

func (s *storage) beginAsset(size int64) error {
	if s.pendingSave == "" || size < 0 || size > maxAsset {
		return errors.New("a project asset must be at most 128 MiB")
	}
	folder, err := projectAssets(s.pendingSave, true)
	if err != nil {
		return err
	}
	s.assetWrite.discard()
	s.assetWrite, err = newWrite(folder, size)
	return err
}

func fileDigest(file *os.File) (string, error) {
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func (s *storage) assetStamps(folder string) map[string]os.FileInfo {
	if s.verifiedAssetFolder != folder || s.verifiedAssets == nil {
		s.verifiedAssetFolder = folder
		s.verifiedAssets = make(map[string]os.FileInfo)
	}
	return s.verifiedAssets
}

func (s *storage) checkAsset(folder, key string, file *os.File) error {
	stamp, err := file.Stat()
	if err != nil {
		return err
	}
	stamps := s.assetStamps(folder)
	if previous := stamps[key]; previous != nil && os.SameFile(previous, stamp) &&
		previous.Size() == stamp.Size() && previous.ModTime().Equal(stamp.ModTime()) {
		return nil
	}
	actual, err := fileDigest(file)
	if err != nil {
		return err
	}
	if actual != key {
		delete(stamps, key)
		return errors.New("a saved project asset was modified")
	}
	stamps[key] = stamp
	return nil
}

func (s *storage) reuseAssets(candidates map[string]int64) ([]string, error) {
	if s.pendingSave == "" {
		return nil, errors.New("no GunKit project save is active")
	}
	reused := make([]string, 0, len(candidates))
	for key, size := range candidates {
		if !assetID.MatchString(key) || size < 0 || size > maxAsset {
			return nil, errors.New("invalid project asset")
		}
	}
	folder, err := projectAssets(s.pendingSave, false)
	if os.IsNotExist(err) {
		return reused, nil
	}
	if err != nil {
		return nil, err
	}
	for key, size := range candidates {
		file, actualSize, err := regularFile(filepath.Join(folder, key), maxAsset)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if actualSize != size {
			_ = file.Close()
			return nil, errors.New("a saved project asset was modified")
		}
		err = s.checkAsset(folder, key, file)
		_ = file.Close()
		if err != nil {
			return nil, err
		}
		reused = append(reused, key)
	}
	return reused, nil
}

func (s *storage) finishAsset() (string, error) {
	w := s.assetWrite
	s.assetWrite = nil
	defer w.discard()
	if w == nil {
		return "", errors.New("the GunKit file transfer is incomplete")
	}
	stamp, statErr := w.file.Stat()
	if err := w.complete(); err != nil {
		return "", err
	}
	key := hex.EncodeToString(w.digest.Sum(nil))
	folder := filepath.Dir(w.file.Name())
	destination := filepath.Join(folder, key)
	existing, _, err := regularFile(destination, maxAsset)
	if os.IsNotExist(err) {
		if err = os.Rename(w.file.Name(), destination); err != nil {
			return "", err
		}
		if statErr == nil {
			s.assetStamps(folder)[key] = stamp
		}
		return key, nil
	}
	if err != nil {
		return "", err
	}
	defer existing.Close()
	if err = s.checkAsset(folder, key, existing); err != nil {
		return "", err
	}
	return key, nil
}

func (s *storage) finishSave(project string) (string, error) {
	if s.pendingSave == "" || len(project) > maxProject {
		return "", errors.New("the GunKit project manifest exceeds 8 MiB")
	}
	if err := writeAtomic(s.pendingSave, []byte(project)); err != nil {
		return "", err
	}
	s.project, s.pendingSave = s.pendingSave, ""
	s.rememberProject(s.project, project)
	return s.project, nil
}

func (s *storage) openProject() (*string, error) {
	picked, err := s.dialogs.open("Open GunKit project", "GunKit project", "*.json")
	if err != nil || picked == "" {
		return nil, err
	}
	return s.readProject(picked)
}

func (s *storage) readProject(picked string) (*string, error) {
	file, err := filepath.EvalSymlinks(picked)
	if err != nil {
		return nil, err
	}
	reader, size, err := regularFile(file, maxProject)
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	contents := make([]byte, int(size))
	if _, err = io.ReadFull(reader, contents); err != nil {
		return nil, err
	}
	result := string(contents)
	s.pendingOpen, s.pendingManifest = file, result
	return &result, nil
}

func (s *storage) acceptProject(useSelected bool) error {
	if s.pendingOpen == "" {
		return errors.New("no GunKit project was selected")
	}
	s.project = ""
	if useSelected {
		s.project = s.pendingOpen
	}
	s.rememberProject(s.pendingOpen, s.pendingManifest)
	s.pendingOpen, s.pendingManifest = "", ""
	return nil
}

func (s *storage) resetProject() {
	s.cancelSave()
	s.project, s.pendingOpen, s.pendingManifest = "", "", ""
	s.verifiedAssets = nil
}

func (s *storage) startRead(file *os.File, offset, length int64) error {
	if s.readFile != nil {
		_ = s.readFile.Close()
		s.readFile = nil
	}
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		_ = file.Close()
		return err
	}
	s.readFile, s.readRemaining = file, length
	return nil
}

func (s *storage) beginReadAsset(key string) (int64, error) {
	if s.pendingOpen == "" || !assetID.MatchString(key) {
		return 0, errors.New("invalid project asset")
	}
	folder, err := projectAssets(s.pendingOpen, false)
	if err != nil {
		return 0, err
	}
	file, size, err := regularFile(filepath.Join(folder, key), maxAsset)
	if err != nil {
		return 0, err
	}
	if err = s.checkAsset(folder, key, file); err != nil {
		_ = file.Close()
		return 0, errors.New("a project asset is damaged")
	}
	return size, s.startRead(file, 0, size)
}

func (s *storage) readChunk() ([]byte, error) {
	if s.readFile == nil {
		return nil, errors.New("no project file is open")
	}
	chunk := make([]byte, int(min(s.readRemaining, chunkSize)))
	_, err := io.ReadFull(s.readFile, chunk)
	s.readRemaining -= int64(len(chunk))
	if err != nil || s.readRemaining == 0 {
		_ = s.readFile.Close()
		s.readFile = nil
	}
	return chunk, err
}

func (s *storage) beginExport(name string, size int64) (bool, error) {
	if s.exportWrite != nil || len(name) > 150 || !exportName.MatchString(name) || size < 1 || size > maxExport {
		return false, errors.New("invalid GunKit export")
	}
	extension := filepath.Ext(name)
	picked, err := s.dialogs.save("Save GunKit export", name, strings.ToUpper(extension[1:]), "*"+extension)
	if err != nil || picked == "" {
		return false, err
	}
	w, err := newWrite(filepath.Dir(picked), size)
	if err != nil {
		return false, err
	}
	w.destination = picked
	s.exportWrite = w
	return true, nil
}

func (s *storage) finishExport(success bool) (*string, error) {
	w := s.exportWrite
	s.exportWrite = nil
	defer w.discard()
	if !success || w == nil {
		return nil, nil
	}
	if err := w.complete(); err != nil {
		return nil, err
	}
	return &w.destination, os.Rename(w.file.Name(), w.destination)
}

func (s *storage) pickGame(folder bool) (*gameSource, error) {
	const master = "FalloutNV.esm"
	if !folder {
		file, err := s.dialogs.open(gameMasterDialog, "Fallout: New Vegas master", master)
		if err != nil || file == "" {
			return nil, err
		}
		return &gameSource{Master: file}, nil
	}
	directory, err := s.dialogs.folder(gameDataDialog)
	if err != nil || directory == "" {
		return nil, err
	}
	return &gameSource{Master: filepath.Join(directory, master), Folder: true}, nil
}

func (s *storage) registerGameFile(root, path string) *gameFile {
	real, err := filepath.EvalSymlinks(path)
	if err != nil || !inside(root, real) {
		return nil
	}
	info, err := os.Stat(real)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	// IDs are opaque handles reused for repeat reads of an archive or loose file.
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(real)))
	s.game[key] = real
	return &gameFile{Key: key, Size: info.Size(), Name: filepath.Base(real)}
}

func (s *storage) restoreGame(source gameSource) *gameFiles {
	if !localPath(source.Master) || !strings.EqualFold(filepath.Base(source.Master), "FalloutNV.esm") {
		return nil
	}
	root, err := filepath.EvalSymlinks(filepath.Dir(source.Master))
	if err != nil || !localPath(root) {
		return nil
	}
	if s.game == nil {
		s.game = make(map[string]string)
	}
	master := s.registerGameFile(root, source.Master)
	if master == nil || master.Size > maxMaster {
		return nil
	}
	result := &gameFiles{Master: master}
	if source.Folder {
		result.Archives = make(map[string]*gameFile)
		for _, name := range []string{"update.bsa", "fallout - meshes.bsa", "fallout - sound.bsa"} {
			if file := s.registerGameFile(root, filepath.Join(root, name)); file != nil {
				result.Archives[name] = file
			}
		}
		if s.gameRoots == nil {
			s.gameRoots = make(map[string]string)
		}
		result.Directory = fmt.Sprintf("%x", sha256.Sum256([]byte(root)))
		s.gameRoots[result.Directory] = root
	}
	return result
}

func nifPath(root, key string) (string, error) {
	if !strings.HasPrefix(key, "meshes/") || !strings.HasSuffix(strings.ToLower(key), ".nif") {
		return "", errors.New("invalid template NIF path")
	}
	return meshFilePath(root, key)
}

func meshFilePath(root, key string) (string, error) {
	if root == "" {
		return "", errors.New("invalid game asset path")
	}
	for _, part := range strings.Split(key, "/") {
		if part == "" || part == "." || part == ".." || strings.ContainsAny(part, `\:<>|?*"`) || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
			return "", errors.New("invalid game asset path")
		}
	}
	return filepath.Join(root, filepath.FromSlash(key)), nil
}

func (s *storage) looseGameFile(directory, key string) *gameFile {
	extension := strings.ToLower(filepath.Ext(key))
	mesh := strings.HasPrefix(key, "meshes/") && (extension == ".nif" || extension == ".kf")
	sound := strings.HasPrefix(key, "sound/") && (extension == ".wav" || extension == ".ogg")
	if !mesh && !sound {
		return nil
	}
	root := s.gameRoots[directory]
	name, err := meshFilePath(root, key)
	if err != nil {
		return nil
	}
	return s.registerGameFile(root, name)
}

func (s *storage) beginReadGame(key string, start, end int64) (int64, error) {
	path := s.game[key]
	if path == "" || start < 0 || end < start || end-start > maxMaster {
		return 0, errors.New("invalid game file range")
	}
	file, size, err := regularFile(path, 1<<62)
	if err != nil {
		return 0, err
	}
	if end > size {
		_ = file.Close()
		return 0, errors.New("a referenced game file changed")
	}
	return end - start, s.startRead(file, start, end-start)
}

func (s *storage) pickExtractionFolder() (string, error) {
	folder, err := s.dialogs.folder("Choose where to unpack template NIFs")
	if folder != "" && err == nil {
		s.extractionFolder, err = filepath.EvalSymlinks(folder)
	}
	if err != nil || folder == "" {
		return "", err
	}
	return filepath.Base(s.extractionFolder), nil
}

func (s *storage) hasExtracted(key string) (bool, error) {
	name, err := nifPath(s.extractionFolder, key)
	if err != nil {
		return false, err
	}
	real, err := filepath.EvalSymlinks(name)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	info, err := os.Stat(real)
	return err == nil && inside(s.extractionFolder, real) && info.Mode().IsRegular(), err
}

func (s *storage) beginExtraction(key string, size int64) (bool, error) {
	if s.exportWrite != nil || size < 1 || size > maxNIF {
		return false, errors.New("invalid NIF extraction")
	}
	name, err := nifPath(s.extractionFolder, key)
	if err != nil {
		return false, err
	}
	// Root disallows traversing symlinks outside the chosen extraction folder.
	root, err := os.OpenRoot(s.extractionFolder)
	if err != nil {
		return false, err
	}
	defer root.Close()
	relative, err := filepath.Rel(s.extractionFolder, name)
	if err != nil {
		return false, err
	}
	parent := filepath.Dir(relative)
	if err = root.MkdirAll(parent, 0700); err != nil {
		return false, err
	}
	dir, err := filepath.EvalSymlinks(filepath.Join(s.extractionFolder, parent))
	if err != nil || !inside(s.extractionFolder, dir) {
		return false, errors.New("invalid NIF extraction folder")
	}
	name = filepath.Join(dir, filepath.Base(name))
	if _, err = os.Lstat(name); err == nil {
		return false, nil
	}
	if !os.IsNotExist(err) {
		return false, err
	}
	w, err := newWrite(dir, size)
	if err != nil {
		return false, err
	}
	w.destination = name
	s.exportWrite = w
	return true, nil
}

func newSecret() string {
	var data [32]byte
	_, _ = rand.Read(data[:])
	return hex.EncodeToString(data[:])
}
