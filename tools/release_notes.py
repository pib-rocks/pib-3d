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

    python3 tools/release_notes.py --tag v0.2.0
    python3 tools/release_notes.py --tag v0.2.0 --out "$RUNNER_TEMP/release-notes.md"
"""
import argparse
import sys

ADVANCED_ARCHIVE_SHA256 = "dfe664865b16d4b12ea4972349be95f1344dc636b963517c7265e676c71b9f7c"
EDU_ARCHIVE_SHA256 = "d100d51d82f5d08753452da0c03bade656b6e9174fb6a30e912671fc6278f38f"
ADVANCED_ARCHIVE_NAME = "pib_advanced_2026-12-12_STL.zip"
EDU_ARCHIVE_NAME = "pib_edu_URDF_2026-12-14_Zero_STL.zip"

NATIVE_LINKS = 45
NATIVE_JOINTS = 44
NATIVE_DRIVEN = 26
NATIVE_FOLLOWERS = 18
NATIVE_MIMIC = 16
CONTROL_JOINTS = 48

VARIANTS = (
    ("pib5advanced", "Advanced", "`package://pib_5s/meshes/` (117 distinct meshes)"),
    ("pib5edu", "EDU", "`package://pib/meshes/` (130 distinct meshes)"),
)


def asset(tag, variant=None):
    if variant is None:
        return f"robot-model-{tag}.zip"
    return f"robot-model-{tag}-{variant}.zip"


def render(tag):
    """The release notes as markdown."""
    lines = [
        f"# pib-3d {tag}",
        "",
        "`@pib/robot-view` as a tarball, and the robot model as archives the robot "
        "installs locally. Every archive has a `.sha256` next to it.",
        "",
        "## Assets",
        "",
        "| file | what it is |",
        "| --- | --- |",
        f"| `pib-robot-view-<version>.tgz` | the viewer component, `dist/` only |",
        f"| `{asset(tag)}` | legacy control model, {CONTROL_JOINTS} joints, "
        "`mapping.json` included |",
    ]
    for name, label, _prefix in VARIANTS:
        lines.append(
            f"| `{asset(tag, name)}` | native model `{tag}`, variant `{name}` ({label}) |"
        )
    lines += [
        "",
        "The two native archives are attached only when the release build was given the two "
        "CAD exports; a tag built without them carries the legacy archive and the tarball "
        "only. Every archive ships with the `.sha256` the robot verifies before installing.",
        "",
        "## Robot model",
        "",
        f"- Legacy `{asset(tag)}`: the reduced 48-joint control model with its "
        "joint-to-motor `mapping.json`. Unchanged in shape.",
        f"- Native model version `{tag}`: {NATIVE_LINKS} links, {NATIVE_JOINTS} joints, "
        f"{NATIVE_DRIVEN} driven, {NATIVE_FOLLOWERS} followers, {NATIVE_MIMIC} mimic "
        "couplings. The native bundles carry no `mapping.json`: the couplings are "
        "`<mimic>` entries in `model.json` and every joint is named `dof_<stable key>`.",
        "",
        "### Variants",
        "",
    ]
    for name, label, prefix in VARIANTS:
        lines.append(f"- **`{name}`** — `{asset(tag, name)}`, meshes under {prefix}.")
    lines += [
        "",
        "## Verification state",
        "",
        "- The per-joint `verified` state is **per robot** and stays `false` until the S8 "
        "functional check has passed on that machine. A released bundle does not change it.",
        "- `pib5edu` is exported and validated against the backend joint catalogue (same 26 "
        "driven keys, same limits, same follower ratios as `pib5advanced`). It is **not "
        "hardware-accepted** until the 5s EDU run in PR-2390 passes.",
        "",
        "## Source CAD exports",
        "",
        "The native bundles are built from these delivered exports, pinned by SHA-256:",
        "",
        "| export | sha256 |",
        "| --- | --- |",
        f"| `{ADVANCED_ARCHIVE_NAME}` | `{ADVANCED_ARCHIVE_SHA256}` |",
        f"| `{EDU_ARCHIVE_NAME}` | `{EDU_ARCHIVE_SHA256}` |",
        "",
        "Rebuild both with:",
        "",
        "```bash",
        f"python3 tools/build_native_bundles.py --version {tag} \\",
        f"    --advanced {ADVANCED_ARCHIVE_NAME} \\",
        f"    --edu {EDU_ARCHIVE_NAME}",
        "```",
        "",
    ]
    return "\n".join(lines)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tag", required=True, help="release tag, e.g. v0.2.0")
    parser.add_argument("--out", help="write the markdown here instead of stdout")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    tag = args.tag.strip()
    if not tag:
        print("release_notes: --tag must not be empty", file=sys.stderr)
        return 2
    notes = render(tag)
    if args.out:
        from pathlib import Path

        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(notes, encoding="utf-8")
        print(f"wrote {out}", file=sys.stderr)
    else:
        sys.stdout.write(notes)
    return 0


if __name__ == "__main__":
    sys.exit(main())
