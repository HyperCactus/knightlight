"""Verify the actual Mac installers on a native runner, without GUI or playback."""
import argparse
from pathlib import Path
import platform
import plistlib
import subprocess
import sys
import tempfile

TESTS = Path(__file__).resolve().parent


def one(directory, pattern):
    files = list(directory.rglob(pattern))
    if len(files) != 1:
        raise RuntimeError(f"Expected one {pattern}, found {files}")
    return files[0]


def verify(app, arch, version):
    contents = app / "Contents"
    seal = contents / "_CodeSignature/CodeResources"
    if not seal.is_file():
        raise RuntimeError(f"Missing Mac bundle signature in {app}")
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"]) != ("app.knightlight.desktop", version):
        raise RuntimeError(f"Unexpected bundle identity or version in {app}")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", "--verbose=2", app], check=True)
    binary = contents / "MacOS" / info["CFBundleExecutable"]
    resources = contents / "Resources/resources"
    for executable in [binary, resources / "bin/stockfish", resources / "workers/coach-runtime/coach-runtime"]:
        subprocess.run(["lipo", executable, "-verify_arch", arch], check=True)
        if executable != binary:  # The main executable is signed with the whole bundle.
            subprocess.run(["codesign", "--verify", "--strict", executable], check=True)
    print(f"PASS signed {arch} bundle and helpers in {app}", flush=True)
    return binary, resources


def check(dist):
    arch = platform.machine()
    suffix = {"arm64": "aarch64", "x86_64": "x64"}[arch]
    dmg = one(dist, f"Knightlight_*_{suffix}.dmg")
    archive = one(dist, f"{dmg.stem}.app.tar.gz")
    version = dmg.stem.split("_")[1]
    with tempfile.TemporaryDirectory(prefix="knightlight-mac-") as directory:
        root = Path(directory)
        mount = root / "volume"
        # Exercise eSpeak's path limit even when the runner has a short TMPDIR.
        installed = root / "Knightlight macOS installation with a long path and spaces/Applications/Knightlight.app"
        installed.parent.mkdir(parents=True)
        subprocess.run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg], check=True)
        try:
            subprocess.run(["ditto", mount / "Knightlight.app", installed], check=True)
        finally:
            subprocess.run(["hdiutil", "detach", mount], check=True)

        # Run from the copy after ejecting. No dependency may come from the
        # mounted volume, the development profile or the staging directory.
        binary, resources = verify(installed, arch, version)
        subprocess.run([sys.executable, TESTS / "desktop-backend.py", "--binary", binary,
                        "--resources", resources], check=True)
        subprocess.run([sys.executable, TESTS / "desktop-package.py", "--resources", resources], check=True)

        update = root / "update"
        update.mkdir()
        subprocess.run(["tar", "-xzf", archive, "-C", update], check=True)
        verify(update / "Knightlight.app", arch, version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", type=Path)
    check(parser.parse_args().dist.resolve())
