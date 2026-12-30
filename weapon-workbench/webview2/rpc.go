package main

import (
	"encoding/json"
	"errors"
)

type nativeCall func(json.RawMessage) (any, error)

const maxRequest = maxProject*6 + 1024

func binding[A, R any](handler func(A) (R, error)) nativeCall {
	return func(raw json.RawMessage) (any, error) {
		var args A
		if err := json.Unmarshal(raw, &args); err != nil {
			return nil, err
		}
		return handler(args)
	}
}

func command[A any](handler func(A) error) nativeCall {
	return binding(func(args A) (any, error) { return nil, handler(args) })
}

func noArgs[R any](handler func() (R, error)) nativeCall {
	return func(json.RawMessage) (any, error) { return handler() }
}

func (s *storage) operations() map[string]nativeCall {
	type fileRequest struct {
		Name string
		Size int64
	}
	return map[string]nativeCall{
		"beginSave":        binding(s.beginSave),
		"beginSaveAs":      binding(s.beginSaveAs),
		"reuseAssets":      binding(s.reuseAssets),
		"cancelSave":       noArgs(func() (any, error) { s.cancelSave(); return nil, nil }),
		"beginAsset":       command(s.beginAsset),
		"writeAsset":       command(func(data []byte) error { return s.assetWrite.append(data) }),
		"abortAsset":       func(json.RawMessage) (any, error) { s.assetWrite.discard(); s.assetWrite = nil; return nil, nil },
		"finishAsset":      noArgs(s.finishAsset),
		"finishSave":       binding(s.finishSave),
		"openProject":      noArgs(s.openProject),
		"openSavedProject": binding(s.openSavedProject),
		"projectLibrary":   noArgs(func() (projectLibrary, error) { return s.library, nil }),
		"resetProject":     noArgs(func() (any, error) { s.resetProject(); return nil, nil }),
		"rememberGame":     command(s.rememberGame),
		"loadLanguages":    noArgs(s.loadLanguages),
		"saveLanguages":    command(s.saveLanguages),
		"beginReadAsset":   binding(s.beginReadAsset),
		"readChunk":        noArgs(s.readChunk),
		"finishOpen":       command(s.acceptProject),
		"pickGame":         binding(s.pickGame),
		"pickImports":      binding(s.pickImports),
		"restoreGame":      binding(func(source gameSource) (*gameFiles, error) { return s.restoreGame(source), nil }),
		"gameFile": binding(func(a struct{ Directory, Key string }) (*gameFile, error) {
			return s.looseGameFile(a.Directory, a.Key), nil
		}),
		"beginReadGame": binding(func(a struct {
			Key        string
			Start, End int64
		}) (int64, error) {
			return s.beginReadGame(a.Key, a.Start, a.End)
		}),
		"beginExport":          binding(func(a fileRequest) (bool, error) { return s.beginExport(a.Name, a.Size) }),
		"writeExport":          command(func(data []byte) error { return s.exportWrite.append(data) }),
		"finishExport":         binding(s.finishExport),
		"pickExtractionFolder": noArgs(s.pickExtractionFolder),
		"hasExtracted":         binding(s.hasExtracted),
		"beginExtraction":      binding(func(a fileRequest) (bool, error) { return s.beginExtraction(a.Name, a.Size) }),
	}
}

func (s *storage) dispatcher(secret string) func(string, string, json.RawMessage) (any, error) {
	ops := s.operations()
	return func(auth, method string, args json.RawMessage) (any, error) {
		if auth != secret || len(args) > maxRequest {
			return nil, errors.New("invalid GunKit request")
		}
		handler := ops[method]
		if handler == nil {
			return nil, errors.New("unknown GunKit request")
		}
		return handler(args)
	}
}
