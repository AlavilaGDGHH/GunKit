package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

type testDialogs struct{ directory, input, output string }

func (d *testDialogs) folder(string) (string, error)                       { return d.directory, nil }
func (d *testDialogs) open(string, string, string) (string, error)         { return d.input, nil }
func (d *testDialogs) save(string, string, string, string) (string, error) { return d.output, nil }

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func (s *storage) collect(t *testing.T, size int64) []byte {
	t.Helper()
	var result []byte
	for int64(len(result)) < size {
		data, err := s.readChunk()
		must(t, err)
		if len(data) == 0 {
			t.Fatal("empty chunk")
		}
		result = append(result, data...)
	}
	return result
}

func TestProjectCanMoveBetweenDesktopHosts(t *testing.T) {
	root := t.TempDir()
	dialog := &testDialogs{directory: root}
	first := &storage{dialogs: dialog}
	t.Cleanup(first.close)
	ok, err := first.beginSave("trailhead-sidearm")
	must(t, err)
	if !ok {
		t.Fatal("save did not start")
	}
	data := bytes.Repeat([]byte("texture"), chunkSize/4)
	for range 2 {
		must(t, first.beginAsset(int64(len(data))))
		must(t, first.assetWrite.append(data[:chunkSize]))
		must(t, first.assetWrite.append(data[chunkSize:]))
		key, err := first.finishAsset()
		must(t, err)
		if expected := fmt.Sprintf("%x", sha256.Sum256(data)); key != expected {
			t.Fatalf("hash %s, want %s", key, expected)
		}
	}
	manifest := fmt.Sprintf(`{"version":2,"assets":{"texture":{"$asset":"%x","name":"texture.dds","type":""}}}`, sha256.Sum256(data))
	project, err := first.finishSave(manifest)
	must(t, err)
	if filepath.Dir(project) != filepath.Join(root, "trailhead-sidearm") {
		t.Fatalf("wrong project folder: %s", project)
	}

	moved := filepath.Join(root, "moved project")
	must(t, os.Rename(filepath.Dir(project), moved))
	dialog.input = filepath.Join(moved, projectFilename)
	reopened := &storage{dialogs: dialog}
	t.Cleanup(reopened.close)
	text, err := reopened.openProject()
	must(t, err)
	if text == nil || *text != manifest {
		t.Fatal("manifest did not round-trip")
	}
	key := fmt.Sprintf("%x", sha256.Sum256(data))
	if _, err = reopened.beginReadAsset("../unexpected"); err == nil {
		t.Fatal("accepted a path as an asset ID")
	}
	size, err := reopened.beginReadAsset(key)
	must(t, err)
	if !bytes.Equal(data, reopened.collect(t, size)) {
		t.Fatal("asset changed after reopening")
	}
	must(t, reopened.acceptProject(true))
	_, err = reopened.beginSave("different-name")
	must(t, err)
	firstPath, err := reopened.finishSave(manifest + "\n")
	must(t, err)
	if firstPath != dialog.input {
		t.Fatal("repeat save created a new project")
	}
	must(t, os.WriteFile(filepath.Join(moved, "assets", key), []byte("tampered"), 0600))
	_, err = reopened.openProject()
	must(t, err)
	if _, err = reopened.beginReadAsset(key); err == nil {
		t.Fatal("accepted corrupt asset")
	}
}

func TestReuseProjectAssets(t *testing.T) {
	root := t.TempDir()
	host := &storage{dialogs: &testDialogs{directory: root}}
	t.Cleanup(host.close)
	data := []byte("texture")
	_, err := host.beginSave("incremental")
	must(t, err)
	must(t, host.beginAsset(int64(len(data))))
	must(t, host.assetWrite.append(data))
	key, err := host.finishAsset()
	must(t, err)
	project, err := host.finishSave(`{"version":2}`)
	must(t, err)
	candidates := map[string]int64{key: int64(len(data))}
	_, err = host.beginSave("incremental")
	must(t, err)
	keys, err := host.reuseAssets(candidates)
	must(t, err)
	if len(keys) != 1 || keys[0] != key {
		t.Fatalf("could not reuse the saved asset: %v", keys)
	}

	folder := filepath.Join(filepath.Dir(project), "assets")
	original := filepath.Join(folder, key)
	replacement := filepath.Join(folder, "replacement")
	must(t, os.WriteFile(replacement, []byte("changed"), 0600))
	must(t, os.Rename(replacement, original))
	if _, err = host.reuseAssets(candidates); err == nil {
		t.Fatal("reused a modified asset of the same size")
	}
	must(t, os.Remove(original))
	keys, err = host.reuseAssets(candidates)
	must(t, err)
	if len(keys) != 0 {
		t.Fatalf("reused a missing asset: %v", keys)
	}
	host.cancelSave()

	_, err = host.beginSaveAs("incremental")
	must(t, err)
	keys, err = host.reuseAssets(candidates)
	must(t, err)
	if len(keys) != 0 || host.pendingSave == project {
		t.Fatal("Save As reused files from the original project")
	}
}

