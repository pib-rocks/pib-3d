import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  addChestButtons,
  addMicArray,
  BODY_LINK,
  bodyMatchesHardware,
  CHEST_BUTTONS_NAME,
  clearHardwareMeshCache,
  DEFAULT_HARDWARE_URL,
  HARDWARE,
  loadHardwareMeshes,
  MIC_ARRAY_NAME,
} from '../src/scene/bodyHardware.js';
import { FACE, HEAD_LINK } from '../src/scene/faceHardware.js';
import { disposeObject3D } from '../src/render/onDemand.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const hardwareGlbPath = resolve(__dirname, '../assets/hardware-meshes.glb');
const hardwareGlbBytes = readFileSync(hardwareGlbPath);

function stubHardwareFetch(status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => {
    if (status !== 200) {
      return new Response('Not Found', { status, statusText: 'Not Found' });
    }
    const copy = new Uint8Array(hardwareGlbBytes.byteLength);
    copy.set(hardwareGlbBytes);
    return new Response(copy.buffer, {
      status: 200,
      headers: { 'Content-Type': 'model/gltf-binary' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** A link whose single mesh fills `bounds` (mm), shifted along x by `offsetMm`. */
function link(
  name: string,
  bounds: { min: readonly number[]; max: readonly number[] },
  offsetMm = 0,
): THREE.Group {
  const size = [0, 1, 2].map((i) => (bounds.max[i]! - bounds.min[i]!) / 1000);
  const centre = [0, 1, 2].map((i) => (bounds.max[i]! + bounds.min[i]!) / 2000);
  const geom = new THREE.BoxGeometry(size[0], size[1], size[2]);
  geom.translate(centre[0]! + offsetMm / 1000, centre[1]!, centre[2]!);
  const group = new THREE.Group();
  group.name = name;
  group.add(new THREE.Mesh(geom, new THREE.MeshStandardMaterial()));
  group.traverse((o) => {
    o.userData.link = name;
  });
  return group;
}

/** Bounds of a mesh in its parent's frame, mm. */
function boundsMm(mesh: THREE.Object3D): THREE.Box3 {
  mesh.updateMatrix();
  const box = new THREE.Box3().setFromBufferAttribute(
    (mesh as THREE.Mesh).geometry.getAttribute('position') as THREE.BufferAttribute,
  );
  box.applyMatrix4(mesh.matrix);
  return new THREE.Box3(box.min.multiplyScalar(1000), box.max.multiplyScalar(1000));
}

beforeEach(() => {
  clearHardwareMeshCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadHardwareMeshes', () => {
  it('decodes the externalized Meshopt GLB at exact CAD size in metres', async () => {
    expect(hardwareGlbBytes.toString('utf8')).toContain('EXT_meshopt_compression');
    const fetchMock = stubHardwareFetch(200);

    const set = (await loadHardwareMeshes(DEFAULT_HARDWARE_URL))!;
    expect(set).not.toBeNull();
    expect(set.micArray).not.toBeNull();
    expect(set.rgbButton).not.toBeNull();

    // Cached across calls for the same URL.
    await loadHardwareMeshes(DEFAULT_HARDWARE_URL);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const mic = set.micArray!.geometry;
    mic.computeBoundingBox();
    const s = mic.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(1000);
    // 78 mm puck; the USB cable reaches 66.2 mm out on one side.
    expect(s.x).toBeCloseTo(78, 0);
    expect(s.y).toBeCloseTo(105.2, 0);
    expect(mic.getAttribute('normal')).toBeDefined();

    const button = set.rgbButton!.geometry;
    button.computeBoundingBox();
    const b = button.boundingBox!;
    expect(b.max.z * 1000).toBeCloseTo(25.0, 1); // cap top
    // Only the visible top is kept: the 17.3 mm cap, not the 25 mm board.
    expect((b.max.x - b.min.x) * 1000).toBeCloseTo(17.3, 1);
    expect(b.min.z * 1000).toBeGreaterThan(0);
    expect(button.getAttribute('normal')).toBeDefined();
    // Two material groups: the cap first, then the housing; they cover every vertex.
    expect(set.rgbButton!.materials).toHaveLength(2);
    expect(button.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
    expect(button.groups[1]!.start + button.groups[1]!.count).toBe(button.getAttribute('position').count);
  });

  it('warns and returns null on 404 without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubHardwareFetch(404);
    const set = await loadHardwareMeshes('http://localhost/missing-hardware.glb');
    expect(set).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});

describe('HARDWARE poses', () => {
  it('seat the mic in the head pocket, cable to the back, below the head top', async () => {
    stubHardwareFetch(200);
    const set = (await loadHardwareMeshes(DEFAULT_HARDWARE_URL))!;
    const mic = new THREE.Mesh(set.micArray!.geometry.clone());
    const m = HARDWARE.micArray;
    const z = new THREE.Vector3(...m.z).normalize();
    const x = new THREE.Vector3(...m.x).normalize();
    mic.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z));
    mic.position.set(m.origin[0] / 1000, m.origin[1] / 1000, m.origin[2] / 1000);
    const b = boundsMm(mic);
    // Centred on the head's centre line, inside the head's measured bounds.
    expect((b.min.x + b.max.x) / 2).toBeCloseTo(FACE.window.x, 0);
    expect(b.max.z).toBeLessThan(FACE.headBounds.max[2]);
    // Tilted 8 deg back with the head top; the cable runs to the back (+y).
    expect(THREE.MathUtils.radToDeg(Math.acos(z.z))).toBeCloseTo(8, 0);
    expect(b.max.y - m.origin[1]).toBeGreaterThan(60);
  });

  it('put the three buttons side by side, 26 mm apart, facing out of the chest', () => {
    const o = HARDWARE.buttons.origins;
    const axis = new THREE.Vector3(...HARDWARE.buttons.z).normalize();
    expect(axis.y).toBeLessThan(-0.95);
    expect(o).toHaveLength(3);
    for (let i = 1; i < 3; i += 1) {
      const d = Math.hypot(o[i]![0] - o[i - 1]![0], o[i]![1] - o[i - 1]![1], o[i]![2] - o[i - 1]![2]);
      expect(d).toBeGreaterThan(25.5);
      expect(d).toBeLessThan(26.5);
    }
    expect(o[0]![0]).toBeLessThan(o[1]![0]);
    expect(o[1]![0]).toBeLessThan(o[2]![0]);
  });
});

describe('addMicArray', () => {
  it('adds the mic once to the measured head, tagged with the head link', async () => {
    stubHardwareFetch(200);
    const head = link(HEAD_LINK, FACE.headBounds);
    const mic = (await addMicArray(head))!;
    expect(mic).not.toBeNull();
    expect(mic.parent).toBe(head);
    expect(mic.name).toBe(MIC_ARRAY_NAME);
    expect(mic.userData.link).toBe(HEAD_LINK);
    expect(await addMicArray(head)).toBe(mic);
  });

  it('leaves a different or missing head alone', async () => {
    const fetchMock = stubHardwareFetch(200);
    const moved = link(HEAD_LINK, FACE.headBounds, 10);
    expect(await addMicArray(moved)).toBeNull();
    expect(moved.getObjectByName(MIC_ARRAY_NAME)).toBeUndefined();
    expect(await addMicArray(undefined)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips cleanly on 404 without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubHardwareFetch(404);
    const head = link(HEAD_LINK, FACE.headBounds);
    expect(await addMicArray(head, 'http://localhost/missing-hardware.glb')).toBeNull();
    expect(head.getObjectByName(MIC_ARRAY_NAME)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});

describe('addChestButtons', () => {
  it('adds three buttons once to the measured body, tagged with the body link', async () => {
    stubHardwareFetch(200);
    const body = link(BODY_LINK, HARDWARE.bodyBounds);
    expect(bodyMatchesHardware(body)).toBe(true);
    const group = (await addChestButtons(body))!;
    expect(group.parent).toBe(body);
    expect(group.name).toBe(CHEST_BUTTONS_NAME);
    expect(group.children.map((c) => c.name)).toEqual(['chest-button-1', 'chest-button-2', 'chest-button-3']);
    group.traverse((o) => expect(o.userData.link).toBe(BODY_LINK));
    // Each cap top sits just inside the chest: the board 23.4 mm behind it on the scaffold.
    const axis = new THREE.Vector3(...HARDWARE.buttons.z).normalize();
    for (const button of group.children) {
      const capTop = button.position.clone().addScaledVector(axis, 0.025);
      expect(capTop.y * 1000).toBeLessThan(3);
      expect(capTop.y * 1000).toBeGreaterThan(-5);
    }
    expect(await addChestButtons(body)).toBe(group);
  });

  it('leaves a different or missing body alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = stubHardwareFetch(200);
    const moved = link(BODY_LINK, HARDWARE.bodyBounds, 10);
    expect(bodyMatchesHardware(moved)).toBe(false);
    expect(await addChestButtons(moved)).toBeNull();
    expect(moved.getObjectByName(CHEST_BUTTONS_NAME)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    expect(await addChestButtons(undefined)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips cleanly on 404 without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubHardwareFetch(404);
    const body = link(BODY_LINK, HARDWARE.bodyBounds);
    expect(await addChestButtons(body, 'http://localhost/missing-hardware.glb')).toBeNull();
    expect(body.getObjectByName(CHEST_BUTTONS_NAME)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it('is freed with the rest of the model', async () => {
    stubHardwareFetch(200);
    const body = link(BODY_LINK, HARDWARE.bodyBounds);
    const group = (await addChestButtons(body))!;
    const button = group.children[0] as THREE.Mesh;
    const spy = vi.spyOn(button.geometry, 'dispose');
    disposeObject3D(body);
    expect(spy).toHaveBeenCalled();
  });

  it('adds chest buttons and mic in native pib5edu/pib5advanced frames', async () => {
    stubHardwareFetch(200);
    const nativeBody = link(BODY_LINK, { min: [-94.4, -165.0, -489.5], max: [115.5, 165.0, 151.5] });
    expect(bodyMatchesHardware(nativeBody)).toBe(true);
    const chest = (await addChestButtons(nativeBody))!;
    expect(chest).not.toBeNull();
    nativeBody.updateMatrixWorld(true);
    // Control button 1 at [-27.08, 20.45, -320.86] -> rotated +90° Z + [106, 74, 283.6]
    const btn1Pos = chest.children[0]!.getWorldPosition(new THREE.Vector3());
    expect(btn1Pos.x * 1000).toBeCloseTo(-20.45 + 106, 1);
    expect(btn1Pos.y * 1000).toBeCloseTo(-27.08 + 74, 1);
    expect(btn1Pos.z * 1000).toBeCloseTo(-320.86 + 283.6, 1);

    const eduHead = link(HEAD_LINK, { min: [-115.8, -143.5, -60.0], max: [115.8, 37.4, 167.8] });
    const mic = (await addMicArray(eduHead))!;
    expect(mic).not.toBeNull();
    expect(mic.position.x * 1000).toBeCloseTo(HARDWARE.micArray.origin[0] - 41.5, 2);
  });
});

it('uses native switches and microphone without fetching the auxiliary GLB', async () => {
  const request = stubHardwareFetch(200);
  const body = link(BODY_LINK, HARDWARE.bodyBounds);
  const head = link(HEAD_LINK, FACE.headBounds);
  body.userData.cadHardware = ['buttons'];
  head.userData.cadHardware = ['mic'];
  expect(await addChestButtons(body)).toBeNull();
  expect(await addMicArray(head)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
