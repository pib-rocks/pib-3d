import * as THREE from 'three';

/** Default runtime URL for the externalized animated eyes GIF asset. */
export const DEFAULT_EYES_URL = './assets/pib-eyes.gif';

/**
 * pib's face display and OAK-D Lite camera, drawn by the viewer.
 *
 * Print-only exports omit both devices. For those models the viewer adds them
 * to the head link as simple shapes: a black display playing pib's eye animation (the GIF the
 * robot's own display shows) and the camera's black window with its three lenses. Nothing here is in the
 * URDF, so pib-sdk and ROS are unaffected.
 *
 * All positions are metres in the head link's own frame (the frame of the baked
 * `a81_motor_shaft` mesh): -Y points out of the face, +Z up, +X towards pib's left. They were
 * measured from A03_Face_Plate and A01_Face in this repository (urdf/pib.control.urdf,
 * meshes/) - if the face is redesigned, measure again and update FACE below.
 */
export const HEAD_LINK = 'a81_motor_shaft';
export const FACE_HARDWARE_NAME = 'face-hardware';

const mm = (v: number): number => v / 1000;

export const FACE = {
  /** Bounds of the whole head link as measured; a different head gets no hardware. */
  headBounds: { min: [-74.3, -50.4, -43.1], max: [157.3, 93.6, 161.4] },
  /** Pocket in A01_Face (166.8 x 103.9 mm) less 0.5 mm clearance per side; 4 mm thick. */
  display: { x: 43.58, z: 71.61, width: 165.8, height: 102.9, depth: 4, front: -47.35 },
  /** Window in A03_Face_Plate: 160.1 x 97.6 mm, centred on the head's centre line. */
  window: { x: 41.53, z: 73.06, width: 160.1, height: 97.6 },
  /** Active area of the 7" 1024 x 600 panel the eye GIF is made for, centred in the window. */
  screen: { x: 41.53, z: 73.06, width: 154.21, height: 85.92 },
  /** OAK-D Lite, 91 x 28 x 17.5 mm, its front against A01_Face's wall (back at y -25.2). */
  /**
   * The camera as pib shows it: a glossy black "smile" filling the slot in A03_Face_Plate,
   * just behind the plate's front (front -50.4 mm, back -47.4 mm). `outline` is the slot's
   * edge traced from the plate mesh (x, z in mm; 1419 mm2).
   */
  cameraWindow: {
    front: -49.8,
    // prettier-ignore
    outline: [
      [-1.92, 4.35], [-1.78, 5.45], [-1.37, 6.5], [-0.72, 7.4], [0.22, 8.25], [1.37, 8.85],
      [2.83, 9.15], [4.47, 9.0], [6.38, 8.75], [8.48, 8.45], [10.78, 8.15], [13.28, 7.8],
      [15.98, 7.4], [18.83, 7.2], [21.78, 6.9], [24.88, 6.7], [28.08, 6.45], [31.38, 6.35],
      [34.72, 6.25], [38.07, 6.15], [41.52, 6.05], [44.92, 6.15], [48.28, 6.25], [51.63, 6.35],
      [54.92, 6.45], [58.12, 6.7], [61.22, 6.9], [64.18, 7.2], [67.03, 7.4], [69.73, 7.8],
      [72.23, 8.15], [74.53, 8.45], [76.63, 8.75], [78.53, 9.0], [80.18, 9.1], [81.62, 8.85],
      [82.78, 8.25], [83.72, 7.4], [84.38, 6.5], [84.78, 5.45], [84.93, 4.35], [84.93, 3.8],
      [84.78, 2.8], [84.38, 1.55], [83.72, -0.05], [82.78, -1.75], [81.62, -3.2], [80.18, -4.7],
      [78.53, -6.0], [76.63, -7.1], [74.53, -7.9], [72.23, -8.45], [69.73, -8.95], [67.03, -9.5],
      [64.18, -10.05], [61.22, -10.55], [58.12, -10.95], [54.92, -11.25], [51.63, -11.6],
      [48.28, -11.8], [44.92, -11.9], [41.52, -11.9], [38.07, -11.9], [34.72, -11.8],
      [31.38, -11.6], [28.08, -11.25], [24.88, -10.95], [21.78, -10.55], [18.83, -10.05],
      [15.98, -9.5], [13.28, -8.95], [10.78, -8.45], [8.48, -7.9], [6.38, -7.1], [4.47, -6.0],
      [2.83, -4.7], [1.37, -3.25], [0.22, -1.75], [-0.72, -0.05], [-1.37, 1.55], [-1.78, 2.8],
      [-1.92, 3.8],
    ],
  },
  /**
   * The OAK-D Lite's three lenses seen through the window: the mono cameras at the two holes
   * in A01_Face behind it (75 mm apart), the colour camera between them.
   */
  lenses: { z: 1.06, x: [3.98, 41.48, 78.98], ring: 2.3, pupil: 1.3 },
} as const;

