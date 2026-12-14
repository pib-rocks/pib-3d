# tools

Everything that turns the Onshape export into the model we use is scripted, so
a new export can be processed again without hand work.

```bash
python3 tools/urdf_reduce.py       # urdf/pib.urdf      -> urdf/pib.control.urdf
python3 tools/urdf_verify.py       # compares both, prints PASS/FAIL
python3 tools/check_meshes.py      # every mesh reference resolves, none unused
python3 tools/compare_urdf.py a.urdf b.urdf   # structure exact, numbers to 1e-9
python3 tools/build_web_assets.py  # urdf -> web/model.json + web/meshes/*.glb
python3 tools/visibility_bake.py   # ray-casts the model -> docs/visibility.json
python3 tools/hide_part.py <name>  # edit visual_overrides.json (hide / keep a part)
python3 tools/urdf_tree.py         # draws docs/pib.control.tree.png
python3 tools/native_model.py --help  # native export -> generated URDF + joint catalogue
python3 tools/build_native_bundles.py --help  # both native exports -> dist/robot-model-*.zip
python3 tools/release_notes.py --tag v0.2.0   # the markdown notes of one release
python3 tools/serve_web.py 8099    # static viewer
```

`urdf_reduce.py` welds every joint that is not a real axis (fixed mates, loop
closures, four-bar couplings), moves each part's mesh, mass and inertia into
the link that remains, restores the left wrist roll (PR-2089) and puts the
doors into their closed rest pose. `urdf_verify.py` drives both models and
requires the parts to land in the same place.

Dependencies: `numpy` for the reducer and the verifier, `trimesh` for the web
assets and the bake, `open3d` (Embree) for the visibility rays, `matplotlib`
for the tree picture.

`visibility_bake.py` merges all 399 visual instances into one triangle soup,
ray-casts it from 32 directions in two door poses and records how many views
each instance wins. The reducer drops the geometry of the instances that never
win a pixel — the mass and inertia stay in the link. `visual_overrides.json`
lists parts to keep or drop regardless of the measurement.

After replacing `urdf/pib.urdf` with a newer export, read its joint names
before running: `KEEP_EXACT` and `DROP_RE` in `urdf_reduce.py` are written
against this naming. The reducer prints anything it cannot classify.

## Native model exports

`native_model.py` takes the native CAD export as delivered — 45 links, 44
revolute joints named `dof_<stable key>`, no `<mimic>`, no collision geometry —
validates it against the contract, injects the 16 finger couplings (8 PIP at
13/18, 8 DIP at 8/18, both thumb tip hinges stay free) and writes the model plus
one catalogue of all 44 joints. The export differs between variants only in the
package its meshes are resolved under, so `--package-name` (default `pib_5s`)
and `--variant` (default `pib5advanced`) select it; leave both out for Advanced.
Nothing is hand-typed: every origin, axis and limit comes from the URDF.

```bash
# Advanced: package://pib_5s/meshes/, 117 distinct meshes
python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf \
    --package <export> \
    --out-urdf urdf/pib_5s.generated.urdf \
    --out-catalogue joints/pib5s.catalogue.json
python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf \
    --package <export> --check

# EDU: package://pib/meshes/, 130 distinct meshes, identical limits
python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \
    --package <export> --package-name pib --variant pib5edu \
    --out-urdf urdf/pib_edu.generated.urdf \
    --out-catalogue joints/pib5edu.catalogue.json
python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \
    --package <export> --package-name pib --variant pib5edu --check
```

The two committed fixtures are `urdf/pib_5s.generated.urdf` with
`joints/pib5s.catalogue.json` for Advanced and `urdf/pib_edu.generated.urdf`
with `joints/pib5edu.catalogue.json` for EDU. Both catalogues carry the same 26
driven keys in the same order, the same limits and the same follower ratios; they
differ only in `variant` and `source`. `--check` validates and resolves every mesh
file without writing anything. `tools/test_native_model.py` covers the contract
violations and both package names.

## Native bundles

`build_native_bundles.py` runs the whole pipeline for both variants from the two
delivered CAD export archives, so a release does not depend on anyone remembering
the three steps and their flags:

```
pib_advanced_2026-12-12_STL.zip              dfe664865b16d4b12ea4972349be95f1344dc636b963517c7265e676c71b9f7c
pib_edu_URDF_2026-12-14_Zero_STL.zip         d100d51d82f5d08753452da0c03bade656b6e9174fb6a30e912671fc6278f38f
```

```bash
python3 tools/build_native_bundles.py --version v0.2.0 \
    --advanced ~/Downloads/pib_advanced_2026-12-12_STL.zip \
    --edu ~/Downloads/pib_edu_URDF_2026-12-14_Zero_STL.zip \
    --out-dir dist
```

