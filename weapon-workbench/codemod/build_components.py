"""Build the offline GunKit components for each set of attachment slots."""

import argparse
from pathlib import Path
import shutil
import subprocess


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--cargo", default="cargo", help="Path to the Cargo executable")
parser.add_argument("--target-dir", type=Path, help="Cargo build output directory")
args = parser.parse_args()
source = Path(__file__).resolve().parent
target = args.target_dir.resolve() if args.target_dir else source / "target"
artifact = target / "wasm32-wasip2" / "release" / "gunkit_weapon.wasm"
variants = source / "components"
variants.mkdir(exist_ok=True)
for mask in range(8):
    features = [f"attachment-{slot}" for slot in range(1, 4) if mask & (1 << (slot - 1))]
    command = [args.cargo, "build", "--locked", "--release", "--target", "wasm32-wasip2",
               "--target-dir", str(target)]
    if features:
        command.extend(["--features", ",".join(features)])
    subprocess.run(command, cwd=source, check=True)
    shutil.copyfile(artifact, variants / f"mod-{mask}.wasm" if mask else source / "mod.wasm")
