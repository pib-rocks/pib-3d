#!/usr/bin/env python3
"""Refresh the checked-in pib 5 models from CAD, or package them for a release.

Only the maintainer's refresh command needs CAD exports and the mesh toolchain.
The pack command uses Python's standard library and the files in Git.
"""
import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

import build_native_bundles as bundles
import native_model

ROOT = Path(__file__).resolve().parents[1]
# These two generated files are also used independently of the viewer.
FIXTURES = {
    "pib5advanced": ("urdf/pib_5s.generated.urdf", "joints/pib5s.catalogue.json"),
    "pib5edu": ("urdf/pib_edu.generated.urdf", "joints/pib5edu.catalogue.json"),
}


def manifest(spec, web, urdf, catalogue):
    """Check that the files describe one complete variant and fingerprint its inputs."""
    model = json.loads((web / "model.json").read_bytes())
    catalog = json.loads(catalogue.read_bytes())
    if (model["name"] != spec.package_name or catalog["variant"] != spec.name
            or not model.get("pibFinish")):
        raise ValueError(f"{spec.name}: unexpected model or catalogue")

    joints = model["joints"]
    expected = {j["urdfJoint"] for j in catalog["joints"] + catalog["followers"]}
    couplings = {
        f["urdfJoint"]: {"joint": f["follows"], "multiplier": f["multiplier"], "offset": f["offset"]}
        for f in catalog["followers"] if f["follows"]
    }
    if (len(joints) != native_model.EXPECTED_JOINTS
            or len(catalog["joints"]) != native_model.EXPECTED_DRIVEN
            or len(catalog["followers"]) != native_model.EXPECTED_FOLLOWERS
            or {j["name"] for j in joints} != expected
            or {j["name"]: j["mimic"] for j in joints if "mimic" in j} != couplings):
        raise ValueError(f"{spec.name}: joints or couplings differ from the catalogue")

    glbs = sorted((web / "meshes").glob("*.glb"))
    files = {f"meshes/{p.name}" for p in glbs}
    links = model["links"]
    if (len(links) != native_model.EXPECTED_LINKS or len(files) != len(links)
            or {link["mesh"] for link in links} != files
            or any(link["mesh"] != f'meshes/{link["name"]}.glb' for link in links)):
        raise ValueError(f"{spec.name}: expected one GLB per link, check {web / 'meshes'}")

    return {
        "variant": spec.name,
        "sourceSha256": spec.archive_sha256,
        "urdfSha256": bundles.sha256(urdf),
        "catalogueSha256": bundles.sha256(catalogue),
        "sha256": {p.relative_to(web).as_posix(): bundles.sha256(p)
                   for p in [web / "model.json", *glbs]},
    }


def refresh(root, sources):
    """Stage every requested variant before updating the tracked files."""
    with tempfile.TemporaryDirectory(prefix="pib-refresh-") as tmp:
        staged = []
        for spec in bundles.VARIANTS:
            source = sources.get(spec.name)
            if not source:
                continue
            if not source.is_file() or source.suffix.lower() != ".zip":
                raise ValueError(f"{spec.name}: refresh requires a pinned Onshape ZIP")
            work, *_ = bundles.bake_variant(spec, source, Path(tmp), allow_unverified=False,
                                            optimize=True)
            web = work / "web"
            info = manifest(spec, web, work / "model.urdf", work / "catalogue.json")
            (web / "manifest.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
            staged.append((spec, work))

        for spec, work in staged:
            dest = root / "models" / spec.name
            web = work / "web"
            shutil.copytree(web, dest, dirs_exist_ok=True)
            for mesh in (dest / "meshes").glob("*.glb"):
                if not (web / "meshes" / mesh.name).exists():
                    mesh.unlink()  # a link was renamed by the new export
            urdf, catalogue = FIXTURES[spec.name]
            shutil.copyfile(work / "model.urdf", root / urdf)
            shutil.copyfile(work / "catalogue.json", root / catalogue)
            print(f"Refreshed {dest}, {urdf} and {catalogue}")


def pack(root, version, out_dir):
    """Fail before packaging either variant if the checkout is incomplete."""
    if not bundles.VERSION_RE.fullmatch(version):
        raise ValueError(f"invalid model version {version!r}")
    for spec in bundles.VARIANTS:
        web = root / "models" / spec.name
        urdf, catalogue = FIXTURES[spec.name]
        current = manifest(spec, web, root / urdf, root / catalogue)
        if current != json.loads((web / "manifest.json").read_bytes()):
            raise ValueError(f"{spec.name}: checksum mismatch, check the export and refresh the model")
    for spec in bundles.VARIANTS:
        bundles.pack_variant(spec, root / "models" / spec.name, out_dir, version)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    release = actions.add_parser("pack", help="package both optimized models from Git")
    release.add_argument("--version", required=True)
    release.add_argument("--out-dir", type=Path, default=Path("dist"))
    update = actions.add_parser("refresh", help="regenerate one or both models from verified CAD ZIPs")
    update.add_argument("--advanced", type=Path)
    update.add_argument("--edu", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "pack":
            pack(ROOT, args.version, args.out_dir)
        else:
            if not args.advanced and not args.edu:
                update.error("provide --advanced or --edu or both")
            refresh(ROOT, {"pib5advanced": args.advanced, "pib5edu": args.edu})
    except (bundles.BundleError, ValueError, OSError, KeyError) as error:
        sys.exit(f"native_assets: {error}")


if __name__ == "__main__":
    main()
