#!/usr/bin/env python3
"""Pack the robot model into one archive the backend can install.

Contents (see pib-backend docs/robot-model.md):

    version.json      {"version": "...", "variant": "...", "sha256": {"model.json": "...", "mapping.json": "..."}}
                      ("variant" only with --variant, "mapping.json" only without --no-mapping)
    model.json
    mapping.json      (omitted by --no-mapping)
    meshes/*.glb

The released control model carries a joint-to-motor ``mapping.json``. A native
bundle does not: the backend reads its couplings from the ``<mimic>`` entries in
``model.json`` and its joints are named ``dof_<stable key>``, so there is no
mapping to install. ``--no-mapping`` packs such a bundle and leaves
``mapping.json`` out of both the archive and the ``sha256`` map. ``--variant``
stamps the archive with the robot variant it was built from (``pib5advanced``
or ``pib5edu``); the backend needs it to pick the right seed profile.

Neither flag changes a legacy archive: without them the output is byte for
byte what it always was.

Usage:
    python tools/pack_robot_model.py --version v0.1.1 --out dist/robot-model-v0.1.1.zip
    python tools/pack_robot_model.py --version v0.1.1 --variant pib5advanced --no-mapping \\
        --web dist/pib5advanced/web --out dist/robot-model-v0.1.1-pib5advanced.zip
"""
import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--web", default=str(ROOT / "web"))
    ap.add_argument("--mapping", default=str(ROOT / "joints" / "mapping.json"))
    ap.add_argument(
        "--variant",
        help="robot variant this bundle was built from (e.g. pib5advanced, pib5edu); "
             "written to version.json when given",
    )
    ap.add_argument(
        "--no-mapping",
        action="store_true",
        help="native bundle: the couplings live as <mimic> in model.json and the joints are "
             "named dof_<key>, so mapping.json is optional; do not require or pack it",
    )
    args = ap.parse_args()

    web = Path(args.web)
    mapping = Path(args.mapping)
    model = web / "model.json"
    meshes = web / "meshes"

    required = [model] if args.no_mapping else [model, mapping]
    for path in required:
        if not path.is_file():
            print(f"missing {path}", file=sys.stderr)
            return 2
    if not meshes.is_dir() or not any(meshes.glob("*.glb")):
        print(f"missing meshes in {meshes} (run tools/build_web_assets.py)", file=sys.stderr)
        return 2

    model_json = json.loads(model.read_text())
    joint_count = len(model_json.get("joints", []))
    glbs = sorted(meshes.glob("*.glb"))

    digests = {"model.json": sha256(model)}
    if not args.no_mapping:
        digests["mapping.json"] = sha256(mapping)

    version = {"version": args.version}
    if args.variant:
        version["variant"] = args.variant
    version.update(
        {
            "modelBuild": model_json.get("build"),
            "links": len(model_json.get("links", [])),
            "joints": joint_count,
            "sha256": digests,
        }
    )

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        metadata = json.dumps(version, indent=2) + "\n"
        if args.no_mapping:
            # Keep native SHA-256 pins stable across checkouts and release retries.
            # ZipInfo defaults to the ZIP epoch rather than the file's checkout time.
            def add(name, data):
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                zf.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)

            add("version.json", metadata)
            add("model.json", model.read_bytes())
            for glb in glbs:
                add(f"meshes/{glb.name}", glb.read_bytes())
        else:
            zf.writestr("version.json", metadata)
            zf.write(model, "model.json")
            zf.write(mapping, "mapping.json")
            for glb in glbs:
                zf.write(glb, f"meshes/{glb.name}")

    size = out.stat().st_size
    report = {"archive": str(out), "bytes": size, "sha256": sha256(out),
              "meshes": len(glbs), "joints": joint_count}
    if args.variant:
        report["variant"] = args.variant
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
