"""Conservatively sample the outside of an opaque rigid link before optimization."""
import numpy as np


def exposed_faces(points, faces, samples=88):
    from embreex.rtcore_scene import EmbreeScene
    from embreex.mesh_construction import TriangleMesh
    # Link by link, so that a moving neighbour never hides a surface.
    v = np.ascontiguousarray(points * 1000, dtype=np.float32)
    f = np.ascontiguousarray(faces, dtype=np.int32)
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    n = np.cross(b - a, c - a)
    n /= np.maximum(1e-14, np.linalg.norm(n, axis=1, keepdims=True))
    start = (a + b + c) / 3 + n * .005
    del a, b, c
    scene = EmbreeScene()
    _mesh = TriangleMesh(scene, v, f)  # Keep the buffers alive during ray tests.

    def free(p, d):
        return scene.run(p, d) == -1

    visible = free(start, n)
    # Keep extremal vertices even if their normals are degenerate.
    bounds = np.r_[v.argmin(axis=0), v.argmax(axis=0)]
    visible |= np.isin(f, bounds).any(axis=1)
    pending = np.flatnonzero(~visible)
    # Straight sight lines into recesses, alongside the Fibonacci sphere.
    i = np.arange(samples)
    y = 2 * (i + .5) / samples - 1
    radius = np.sqrt(1 - y * y)
    angle = i * 2.39996323
    sphere = np.column_stack((radius * np.cos(angle), y, radius * np.sin(angle)))
    directions = np.vstack((np.eye(3), -np.eye(3), sphere)).astype(np.float32)
    for i, d in enumerate(directions):
        towards = pending[np.einsum('ij,j->i', n[pending], d) > 0]
        if len(towards):
            visible[towards] = free(start[towards], np.tile(d, (len(towards), 1)))
        if i % 8 == 7:
            pending = pending[~visible[pending]]
    # A large internal panel may be seen through a narrow vent even
    # if its centre is occluded. Retain the first hits from outside too.
    centre = (v.max(0) + v.min(0)) / 2
    radius = np.linalg.norm(v.max(0) - centre)
    size = int(np.clip(2 * radius, 96, 720))
    axis = np.linspace(-radius, radius, size, dtype=np.float32)
    for d in np.vstack((directions[:6], directions[6::3])):
        up = np.eye(3, dtype=np.float32)[np.abs(d).argmin()]
        right = np.cross(d, up)
        right /= np.linalg.norm(right)
        up = np.cross(right, d)
        origin = centre - d * (radius + 1)
        cols, rows = axis[:, None] * right, axis[:, None] * up
        rays = (origin + cols[None, :, :] + rows[:, None, :]).reshape(-1, 3)
        hit = scene.run(rays, np.tile(d, (len(rays), 1)))
        visible[hit[hit >= 0]] = True
    # At grazing angles a sight line through an edu chest vent may land
    # far from either triangle centre. Sample the space behind both grilles.
    if np.ptp(v[:, 2]) > 500:
        y, z = np.mgrid[35:119:1.1, -253:-140:1.1].astype(np.float32)
        yy = np.r_[y.ravel(), -y.ravel()]
        grille = np.column_stack((np.full_like(yy, 120), yy, np.tile(z.ravel(), 2)))
        # A larger link can enclose the 120 mm sampling plane. Trace the
        # same sight lines from outside its bounds to avoid interior hits.
        setback = max(0., float(v[:, 0].max()) + 1. - 120.)
        for h in np.linspace(-.85, .85, 15):
            for tilt in np.linspace(-.7, .7, 11):
                d = np.float32([-1, h, tilt])
                start = grille - setback * d if setback else grille
                hit = scene.run(start, np.tile(d, (len(start), 1)))
                visible[hit[hit >= 0]] = True
    # Keep a generous border on every visible surface, across CAD seams.
    key = np.rint(v * 1000).astype(np.int32).view('V12').ravel()
    inv = np.unique(key, return_inverse=True)[1].ravel()
    unified = inv[f]
    touched = np.zeros(len(inv), dtype=bool)
    touched[unified[visible]] = True
    return touched[unified].any(axis=1)
