#!/usr/bin/env python3
"""Tests for tools/native_model.py.

The fixture is generated here, not committed: a 45-link, 44-joint tree with the
same joint names as the native export (26 `dof_<key>` driven joints, 18 finger
followers), every joint revolute with limits, every link carrying one mesh.

    python3 tools/test_native_model.py
"""
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

TOOL = pathlib.Path(__file__).resolve().parent / "native_model.py"

LIMB_JOINTS = (
    "shoulder_vertical_{side}",
    "shoulder_horizontal_{side}",
    "upper_arm_{side}_rotation",
    "elbow_{side}",
    "lower_arm_{side}_rotation",
    "wrist_{side}",
)
FINGERS = ("index", "middle", "ring", "pinky")
MESH_PREFIX = "package://pib_5s/meshes/"
EDU_MESH_PREFIX = "package://pib/meshes/"


def joint_plan(extra_joint=False):
    """`(parent link, joint name, child link)` for the fixture, in tree order."""
    plan = [
        ("root", "dof_turn_head_motor", "head_turn_link"),
        ("root", "dof_tilt_forward_motor", "head_tilt_link"),
    ]
    counter = 0
    for side in ("left", "right"):
        parent = "root"
        for index, template in enumerate(LIMB_JOINTS):
            counter += 1
            last = index == len(LIMB_JOINTS) - 1
            child = f"palm_{side}" if last else f"limb_{counter}_{side}"
            plan.append((parent, "dof_" + template.format(side=side), child))
            parent = child
        palm = parent

        plan.append((palm, f"dof_thumb_{side}_opposition", f"thumb_base_{side}"))
        plan.append((f"thumb_base_{side}", f"dof_thumb_{side}_stretch", f"thumb_prox_{side}"))
        plan.append((f"thumb_prox_{side}", f"dof_thumb_{side}_stretch_ip", f"thumb_tip_{side}"))
        for finger in FINGERS:
            plan.append((palm, f"dof_{finger}_{side}_stretch", f"{finger}_{side}_proximal"))
            plan.append(
                (
                    f"{finger}_{side}_proximal",
                    f"dof_{finger}_{side}_stretch_pip",
                    f"{finger}_{side}_middle",
                )
            )
            plan.append(
                (
                    f"{finger}_{side}_middle",
                    f"dof_{finger}_{side}_stretch_dip",
                    f"{finger}_{side}_distal",
                )
            )

    if extra_joint:
        # Split the left wrist into two hinges: one more joint, one more link,
        # the tree stays closed.
        for index, (parent, name, child) in enumerate(plan):
            if name == "dof_wrist_left":
                plan[index] = (parent, name, "wrist_extender_left")
                plan.append(("wrist_extender_left", "dof_ghost_left", child))
                break
    return plan


def fixture_xml(
    extra_joint=False,
    renamed=None,
    mimic_on=None,
    bad_mesh_on=None,
    mesh_prefix=MESH_PREFIX,
    robot_name="pib_5s",
):
    """The native model as the exporter would write it, with optional damage."""
    renamed = renamed or {}
    links = ["root"] + [child for _, _, child in joint_plan(extra_joint)]
    attrib = ' scale="1 1 1"'
    out = [
        "<!--URDF generated for the test fixture-->",
        f'<robot name="{robot_name}">',
    ]
    for link in links:
        out.append(f'  <link name="{link}">')
        out.append("    <inertial>")
        out.append('      <mass value="1" />')
        out.append("    </inertial>")
        out.append("    <visual>")
        out.append('      <origin xyz="0 0 0" rpy="0 0 0" />')
        out.append("      <geometry>")
        prefix = mesh_prefix
        if link == bad_mesh_on:
            prefix = "package://other_robot/meshes/"
        out.append(f'        <mesh filename="{prefix}{link}.stl"{attrib} />')
        out.append("      </geometry>")
        out.append("    </visual>")
        out.append("  </link>")
    for parent, name, child in joint_plan(extra_joint):
        name = renamed.get(name, name)
        out.append(f'  <joint name="{name}" type="revolute">')
        out.append('    <origin xyz="0.01 0 0" rpy="0 0 0.5" />')
        out.append('    <axis xyz="-1 0 0" />')
        out.append(f'    <parent link="{parent}" />')
        out.append(f'    <child link="{child}" />')
        out.append('    <limit effort="1" velocity="1" lower="0" upper="1.5708" />')
        if name == mimic_on:
            out.append('    <mimic joint="dof_wrist_left" multiplier="1" offset="0" />')
        out.append("  </joint>")
    out.append("</robot>")
    return "\n".join(out) + "\n"


