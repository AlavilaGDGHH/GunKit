"""Package GunKit for Windows x64 as a full ZIP or an app-only update."""
import argparse
import hashlib
from pathlib import Path
import runpy
import shutil
from zipfile import ZIP_DEFLATED, ZipFile

ELECTRON_SHA256 = "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3"


def copy_runtime(runtime_path, output):
    with ZipFile(runtime_path) as runtime:
        for entry in runtime.infolist():
            if entry.is_dir() or entry.filename == "resources/default_app.asar":
                continue
            filename = "GunKit.exe" if entry.filename == "electron.exe" else entry.filename
            with runtime.open(entry) as source, output.open(f"GunKit/{filename}", "w") as destination:
                shutil.copyfileobj(source, destination)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--app-only", action="store_true", help="Reuse the user's installed GunKit runtime")
parser.add_argument("runtime", type=Path, nargs="?", help="Official electron-v45.8.2-win32-x64.zip")
parser.add_argument("output", type=Path, help="Output GunKit Windows ZIP")
args = parser.parse_args()

if args.app_only and args.runtime:
    parser.error("--app-only does not take a runtime archive.")
if not args.app_only and not args.runtime:
    parser.error("Provide a runtime archive or use --app-only.")
if args.runtime:
    with args.runtime.open("rb") as archive:
        if hashlib.file_digest(archive, "sha256").hexdigest() != ELECTRON_SHA256:
            parser.error("The runtime does not match the pinned Electron Windows release.")

desktop = Path(__file__).resolve().parent
runpy.run_path(str(desktop.parent / "build.py"))
with ZipFile(args.output, "w", compression=ZIP_DEFLATED, compresslevel=5) as output:
    if args.runtime:
        copy_runtime(args.runtime, output)
    for filename in ("package.json", "main.cjs", "preload.cjs"):
        output.write(desktop / filename, f"GunKit/resources/app/{filename}")
    output.write(desktop.parent.parent / "GunKit.html", "GunKit/resources/app/GunKit.html")
