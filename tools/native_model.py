#!/usr/bin/env python3
"""Validate a native PIB URDF export, inject the finger mimic couplings and
write the joint catalogue.

The native export is the CAD URDF as delivered: 45 links, 44 revolute joints,
one root, every joint named ``dof_<stable key>``. 26 of those joints are the
motors the backend seeds, the other 18 are the passive finger joints whose
motion is a fixed fraction of the knuckle they sit behind. The export carries no
``<mimic>`` at all and no collision geometry, so this tool adds the 16 finger
couplings (8 PIP at 13/18, 8 DIP at 8/18), leaves the two thumb tip hinges free
and records the geometry of all 44 joints in one catalogue next to the model.

The export differs between variants only in the package name its meshes are
resolved under and in the variant label written to the catalogue, so both are
arguments: ``--package-name`` (default ``pib_5s``) and ``--variant`` (default
``pib5advanced``). The EDU export uses ``--package-name pib --variant pib5edu``.

Nothing here is hand-typed geometry: every origin, axis and limit is read from
the URDF that is validated.

Advanced (default package name and variant):

    python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf \\
        --package <export> \\
        --out-urdf urdf/pib_5s.generated.urdf \\
        --out-catalogue joints/pib5s.catalogue.json
    python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf --check

EDU (``package://pib/meshes/`` in the export):

    python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \\
        --package <export> --package-name pib --variant pib5edu \\
        --out-urdf urdf/pib_edu.generated.urdf \\
        --out-catalogue joints/pib5edu.catalogue.json
    python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \\
        --package <export> --package-name pib --variant pib5edu --check

``--check`` validates only and exits 0 or 1. The source URDF is only read; this
tool never rewrites it.
"""
import argparse
import copy
import hashlib
import json
import math
import pathlib
import sys
import xml.etree.ElementTree as ET
from fractions import Fraction

ROOT = pathlib.Path(__file__).resolve().parent.parent

EXPECTED_LINKS = 45
EXPECTED_JOINTS = 44
EXPECTED_DRIVEN = 26
EXPECTED_FOLLOWERS = 18

DEFAULT_PACKAGE_NAME = "pib_5s"
DEFAULT_VARIANT = "pib5advanced"
MESH_SUFFIXES = (".stl", ".glb")


def mesh_prefix(package_name):
    """The ``package://`` prefix every mesh filename of an export must carry."""
    return f"package://{package_name}/meshes/"

# The 26 stable keys, same list and order as PIB5ADVANCED_MOTORS in
# packages/robot-view/src/joints/mapping.ts (which follows
# pib-backend pib_api/flask/seed_profiles/pib5advanced.py MOTOR_MAPPING). Keep
# the two in step; a key that is added here but not there (or back) is a bug.
DRIVEN_KEYS = (
    "elbow_left",
    "elbow_right",
    "index_left_stretch",
    "index_right_stretch",
    "lower_arm_left_rotation",
    "lower_arm_right_rotation",
    "middle_left_stretch",
    "middle_right_stretch",
    "pinky_left_stretch",
    "pinky_right_stretch",
    "ring_left_stretch",
    "ring_right_stretch",
    "shoulder_horizontal_left",
    "shoulder_horizontal_right",
    "shoulder_vertical_left",
    "shoulder_vertical_right",
    "thumb_left_opposition",
    "thumb_left_stretch",
    "thumb_right_opposition",
    "thumb_right_stretch",
    "tilt_forward_motor",
    "turn_head_motor",
    "upper_arm_left_rotation",
    "upper_arm_right_rotation",
    "wrist_left",
    "wrist_right",
)

# Distal joints follow their knuckle by a fixed share of its travel: the PIP
# hinge takes 13/18, the DIP hinge 8/18 of the MCP angle. The thumb tip stays
# unlinked, the robot keeps it straight while the knuckle travels.
PIP_RATIO = "13/18"
DIP_RATIO = "8/18"
NO_RATIO = "0"

SCHEMA_VERSION = 1


class ModelError(Exception):
    """One or more contract violations; every message names the offender."""

    def __init__(self, problems):
        self.problems = list(problems)
        super().__init__("\n".join(f"native model: {p}" for p in self.problems))


