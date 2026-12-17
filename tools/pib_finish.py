"""Opt-in display materials for native Onshape GLBs. Never alters the CAD export.

Positions here are in metres in the part's local CAD frame. The B55 and E25
rules use the measured badge and button geometry on both native models.
"""
from collections import defaultdict
import sys
from pathlib import Path

import numpy as np

BUTTON = 'E25_RGB_button'
BADGES = {'B55_Logo_edu', 'B55a_Logo_plate_4s'}
LOGO_COLORS = ((0, 159, 227), (149, 27, 129), (230, 0, 126))  # i, stem, dot
INK = (40, 40, 41)
HARDWARE = {'E05_LCD_Display': 'display', 'Oak_D_lite': 'camera',
            'E12_Usb_mic_array': 'mic', BUTTON: 'buttons'}


def linear(rgb):
    """The Onshape palette numbers match the sRGB swatches in the CAD UI."""
    x = np.asarray(rgb, dtype=float) / 255
    return np.where(x < .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4)


def finish_key(part, vertices, rgba, led=None):
    """Only the actual diffuser is an emitter."""
    rgb, alpha = tuple(rgba[:3]), int(rgba[3])
    if part == 'E05_LCD_Display' and rgb == (67, 72, 77):
        rgb = (9, 10, 12)
    if part == BUTTON and led is not None and rgb == (253, 253, 253):
        # The white material also occurs on the PCB, behind the switch.
        if vertices[:, 2].min() > .018 and vertices[:, 2].max() < .0251:
            return 'led', led, 255
    if alpha < 255:
        return 'glass', rgb, alpha
    return 'shell', rgb, 255


def button_palette(visuals):
    # The robot looks along +X. From the front, +Y is the right of the image.
    buttons = [v for v in visuals if Path(v.find('geometry/mesh').get('filename')).stem == BUTTON]
    if len(buttons) != 3:
        return {}
    if any(v.find('origin') is None or not v.find('origin').get('xyz') for v in buttons):
        return {}
    buttons.sort(key=lambda v: float(v.find('origin').get('xyz').split()[1]))
    return dict(zip(buttons, LOGO_COLORS))


def load_part(path, led):
    """Read normals before Scene.dump/Trimesh.copy can discard them.

    Distinct CAD patches may share a position but have different normals.
    Keeping these through welding leaves edge splits intact, even on chamfers.
    """
    import trimesh
    scene = trimesh.load(path, force='scene', process=False)
    part = Path(path).stem
    groups = defaultdict(list)
    for node in scene.graph.nodes_geometry:
        transform, key = scene.graph[node]
        g = scene.geometry[key]
        if g.is_empty:
            continue
        mat = getattr(g.visual, 'material', None)
        rgba = getattr(mat, 'baseColorFactor', None)
        if rgba is None:
            rgba = (255, 255, 255, 255)
        vertices = g.vertices.view(np.ndarray)
        normals = g.vertex_normals.view(np.ndarray)
        if not np.array_equal(transform, np.eye(4)):
            vertices = trimesh.transform_points(vertices, transform)
            normals = trimesh.unitize(normals @ np.linalg.inv(transform[:3, :3]))
        k = finish_key(part, vertices, rgba, led)
        groups[k].append((vertices, normals, g.faces.view(np.ndarray)))
    return {k: join(parts) for k, parts in groups.items()}


def join(parts):
    vertices, normals, faces = zip(*parts)
    offsets = np.cumsum([0] + [len(v) for v in vertices[:-1]])
    return (np.concatenate(vertices), np.concatenate(normals),
            np.concatenate([f + o for f, o in zip(faces, offsets)]))


def diffuse(rgb):
    # Separate the two print finishes from the electronics and logo materials.
    if rgb == (230, 230, 230):
        return np.ones(3)
    if rgb == (60, 60, 60):
        return linear((33, 37, 43))
    return linear(rgb)


def ink_inlay(badge_from_link, part, points, rgb):
    """Match flush inlays by position, even after a CAD rename.

    Both plates have a white base. Onshape exports the pale lettering and
    the 5 as separate solids whose generated names change between variants.
    """
    if badge_from_link is None or part in BADGES or rgb != (232, 232, 232):
        return rgb
    points = 1000 * (points @ badge_from_link[:3, :3].T + badge_from_link[:3, 3])
    lo, hi = points.min(axis=0), points.max(axis=0)
    text = lo[0] >= -18 and hi[0] <= 31 and lo[1] >= -16.1 and hi[1] <= -11
    five = lo[0] >= 24 and hi[0] <= 33 and lo[1] >= 10 and hi[1] <= 17.5
    if (text or five) and abs(lo[2] + .6) < .01 and abs(hi[2]) < .01:
        return INK
    return rgb


