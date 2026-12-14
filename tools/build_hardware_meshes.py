#!/usr/bin/env python3
"""Build the Meshopt-compressed GLB of purchased parts the viewer draws (mic array, RGB buttons).

The Onshape export leaves out pib's electronics, so packages/robot-view draws a few of them
itself (src/scene/bodyHardware.ts). This script turns their CAD STLs, kept in hardware/, into
a single compact Meshopt-compressed glTF binary at
packages/robot-view/assets/hardware-meshes.glb with named nodes/meshes `MIC_ARRAY` and
`RGB_BUTTON` in metres, omitting faces that can never be seen (the mic's underside rests on
the head; only the top of each button shows in its chest tunnel).

    python3 tools/build_hardware_meshes.py

Needs numpy and Node 20+ with tools/node_modules (`npm install --prefix tools`).
"""
import hashlib
import json
import os
import struct
import subprocess

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "packages", "robot-view", "assets", "hardware-meshes.glb")


def srgb_hex_to_linear(hex_color):
    rgb = ((hex_color >> 16) & 0xFF, (hex_color >> 8) & 0xFF, hex_color & 0xFF)
    out = []
    for c in rgb:
        s = c / 255.0
        out.append(s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4)
    return [round(v, 6) for v in out] + [1.0]


# name -> (STL in hardware/, keep(triangles mm, normals) -> bool mask, group(centroids) -> int,
#          merge grid mm or None, list of glTF material dicts per group)
PARTS = {
    "MIC_ARRAY": (
        "E12-Usb-mic-array.stl",
        # Drop the flat underside (z -1.4 mm) that sits on the head's pocket floor.
        lambda t, n: ~((t[:, :, 2].max(1) < -1.0) & (n[:, 2] < -0.9)),
        lambda c: np.zeros(len(c), dtype=int),
        # The dome is meshed far finer than the twin shows; merging vertices 0.4 mm apart
        # moves none by more than 0.3 mm and leaves 40 % of the triangles.
        0.4,
        [
            {
                "name": "mic-array",
                "pbrMetallicRoughness": {
                    "baseColorFactor": srgb_hex_to_linear(0x3A3D42),
                    "roughnessFactor": 0.55,
                    "metallicFactor": 0.1,
                },
            }
        ],
    ),
    "RGB_BUTTON": (
        "E25-RGB-button.stl",
        # Only the cap (z 18..25 mm) and the housing just under it can be seen in the tunnel.
        lambda t, n: t[:, :, 2].max(1) >= 12.0,
        # Group 0: the cap; group 1: the housing.
        lambda c: (c[:, 2] < 17.9).astype(int),
        None,
        [
            {
                "name": "rgb-button-cap",
                "pbrMetallicRoughness": {
                    "baseColorFactor": srgb_hex_to_linear(0xE6E6E6),
                    "roughnessFactor": 0.45,
                    "metallicFactor": 0.0,
                },
            },
            {
                "name": "rgb-button-housing",
                "pbrMetallicRoughness": {
                    "baseColorFactor": srgb_hex_to_linear(0x2B2E33),
                    "roughnessFactor": 0.6,
                    "metallicFactor": 0.1,
                },
            },
        ],
    ),
}


def read_stl(path):
    with open(path, "rb") as fh:
        data = fh.read()
    count = struct.unpack_from("<I", data, 80)[0]
    if 84 + 50 * count != len(data):
        raise SystemExit(f"{path}: not a binary STL")
    rec = np.frombuffer(
        data,
        dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]),
        count=count,
        offset=84,
    )
    return rec["v"].astype(np.float64), hashlib.sha256(data).hexdigest()


def merge(tris, grid):
    """Vertex clustering: vertices in the same grid cell become their mean; collapsed
    triangles go."""
    pts = tris.reshape(-1, 3)
    _, cell = np.unique(np.round(pts / grid).astype(np.int64), axis=0, return_inverse=True)
    cell = cell.reshape(-1)
    mean = np.zeros((cell.max() + 1, 3))
    np.add.at(mean, cell, pts)
    mean /= np.bincount(cell)[:, None]
    ids = cell.reshape(-1, 3)
    ok = (ids[:, 0] != ids[:, 1]) & (ids[:, 1] != ids[:, 2]) & (ids[:, 0] != ids[:, 2])
    return mean[ids[ok]]