/** The window is drawn 4 % larger; the margin disappears inside the plate around the slot. */
const WINDOW_OVERLAP = 1.04;

const TOLERANCE_MM = 3;

interface FrameCandidate {
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  matrix: () => THREE.Matrix4;
}

const HEAD_FRAMES: readonly FrameCandidate[] = [
  {
    bounds: FACE.headBounds,
    matrix: () => new THREE.Matrix4(),
  },
  {
    // Centred A81 in the corrected URDF zero pose. The LCD lies at -47 mm.
    bounds: { min: [-115.82, -50.40, -43.14], max: [115.82, 93.60, 161.36] },
    matrix: () => new THREE.Matrix4().makeTranslation(mm(-41.5), 0, 0),
  },
  {
    // Native pib5edu export: the head shell is shifted -41.5 mm in X and pitched +45 deg around X.
    bounds: { min: [-115.8, -143.5, -60.0], max: [115.8, 37.4, 167.8] },
    matrix: () =>
      new THREE.Matrix4().makeTranslation(mm(-41.5), 0, 0).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 4)),
  },
];

/** One decoded frame of the eye animation. */
export interface EyeFrame {
  draw(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  /** How long the frame stays, ms; Infinity for a still image. */
  durationMs: number;
  close(): void;
}

export interface EyeFrameSource {
  frameCount: number;
  frame(index: number): Promise<EyeFrame>;
  close(): void;
}

/**
 * Frames of an animated GIF. Uses the browser's ImageDecoder (Chrome, Edge) for the whole
 * animation; a browser without it gets the first frame as a still image.
 */
export async function gifFrameSource(url: string): Promise<EyeFrameSource | null> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`eyes GIF (${url}): HTTP ${response.status}`);
  }
  const data = await response.arrayBuffer();
  if (typeof ImageDecoder !== 'undefined') {
    const decoder = new ImageDecoder({ data, type: 'image/gif' });
    // selectedTrack stays null until tracks.ready; completed alone is not enough (Chrome).
    await decoder.tracks.ready;
    await decoder.completed;
    return {
      frameCount: decoder.tracks.selectedTrack?.frameCount ?? 1,
      async frame(index) {
        const { image } = await decoder.decode({ frameIndex: index });
        return {
          draw: (ctx, w, h) => ctx.drawImage(image, 0, 0, w, h),
          durationMs: (image.duration ?? 100_000) / 1000,
          close: () => image.close(),
        };
      },
      close: () => decoder.close(),
    };
  }
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(new Blob([data], { type: 'image/gif' }));
    return {
      frameCount: 1,
      async frame() {
        return { draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h), durationMs: Infinity, close() {} };
      },
      close: () => bitmap.close(),
    };
  }
  return null;
}

