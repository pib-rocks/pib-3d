import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  addFaceHardware,
  DEFAULT_EYES_URL,
  EyesPlayer,
  FACE,
  FACE_HARDWARE_NAME,
  gifFrameSource,
  HEAD_LINK,
  headMatchesFace,
  type EyeFrameSource,
} from '../src/scene/faceHardware.js';
import { disposeObject3D } from '../src/render/onDemand.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const eyesGifPath = resolve(__dirname, '../assets/pib-eyes.gif');
const eyesGifBytes = readFileSync(eyesGifPath);

function stubEyesFetch(status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (status !== 200) {
        return new Response('Not Found', { status, statusText: 'Not Found' });
      }
      const copy = new Uint8Array(eyesGifBytes.byteLength);
      copy.set(eyesGifBytes);
      return new Response(copy.buffer, {
        status: 200,
        headers: { 'Content-Type': 'image/gif' },
      });
    }),
  );
}

/** A head link whose single mesh fills the measured head bounds, shifted by `offsetMm`. */
function headLink(offsetMm = 0): THREE.Group {
  const { min, max } = FACE.headBounds;
  const size = [0, 1, 2].map((i) => (max[i]! - min[i]!) / 1000);
  const centre = [0, 1, 2].map((i) => (max[i]! + min[i]!) / 2000);
  const geom = new THREE.BoxGeometry(size[0], size[1], size[2]);
  geom.translate(centre[0]! + offsetMm / 1000, centre[1]!, centre[2]!);
  const shell = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
  shell.name = `${HEAD_LINK}_230_230_230`;
  const link = new THREE.Group();
  link.name = HEAD_LINK;
  link.add(shell);
  link.traverse((o) => {
    o.userData.link = HEAD_LINK;
  });
  return link;
}

function fakeContext() {
  return { fillRect: vi.fn(), drawImage: vi.fn(), fillStyle: '' };
}

function stubCanvas(): ReturnType<typeof fakeContext> {
  const ctx = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    ctx as unknown as ReturnType<HTMLCanvasElement['getContext']>,
  );
  return ctx;
}

/** A source whose frames record which index was drawn. */
function fakeSource(durations: number[]): EyeFrameSource & { drawn: number[]; close: ReturnType<typeof vi.fn> } {
  const drawn: number[] = [];
  return {
    drawn,
    frameCount: durations.length,
    frame: async (i: number) => ({ draw: () => drawn.push(i), durationMs: durations[i]!, close() {} }),
    close: vi.fn(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('FACE measurements', () => {
  it('keep the parts inside the head and in the right order front to back', () => {
    const { display: d, window: w, screen: s, cameraWindow: cw, lenses: l } = FACE;
    // The display fills the plate window and sits behind the 3 mm plate (front -50.4 mm).
    expect(d.width).toBeGreaterThan(w.width);
    expect(d.height).toBeGreaterThan(w.height);
    expect(d.front).toBeGreaterThan(-47.4);
    // The 1024 x 600 active area shows completely through the window.
    expect(s.width).toBeLessThan(w.width);
    expect(s.height).toBeLessThan(w.height);

    // The camera window: the traced slot, inside the plate's thickness, below the display,
    // symmetric about the head's centre line.
    const pts = cw.outline.map(([x, z]) => new THREE.Vector2(x, z));
    expect(Math.abs(THREE.ShapeUtils.area(pts))).toBeCloseTo(1419, 0);
    expect(cw.front).toBeGreaterThan(-50.4);
    expect(cw.front).toBeLessThan(-47.4);
    const xs = pts.map((p) => p.x);
    const zs = pts.map((p) => p.y);
    expect(Math.max(...zs)).toBeLessThan(d.z - d.height / 2);
    expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - w.x)).toBeLessThan(0.5);

    // OAK-D Lite stereo baseline, colour camera centred, every lens inside the window.
    expect(l.x[2] - l.x[0]).toBeCloseTo(75, 9);
    expect(l.x[1]).toBeCloseTo((l.x[0] + l.x[2]) / 2, 9);
    const inside = (x: number, z: number): boolean => {
      let hit = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i]!;
        const b = pts[j]!;
        if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) hit = !hit;
      }
      return hit;
    };
    for (const x of l.x) {
      for (const [dx, dz] of [[-l.ring, 0], [l.ring, 0], [0, -l.ring], [0, l.ring]] as const) {
        expect(inside(x + dx, l.z + dz)).toBe(true);
      }
    }
  });
});

