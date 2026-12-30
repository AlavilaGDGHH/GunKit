"""Build GunKit for Windows x64 using the system WebView2 runtime."""

import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path, help="Windows ZIP to create")
parser.add_argument("--go", default="go", help="Path to the Go SDK executable")
args = parser.parse_args()
source = Path(__file__).resolve().parent
project = source.parent
runpy.run_path(str(project / "build.py"))

go = shutil.which(args.go)
if not go:
    parser.error("A Go 1.25 or later SDK is required.")
env = {**os.environ, "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0"}
with TemporaryDirectory(prefix=".gunkit-webview-build-", dir=project) as temp:
    stage = Path(temp)
    for name in ("go.mod", "go.sum", "bridge.js", "main_windows.go", "dialogs_windows.go", "rpc.go",
                 "storage.go", "picker_history.go", "imports.go", "project_library.go"):
        shutil.copyfile(source / name, stage / name)
    shutil.copyfile(project.parent / "GunKit.html", stage / "editor.html")
    target = stage / "GunKit.exe"
    subprocess.run(
        [go, "build", "-buildvcs=false", "-trimpath", "-ldflags=-s -w -H=windowsgui", "-o", str(target), "."],
        cwd=stage, env=env, check=True,
    )
    with ZipFile(args.output, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        archive.write(target, "GunKit/GunKit.exe")
        archive.write(project.parent / "GunKit-Credits.md", "GunKit/Credits.md")
        archive.write(project / "translations" / "es.json", "GunKit/Translations/GunKit-es.json")
        archive.write(project / "translations" / "en.json", "GunKit/Translations/GunKit-English-template.json")
        for notice in sorted((project / "codemod" / "licenses").glob("*.txt")):
            archive.write(notice, "GunKit/Licenses/" + notice.name)
        archive.writestr("GunKit/Read me.txt", (
            "GunKit RV.1.1.2 for Windows x64\r\n\r\n"
            "Extract the ZIP and run GunKit.exe. The app uses the system Microsoft Edge WebView2 "
            "Evergreen Runtime. If it is missing, install it once from:\r\n"
            "https://developer.microsoft.com/microsoft-edge/webview2/#download-section\r\n\r\n"
            "After WebView2 is installed, you can use GunKit offline. Open your existing "
            "gunkit-project.json to resume a project. Keep its assets folder beside it.\r\n\r\n"
            "The Translations folder contains the English template and a Spanish example. "
            "Use Language > Import translation to load a language pack from disk.\r\n"
        ))
        for module in ("github.com/jchv/go-webview2", "github.com/jchv/go-winloader", "golang.org/x/sys"):
            metadata = json.loads(subprocess.check_output([go, "list", "-m", "-json", module], cwd=stage, env=env))
            directory = Path(metadata["Dir"])
            license_file = "LICENSE.md" if module.endswith("/go-winloader") else "LICENSE"
            archive.write(directory / license_file, "GunKit/Licenses/" + module.rsplit("/", 1)[-1] + ".txt")
            if module.endswith("/go-webview2"):
                archive.write(directory / "webviewloader/sdk/LICENSE.txt", "GunKit/Licenses/Microsoft-WebView2-loader.txt")
        goroot = Path(subprocess.check_output([go, "env", "GOROOT"], cwd=stage, env=env, text=True).strip())
        archive.write(goroot / "LICENSE", "GunKit/Licenses/Go.txt")
