#!/usr/bin/env python3
"""Tests for the release tooling: pack_robot_model.py, build_native_bundles.py and
release_notes.py.

The fixtures are synthetic and live in a temporary directory: a fake `web/`
directory (model.json, mapping.json, one GLB) for the packer, and the 45-link
native export from tools/test_native_model.py zipped up as each delivered
archive would be. The end-to-end pipeline runs with only the trimesh bake
stubbed out, so both archives and both `.sha256` files are checked without
trimesh, Node or network; the real bake is covered by
tools/test_build_web_assets.py and the model contract by tools/test_native_model.py.

    python3 tools/test_native_bundles.py
"""
import contextlib
import hashlib
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

TOOLS = pathlib.Path(__file__).resolve().parent
PACK = TOOLS / "pack_robot_model.py"
BUNDLES = TOOLS / "build_native_bundles.py"
NOTES = TOOLS / "release_notes.py"

sys.path.insert(0, str(TOOLS))

import build_native_bundles  # noqa: E402  (after the path insert above)
import release_notes  # noqa: E402

GLB = b"glTF\x02\x00\x00\x00fixture"


def load_test_native_model():
    """tools/test_native_model.py as a module, for its export fixture."""
    spec = importlib.util.spec_from_file_location(
        "test_native_model_fixture", TOOLS / "test_native_model.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


native_fixture = load_test_native_model()


def run_tool(tool, *args):
    return subprocess.run(
        [sys.executable, str(tool), *map(str, args)],
        capture_output=True,
        text=True,
    )


class WebFixture:
    """A `web/` directory as build_web_assets.py leaves it."""

    def __init__(self, root):
        self.root = pathlib.Path(root)
        (self.root / "meshes").mkdir(parents=True, exist_ok=True)
        self.model = self.root / "model.json"

    def write(self, joints=48, mapping=True):
        model = {
            "name": "pib",
            "build": "abcdef123456",
            "links": [{"name": "root", "mesh": "meshes/root.glb", "parts": ["root"]}],
            "joints": [
                {"name": f"joint_{i}", "type": "revolute", "parent": "root",
                 "child": "root", "origin": {"xyz": [0, 0, 0], "rpy": [0, 0, 0]},
                 "axis": [1, 0, 0], "limit": {"lower": -1, "upper": 1}}
                for i in range(joints)
            ],
            "stats": {"links": 1, "joints": joints, "triangles": 12},
        }
        if mapping:
            model["joints"][0]["mimic"] = {"joint": "joint_1", "multiplier": 13 / 18,
                                           "offset": 0.0}
        self.model.write_text(json.dumps(model), encoding="utf-8")
        (self.root / "meshes" / "root.glb").write_bytes(GLB)
        if mapping:
            (self.root / "mapping.json").write_text('{"schemaVersion": 1}\n', encoding="utf-8")
        return self


class PackRobotModelTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def pack(self, *args):
        return run_tool(PACK, *args)

    def version_of(self, archive):
        with zipfile.ZipFile(archive) as zf:
            return json.loads(zf.read("version.json")), sorted(zf.namelist())

    # 1 -------------------------------------------------------------------
    def test_native_bundle_has_no_mapping_and_a_variant(self):
        web = WebFixture(self.tmp / "web").write(joints=44, mapping=False)
        out = self.tmp / "dist" / "robot-model-v0.2.0-pib5advanced.zip"

        result = self.pack("--version", "v0.2.0", "--variant", "pib5advanced",
                           "--no-mapping", "--web", web.root, "--out", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("missing", result.stderr)

        version, names = self.version_of(out)
        self.assertNotIn("mapping.json", names)
        self.assertIn("model.json", names)
        self.assertIn("meshes/root.glb", names)
        self.assertEqual(version["variant"], "pib5advanced")
        self.assertEqual(version["version"], "v0.2.0")
        self.assertEqual(version["joints"], 44)
        self.assertEqual(version["modelBuild"], "abcdef123456")

        # The sha256 map covers exactly what is in the archive, and the digests match.
        self.assertEqual(sorted(version["sha256"]), ["model.json"])
        with zipfile.ZipFile(out) as zf:
            model_bytes = zf.read("model.json")
        self.assertEqual(version["sha256"]["model.json"],
                         hashlib.sha256(model_bytes).hexdigest())

        report = json.loads(result.stdout)
        self.assertEqual(report["variant"], "pib5advanced")
        self.assertEqual(report["sha256"], hashlib.sha256(out.read_bytes()).hexdigest())

    # 2 -------------------------------------------------------------------
    def test_native_bundle_does_not_need_mapping_json_to_exist(self):
        web = WebFixture(self.tmp / "web").write(joints=44, mapping=False)
        out = self.tmp / "out.zip"
        result = self.pack("--version", "v0.2.0", "--variant", "pib5edu",
                           "--no-mapping", "--web", web.root, "--out", out,
                           "--mapping", self.tmp / "does-not-exist.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        version, _ = self.version_of(out)
        self.assertEqual(version["variant"], "pib5edu")
        self.assertEqual(sorted(version["sha256"]), ["model.json"])

    # 3 -------------------------------------------------------------------
    def test_legacy_pack_is_unchanged(self):
        web = WebFixture(self.tmp / "web").write(joints=48, mapping=True)
        out = self.tmp / "dist" / "robot-model-v0.1.1.zip"
        result = self.pack("--version", "v0.1.1", "--web", web.root, "--out", out)
        self.assertEqual(result.returncode, 0, result.stderr)

        version, names = self.version_of(out)
        self.assertEqual(
            names, ["mapping.json", "meshes/root.glb", "model.json", "version.json"]
        )
        # No new keys sneak into a legacy version.json.
        self.assertEqual(
            sorted(version),
            ["joints", "links", "modelBuild", "sha256", "version"],
        )
        self.assertNotIn("variant", version)
        self.assertEqual(sorted(version["sha256"]), ["mapping.json", "model.json"])
        with zipfile.ZipFile(out) as zf:
            self.assertEqual(
                version["sha256"]["mapping.json"],
                hashlib.sha256(zf.read("mapping.json")).hexdigest(),
            )
        self.assertNotIn("variant", json.loads(result.stdout))

    # 4 -------------------------------------------------------------------
    def test_legacy_pack_still_requires_mapping(self):
        web = WebFixture(self.tmp / "web").write(mapping=False)
        result = self.pack("--version", "v0.1.1", "--web", web.root,
                           "--mapping", self.tmp / "no-mapping.json",
                           "--out", self.tmp / "out.zip")
        self.assertEqual(result.returncode, 2)
        self.assertIn("missing", result.stderr)
        self.assertIn("no-mapping.json", result.stderr)

    # 5 -------------------------------------------------------------------
    def test_missing_meshes_still_fails(self):
        web = WebFixture(self.tmp / "web").write(joints=44, mapping=False)
        for glb in (web.root / "meshes").glob("*.glb"):
            glb.unlink()
        result = self.pack("--version", "v0.2.0", "--no-mapping", "--variant", "pib5advanced",
                           "--web", web.root, "--out", self.tmp / "out.zip")
        self.assertEqual(result.returncode, 2)
        self.assertIn("missing meshes", result.stderr)


class NativeExportFixture:
    """A delivered export archive: `<package>/urdf/<urdf>` plus `<package>/meshes/*`."""

    def __init__(self, root):
        self.root = pathlib.Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def directory(self, spec, *, glb=False):
        """The extracted export of one variant: `<root>/<package>/urdf|meshes`."""
        fixture = native_fixture.Fixture(
            self.root / spec.package_name, urdf_name=spec.urdf_name.removesuffix(".urdf")
        )
        if spec.name == "pib5edu":
            xml = native_fixture.fixture_xml(
                mesh_prefix=native_fixture.EDU_MESH_PREFIX, robot_name="pib"
            )
        else:
            xml = native_fixture.fixture_xml()
        fixture.write(xml.replace(".stl", ".glb") if glb else xml)
        return fixture.root

    def build(self, spec, path, *, glb=False):
        """Zip one variant's export, laid out exactly like the delivered archive."""
        export = self.directory(spec, glb=glb)
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
            for file in sorted(export.rglob("*")):
                if file.is_file():
                    zf.write(file, file.relative_to(self.root).as_posix())
        return pathlib.Path(path)


class BuildNativeBundlesTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        exports = NativeExportFixture(self.tmp / "exports")
        self.advanced = exports.build(
            build_native_bundles.VARIANTS[0], self.tmp / "advanced.zip"
        )
        self.edu = exports.build(build_native_bundles.VARIANTS[1], self.tmp / "edu.zip")

    def run_bundles(self, *args):
        return run_tool(BUNDLES, *args)

    # 1 -------------------------------------------------------------------
    def test_pinned_source_hashes_are_documented(self):
        self.assertEqual(
            build_native_bundles.ADVANCED_ARCHIVE_SHA256,
            "462af53b9b4375fe28693c8bc6b0e70a60d35e19944125280385f0e4ac72e800",
        )
        self.assertEqual(
            build_native_bundles.EDU_ARCHIVE_SHA256,
            "65f59d1140276ebe6568faef8a75a53f668a5e2d11f13cdc751272196c2e553a",
        )
        specs = {spec.name: spec for spec in build_native_bundles.VARIANTS}
        self.assertEqual(specs["pib5advanced"].package_name, "pib_5s")
        self.assertEqual(specs["pib5advanced"].archive_rel(), "pib_5s/urdf/pib_5s.urdf")
        self.assertEqual(specs["pib5advanced"].urdf_rel(), "urdf/pib_5s.urdf")
        self.assertEqual(specs["pib5edu"].package_name, "pib")
        self.assertEqual(specs["pib5edu"].archive_rel(), "pib/urdf/pib.urdf")
        self.assertEqual(specs["pib5edu"].urdf_rel(), "urdf/pib.urdf")

    def test_verified_archive_can_have_a_temporary_download_name(self):
        for spec in build_native_bundles.VARIANTS:
            info = {"path": "/tmp/download.zip", "kind": "zip", "verified": True}
            self.assertEqual(build_native_bundles.source_archive(spec, info), spec.archive_name)
            info["verified"] = False
            self.assertEqual(build_native_bundles.source_archive(spec, info), "download.zip")
            info["kind"] = "directory"
            self.assertIsNone(build_native_bundles.source_archive(spec, info))

    def test_glb_plan_follows_meshes_even_for_renamed_exports(self):
        exports = NativeExportFixture(self.tmp / "glb-exports")
        adv, edu = [exports.build(spec, self.tmp / f"{spec.name}.zip", glb=True)
                    for spec in build_native_bundles.VARIANTS]
        args = ["--version", "v-local", "--edu", edu, "--dry-run", "--allow-unverified"]
        result = self.run_bundles(*args, "--advanced", adv)
        self.assertEqual(result.returncode, 0, result.stderr)
        for entry in json.loads(result.stdout)["variants"]:
            self.assertIn("--pib-finish --pib-exterior", entry["steps"][1])
        edu_only = self.run_bundles(*args, "--edu-only", "--no-optimize")
        self.assertEqual(edu_only.returncode, 0, edu_only.stderr)
        entry, = json.loads(edu_only.stdout)["variants"]
        self.assertEqual(entry["variant"], "pib5edu")
        self.assertIn("--pib-finish --no-optimize", entry["steps"][1])
        self.assertNotIn("--pib-exterior", entry["steps"][1])

    # 2 -------------------------------------------------------------------
    def test_dry_run_reads_both_exports_and_writes_nothing(self):
        out_dir = self.tmp / "dist"
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", self.advanced,
            "--edu", self.edu,
            "--out-dir", out_dir,
            "--allow-unverified",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("RESULT: PASS", result.stderr)
        self.assertFalse(out_dir.exists(), "a dry run must not create the output directory")

        summary = json.loads(result.stdout)
        self.assertEqual(summary["version"], "v0.2.0")
        self.assertTrue(summary["dryRun"])
        by_variant = {entry["variant"]: entry for entry in summary["variants"]}
        self.assertEqual(sorted(by_variant), ["pib5advanced", "pib5edu"])
        for name, package in (("pib5advanced", "pib_5s"), ("pib5edu", "pib")):
            entry = by_variant[name]
            self.assertEqual(entry["packageName"], package)
            self.assertEqual(entry["links"], 45)
            self.assertEqual(entry["joints"], 44)
            self.assertEqual(entry["driven"], 26)
            self.assertEqual(entry["followers"], 18)
            self.assertEqual(entry["mimic"], 16)
            self.assertEqual(entry["meshes"], 45)
            self.assertTrue(entry["steps"])
            self.assertNotIn("--pib-finish", entry["steps"][1])
            self.assertTrue(
                entry["archive"].endswith(f"robot-model-v0.2.0-{name}.zip"), entry["archive"]
            )

    # 3 -------------------------------------------------------------------
    def test_dry_run_accepts_an_extracted_directory(self):
        exports = NativeExportFixture(self.tmp / "extracted")
        advanced_zip = self.advanced
        with zipfile.ZipFile(advanced_zip) as zf:
            zf.extractall(exports.root)
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", exports.root,
            "--edu", self.edu,
            "--out-dir", self.tmp / "dist",
            "--allow-unverified",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        advanced = summary["variants"][0]
        self.assertEqual(advanced["source"]["kind"], "directory")
        self.assertIsNone(advanced["source"]["sha256"])
        self.assertTrue(advanced["source"]["urdf"].endswith("pib_5s/urdf/pib_5s.urdf"))

    # 3b ------------------------------------------------------------------
    def test_dry_run_accepts_the_package_root_itself(self):
        # Pointing at `<export>/pib_5s` (not its parent) falls back to `urdf/pib_5s.urdf`.
        package_root = self.tmp / "exports" / "pib_5s"
        self.assertTrue((package_root / "urdf" / "pib_5s.urdf").is_file())
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", package_root,
            "--edu", self.edu,
            "--out-dir", self.tmp / "dist",
            "--allow-unverified",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        advanced = json.loads(result.stdout)["variants"][0]
        self.assertEqual(pathlib.Path(advanced["source"]["packageRoot"]), package_root)
        self.assertEqual(pathlib.Path(advanced["source"]["urdf"]),
                         package_root / "urdf" / "pib_5s.urdf")
        self.assertEqual(advanced["meshes"], 45)

    # 3c ------------------------------------------------------------------
    def test_export_without_the_urdf_is_named(self):
        empty = self.tmp / "empty-export"
        empty.mkdir()
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", empty,
            "--edu", self.edu,
            "--allow-unverified",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("no pib_5s.urdf in", result.stderr)
        self.assertIn("urdf/pib_5s.urdf", result.stderr)

    # 4 -------------------------------------------------------------------
    def test_hash_mismatch_is_rejected(self):
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", self.advanced,
            "--edu", self.edu,
            "--out-dir", self.tmp / "dist",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("RESULT: FAIL", result.stderr)
        self.assertIn("pib5advanced", result.stderr)
        actual = hashlib.sha256(self.advanced.read_bytes()).hexdigest()
        self.assertIn(actual, result.stderr)
        self.assertIn(build_native_bundles.ADVANCED_ARCHIVE_SHA256, result.stderr)
        self.assertIn("--allow-unverified", result.stderr)

    # 5 -------------------------------------------------------------------
    def test_edu_hash_mismatch_is_rejected_after_advanced_passes(self):
        with zipfile.ZipFile(self.advanced) as archive:
            archive.extractall(self.tmp / "unpacked")
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", self.tmp / "unpacked",
            "--edu", self.edu,
            "--out-dir", self.tmp / "dist",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn(build_native_bundles.EDU_ARCHIVE_SHA256, result.stderr)

    # 6 -------------------------------------------------------------------
    def test_missing_export_is_named(self):
        result = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", self.tmp / "nope.zip",
            "--edu", self.edu,
            "--dry-run",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("no export at", result.stderr)

    # 7 -------------------------------------------------------------------
    def test_unusable_version_is_refused(self):
        result = self.run_bundles(
            "--version", "../v0.2.0",
            "--advanced", self.advanced,
            "--edu", self.edu,
            "--allow-unverified",
            "--dry-run",
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("not usable in a file name", result.stderr)

    # 8 -------------------------------------------------------------------
    def test_sidecar_line_matches_sha256sum_format(self):
        path = self.tmp / "robot-model-v0.2.0-pib5advanced.zip"
        path.write_bytes(b"archive bytes")
        digest, sidecar = build_native_bundles.write_sha256(path)
        self.assertEqual(sidecar.name, path.name + ".sha256")
        self.assertEqual(
            sidecar.read_text(encoding="utf-8"),
            f"{hashlib.sha256(b'archive bytes').hexdigest()}  {path.name}\n",
        )
        self.assertEqual(digest, hashlib.sha256(b"archive bytes").hexdigest())


STUB_BAKE = '''\
"""Stand-in for build_web_assets.py: writes model.json plus one GLB per link.

The real bake needs trimesh, the CI model job installs numpy only. Everything
the bundle pipeline reads back - the joints with their mimic, the mesh count and
the build stamp - is written here from the URDF the previous step produced.
"""
import argparse
import json
import pathlib
import xml.etree.ElementTree as ET

ap = argparse.ArgumentParser()
ap.add_argument("--urdf", required=True)
ap.add_argument("--package-root", required=True)
ap.add_argument("--mesh-prefix", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--no-optimize", action="store_true")
args = ap.parse_args()
if not args.no_optimize:
    raise SystemExit("stub bake expects --no-optimize")

robot = ET.parse(args.urdf).getroot()
out = pathlib.Path(args.out)
(out / "meshes").mkdir(parents=True, exist_ok=True)
links = []
for link in robot.findall("link"):
    name = link.get("name")
    (out / "meshes" / f"{name}.glb").write_bytes(b"glTF\\x02\\x00\\x00\\x00stub")
    links.append({"name": name, "mesh": f"meshes/{name}.glb", "parts": [name]})
joints = []
for joint in robot.findall("joint"):
    mimic = joint.find("mimic")
    entry = {"name": joint.get("name"), "type": joint.get("type"), "parent": "x",
             "child": "y", "origin": {"xyz": [0, 0, 0], "rpy": [0, 0, 0]},
             "axis": [1, 0, 0], "limit": {"lower": -1, "upper": 1}}
    if mimic is not None:
        entry["mimic"] = {"joint": mimic.get("joint"),
                          "multiplier": float(mimic.get("multiplier")),
                          "offset": float(mimic.get("offset"))}
    joints.append(entry)
model = {"name": robot.get("name"), "build": "stub12345678", "links": links,
         "joints": joints, "stats": {"links": len(links), "joints": len(joints),
                                     "triangles": 0}}
(out / "model.json").write_text(json.dumps(model), encoding="utf-8")
print(f"stub bake: {len(links)} links, {len(joints)} joints -> {out}")
'''


class FullPipelineTest(unittest.TestCase):
    """Both variants end to end, with only the trimesh bake stubbed out."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        exports = NativeExportFixture(self.tmp / "exports")
        self.advanced = exports.build(
            build_native_bundles.VARIANTS[0], self.tmp / "advanced.zip"
        )
        self.edu = exports.build(build_native_bundles.VARIANTS[1], self.tmp / "edu.zip")
        self.stub = self.tmp / "stub_build_web_assets.py"
        self.stub.write_text(STUB_BAKE, encoding="utf-8")

    def run_bundles(self, *args):
        original = build_native_bundles.BUILD_WEB_ASSETS
        build_native_bundles.BUILD_WEB_ASSETS = self.stub
        out, err = io.StringIO(), io.StringIO()
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = build_native_bundles.main([str(arg) for arg in args])
        finally:
            build_native_bundles.BUILD_WEB_ASSETS = original
        return code, out.getvalue(), err.getvalue()

    # 1 -------------------------------------------------------------------
    def test_both_archives_and_sidecars_are_written(self):
        out_dir = self.tmp / "dist"
        code, stdout, stderr = self.run_bundles(
            "--version", "v0.2.0",
            "--advanced", self.advanced,
            "--edu", self.edu,
            "--out-dir", out_dir,
            "--allow-unverified",
            "--no-optimize",
        )
        self.assertEqual(code, 0, stderr)
        self.assertIn("RESULT: PASS", stderr)

        summary = json.loads(stdout)
        self.assertFalse(summary["dryRun"])
        by_variant = {entry["variant"]: entry for entry in summary["variants"]}
        self.assertEqual(sorted(by_variant), ["pib5advanced", "pib5edu"])

        for name, package in (("pib5advanced", "pib_5s"), ("pib5edu", "pib")):
            entry = by_variant[name]
            archive = out_dir / f"robot-model-v0.2.0-{name}.zip"
            self.assertEqual(pathlib.Path(entry["archive"]), archive)
            self.assertTrue(archive.is_file(), archive)

            # The sidecar is what `sha256sum -c` expects and what the release uploads.
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            self.assertEqual(entry["sha256"], digest)
            sidecar = archive.with_name(archive.name + ".sha256")
            self.assertEqual(sidecar.read_text(encoding="utf-8"),
                             f"{digest}  {archive.name}\n")
            self.assertEqual(entry["bytes"], archive.stat().st_size)

            # Counts come from the build, and match the model contract.
            self.assertEqual(entry["packageName"], package)
            self.assertEqual(entry["sourceArchive"],
                             "advanced.zip" if name == "pib5advanced" else "edu.zip")
            self.assertEqual(entry["links"], 45)
            self.assertEqual(entry["joints"], 44)
            self.assertEqual(entry["driven"], 26)
            self.assertEqual(entry["followers"], 18)
            self.assertEqual(entry["mimic"], 16)
            self.assertEqual(entry["meshes"], 45)

            with zipfile.ZipFile(archive) as zf:
                names = zf.namelist()
                version = json.loads(zf.read("version.json"))
                model = json.loads(zf.read("model.json"))
                self.assertNotIn("mapping.json", names)
                self.assertEqual(version["variant"], name)
                self.assertEqual(version["version"], "v0.2.0")
                self.assertEqual(sorted(version["sha256"]), ["model.json"])
                self.assertEqual(
                    version["sha256"]["model.json"],
                    hashlib.sha256(zf.read("model.json")).hexdigest(),
                )
                self.assertEqual(len(names), 2 + 45)
            self.assertEqual(len(model["joints"]), 44)
            self.assertEqual(sum(1 for j in model["joints"] if "mimic" in j), 16)

    # 2 -------------------------------------------------------------------
    def test_unverified_run_reports_it_and_a_verified_run_rejects_the_fixture(self):
        out_dir = self.tmp / "dist"
        code, _stdout, stderr = self.run_bundles(
            "--version", "v0.2.0", "--advanced", self.advanced, "--edu", self.edu,
            "--out-dir", out_dir, "--allow-unverified", "--no-optimize",
        )
        self.assertEqual(code, 0, stderr)
        self.assertIn("sha256 not checked", stderr)

        rejected = self.tmp / "rejected"
        code, _stdout, stderr = self.run_bundles(
            "--version", "v0.2.0", "--advanced", self.advanced, "--edu", self.edu,
            "--out-dir", rejected, "--no-optimize",
        )
        self.assertEqual(code, 1)
        self.assertIn(build_native_bundles.ADVANCED_ARCHIVE_SHA256, stderr)
        self.assertFalse(rejected.exists())

    # 3 -------------------------------------------------------------------
    def test_failing_bake_stops_the_bundle(self):
        broken = self.tmp / "broken_bake.py"
        broken.write_text("raise SystemExit(3)\n", encoding="utf-8")
        original = build_native_bundles.BUILD_WEB_ASSETS
        build_native_bundles.BUILD_WEB_ASSETS = broken
        err = io.StringIO()
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
                code = build_native_bundles.main([
                    "--version", "v0.2.0",
                    "--advanced", str(self.advanced),
                    "--edu", str(self.edu),
                    "--out-dir", str(self.tmp / "dist"),
                    "--allow-unverified", "--no-optimize",
                ])
        finally:
            build_native_bundles.BUILD_WEB_ASSETS = original
        self.assertEqual(code, 1)
        self.assertIn("web assets failed with exit 3", err.getvalue())
        self.assertFalse((self.tmp / "dist" / "robot-model-v0.2.0-pib5advanced.zip").exists())


class ReleaseNotesTest(unittest.TestCase):
    def setUp(self):
        self.notes = release_notes.render("v0.2.0")

    def test_notes_without_exports_only_list_the_viewer_and_legacy_model(self):
        legacy = run_tool(NOTES, "--tag", "v0.2.0", "--legacy-only")
        self.assertEqual(legacy.returncode, 0, legacy.stderr)
        version = json.loads(release_notes.VIEW_PACKAGE.read_text(encoding="utf-8"))["version"]
        self.assertIn(f"pib-robot-view-{version}.tgz", legacy.stdout)
        self.assertIn("robot-model-v0.2.0.zip", legacy.stdout)
        for spec in build_native_bundles.VARIANTS:
            self.assertNotIn(spec.name, legacy.stdout)
            self.assertNotIn(spec.archive_name, legacy.stdout)
            self.assertNotIn(spec.archive_sha256, legacy.stdout)

    # 1 -------------------------------------------------------------------
    def test_names_both_variant_assets(self):
        self.assertIn("robot-model-v0.2.0-pib5advanced.zip", self.notes)
        self.assertIn("robot-model-v0.2.0-pib5edu.zip", self.notes)
        self.assertIn("`pib5advanced`", self.notes)
        self.assertIn("`pib5edu`", self.notes)
        # The legacy control model is still described, and not confused with the native ones.
        self.assertIn("robot-model-v0.2.0.zip", self.notes)
        self.assertIn("legacy control model, 48 joints", self.notes)

    # 2 -------------------------------------------------------------------
    def test_states_the_native_model_version_and_counts(self):
        self.assertIn("Native model version `v0.2.0`", self.notes)
        self.assertIn("45 links, 44 joints, 26 driven, 18 followers, 16 mimic", self.notes)

    # 3 -------------------------------------------------------------------
    def test_states_the_verification_caveats(self):
        self.assertIn("per-joint `verified` state", self.notes)
        self.assertIn("false", self.notes)
        self.assertIn("S8", self.notes)
        self.assertIn("PR-2390", self.notes)
        self.assertIn("not hardware-accepted", self.notes)

    # 4 -------------------------------------------------------------------
    def test_lists_both_source_hashes(self):
        self.assertIn("pib_advanced_URDF_2026-12-16_1813_Zero_GLB.zip", self.notes)
        self.assertIn(
            "462af53b9b4375fe28693c8bc6b0e70a60d35e19944125280385f0e4ac72e800", self.notes
        )
        self.assertIn("pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip", self.notes)
        self.assertIn(
            "65f59d1140276ebe6568faef8a75a53f668a5e2d11f13cdc751272196c2e553a", self.notes
        )

    # 5 -------------------------------------------------------------------
    def test_cli_writes_the_file_and_stdout_mode_is_the_same_markdown(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp) / "nested" / "release-notes.md"
            result = run_tool(NOTES, "--tag", "v0.2.0", "--out", out)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(out.read_text(encoding="utf-8"), self.notes)

        piped = run_tool(NOTES, "--tag", "v0.2.0")
        self.assertEqual(piped.returncode, 0, piped.stderr)
        self.assertEqual(piped.stdout, self.notes)

    # 6 -------------------------------------------------------------------
    def test_empty_tag_is_refused(self):
        result = run_tool(NOTES, "--tag", " ")
        self.assertEqual(result.returncode, 2)
        self.assertIn("must not be empty", result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
