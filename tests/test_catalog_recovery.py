"""Drill a snapshot with its source gone, including WAL-only changes and a real crop."""
from __future__ import annotations

import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from zipfile import ZipFile

from media_workspace.catalog import CatalogPaths, ensure_catalog
from media_workspace.catalog_recovery import create_snapshot, recover_catalog, rehearse
from media_workspace.db import (
    add_asset_tags,
    add_collection_items,
    connect,
    create_collection,
    init_db,
    set_asset_flag,
    set_asset_rating,
    set_catalog_path,
)
from media_workspace.derived import create_derived_crop
from media_workspace.reverse_lookup import resolve_image_batch

RAW = Path(__file__).resolve().parents[1] / "apps/desktop/e2e/fixtures/raw"


class CatalogRecoveryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.catalog = ensure_catalog(self.folder / "春游_%.afcatalog")
        self.db = connect(self.catalog.db_path)
        self.addCleanup(self.db.close)
        init_db(self.db)
        set_catalog_path(self.db, self.catalog.root)

    def test_live_snapshot_survives_loss_of_catalog(self):
        db = self.db
        originals = [self.folder / f"shot.{ext}" for ext in ("jpg", "dng")]
        for file in originals:
            shutil.copyfile(RAW / ("luna-morning" + file.suffix), file)
        resolve_image_batch(db, originals)
        jpg, raw = db.execute("SELECT image_asset_id, raw_asset_id FROM raw_pairs").fetchone()
        create_derived_crop(db, self.catalog, jpg, "1:1")
        edit = next(self.catalog.derived_dir.iterdir())
        edit_bytes = edit.read_bytes()
        modified = edit.stat().st_mtime_ns
        collection = create_collection(db, "收藏")
        add_collection_items(db, collection["collection_id"], [jpg])
        add_asset_tags(db, [jpg, raw], ["日出"])
        set_asset_flag(db, [jpg, raw], "pick")
        set_asset_rating(db, [jpg, raw], 5)
        self.catalog.settings_path.write_bytes(b'{"version":1,"pairs":true}')
        rows = list(db.iterdump())
        before = {p: p.read_bytes() for p in self.catalog.root.rglob("*") if p.is_file() and not p.name.endswith("-shm")}
        self.assertIn(Path(str(self.catalog.db_path) + "-wal"), before)
        snapshot = create_snapshot(self.catalog.root, self.folder)
        self.assertRegex(snapshot.name, r"春游_%-[0-9]{4}-[0-9]{2}-[0-9]{2}_")
        self.assertNotEqual(snapshot, create_snapshot(self.catalog.root, self.folder))
        self.assertEqual(rows, list(db.iterdump()))
        for path, contents in before.items():
            self.assertEqual(contents, path.read_bytes(), path)
        db.close()
        shutil.rmtree(self.catalog.root)
        originals[1].unlink()
        report = rehearse(snapshot)
        restored = CatalogPaths(Path(report["restored"]))
        self.addCleanup(shutil.rmtree, restored.root.parent)
        self.assertFalse(self.catalog.root.exists())
        self.assertEqual(report["issues"], {"missing": [str(originals[1])], "offline": [], "unknown": []})
        self.assertEqual(report["counts"], {"assets": 3, "pairs": 1, "rated": 2, "tagged": 2, "collections": 1, "versions": 1})
        self.assertEqual(restored.settings_path.read_bytes(), before[self.catalog.settings_path])
        self.assertEqual((restored.derived_dir / edit.name).read_bytes(), edit_bytes)
        self.assertEqual((restored.derived_dir / edit.name).stat().st_mtime_ns, modified)
        with closing(sqlite3.connect(restored.db_path)) as recovered:
            self.assertEqual(recovered.execute("SELECT catalog_path FROM catalog_info").fetchone()[0], str(restored.root))
            # Every record, including ids, version links, ratings, tags,
            # collection membership and missing-file flags, survives unchanged.
            expected = [row.replace(str(self.catalog.root), str(restored.root)) for row in rows]
            self.assertEqual(expected, list(recovered.iterdump()))

    def test_never_writes_inside_catalog_or_follows_symlinks(self):
        with self.assertRaises(ValueError):
            create_snapshot(self.catalog.root, self.catalog.derived_dir)
        try:
            (self.catalog.derived_dir / "link").symlink_to(self.folder, target_is_directory=True)
        except OSError:
            self.skipTest("Cannot create symlinks")
        with self.assertRaises(ValueError):
            create_snapshot(self.catalog.root, self.folder)
        self.assertFalse(list(self.folder.glob("*.afsnapshot")))

    def test_missing_source_is_not_initialized_and_partial_archive_is_removed(self):
        missing = self.folder / "lost.afcatalog"
        self.assertEqual(recover_catalog(missing, self.folder, None), {"error": "saveFailed"})
        self.assertFalse(missing.exists())
        self.catalog.settings_path.unlink()
        self.assertEqual(recover_catalog(self.catalog.root, self.folder, None), {"error": "saveFailed"})
        self.assertFalse(self.catalog.settings_path.exists())
        self.assertFalse(list(self.folder.glob("*.afsnapshot")))

    def test_rejected_snapshots_never_write_outside_the_trial(self):
        snapshot = create_snapshot(self.catalog.root, self.folder)
        sentinel = self.folder / "existing"
        sentinel.write_text("keep")
        with ZipFile(snapshot, "a") as archive:
            archive.writestr("derived/../../outside", "bad")
            archive.writestr(str(sentinel), "bad")
        before = snapshot.read_bytes()
        self.assertEqual(recover_catalog(self.catalog.root, None, snapshot)["error"], "restoreFailed")
        self.assertEqual(snapshot.read_bytes(), before)
        self.assertEqual(sentinel.read_text(), "keep")
        snapshot.write_bytes(b"truncated")
        self.assertEqual(recover_catalog(self.catalog.root, None, snapshot)["error"], "restoreFailed")
