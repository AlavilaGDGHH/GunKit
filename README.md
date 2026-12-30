# GunKit

GunKit is an offline desktop editor for NVForever weapon mods.

## Windows x64

Download and extract the Windows ZIP, then run `GunKit.exe`. GunKit uses the Microsoft Edge WebView2 Evergreen Runtime installed on your PC. If GunKit prompts for it, install the runtime once. GunKit can run offline afterward.

- [Latest GunKit release for Windows x64](https://github.com/AlavilaGDGHH/GunKit/releases/latest)
- [Microsoft WebView2 download](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)

Use **Open project** to resume an existing `gunkit-project.json` project. Keep the project's `assets/` folder beside its JSON. In **Setup**, select your local New Vegas Data folder to use weapon templates and game assets.

## Attachment alignment and effects

In **Gun Mods → Edit attachment mesh → Node offsets**, choose a node and edit its X, Y, and Z offsets in both views. Turn on **Edit first-person separately** to give the first-person mesh its own settings. A sighting node can align a red dot, and `ProjectileNode` can move a suppressor's muzzle origin. Offsets add together when multiple equipped upgrades move the same node.

In **Weapon VFX**, use the template effects or choose new models and effects. GunKit copies the underlying projectile and explosion records when a visual change needs them. Base-game ammo that specifies its own projectile keeps that projectile's effects. Use a custom round based on that ammo to edit its effects.

## Interface languages

Open **Language** next to **Credits** and choose **Import translation…**. The Windows ZIP includes a Spanish example at `Translations/GunKit-es.json`. GunKit remembers the language across launches.

To make your own pack, copy `Translations/GunKit-English-template.json` from the extracted Windows ZIP. Set `locale` to a language code such as `es` or `pt-BR`, set `name` to the language's display name, and edit the values in `messages`. Keep message IDs and placeholders such as `{filename}` intact. Use `"direction": "rtl"` for right-to-left languages. Missing or incompatible entries use English.

## Build from source

The source is in `weapon-workbench/`. Build the Windows x64 ZIP with Python 3 and Go 1.25 or later.

```sh
python3 weapon-workbench/webview2/build_windows.py GunKit-RV.1.1.2-Windows-x64.zip
```

The build embeds the editor and the compiled Code Mod components checked into `weapon-workbench/codemod/`. To rebuild those components from Rust source, install the `wasm32-wasip2` target and run the component build before packaging.

```sh
rustup target add wasm32-wasip2
python3 weapon-workbench/codemod/build_components.py
```

[Credits and third-party notices](GunKit-Credits.md)
