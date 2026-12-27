package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

type savedProject struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Folder string `json:"folder"`
}

type projectLibrary struct {
	Projects []savedProject `json:"projects"`
	Game     *gameSource    `json:"game"`
}

func loadProjectLibrary(path string) projectLibrary {
	library := projectLibrary{}
	if path == "" {
		return library
	}
	file, size, err := regularFile(path, maxProject)
	if err != nil {
		return library
	}
	defer file.Close()
	if size == 0 || json.NewDecoder(file).Decode(&library) != nil {
		return projectLibrary{}
	}
	return library
}

func (s *storage) persistProjectLibrary() {
	if s.libraryPath == "" {
		return
	}
	data, err := json.Marshal(s.library)
	if err == nil && os.MkdirAll(filepath.Dir(s.libraryPath), 0700) == nil {
		_ = writeAtomic(s.libraryPath, data)
	}
}

func (s *storage) rememberProject(path, manifest string) {
	var metadata struct{ Name string }
	if json.Unmarshal([]byte(manifest), &metadata) != nil {
		return
	}
	folder := filepath.Base(filepath.Dir(path))
	name := strings.TrimSpace(metadata.Name)
	if name == "" {
		name = folder
	}
	projects := []savedProject{{Path: path, Name: name, Folder: folder}}
	for _, entry := range s.library.Projects {
		if !strings.EqualFold(entry.Path, path) && len(projects) < 100 {
			projects = append(projects, entry)
		}
	}
	s.library.Projects = projects
	s.persistProjectLibrary()
}

func (s *storage) openSavedProject(path string) (*string, error) {
	for _, entry := range s.library.Projects {
		if entry.Path == path && localPath(path) {
			if _, err := os.Stat(path); os.IsNotExist(err) {
				return nil, errors.New("That project moved or is unavailable. Use Open project to find it again.")
			}
			return s.readProject(path)
		}
	}
	return nil, errors.New("That file is not in Saved Projects")
}

func (s *storage) rememberGame(source gameSource) error {
	if !localPath(source.Master) || !strings.EqualFold(filepath.Base(source.Master), "FalloutNV.esm") {
		return errors.New("invalid game master")
	}
	if s.library.Game == nil || *s.library.Game != source {
		s.library.Game = &source
		s.persistProjectLibrary()
	}
	return nil
}
