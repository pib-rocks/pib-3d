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
python3 tools/native_assets.py --help  # pack the two checked-in models or refresh from CAD
python3 tools/release_notes.py --tag v0.15.0  # preview the release notes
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

The two optimized 44-joint models for Cerebra live in `models/`. The demo uses
the separate 48-joint control model and `meshes/`. For a normal release go
straight to [Native bundles](#native-bundles). The following low-level commands
are useful for inspecting a CAD export.

`native_model.py` takes the native CAD export as delivered — 45 links, 44
revolute joints named `dof_<stable key>`, no `<mimic>`, no collision geometry —
validates it against the contract, injects the 16 finger couplings (8 PIP at
13/18, 8 DIP at 8/18, both thumb tip hinges stay free) and writes the model plus
one catalogue of all 44 joints. The two exports use different meshes and
package names. The defaults for `--package-name` and `--variant` select
Advanced (`pib_5s` and `pib5advanced`). Every origin, axis and limit comes
from the URDF. In these examples `<export>` is the extracted package directory.

```bash
# Advanced: package://pib_5s/meshes/, 122 distinct GLBs
python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf \
    --package <export> \
    --out-urdf urdf/pib_5s.generated.urdf \
    --out-catalogue joints/pib5s.catalogue.json
python3 tools/native_model.py --urdf <export>/urdf/pib_5s.urdf \
    --package <export> --check

# EDU: package://pib/meshes/, 131 distinct GLBs
python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \
    --package <export> --package-name pib --variant pib5edu \
    --out-urdf urdf/pib_edu.generated.urdf \
    --out-catalogue joints/pib5edu.catalogue.json
python3 tools/native_model.py --urdf <export>/urdf/pib.urdf \
    --package <export> --package-name pib --variant pib5edu --check
```

## Native bundles

**For a release**, push the version tag as usual. The workflow packages both
models from Git. It checks the source pins, generated files and mesh checksums
before publishing. No CAD download, URL, secret or native optimization is needed.

To test just this step locally from a clean checkout, use Python 3.12.

```bash
python3 tools/native_assets.py pack --version v-local
(cd dist && sha256sum --check robot-model-v-local-*.zip.sha256)
```

Each variant produces `robot-model-<version>-<variant>.zip` and a SHA-256 file.
The archive contains `version.json`, `model.json` and 45 compressed GLBs.
There are 44 joints, 26 driven and 18 followers including 16 mimic couplings.
Only the legacy control model needs `mapping.json`.

### Refresh after a CAD change

Keep the original ZIPs outside Git. Review the export, then update its name
and SHA-256 in `tools/build_native_bundles.py`. Use Python 3.12 and Node 20+.
Install the dependencies once with `python3 -m pip install -r tools/requirements-glb.txt`
and `npm ci --prefix tools`. Run one command for the changed variant or supply
both flags together.

```bash
python3 tools/native_assets.py refresh --edu ~/Downloads/pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip
```

For Advanced use `--advanced <path-to-zip>`. The command verifies the ZIP and
updates the generated URDF, joint catalogue and corresponding `models/` directory.
Review the changes, run `python3 -S tools/test_native_assets.py` and commit the
generated files with the pin change. A new release tag delivers the update.
Use `tools/build_native_bundles.py --help` for local experiments with unverified
exports or unoptimized meshes.

### Appearance and performance

For both native variants, the builder inspects **visual mesh references**.
When all end in `.glb`, it enables `--pib-finish` and, on optimized builds,
`--pib-exterior`. STL and mixed inputs retain the original bake. The low-level
`build_web_assets.py` command requires those flags explicitly.

- The bake keeps the CAD normals at sharp edges, batches opaque colours per link
  and preserves glass transparency. The three button caps share a small emissive
  texture. There are no additional scene lights or postprocessing passes.
- Exterior sampling runs once per rigid link before compression. It is intended
  for outside views. For a cutaway, invoke `build_web_assets.py` with
  `--pib-finish` alone. The bundle option `--no-optimize` also skips compression.
- The display, camera, microphone and buttons set `cadHardware` on their links.
  The viewer uses `pibFinish` for lighting and avoids duplicate hardware. With a
  CAD display, set `eyes-url` to play the existing GIF. Without it, the LCD
  retains its static CAD artwork.
- Inspect the `pib finish` report after each export. Expected counts are 8 letters
  for Advanced or 12 for EDU, one 5, three caps, one glass, one display, one
  camera and one microphone. Check the badge, vents, glass and button colours
  in the viewer if the CAD part names, palette or local positions change.
  `python3 tools/test_pib_finish.py` exercises the bake with synthetic inputs.

### Installation

Use the release ZIP checksums for the backend. The source checksums in
`models/*/manifest.json` identify the CAD inputs and serve a different purpose.

For a matching deployment, point Cerebra at the versioned viewer tarball and
the backend at the published model tag and checksums. Test installation into
a fresh directory with the backend installer and `--skip-db` before updating
any robot. A regular database-backed model change clears user-recorded poses.
The per-robot S8 check and EDU hardware acceptance in PR-2390 remain separate.
