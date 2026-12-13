#!/usr/bin/env python3
"""Check that the mesh references in the URDFs resolve, and that nothing in the
mesh directory is unused. Case matters: the FAT stick is case-insensitive, Linux is not.

The defaults check the released control model against meshes/; a native export is
checked by pointing the flags at it::

    python3 tools/check_meshes.py --urdf <export>/urdf/pib_5s.urdf \\
        --mesh-prefix package://pib_5s/meshes/ --mesh-dir <export>/meshes --extensions .stl
"""
import argparse
import os
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_MESH_DIR = os.path.join(ROOT, "meshes")
DEFAULT_URDFS = ["urdf/pib.urdf", "urdf/pib.control.urdf"]
DEFAULT_MESH_PREFIX = "package://pib/meshes/"
DEFAULT_EXTENSIONS = ".glb"


def absolute(path):
    path = os.path.expanduser(str(path))
    return path if os.path.isabs(path) else os.path.join(ROOT, path)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--urdf", action="append", dest="urdfs", metavar="URDF",
                        help="URDF to check, repeatable "
                             f"(default {' and '.join(DEFAULT_URDFS)})")
    parser.add_argument("--mesh-prefix", default=DEFAULT_MESH_PREFIX,
                        help=f"required mesh filename prefix (default {DEFAULT_MESH_PREFIX})")
    parser.add_argument("--mesh-dir", default=DEFAULT_MESH_DIR,
                        help="directory holding the mesh files (default the repo's meshes/)")
    parser.add_argument("--extensions", default=DEFAULT_EXTENSIONS,
                        help="comma separated file extensions counted on disk "
                             f"(default {DEFAULT_EXTENSIONS})")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    urdfs = args.urdfs or DEFAULT_URDFS
    mesh_dir = absolute(args.mesh_dir)
    prefix = args.mesh_prefix
    extensions = tuple(
        ext.strip().lower() if ext.strip().startswith(".") else "." + ext.strip().lower()
        for ext in args.extensions.split(",")
        if ext.strip()
    )
    if not os.path.isdir(mesh_dir):
        print(f"no mesh directory at {mesh_dir}")
        return 1

    on_disk = {f for f in os.listdir(mesh_dir) if f.lower().endswith(extensions)}
    if not on_disk:
        print(f"no {args.extensions} files in {mesh_dir}")
        return 1
    used = set()
    problems = []
    for rel in urdfs:
        path = absolute(rel)
        robot = ET.parse(path).getroot()
        refs = [str(el.get("filename")) for el in robot.iter("mesh") if el.get("filename")]
        print(f"{rel}: {len(robot.findall('link'))} links, {len(set(refs))} distinct meshes")
        for ref in refs:
            if not ref.startswith(prefix):
                problems.append(f"{rel}: not under {prefix}: {ref}")
                continue
            name = ref[len(prefix):]
            used.add(name)
            if name not in on_disk:
                problems.append(f"{rel}: missing file {os.path.join(mesh_dir, name)}")

    unused = sorted(on_disk - used)
    if unused:
        problems.append(
            f"{len(unused)} unused file(s) in {mesh_dir}: {', '.join(unused[:5])}"
        )
    print(f"{mesh_dir} on disk: {len(on_disk)}, referenced: {len(used)}, "
          f"unused: {len(unused)}, missing: {len(used - on_disk)}")

    for p in problems:
        print("  ! " + p)
    print("RESULT:", "PASS" if not problems else "FAIL")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