def build_part_primitives(name, stl, keep, group, grid):
    tris, sha = read_stl(os.path.join(ROOT, "hardware", stl))
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-12
    tris = tris[keep(tris, normals)]
    if grid:
        tris = merge(tris, grid)
    groups = group(tris.mean(1))
    num_groups = int(groups.max()) + 1
    primitives = []
    total_verts = 0
    for g in range(num_groups):
        g_tris = tris[groups == g]
        # Convert millimetres to metres and deduplicate vertices within each primitive.
        pts = (g_tris.reshape(-1, 3) / 1000.0).astype(np.float32)
        verts, index = np.unique(pts, axis=0, return_inverse=True)
        index = index.astype(np.uint16 if len(verts) <= 65535 else np.uint32)
        primitives.append((verts, index))
        total_verts += len(verts)
    print(
        f"{name} ({stl}, sha256 {sha[:12]}): {len(tris)} triangles, "
        f"{total_verts} vertices, {num_groups} primitive(s)"
    )
    return primitives


def write_uncompressed_glb(path, part_data):
    """Write a glTF 2.0 binary with named nodes/meshes in metres."""
    bin_chunks = bytearray()
    buffer_views = []
    accessors = []
    materials = []
    meshes = []
    nodes = []

    def append_bytes(raw, target):
        pad = (-len(bin_chunks)) % 4
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        offset = len(bin_chunks)
        bin_chunks.extend(raw)
        bv_idx = len(buffer_views)
        buffer_views.append(
            {"buffer": 0, "byteOffset": offset, "byteLength": len(raw), "target": target}
        )
        return bv_idx

    for name, primitives, part_materials in part_data:
        gltf_prims = []
        for (verts, index), mat_def in zip(primitives, part_materials):
            mat_idx = len(materials)
            materials.append(mat_def)

            verts_c = np.ascontiguousarray(verts, dtype="<f4")
            pos_bv = append_bytes(verts_c.tobytes(), 34962)  # ARRAY_BUFFER
            pos_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": pos_bv,
                    "componentType": 5126,  # FLOAT
                    "count": int(len(verts_c)),
                    "type": "VEC3",
                    "min": [float(v) for v in verts_c.min(0)],
                    "max": [float(v) for v in verts_c.max(0)],
                }
            )

            idx_dtype = "<u2" if index.dtype == np.uint16 else "<u4"
            idx_comp = 5123 if index.dtype == np.uint16 else 5125
            idx_c = np.ascontiguousarray(index, dtype=idx_dtype)
            idx_bv = append_bytes(idx_c.tobytes(), 34963)  # ELEMENT_ARRAY_BUFFER
            idx_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": idx_bv,
                    "componentType": idx_comp,
                    "count": int(idx_c.size),
                    "type": "SCALAR",
                    "min": [int(idx_c.min())],
                    "max": [int(idx_c.max())],
                }
            )

            gltf_prims.append(
                {"attributes": {"POSITION": pos_acc}, "indices": idx_acc, "material": mat_idx}
            )

        mesh_idx = len(meshes)
        meshes.append({"name": name, "primitives": gltf_prims})
        nodes.append({"name": name, "mesh": mesh_idx})

    # Pad BIN buffer to 4 bytes
    bin_pad = (-len(bin_chunks)) % 4
    if bin_pad:
        bin_chunks.extend(b"\x00" * bin_pad)

    gltf = {
        "asset": {"version": "2.0", "generator": "pib-3d/tools/build_hardware_meshes.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_chunks)}],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (-len(json_bytes)) % 4
    if json_pad:
        json_bytes += b" " * json_pad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total_len))
        fh.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        fh.write(json_bytes)
        fh.write(struct.pack("<II", len(bin_chunks), 0x004E4942))
        fh.write(bin_chunks)


def compress_glb_meshopt(path):
    """Apply EXT_meshopt_compression (high, lossless geometry) using tools/node_modules."""
    tools_dir = os.path.join(ROOT, "tools")
    node_script = """
import { readFile, writeFile } from 'node:fs/promises';
import { Logger, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const file = process.argv[1];
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO()
  .registerExtensions([KHRMeshQuantization, EXTMeshoptCompression])
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });

const doc = (await io.read(file)).setLogger(new Logger(Logger.Verbosity.ERROR));
await doc.transform(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
const bytes = await io.writeBinary(doc);
// Prove round-trip decode works.
await io.readBinary(bytes);
await writeFile(file, bytes);
"""
    subprocess.run(
        ["node", "--input-type=module", "-e", node_script, path],
        cwd=tools_dir,
        check=True,
    )


def main():
    part_data = []
    for name, (stl, keep, group, grid, mats) in PARTS.items():
        primitives = build_part_primitives(name, stl, keep, group, grid)
        part_data.append((name, primitives, mats))

    write_uncompressed_glb(OUT, part_data)
    raw_kb = os.path.getsize(OUT) / 1024
    compress_glb_meshopt(OUT)
    opt_kb = os.path.getsize(OUT) / 1024
    print(f"{OUT}: {raw_kb:.1f} KB raw -> {opt_kb:.1f} KB meshopt-compressed GLB")


if __name__ == "__main__":
    main()
