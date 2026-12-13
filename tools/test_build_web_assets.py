#!/usr/bin/env python3
"""Tests for tools/build_web_assets.py.

The fixtures are synthetic and live in a temporary directory: a two-link, one-
joint model with one STL in the package, laid out like a native export
(``urdf/model.urdf`` plus ``meshes/base.stl``). trimesh is never imported, so the
suite also runs in the CI model job, where only numpy is installed.

    python3 tools/test_build_web_assets.py
"""
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

TOOL = pathlib.Path(__file__).resolve().parent / "build_web_assets.py"
sys.path.insert(0, str(TOOL.parent))

import build_web_assets  # noqa: E402  (after the path insert above)

MESH_PREFIX = "package://pib_5s/"
STL = b"solid fixture\nendsolid fixture\n"


def fixture_xml(mimic=None, mesh_prefix=MESH_PREFIX):
    """A two-link, one-joint model; ``mimic`` adds a coupling to the joint."""
    mimic_line = ""
    if mimic is not None:
        master, multiplier, offset = mimic
        mimic_line = (
            f'    <mimic joint="{master}" multiplier="{multiplier}" offset="{offset}" />\n'
        )
    return (
        "<!--URDF generated for the test fixture-->\n"
        '<robot name="pib_5s">\n'
        '  <link name="base">\n'
        "    <visual>\n"
        '      <origin xyz="0 0 0" rpy="0 0 0" />\n'
        "      <geometry>\n"
        f'        <mesh filename="{mesh_prefix}meshes/base.stl" scale="1 1 1" />\n'
        "      </geometry>\n"
        "    </visual>\n"
        "  </link>\n"
        '  <link name="tip" />\n'
        '  <joint name="knuckle" type="revolute">\n'
        '    <origin xyz="0.01 0 0" rpy="0 0 0.5" />\n'
        '    <axis xyz="-1 0 0" />\n'
        '    <parent link="base" />\n'
        '    <child link="tip" />\n'
        '    <limit effort="1" velocity="1" lower="0" upper="1.5708" />\n'
        f"{mimic_line}"
        "  </joint>\n"
        "</robot>\n"
    )


class Fixture:
    """A temporary export directory: `urdf/model.urdf` plus `meshes/base.stl`."""

    def __init__(self, root):
        self.root = pathlib.Path(root)
        (self.root / "urdf").mkdir(parents=True, exist_ok=True)
        self.meshes = self.root / "meshes"
        self.meshes.mkdir(parents=True, exist_ok=True)
        self.urdf = self.root / "urdf" / "model.urdf"

    def write(self, xml, mesh_files=True):
        self.urdf.write_text(xml, encoding="utf-8")
        if mesh_files:
            (self.meshes / "base.stl").write_bytes(STL)
        return self


class BuildWebAssetsTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = pathlib.Path(self._tmp.name)
        self.fixture = Fixture(self.tmp / "pib_5s")
        self.addCleanup(self._tmp.cleanup)

    def run_tool(self, *args):
        return subprocess.run(
            [sys.executable, str(TOOL), *map(str, args)],
            capture_output=True,
            text=True,
        )

    def run_check(self, *args):
        return self.run_tool(
            "--urdf", self.fixture.urdf,
            "--package-root", self.fixture.root,
            "--mesh-prefix", MESH_PREFIX,
            "--check",
            *args,
        )

    # 1 -------------------------------------------------------------------
    def test_mimic_reaches_the_model_json_joint(self):
        self.fixture.write(fixture_xml(mimic=("knuckle", "0.7222222222222222", "0")))
        joints = build_web_assets.joint_entries(
            build_web_assets.parse_urdf(self.fixture.urdf)
        )

        self.assertEqual(len(joints), 1)
        self.assertEqual(
            joints[0]["mimic"],
            {"joint": "knuckle", "multiplier": 13 / 18, "offset": 0.0},
        )
        self.assertIsInstance(joints[0]["mimic"]["multiplier"], float)
        self.assertIsInstance(joints[0]["mimic"]["offset"], float)
        # The rest of the joint entry keeps the released shape.
        self.assertEqual(joints[0]["name"], "knuckle")
        self.assertEqual(joints[0]["type"], "revolute")
        self.assertEqual(joints[0]["parent"], "base")
        self.assertEqual(joints[0]["child"], "tip")
        self.assertEqual(joints[0]["axis"], [-1.0, 0.0, 0.0])
        self.assertEqual(joints[0]["origin"]["xyz"], [0.01, 0.0, 0.0])
        self.assertEqual(joints[0]["limit"], {"lower": 0.0, "upper": 1.5708})
        json.dumps(joints)

        offset = build_web_assets.parse_urdf(self.fixture.urdf)
        offset.find("joint").find("mimic").set("offset", "0.25")
        self.assertEqual(build_web_assets.joint_entries(offset)[0]["mimic"]["offset"], 0.25)

    # 2 -------------------------------------------------------------------
    def test_check_passes_on_a_synthetic_export(self):
        # A joint needs a parent and a child link, so the smallest valid fixture
        # is two links. One STL, one joint, one mimic.
        self.fixture.write(fixture_xml(mimic=("knuckle", "1", "0")))
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2 links, 1 joints, 1 mimic", result.stdout)
        self.assertIn("1 distinct meshes", result.stdout)
        self.assertIn("RESULT: PASS", result.stdout)
        # --check writes nothing: the fixture directory is untouched.
        self.assertEqual(sorted(p.name for p in self.tmp.iterdir()), ["pib_5s"])
        self.assertEqual(sorted(p.name for p in self.fixture.root.iterdir()),
                         ["meshes", "urdf"])

    # 3 -------------------------------------------------------------------
    def test_check_fails_on_a_missing_mesh(self):
        self.fixture.write(fixture_xml(), mesh_files=False)
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("meshes/base.stl", result.stderr)
        self.assertIn("RESULT: FAIL", result.stdout)

    # 4 -------------------------------------------------------------------
    def test_check_fails_on_a_wrong_prefix(self):
        self.fixture.write(fixture_xml(mesh_prefix="package://other_robot/"))
        result = self.run_check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("package://other_robot/meshes/base.stl", result.stderr)
        self.assertIn(f"is not under {MESH_PREFIX}", result.stderr)

    # 5 -------------------------------------------------------------------
    def test_joint_without_mimic_has_no_mimic_key(self):
        self.fixture.write(fixture_xml())
        joints = build_web_assets.joint_entries(
            build_web_assets.parse_urdf(self.fixture.urdf)
        )

        self.assertEqual(len(joints), 1)
        self.assertNotIn("mimic", joints[0])
        self.assertEqual(
            sorted(joints[0]),
            ["axis", "child", "limit", "name", "origin", "parent", "type"],
        )
        self.assertIn("0 mimic", self.run_check().stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
