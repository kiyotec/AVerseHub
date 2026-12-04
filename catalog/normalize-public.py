"""Flatten only recognized game-data files from an immutable GitHub source ZIP."""
import re
import stat
import sys
from pathlib import PurePosixPath
from zipfile import ZipFile, ZIP_DEFLATED

source, target, app_id = sys.argv[1:]
with ZipFile(source) as archive:
    entries = archive.infolist()
    if len(entries) > 1000 or sum(e.file_size for e in entries) > 64 * 1024 * 1024:
        raise ValueError("Public bundle exceeds inventory limit")
    selected = {}
    for entry in entries:
        path = PurePosixPath(entry.filename)
        if entry.is_dir():
            continue
        if path.is_absolute() or ".." in path.parts or "\\" in entry.filename or ":" in entry.filename or stat.S_ISLNK(entry.external_attr >> 16):
            raise ValueError("Unexpected public archive path")
        if len(path.parts) != 2:
            continue  # Repository workflows/docs are not game data and are never copied.
        name = path.name
        if name not in (f"{app_id}.lua", f"{app_id}.json", "key.vdf") and not re.fullmatch(r"[1-9][0-9]*_[1-9][0-9]*\.manifest", name, re.I):
            continue
        if name.lower() in selected:
            raise ValueError("Duplicate public filename")
        selected[name.lower()] = (name, archive.read(entry))
    if f"{app_id}.lua" not in selected:
        raise ValueError("Requested AppID Lua is missing")
    with ZipFile(target, "x", compression=ZIP_DEFLATED) as output:
        for name, contents in selected.values():
            output.writestr(name, contents)
