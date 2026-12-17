#!/usr/bin/env python3
"""Build native model bundles from CAD for local inspection.

Routine releases use native_assets.py pack with the checked-in models.

The two CAD exports have different meshes and package names. Both use a
45-link, 44-joint tree and the same pipeline:

    native_model.py     validate the export, inject the 16 finger <mimic>
                        couplings and write the joint catalogue
    build_web_assets.py bake one GLB per link plus model.json (mimic included)
    pack_robot_model.py one installable archive per variant, stamped with
                        --variant and packed with --no-mapping

The two GLB source archives are pinned by SHA-256 below. A changed
export must be reviewed even if its file name remains the same.

``--allow-unverified`` skips that check for a re-export; a plain directory (an
already extracted export) is never hash-checked because it has no archive bytes.

    python3 tools/build_native_bundles.py --version v0.15.0 \\
        --advanced ~/Downloads/pib_advanced_URDF_2026-12-16_1813_Zero_GLB.zip \\
        --edu ~/Downloads/pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip

Writes ``<out-dir>/robot-model-<version>-pib5advanced.zip`` and
``<out-dir>/robot-model-<version>-pib5edu.zip``, each with a ``.sha256`` next to
it, and prints one JSON summary of both bundles on stdout. Progress and the
output of the three tools go to stderr, so stdout stays machine readable.

``--dry-run`` resolves and verifies the sources, validates each URDF against the
model contract (45 links, 44 joints, 26 driven, 18 followers) and prints the
plan without baking anything — no trimesh, no Node.
"""
import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

import native_model

TOOLS = Path(__file__).resolve().parent
NATIVE_MODEL = TOOLS / "native_model.py"
BUILD_WEB_ASSETS = TOOLS / "build_web_assets.py"
PACK_ROBOT_MODEL = TOOLS / "pack_robot_model.py"

# The delivered CAD exports, pinned. See tools/README.md.
ADVANCED_ARCHIVE_SHA256 = "462af53b9b4375fe28693c8bc6b0e70a60d35e19944125280385f0e4ac72e800"
EDU_ARCHIVE_SHA256 = "65f59d1140276ebe6568faef8a75a53f668a5e2d11f13cdc751272196c2e553a"
ADVANCED_ARCHIVE_NAME = "pib_advanced_URDF_2026-12-16_1813_Zero_GLB.zip"
EDU_ARCHIVE_NAME = "pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip"

VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")


@dataclass(frozen=True)
class Variant:
    """One native variant: the label, its ROS package and its pinned export."""

    name: str
    package_name: str
    urdf_name: str
    archive_name: str
    archive_sha256: str

    def archive_rel(self):
        """Where the URDF sits inside the export: ``<package>/urdf/<urdf>``."""
        return f"{self.package_name}/urdf/{self.urdf_name}"

    def urdf_rel(self):
        """The same file when the export root is already the package root."""
        return f"urdf/{self.urdf_name}"


VARIANTS = (
    Variant("pib5advanced", "pib_5s", "pib_5s.urdf", ADVANCED_ARCHIVE_NAME, ADVANCED_ARCHIVE_SHA256),
    Variant("pib5edu", "pib", "pib.urdf", EDU_ARCHIVE_NAME, EDU_ARCHIVE_SHA256),
)


class BundleError(Exception):
    """A step failed; the message names the variant and what went wrong."""


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_sha256(path):
    """Write the ``sha256sum`` sidecar next to ``path``; returns (hex, sidecar)."""
    path = Path(path)
    digest = sha256(path)
    sidecar = path.with_name(path.name + ".sha256")
    sidecar.write_text(f"{digest}  {path.name}\n", encoding="utf-8")
    return digest, sidecar


def verify_archive(spec, path, expected_sha256):
    """Refuse an export whose bytes are not the documented ones."""
    actual = sha256(path)
    if actual != expected_sha256:
        raise BundleError(
            f"{spec.name}: {Path(path).name} has sha256 {actual}, expected {expected_sha256}; "
            "use --allow-unverified if this is a deliberate re-export"
        )
    return actual