def num(value, digits=9):
    """A JSON number without float noise; -0.0 becomes 0.0."""
    out = round(float(value), digits)
    return 0.0 if out == 0 else out


def degrees(value):
    """Radians to rounded degrees (6 decimals), for the nominal read-out."""
    return num(math.degrees(float(value)), 6)


def parse_vec(text, default=(0.0, 0.0, 0.0)):
    if text is None:
        return [num(v) for v in default]
    parts = [float(v) for v in str(text).replace(",", " ").split()]
    while len(parts) < 3:
        parts.append(0.0)
    return [num(v) for v in parts[:3]]


def multiplier(ratio):
    return float(Fraction(ratio))


def follower_specs():
    """Map every follower joint to ``(master joint or None, ratio string)``.

    Derived from the driven keys, not listed by hand: each finger knuckle
    (``dof_<finger>_<side>_stretch``) drives its PIP and DIP hinge, the thumb
    knuckle drives nothing because its tip hinge is free.
    """
    specs = {}
    for key in DRIVEN_KEYS:
        if not key.endswith("_stretch"):
            continue
        master = "dof_" + key
        if key.startswith("thumb_"):
            specs[master + "_ip"] = (None, NO_RATIO)
        else:
            specs[master + "_pip"] = (master, PIP_RATIO)
            specs[master + "_dip"] = (master, DIP_RATIO)
    return specs