/** Plays an EyeFrameSource onto a canvas, frame by frame, with each frame's own timing. */
export class EyesPlayer {
  private source: EyeFrameSource | null = null;
  private index = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly ctx: CanvasRenderingContext2D,
    private readonly width: number,
    private readonly height: number,
    private readonly onFrame: () => void,
  ) {}

  async start(load: () => Promise<EyeFrameSource | null>): Promise<void> {
    let source: EyeFrameSource | null = null;
    try {
      source = await load();
    } catch (err) {
      console.warn('robot-view: face display eyes could not be loaded', err);
      return;
    }
    if (this.disposed) {
      source?.close();
      return;
    }
    this.source = source;
    await this.show();
  }

  private async show(): Promise<void> {
    this.timer = null;
    const source = this.source;
    if (this.disposed || !source) return;
    if (typeof document !== 'undefined' && document.hidden) {
      this.timer = setTimeout(() => void this.show(), 500);
      return;
    }
    let frame: EyeFrame;
    try {
      frame = await source.frame(this.index);
    } catch (err) {
      console.warn('robot-view: face display eyes stopped', err);
      return;
    }
    if (this.disposed) {
      frame.close();
      return;
    }
    this.ctx.fillStyle = '#000000';
    this.ctx.fillRect(0, 0, this.width, this.height);
    frame.draw(this.ctx, this.width, this.height);
    const ms = frame.durationMs;
    frame.close();
    this.onFrame();
    if (source.frameCount > 1 && Number.isFinite(ms)) {
      this.index = (this.index + 1) % source.frameCount;
      this.timer = setTimeout(() => void this.show(), Math.max(ms, 20));
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.source?.close();
    this.source = null;
  }
}

/** The eye GIF is 1024 x 600; the bundled copy is half that. */
const CANVAS_SIZE = { width: 512, height: 300 };

/** Bounds of the link's meshes in the link's own frame, millimetres. */
function linkBoundsMm(linkNode: THREE.Object3D): THREE.Box3 {
  linkNode.updateMatrixWorld(true);
  const toLink = new THREE.Matrix4().copy(linkNode.matrixWorld).invert();
  const box = new THREE.Box3();
  linkNode.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.link !== HEAD_LINK) return;
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    if (!b) return;
    const m = new THREE.Matrix4().multiplyMatrices(toLink, mesh.matrixWorld);
    box.union(b.clone().applyMatrix4(m));
  });
  return box.isEmpty() ? box : new THREE.Box3(box.min.multiplyScalar(1000), box.max.multiplyScalar(1000));
}

function boundsMatch(
  box: THREE.Box3,
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] },
): boolean {
  const { min, max } = bounds;
  return [0, 1, 2].every(
    (i) =>
      Math.abs(box.min.getComponent(i) - min[i]!) <= TOLERANCE_MM &&
      Math.abs(box.max.getComponent(i) - max[i]!) <= TOLERANCE_MM,
  );
}

/** Rigid transform from the measured FACE frame to `linkNode`'s own frame, or null when unmatched. */
export function matchHeadFrame(linkNode: THREE.Object3D): THREE.Matrix4 | null {
  const box = linkBoundsMm(linkNode);
  if (box.isEmpty()) return null;
  for (const candidate of HEAD_FRAMES) {
    if (boundsMatch(box, candidate.bounds)) return candidate.matrix();
  }
  return null;
}

/** True when the loaded head matches any measured FACE frame (control/advanced or native edu). */
export function headMatchesFace(linkNode: THREE.Object3D): boolean {
  return matchHeadFrame(linkNode) !== null;
}

/** Turns a plane (normal +Z, up +Y) to face out of pib's face (-Y) with its up along +Z. */
function faceForward(mesh: THREE.Mesh): THREE.Mesh {
  mesh.rotation.x = Math.PI / 2;
  return mesh;
}

