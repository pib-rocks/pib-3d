import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { HEAD_LINK, headMatchesFace } from './faceHardware.js';
import { MIC_ARRAY, RGB_BUTTON, type PackedMesh } from './hardwareMeshes.js';

/**
 * pib's USB mic array (E12) on top of the head and its three RGB buttons (E25) in the chest,
 * drawn by the viewer from their CAD STLs (hardware/, packed by tools/build_hardware_meshes.py).
 * Like the face display and camera, they are fixed to their link and not in the URDF.
 *
 * Poses are millimetres in the link's own frame (-Y out of the robot's front, +Z up), measured
 * in this repository (urdf/pib.control.urdf, meshes/; the scaffold from urdf/pib.urdf):
 * - Mic array: centred in the round pocket of the head top (radius 39.3 mm, centre x 41.51,
 *   y 25.63), its flat underside on the pocket floor z = 141.121 - 0.14016 y (tilted 8 deg
 *   back), the USB cable leaving through the pocket's back.
 * - Buttons: each in its square tunnel through B41_L_Clavicle_Left, along the tunnel axis
 *   (12.7 deg up, 6.8 deg yaw), the board screwed to the back of B58_Button_scaffold, so the
 *   cap sits 1.4 to 2.4 mm inside the chest.
 * If the head or body is redesigned, measure again and update HARDWARE.
 */
export const BODY_LINK = 'root';
export const MIC_ARRAY_NAME = 'mic-array';
export const CHEST_BUTTONS_NAME = 'chest-buttons';

export const HARDWARE = {
  /** Bounds of the body (root) link as measured; a different body gets no buttons. */
  bodyBounds: { min: [-239.0, -9.0, -773.1], max: [91.0, 196.9, -132.1] },
  /** Where the STL's origin goes and where its +X and +Z axes point (+Y = Z x X). */
  micArray: {
    origin: [41.51, 25.824, 138.916],
    x: [-1, 0, 0],
    z: [0, 0.13881, 0.99032],
  },
  buttons: {
    x: [0.99294, 0.11809, -0.01152],
    z: [0.1177, -0.9681, 0.2212],
    origins: [
      [-27.08, 20.45, -320.86],
      [-1.06, 23.32, -321.1],
      [24.59, 26.33, -321.39],
    ],
  },
} as const;

const TOLERANCE_MM = 3;
const CREASE_ANGLE = (30 * Math.PI) / 180;
const mm = (v: number): number => v / 1000;

function base64ToUint16(b64: string): Uint16Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Uint16Array(bytes.buffer, 0, bytes.length / 2);
}

/** A packed mesh as geometry in metres, with sharp edges kept sharp (30 deg crease). */
export function unpackMesh(packed: PackedMesh): THREE.BufferGeometry {
  const q = base64ToUint16(packed.positions);
  const positions = new Float32Array(q.length);
  for (let i = 0; i < q.length; i += 1) {
    const axis = i % 3;
    const lo = packed.min[axis]!;
    const hi = packed.max[axis]!;
    positions[i] = mm(lo + (q[i]! / 65535) * (hi - lo));
  }
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  indexed.setIndex(new THREE.BufferAttribute(base64ToUint16(packed.indices), 1));
  let start = 0;
  packed.groups.forEach((count, material) => {
    indexed.addGroup(start, count, material);
    start += count;
  });
  const geometry = toCreasedNormals(indexed, CREASE_ANGLE);
  indexed.dispose();
  return geometry;
}

/** A mesh with its STL origin at `origin` (mm) and its axes turned to `x` and `z`. */
function placed(
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
  origin: readonly number[],
  x: readonly number[],
  z: readonly number[],
): THREE.Mesh {
  const ax = new THREE.Vector3(x[0], x[1], x[2]).normalize();
  const az = new THREE.Vector3(z[0], z[1], z[2]).normalize();
  const ay = new THREE.Vector3().crossVectors(az, ax).normalize();
  ax.crossVectors(ay, az).normalize();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax, ay, az));
  mesh.position.set(mm(origin[0]!), mm(origin[1]!), mm(origin[2]!));
  return mesh;
}

function tag(object: THREE.Object3D, link: string): void {
  object.traverse((o) => {
    o.userData.link = link;
  });
}

/** True when the loaded body is the one HARDWARE was measured on. */
export function bodyMatchesHardware(linkNode: THREE.Object3D): boolean {
  linkNode.updateMatrixWorld(true);
  const toLink = new THREE.Matrix4().copy(linkNode.matrixWorld).invert();
  const box = new THREE.Box3();
  linkNode.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.link !== BODY_LINK) return;
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    if (b) box.union(b.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(toLink, mesh.matrixWorld)));
  });
  if (box.isEmpty()) return false;
  const { min, max } = HARDWARE.bodyBounds;
  return [0, 1, 2].every(
    (i) =>
      Math.abs(box.min.getComponent(i) * 1000 - min[i]!) <= TOLERANCE_MM &&
      Math.abs(box.max.getComponent(i) * 1000 - max[i]!) <= TOLERANCE_MM,
  );
}

/**
 * Adds the mic array to the top of pib's head. Call it on the head link right after its
 * meshes load. Returns null and adds nothing without a head link or for a head that is not
 * the measured one.
 */
export function addMicArray(linkNode: THREE.Object3D | undefined): THREE.Mesh | null {
  if (!linkNode) return null;
  const existing = linkNode.getObjectByName(MIC_ARRAY_NAME);
  if (existing) return existing as THREE.Mesh;
  if (!headMatchesFace(linkNode)) return null;
  const m = HARDWARE.micArray;
  const mic = placed(
    unpackMesh(MIC_ARRAY),
    new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.55, metalness: 0.1 }),
    m.origin,
    m.x,
    m.z,
  );
  mic.name = MIC_ARRAY_NAME;
  tag(mic, HEAD_LINK);
  linkNode.add(mic);
  return mic;
}

/**
 * Adds the three RGB buttons to pib's chest: light caps as in the CAD, dark housings. Call it
 * on the body (root) link right after its meshes load, before the kinematic tree nests other
 * links under it. Returns null and adds nothing without a body link or for a body that is not
 * the measured one.
 */
export function addChestButtons(linkNode: THREE.Object3D | undefined): THREE.Group | null {
  if (!linkNode) return null;
  const existing = linkNode.getObjectByName(CHEST_BUTTONS_NAME);
  if (existing) return existing as THREE.Group;
  if (!bodyMatchesHardware(linkNode)) {
    console.warn('robot-view: body geometry differs from the measured one; chest buttons not drawn');
    return null;
  }
  const geometry = unpackMesh(RGB_BUTTON);
  const materials = [
    new THREE.MeshStandardMaterial({ color: 0xe6e6e6, roughness: 0.45, metalness: 0 }),
    new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.6, metalness: 0.1 }),
  ];
  const group = new THREE.Group();
  group.name = CHEST_BUTTONS_NAME;
  const b = HARDWARE.buttons;
  b.origins.forEach((origin, i) => {
    const button = placed(geometry, materials, origin, b.x, b.z);
    button.name = `chest-button-${i + 1}`;
    group.add(button);
  });
  tag(group, BODY_LINK);
  linkNode.add(group);
  return group;
}