def safe_extract(archive, dest):
    """Extract ``archive`` under ``dest``, refusing members that escape it."""
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zf:
        for member in zf.namelist():
            target = (dest / member).resolve()
            if not str(target).startswith(str(dest.resolve()) + os.sep):
                raise BundleError(f"{Path(archive).name}: member {member} escapes the export root")
        zf.extractall(dest)
    return dest


def resolve_package_root(spec, root):
    """``(package_root, urdf)`` of an extracted export.

    The delivered archives carry the ROS package directory (``pib_5s/urdf/...``,
    ``pib/urdf/...``); an export whose root already *is* the package falls back
    to ``urdf/...``. One wildcard level is allowed for archives that wrap
    everything in a dated folder.
    """
    root = Path(root)
    candidates = [
        (root / spec.package_name, root / spec.archive_rel()),
        (root, root / spec.urdf_rel()),
    ]
    candidates += [(pkg, pkg / spec.urdf_rel()) for pkg in sorted(root.glob("*")) if pkg.is_dir()]
    for package_root, urdf in candidates:
        if urdf.is_file():
            return package_root, urdf
    looked_at = ", ".join(str(urdf.relative_to(root)) for _, urdf in candidates)
    raise BundleError(
        f"{spec.name}: no {spec.urdf_name} in {root} (looked at {looked_at}); "
        "pass the export root, the package directory or the delivered .zip"
    )


def prepare_source(spec, source, work, allow_unverified):
    """Verify, extract and locate one export. Returns (package_root, urdf, info)."""
    source = Path(os.path.expanduser(str(source)))
    if source.is_dir():
        info = {"path": str(source), "kind": "directory", "sha256": None, "verified": False}
        package_root, urdf = resolve_package_root(spec, source)
        return package_root, urdf, info
    if not source.is_file():
        raise BundleError(f"{spec.name}: no export at {source} (expected a .zip or a directory)")
    if source.suffix.lower() != ".zip":
        raise BundleError(f"{spec.name}: {source.name} is neither a directory nor a .zip")
    info = {"path": str(source), "kind": "zip", "sha256": sha256(source), "verified": False}
    if allow_unverified:
        print(f"{spec.name}: {source.name} sha256 not checked (--allow-unverified)", file=sys.stderr)
    else:
        verify_archive(spec, source, spec.archive_sha256)
        info["verified"] = True
        print(f"{spec.name}: {source.name} sha256 verified", file=sys.stderr)
    extracted = safe_extract(source, work / "source")
    package_root, urdf = resolve_package_root(spec, extracted)
    return package_root, urdf, info


def run(cmd, label):
    """Run one build tool, echo its output to stderr; raise when it fails.

    Streamed when stderr is a real stream (so a 60 s mesh bake reports progress);
    captured when the caller redirected stderr to a buffer, which has no fileno.
    """
    cmd = [str(part) for part in cmd]
    print(f"{label}: {' '.join(cmd)}", file=sys.stderr)
    sys.stderr.flush()
    try:
        sys.stderr.fileno()
        stream = True
    except (AttributeError, OSError, io.UnsupportedOperation):
        stream = False
    if stream:
        result = subprocess.run(cmd, stdout=sys.stderr, stderr=sys.stderr)
    else:
        result = subprocess.run(cmd, capture_output=True, text=True)
        sys.stderr.write(result.stdout)
        sys.stderr.write(result.stderr)
        sys.stderr.flush()
    if result.returncode != 0:
        raise BundleError(f"{label} failed with exit {result.returncode}: {' '.join(cmd)}")


def archive_path(out_dir, version, spec):
    return Path(out_dir) / f"robot-model-{version}-{spec.name}.zip"


def planned_stats(spec, package_root, urdf):
    """The counts the build will produce, from the export itself (no bake needed)."""
    try:
        model = native_model.load(urdf, package_root, spec.package_name, spec.name)
    except native_model.ModelError as error:
        raise BundleError(f"{spec.name}: {urdf} breaks the model contract:\n{error}") from error
    followers = native_model.follower_specs()
    return {
        "links": len(model.links),
        "joints": len(model.joints),
        "driven": len(native_model.DRIVEN_KEYS),
        "followers": len(followers),
        "mimic": sum(1 for master, _ratio in followers.values() if master is not None),
        "meshes": len(model.mesh_files),
    }


