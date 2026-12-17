"""Release contract for the two real models. Run with python -S, before installing mesh tools."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import build_native_bundles as bundles
import native_assets as assets


class NativeAssetsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "dist"
        for directory in ("models", "joints", "urdf"):
            shutil.copytree(assets.ROOT / directory, self.root / directory)
        self.edu = self.root / "models" / "pib5edu"

    def test_release_from_git_matches_both_models_and_is_repeatable(self):
        tag = "v1.2.3"
        with patch.object(bundles, "bake_variant", side_effect=AssertionError("unexpected CAD bake")):
            assets.pack(self.root, tag, self.out)
            # Simulate another checkout where all file modification times changed.
            for path in (self.root / "models").rglob("*"):
                os.utime(path, (1000000000, 1000000000))
            assets.pack(self.root, tag, self.root / "repeat")

        self.assertEqual(len(list(self.out.iterdir())), 4)
        for spec in bundles.VARIANTS:
            web = self.root / "models" / spec.name
            archive = self.out / f"robot-model-{tag}-{spec.name}.zip"
            self.assertEqual(archive.read_bytes(), (self.root / "repeat" / archive.name).read_bytes())
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            self.assertEqual(archive.with_suffix(".zip.sha256").read_text(),
                             f"{digest}  {archive.name}\n")
            with zipfile.ZipFile(archive) as z:
                version = json.loads(z.read("version.json"))
                self.assertEqual(version["variant"], spec.name)
                self.assertEqual(version["version"], tag)
                self.assertEqual((version["links"], version["joints"]), (45, 44))
                model = json.loads(z.read("model.json"))
                self.assertEqual(sum("mimic" in j for j in model["joints"]), 16)
                files = {"model.json"} | {link["mesh"] for link in model["links"]}
                self.assertEqual(set(z.namelist()), files | {"version.json"})
                for name in files:
                    self.assertEqual(z.read(name), (web / name).read_bytes(), name)

    def test_missing_edu_mesh_prevents_partial_release(self):
        next((self.edu / "meshes").glob("*.glb")).unlink()
        with self.assertRaisesRegex(ValueError, "pib5edu.*one GLB"):
            assets.pack(self.root, "v1", self.out)
        self.assertFalse(self.out.exists())

    def test_corrupted_mesh_stops_packaging(self):
        next((self.edu / "meshes").glob("*.glb")).write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "pib5edu.*checksum"):
            assets.pack(self.root, "v1", self.out)
        self.assertFalse(self.out.exists())

    def test_swapped_variants_fail(self):
        shutil.copyfile(self.edu.parent / "pib5advanced" / "model.json", self.edu / "model.json")
        with self.assertRaisesRegex(ValueError, "pib5edu.*unexpected model"):
            assets.pack(self.root, "v1", self.out)

    def test_changed_source_pin_requires_refresh(self):
        manifest = self.edu / "manifest.json"
        info = json.loads(manifest.read_bytes())
        info["sourceSha256"] = "0" * 64
        manifest.write_text(json.dumps(info))
        with self.assertRaisesRegex(ValueError, "checksum"):
            assets.pack(self.root, "v1", self.out)

    def test_refresh_rejects_unverified_zip_without_changing_checkout(self):
        source = self.root / "edu.zip"
        source.write_bytes(b"unverified export")
        with self.assertRaisesRegex(bundles.BundleError, "sha256"):
            assets.refresh(self.root, {"pib5edu": source})
        self.assertEqual((self.edu / "manifest.json").read_bytes(),
                         (assets.ROOT / "models/pib5edu/manifest.json").read_bytes())


if __name__ == "__main__":
    unittest.main(verbosity=2)
