"""Portable catalog snapshots. Only the disposable restore is opened for writes."""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from .catalog import CatalogPaths
from .disk_space import background_reserve
from .schema import SCHEMA_VERSION
from .source_presence import probe_all

# Originals remain external. Include the previews so an offline shoot is
# browsable and, critically, the files backing the catalog's own versions.
FOLDERS = ("derived", "previews", "previews-hd")
PATH_COLUMNS = (
    ("assets", "canonical_path"),
    ("asset_files", "path"),
    ("image_lookup_registry", "image_path"),
    ("raw_metadata_cache", "path"),
    ("catalog_roots", "path"),
    ("deleted_files", "path"),
)


def _require_space(folder: Path, size: int) -> None:
    usage = shutil.disk_usage(folder)
    if usage.total and usage.free < size + background_reserve(usage.total):
        raise OSError("Insufficient disk space")


def _files(folder: Path):
    # Never import a linked folder's contents into a backup.
    if folder.is_symlink() or (hasattr(os.path, "isjunction") and os.path.isjunction(folder)):
        raise ValueError("Linked catalog folder")
    for file in folder.iterdir():
        mode = file.lstat().st_mode
        if stat.S_ISDIR(mode):
            yield from _files(file)
        elif stat.S_ISREG(mode):
            yield file
        else:
            raise ValueError("Unexpected catalog entry")


def create_snapshot(root: Path, destination: Path) -> Path:
    source = CatalogPaths(root.resolve(strict=True))
    destination = destination.resolve(strict=True)
    if destination.is_relative_to(source.root) or any(
        part.lower().endswith((".afcatalog", ".mwcatalog")) for part in destination.parts
    ):
        raise ValueError("Choose a folder outside the catalog")
    if source.db_path.is_symlink() or source.settings_path.is_symlink():
        raise ValueError("Linked catalog file")

    now = datetime.now().astimezone()
    prefix = f"{source.root.stem}-{now:%Y-%m-%d_%H-%M-%S}-"
    # Exclusive creation even for simultaneous saves to the same folder.
    output = tempfile.NamedTemporaryFile(dir=destination, prefix=prefix, suffix=".afsnapshot", delete=False)
    snapshot = Path(output.name)
    try:
        with output, tempfile.TemporaryDirectory() as staging:
            db = Path(staging) / source.db_path.name
            _require_space(db.parent, source.db_path.stat().st_size)
            # SQLite's online backup includes committed WAL frames. Never run
            # ensure_catalog, migrations, or a checkpoint on the source.
            with closing(sqlite3.connect(source.db_path.as_uri() + "?mode=ro", uri=True)) as live, closing(sqlite3.connect(db)) as copy:
                live.execute("BEGIN")
                live.backup(copy, pages=1024)
            _require_space(destination, db.stat().st_size)
            with ZipFile(output, "w", strict_timestamps=False) as archive:
                archive.write(db, db.name)
                archive.write(source.settings_path, source.settings_path.name)
                for name in FOLDERS:
                    for file in _files(source.root / name):
                        relative = file.relative_to(source.root).as_posix()
                        archive.write(file, relative)
                        # ZIP timestamps have only two-second resolution. The
                        # gallery compares an edit's mtime down to microseconds.
                        if name == "derived":
                            archive.getinfo(relative).comment = str(file.stat().st_mtime_ns).encode()
                        if len(archive.filelist) % 512 == 0:
                            _require_space(destination, 0)
                archive.writestr("snapshot.json", json.dumps({
                    "version": 1, "created": now.isoformat(), "source": str(source.root),
                }))
        return snapshot
    except BaseException:
        snapshot.unlink(missing_ok=True)
        raise


