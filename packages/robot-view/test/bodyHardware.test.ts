import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  addChestButtons,
  addMicArray,
  BODY_LINK,
  bodyMatchesHardware,
  CHEST_BUTTONS_NAME,
  HARDWARE,
  MIC_ARRAY_NAME,
  unpackMesh,
} from '../src/scene/bodyHardware.js';
import { FACE, HEAD_LINK } from '../src/scene/faceHardware.js';
import { MIC_ARRAY, RGB_BUTTON } from '../src/scene/hardwareMeshes.js';
import { disposeObject3D } from '../src/render/onDemand.js';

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('unpackMesh', () => {
  it('restores the parts at CAD size in metres', () => {
    const mic = unpackMesh(MIC_ARRAY);
    mic.computeBoundingBox();
    const s = mic.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(1000);
    // 78 mm puck; the USB cable reaches 66.2 mm out on one side.
    expect(s.x).toBeCloseTo(78, 0);
    expect(s.y).toBeCloseTo(105.2, 0);
    expect(mic.getAttribute('normal')).toBeDefined();

    const button = unpackMesh(RGB_BUTTON);
    button.computeBoundingBox();
    const b = button.boundingBox!;
    expect(b.max.z * 1000).toBeCloseTo(25.0, 1); // cap top
    // Only the visible top is kept: the 17.3 mm cap, not the 25 mm board.
    expect((b.max.x - b.min.x) * 1000).toBeCloseTo(17.3, 1);
    expect(b.min.z * 1000).toBeGreaterThan(0);
    // Two material groups: the cap first, then the housing; they cover every vertex.
    expect(button.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
    expect(button.groups[1]!.start + button.groups[1]!.count).toBe(button.getAttribute('position').count);
  });
});

describe('HARDWARE poses', () => {
  it('seat the mic in the head pocket, cable to the back, below the head top', () => {
    const mic = new THREE.Mesh(unpackMesh(MIC_ARRAY));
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
  it('adds the mic once to the measured head, tagged with the head link', () => {
    const head = link(HEAD_LINK, FACE.headBounds);
    const mic = addMicArray(head)!;
    expect(mic).not.toBeNull();
    expect(mic.parent).toBe(head);
    expect(mic.name).toBe(MIC_ARRAY_NAME);
    expect(mic.userData.link).toBe(HEAD_LINK);
    expect(addMicArray(head)).toBe(mic);
  });

  it('leaves a different or missing head alone', () => {
    const moved = link(HEAD_LINK, FACE.headBounds, 10);
    expect(addMicArray(moved)).toBeNull();
    expect(moved.getObjectByName(MIC_ARRAY_NAME)).toBeUndefined();
    expect(addMicArray(undefined)).toBeNull();
  });
});

describe('addChestButtons', () => {
  it('adds three buttons once to the measured body, tagged with the body link', () => {
    const body = link(BODY_LINK, HARDWARE.bodyBounds);
    expect(bodyMatchesHardware(body)).toBe(true);
    const group = addChestButtons(body)!;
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
    expect(addChestButtons(body)).toBe(group);
  });

  it('leaves a different or missing body alone', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const moved = link(BODY_LINK, HARDWARE.bodyBounds, 10);
    expect(bodyMatchesHardware(moved)).toBe(false);
    expect(addChestButtons(moved)).toBeNull();
    expect(moved.getObjectByName(CHEST_BUTTONS_NAME)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    expect(addChestButtons(undefined)).toBeNull();
  });

  it('is freed with the rest of the model', () => {
    const body = link(BODY_LINK, HARDWARE.bodyBounds);
    const group = addChestButtons(body)!;
    const button = group.children[0] as THREE.Mesh;
    const spy = vi.spyOn(button.geometry, 'dispose');
    disposeObject3D(body);
    expect(spy).toHaveBeenCalled();
  });
});
