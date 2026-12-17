import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { createMeshoptGltfLoader } from '../model/loadModel.js';
import { HEAD_LINK, matchHeadFrame } from './faceHardware.js';

/**
 * pib's USB mic array (E12) on top of the head and its three RGB buttons (E25) in the chest,
 * drawn by the viewer from their Meshopt-compressed GLB asset (`assets/hardware-meshes.glb`,
 * built from `hardware/` STLs by `tools/build_hardware_meshes.py`).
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

/** Default runtime URL for the externalized Meshopt-compressed hardware meshes GLB. */
export const DEFAULT_HARDWARE_URL = './assets/hardware-meshes.glb';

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

/** A mesh in millimetres: positions quantized to 16 bits over [min, max], 16-bit indices,
 * both little-endian base64; groups are index counts in order. */
export interface PackedMesh {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  groups: readonly number[];
  positions: string;
  indices: string;
}

export interface HardwareMeshPart {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
}

export interface HardwareMeshSet {
  micArray: HardwareMeshPart | null;
  rgbButton: HardwareMeshPart | null;
}

const TOLERANCE_MM = 3;
const CREASE_ANGLE = (30 * Math.PI) / 180;
const mm = (v: number): number => v / 1000;

const hardwareCache = new Map<string, Promise<HardwareMeshSet | null>>();

export function clearHardwareMeshCache(): void {
  hardwareCache.clear();
}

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

function tuneMaterial(material: THREE.Material): THREE.Material {
  const std = material as THREE.MeshStandardMaterial;
  std.envMapIntensity = 0.6;
  if (std.metalness !== undefined) std.metalness = Math.min(std.metalness, 0.35);
  return material;
}

function defaultMicMaterials(): THREE.MeshStandardMaterial[] {
  return [
    tuneMaterial(
      new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.55, metalness: 0.1 }),
    ) as THREE.MeshStandardMaterial,
  ];
}

function defaultButtonMaterials(): THREE.MeshStandardMaterial[] {
  return [
    tuneMaterial(
      new THREE.MeshStandardMaterial({ color: 0xe6e6e6, roughness: 0.45, metalness: 0 }),
    ) as THREE.MeshStandardMaterial,
    tuneMaterial(
      new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.6, metalness: 0.1 }),
    ) as THREE.MeshStandardMaterial,
  ];
}

function ensureCreasedNormals(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geometry.getAttribute('normal')) {
    return toCreasedNormals(geometry, CREASE_ANGLE);
  }
  return geometry.clone();
}

function extractPart(
  root: THREE.Object3D,
  name: string,
  fallbackMaterials: () => THREE.MeshStandardMaterial[],
): HardwareMeshPart | null {
  root.updateMatrixWorld(true);
  const node = root.getObjectByName(name);
  if (!node) return null;

  const meshes: THREE.Mesh[] = [];
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) meshes.push(mesh);
  });
  if (meshes.length === 0) return null;

  const fallbacks = fallbackMaterials();
  const geoms: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  meshes.forEach((mesh, idx) => {
    const transformed = mesh.geometry.clone();
    transformed.applyMatrix4(mesh.matrixWorld);
    const g = ensureCreasedNormals(transformed);
    if (g !== transformed) transformed.dispose();
    geoms.push(g);
    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const mat = rawMat ? tuneMaterial(rawMat.clone()) : (fallbacks[idx] ?? fallbacks[0]!).clone();
    materials.push(mat);
  });

  if (geoms.length === 1) {
    return { geometry: geoms[0]!, materials };
  }

  const normalized = geoms.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(normalized, true);
  geoms.forEach((g) => g.dispose());
  normalized.forEach((g, i) => {
    if (g !== geoms[i]) g.dispose();
  });
  if (!merged) return null;
  return { geometry: merged, materials };
}

/**
 * Loads and caches the parsed MIC_ARRAY and RGB_BUTTON prototypes from `hardware-meshes.glb`.
 * Returns null and warns (without throwing) when the asset cannot be fetched or decoded.
 */
