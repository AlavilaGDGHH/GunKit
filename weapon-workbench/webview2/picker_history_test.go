package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPickerFoldersPersistAndStayIndependent(t *testing.T) {
	root := t.TempDir()
	data, export := filepath.Join(root, "Data"), filepath.Join(root, "Exports")
	must(t, os.Mkdir(data, 0700))
	must(t, os.Mkdir(export, 0700))
	file := filepath.Join(root, "settings", "picker-folders.json")
	first := loadPickerHistory(file)
	must(t, first.remember(pickerKey(gameDataDialog), data, true))
	must(t, first.remember(pickerKey(gameMasterDialog), filepath.Join(data, "FalloutNV.esm"), false))
	must(t, first.remember("Save GunKit export", filepath.Join(export, "weapon.zip"), false))
	must(t, first.remember(pickerKey(gameDataDialog), "", true))
	second := loadPickerHistory(file)
	if second.start(pickerKey(gameDataDialog)) != data || second.start(pickerKey(gameMasterDialog)) != data {
		t.Fatal("the two game pickers did not share the selected folder after restart")
	}
	if second.start("Save GunKit export") != export || second.start("Open GunKit project") != "" {
		t.Fatal("other pickers did not keep independent folders")
	}
	must(t, os.Remove(data))
	if second.start(pickerKey(gameDataDialog)) != "" {
		t.Fatal("returned a missing folder")
	}
}

type importTestDialogs struct {
	testDialogs
	picked []string
}

func (d importTestDialogs) importPaths(importRequest, string) ([]string, error) { return d.picked, nil }

func TestTextureFolderImportKeepsGameRelativeNames(t *testing.T) {
	root := filepath.Join(t.TempDir(), "textures")
	sub := filepath.Join(root, "weapons")
	must(t, os.MkdirAll(sub, 0700))
	must(t, os.WriteFile(filepath.Join(sub, "finish.dds"), []byte("dds data"), 0600))
	must(t, os.WriteFile(filepath.Join(sub, "skip.txt"), nil, 0600))
	host := &storage{dialogs: &importTestDialogs{picked: []string{root}}}
	t.Cleanup(host.close)
	files, err := host.pickImports(importRequest{Key: "texture-files", Title: "Choose texture folder", Folder: true})
	must(t, err)
	if len(files) != 1 || files[0].Relative != "textures/weapons/finish.dds" {
		t.Fatalf("wrong file list: %v", files)
	}
	size, err := host.beginReadGame(files[0].Key, 0, files[0].Size)
	must(t, err)
	if string(host.collect(t, size)) != "dds data" {
		t.Fatal("could not read the selected texture")
	}
}