describe('headMatchesFace', () => {
  it('accepts the measured head and rejects a different one', () => {
    expect(headMatchesFace(headLink())).toBe(true);
    expect(headMatchesFace(headLink(2))).toBe(true);
    expect(headMatchesFace(headLink(10))).toBe(false);
    expect(headMatchesFace(new THREE.Group())).toBe(false);
  });

  it('accepts the native pib5edu pitched head frame and aligns face-hardware with it', async () => {
    stubCanvas();
    const eduBounds = { min: [-115.8, -143.5, -60.0], max: [115.8, 37.4, 167.8] };
    const size = [0, 1, 2].map((i) => (eduBounds.max[i]! - eduBounds.min[i]!) / 1000);
    const centre = [0, 1, 2].map((i) => (eduBounds.max[i]! + eduBounds.min[i]!) / 2000);
    const geom = new THREE.BoxGeometry(size[0], size[1], size[2]);
    geom.translate(centre[0]!, centre[1]!, centre[2]!);
    const eduHead = new THREE.Group();
    eduHead.name = HEAD_LINK;
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
    mesh.userData.link = HEAD_LINK;
    eduHead.userData.link = HEAD_LINK;
    eduHead.add(mesh);

    expect(headMatchesFace(eduHead)).toBe(true);
    const group = addFaceHardware(eduHead, () => {}, async () => fakeSource([Infinity]))!;
    expect(group).not.toBeNull();
    eduHead.updateMatrixWorld(true);
    const eyes = group.getObjectByName('face-eyes') as THREE.Mesh;
    const worldNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(
      eyes.getWorldQuaternion(new THREE.Quaternion()),
    );
    // Rotated +45 deg around X from -Y -> (0, -cos(45°), -sin(45°))
    expect(worldNormal.x).toBeCloseTo(0, 6);
    expect(worldNormal.y).toBeCloseTo(-Math.SQRT1_2, 5);
    expect(worldNormal.z).toBeCloseTo(-Math.SQRT1_2, 5);
    // Shifted -41.5 mm in X relative to control head frame
    const worldPos = eyes.getWorldPosition(new THREE.Vector3());
    expect(worldPos.x * 1000).toBeCloseTo(FACE.screen.x - 41.5, 2);
  });
});

describe('EyesPlayer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('plays every frame for its own time and loops', async () => {
    const ctx = fakeContext();
    const onFrame = vi.fn();
    const player = new EyesPlayer(ctx as unknown as CanvasRenderingContext2D, 512, 300, onFrame);
    const source = fakeSource([1900, 30, 370]);
    await player.start(async () => source);
    expect(source.drawn).toEqual([0]);

    await vi.advanceTimersByTimeAsync(1899);
    expect(source.drawn).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(source.drawn).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(30);
    expect(source.drawn).toEqual([0, 1, 2]);
    await vi.advanceTimersByTimeAsync(370);
    expect(source.drawn).toEqual([0, 1, 2, 0]);
    expect(onFrame).toHaveBeenCalledTimes(4);

    player.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(source.drawn).toEqual([0, 1, 2, 0]);
    expect(source.close).toHaveBeenCalled();
  });

  it('shows a still image once', async () => {
    const ctx = fakeContext();
    const player = new EyesPlayer(ctx as unknown as CanvasRenderingContext2D, 512, 300, () => {});
    const source = fakeSource([Infinity]);
    await player.start(async () => source);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(source.drawn).toEqual([0]);
  });

  it('stays black when the eyes cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = fakeContext();
    const onFrame = vi.fn();
    const player = new EyesPlayer(ctx as unknown as CanvasRenderingContext2D, 512, 300, onFrame);
    await player.start(async () => {
      throw new Error('no decoder');
    });
    expect(onFrame).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});

