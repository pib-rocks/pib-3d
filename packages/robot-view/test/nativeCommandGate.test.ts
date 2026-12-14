import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import * as THREE from 'three';
import { PibRobotView, registerPibRobotView } from '../src/element/PibRobotView.js';
import { fetchModel, loadLinkMeshes } from '../src/model/loadModel.js';
import type { JointMimic, ModelJoint, RobotModel } from '../src/types.js';

/**
 * The host supplies the operational joint limits from `/joints` *after* the model and catalogue
 * have loaded. A command mode requested in between used to stay blocked with "joint mapping is not
 * loaded" for the rest of the session, because nothing recomputed the gate once the 26 limits were
 * there: the viewer showed the guard overlay over an otherwise ready native panel.
 */

vi.mock('../src/model/loadModel.js', () => ({
  fetchModel: vi.fn(),
  loadLinkMeshes: vi.fn(),
  clearModelCache: vi.fn(),
  meshUrl: (_model: unknown, link: { mesh: string }) => link.mesh,
}));

class InertObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}
globalThis.ResizeObserver ??= InertObserver as unknown as typeof ResizeObserver;
globalThis.IntersectionObserver ??= InertObserver as unknown as typeof IntersectionObserver;

vi.mock('../src/scene/createScene.js', () => ({
  createScene: (_canvas: HTMLCanvasElement, width: number, height: number) => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, width / height || 1, 0.01, 200);
    camera.position.set(0, 1, 2);
    camera.lookAt(0, 0.8, 0);
    const controls = Object.assign(new EventTarget(), {
      target: new THREE.Vector3(),
      update: () => {},
      dispose: () => {},
      enabled: true,
      autoRotate: false,
    });
    const renderer = Object.assign(new EventTarget(), {
      setSize: () => {},
      setPixelRatio: () => {},
      render: () => {},
      dispose: () => {},
      domElement: document.createElement('canvas'),
      info: { memory: { geometries: 0 } },
    });
    const modelRoot = new THREE.Group();
    scene.add(modelRoot);
    return {
      scene,
      camera,
      controls,
      renderer: renderer as unknown as THREE.WebGLRenderer,
      grid: {
        visible: false,
        geometry: { dispose: () => {} },
        material: { dispose: () => {} },
      } as unknown as THREE.GridHelper,
      modelRoot,
    };
  },
}));

/** The 26 driven joints of the native model, with the CAD limits the catalogue carries. */
const DRIVEN: { key: string; limitsRad: [number, number] }[] = [
  { key: 'turn_head_motor', limitsRad: [-1.5708, 1.5708] },
  { key: 'tilt_forward_motor', limitsRad: [-0.785398, 0.785398] },
  { key: 'shoulder_vertical_left', limitsRad: [0, 3.14159] },
  { key: 'shoulder_vertical_right', limitsRad: [0, 3.14159] },
  { key: 'shoulder_horizontal_left', limitsRad: [0, 3.14159] },
  { key: 'shoulder_horizontal_right', limitsRad: [0, 3.14159] },
  { key: 'upper_arm_left_rotation', limitsRad: [-1.5708, 1.5708] },
  { key: 'upper_arm_right_rotation', limitsRad: [-1.5708, 1.5708] },
  { key: 'elbow_left', limitsRad: [0, 2.35619] },
  { key: 'elbow_right', limitsRad: [0, 2.35619] },
  { key: 'lower_arm_left_rotation', limitsRad: [-1.5708, 1.5708] },
  { key: 'lower_arm_right_rotation', limitsRad: [-1.5708, 1.5708] },
  { key: 'wrist_left', limitsRad: [-0.523599, 0.523599] },
  { key: 'wrist_right', limitsRad: [-0.523599, 0.523599] },
  { key: 'thumb_left_opposition', limitsRad: [0, 2.0944] },
  { key: 'thumb_right_opposition', limitsRad: [0, 2.0944] },
  { key: 'thumb_left_stretch', limitsRad: [0, 1.5708] },
  { key: 'thumb_right_stretch', limitsRad: [0, 1.5708] },
  { key: 'index_left_stretch', limitsRad: [0, 1.5708] },
  { key: 'index_right_stretch', limitsRad: [0, 1.5708] },
  { key: 'middle_left_stretch', limitsRad: [0, 1.5708] },
  { key: 'middle_right_stretch', limitsRad: [0, 1.5708] },
  { key: 'ring_left_stretch', limitsRad: [0, 1.5708] },
  { key: 'ring_right_stretch', limitsRad: [0, 1.5708] },
  { key: 'pinky_left_stretch', limitsRad: [0, 1.5708] },
  { key: 'pinky_right_stretch', limitsRad: [0, 1.5708] },
];