def baked_stats(work):
    """The counts of a finished bundle: catalogue, bakes model.json and the GLBs."""
    catalogue = json.loads((work / "catalogue.json").read_text(encoding="utf-8"))
    model = json.loads((work / "web" / "model.json").read_text(encoding="utf-8"))
    stats = catalogue.get("stats", {})
    return {
        "links": stats.get("links"),
        "joints": stats.get("joints"),
        "driven": stats.get("driven"),
        "followers": stats.get("followers"),
        "mimic": sum(1 for joint in model.get("joints", []) if "mimic" in joint),
        "meshes": len(list((work / "web" / "meshes").glob("*.glb"))),
    }


def source_archive(spec, info):
    """Only attribute verified bytes to a pin, even if a ZIP was renamed."""
    if info["verified"]:
        return spec.archive_name
    return Path(info["path"]).name if info["kind"] == "zip" else None


def appearance_args(spec, urdf, optimize):
    """Choose the print finish from the visual meshes, independent of the ZIP name."""
    if spec.name not in ("pib5edu", "pib5advanced"):
        return []
    try:
        refs = ET.parse(urdf).findall("./link/visual/geometry/mesh")
    except ET.ParseError:
        return []  # native_model reports the parse failure with the source path
    if not refs or not all(m.get("filename", "").lower().endswith(".glb") for m in refs):
        return []
    return ["--pib-finish"] + (["--pib-exterior"] if optimize else [])


def dry_run_variant(spec, source, tmp_root, allow_unverified, out_dir, version, optimize=True):
    work = tmp_root / spec.name
    work.mkdir(parents=True, exist_ok=True)
    package_root, urdf, info = prepare_source(spec, source, work, allow_unverified)
    finish = appearance_args(spec, urdf, optimize)
    entry = {
        "variant": spec.name,
        "packageName": spec.package_name,
        "archive": str(archive_path(out_dir, version, spec)),
        "sha256": None,
        "bytes": None,
        "source": dict(info, urdf=str(urdf), packageRoot=str(package_root)),
        "sourceArchive": source_archive(spec, info),
        "steps": [
            f"native_model.py --urdf {urdf} --package {package_root} "
            f"--package-name {spec.package_name} --variant {spec.name}",
            f"build_web_assets.py --urdf <tmp>/model.urdf --package-root {package_root} "
            f"--mesh-prefix package://{spec.package_name}/ --out <tmp>/web"
            + "".join(" " + arg for arg in finish)
            + ("" if optimize else " --no-optimize"),
            f"pack_robot_model.py --version {version} --variant {spec.name} --no-mapping "
            f"--web <tmp>/web --out {archive_path(out_dir, version, spec)}",
        ],
        "dryRun": True,
    }
    entry.update(planned_stats(spec, package_root, urdf))
    print(
        f"{spec.name}: {entry['links']} links, {entry['joints']} joints, "
        f"{entry['driven']} driven, {entry['followers']} followers, "
        f"{entry['mimic']} mimic, {entry['meshes']} meshes (dry run)",
        file=sys.stderr,
    )
    return entry


def bake_variant(spec, source, tmp_root, allow_unverified, optimize):
    """Generate the URDF, catalogue and web assets without stamping a release."""
    work = tmp_root / spec.name
    work.mkdir(parents=True, exist_ok=True)
    package_root, urdf, info = prepare_source(spec, source, work, allow_unverified)

    model_urdf = work / "model.urdf"
    catalogue = work / "catalogue.json"
    web = work / "web"

    run(
        [
            sys.executable, NATIVE_MODEL,
            "--urdf", urdf,
            "--package", package_root,
            "--package-name", spec.package_name,
            "--variant", spec.name,
            "--out-urdf", model_urdf,
            "--out-catalogue", catalogue,
        ],
        f"{spec.name}: native model",
    )

    web_cmd = [
        sys.executable, BUILD_WEB_ASSETS,
        "--urdf", model_urdf,
        "--package-root", package_root,
        "--mesh-prefix", f"package://{spec.package_name}/",
        "--out", web,
    ]
    finish = appearance_args(spec, model_urdf, optimize)
    web_cmd.extend(finish)
    if not optimize:
        web_cmd.append("--no-optimize")
    run(web_cmd, f"{spec.name}: web assets")
    return work, info, package_root, urdf