The same two bundles by hand, one command per variant (the builder runs exactly
these, in a temporary directory):

```bash
# pib5advanced -> dist/robot-model-v0.2.0-pib5advanced.zip
python3 tools/native_model.py --urdf <export>/pib_5s/urdf/pib_5s.urdf \
    --package <export>/pib_5s --package-name pib_5s --variant pib5advanced \
    --out-urdf /tmp/adv/model.urdf --out-catalogue /tmp/adv/catalogue.json
python3 tools/build_web_assets.py --urdf /tmp/adv/model.urdf \
    --package-root <export>/pib_5s --mesh-prefix package://pib_5s/ --out /tmp/adv/web
python3 tools/pack_robot_model.py --version v0.2.0 --variant pib5advanced --no-mapping \
    --web /tmp/adv/web --out dist/robot-model-v0.2.0-pib5advanced.zip

# pib5edu -> dist/robot-model-v0.2.0-pib5edu.zip
python3 tools/native_model.py --urdf <export>/pib/urdf/pib.urdf \
    --package <export>/pib --package-name pib --variant pib5edu \
    --out-urdf /tmp/edu/model.urdf --out-catalogue /tmp/edu/catalogue.json
python3 tools/build_web_assets.py --urdf /tmp/edu/model.urdf \
    --package-root <export>/pib --mesh-prefix package://pib/ --out /tmp/edu/web
python3 tools/pack_robot_model.py --version v0.2.0 --variant pib5edu --no-mapping \
    --web /tmp/edu/web --out dist/robot-model-v0.2.0-pib5edu.zip
```

Per variant it verifies the source SHA-256, extracts the export, then runs
`native_model.py`, `build_web_assets.py` and `pack_robot_model.py` into a
temporary directory and writes two files into `--out-dir`:

| variant | package | archive | contents |
|---|---|---|---|
| `pib5advanced` | `pib_5s` | `robot-model-<version>-pib5advanced.zip` | 45 links, 44 joints, 26 driven, 18 followers, 16 mimic |
| `pib5edu` | `pib` | `robot-model-<version>-pib5edu.zip` | the same tree, `package://pib/meshes/` (130 meshes) |

Each archive gets a `<zip>.sha256` in `sha256sum` format, and the JSON summary on
stdout lists both archives with their sha256, byte size, links, joints,
driven/mimic counts and mesh count. Progress and the three tools' output go to
stderr. The two variants differ only in the package their meshes resolve under
(and in the meshes themselves); the joint tree, limits and couplings are the
same, and nothing is hand-typed.

- `--allow-unverified` skips the archive hash check (for a deliberate re-export).
  A directory given instead of a `.zip` is never hash-checked; it must contain
  `<package>/urdf/<urdf>` or — when it already is the package root —
  `urdf/<urdf>`.
- `--no-optimize` is passed through to `build_web_assets.py`, which ships the raw
  GLB bake (~35 MB) instead of the Meshopt-compressed one (~3 MB).
- `--dry-run` verifies the sources, validates each URDF against the model
  contract and prints the plan without baking anything (no trimesh, no Node).

`pack_robot_model.py` gets two flags for this: `--variant <name>` writes
`"variant"` into `version.json`, and `--no-mapping` packs a native bundle — the
couplings are `<mimic>` entries in `model.json` and every joint is named
`dof_<key>`, so the archive carries no `mapping.json` and `version.json["sha256"]`
lists only `model.json`. Neither flag given keeps the legacy archive byte for
byte: `version.json`, `model.json`, `mapping.json`, `meshes/*.glb`.

```bash
python3 tools/pack_robot_model.py --version v0.2.0 --variant pib5advanced --no-mapping \
    --web dist/pib5advanced/web --out dist/robot-model-v0.2.0-pib5advanced.zip
```

`release_notes.py --tag <tag>` renders the notes the release workflow publishes:
the asset list for both variants plus the legacy `robot-model-<tag>.zip`, the
native model version and its counts, the verification caveats (per-joint
`verified` is per robot and `false` until S8; `pib5edu` is not hardware-accepted
before PR-2390) and both source hashes above. `tools/test_native_bundles.py`
covers the packer flags, the dry run, the hash rejection and the notes.

`.github/workflows/release.yml` builds the legacy archive on every tag and the
two native ones when `PIB_ADVANCED_EXPORT_URL` and `PIB_EDU_EXPORT_URL` (secrets,
or the `workflow_dispatch` inputs) point at the two exports; it renders the notes
with `release_notes.py` and passes them with `--notes-file`. The archives and
their `.sha256` files are attached to the release, never committed — `dist/` is
gitignored.
