"""Prepare only an independent Chromium 159 source tree for the Fjord preview."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

if __package__:
    from . import address, menu, toolbar
else:
    import address
    import menu
    import toolbar


REVISION = "d5259508ce2741a8a95a777bc5322901f84ffbf2"
VERSION = "159.0.8154.113"
MODULES = (address, menu, toolbar)
CONSTANTS = "chrome/common/chrome_constants.cc"
PROXY = "chrome/chrome_proxy/chrome_proxy_main_win.cc"
PROTO = "tools/protoc_wrapper/protoc-gen-ts_proto.bat"
COMMON = "testing/scripts/common.py"
TABS_GN = "chrome/browser/ui/BUILD.gn"
OMNI_GN = "chrome/browser/ui/omnibox/BUILD.gn"
FILES = tuple(path for module in MODULES for path in module.FILES) + (
    CONSTANTS, PROXY, PROTO, COMMON, TABS_GN, OMNI_GN)


def _edit(text, old, new, count=1):
    if text.count(old) != count:
        raise ValueError(f"Unexpected number of occurrences of {old!r}")
    return text.replace(old, new)


def generate(original):
    files = original.copy()
    for module in MODULES:
        module.transform(files)
    for path, target, indent in ((TABS_GN, "tab_ui_helper", "    "), (OMNI_GN, "impl", "  ")):
        start = files[path].index(f'source_set("{target}") {{')
        anchor = f"\n{indent}deps = ["
        pos = files[path].index(anchor, start) + len(anchor)
        files[path] = (files[path][:pos] + "\n" + indent + "  " +
                       '"//chrome/app/theme:theme_resources",' + files[path][pos:])
    # The Windows staging step renames chrome.exe to RustChrome.exe.
    files[CONSTANTS] = _edit(files[CONSTANTS], 'FPL("chrome.exe")',
                             'FPL("RustChrome.exe")', 4)
    files[PROXY] = _edit(files[PROXY], 'FILE_PATH_LITERAL("chrome.exe")',
                         'FILE_PATH_LITERAL("RustChrome.exe")')
    # Use the pinned host Python and the console encoding for localized Windows.
    files[PROTO] = _edit(files[PROTO], 'python3 "%~dp0protoc-gen-ts_proto.py"',
                         r'"%~dp0..\..\third_party\cpython3\host\bin\python3.exe" "%~dp0protoc-gen-ts_proto.py"')
    files[COMMON] = _edit(files[COMMON],
                          "['icacls', acl_dir], stderr=subprocess.STDOUT, universal_newlines=True",
                          "['icacls', acl_dir], stderr=subprocess.STDOUT, encoding='oem', errors='replace'")
    return files


def prepare(src, apply):
    def git(*args):
        return subprocess.check_output(["git", "-C", src, *args]).decode("utf-8")

    if git("rev-parse", "HEAD").strip() != REVISION:
        raise ValueError("Unexpected Chromium revision")
    if VERSION not in (Path(__file__).resolve().parents[2] / "engine-release.json").read_text():
        raise ValueError("Update the native engine pin and verify the resource IDs")
    original = {path: git("show", "HEAD:" + path) for path in FILES}
    files = generate(original)
    if not apply:
        return files
    if src.name != "src" or src.parent.name != "RustChromeFjord":
        raise ValueError("Use a separate RustChromeFjord/src checkout")
    stamp = src.parent / "fjord-sources.json"
    previous = json.loads(stamp.read_text()) if stamp.exists() else {}
    if git("diff", "--cached", "--name-only", "--ignore-submodules=all").strip():
        raise ValueError("Existing changes in Chromium index")
    # Validate the contents of every file we will write, not the timestamp
    # cache of a million-file checkout. Never restore unrelated paths.
    updates = {}
    hashes = {}
    for path, text in files.items():
        target = src / path
        if target.resolve() != target or target.stat().st_nlink != 1:
            raise ValueError(f"Shared file: {path}")
        current = target.read_bytes()
        data = text.encode("utf-8")
        hashes[path] = hashlib.sha256(data).hexdigest()
        if current == data:
            continue
        if (current != original[path].encode("utf-8") and
                hashlib.sha256(current).hexdigest() != previous.get(path)):
            raise ValueError(f"Local changes to preserve in {path}")
        updates[target] = data
    for target, data in updates.items():
        target.write_bytes(data)
    stamp.write_text(json.dumps(hashes, indent=2) + "\n")
    return files


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src", type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    result = prepare(args.src.resolve(), args.apply)
    print("Prepared" if args.apply else "Checked", len(result), "Chromium sources", VERSION)
