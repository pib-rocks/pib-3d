import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { clearModelCache, loadLinkMeshes } from '../src/model/loadModel.js';
import type { RobotModel } from '../src/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(__dirname, 'fixtures/meshopt-cube.glb');
const fixtureBytes = readFileSync(fixturePath);

describe('Meshopt-compressed GLB loading', () => {
  beforeEach(() => {
    clearModelCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const copy = new Uint8Array(fixtureBytes.byteLength);
        copy.set(fixtureBytes);
        return new Response(copy.buffer, {
          status: 200,
          headers: { 'Content-Type': 'model/gltf-binary' },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('decodes and loads a real EXT_meshopt_compression GLB via loadLinkMeshes', async () => {
    expect(fixtureBytes.toString('utf8')).toContain('EXT_meshopt_compression');

    const model = {
      build: 'meshopt-test',
      links: [{ name: 'cube', mesh: 'meshes/meshopt-cube.glb' }],
      joints: [],
    } as unknown as RobotModel;

    const progress: Array<[number, number]> = [];
    const { linkNodes } = await loadLinkMeshes(model, 'http://localhost/model.json', (done, total) => {
      progress.push([done, total]);
    });

    expect(progress).toEqual([[1, 1]]);
    const cubeNode = linkNodes.get('cube');
    expect(cubeNode).toBeDefined();

    const meshes: THREE.Mesh[] = [];
    cubeNode!.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshes.push(obj as THREE.Mesh);
      }
    });

    expect(meshes.length).toBeGreaterThan(0);

    const mesh = meshes[0]!;
    const pos = mesh.geometry.getAttribute('position');
    expect(pos).toBeDefined();
    expect(pos.count).toBe(8);
    expect(mesh.geometry.index?.count).toBe(36);

    const box = new THREE.Box3().setFromObject(cubeNode!);
    expect(box.isEmpty()).toBe(false);
    const size = new THREE.Vector3();
    box.getSize(size);
    expect(size.x).toBeGreaterThan(0);
    expect(size.x).toBeCloseTo(size.y, 4);
    expect(size.x).toBeCloseTo(size.z, 4);
  });
});