func TestGameFilesExtractionAndExport(t *testing.T) {
	root := t.TempDir()
	data := filepath.Join(root, "Data")
	must(t, os.MkdirAll(filepath.Join(data, "meshes", "weapons"), 0700))
	master := filepath.Join(data, "FalloutNV.esm")
	must(t, os.WriteFile(master, []byte("example master"), 0600))
	must(t, os.WriteFile(filepath.Join(data, "meshes", "weapons", "reference.nif"), []byte("reference"), 0600))
	dialog := &testDialogs{directory: root, output: filepath.Join(root, "weapon.zip")}
	host := &storage{dialogs: dialog}
	t.Cleanup(host.close)
	game := host.restoreGame(gameSource{Master: master, Folder: true})
	if game == nil || game.Archives == nil || game.Directory == "" {
		t.Fatal("loose-only data folder did not load")
	}
	file := host.looseGameFile(game.Directory, "meshes/weapons/reference.nif")
	if file == nil {
		t.Fatal("loose reference was not found")
	}
	size, err := host.beginReadGame(file.Key, 1, 4)
	must(t, err)
	if string(host.collect(t, size)) != "efe" {
		t.Fatal("incorrect read range")
	}
	if host.looseGameFile(game.Directory, "meshes/../reference.nif") != nil {
		t.Fatal("accepted traversal")
	}

	_, err = host.pickExtractionFolder()
	must(t, err)
	const nif = "meshes/weapons/converted.nif"
	ok, err := host.beginExtraction(nif, 3)
	must(t, err)
	if !ok {
		t.Fatal("could not stage template extraction")
	}
	must(t, host.exportWrite.append([]byte("nif")))
	_, err = host.finishExport(true)
	must(t, err)
	ok, err = host.hasExtracted(nif)
	must(t, err)
	if !ok {
		t.Fatal("template was not written")
	}
	ok, err = host.beginExtraction(nif, 3)
	must(t, err)
	if ok {
		t.Fatal("attempted to replace a template")
	}

	ok, err = host.beginExport("weapon.zip", 4)
	must(t, err)
	if !ok {
		t.Fatal("export did not start")
	}
	must(t, host.exportWrite.append([]byte("zi")))
	if _, err = host.finishExport(true); err == nil {
		t.Fatal("saved incomplete export")
	}
	if _, err = os.Stat(dialog.output); !os.IsNotExist(err) {
		t.Fatal("incomplete export exists")
	}
	_, err = host.beginExport("weapon.zip", 3)
	must(t, err)
	must(t, host.exportWrite.append([]byte("zip")))
	path, err := host.finishExport(true)
	must(t, err)
	if path == nil || *path != dialog.output {
		t.Fatal("did not use chosen export path")
	}
}

func TestLanguagePreferencesPersistIndependentlyOfProjects(t *testing.T) {
	path := filepath.Join(t.TempDir(), "GunKit", "project-library.json")
	first := &storage{libraryPath: path}
	settings, err := first.loadLanguages()
	must(t, err)
	if settings != "" {
		t.Fatalf("unexpected initial language settings: %q", settings)
	}
	must(t, first.saveLanguages(`{"selected":"es","packs":[{"locale":"es","name":"Español"}]}`))

	reopened := &storage{libraryPath: path}
	must(t, reopened.saveLanguages(`{"selected":"en","packs":[{"locale":"es","name":"Español"}]}`))
	if err := reopened.saveLanguages("invalid JSON"); err == nil {
		t.Fatal("expected invalid JSON to be rejected")
	}
	settings, err = first.loadLanguages()
	must(t, err)
	if settings != `{"selected":"en","packs":[{"locale":"es","name":"Español"}]}` {
		t.Fatalf("unexpected restored language settings: %q", settings)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("language settings wrote to the project library: %v", err)
	}
}
