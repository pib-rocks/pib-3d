#!/usr/bin/env python3
"""Build the browser assets for a URDF model.

For every link of the model the link's visual meshes are baked into ONE glTF
binary (transform applied, materials kept), so the browser loads one file per
link instead of one per CAD part. The kinematic tree goes into model.json,
including the ``<mimic>`` coupling of every joint that carries one.

The defaults build the released control model into web/; a native export is
built by pointing --urdf, --package-root and --mesh-prefix at it::

    python3 tools/build_web_assets.py
    python3 tools/build_web_assets.py --urdf <export>/urdf/pib_5s.urdf \\
        --package-root <export> --mesh-prefix package://pib_5s/ --out <dir>

For native edu and Advanced GLBs, --pib-finish keeps the CAD normals, sRGB colours,
inlays, diffusers and transparent glass. --pib-exterior additionally samples
visibility within each rigid link (optional, needs embreex). Use that only
for outside views. Leave it off for cutaways or inspection of internal parts.

Once the GLBs are written they are simplified and meshopt-compressed in place by
``tools/optimize_web_meshes.mjs`` (about 35 MB -> 3 MB). That step needs Node and
the dependencies of ``tools/package.json``::

    npm install --prefix tools

``--no-optimize`` skips it and ships the uncompressed bake.

``--check`` validates the URDF, resolves every mesh reference and writes
nothing. It reads the URDF with the standard library only, so it also runs
where trimesh — and Node — are not installed.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from collections import Counter

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DEFAULT_URDF = os.path.join("urdf", "pib.control.urdf")
DEFAULT_OUT = "web"
DEFAULT_MESH_PREFIX = "package://pib/"

# the Node side of the build: the optimizer, and the modules it imports
OPTIMIZER = os.path.join(ROOT, "tools", "optimize_web_meshes.mjs")
TOOLS_NODE_MODULES = os.path.join(ROOT, "tools", "node_modules")
OPTIMIZER_PACKAGES = ("@gltf-transform", "meshoptimizer")
NPM_INSTALL = "npm install --prefix tools"


class BuildError(Exception):
    """A URDF or mesh problem that stops the build; the message names the file."""


def rpy_matrix(r, p, y):
    cr, sr, cp, sp, cy, sy = np.cos(r), np.sin(r), np.cos(p), np.sin(p), np.cos(y), np.sin(y)
    return (np.array([[cy, -sy, 0], [sy, cy, 0], [0, 0, 1]]) @
            np.array([[cp, 0, sp], [0, 1, 0], [-sp, 0, cp]]) @
            np.array([[1, 0, 0], [0, cr, -sr], [0, sr, cr]]))


def vec(text, default=(0, 0, 0)):
    if not text:
        return np.array(default, float)
    parts = [float(v) for v in text.replace(",", " ").split()]
    while len(parts) < 3:
        parts.append(0.0)
    return np.array(parts[:3], float)


def absolute(path):
    """Resolve a command line path: absolute stays, relative is taken from the repo root."""
    path = os.path.expanduser(str(path))
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def parse_urdf(path):
    if not os.path.isfile(path):
        raise BuildError(f"no URDF at {path}")
    try:
        return ET.parse(path).getroot()
    except ET.ParseError as error:
        raise BuildError(f"{path}: {error}") from error


def mesh_file(filename, mesh_prefix, package_root):
    """Absolute path of a ``package://`` mesh reference.

    Raises BuildError naming the reference when it is outside ``mesh_prefix`` or
    when the file is not there, so a wrong prefix never bakes an empty model.
    """
    if not filename.startswith(mesh_prefix):
        raise BuildError(f"mesh {filename} is not under {mesh_prefix}")
    path = os.path.join(package_root, filename[len(mesh_prefix):])
    if not os.path.isfile(path):
        raise BuildError(f"mesh {filename} has no file at {path}")
    return path


def _mimic_number(mimic, attribute, default, joint_name):
    text = mimic.get(attribute)
    if text is None:
        return float(default)
    try:
        return float(text)
    except (TypeError, ValueError):
        raise BuildError(
            f"joint {joint_name} has a non-numeric <mimic {attribute}=\"{text}\">"
        ) from None


def mimic_of(joint):
    """The ``model.json`` mimic entry of one joint, or None when it has no <mimic>."""
    mimic = joint.find("mimic")
    if mimic is None:
        return None
    name = joint.get("name")
    master = mimic.get("joint")
    if not master:
        raise BuildError(f"joint {name} has a <mimic> without a joint attribute")
    return {
        "joint": master,
        "multiplier": _mimic_number(mimic, "multiplier", 1.0, name),
        "offset": _mimic_number(mimic, "offset", 0.0, name),
    }


def joint_entry(joint):
    """One ``model.json`` joint entry, with its coupling only when the URDF has one."""
    o = joint.find("origin")
    ax = joint.find("axis")
    lim = joint.find("limit")
    entry = {
        "name": joint.get("name"),
        "type": joint.get("type"),
        "parent": joint.find("parent").get("link"),
        "child": joint.find("child").get("link"),
        "origin": {"xyz": list(vec(o.get("xyz"))) if o is not None else [0, 0, 0],
                   "rpy": list(vec(o.get("rpy"))) if o is not None else [0, 0, 0]},
        "axis": list(vec(ax.get("xyz"), (1, 0, 0))) if ax is not None else [1, 0, 0],
        "limit": ({"lower": float(lim.get("lower")), "upper": float(lim.get("upper"))}
                  if lim is not None and lim.get("lower") is not None else None),
    }
    mimic = mimic_of(joint)
    if mimic is not None:
        entry["mimic"] = mimic
    return entry


def joint_entries(robot):
    return [joint_entry(joint) for joint in robot.findall("joint")]


def check(urdf, mesh_prefix, package_root):
    """Validate the URDF and resolve every mesh. Returns 0 or 1, writes nothing."""
    robot = parse_urdf(urdf)

    joints = robot.findall("joint")
    mimic_joints = [joint for joint in joints if joint.find("mimic") is not None]
    print(f"{urdf}: {len(robot.findall('link'))} links, {len(joints)} joints, "
          f"{len(mimic_joints)} mimic")

    problems = []
    names = {joint.get("name") for joint in joints}
    for joint in mimic_joints:
        name = joint.get("name")
        master = joint.find("mimic").get("joint")
        if not master:
            problems.append(f"joint {name} has a <mimic> without a joint attribute")
        elif master not in names:
            problems.append(f"joint {name} mimics {master}, which is not a joint")
        try:
            mimic_of(joint)
        except BuildError as error:
            problems.append(str(error))

    refs = set()
    resolved = set()
    for mesh in robot.iter("mesh"):
        filename = mesh.get("filename")
        if not filename:
            problems.append("a <mesh> has no filename")
            continue
        refs.add(filename)
        try:
            resolved.add(mesh_file(filename, mesh_prefix, package_root))
        except BuildError as error:
            problems.append(str(error))
    print(f"{urdf}: {len(refs)} distinct meshes, {len(resolved)} resolved under {mesh_prefix}")

    sys.stdout.flush()
    for problem in problems:
        print(f"  ! {problem}", file=sys.stderr)
    print("RESULT:", "PASS" if not problems else "FAIL")
    return 0 if not problems else 1


def optimize_meshes(mesh_out, finish=False):
    """Simplify and meshopt-compress the baked GLBs in place. Needs Node, hence the late check.

    Returns the optimizer's JSON report, or None when the report could not be
    read back (the meshes are still optimized; only the numbers are missing).
    """
    node = shutil.which("node")
    if node is None:
        raise BuildError(
            "the mesh optimizer needs Node, and `node` is not on PATH; install Node 20+ "
            "or run with --no-optimize to ship uncompressed GLBs"
        )
    if not os.path.isfile(OPTIMIZER):
        raise BuildError(f"the mesh optimizer is missing at {OPTIMIZER}")
    missing = [pkg for pkg in OPTIMIZER_PACKAGES
               if not os.path.isdir(os.path.join(TOOLS_NODE_MODULES, pkg))]
    if missing:
        raise BuildError(
            f"the mesh optimizer needs {', '.join(missing)} in {TOOLS_NODE_MODULES}; "
            f"install the Node dependencies with `{NPM_INSTALL}`, "
            f"or run with --no-optimize to ship uncompressed GLBs"
        )

    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="pib-meshopt-") as tmp:
        report_path = os.path.join(tmp, "report.json")
        try:
            result = subprocess.run(
                [node, OPTIMIZER, "--dir", mesh_out, "--report", report_path]
                + (["--cad-normals", "--ratio", "0.14", "--simplify-error", "0.0015"] if finish else []),
                cwd=ROOT,
            )
        except OSError as error:
            raise BuildError(f"could not run the mesh optimizer: {error}") from error
        if result.returncode != 0:
            raise BuildError(
                f"the mesh optimizer failed with exit {result.returncode} on {mesh_out}; "
                "the GLBs may be half rewritten, rebuild with --no-optimize to get the raw ones"
            )
        print(f"optimized: {mesh_out}  |  {time.time() - t0:.1f}s")
        try:
            with open(report_path) as fh:
                return json.load(fh)
        except (OSError, ValueError):
            return None


def build(urdf, out, mesh_prefix, package_root, optimize=True, finish=False, exterior=False):
    """Bake one GLB per link plus model.json. Needs trimesh, hence the late import."""
    try:
        import trimesh
    except ImportError:
        raise BuildError(
            "trimesh is missing and the bake needs it; install it (pip install trimesh) "
            "or run --check, which reads the URDF with the standard library only"
        ) from None

    mesh_out = os.path.join(out, "meshes")
    os.makedirs(mesh_out, exist_ok=True)
    robot = parse_urdf(urdf)

    if finish:
        import pib_finish
    cache = {}
    appearance = Counter()
    total_tris = 0
    links_out, links_missing = [], 0
    t0 = time.time()

    for link in robot.findall("link"):
        name = link.get("name")
        if finish:
            visuals = [v for v in link.findall("visual") if v.find("geometry/mesh") is not None]
            palette = pib_finish.button_palette(visuals)
            instances = []
            for vis in visuals:
                path = mesh_file(vis.find("geometry/mesh").get("filename"), mesh_prefix, package_root)
                if not path.lower().endswith(".glb"):
                    raise BuildError("--pib-finish requires a native GLB export")
                org = vis.find("origin")
                transform = np.eye(4)
                if org is not None:
                    transform[:3, :3] = rpy_matrix(*vec(org.get("rpy")))
                    transform[:3, 3] = vec(org.get("xyz"))
                instances.append((path, transform, palette.get(vis)))
            triangles, hardware = pib_finish.bake_link(
                instances, cache, os.path.join(mesh_out, f"{name}.glb"), exterior, appearance)
            if not triangles:
                raise BuildError(f"native link {name} has no renderable GLB triangles")
            total_tris += triangles
            entry = {"name": name, "mesh": f"meshes/{name}.glb"}
            if hardware:
                entry["cadHardware"] = hardware
            links_out.append(entry)
            continue
        by_color = {}
        for vis in link.findall("visual"):
            mesh_el = vis.find("geometry/mesh")
            if mesh_el is None:
                continue
            filename = mesh_el.get("filename")
            path = mesh_file(filename, mesh_prefix, package_root)
            if path not in cache:
                cache[path] = trimesh.load(path, force="scene", process=False)
            src = cache[path]
            org = vis.find("origin")
            xyz = vec(org.get("xyz")) if org is not None else np.zeros(3)
            rpy = vec(org.get("rpy")) if org is not None else np.zeros(3)
            M = np.eye(4)
            M[:3, :3] = rpy_matrix(*rpy)
            M[:3, 3] = xyz
            for g in src.dump(concatenate=False):
                g = g.copy()
                g.apply_transform(M)
                mat = getattr(g.visual, "material", None)
                base = getattr(mat, "baseColorFactor", None) if mat is not None else None
                key = tuple(int(v) for v in base[:3]) if base is not None else (230, 230, 230)
                by_color.setdefault(key, []).append(g)
                total_tris += len(g.faces)

        if not by_color:
            links_missing += 1
            continue
        scene = trimesh.Scene()
        for key, parts in by_color.items():
            merged = trimesh.util.concatenate(parts) if len(parts) > 1 else parts[0]
            merged.visual = trimesh.visual.TextureVisuals(
                material=trimesh.visual.material.PBRMaterial(
                    name=f"c{key[0]}_{key[1]}_{key[2]}",
                    baseColorFactor=[key[0], key[1], key[2], 255],
                    metallicFactor=0.15,
                    roughnessFactor=0.75,
                ))
            scene.add_geometry(merged, geom_name=f"{name}_{key[0]}_{key[1]}_{key[2]}",
                               node_name=f"{name}_{key[0]}_{key[1]}_{key[2]}")
        scene.export(os.path.join(mesh_out, f"{name}.glb"))
        links_out.append({"name": name, "mesh": f"meshes/{name}.glb", "parts": len(by_color)})

    if finish:
        pib_finish.report_appearance(appearance, robot.get("name"))

    # shrink the bake before it is stamped, so the stamp covers what is shipped
    report = optimize_meshes(mesh_out, finish) if optimize else None
    baked_tris = total_tris
    if report is not None:
        total_tris = report.get("totals", {}).get("trianglesAfter", baked_tris)

    joints = joint_entries(robot)

    # the welded-away CAD parts still have names: carry them into the model file
    groups = {}
    summary_path = os.path.join(ROOT, "reduce_summary.json")
    if os.path.isfile(summary_path):
        with open(summary_path) as fh:
            groups = json.load(fh).get("groups", {})
    for link in links_out:
        link["parts"] = groups.get(link["name"], {}).get("members", [link["name"]])

    # a stamp so a rebuilt mesh set is not served from the browser cache
    stamp = hashlib.sha1()
    for f in sorted(os.listdir(mesh_out)):
        mesh_path = os.path.join(mesh_out, f)
        if finish:
            # Native models live in Git. Identical exports must keep the same cache key.
            with open(mesh_path, "rb") as stream:
                stamp.update(f.encode() + b"\0" + hashlib.file_digest(stream, "sha256").digest())
        else:
            st = os.stat(mesh_path)
            stamp.update(f"{f}:{st.st_size}:{int(st.st_mtime)}".encode())
    mimics = sum(1 for joint in joints if "mimic" in joint)
    model = {
        "name": robot.get("name"),
        "build": stamp.hexdigest()[:12],
        "links": links_out,
        "joints": joints,
        "stats": {"links": len(links_out), "joints": len(joints), "triangles": total_tris},
    }
    if finish:
        model["pibFinish"] = True
    with open(os.path.join(out, "model.json"), "w") as fh:
        json.dump(model, fh, indent=1)

    size = sum(os.path.getsize(os.path.join(mesh_out, f)) for f in os.listdir(mesh_out))
    print(f"links written: {len(links_out)} (empty: {links_missing}), joints: {len(joints)}, "
          f"mimic: {mimics}")
    if total_tris != baked_tris:
        print(f"triangles: {baked_tris:,} baked -> {total_tris:,} shipped  |  "
              f"mesh payload: {size / 1e6:.1f} MB  |  {time.time() - t0:.1f}s")
    else:
        print(f"triangles: {total_tris:,}  |  mesh payload: {size / 1e6:.1f} MB  |  "
              f"{time.time() - t0:.1f}s")
    print("written:", os.path.join(out, "model.json"))
    return 0


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--urdf", default=DEFAULT_URDF,
                        help=f"URDF to bake (default {DEFAULT_URDF})")
    parser.add_argument("--out", default=DEFAULT_OUT,
                        help=f"output directory, model.json plus meshes/ (default {DEFAULT_OUT})")
    parser.add_argument("--package-root", default=ROOT,
                        help="directory the mesh prefix resolves against (default the repo root)")
    parser.add_argument("--mesh-prefix", default=DEFAULT_MESH_PREFIX,
                        help=f"mesh filename prefix removed before joining the package root "
                             f"(default {DEFAULT_MESH_PREFIX})")
    parser.add_argument("--check", action="store_true",
                        help="validate the URDF and resolve every mesh, write nothing")
    parser.add_argument("--pib-exterior", action="store_true",
                        help="sample hidden faces per rigid link for external viewing (requires --pib-finish and embreex)")
    parser.add_argument("--pib-finish", action="store_true",
                        help="use native Onshape GLB normals and pib print/LED materials")
    parser.add_argument("--no-optimize", action="store_true",
                        help="ship the raw bake; skip the meshopt compression step "
                             "(which needs node and `npm install --prefix tools`)")
    args = parser.parse_args(argv)
    if args.pib_exterior and not args.pib_finish:
        parser.error("--pib-exterior needs --pib-finish")
    if args.pib_finish and not args.check:
        import importlib.util
        if not importlib.util.find_spec("PIL"):
            parser.error("--pib-finish needs Pillow (pip install -r tools/requirements-glb.txt)")
        if args.pib_exterior and not importlib.util.find_spec("embreex"):
            parser.error("--pib-exterior needs embreex (pip install -r tools/requirements-glb.txt)")
    return args


def main(argv=None):
    args = parse_args(argv)
    try:
        if args.check:
            return check(absolute(args.urdf), args.mesh_prefix, absolute(args.package_root))
        return build(absolute(args.urdf), absolute(args.out), args.mesh_prefix,
                     absolute(args.package_root), optimize=not args.no_optimize, finish=args.pib_finish,
                     exterior=args.pib_exterior)
    except BuildError as error:
        print(f"build_web_assets: {error}", file=sys.stderr)
        print("RESULT: FAIL")
        return 1


if __name__ == "__main__":
    sys.exit(main())
