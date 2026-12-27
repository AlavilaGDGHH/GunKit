package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	ole32             = windows.NewLazySystemDLL("ole32.dll")
	user32            = windows.NewLazySystemDLL("user32.dll")
	coCreate          = ole32.NewProc("CoCreateInstance")
	coFree            = ole32.NewProc("CoTaskMemFree")
	shellItemFromPath = windows.NewLazySystemDLL("shell32.dll").NewProc("SHCreateItemFromParsingName")
)

func widestring(text string) *uint16 {
	return windows.StringToUTF16Ptr(text)
}

func winMessage(text string) {
	user32.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(widestring(text))),
		uintptr(unsafe.Pointer(widestring("GunKit"))), 0x10)
}

func comCall(object uintptr, index int, args ...uintptr) uintptr {
	vtable := *(*uintptr)(unsafe.Pointer(object))
	method := *(*uintptr)(unsafe.Pointer(vtable + uintptr(index)*unsafe.Sizeof(uintptr(0))))
	result, _, _ := syscall.SyscallN(method, append([]uintptr{object}, args...)...)
	return result
}

func comError(result uintptr) error {
	code := uint32(result)
	if int32(code) < 0 {
		return fmt.Errorf("Windows file dialog failed (0x%08X)", code)
	}
	return nil
}

type nativeDialogs struct {
	owner   uintptr
	history *pickerHistory
}

type pickerOptions struct {
	title, name, kind, pattern, location string
	folders, save, multiple              bool
}

func (d nativeDialogs) folder(title string) (string, error) {
	return d.pickOne(pickerOptions{title: title, folders: true})
}
func (d nativeDialogs) open(title, kind, pattern string) (string, error) {
	return d.pickOne(pickerOptions{title: title, kind: kind, pattern: pattern})
}
func (d nativeDialogs) save(title, name, kind, pattern string) (string, error) {
	return d.pickOne(pickerOptions{title: title, name: name, kind: kind, pattern: pattern, save: true})
}
func (d nativeDialogs) importPaths(request importRequest, pattern string) ([]string, error) {
	return d.pick(pickerOptions{title: request.Title, kind: "Supported files", pattern: pattern,
		location: "import/" + request.Key, folders: request.Folder, multiple: request.Multiple && !request.Folder})
}

func (d nativeDialogs) pickOne(options pickerOptions) (string, error) {
	paths, err := d.pick(options)
	if err != nil || len(paths) == 0 {
		return "", err
	}
	return paths[0], nil
}

func setPickerFolder(dialog uintptr, folder string) {
	path := widestring(folder)
	iid, _ := windows.GUIDFromString("{43826D1E-E718-42EE-BC55-A1E261C37BFE}")
	var item uintptr
	result, _, _ := shellItemFromPath.Call(uintptr(unsafe.Pointer(path)), 0, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&item)))
	runtime.KeepAlive(path)
	if comError(result) != nil || item == 0 {
		return
	}
	defer comCall(item, 2)
	// SetFolder takes precedence over the Windows dialog's own history.
	_ = comCall(dialog, 12, item)
}