describe('gifFrameSource', () => {
  it('reads the externalized eye GIF as a still image where ImageDecoder is missing', async () => {
    expect(eyesGifBytes.subarray(0, 6).toString('ascii')).toBe('GIF89a');
    stubEyesFetch(200);
    const bitmap = { close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const source = (await gifFrameSource(DEFAULT_EYES_URL))!;
    expect(source.frameCount).toBe(1);
    const frame = await source.frame(0);
    expect(frame.durationMs).toBe(Infinity);
    source.close();
    expect(bitmap.close).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('uses ImageDecoder for the whole animation where the browser has it', async () => {
    stubEyesFetch(200);
    const close = vi.fn();
    class FakeDecoder {
      completed = Promise.resolve();
      // Like Chrome: the track only appears once tracks.ready resolves, after completed.
      tracks: { selectedTrack: { frameCount: number } | null; ready: Promise<void> } = {
        selectedTrack: null,
        ready: new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => {
          this.tracks.selectedTrack = { frameCount: 64 };
        }),
      };
      decode = vi.fn(async ({ frameIndex }: { frameIndex: number }) => ({
        image: { duration: frameIndex === 0 ? 1_900_000 : 30_000, close: vi.fn() },
      }));
      close = close;
    }
    vi.stubGlobal('ImageDecoder', FakeDecoder);
    const source = (await gifFrameSource(DEFAULT_EYES_URL))!;
    expect(source.frameCount).toBe(64);
    expect((await source.frame(0)).durationMs).toBe(1900);
    expect((await source.frame(5)).durationMs).toBe(30);
    source.close();
    expect(close).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('warns and stays black on 404 without throwing', async () => {
    stubEyesFetch(404);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = fakeContext();
    const onFrame = vi.fn();
    const player = new EyesPlayer(ctx as unknown as CanvasRenderingContext2D, 512, 300, onFrame);
    await player.start(() => gifFrameSource('http://localhost/missing-eyes.gif'));
    expect(onFrame).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('addFaceHardware', () => {
  it('adds the display, the eye screen, the camera window and three lenses to the head link', async () => {
    stubCanvas();
    const link = headLink();
    const source = fakeSource([Infinity]);
    const onFrame = vi.fn();
    const group = addFaceHardware(link, onFrame, async () => source)!;
    expect(group).not.toBeNull();
    expect(group.parent).toBe(link);
    expect(group.name).toBe(FACE_HARDWARE_NAME);
    expect(group.children.map((o) => o.name)).toEqual([
      'face-display',
      'face-eyes',
      'face-camera-window',
      'face-camera-lens',
      'face-camera-lens',
      'face-camera-lens',
    ]);
    group.traverse((o) => expect(o.userData.link).toBe(HEAD_LINK));

    const display = group.getObjectByName('face-display') as THREE.Mesh;
    const eyes = group.getObjectByName('face-eyes') as THREE.Mesh;
    const cameraWindow = group.getObjectByName('face-camera-window') as THREE.Mesh;
    // The eye screen is the panel's active area, just in front of the display glass.
    const size = new THREE.Box3().setFromObject(eyes).getSize(new THREE.Vector3());
    expect(size.x * 1000).toBeCloseTo(FACE.screen.width, 3);
    expect(size.z * 1000).toBeCloseTo(FACE.screen.height, 3);
    expect(eyes.position.y).toBeLessThan(display.position.y - FACE.display.depth / 2000);
    expect(eyes.position.y).toBeGreaterThan(-0.0504);
    // The camera window covers the whole slot (with its hidden overlap) and faces out.
    group.updateMatrixWorld(true);
    const win = new THREE.Box3().setFromObject(cameraWindow);
    expect(win.min.x * 1000).toBeLessThan(-1.92);
    expect(win.max.x * 1000).toBeGreaterThan(84.93);
    expect(win.min.z * 1000).toBeLessThan(-11.9);
    expect(win.max.z * 1000).toBeGreaterThan(9.15);
    expect(win.min.y * 1000).toBeCloseTo(FACE.cameraWindow.front, 6);
    const windowNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(cameraWindow.quaternion);
    expect(windowNormal.y).toBeCloseTo(-1, 9);
    // Lenses just in front of the window, on the mono holes' line.
    for (const lens of group.children.filter((o) => o.name === 'face-camera-lens')) {
      expect(lens.position.y).toBeLessThan(cameraWindow.position.y);
      expect(lens.position.z * 1000).toBeCloseTo(FACE.lenses.z, 6);
    }
    // It faces out of the face (-Y) with the GIF's top up (+Z).
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(eyes.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(eyes.quaternion);
    expect(normal.y).toBeCloseTo(-1, 9);
    expect(up.z).toBeCloseTo(1, 9);

    // The first eye frame reaches the texture and asks for a render.
    const texture = (eyes.material as THREE.MeshBasicMaterial).map as THREE.CanvasTexture;
    expect(texture).toBeInstanceOf(THREE.CanvasTexture);
    const versionBefore = texture.version;
    await vi.waitFor(() => expect(source.drawn).toEqual([0]));
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(texture.version).toBeGreaterThan(versionBefore);
  });

  it('adds it once, however often it is called', () => {
    stubCanvas();
    const link = headLink();
    const first = addFaceHardware(link, () => {}, async () => null);
    expect(addFaceHardware(link, () => {}, async () => null)).toBe(first);
    let count = 0;
    link.traverse((o) => {
      if (o.name === FACE_HARDWARE_NAME) count += 1;
    });
    expect(count).toBe(1);
  });

  it('adds nothing to a different head, a missing head or without a 2D canvas', () => {
    stubCanvas();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const moved = headLink(10);
    expect(addFaceHardware(moved, () => {}, async () => null)).toBeNull();
    expect(moved.getObjectByName(FACE_HARDWARE_NAME)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    expect(addFaceHardware(undefined)).toBeNull();

    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    const link = headLink();
    expect(addFaceHardware(link, () => {}, async () => null)).toBeNull();
    expect(link.getObjectByName(FACE_HARDWARE_NAME)).toBeUndefined();
  });

  it('stops the animation and frees the texture when the viewer is disposed', async () => {
    stubCanvas();
    vi.useFakeTimers();
    const link = headLink();
    const source = fakeSource([100, 100]);
    const group = addFaceHardware(link, () => {}, async () => source)!;
    await vi.advanceTimersByTimeAsync(0);
    expect(source.drawn).toEqual([0]);
    const eyes = group.getObjectByName('face-eyes') as THREE.Mesh;
    const spy = vi.spyOn((eyes.material as THREE.MeshBasicMaterial).map!, 'dispose');

    disposeObject3D(link);
    expect(spy).toHaveBeenCalled();
    expect(source.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(source.drawn).toEqual([0]);
  });
});

it('centres the native edu eyes without duplicating an existing LCD or camera', () => {
  stubCanvas();
  const head = headLink(-41.5);
  head.userData.cadHardware = ['camera', 'display', 'mic'];
  const group = addFaceHardware(head, () => {}, async () => null)!;
  expect(group.children.map((o) => o.name)).toEqual(['face-eyes']);
  head.updateMatrixWorld(true);
  const p = group.children[0]!.getWorldPosition(new THREE.Vector3()).multiplyScalar(1000);
  expect(p.x).toBeCloseTo(-0.055, 2);
  expect(p.y).toBeLessThan(-47);
  expect(p.z).toBeCloseTo(74.598, 2);
  disposeObject3D(head);
});