class NativeModel:
    """The validated export, plus everything the catalogue and the model need."""

    def __init__(self, path, text, root, package, package_name=DEFAULT_PACKAGE_NAME,
                 variant=DEFAULT_VARIANT):
        self.path = pathlib.Path(path)
        self.text = text
        self.root = root
        self.package = pathlib.Path(package) if package else None
        self.package_name = package_name
        self.variant = variant
        self.mesh_prefix = mesh_prefix(package_name)
        self.name = root.get("name") or package_name
        self.links = {}
        self.joints = {}
        self.warnings = []
        self.mesh_files = set()

    # -- accessors ---------------------------------------------------------
    def sha256(self):
        return hashlib.sha256(self.text.encode("utf-8")).hexdigest()

    def source_label(self):
        """Installation-neutral name of the source URDF for the catalogue."""
        path = self.path.resolve()
        if self.package is not None:
            package = self.package.resolve()
            try:
                inside = path.relative_to(package).as_posix()
            except ValueError:
                inside = None
            if inside is not None:
                return f"{package.name}/{inside}"
        return f"{self.name}/urdf/{path.name}"

    # -- validation --------------------------------------------------------
    def check(self):
        problems = []
        self._read_links(problems)
        self._read_joints(problems)
        self._check_tree(problems)
        self._check_names(problems)
        self._check_joint_bodies(problems)
        self._check_meshes(problems)
        if problems:
            raise ModelError(problems)

    def _read_links(self, problems):
        for link in self.root.findall("link"):
            name = link.get("name")
            if not name:
                problems.append("a <link> has no name")
                continue
            if name in self.links:
                problems.append(f"link {name} is defined twice")
                continue
            self.links[name] = link
            if link.find("collision") is not None:
                self.warnings.append(
                    f"link {name} carries a <collision>; the native model has none and "
                    "this tool does not use collision geometry"
                )
        if len(self.links) != EXPECTED_LINKS:
            problems.append(f"expected {EXPECTED_LINKS} links, found {len(self.links)}")

    def _read_joints(self, problems):
        for joint in self.root.findall("joint"):
            name = joint.get("name")
            if not name:
                problems.append("a <joint> has no name")
                continue
            if name in self.joints:
                problems.append(f"joint {name} is defined twice")
                continue
            self.joints[name] = joint
        if len(self.joints) != EXPECTED_JOINTS:
            problems.append(f"expected {EXPECTED_JOINTS} joints, found {len(self.joints)}")

    def _check_tree(self, problems):
        parents = {}
        for joint in self.joints.values():
            name = joint.get("name")
            parent = joint.find("parent")
            child = joint.find("child")
            if parent is None or not parent.get("link"):
                problems.append(f"joint {name} has no <parent link>")
                continue
            if child is None or not child.get("link"):
                problems.append(f"joint {name} has no <child link>")
                continue
            for end, link in (("parent", parent.get("link")), ("child", child.get("link"))):
                if link not in self.links:
                    problems.append(
                        f"joint {name} names {end} link {link}, which is not in the model"
                    )
            parents.setdefault(child.get("link"), []).append(name)

        for link, owners in parents.items():
            if len(owners) > 1:
                problems.append(
                    f"link {link} has {len(owners)} parent joints ({', '.join(owners)}); "
                    "the model must be one tree"
                )

        roots = [name for name in self.links if name not in parents]
        if len(roots) != 1:
            problems.append(
                f"expected one root link, found {len(roots)}"
                f"{_name_list(roots) if roots else ''}"
            )
        if len(roots) != 1 or any(len(o) > 1 for o in parents.values()):
            return

        # Walk from the root; anything left over is a cycle or a second tree.
        children_of = {}
        for joint in self.joints.values():
            parent = joint.find("parent")
            child = joint.find("child")
            if parent is None or child is None:
                continue
            children_of.setdefault(parent.get("link"), []).append(joint.get("name"))
        seen_links = {roots[0]}
        seen_joints = set()
        stack = [roots[0]]
        while stack:
            link = stack.pop()
            for joint_name in children_of.get(link, []):
                if joint_name in seen_joints:
                    continue
                seen_joints.add(joint_name)
                child = self.joints[joint_name].find("child").get("link")
                if child in seen_links:
                    problems.append(f"joint {joint_name} closes a cycle at link {child}")
                    continue
                seen_links.add(child)
                stack.append(child)
        unreachable = [name for name in self.joints if name not in seen_joints]
        if unreachable:
            problems.append(
                f"{len(unreachable)} joint(s) are not reachable from root {roots[0]}"
                f"{_name_list(unreachable)}"
            )

    def _check_names(self, problems):
        expected_driven = ["dof_" + key for key in DRIVEN_KEYS]
        found_driven = [name for name in expected_driven if name in self.joints]
        missing_driven = [name for name in expected_driven if name not in self.joints]
        if missing_driven:
            problems.append(
                f"expected {EXPECTED_DRIVEN} driven joints, found {len(found_driven)}"
                f" (missing {', '.join(missing_driven)})"
            )

        specs = follower_specs()
        found_followers = [name for name in specs if name in self.joints]
        missing_followers = [name for name in specs if name not in self.joints]
        if missing_followers:
            problems.append(
                f"expected {EXPECTED_FOLLOWERS} follower joints, found {len(found_followers)}"
                f" (missing {', '.join(missing_followers)})"
            )

        known = set(expected_driven) | set(specs)
        for name in self.joints:
            if name not in known:
                problems.append(
                    f"joint {name} is neither one of the {EXPECTED_DRIVEN} "
                    f"`dof_<key>` driven joints nor one of the {EXPECTED_FOLLOWERS} "
                    "finger followers"
                )

        for follower, (master, _ratio) in specs.items():
            if follower not in self.joints or master is None:
                continue
            if master not in self.joints:
                problems.append(f"follower {follower} follows {master}, which is not a joint")
            elif master not in expected_driven:
                problems.append(
                    f"follower {follower} follows {master}, which is not a driven joint"
                )

    def _check_joint_bodies(self, problems):
        for name, joint in self.joints.items():
            kind = joint.get("type")
            if kind != "revolute":
                problems.append(f"joint {name} is type {kind}, expected revolute")
            if joint.find("axis") is None or not joint.find("axis").get("xyz"):
                problems.append(f"joint {name} has no <axis xyz>")
            if joint.find("origin") is None:
                problems.append(f"joint {name} has no <origin>")
            mimic = joint.find("mimic")
            if mimic is not None:
                problems.append(
                    f"joint {name} already has a <mimic joint=\"{mimic.get('joint')}\">; "
                    "the source export carries none, injecting here would duplicate it"
                )
            limit = joint.find("limit")
            if limit is None:
                problems.append(
                    f"joint {name} has no <limit>; every revolute joint needs finite limits"
                )
                continue
            try:
                lower = float(limit.get("lower"))
                upper = float(limit.get("upper"))
            except (TypeError, ValueError):
                problems.append(f"joint {name} has a non-numeric <limit>")
                continue
            if not (math.isfinite(lower) and math.isfinite(upper)):
                problems.append(f"joint {name} has a non-finite <limit>")
            elif lower > upper:
                problems.append(f"joint {name} has lower {lower} above upper {upper}")

    def _check_meshes(self, problems):
        owner_of = {}
        for link in self.root.findall("link"):
            for mesh in link.iter("mesh"):
                owner_of[id(mesh)] = f"link {link.get('name')}"
        for mesh in self.root.iter("mesh"):
            filename = mesh.get("filename")
            owner = owner_of.get(id(mesh), "the model")
            if not filename:
                problems.append(f"{owner}: a <mesh> has no filename")
                continue
            if not filename.startswith(self.mesh_prefix):
                problems.append(f"{owner}: mesh {filename} is not under {self.mesh_prefix}")
                continue
            if not filename.lower().endswith(MESH_SUFFIXES):
                problems.append(f"{owner}: mesh {filename} is not a .stl or .glb file")
                continue
            scale = mesh.get("scale")
            if scale is not None and not _is_identity_scale(scale):
                problems.append(f"{owner}: mesh {filename} has scale '{scale}', expected 1 1 1")
                continue
            relative = filename[len(f"package://{self.package_name}/"):]
            self.mesh_files.add(relative)
            if self.package is not None and not (self.package / relative).is_file():
                problems.append(
                    f"{owner}: mesh {filename} has no file at {relative} in the package"
                )
        if not self.mesh_files:
            self.warnings.append("the model references no mesh files")


