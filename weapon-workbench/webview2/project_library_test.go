package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProjectLibraryKeepsSeparateSavesAndGame(t *testing.T) {
	folder := t.TempDir()
	libraryPath := filepath.Join(folder, "settings", "project-library.json")
	s := &storage{dialogs: &testDialogs{directory: folder}, libraryPath: libraryPath}
	source := gameSource{Master: filepath.Join(folder, "Data", "FalloutNV.esm"), Folder: true}
	must(t, s.rememberGame(source))

	_, err := s.beginSave("new-project")
	must(t, err)
	first, err := s.finishSave(`{"name":"First"}`)
	must(t, err)
	s.resetProject()
	_, err = s.beginSave("new-project")
	must(t, err)
	second, err := s.finishSave(`{"name":"Second"}`)
	must(t, err)
	if first == second {
		t.Fatal("new project reused the previous project's file")
	}
	data, err := os.ReadFile(first)
	must(t, err)
	if string(data) != `{"name":"First"}` {
		t.Fatal("second save changed the first project")
	}

	restarted := &storage{libraryPath: libraryPath, library: loadProjectLibrary(libraryPath)}
	if restarted.library.Game == nil || *restarted.library.Game != source || len(restarted.library.Projects) != 2 {
		t.Fatalf("library did not persist: %+v", restarted.library)
	}
	if _, err = restarted.openSavedProject(filepath.Join(folder, "unknown.json")); err == nil {
		t.Fatal("opened an unlisted path")
	}
	text, err := restarted.openSavedProject(first)
	must(t, err)
	if text == nil || *text != string(data) {
		t.Fatal("wrong project opened")
	}
	must(t, restarted.acceptProject(true))
	if restarted.project != first || restarted.library.Projects[0].Name != "First" {
		t.Fatal("accepted project was not made current")
	}
}