function buildFaceHardware(texture: THREE.CanvasTexture, cad: readonly string[]): THREE.Group {
  const group = new THREE.Group();
  group.name = FACE_HARDWARE_NAME;

  const d = FACE.display;
  if (!cad.includes('display')) {
    const display = new THREE.Mesh(
      new THREE.BoxGeometry(mm(d.width), mm(d.depth), mm(d.height)),
      new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.25, metalness: 0 }),
    );
    display.name = 'face-display';
    display.position.set(mm(d.x), mm(d.front + d.depth / 2), mm(d.z));
    group.add(display);
  }

  // The actual 2026 edu LCD is centred 1.54 mm higher than the fallback.
  const s = cad.includes('display')
    ? { x: 41.445, z: 74.598, width: 154.6, height: 88.1 }
    : FACE.screen;
  const eyes = faceForward(
    new THREE.Mesh(
      new THREE.PlaneGeometry(mm(s.width), mm(s.height)),
      new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
    ),
  );
  eyes.name = 'face-eyes';
  eyes.position.set(mm(s.x), mm(d.front - 0.1), mm(s.z));
  group.add(eyes);

  if (!cad.includes('camera')) addCamera(group);
  group.traverse((o) => {
    o.userData.link = HEAD_LINK;
  });
  return group;
}

function addCamera(group: THREE.Group): void {
  const cw = FACE.cameraWindow;
  const cx = cw.outline.reduce((a, p) => a + p[0], 0) / cw.outline.length;
  const cz = cw.outline.reduce((a, p) => a + p[1], 0) / cw.outline.length;
  const shape = new THREE.Shape(
    cw.outline.map(
      ([x, z]) => new THREE.Vector2(mm(cx + (x - cx) * WINDOW_OVERLAP), mm(cz + (z - cz) * WINDOW_OVERLAP)),
    ),
  );
  const cameraWindow = faceForward(
    new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshStandardMaterial({ color: 0x030304, roughness: 0.18, metalness: 0 }),
    ),
  );
  cameraWindow.name = 'face-camera-window';
  cameraWindow.position.y = mm(cw.front);
  group.add(cameraWindow);

  const l = FACE.lenses;
  const ringMaterial = new THREE.MeshStandardMaterial({ color: 0x1d2025, roughness: 0.35, metalness: 0.2 });
  const pupilMaterial = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.05, metalness: 0 });
  for (const x of l.x) {
    const lens = new THREE.Group();
    lens.name = 'face-camera-lens';
    lens.add(faceForward(new THREE.Mesh(new THREE.RingGeometry(mm(l.pupil), mm(l.ring), 32), ringMaterial)));
    lens.add(faceForward(new THREE.Mesh(new THREE.CircleGeometry(mm(l.pupil), 32), pupilMaterial)));
    lens.position.set(mm(x), mm(cw.front - 0.05), mm(l.z));
    group.add(lens);
  }
}

/**
 * Adds the display and the camera to pib's head and starts the eye animation on the display.
 * Call it on the head link right after its meshes load, before the kinematic tree nests other
 * links under it; `onFrame` runs after each new eye frame (ask for a render there). Returns
 * null and adds nothing when there is no head link, when the head is not the one FACE was
 * measured on, or when the browser has no 2D canvas. Disposing the eye texture (as
 * disposeObject3D does) stops the animation.
 */
export function addFaceHardware(
  linkNode: THREE.Object3D | undefined,
  onFrame: () => void = () => {},
  loadEyes: () => Promise<EyeFrameSource | null> = () => gifFrameSource(DEFAULT_EYES_URL),
): THREE.Group | null {
  if (!linkNode) return null;
  const existing = linkNode.getObjectByName(FACE_HARDWARE_NAME);
  if (existing) return existing as THREE.Group;
  const frame = matchHeadFrame(linkNode);
  if (!frame) {
    console.warn('robot-view: head geometry differs from the measured face; display and camera not drawn');
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIZE.width;
  canvas.height = CANVAS_SIZE.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  const player = new EyesPlayer(ctx, canvas.width, canvas.height, () => {
    texture.needsUpdate = true;
    onFrame();
  });
  texture.addEventListener('dispose', () => player.dispose());
  void player.start(loadEyes);

  const group = buildFaceHardware(texture, linkNode.userData.cadHardware ?? []);
  group.applyMatrix4(frame);
  linkNode.add(group);
  return group;
}
