package main

import (
	"errors"
	"io/fs"
	"path/filepath"
	"regexp"
	"strings"
)

type importRequest struct {
	Key, Title, Accept string
	Multiple, Folder   bool
}

type importPicker interface {
	importPaths(request importRequest, pattern string) ([]string, error)
}

var importExtensions = regexp.MustCompile(`^\.[a-z0-9]+(,\.[a-z0-9]+)*$`)

func (s *storage) pickImports(request importRequest) ([]*gameFile, error) {
	picker, ok := s.dialogs.(importPicker)
	if !ok {
		return nil, errors.New("native import picker is unavailable")
	}
	if len(request.Key) > 120 || len(request.Title) > 4096 || len(request.Accept) > 100 ||
		strings.ContainsRune(request.Title, 0) || (!request.Folder && !importExtensions.MatchString(request.Accept)) {
		return nil, errors.New("invalid GunKit import")
	}
	pattern := "*" + strings.ReplaceAll(request.Accept, ",", ";*")
	paths, err := picker.importPaths(request, pattern)
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	if s.game == nil {
		s.game = make(map[string]string)
	}
	files := make([]*gameFile, 0, len(paths))
	add := func(root, path, relative string) error {
		file := s.registerGameFile(root, path)
		if file == nil || file.Size > maxAsset {
			return errors.New("choose an asset file under 128 MiB")
		}
		if request.Key == "language-import" && file.Size > maxLanguageSettings {
			return errors.New("choose a language pack under 1 MiB")
		}
		file.Relative = relative
		files = append(files, file)
		return nil
	}
	if !request.Folder {
		for _, path := range paths {
			real, err := filepath.EvalSymlinks(path)
			if err != nil {
				return nil, err
			}
			if err = add(filepath.Dir(real), real, ""); err != nil {
				return nil, err
			}
		}
		return files, nil
	}
	chosen := paths[0]
	if !strings.EqualFold(filepath.Base(chosen), "textures") {
		return nil, errors.New("choose a folder named textures")
	}
	root, err := filepath.EvalSymlinks(chosen)
	if err != nil {
		return nil, err
	}
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !entry.Type().IsRegular() || !strings.EqualFold(filepath.Ext(path), ".dds") {
			return nil
		}
		if len(files) >= 4096 {
			return errors.New("the textures folder exceeds GunKit's file-count limit")
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		return add(root, path, "textures/"+filepath.ToSlash(relative))
	})
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, errors.New("the selected textures folder contains no DDS files")
	}
	return files, nil
}