def diffuser():
    """Small shared intensity lookup for the three caps. No light or bloom pass."""
    from PIL import Image
    y, x = np.mgrid[-1:1:64j, -1:1:64j]
    r2 = x * x + y * y
    light = .51 + .49 * np.exp(-1.6 * r2 * r2)
    return Image.fromarray(np.round(255 * light ** (1 / 2.2)).astype(np.uint8)).convert("RGB")


def report_appearance(counts, robot_name="pib"):
    variant = "advanced" if robot_name == "pib_5s" else "edu"
    expected = {"letters": 8 if variant == "advanced" else 12, "five": 1, "caps": 3, "glass": 1,
                "display": 1, "camera": 1, "mic": 1}
    print("pib finish: " + ", ".join(f"{key}={counts[key]}" for key in expected))
    for key, n in expected.items():
        if counts[key] != n:
            print(f"WARNING: {variant} {key}: found {counts[key]}, expected {n}. "
                  "Check the new part names, colours and local geometry.", file=sys.stderr)


def bake_link(instances, cache, out, exterior=False, counts=None):
    """Batch by link, keeping glass, detail and individually lit caps separate."""
    import trimesh
    batches = defaultdict(list)
    cap_uv = {}
    hardware = set()
    badge = next((np.linalg.inv(t) for p, t, _ in instances if Path(p).stem in BADGES), None)
    for path, transform, led in instances:
        key = (path, led)
        if key not in cache:
            cache[key] = load_part(path, led)
        part = Path(path).stem
        if part in HARDWARE:
            hardware.add(HARDWARE[part])
            if counts is not None:
                counts[HARDWARE[part]] += 1
        for (role, rgb, alpha), (vertices, normals, faces) in cache[key].items():
            rot = transform[:3, :3].T
            points = vertices @ rot + transform[:3, 3]
            ink = ink_inlay(badge, part, points, rgb)
            if counts is not None:
                if ink != rgb:
                    centre = badge[:3, :3] @ points.mean(axis=0) + badge[:3, 3]
                    counts["five" if centre[1] > 0 else "letters"] += 1
                if role == "led":
                    counts["caps"] += 1
                if role == "glass" and part == "Glass":
                    counts["glass"] += 1
            # Keep fine outlines, lens contours and face fillets out of decimation.
            detail = (ink != rgb or part in BADGES or part in ('P', 'B', 'i_major', 'i_minor',
                                             'dot', 'A03_Face_Plate', 'Oak_D_lite', 'E05_LCD_Display'))
            if role == 'shell':
                batch = ('detail' if detail else role, None, alpha)
            else:
                batch = (role, rgb, alpha)
            if role == 'led':
                cap_uv[rgb] = np.clip(.5 + vertices[:, :2] / .018, .01, .99)
            batches[batch].append((points, normals @ rot, faces, ink))
    scene = trimesh.Scene()
    triangles = 0
    for (role, rgb, alpha), pieces in batches.items():
        v, n, f = join([piece[:3] for piece in pieces])
        # Coalesce floating-point roundoff on tangent patches. Normal splits
        # at sharp edges still form different vertices after welding.
        n = np.round(n, 4) + 0.
        v = np.round(v, 7) + 0.
        if exterior and role == 'shell' and len(f) >= 10000:
            from pib_exterior import exposed_faces
            f = f[exposed_faces(v, f)]
        triangles += len(f)
        ident = 'pib-' + role
        color, emission, roughness = np.ones(3), np.zeros(3), .61
        if role == 'led':
            ident += '-%02x%02x%02x' % rgb
            color, emission, roughness = linear(rgb) * .23, linear(rgb), .33
        elif role == 'glass':
            color, roughness = linear(rgb), .3
        material = trimesh.visual.material.PBRMaterial(
            name=ident, baseColorFactor=np.round(np.r_[color * 255, alpha]).astype(np.uint8),
            metallicFactor=0, roughnessFactor=roughness, emissiveFactor=emission,
            alphaMode='BLEND' if role == 'glass' else 'OPAQUE')
        geom = trimesh.Trimesh(vertices=v, faces=f, vertex_normals=n, process=False)
        if role == 'led':
            material.emissiveTexture = diffuser()
        geom.visual = trimesh.visual.TextureVisuals(
            material=material, uv=cap_uv[rgb] if role == 'led' else None)
        if role in ('shell', 'detail'):
            colors = np.array([np.r_[diffuse(p[3]) * 255, 255] for p in pieces])
            geom.visual.vertex_attributes['color'] = np.repeat(
                np.rint(colors).astype(np.uint8), [len(p[0]) for p in pieces], axis=0)
        scene.add_geometry(geom, geom_name=ident, node_name=ident)
    if triangles:
        scene.export(out, include_normals=True)
    return triangles, sorted(hardware)