def _all_children(root):
    out = []
    for joint in root.findall("joint"):
        child = joint.find("child")
        if child is not None and child.get("link"):
            out.append(child.get("link"))
    return out


def _is_identity_scale(text):
    try:
        values = [float(v) for v in str(text).replace(",", " ").split()]
    except ValueError:
        return False
    return len(values) == 3 and all(abs(v - 1.0) < 1e-12 for v in values)


def _name_list(names):
    if not names:
        return ""
    shown = ", ".join(names[:5])
    if len(names) > 5:
        shown += f", +{len(names) - 5} more"
    return f" ({shown})"


def load(path, package=None, package_name=DEFAULT_PACKAGE_NAME, variant=DEFAULT_VARIANT):
    """Read and validate the export at ``path``."""
    path = pathlib.Path(path)
    if not path.is_file():
        raise ModelError([f"no URDF at {path}"])
    text = path.read_bytes().decode("utf-8")
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))
    root = ET.fromstring(text, parser=parser)
    if root.tag != "robot":
        raise ModelError([f"{path.name} has root <{root.tag}>, expected <robot>"])
    model = NativeModel(path, text, root, package, package_name, variant)
    model.check()
    return model


def prolog_of(text):
    """Whatever the exporter put in front of <robot>, kept verbatim."""
    index = text.find("<robot")
    return text[:index] if index >= 0 else ""


def generated_tree(model):
    """A copy of the export with a <mimic> on each of the 16 finger followers."""
    tree = copy.deepcopy(model.root)
    joints = {joint.get("name"): joint for joint in tree.findall("joint")}
    for follower, (master, ratio) in follower_specs().items():
        if master is None:
            continue
        joint = joints[follower]
        closing, child_indent = _indents(joint)
        joint[-1].tail = child_indent
        mimic = ET.SubElement(
            joint,
            "mimic",
            {"joint": master, "multiplier": repr(multiplier(ratio)), "offset": "0"},
        )
        mimic.tail = closing
    return tree


def _indents(joint):
    """Copy the source layout: the tail before </joint> and between two children."""
    tails = [element.tail for element in joint if element.tail and not element.tail.strip()]
    closing = tails[-1] if tails else "\n    "
    between = tails[0] if len(tails) > 1 else ""
    if "\n" not in between:
        between = closing + "    " if "\n" in closing else "\n        "
    return closing, between


def render_generated(model):
    tree = generated_tree(model)
    body = ET.tostring(tree, encoding="unicode")
    return prolog_of(model.text) + body + "\n"