export async function loadHardwareMeshes(
  url: string = DEFAULT_HARDWARE_URL,
): Promise<HardwareMeshSet | null> {
  if (!url) return null;
  let pending = hardwareCache.get(url);
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`hardware meshes (${url}): HTTP ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        const loader = await createMeshoptGltfLoader();
        const gltf = await loader.parseAsync(buffer, '');
        return {
          micArray: extractPart(gltf.scene, 'MIC_ARRAY', defaultMicMaterials),
          rgbButton: extractPart(gltf.scene, 'RGB_BUTTON', defaultButtonMaterials),
        };
      } catch (err) {
        console.warn(`robot-view: hardware meshes could not be loaded from ${url}`, err);
        return null;
      }
    })();
    hardwareCache.set(url, pending);
  }
  return pending;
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

const BODY_FRAMES: readonly {
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  matrix: () => THREE.Matrix4;
}[] = [
  {
    bounds: HARDWARE.bodyBounds,
    matrix: () => new THREE.Matrix4(),
  },
  {
    // Native pib5advanced / pib5edu root link: rotated +90 deg around Z and shifted [106, 74, 283.6] mm.
    bounds: { min: [-94.4, -165.0, -489.5], max: [115.5, 165.0, 151.5] },
    matrix: () =>
      new THREE.Matrix4()
        .makeTranslation(mm(106), mm(74), mm(283.6))
        .multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2)),
  },
];

/** Rigid transform from the measured HARDWARE body frame to `linkNode`'s frame, or null. */
export function matchBodyFrame(linkNode: THREE.Object3D): THREE.Matrix4 | null {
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
  if (box.isEmpty()) return null;
  for (const candidate of BODY_FRAMES) {
    const { min, max } = candidate.bounds;
    const matches = [0, 1, 2].every(
      (i) =>
        Math.abs(box.min.getComponent(i) * 1000 - min[i]!) <= TOLERANCE_MM &&
        Math.abs(box.max.getComponent(i) * 1000 - max[i]!) <= TOLERANCE_MM,
    );
    if (matches) return candidate.matrix();
  }
  return null;
}

/** True when the loaded body matches a measured HARDWARE body frame. */
export function bodyMatchesHardware(linkNode: THREE.Object3D): boolean {
  return matchBodyFrame(linkNode) !== null;
}

/**
 * Adds the mic array to the top of pib's head. Call it on the head link right after its
 * meshes load. Returns null and adds nothing without a head link, for a head that is not
 * the measured one, or when the hardware GLB cannot be loaded.
 */
export async function addMicArray(
  linkNode: THREE.Object3D | undefined,
  hardwareUrl: string = DEFAULT_HARDWARE_URL,
): Promise<THREE.Mesh | null> {
  if (!linkNode) return null;
  if (linkNode.userData.cadHardware?.includes('mic')) return null;
  const existing = linkNode.getObjectByName(MIC_ARRAY_NAME);
  if (existing) return existing as THREE.Mesh;
  const frame = matchHeadFrame(linkNode);
  if (!frame) return null;

  const set = await loadHardwareMeshes(hardwareUrl);
  if (!set?.micArray) return null;

  const afterLoad = linkNode.getObjectByName(MIC_ARRAY_NAME);
  if (afterLoad) return afterLoad as THREE.Mesh;

  const m = HARDWARE.micArray;
  const mic = placed(
    set.micArray.geometry.clone(),
    set.micArray.materials[0]!.clone(),
    m.origin,
    m.x,
    m.z,
  );
  mic.applyMatrix4(frame);
  mic.name = MIC_ARRAY_NAME;
  tag(mic, HEAD_LINK);
  linkNode.add(mic);
  return mic;
}

/**
 * Adds the three RGB buttons to pib's chest: light caps as in the CAD, dark housings. Call it
 * on the body (root) link right after its meshes load, before the kinematic tree nests other
 * links under it. Returns null and adds nothing without a body link, for a body that is not
 * the measured one, or when the hardware GLB cannot be loaded.
 */
export async function addChestButtons(
  linkNode: THREE.Object3D | undefined,
  hardwareUrl: string = DEFAULT_HARDWARE_URL,
): Promise<THREE.Group | null> {
  if (!linkNode) return null;
  if (linkNode.userData.cadHardware?.includes('buttons')) return null;
  const existing = linkNode.getObjectByName(CHEST_BUTTONS_NAME);
  if (existing) return existing as THREE.Group;
  const frame = matchBodyFrame(linkNode);
  if (!frame) {
    console.warn('robot-view: body geometry differs from the measured one; chest buttons not drawn');
    return null;
  }

  const set = await loadHardwareMeshes(hardwareUrl);
  if (!set?.rgbButton) return null;

  const afterLoad = linkNode.getObjectByName(CHEST_BUTTONS_NAME);
  if (afterLoad) return afterLoad as THREE.Group;

  const geometry = set.rgbButton.geometry.clone();
  const materials = set.rgbButton.materials.map((mat) => mat.clone());
  const group = new THREE.Group();
  group.name = CHEST_BUTTONS_NAME;
  const b = HARDWARE.buttons;
  b.origins.forEach((origin, i) => {
    const button = placed(geometry, materials, origin, b.x, b.z);
    button.name = `chest-button-${i + 1}`;
    group.add(button);
  });
  group.applyMatrix4(frame);
  tag(group, BODY_LINK);
  linkNode.add(group);
  return group;
}
