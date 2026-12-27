package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

const (
	gameDataDialog   = "Choose the Fallout: New Vegas Data folder"
	gameMasterDialog = "Choose FalloutNV.esm"
)

type pickerHistory struct {
	file    string
	folders map[string]string
}

func loadPickerHistory(file string) *pickerHistory {
	history := &pickerHistory{file: file, folders: make(map[string]string)}
	if data, err := os.ReadFile(file); err == nil {
		var folders map[string]string
		if json.Unmarshal(data, &folders) == nil && folders != nil {
			history.folders = folders
		}
	}
	return history
}

func pickerKey(title string) string {
	if title == gameDataDialog || title == gameMasterDialog {
		return "game-data"
	}
	return title
}

func (h *pickerHistory) start(key string) string {
	folder := h.folders[key]
	if !filepath.IsAbs(folder) {
		return ""
	}
	if info, err := os.Stat(folder); err == nil && info.IsDir() {
		return folder
	}
	return ""
}

func (h *pickerHistory) remember(key, path string, folder bool) error {
	if path == "" {
		return nil
	}
	if !folder {
		path = filepath.Dir(path)
	}
	if h.folders[key] == path {
		return nil
	}
	h.folders[key] = path
	if err := os.MkdirAll(filepath.Dir(h.file), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(h.folders, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(h.file, data)
}