def build_catalogue(model):
    joints = []
    for key in DRIVEN_KEYS:
        joint = model.joints["dof_" + key]
        origin = joint.find("origin")
        axis = joint.find("axis")
        limit = joint.find("limit")
        lower = float(limit.get("lower"))
        upper = float(limit.get("upper"))
        joints.append(
            {
                "key": key,
                "urdfJoint": joint.get("name"),
                "type": joint.get("type"),
                "origin": {
                    "xyz": parse_vec(origin.get("xyz")),
                    "rpy": parse_vec(origin.get("rpy")),
                },
                "axis": parse_vec(axis.get("xyz"), (1.0, 0.0, 0.0)),
                "limitsRad": [num(lower), num(upper)],
                "nominalDeg": [degrees(lower), degrees(upper)],
                "mimic": None,
            }
        )

    followers = []
    for follower, (master, ratio) in follower_specs().items():
        followers.append(
            {
                "urdfJoint": follower,
                "follows": master,
                "multiplier": multiplier(ratio) if master is not None else 0.0,
                "ratio": ratio,
                "offset": 0.0,
            }
        )

    return {
        "schemaVersion": SCHEMA_VERSION,
        "variant": model.variant,
        "source": {"urdf": model.source_label(), "sha256": model.sha256()},
        "joints": joints,
        "followers": followers,
        "stats": {
            "links": len(model.links),
            "joints": len(model.joints),
            "driven": len(joints),
            "followers": len(followers),
        },
    }


def summary(model):
    specs = follower_specs()
    pip = sum(1 for _, r in specs.values() if r == PIP_RATIO)
    dip = sum(1 for _, r in specs.values() if r == DIP_RATIO)
    thumb = sum(1 for master, _ in specs.values() if master is None)
    roots = [name for name in model.links if name not in set(_all_children(model.root))]
    return [
        f"native model: {model.source_label()}",
        f"  variant: {model.variant}, package {model.package_name}",
        f"  {len(model.links)} links, {len(model.joints)} joints, "
        f"{len(DRIVEN_KEYS)} driven, {len(specs)} followers",
        f"  root: {roots[0]}",
        f"  mimic: {pip + dip} to inject ({pip} PIP {PIP_RATIO}, {dip} DIP {DIP_RATIO}), "
        f"{thumb} thumb IP free",
        f"  meshes: {len(model.mesh_files)} distinct, prefix {model.mesh_prefix}",
        f"  sha256: {model.sha256()}",
    ]


def write_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def resolve(path):
    path = pathlib.Path(path)
    return path if path.is_absolute() else ROOT / path


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--urdf", required=True, help="native URDF export")
    parser.add_argument("--package", help="export package root, used to resolve the mesh files")
    parser.add_argument(
        "--package-name",
        default=DEFAULT_PACKAGE_NAME,
        help="ROS package the export's meshes are resolved under, "
        f"i.e. package://<name>/meshes/ (default {DEFAULT_PACKAGE_NAME})",
    )
    parser.add_argument(
        "--variant",
        default=DEFAULT_VARIANT,
        help=f"variant label written to the catalogue (default {DEFAULT_VARIANT})",
    )
    parser.add_argument("--out-urdf", help="write the model with the injected mimic joints here")
    parser.add_argument("--out-catalogue", help="write the joint catalogue here")
    parser.add_argument("--check", action="store_true", help="validate only, write nothing")
    args = parser.parse_args(argv)

    if not args.check and not args.out_urdf and not args.out_catalogue:
        parser.error("nothing to do: pass --check, --out-urdf or --out-catalogue")

    try:
        model = load(args.urdf, args.package, args.package_name, args.variant)
    except ModelError as error:
        for problem in error.problems:
            print(f"native model: {problem}", file=sys.stderr)
        print("RESULT: FAIL")
        return 1

    for warning in model.warnings:
        print(f"native model: warning: {warning}")

    for line in summary(model):
        print(line)

    if args.out_urdf:
        target = resolve(args.out_urdf)
        write_text(target, render_generated(model))
        print(f"wrote {target.relative_to(ROOT) if target.is_relative_to(ROOT) else target}")

    if args.out_catalogue:
        target = resolve(args.out_catalogue)
        write_text(target, json.dumps(build_catalogue(model), indent=2) + "\n")
        print(f"wrote {target.relative_to(ROOT) if target.is_relative_to(ROOT) else target}")

    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
