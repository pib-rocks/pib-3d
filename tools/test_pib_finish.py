"""Small synthetic fixtures for the native GLB appearance path."""
import contextlib
import importlib.util
import io
import json
import shutil
import struct
import unittest
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET

import numpy as np

import build_native_bundles as bundles
import build_web_assets as web
from pib_finish import BUTTON, LOGO_COLORS, INK, ink_inlay, button_palette, finish_key, join


class AppearanceTest(unittest.TestCase):
    def test_new_native_export(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / 'new.urdf'
            def write(*meshes):
                visuals = ''.join(f'<visual><geometry><mesh filename="{mesh}"/>'
                                  '</geometry></visual>' for mesh in meshes)
                root.write_text(f'<robot><link>{visuals}</link></robot>')

            for spec in bundles.VARIANTS:
                with self.subTest(variant=spec.name):
                    write('next-part.GLB', 'root.glb')
                    self.assertEqual(bundles.appearance_args(spec, root, True),
                                     ['--pib-finish', '--pib-exterior'])
                    self.assertEqual(bundles.appearance_args(spec, root, False), ['--pib-finish'])
                    for meshes in [(), ('base.stl',), ('head.glb', 'base.stl')]:
                        write(*meshes)
                        self.assertEqual(bundles.appearance_args(spec, root, True), [])

    def test_advanced_inlay_counts(self):
        from pib_finish import report_appearance
        counts = Counter(letters=8, five=1, caps=3, glass=1, display=1, camera=1, mic=1)
        with contextlib.redirect_stderr(io.StringIO()) as errors, contextlib.redirect_stdout(io.StringIO()):
            report_appearance(counts, 'pib_5s')
            self.assertEqual(errors.getvalue(), '')
            counts['letters'] -= 1
            report_appearance(counts, 'pib_5s')
        self.assertIn('WARNING: advanced letters: found 7, expected 8', errors.getvalue())

    @unittest.skipUnless(importlib.util.find_spec('trimesh'), 'optional GLB bake')
    def test_advanced_badge_and_renumbered_inlays(self):
        from pib_finish import bake_link
        import trimesh
        frame = np.eye(4)
        frame[:3, 3] = [.09, .075, .008]
        instances, cache = [], {}
        for name, x, y, value in [('B55a_Logo_plate_4s', 0, 0, 230),
                                  ('__41', -12, -15, 232), ('__99', 25, 12, 232)]:
            path = name + '.glb'
            v = np.array([[x, y, -.6], [x, y + 1, 0], [x + 1, y + 1, 0]]) / 1000
            data = v, np.tile([0., 0., 1.], (3, 1)), np.array([[0, 1, 2]])
            cache[path, None] = {('shell', (value,) * 3, 255): data}
            instances.append((path, frame, None))
        counts = Counter()
        with TemporaryDirectory() as tmp:
            out = Path(tmp) / 'root.glb'
            bake_link(instances, cache, out, counts=counts)
            self.assertEqual(counts, Counter(letters=1, five=1))
            scene = trimesh.load(out, force='scene', process=False)
            self.assertEqual(len(scene.geometry), 1)

    def test_missing_inlays_are_reported(self):
        from pib_finish import report_appearance
        with contextlib.redirect_stderr(io.StringIO()) as errors, contextlib.redirect_stdout(io.StringIO()):
            report_appearance(Counter(letters=12, caps=3))
        self.assertIn('WARNING: edu five', errors.getvalue())
        self.assertNotIn('WARNING: edu letters', errors.getvalue())

    def test_badge_uses_local_coordinates(self):
        frame = np.eye(4)
        frame[:3, 3] = [-.1, -.2, 0]
        grey = (232, 232, 232)

        def ink(x, y, depth=.6):
            v = np.array([[x, y, -depth], [x + 1, y + 1, 0]]) / 1000
            return ink_inlay(frame, 'insert', v - frame[:3, 3], grey)
        self.assertEqual(ink(-16, -15), INK)
        self.assertEqual(ink(25, 12), INK)
        self.assertEqual(ink(25, 12, 2), grey)
        self.assertEqual(ink(1, 0), grey)
        self.assertEqual(ink_inlay(None, 'insert', np.zeros((2, 3)), grey), grey)

    def test_caps_only(self):
        white = [253, 253, 253, 255]
        top = np.array([[0, 0, .0182], [0, 0, .025]])
        self.assertEqual(finish_key(BUTTON, top, white, LOGO_COLORS[0])[0], 'led')
        self.assertEqual(finish_key(BUTTON, top * .1, white, LOGO_COLORS[1])[0], 'shell')
        self.assertEqual(finish_key(BUTTON, top, white, None)[0], 'shell')

    def test_button_order(self):
        def switch(y):
            return ET.fromstring(f'<visual><origin xyz="0 {y} 0"/><geometry>'
                                 f'<mesh filename="{BUTTON}.glb"/></geometry></visual>')
        switches = [switch(.1), switch(.2), switch(.3)]
        self.assertEqual(button_palette(switches[:2]), {})
        self.assertEqual(button_palette(switches[::-1]), dict(zip(switches, LOGO_COLORS)))

    def test_camera_alpha(self):
        self.assertEqual(finish_key('Glass', np.empty((0, 3)), [1, 2, 3, 127]),
                         ('glass', (1, 2, 3), 127))

    @unittest.skipUnless(importlib.util.find_spec("trimesh") and importlib.util.find_spec("PIL")
                         and shutil.which("node") and Path(web.TOOLS_NODE_MODULES).is_dir(),
                         "requires the native GLB build dependencies")
    def test_compressed_link_keeps_normals_glass_and_all_three_emitters(self):
        import trimesh
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            robot = ET.fromstring('<robot name="pib"><link name="body"/></robot>')
            for name, value, alpha in [("Shell", 60, 255), ("Glass", 60, 127), (BUTTON, 253, 255)]:
                box = trimesh.creation.box(extents=[.01, .01, .004])
                if name == BUTTON:
                    box.apply_translation([0, 0, .021])
                # Model a CAD box with separate normals on the three faces at each corner.
                box.unmerge_vertices()
                box.vertex_normals = np.repeat(box.face_normals, 3, axis=0)
                mat = trimesh.visual.material.PBRMaterial(baseColorFactor=[value]*3 + [alpha])
                box.visual = trimesh.visual.TextureVisuals(material=mat)
                box.export(root / f"{name}.glb", include_normals=True)
                for y in ([-.02, 0, .02] if name == BUTTON else [0]):
                    vis = ET.SubElement(robot[0], "visual")
                    ET.SubElement(vis, "origin", xyz=f"0 {y} 0")
                    ET.SubElement(ET.SubElement(vis, "geometry"), "mesh",
                                  filename=f"package://pib/{name}.glb")
            urdf = root / "test.urdf"
            ET.ElementTree(robot).write(urdf)
            out = root / "web"
            with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
                web.build(str(urdf), str(out), "package://pib/", str(root), finish=True)
            model = json.loads((out / "model.json").read_text())
            self.assertTrue(model["pibFinish"])
            self.assertEqual(model["links"][0]["cadHardware"], ["buttons"])
            data = (out / "meshes" / "body.glb").read_bytes()
            document = json.loads(data[20:20 + struct.unpack_from("<I", data, 12)[0]])
            self.assertIn("EXT_meshopt_compression", document["extensionsRequired"])
            materials = {m["name"]: m for m in document["materials"]}
            self.assertEqual(materials["pib-glass"]["alphaMode"], "BLEND")
            alpha = materials["pib-glass"]["pbrMetallicRoughness"]["baseColorFactor"][3]
            self.assertAlmostEqual(alpha, 127 / 255)
            for rgb in LOGO_COLORS:
                self.assertIn("emissiveTexture", materials["pib-led-%02x%02x%02x" % rgb])
            self.assertEqual(len(document["images"]), 1)
            for mesh in document["meshes"]:
                for prim in mesh["primitives"]:
                    self.assertIn("NORMAL", prim["attributes"])
                    if document["materials"][prim["material"]]["name"] == "pib-shell":
                        normals = document["accessors"][prim["attributes"]["NORMAL"]]
                        self.assertEqual(normals["count"], 24)

    def test_sharp_edge(self):
        zero, x, y, z = np.zeros(3), *np.eye(3)
        f = np.array([[0, 1, 2]])
        _, normals, faces = join([(np.array([zero, x, y]), np.tile(z, (3, 1)), f),
                                  (np.array([zero, z, x]), np.tile(y, (3, 1)), f)])
        self.assertEqual(len(normals), 6)
        np.testing.assert_array_equal(faces[1], [3, 4, 5])
        self.assertEqual(np.dot(normals[0], normals[3]), 0)

    @unittest.skipUnless(importlib.util.find_spec('embreex') and importlib.util.find_spec('trimesh'),
                         'optional visibility bake')
    def test_closed_link(self):
        from pib_exterior import exposed_faces
        import trimesh
        cube = trimesh.creation.box()
        v = np.vstack((cube.vertices, cube.vertices / 2))
        f = np.vstack((cube.faces, cube.faces + len(cube.vertices)))
        mask = exposed_faces(v, f, samples=16)
        self.assertTrue(mask[:12].all())
        self.assertFalse(mask[12:].any())


if __name__ == '__main__':
    unittest.main()
