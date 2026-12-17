#!/usr/bin/env node
/**
 * Shrink the link GLBs baked by tools/build_web_assets.py.
 *
 * Every baked mesh is a triangle soup with vertex positions and a material: the
 * browser needs the shape, not the CAD tessellation. This script runs the
 *
 *   weld -> simplify -> dedup -> prune -> meshopt
 *
 * pipeline over each file in `--dir`, which takes the 47 baked meshes from
 * about 35 MB to under 3 MB. Simplification is lossy, so every result is
 * checked against the uncompressed file: the bounding box may move by at most
 * `--bbox-tolerance-mm` (default 0.05 mm), well inside the 3 mm TOLERANCE_MM the
 * viewer uses in faceHardware.ts/bodyHardware.ts to recognise the hardware it
 * was measured on. A file that misses the tolerance is shipped compressed but
 * unsimplified, and the run prints why.
 *
 *     npm install --prefix tools
 *     node tools/optimize_web_meshes.mjs --dir web/meshes
 *     node tools/optimize_web_meshes.mjs --dir web/meshes --report /tmp/meshes.json
 *
 * The script is idempotent-by-refusal: a file that already carries
 * EXT_meshopt_compression is skipped, so a second run cannot simplify twice.
 */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import path from 'node:path';
import process from 'node:process';

import { Logger, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import {
  cloneDocument,
  compactPrimitive,
  dedup,
  getBounds,
  getGLPrimitiveCount,
  getPrimitiveVertexCount,
  meshopt,
  prune,
  simplify,
  simplifyPrimitive,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const DEFAULTS = {
  ratio: 0.3,
  error: 0.00025,
  level: 'high',
  bboxToleranceMm: 0.05,
};

const USAGE = `usage: node tools/optimize_web_meshes.mjs --dir <mesh dir> [options]

  --dir <path>               directory of .glb files to rewrite in place (required)
  --ratio <0-1>              simplify target ratio (default ${DEFAULTS.ratio})
  --simplify-error <number>  simplify error limit as a fraction of the mesh radius
                             (default ${DEFAULTS.error})
  --level <high|medium>      meshopt compression level (default ${DEFAULTS.level})
  --bbox-tolerance-mm <mm>   allowed bounding box movement (default ${DEFAULTS.bboxToleranceMm})
  --report <path>            write a JSON summary of the run
  --force                    also rewrite files that are already compressed
  --cad-normals              include normal error and preserve small LED and glass surfaces
  --quiet                    only print totals
  --help                     print this text
`;

function fail(message) {
  process.stderr.write(`optimize_web_meshes: ${message}\n`);
  process.exit(1);
}

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      ratio: { type: 'string' },
      'simplify-error': { type: 'string' },
      level: { type: 'string' },
      'bbox-tolerance-mm': { type: 'string' },
      report: { type: 'string' },
      force: { type: 'boolean', default: false },
      'cad-normals': { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  if (!values.dir) fail(`--dir is required\n\n${USAGE}`);

  const level = values.level ?? DEFAULTS.level;
  if (level !== 'high' && level !== 'medium') fail(`--level must be high or medium, got ${level}`);

  const ratio = number(values.ratio, DEFAULTS.ratio, '--ratio');
  const error = number(values['simplify-error'], DEFAULTS.error, '--simplify-error');
  const bboxToleranceMm = number(
    values['bbox-tolerance-mm'],
    DEFAULTS.bboxToleranceMm,
    '--bbox-tolerance-mm',
  );
  if (ratio < 0 || ratio > 1) fail(`--ratio must be between 0 and 1, got ${ratio}`);

  return {
    dir: path.resolve(values.dir),
    ratio,
    error,
    level,
    bboxToleranceMm,
    report: values.report ? path.resolve(values.report) : null,
    force: values.force,
    quiet: values.quiet,
    cadNormals: values['cad-normals'],
  };
}

function number(text, fallback, flag) {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) fail(`${flag} needs a number, got ${text}`);
  return value;
}

/** Vertices and triangles a renderer would see, summed over every primitive. */
function counts(document) {
  let vertices = 0;
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      vertices += getPrimitiveVertexCount(prim, 'upload');
      triangles += getGLPrimitiveCount(prim);
    }
  }
  return { vertices, triangles };
}