func (d nativeDialogs) pick(options pickerOptions) ([]string, error) {
	openClass := "{DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}"
	openInterface := "{D57C7288-D4AD-4768-BE02-9D969532D960}"
	if options.save {
		openClass = "{C0B4E2F3-BA21-4773-8DBA-335EC946EB8B}"
		openInterface = "{84BCCD23-5FDE-4CDB-AEA4-AF64B83D78AB}"
	}
	class, _ := windows.GUIDFromString(openClass)
	iid, _ := windows.GUIDFromString(openInterface)
	var dialog uintptr
	result, _, _ := coCreate.Call(uintptr(unsafe.Pointer(&class)), 0, 1, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&dialog)))
	if err := comError(result); err != nil {
		return nil, err
	}
	if dialog == 0 {
		return nil, errors.New("Windows could not open a file dialog")
	}
	defer comCall(dialog, 2)

	const forceFileSystem = 0x40
	const pathMustExist = 0x800
	const fileMustExist = 0x1000
	const pickFolders = 0x20
	const overwritePrompt = 0x2
	const allowMultiSelect = 0x200
	flags := uintptr(forceFileSystem | pathMustExist)
	switch {
	case options.folders:
		flags |= pickFolders
	case options.save:
		flags |= overwritePrompt
	default:
		flags |= fileMustExist
	}

	if options.multiple {
		flags |= allowMultiSelect
	}
	if err := comError(comCall(dialog, 9, flags)); err != nil {
		return nil, err
	}
	title := widestring(options.title)
	if err := comError(comCall(dialog, 17, uintptr(unsafe.Pointer(title)))); err != nil {
		return nil, err
	}
	runtime.KeepAlive(title)
	if !options.folders {
		filter := struct{ name, pattern *uint16 }{widestring(options.kind), widestring(options.pattern)}
		if err := comError(comCall(dialog, 4, 1, uintptr(unsafe.Pointer(&filter)))); err != nil {
			return nil, err
		}
		runtime.KeepAlive(filter)
	}
	if options.save {
		name := widestring(options.name)
		extension := widestring(strings.TrimPrefix(options.pattern, "*."))
		if err := comError(comCall(dialog, 15, uintptr(unsafe.Pointer(name)))); err != nil {
			return nil, err
		}
		if err := comError(comCall(dialog, 22, uintptr(unsafe.Pointer(extension)))); err != nil {
			return nil, err
		}
		runtime.KeepAlive(name)
		runtime.KeepAlive(extension)
	}

	key := options.location
	if key == "" {
		key = pickerKey(options.title)
	}
	if folder := d.history.start(key); folder != "" {
		setPickerFolder(dialog, folder)
	}

	result = comCall(dialog, 3, d.owner)
	if uint32(result) == 0x800704C7 {
		return nil, nil
	}
	if err := comError(result); err != nil {
		return nil, err
	}
	paths, err := pickerResults(dialog, options.multiple)
	if err == nil && len(paths) > 0 {
		_ = d.history.remember(key, filepath.Clean(paths[0]), options.folders)
	}
	return paths, err
}

func pickerResults(dialog uintptr, multiple bool) ([]string, error) {
	if multiple {
		var items uintptr
		if err := comError(comCall(dialog, 27, uintptr(unsafe.Pointer(&items)))); err != nil {
			return nil, err
		}
		if items == 0 {
			return nil, errors.New("Windows did not return selected files")
		}
		defer comCall(items, 2)
		var count uint32
		if err := comError(comCall(items, 7, uintptr(unsafe.Pointer(&count)))); err != nil {
			return nil, err
		}
		if count > 4096 {
			return nil, errors.New("select at most 4,096 files")
		}
		paths := make([]string, 0, count)
		for index := uint32(0); index < count; index++ {
			var item uintptr
			if err := comError(comCall(items, 8, uintptr(index), uintptr(unsafe.Pointer(&item)))); err != nil {
				return nil, err
			}
			path, err := pickerItemPath(item)
			if err != nil {
				return nil, err
			}
			paths = append(paths, path)
		}
		return paths, nil
	}
	var item uintptr
	if err := comError(comCall(dialog, 20, uintptr(unsafe.Pointer(&item)))); err != nil {
		return nil, err
	}
	path, err := pickerItemPath(item)
	if err != nil {
		return nil, err
	}
	return []string{path}, nil
}

func pickerItemPath(item uintptr) (string, error) {
	if item == 0 {
		return "", errors.New("Windows did not return a selected path")
	}
	defer comCall(item, 2)
	var path *uint16
	const fileSystemPath = 0x80058000
	if err := comError(comCall(item, 5, fileSystemPath, uintptr(unsafe.Pointer(&path)))); err != nil {
		return "", err
	}
	defer coFree.Call(uintptr(unsafe.Pointer(path)))
	return windows.UTF16PtrToString(path), nil
}