def _extract(snapshot: Path, catalog: CatalogPaths) -> Path:
    # Only accept the uncompressed format we write. Stream regular files to
    # exclusively created destinations, never recreate links or trust paths.
    with ZipFile(snapshot) as archive:
        manifest = archive.getinfo("snapshot.json")
        if manifest.compress_type or manifest.file_size > 65536:
            raise ValueError("Invalid manifest")
        info = json.loads(archive.read(manifest))
        if info["version"] != 1 or not Path(info["source"]).is_absolute():
            raise ValueError("Unsupported snapshot")
        _require_space(catalog.root, sum(entry.file_size for entry in archive.infolist()))
        for entry in archive.infolist():
            if entry is manifest:
                continue
            name = entry.filename
            parts = name.split("/")
            if (entry.compress_type or "\\" in name or ":" in name or any(p in ("", ".", "..") for p in parts)
                    or (name not in (catalog.db_path.name, catalog.settings_path.name) and parts[0] not in FOLDERS)):
                raise ValueError("Invalid snapshot entry")
            target = catalog.root.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as reader, target.open("xb") as writer:
                shutil.copyfileobj(reader, writer, 1024 * 1024)
            if parts[0] == "derived" and entry.comment:
                modified = int(entry.comment)
                os.utime(target, ns=(modified, modified))
        if not catalog.db_path.is_file() or not isinstance(json.loads(catalog.settings_path.read_bytes()), dict):
            raise ValueError("Incomplete catalog")
        return Path(info["source"])


def _restore_database(catalog: CatalogPaths, source: Path) -> dict:
    with closing(sqlite3.connect(catalog.db_path)) as db:
        version = db.execute("SELECT schema_version FROM catalog_info WHERE catalog_id = 1").fetchone()
        if version != (SCHEMA_VERSION,):
            raise ValueError("Incompatible catalog")
        # Internal edits are absolute paths in several indexes. Rebase only
        # those, never relink an external original or reconcile its presence.
        old = str(source / "derived") + os.sep
        new = str(catalog.derived_dir) + os.sep
        with db:
            db.execute("UPDATE catalog_info SET catalog_path = ?", (str(catalog.root),))
            db.execute("UPDATE catalog_roots SET path = ? WHERE path = ?", (str(catalog.derived_dir), str(source / "derived")))
            for table, column in PATH_COLUMNS:
                db.execute(
                    f"UPDATE {table} SET {column} = ? || substr({column}, length(?) + 1) "
                    f"WHERE substr({column}, 1, length(?)) = ?", (new, old, old, old),
                )
        if db.execute("PRAGMA integrity_check").fetchone() != ("ok",) or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Catalog integrity check failed")
        paths = [row[0] for row in db.execute("SELECT canonical_path FROM assets ORDER BY canonical_path")]
        counts = {
            "assets": len(paths),
            "pairs": db.execute("SELECT count(*) FROM raw_pairs WHERE state = 'paired'").fetchone()[0],
            "rated": db.execute("SELECT count(*) FROM assets WHERE app_rating > 0").fetchone()[0],
            "tagged": db.execute("SELECT count(DISTINCT asset_id) FROM asset_tags").fetchone()[0],
            "collections": db.execute("SELECT count(*) FROM collections").fetchone()[0],
            "versions": db.execute("SELECT count(*) FROM resource_set_items WHERE role = 'version'").fetchone()[0],
        }

    issues: dict[str, list[str]] = {"missing": [], "offline": [], "unknown": []}
    for path, (state, details) in probe_all(paths).items():
        if state == "present" and details and stat.S_ISREG(details.st_mode):
            continue
        if path.startswith(new):
            raise ValueError("Incomplete internal edit")
        issues["missing" if state == "present" else state].append(path)
    return {"counts": counts, "issues": issues}


def rehearse(snapshot: Path) -> dict:
    work = Path(tempfile.mkdtemp(prefix="AfterFrame-")).resolve()
    catalog = CatalogPaths(work / "Restored.afcatalog")
    try:
        for folder in FOLDERS:
            (catalog.root / folder).mkdir(parents=True)
        source = _extract(snapshot, catalog)
        result = _restore_database(catalog, source)
        return {"snapshot": str(snapshot), "restored": str(catalog.root), **result}
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


def recover_catalog(root: Path, destination: Path | None, snapshot: Path | None) -> dict:
    if destination is not None:
        try:
            snapshot = create_snapshot(root, destination)
        except (OSError, ValueError, sqlite3.Error):
            return {"error": "saveFailed"}
    assert snapshot is not None
    try:
        return rehearse(snapshot)
    except (BadZipFile, KeyError, TypeError, ValueError, OSError, OverflowError, sqlite3.Error, RuntimeError):
        return {"error": "restoreFailed", "snapshot": str(snapshot)}
