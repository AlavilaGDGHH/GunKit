package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
)

//go:embed editor.html
var editorHTML string

//go:embed bridge.js
var bridgeJS string

func main() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if version, err := webviewloader.GetInstalledVersion(); err != nil || version == "" {
		winMessage("Microsoft Edge WebView2 Runtime is required. Install Microsoft's Evergreen WebView2 Runtime, then open GunKit again. The runtime is not bundled with this app.")
		return
	}
	config, err := os.UserConfigDir()
	if err != nil {
		winMessage("GunKit could not find your Windows application data folder.")
		return
	}
	// WebView2 and the native file dialogs use the same STA window thread.
	initialized, _, _ := ole32.NewProc("CoInitializeEx").Call(0, 2)
	if err := comError(initialized); err != nil {
		winMessage(err.Error())
		return
	}
	defer ole32.NewProc("CoUninitialize").Call()

	view := webview2.NewWithOptions(webview2.WebViewOptions{
		DataPath:      filepath.Join(config, "GunKit", "WebView2"),
		AutoFocus:     true,
		WindowOptions: webview2.WindowOptions{Title: "GunKit", Width: 1280, Height: 900, Center: true},
	})
	if view == nil {
		winMessage("GunKit could not start the installed WebView2 runtime.")
		return
	}
	defer view.Destroy()
	view.SetSize(720, 550, webview2.HintMin)
	libraryPath := filepath.Join(config, "GunKit", "project-library.json")
	library := loadProjectLibrary(libraryPath)
	history := loadPickerHistory(filepath.Join(config, "GunKit", "picker-folders.json"))
	if library.Game == nil {
		if folder := history.start(pickerKey(gameDataDialog)); folder != "" {
			library.Game = &gameSource{Master: filepath.Join(folder, "FalloutNV.esm"), Folder: true}
		}
	}
	state := &storage{libraryPath: libraryPath, library: library, dialogs: nativeDialogs{
		owner:   uintptr(view.Window()),
		history: history,
	}}
	defer state.close()

	secret := newSecret()
	run := state.dispatcher(secret)
	// Run pickers after the WebView2 message callback has returned. A modal
	// dialog inside that callback would reenter WebView2's message handler.
	if err := view.Bind("gunKitNative", func(auth, method string, args json.RawMessage, id int) error {
		if auth != secret || id < 1 || len(args) > maxRequest {
			return errors.New("invalid GunKit request")
		}
		view.Dispatch(func() {
			value, err := run(auth, method, args)
			reply := struct {
				Value any    `json:"value"`
				Error string `json:"error"`
			}{Value: value}
			if err != nil {
				reply.Error = err.Error()
			}
			if data, err := json.Marshal(reply); err == nil {
				view.Eval(fmt.Sprintf("window.gunKitComplete(%q,%d,%s)", secret, id, data))
			}
		})
		return nil
	}); err != nil {
		winMessage(err.Error())
		return
	}
	// Only this trusted document contains the per-window RPC secret.
	bridge := strings.Replace(bridgeJS, "GUNKIT_NATIVE_SECRET", secret, 1)
	html := strings.Replace(editorHTML, "</head>", "<script>"+bridge+"</script></head>", 1)
	view.SetHtml(html)
	view.Run()
}
