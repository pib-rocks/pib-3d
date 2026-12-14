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
