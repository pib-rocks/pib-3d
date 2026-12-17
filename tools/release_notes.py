#!/usr/bin/env python3
"""Write the markdown release notes for one tag.

The notes are generated, not typed into the release form, so the assets a
release actually carries and the state of the model stay in step with the
build: ``.github/workflows/release.yml`` renders this file and passes it to
``gh release create/edit --notes-file``.

Every tag carries the legacy control-model archive ``robot-model-<tag>.zip``
(48 joints, ``mapping.json`` included). A release that was built with the two
native CAD exports additionally carries one archive per variant:

    robot-model-<tag>-pib5advanced.zip   native model, 45 links / 44 joints
    robot-model-<tag>-pib5edu.zip        the same tree, package://pib/

Nothing here claims more than the build proves: the per-joint ``verified``
state is per robot and stays false until the S8 functional check has passed on
that machine, and the EDU bundle is validated against the backend joint
catalogue but is not hardware-accepted before the 5s EDU run in PR-2390.

    python3 tools/release_notes.py --tag v0.15.0
    python3 tools/release_notes.py --tag v0.15.0 --out "$RUNNER_TEMP/release-notes.md"
"""
import argparse
import json
import sys
from pathlib import Path

from build_native_bundles import VARIANTS

VIEW_PACKAGE = Path(__file__).resolve().parents[1] / "packages" / "robot-view" / "package.json"
CONTROL_JOINTS = 48


def asset(tag, variant=None):
    if variant is None:
        return f"robot-model-{tag}.zip"
    return f"robot-model-{tag}-{variant}.zip"


def render(tag, *, native=True):
    """Describe the viewer that npm packed and the bundles built by this run."""
    viewer = json.loads(VIEW_PACKAGE.read_text(encoding="utf-8"))["version"]
    lines = [
        f"# pib-3d {tag}",
        "",
        "## Assets",
        "",
        "| File | Contents |",
        "| --- | --- |",
        f"| `pib-robot-view-{viewer}.tgz` | `@pib/robot-view` library, eyes GIF and fallback hardware |",
        f"| `{asset(tag)}` | legacy control model, {CONTROL_JOINTS} joints, `mapping.json` included |",
    ]
    if native:
        for spec in VARIANTS:
            lines.append(
                f"| `{asset(tag, spec.name)}` | native model for `{spec.name}`, "
                f"source meshes under `package://{spec.package_name}/meshes/` |"
            )
    lines += ["", "Each model ZIP has a `.sha256` file for installation.", ""]
    if not native:
        lines += ["This build omitted the optional native bundles.", ""]
        return "\n".join(lines)

    lines += [
        "## Native GLB models",
        "",
        f"Native model version `{tag}` has 45 links, 44 joints, 26 driven, 18 followers, 16 mimic "
        "couplings. Each link has one compressed GLB. The native bundles use joint names "
        "`dof_<stable key>` and the couplings in `model.json` without a separate `mapping.json`.",
        "",
        "Both variants use the new head in the zero pose. The build preserves CAD normals, "
        "lens transparency and logo details, lights the three button caps and removes hidden "
        "surfaces per link for exterior viewing. The viewer reuses the supplied hardware "
        "and supports the existing eyes GIF via `eyes-url`.",
        "",
        "## Verification and installation",
        "",
        "- The per-joint `verified` state is **per robot** and stays `false` until the S8 "
        "functional check has passed on that machine.",
        "- `pib5edu` is validated against the backend joint catalogue. It is **not "
        "hardware-accepted** until the 5s EDU run in PR-2390 passes.",
        "- Before upgrading an existing installation, back up user poses. The current "
        "backend installer clears user-recorded poses when it installs a new model with "
        "database updates enabled.",
        "",
        "## Source CAD exports",
        "",
        "| Export | SHA-256 |",
        "| --- | --- |",
    ]
    for spec in VARIANTS:
        lines.append(f"| `{spec.archive_name}` | `{spec.archive_sha256}` |")
    advanced, edu = VARIANTS
    lines += [
        "",
        "To rebuild from the two verified archives, run these commands from the repository root.",
        "",
        "```bash",
        "python3 -m pip install -r tools/requirements-glb.txt",
        "npm ci --prefix tools",
        f"python3 tools/build_native_bundles.py --version {tag} \\",
        f"    --advanced {advanced.archive_name} \\",
        f"    --edu {edu.archive_name}",
        "```",
        "",
    ]
    return "\n".join(lines)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tag", required=True, help="release tag, e.g. v0.15.0")
    parser.add_argument("--legacy-only", action="store_true",
                        help="omit native bundles when the build lacked the CAD exports")
    parser.add_argument("--out", help="write the markdown here instead of stdout")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    tag = args.tag.strip()
    if not tag:
        print("release_notes: --tag must not be empty", file=sys.stderr)
        return 2
    notes = render(tag, native=not args.legacy_only)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(notes, encoding="utf-8")
        print(f"wrote {out}", file=sys.stderr)
    else:
        sys.stdout.write(notes)
    return 0


if __name__ == "__main__":
    sys.exit(main())