/** Bounds of the first scene in millimetres, or null for an empty document. */
function boundsMm(document) {
  const scene = document.getRoot().listScenes()[0];
  if (!scene) return null;
  const bounds = getBounds(scene);
  if (!bounds.min.every(Number.isFinite) || !bounds.max.every(Number.isFinite)) return null;
  return { min: bounds.min.map((v) => v * 1000), max: bounds.max.map((v) => v * 1000) };
}

/** Largest corner movement between two bounds objects, in millimetres. */
function boundsDeltaMm(a, b) {
  if (!a || !b) return 0;
  let delta = 0;
  for (let i = 0; i < 3; i += 1) {
    delta = Math.max(delta, Math.abs(a.min[i] - b.min[i]), Math.abs(a.max[i] - b.max[i]));
  }
  return delta;
}

/**
 * Simplification collapses a whole primitive, so a primitive with only a
 * handful of triangles would vanish or lose a corner. Such files are compressed
 * without simplifying.
 */
function simplifiable(document) {
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (getGLPrimitiveCount(prim) < 4) return false;
    }
  }
  return true;
}

function isCompressed(document) {
  return document
    .getRoot()
    .listExtensionsUsed()
    .some((extension) => extension.extensionName === EXTMeshoptCompression.EXTENSION_NAME);
}

/** Split large CAD primitives at triangle boundaries to use 16-bit indices.
 * Keep solid white triangles together so the white material needs no COLOR_0.
 */
function compactCad(mesh, prim) {
  if (prim.getAttribute('POSITION').getCount() <= 65534) return;
  const src = prim.getIndices();
  const indices = src.getArray();
  const color = prim.getAttribute('COLOR_0').getArray();
  const white = (i) => color[4*i] === 255 && color[4*i+1] === 255 && color[4*i+2] === 255;
  for (const whiteOnly of [true, false]) {
    const used = new Set(), subset = [];
    function flush() {
      if (!subset.length) return;
      const next = prim.clone().setIndices(src.clone().setArray(new Uint32Array(subset)));
      if (whiteOnly) next.setAttribute('COLOR_0', null);
      mesh.addPrimitive(compactPrimitive(next));
      used.clear();
      subset.length = 0;
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      if ((white(a) && white(b) && white(c)) !== whiteOnly) continue;
      if (used.size > 65531) flush();
      used.add(a).add(b).add(c);
      subset.push(a, b, c);
    }
    flush();
  }
  mesh.removePrimitive(prim);
  prim.dispose();
}

