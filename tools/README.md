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

These are the two 44-joint variants for Cerebra. Their GLBs live in the Onshape
ZIPs, outside the checkout. The repository's `meshes/` directory and the
48-joint control model used by the demo have a separate build. For a normal
release go straight to [Native bundles](#native-bundles).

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

Run the commands above to refresh the two generated URDFs and their matching
catalogues when adopting new exports. Review changes in mass, frames and limits.
Both variants have the same 26 driven keys and follower ratios. Local frame
coordinates can differ. The `--check` option resolves each mesh without
writing files. Run `python3 tools/test_native_model.py` for the contract tests.

## Native bundles

Use Python 3.12 and Node 20 or newer. The archive names are labels. The
SHA-256 digests in `build_native_bundles.py` identify the source bytes even
when a re-export has the same file name.

| Variant | Onshape ZIP | SHA-256 |
| --- | --- | --- |
| pib5advanced | `pib_advanced_URDF_2026-12-16_1813_Zero_GLB.zip` | `462af53b9b4375fe28693c8bc6b0e70a60d35e19944125280385f0e4ac72e800` |
| pib5edu | `pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip` | `65f59d1140276ebe6568faef8a75a53f668a5e2d11f13cdc751272196c2e553a` |

Run from the repository root with the two source ZIPs in `~/Downloads`.
The first builder command verifies both ZIPs, URDFs and all mesh paths.
The second command bakes the models and creates the installation archives.

```bash
python3 -m pip install -r tools/requirements-glb.txt
npm ci --prefix tools
advanced="$HOME/Downloads/pib_advanced_URDF_2026-12-16_1813_Zero_GLB.zip"
edu="$HOME/Downloads/pib_edu_URDF_2026-12-16_1803_Zero_GLB.zip"
version=v$(node -p "require('./packages/robot-view/package.json').version")
python3 tools/build_native_bundles.py --version "$version" --advanced "$advanced" --edu "$edu" --dry-run
python3 tools/build_native_bundles.py --version "$version" --advanced "$advanced" --edu "$edu" --out-dir dist
(cd dist && sha256sum --check "robot-model-$version-pib5advanced.zip.sha256" "robot-model-$version-pib5edu.zip.sha256")
```

The builder runs `native_model.py`, `build_web_assets.py` and
`pack_robot_model.py --variant <name> --no-mapping` in a temporary directory.
Its JSON summary goes to stdout and its progress and warnings go to stderr.

| Variant | Source package | Distinct input GLBs | Output |
| --- | --- | ---: | --- |
| `pib5advanced` | `pib_5s` | 122 | `robot-model-<version>-pib5advanced.zip` |
| `pib5edu` | `pib` | 131 | `robot-model-<version>-pib5edu.zip` |

Each native ZIP contains `version.json`, `model.json` and 45 compressed link
GLBs. The tree has 44 joints, 26 driven and 18 followers including 16 mimic
couplings. The backend uses the joint catalogue. Only the legacy ZIP needs
`mapping.json`.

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

### Re-exports and releases

Use `--allow-unverified --dry-run` to inspect a deliberate local re-export,
then omit `--dry-run` for a test bake. Use `--edu-only --edu <archive>` in
place of the pair for an EDU check. An extracted package directory has no
archive digest. Release builds use both ZIPs with verification enabled.

When accepting replacement exports, update the names and hashes in
`build_native_bundles.py`, the tests, this table and the generated fixtures.
Update the two CAD download locations at the same time. Keep the source ZIPs
outside Git. A new source digest and a built model ZIP digest serve different
purposes. Use the latter from each release sidecar in the backend.

The release workflow takes both `PIB_ADVANCED_EXPORT_URL` and
`PIB_EDU_EXPORT_URL` or the two manual URL inputs. It checks each downloaded
ZIP against the corresponding source digest before baking. If either URL is
missing, the run builds only the viewer and the legacy model and emits a
warning. An unexpected digest stops the release. Preview the notes locally with
`python3 tools/release_notes.py --tag "$version"` or add `--legacy-only`
for a build without native bundles.

For a matching deployment, point Cerebra at the versioned viewer tarball and
the backend at the published model tag and checksums. Test installation into
a fresh directory with the backend installer and `--skip-db` before updating
any robot. A regular database-backed model change clears user-recorded poses.
The per-robot S8 check and EDU hardware acceptance in PR-2390 remain separate.