class Fixture:
    """A temporary export directory: `urdf/<name>.urdf` plus `meshes/*.stl`."""

    def __init__(self, root, urdf_name="pib_5s"):
        self.root = pathlib.Path(root)
        (self.root / "urdf").mkdir(parents=True, exist_ok=True)
        self.meshes = self.root / "meshes"
        self.meshes.mkdir(parents=True, exist_ok=True)
        self.urdf = self.root / "urdf" / f"{urdf_name}.urdf"

    def write(self, xml, mesh_files=True):
        self.urdf.write_text(xml, encoding="utf-8")
        if mesh_files:
            for mesh in ET.fromstring(xml).iter("mesh"):
                name = mesh.get("filename").rsplit("/", 1)[-1]
                (self.meshes / name).write_bytes(b"solid empty\nendsolid empty\n")
        return self


class NativeModelTest(unittest.TestCase):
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

    # 1 -------------------------------------------------------------------
    def test_valid_model_generates_catalogue_and_mimic(self):
        self.fixture.write(fixture_xml())

        checked = self.run_tool(
            "--urdf", self.fixture.urdf, "--package", self.fixture.root, "--check"
        )
        self.assertEqual(checked.returncode, 0, checked.stderr)
        self.assertIn("45 links, 44 joints, 26 driven, 18 followers", checked.stdout)

        out_urdf = self.tmp / "out" / "pib_5s.generated.urdf"
        out_catalogue = self.tmp / "out" / "pib5s.catalogue.json"
        built = self.run_tool(
            "--urdf",
            self.fixture.urdf,
            "--package",
            self.fixture.root,
            "--out-urdf",
            out_urdf,
            "--out-catalogue",
            out_catalogue,
        )
        self.assertEqual(built.returncode, 0, built.stderr)
        # The source export is only read.
        self.assertEqual(self.fixture.urdf.read_text(encoding="utf-8"), fixture_xml())

        generated = ET.parse(out_urdf).getroot()
        self.assertEqual(len(generated.findall("link")), 45)
        joints = {joint.get("name"): joint for joint in generated.findall("joint")}
        self.assertEqual(len(joints), 44)

        mimics = {name: j.find("mimic") for name, j in joints.items()}
        injected = {name: m for name, m in mimics.items() if m is not None}
        self.assertEqual(len(injected), 16)
        self.assertIsNone(joints["dof_thumb_left_stretch_ip"].find("mimic"))
        self.assertIsNone(joints["dof_thumb_right_stretch_ip"].find("mimic"))
        self.assertIsNone(joints["dof_elbow_left"].find("mimic"))
        self.assertIsNone(joints["dof_index_left_stretch"].find("mimic"))
        pip = injected["dof_index_left_stretch_pip"]
        dip = injected["dof_index_left_stretch_dip"]
        self.assertEqual(float(pip.get("multiplier")), 13 / 18)
        self.assertEqual(float(dip.get("multiplier")), 8 / 18)
        self.assertEqual(pip.get("joint"), "dof_index_left_stretch")
        self.assertEqual(dip.get("joint"), "dof_index_left_stretch")
        ring_pip = injected["dof_ring_right_stretch_pip"]
        self.assertEqual(ring_pip.get("joint"), "dof_ring_right_stretch")
        for mimic in injected.values():
            self.assertEqual(mimic.get("offset"), "0")

        catalogue = json.loads(out_catalogue.read_text(encoding="utf-8"))
        self.assertEqual(catalogue["schemaVersion"], 1)
        self.assertEqual(catalogue["variant"], "pib5advanced")
        self.assertEqual(
            catalogue["source"]["sha256"],
            hashlib.sha256(self.fixture.urdf.read_bytes()).hexdigest(),
        )
        self.assertEqual(len(catalogue["joints"]), 26)
        self.assertEqual(len(catalogue["followers"]), 18)
        self.assertEqual(
            catalogue["stats"], {"links": 45, "joints": 44, "driven": 26, "followers": 18}
        )

        # Geometry is read from the URDF, not typed in the catalogue.
        elbow = next(j for j in catalogue["joints"] if j["key"] == "elbow_left")
        elbow_joint = joints["dof_elbow_left"]
        self.assertEqual(elbow["urdfJoint"], "dof_elbow_left")
        self.assertEqual(elbow["type"], "revolute")
        self.assertEqual(elbow["origin"]["xyz"], [0.01, 0.0, 0.0])
        self.assertEqual(elbow["origin"]["rpy"], [0.0, 0.0, 0.5])
        self.assertEqual(elbow["axis"], [-1.0, 0.0, 0.0])
        self.assertEqual(elbow["limitsRad"], [0.0, 1.5708])
        self.assertAlmostEqual(elbow["nominalDeg"][1], 90.00021, places=6)
        self.assertIsNone(elbow["mimic"])
        self.assertEqual(
            elbow_joint.find("limit").get("upper"), str(1.5708), "fixture drifted"
        )
        self.assertEqual({j["key"] for j in catalogue["joints"]}, set(self.driven_keys()))

        followers = {f["urdfJoint"]: f for f in catalogue["followers"]}
        index_pip = followers["dof_index_left_stretch_pip"]
        self.assertEqual(index_pip["follows"], "dof_index_left_stretch")
        self.assertEqual(index_pip["ratio"], "13/18")
        self.assertEqual(index_pip["multiplier"], 13 / 18)
        middle_dip = followers["dof_middle_right_stretch_dip"]
        self.assertEqual(middle_dip["ratio"], "8/18")
        self.assertEqual(middle_dip["multiplier"], 8 / 18)
        for thumb in ("dof_thumb_left_stretch_ip", "dof_thumb_right_stretch_ip"):
            self.assertIsNone(followers[thumb]["follows"])
            self.assertEqual(followers[thumb]["multiplier"], 0.0)
            self.assertEqual(followers[thumb]["ratio"], "0")

    # 2 -------------------------------------------------------------------
    def test_missing_driven_joint_fails_with_its_name(self):
        self.fixture.write(fixture_xml(renamed={"dof_elbow_left": "dof_elbow_lft"}))
        result = self.run_tool("--urdf", self.fixture.urdf, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("expected 26 driven joints, found 25", result.stderr)
        self.assertIn("dof_elbow_left", result.stderr)

    # 3 -------------------------------------------------------------------
    def test_extra_joint_fails_with_its_name(self):
        self.fixture.write(fixture_xml(extra_joint=True))
        result = self.run_tool("--urdf", self.fixture.urdf, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("expected 44 joints, found 45", result.stderr)
        self.assertIn("dof_ghost_left", result.stderr)

    # 4 -------------------------------------------------------------------
    def test_wrong_mesh_prefix_fails_with_the_mesh_name(self):
        self.fixture.write(fixture_xml(bad_mesh_on="palm_left"), mesh_files=False)
        result = self.run_tool(
            "--urdf", self.fixture.urdf, "--package", self.fixture.root, "--check"
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("package://other_robot/meshes/palm_left.stl", result.stderr)
        self.assertIn(f"is not under {MESH_PREFIX}", result.stderr)

    # 5 -------------------------------------------------------------------
    def test_follower_without_master_fails(self):
        self.fixture.write(fixture_xml(renamed={"dof_index_left_stretch": "dof_index_left_grip"}))
        result = self.run_tool("--urdf", self.fixture.urdf, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("dof_index_left_stretch_pip follows dof_index_left_stretch", result.stderr)
        self.assertIn("not a joint", result.stderr)

    # 6 -------------------------------------------------------------------
    def test_existing_mimic_fails(self):
        self.fixture.write(fixture_xml(mimic_on="dof_wrist_left"))
        result = self.run_tool("--urdf", self.fixture.urdf, "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("dof_wrist_left", result.stderr)
        self.assertIn("already has a <mimic", result.stderr)

    # 7 -------------------------------------------------------------------
    def test_edu_package_name_and_variant(self):
        """The EDU export uses package://pib/meshes/ and variant pib5edu."""
        edu = Fixture(self.tmp / "pib", urdf_name="pib")
        edu.write(fixture_xml(mesh_prefix=EDU_MESH_PREFIX, robot_name="pib"))
        before = sorted(p.name for p in edu.root.rglob("*"))

        # The Advanced package name is the default, so the EDU export fails
        # without --package-name and the message names the expected prefix.
        default = self.run_tool(
            "--urdf", edu.urdf, "--package", edu.root, "--check"
        )
        self.assertEqual(default.returncode, 1)
        self.assertIn(f"is not under {MESH_PREFIX}", default.stderr)

        checked = self.run_tool(
            "--urdf",
            edu.urdf,
            "--package",
            edu.root,
            "--package-name",
            "pib",
            "--variant",
            "pib5edu",
            "--check",
        )
        self.assertEqual(checked.returncode, 0, checked.stderr)
        self.assertIn("45 links, 44 joints, 26 driven, 18 followers", checked.stdout)
        self.assertIn(f"prefix {EDU_MESH_PREFIX}", checked.stdout)
        self.assertIn("variant: pib5edu, package pib", checked.stdout)
        # --check writes nothing: same files as before, source untouched.
        self.assertEqual(sorted(p.name for p in edu.root.rglob("*")), before)
        self.assertEqual(
            edu.urdf.read_text(encoding="utf-8"),
            fixture_xml(mesh_prefix=EDU_MESH_PREFIX, robot_name="pib"),
        )

        out_urdf = self.tmp / "out" / "pib_edu.generated.urdf"
        out_catalogue = self.tmp / "out" / "pib5edu.catalogue.json"
        built = self.run_tool(
            "--urdf",
            edu.urdf,
            "--package",
            edu.root,
            "--package-name",
            "pib",
            "--variant",
            "pib5edu",
            "--out-urdf",
            out_urdf,
            "--out-catalogue",
            out_catalogue,
        )
        self.assertEqual(built.returncode, 0, built.stderr)

        catalogue = json.loads(out_catalogue.read_text(encoding="utf-8"))
        self.assertEqual(catalogue["variant"], "pib5edu")
        self.assertEqual(catalogue["source"]["urdf"], "pib/urdf/pib.urdf")
        self.assertEqual(len(catalogue["joints"]), 26)
        self.assertEqual(len(catalogue["followers"]), 18)
        self.assertEqual(
            catalogue["stats"], {"links": 45, "joints": 44, "driven": 26, "followers": 18}
        )
        self.assertEqual({j["key"] for j in catalogue["joints"]}, set(self.driven_keys()))

        generated = ET.parse(out_urdf).getroot()
        self.assertEqual(len(generated.findall("joint")), 44)
        self.assertEqual(len(list(generated.iter("mimic"))), 16)
        for mesh in generated.iter("mesh"):
            self.assertTrue(
                mesh.get("filename").startswith(EDU_MESH_PREFIX),
                mesh.get("filename"),
            )

        # A mesh outside the chosen package is still rejected, with the EDU prefix.
        broken = Fixture(self.tmp / "pib_broken", urdf_name="pib")
        broken.write(fixture_xml(mesh_prefix=EDU_MESH_PREFIX, bad_mesh_on="palm_left"), mesh_files=False)
        rejected = self.run_tool(
            "--urdf",
            broken.urdf,
            "--package",
            broken.root,
            "--package-name",
            "pib",
            "--check",
        )
        self.assertEqual(rejected.returncode, 1)
        self.assertIn("package://other_robot/meshes/palm_left.stl", rejected.stderr)
        self.assertIn(f"is not under {EDU_MESH_PREFIX}", rejected.stderr)

    @staticmethod
    def driven_keys():
        """The fixture's driven keys: everything that is not a PIP/DIP/thumb-tip follower."""
        followers = {
            f"{finger}_{side}_stretch_{distal}"
            for finger in FINGERS
            for side in ("left", "right")
            for distal in ("pip", "dip")
        } | {f"thumb_{side}_stretch_ip" for side in ("left", "right")}
        return [
            name[len("dof_") :]
            for _, name, _ in joint_plan()
            if name.startswith("dof_") and name[len("dof_") :] not in followers
        ]


if __name__ == "__main__":
    unittest.main(verbosity=2)