/** Preserve the highlights and avoid folds in the flat regions next to a fillet. */
function simplifyCad(doc, ratio, error) {
  MeshoptSimplifier.useExperimentalFeatures = true;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMaterial()?.getName() !== 'pib-shell') continue;
      const simplifier = {
        simplify(indices, xyz, stride, count, tolerance, flags) {
          const normals = prim.getAttribute('NORMAL').getArray();
          // Keep the six extreme vertices. A single moving corner would
          // otherwise force the optimizer to retry the whole link at higher cost.
          const lock = new Uint8Array(xyz.length / stride);
          for (let axis = 0; axis < 3; axis++) {
            let lo = axis, hi = axis;
            for (let i = axis + stride; i < xyz.length; i += stride) {
              if (xyz[i] < xyz[lo]) lo = i;
              if (xyz[i] > xyz[hi]) hi = i;
            }
            lock[(lo - axis) / stride] = lock[(hi - axis) / stride] = 1;
          }
          // On broad panels a long triangle may terminate at a tiny vent,
          // fillet or rim. Keep these endpoints to avoid shading streaks.
          const large = MeshoptSimplifier.getScale(xyz, stride) > 0.4;
          const maxEdge = large ? 0.008 : 0.040;
          for (let t = 0; t < indices.length; t += 3) {
            for (let i = 0; i < 3; i++) {
              const a = indices[t + i], b = indices[t + ((i + 1) % 3)];
              const x = xyz[stride * a] - xyz[stride * b];
              const y = xyz[stride * a + 1] - xyz[stride * b + 1];
              const z = xyz[stride * a + 2] - xyz[stride * b + 2];
              if (x * x + y * y + z * z > maxEdge * maxEdge) lock[a] = lock[b] = 1;
            }
          }
          // The two front honeycomb grilles have small radii that join
          // steep walls to a wide white panel. Keep their CAD normals intact.
          if (large) {
            for (let i = 0; i < lock.length; i++) {
              const x = xyz[stride*i], y = Math.abs(xyz[stride*i+1]), z = xyz[stride*i+2];
              if (normals[3*i] > .82 && x > .077 && y > .032 && y < .124 && z < -.144 && z > -.25) lock[i] = 1;
            }
          }
          const w = 0.006;
          return MeshoptSimplifier.simplifyWithAttributes(
            indices, xyz, stride, normals, 3, [w, w, w], lock, count, large ? Math.min(tolerance, 0.00032) : tolerance, flags,
          );
        },
      };
      simplifyPrimitive(prim, { simplifier, ratio, error });
      compactCad(mesh, prim);
    }
  }
}

async function compress(io, original, options, withSimplify, error = options.error) {
  const document = cloneDocument(original).setLogger(new Logger(Logger.Verbosity.ERROR));
  const transforms = [weld()];
  if (withSimplify && options.cadNormals) {
    transforms.push((doc) => simplifyCad(doc, options.ratio, error));
  } else if (withSimplify) {
    transforms.push(simplify({ simplifier: MeshoptSimplifier, ratio: options.ratio, error }));
  }
  transforms.push(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: options.level }));
  await document.transform(...transforms);

  const bytes = await io.writeBinary(document);
  // Read the compressed bytes back: this is what the browser does, and it is the
  // only way to prove the MeshoptDecoder round trip works for every file.
  const decoded = await io.readBinary(bytes);
  return { bytes, decoded };
}

async function optimizeFile(io, file, options) {
  const name = path.basename(file);
  const before = await stat(file);
  const original = await io.read(file);
  const beforeCounts = counts(original);
  const beforeBounds = boundsMm(original);

  if (isCompressed(original) && !options.force) {
    return { file: name, skipped: 'already meshopt-compressed', bytesBefore: before.size, bytesAfter: before.size };
  }

  let simplified = simplifiable(original);
  let result = null;
  let delta = 0;

  if (simplified) {
    // Simplification may move a corner of the bounding box; the viewer's
    // hardware detection (TOLERANCE_MM = 3) needs the box to stay put. Try the
    // requested error, then progressively tighter ones, before giving up on
    // simplifying this file.
    for (const error of [options.error, options.error / 2, options.error / 4, options.error / 8]) {
      const attempt = await compress(io, original, options, true, error);
      delta = boundsDeltaMm(beforeBounds, boundsMm(attempt.decoded));
      if (delta <= options.bboxToleranceMm) {
        result = attempt;
        break;
      }
    }
    if (!result) simplified = false;
  }
  if (!result) {
    // Compress only: quantization still moves the box a little, but far less
    // than simplification does.
    result = await compress(io, original, options, false);
    delta = boundsDeltaMm(beforeBounds, boundsMm(result.decoded));
  }
  if (delta > options.bboxToleranceMm) {
    throw new Error(
      `${name}: bounding box moved ${delta.toFixed(4)} mm ` +
        `(limit ${options.bboxToleranceMm} mm) even without simplification; ` +
        'the viewer would no longer recognise this link',
    );
  }

  const afterCounts = counts(result.decoded);
  await writeFile(file, result.bytes);

  const summary = {
    file: name,
    bytesBefore: before.size,
    bytesAfter: result.bytes.length,
    verticesBefore: beforeCounts.vertices,
    verticesAfter: afterCounts.vertices,
    trianglesBefore: beforeCounts.triangles,
    trianglesAfter: afterCounts.triangles,
    simplified,
    boundsDeltaMm: delta,
  };
  if (!options.quiet) {
    process.stdout.write(
      `${summary.file.padEnd(34)} ` +
        `${summary.trianglesBefore.toString().padStart(8)} -> ${summary.trianglesAfter
          .toString()
          .padStart(7)} tris  ` +
        `${mb(summary.bytesBefore).padStart(8)} -> ${mb(summary.bytesAfter).padStart(7)} MB` +
        `${simplified ? '' : '  (compressed only)'}\n`,
    );
  }
  return summary;
}