const FINGERS = ['index', 'middle', 'pinky', 'ring'];
const SIDES = ['left', 'right'] as const;
const PIP_MULTIPLIER = 13 / 18;
const DIP_MULTIPLIER = 8 / 18;

function joint(name: string, parent: string, child: string, limit: { lower: number; upper: number }): ModelJoint {
  return {
    name,
    type: 'revolute',
    parent,
    child,
    origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
    axis: [0, 0, 1],
    limit,
  };
}

function nativeModel(): RobotModel {
  const joints: ModelJoint[] = DRIVEN.map(({ key, limitsRad }) =>
    joint(`dof_${key}`, `parent_${key}`, `dof_${key}_link`, {
      lower: limitsRad[0],
      upper: limitsRad[1],
    }),
  );
  for (const finger of FINGERS) {
    for (const side of SIDES) {
      const master = `${finger}_${side}_stretch`;
      const masterJoint = `dof_${master}`;
      for (const [suffix, multiplier] of [
        ['pip', PIP_MULTIPLIER],
        ['dip', DIP_MULTIPLIER],
      ] as const) {
        const name = `${masterJoint}_${suffix}`;
        const mimic: JointMimic = { joint: masterJoint, multiplier, offset: 0 };
        joints.push({
          ...joint(name, `${masterJoint}_link`, `${name}_link`, { lower: 0, upper: 1.5708 }),
          mimic,
        });
      }
    }
  }
  for (const side of SIDES) {
    const name = `dof_thumb_${side}_stretch_ip`;
    joints.push(joint(name, `dof_thumb_${side}_stretch_link`, `${name}_link`, { lower: 0, upper: 1.5708 }));
  }

  const linkNames = new Set<string>(['root', 'body']);
  for (const j of joints) {
    linkNames.add(j.parent);
    linkNames.add(j.child);
  }
  return {
    build: 'synthetic-native',
    links: [...linkNames].map((name) => ({ name, mesh: `${name}.glb` })),
    joints,
    stats: { links: linkNames.size, joints: joints.length },
  };
}

function nativeCatalogue(): Record<string, unknown> {
  const followers: Record<string, unknown>[] = [];
  for (const finger of FINGERS) {
    for (const side of SIDES) {
      const master = `${finger}_${side}_stretch`;
      followers.push(
        {
          urdfJoint: `dof_${master}_pip`,
          follows: `dof_${master}`,
          multiplier: PIP_MULTIPLIER,
          ratio: '13/18',
          offset: 0,
        },
        {
          urdfJoint: `dof_${master}_dip`,
          follows: `dof_${master}`,
          multiplier: DIP_MULTIPLIER,
          ratio: '8/18',
          offset: 0,
        },
      );
    }
  }
  for (const side of SIDES) {
    followers.push({
      urdfJoint: `dof_thumb_${side}_stretch_ip`,
      follows: null,
      multiplier: 0,
      ratio: '0',
      offset: 0,
    });
  }
  return {
    schemaVersion: 1,
    variant: 'pib5advanced',
    joints: DRIVEN.map(({ key, limitsRad }) => ({
      key,
      urdfJoint: `dof_${key}`,
      type: 'revolute',
      limitsRad,
      nominalDeg: [(limitsRad[0] * 180) / Math.PI, (limitsRad[1] * 180) / Math.PI],
      mimic: null,
    })),
    followers,
    stats: { links: 45, joints: 44, driven: DRIVEN.length, followers: followers.length },
  };
}