def pack_variant(spec, web, out_dir, version):
    archive = archive_path(out_dir, version, spec)
    run(
        [
            sys.executable, PACK_ROBOT_MODEL,
            "--version", version,
            "--variant", spec.name,
            "--no-mapping",
            "--web", web,
            "--out", archive,
        ],
        f"{spec.name}: pack",
    )

    digest, sidecar = write_sha256(archive)
    print(f"{spec.name}: wrote {archive} ({archive.stat().st_size} bytes) + {sidecar.name}",
          file=sys.stderr)
    return archive, digest, sidecar


def build_variant(spec, source, tmp_root, allow_unverified, out_dir, version, optimize):
    work, info, package_root, urdf = bake_variant(spec, source, tmp_root, allow_unverified, optimize)
    archive, digest, sidecar = pack_variant(spec, work / "web", out_dir, version)

    entry = {
        "variant": spec.name,
        "packageName": spec.package_name,
        "archive": str(archive),
        "sha256": digest,
        "sha256File": str(sidecar),
        "bytes": archive.stat().st_size,
        "source": dict(info, urdf=str(urdf), packageRoot=str(package_root)),
        "sourceArchive": source_archive(spec, info),
    }
    entry.update(baked_stats(work))
    return entry


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--version", required=True, help="model version written to version.json")
    variants = parser.add_mutually_exclusive_group(required=True)
    variants.add_argument("--edu-only", action="store_true",
                          help="build a new edu check export without requiring an Advanced archive")
    variants.add_argument("--advanced",
                          help=f"pib5advanced export: {ADVANCED_ARCHIVE_NAME}, or its extracted directory")
    parser.add_argument("--edu", required=True,
                        help=f"pib5edu export: {EDU_ARCHIVE_NAME}, or its extracted directory")
    parser.add_argument("--out-dir", default="dist",
                        help="where the two archives and their .sha256 files go (default dist)")
    parser.add_argument("--allow-unverified", action="store_true",
                        help="skip the source archive sha256 check (re-exports only)")
    parser.add_argument("--no-optimize", action="store_true",
                        help="ship the raw bake; skip the meshopt compression step")
    parser.add_argument("--dry-run", action="store_true",
                        help="verify the sources and validate the URDFs, print the plan, build nothing")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    version = args.version.strip()
    if not VERSION_RE.match(version):
        print(f"build_native_bundles: --version {version!r} is not usable in a file name",
              file=sys.stderr)
        return 2

    out_dir = Path(os.path.expanduser(args.out_dir))
    sources = {"pib5advanced": args.advanced, "pib5edu": args.edu}
    entries = []
    try:
        with tempfile.TemporaryDirectory(prefix="pib-native-bundles-") as tmp:
            tmp_root = Path(tmp)
            for spec in VARIANTS:
                if args.edu_only and spec.name != "pib5edu":
                    continue
                if args.dry_run:
                    entries.append(
                        dry_run_variant(spec, sources[spec.name], tmp_root,
                                        args.allow_unverified, out_dir, version, optimize=not args.no_optimize)
                    )
                else:
                    entries.append(
                        build_variant(spec, sources[spec.name], tmp_root,
                                      args.allow_unverified, out_dir, version,
                                      optimize=not args.no_optimize)
                    )
    except BundleError as error:
        print(f"build_native_bundles: {error}", file=sys.stderr)
        print("RESULT: FAIL", file=sys.stderr)
        return 1

    summary = {
        "version": version,
        "outDir": str(out_dir),
        "optimized": not args.no_optimize,
        "dryRun": bool(args.dry_run),
        "variants": entries,
    }
    print(json.dumps(summary, indent=2))
    print("RESULT: PASS", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