function mb(bytes) {
  return `${(bytes / 1e6).toFixed(2)}`;
}

function totalsOf(files) {
  const totals = {
    files: files.length,
    bytesBefore: 0,
    bytesAfter: 0,
    verticesBefore: 0,
    verticesAfter: 0,
    trianglesBefore: 0,
    trianglesAfter: 0,
    compressedOnly: [],
    skipped: [],
    maxBoundsDeltaMm: 0,
  };
  for (const entry of files) {
    totals.bytesBefore += entry.bytesBefore ?? 0;
    totals.bytesAfter += entry.bytesAfter ?? 0;
    if (entry.skipped) {
      totals.skipped.push(entry.file);
      continue;
    }
    totals.verticesBefore += entry.verticesBefore;
    totals.verticesAfter += entry.verticesAfter;
    totals.trianglesBefore += entry.trianglesBefore;
    totals.trianglesAfter += entry.trianglesAfter;
    totals.maxBoundsDeltaMm = Math.max(totals.maxBoundsDeltaMm, entry.boundsDeltaMm);
    if (!entry.simplified) totals.compressedOnly.push(entry.file);
  }
  return totals;
}

async function main() {
  const options = parseCli(process.argv.slice(2));

  let entries;
  try {
    entries = (await readdir(options.dir)).filter((name) => name.endsWith('.glb')).sort();
  } catch (error) {
    fail(`cannot read --dir ${options.dir}: ${error.message}`);
  }
  if (entries.length === 0) fail(`no .glb files in ${options.dir}`);

  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
  if (!MeshoptEncoder.supported || !MeshoptDecoder.supported) {
    fail('meshoptimizer could not instantiate its WebAssembly module; this needs Node 20+');
  }

  const io = new NodeIO()
    .registerExtensions([KHRMeshQuantization, EXTMeshoptCompression])
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });

  const files = [];
  for (const name of entries) {
    files.push(await optimizeFile(io, path.join(options.dir, name), options));
  }

  const totals = totalsOf(files);
  process.stdout.write(
    `\n${totals.files} meshes: ${mb(totals.bytesBefore)} -> ${mb(totals.bytesAfter)} MB raw, ` +
      `${totals.verticesBefore.toLocaleString('en-US')} -> ${totals.verticesAfter.toLocaleString('en-US')} vertices, ` +
      `${totals.trianglesBefore.toLocaleString('en-US')} -> ${totals.trianglesAfter.toLocaleString('en-US')} triangles\n`,
  );
  process.stdout.write(`max bounding box movement: ${totals.maxBoundsDeltaMm.toFixed(4)} mm\n`);
  if (totals.compressedOnly.length) {
    process.stdout.write(`compressed without simplification: ${totals.compressedOnly.join(', ')}\n`);
  }
  if (totals.skipped.length) {
    process.stdout.write(`skipped (already compressed, use --force to redo): ${totals.skipped.join(', ')}\n`);
  }

  if (options.report) {
    const report = { totals, files };
    await writeFile(options.report, `${JSON.stringify(report, null, 1)}\n`);
  }
}

main().catch((error) => fail(error.stack || error.message));
