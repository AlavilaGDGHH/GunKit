# GunKit credits

Developed by OpenAI Codex.

## Code and dependencies

- **NVForever Code Mod SDK.** GunKit uses the SDK’s API 0.1 WIT interface to build the weapon Code Mod. The WIT file is dual-licensed under MIT or Apache 2.0. [NVForever SDK](https://github.com/LootJunkieAzza/NVForever/tree/7f8ee005ac0bcf4d29d58c2c0b33c211871300fe/crates/nvforever-codemod) · [WIT interface](https://github.com/LootJunkieAzza/NVForever/blob/7f8ee005ac0bcf4d29d58c2c0b33c211871300fe/schemas/codemod/wit/world.wit)
- **Rust and Bytecode Alliance contributors.** Rust and `wit-bindgen` generate and compile the WebAssembly Code Mod that GunKit includes in full exports. [Rust](https://www.rust-lang.org/) · [wit-bindgen](https://github.com/bytecodealliance/wit-bindgen)
- **John Chadwick and contributors.** `go-webview2` hosts GunKit’s editor on Windows, and `go-winloader` supports loading the WebView2 loader. [go-webview2](https://github.com/jchv/go-webview2) · [go-winloader](https://github.com/jchv/go-winloader)
- **Microsoft.** The Windows build embeds the WebView2 loader. The Evergreen Runtime is installed separately on the PC. [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)
- **Go contributors.** GunKit’s desktop host uses Go and `golang.org/x/sys/windows` for Windows system calls. [Go](https://go.dev/) · [golang.org/x/sys](https://github.com/golang/sys)

## References and verification

- **NVForever.** NVForever’s format documentation and engine behavior informed GunKit’s ESP, BSA, NIF, KF, texture, and material support. NVForever’s `fnvtool` was used to check generated files. [NVForever](https://github.com/LootJunkieAzza/NVForever)
- **Playwright and Chromium** were used to test the editor and desktop file bridge. [Playwright](https://playwright.dev/) · [Chromium](https://www.chromium.org/)

GunKit is an independent tool for NVForever. Players supply their own Fallout: New Vegas game files. Fallout: New Vegas was developed by Obsidian Entertainment and published by Bethesda Softworks. [NVForever trademark acknowledgements](https://github.com/LootJunkieAzza/NVForever/blob/7f8ee005ac0bcf4d29d58c2c0b33c211871300fe/LEGAL.md)