const model = nativeModel();

/** The limits map the host derives from `/joints`, one entry per driven joint. */
function jointLimits(): Record<string, { min: number; max: number }> {
  return Object.fromEntries(
    DRIVEN.map(({ key, limitsRad }) => [`dof_${key}`, { min: limitsRad[0], max: limitsRad[1] }]),
  );
}

async function mountNativeViewer(): Promise<{ el: PibRobotView; blocked: string[] }> {
  vi.mocked(fetchModel).mockResolvedValue(model);
  vi.mocked(loadLinkMeshes).mockImplementation(async (m) => {
    const linkNodes = new Map<string, THREE.Object3D>();
    for (const link of m.links) {
      const node = new THREE.Group();
      node.name = link.name;
      linkNodes.set(link.name, node);
    }
    return { linkNodes, partsOf: new Map(m.links.map((l) => [l.name, [l.name]])) };
  });

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('mapping.json')) {
      return new Response(null, { status: 404, statusText: 'Not Found' });
    }
    if (url.includes('catalogue')) {
      return new Response(JSON.stringify(nativeCatalogue()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(null, { status: 404, statusText: 'Not Found' });
  }) as unknown as typeof fetch;

  const el = new PibRobotView();
  el.catalogueUrl = './joints/pib5s.catalogue.json';
  const blocked: string[] = [];
  el.addEventListener('commandblocked', (e) => {
    blocked.push((e as CustomEvent<{ reason: string }>).detail.reason);
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await (el as unknown as { load: () => Promise<void> }).load();
  } finally {
    warn.mockRestore();
  }
  return { el, blocked };
}

describe('native command gate once the host supplies the joint limits', () => {
  const originalFetch = globalThis.fetch;
  beforeAll(() => {
    registerPibRobotView();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.mocked(fetchModel).mockReset();
    vi.mocked(loadLinkMeshes).mockReset();
  });

  it('unblocks a command mode requested before the limits arrive', async () => {
    const { el, blocked } = await mountNativeViewer();
    const guard = el.shadowRoot!.querySelector('#guard') as HTMLElement;

    // The host asks for command mode while it still waits for /joints: the panel is native, but
    // without the operational ranges nothing is safe to command yet.
    el.mode = 'command';
    expect(el.effectiveMode).toBe('preview');
    expect(el.guardReason).toBe('joint mapping is not loaded');
    expect(guard.classList.contains('on')).toBe(true);
    expect(guard.textContent).toContain('Befehlsmodus gesperrt');
    expect(blocked).toEqual(['joint mapping is not loaded']);

    // The 26 limits arrive: the verdict has to be recomputed, not latched.
    el.jointLimits = jointLimits();

    expect(el.guardReason).toBeNull();
    expect(el.effectiveMode).toBe('command');
    expect(guard.classList.contains('on')).toBe(false);
    expect(guard.textContent).toBe('');
    // The gate cleared, it did not block a second time for another reason.
    expect(blocked).toEqual(['joint mapping is not loaded']);

    const inputs = [...el.shadowRoot!.querySelectorAll('#joints input')] as HTMLInputElement[];
    expect(inputs).toHaveLength(26);
    expect(inputs.filter((i) => i.disabled)).toHaveLength(0);
    el.dispose();
  });

  it('keeps a genuine gap blocked when a driven joint has no limit', async () => {
    const { el } = await mountNativeViewer();
    const limits = jointLimits();
    delete limits.dof_wrist_left;

    el.mode = 'command';
    el.jointLimits = limits;

    expect(el.effectiveMode).toBe('preview');
    expect(el.guardReason).not.toBeNull();
    const guard = el.shadowRoot!.querySelector('#guard') as HTMLElement;
    expect(guard.classList.contains('on')).toBe(true);
    el.dispose();
  });

  it('does not promote a preview request to command mode when the limits arrive', async () => {
    const { el } = await mountNativeViewer();
    el.mode = 'preview';

    el.jointLimits = jointLimits();

    expect(el.effectiveMode).toBe('preview');
    expect(el.guardReason).toBeNull();
    el.dispose();
  });
});
