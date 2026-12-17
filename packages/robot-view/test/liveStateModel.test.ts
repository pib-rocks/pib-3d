import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import * as THREE from 'three';
import {
  LiveJointInterpolator,
  applyMimic,
  applyModelOrMapping,
  resolveJointStateMap,
  sampleToModelJoints,
  type JointStateSample,
} from '../src/joints/liveState.js';
import type { JointMappingDocument } from '../src/joints/mapping.js';
import type { JointMimic, ModelJoint, RobotModel } from '../src/types.js';
import { PibRobotView, registerPibRobotView } from '../src/element/PibRobotView.js';
import { fetchModel, loadLinkMeshes } from '../src/model/loadModel.js';
import { readNativeModel } from './fixtures/nativeModel.js';

// The element path is exercised without WebGL, meshes or a renderer: only the data path matters
// here, so the model fetch and the mesh loader are replaced by inert stand-ins and the scene
// bundle is injected directly. Nothing of this touches a real robot installation.
vi.mock('../src/model/loadModel.js', () => ({
  fetchModel: vi.fn(),
  loadLinkMeshes: vi.fn(),
  clearModelCache: vi.fn(),
  meshUrl: (_model: unknown, link: { mesh: string }) => link.mesh,
}));

// jsdom has neither observer; the element only uses them for resize and visibility plumbing.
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
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.01, 200);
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

/**
 * The native pib5s model in miniature: 44 joints, 26 of them driven (`dof_*` motors), 16 followers
 * the URDF marks with `<mimic>` (PIP 13/18 and DIP 8/18 on every finger) and 2 free thumb IP joints
 * that move with nothing. No meshes and no link geometry: the data path only needs names.
 */

const DRIVEN_KEYS = [
  'elbow_left',
  'elbow_right',
  'index_left_stretch',
  'index_right_stretch',
  'lower_arm_left_rotation',
  'lower_arm_right_rotation',
  'middle_left_stretch',
  'middle_right_stretch',
  'pinky_left_stretch',
  'pinky_right_stretch',
  'ring_left_stretch',
  'ring_right_stretch',
  'shoulder_horizontal_left',
  'shoulder_horizontal_right',
  'shoulder_vertical_left',
  'shoulder_vertical_right',
  'thumb_left_opposition',
  'thumb_left_stretch',
  'thumb_right_opposition',
  'thumb_right_stretch',
  'tilt_forward_motor',
  'turn_head_motor',
  'upper_arm_left_rotation',
  'upper_arm_right_rotation',
  'wrist_left',
  'wrist_right',
];

const FINGERS = ['index', 'middle', 'pinky', 'ring'];
const SIDES = ['left', 'right'];

const PIP_MULTIPLIER = 13 / 18;
const DIP_MULTIPLIER = 8 / 18;

function joint(name: string, mimic?: JointMimic): ModelJoint {
  return {
    name,
    type: 'revolute',
    parent: 'root',
    child: `link_${name}`,
    origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
    axis: [0, 0, 1],
    limit: { lower: 0, upper: 1.5708 },
    ...(mimic ? { mimic } : {}),
  };
}

function nativeModel(): RobotModel {
  const joints: ModelJoint[] = DRIVEN_KEYS.map((key) => joint(`dof_${key}`));
  for (const finger of FINGERS) {
    for (const side of SIDES) {
      const master = `dof_${finger}_${side}_stretch`;
      joints.push(
        joint(`${master}_pip`, { joint: master, multiplier: PIP_MULTIPLIER, offset: 0 }),
        joint(`${master}_dip`, { joint: master, multiplier: DIP_MULTIPLIER, offset: 0 }),
      );
    }
  }
  // The thumb IP has no linkage: it stays where it is unless something drives it.
  joints.push(joint('dof_thumb_left_stretch_ip'), joint('dof_thumb_right_stretch_ip'));

  const links = [
    { name: 'root', mesh: 'root.glb' },
    ...joints.map((j) => ({ name: j.child, mesh: `${j.child}.glb` })),
  ];
  return {
    build: 'synthetic',
    links,
    joints,
    stats: { links: links.length, joints: joints.length },
  };
}

/** The legacy motor mapping: one motor name per driven joint, no couplings. */
const legacyMapping: JointMappingDocument = {
  schemaVersion: 1,
  robotVariant: 'test',
  joints: [
    {
      urdfJoint: 'rotation_elbow',
      motor: 'elbow_right',
      class: 'driven',
      type: 'revolute',
      direction: -1,
      gearRatio: 1,
      zeroOffsetDeg: 0,
      limitsRad: [-1, 1],
      axisDot: -1,
      verifiedOnHardware: false,
    },
    {
      urdfJoint: 'turn_head',
      motor: 'turn_head_motor',
      class: 'driven',
      type: 'revolute',
      direction: 1,
      gearRatio: 2,
      zeroOffsetDeg: 0,
      limitsRad: [-1, 1],
      axisDot: 1,
      verifiedOnHardware: false,
    },
    {
      urdfJoint: 'index_finger_pip',
      motor: null,
      class: 'coupled',
      type: 'revolute',
      direction: null,
      gearRatio: 1,
      zeroOffsetDeg: 0,
      limitsRad: [0, 1],
      axisDot: 1,
      verifiedOnHardware: false,
      coupling: { follows: 'rotation_elbow', factor: 1 },
    },
  ],
};

const model = nativeModel();
const drivenNames = model.joints
  .filter((j) => DRIVEN_KEYS.some((key) => j.name === `dof_${key}`))
  .map((j) => j.name);

function jointSample(rad: number, stampMs = 100): JointStateSample {
  return {
    names: DRIVEN_KEYS.map((key) => `dof_${key}`),
    positions: DRIVEN_KEYS.map(() => rad),
    stampMs,
  };
}

describe('native model shape', () => {
  it('has 44 joints, 26 driven and 16 mimic', () => {
    expect(model.joints).toHaveLength(44);
    expect(drivenNames).toHaveLength(26);
    expect(model.joints.filter((j) => j.mimic)).toHaveLength(16);
    expect(model.joints.filter((j) => j.name.startsWith('dof_'))).toHaveLength(44);
  });

  it('leaves the two thumb IP joints free', () => {
    const free = model.joints.filter((j) => j.name.endsWith('_ip'));
    expect(free.map((j) => j.name)).toEqual([
      'dof_thumb_left_stretch_ip',
      'dof_thumb_right_stretch_ip',
    ]);
    expect(free.every((j) => j.mimic === undefined)).toBe(true);
  });
});

describe('applyMimic', () => {
  it('derives every follower from its master', () => {
    const values = { dof_index_left_stretch: 0.9 };
    const out = applyMimic(values, model);
    expect(out.dof_index_left_stretch_pip).toBeCloseTo(0.9 * PIP_MULTIPLIER, 12);
    expect(out.dof_index_left_stretch_dip).toBeCloseTo(0.9 * DIP_MULTIPLIER, 12);
  });

  it('applies the multiplier and the offset of a chained follower', () => {
    const chained: RobotModel = {
      links: [],
      joints: [
        joint('master'),
        joint('mid', { joint: 'master', multiplier: 2, offset: 0.1 }),
        joint('tip', { joint: 'mid', multiplier: 0.5, offset: -0.05 }),
      ],
    };
    const out = applyMimic({ master: 1 }, chained);
    expect(out.mid).toBeCloseTo(2.1, 12);
    expect(out.tip).toBeCloseTo(2.1 * 0.5 - 0.05, 12);
  });

  it('zeroes an unresolvable chain instead of inventing a value', () => {
    const broken: RobotModel = {
      links: [],
      joints: [joint('a', { joint: 'b', multiplier: 1, offset: 0 }), joint('b', { joint: 'a', multiplier: 1, offset: 0 })],
    };
    const out = applyMimic({}, broken);
    expect(out.a).toBe(0);
    expect(out.b).toBe(0);
  });

  it('returns the input unchanged for a model without mimic', () => {
    const plain: RobotModel = { links: [], joints: [joint('a'), joint('b')] };
    const values = { a: 1 };
    expect(applyMimic(values, plain)).toBe(values);
  });
});

describe('sampleToModelJoints with a native model', () => {
  it('takes 26 joint-named samples and resolves all driven and mimic joints', () => {
    const result = sampleToModelJoints(jointSample(0.1), null, null, model);
    expect(result.dropped).toBe(false);
    expect(result.unknown).toEqual([]);
    // 26 driven joints plus the 16 followers the model mimic derives.
    expect(Object.keys(result.values)).toHaveLength(42);

    for (const key of DRIVEN_KEYS) {
      expect(result.values[`dof_${key}`]).toBeCloseTo(0.1, 12);
    }
    for (const finger of FINGERS) {
      for (const side of SIDES) {
        const master = `dof_${finger}_${side}_stretch`;
        expect(result.values[`${master}_pip`]).toBeCloseTo(0.1 * PIP_MULTIPLIER, 12);
        expect(result.values[`${master}_dip`]).toBeCloseTo(0.1 * DIP_MULTIPLIER, 12);
      }
    }
    // Free thumb IP joints are not invented from nowhere.
    expect(result.values.dof_thumb_left_stretch_ip).toBeUndefined();
    expect(result.values.dof_thumb_right_stretch_ip).toBeUndefined();
  });

  it('works without a mapping at all', () => {
    const result = sampleToModelJoints(jointSample(0.25, 10), null, null, model);
    expect(result.values.dof_wrist_left).toBeCloseTo(0.25, 12);
    expect(result.values.dof_wrist_right).toBeCloseTo(0.25, 12);
  });

  it('keeps model radians untouched, independent of any motor conversion', () => {
    const sample: JointStateSample = { names: ['dof_wrist_left'], positions: [0.42], stampMs: 0 };
    const withMapping = sampleToModelJoints(sample, legacyMapping, null, model);
    expect(withMapping.values.dof_wrist_left).toBe(0.42);
    expect(withMapping.values.rotation_elbow).toBeUndefined();
  });

  it('reports a name that is neither a model joint nor a motor key', () => {
    const sample: JointStateSample = {
      names: ['dof_wrist_left', 'unknown_motor', 'dof_not_a_joint'],
      positions: [0.1, 0.2, 0.3],
      stampMs: 0,
    };
    const result = sampleToModelJoints(sample, legacyMapping, null, model);
    expect(result.unknown).toEqual(['unknown_motor', 'dof_not_a_joint']);
    expect(result.values.dof_wrist_left).toBe(0.1);
  });

  it('applies model mimic even when a mapping is present', () => {
    const coupledMapping: JointMappingDocument = structuredClone(legacyMapping);
    coupledMapping.joints.push({
      urdfJoint: 'dof_index_left_stretch_pip',
      motor: null,
      class: 'coupled',
      type: 'revolute',
      direction: null,
      gearRatio: 1,
      zeroOffsetDeg: 0,
      limitsRad: [0, 1],
      axisDot: 1,
      verifiedOnHardware: false,
      coupling: { follows: 'rotation_elbow', factor: 1 },
    });
    const sample: JointStateSample = {
      names: ['dof_index_left_stretch'],
      positions: [0.6],
      stampMs: 0,
    };
    const withModel = sampleToModelJoints(sample, coupledMapping, null, model);
    expect(withModel.values.dof_index_left_stretch_pip).toBeCloseTo(0.6 * PIP_MULTIPLIER, 12);

    // The same mapping on the legacy path: the motor drives the finger with the mapping's factor.
    const legacyOnly = sampleToModelJoints(
      { names: ['elbow_right'], positions: [0.6], stampMs: 0 },
      coupledMapping,
      null,
    );
    expect(legacyOnly.values.dof_index_left_stretch_pip).toBeCloseTo(-0.6, 12);
  });

  it('keeps the legacy motor path for a model without mimic', () => {
    const plain: RobotModel = {
      links: [],
      joints: [joint('rotation_elbow'), joint('turn_head'), joint('index_finger_pip')],
    };
    const sample: JointStateSample = {
      names: ['elbow_right', 'turn_head_motor'],
      positions: [0.2, 0.3],
      stampMs: 0,
    };
    const result = sampleToModelJoints(sample, legacyMapping, null, plain);
    expect(result.unknown).toEqual([]);
    expect(result.values.rotation_elbow).toBeCloseTo(-0.2, 12);
    expect(result.values.turn_head).toBeCloseTo(0.6, 12);
    // No model mimic here: the mapping coupling still fills the finger.
    expect(result.values.index_finger_pip).toBeCloseTo(-0.2, 12);
  });

  it('keeps the legacy behaviour exactly when the model is null', () => {
    const sample: JointStateSample = {
      names: ['elbow_right', 'nope'],
      positions: [0.2, 1],
      stampMs: 0,
    };
    const result = sampleToModelJoints(sample, legacyMapping, null, null);
    expect(result.unknown).toEqual(['nope']);
    expect(result.values.rotation_elbow).toBeCloseTo(-0.2, 12);
    expect(result.values.index_finger_pip).toBeCloseTo(-0.2, 12);
    expect(result.values.dof_wrist_left).toBeUndefined();
  });

  it('drops an out-of-order sample before resolving anything', () => {
    const result = sampleToModelJoints(jointSample(0.1, 50), null, 50, model);
    expect(result.dropped).toBe(true);
    expect(result.values).toEqual({});
  });
});

describe('resolveJointStateMap with a native model', () => {
  it('resolves joint-named keys and applies mimic', () => {
    const out = resolveJointStateMap({ dof_index_right_stretch: 0.36 }, null, model);
    expect(out.dof_index_right_stretch).toBe(0.36);
    expect(out.dof_index_right_stretch_pip).toBeCloseTo(0.36 * PIP_MULTIPLIER, 12);
    expect(out.dof_index_right_stretch_dip).toBeCloseTo(0.36 * DIP_MULTIPLIER, 12);
  });

  it('still converts motor keys through the mapping', () => {
    const out = resolveJointStateMap({ elbow_right: 0.25 }, legacyMapping, model);
    expect(out.rotation_elbow).toBeCloseTo(-0.25, 12);
    expect(out.dof_wrist_left).toBeUndefined();
  });

  it('keeps the legacy result without a model', () => {
    const out = resolveJointStateMap({ elbow_right: 0.25 }, legacyMapping, null);
    expect(out.rotation_elbow).toBeCloseTo(-0.25, 12);
    expect(out.index_finger_pip).toBeCloseTo(-0.25, 12);
  });
});

describe('applyModelOrMapping', () => {
  it('prefers model mimic over mapping coupling', () => {
    const values = { dof_index_left_stretch: 0.9 };
    const out = applyModelOrMapping(values, model, legacyMapping);
    expect(out.dof_index_left_stretch_pip).toBeCloseTo(0.9 * PIP_MULTIPLIER, 12);
    expect(out.index_finger_pip).toBeUndefined();
  });

  it('falls back to the mapping when the model has no mimic', () => {
    const plain: RobotModel = { links: [], joints: [joint('rotation_elbow')] };
    const out = applyModelOrMapping({ rotation_elbow: 0.5 }, plain, legacyMapping);
    expect(out.index_finger_pip).toBeCloseTo(0.5, 12);
  });

  it('passes the values through without model and mapping', () => {
    const values = { dof_wrist_left: 0.3 };
    expect(applyModelOrMapping(values, null, null)).toBe(values);
  });
});

describe('LiveJointInterpolator with a native model', () => {
  it('animates towards the mimic-resolved frame without a mapping', () => {
    const frames: Record<string, number>[] = [];
    const onUnknown = vi.fn();
    const interp = new LiveJointInterpolator((values) => frames.push(values), onUnknown);

    const { dropped, values } = interp.pushSample(jointSample(0.1), null, model);
    expect(dropped).toBe(false);
    expect(Object.keys(values)).toHaveLength(42);
    expect(onUnknown).not.toHaveBeenCalled();

    interp.dispose();
  });

  it('reports unknown names once and still animates the known ones', () => {
    const onUnknown = vi.fn();
    const interp = new LiveJointInterpolator(() => {}, onUnknown);
    interp.pushSample({ names: ['nope'], positions: [0], stampMs: 0 }, null, model);
    interp.pushSample({ names: ['nope'], positions: [0], stampMs: 50 }, null, model);
    expect(onUnknown).toHaveBeenCalledTimes(1);
    expect(onUnknown.mock.calls[0]![0]).toEqual(['nope']);
    interp.dispose();
  });
});

// --- element path: catalogue, missing mapping on a native model, model-aware samples ----------

function syntheticCatalogue(): Record<string, unknown> {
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
  followers.push(
    { urdfJoint: 'dof_thumb_left_stretch_ip', follows: null, multiplier: 0, ratio: '0', offset: 0 },
    { urdfJoint: 'dof_thumb_right_stretch_ip', follows: null, multiplier: 0, ratio: '0', offset: 0 },
  );
  return {
    schemaVersion: 1,
    variant: 'pib5advanced',
    joints: DRIVEN_KEYS.map((key) => ({
      key,
      urdfJoint: `dof_${key}`,
      type: 'revolute',
      limitsRad: [0, 1.5708],
      nominalDeg: [0, 90.00021],
      mimic: null,
    })),
    followers,
    stats: { links: 45, joints: 44, driven: 26, followers: 18 },
  };
}

/** A model without mimic: the legacy path, which needs the motor mapping. */
function legacyModel(): RobotModel {
  return {
    build: 'legacy',
    links: [
      { name: 'root', mesh: 'root.glb' },
      { name: 'arm', mesh: 'arm.glb' },
    ],
    joints: [joint('rotation_elbow'), joint('turn_head'), joint('index_finger_pip')],
  };
}

interface MountedViewer {
  el: PibRobotView;
  errors: string[];
  fetched: string[];
}

async function mountViewer(options: {
  model?: RobotModel;
  mapping?: JointMappingDocument | null;
  catalogue?: unknown;
  catalogueUrl?: string;
} = {}): Promise<MountedViewer> {
  const loaded = options.model ?? model;
  vi.mocked(fetchModel).mockResolvedValue(loaded);
  vi.mocked(loadLinkMeshes).mockImplementation(async (m) => {
    const linkNodes = new Map<string, THREE.Object3D>();
    for (const link of m.links) {
      const node = new THREE.Group();
      node.name = link.name;
      linkNodes.set(link.name, node);
    }
    return { linkNodes, partsOf: new Map(m.links.map((l) => [l.name, [l.name]])) };
  });

  const fetched: string[] = [];
  const mapping = options.mapping ?? null;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    fetched.push(url);
    if (url.endsWith('mapping.json')) {
      if (!mapping) return new Response(null, { status: 404, statusText: 'Not Found' });
      return new Response(JSON.stringify(mapping), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (options.catalogueUrl && url.includes(options.catalogueUrl)) {
      return new Response(JSON.stringify(options.catalogue ?? syntheticCatalogue()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // manifest.json: absent on a plain static host.
    return new Response(null, { status: 404, statusText: 'Not Found' });
  }) as unknown as typeof fetch;

  const el = new PibRobotView();
  if (options.catalogueUrl) el.catalogueUrl = options.catalogueUrl;
  const errors: string[] = [];
  el.addEventListener('error', (e) => {
    errors.push((e as CustomEvent<{ message: string }>).detail.message);
  });
  await (el as unknown as { load: () => Promise<void> }).load();
  return { el, errors, fetched };
}

describe('PibRobotView on a native model', () => {
  const originalFetch = globalThis.fetch;
  beforeAll(() => {
    registerPibRobotView();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.mocked(fetchModel).mockReset();
    vi.mocked(loadLinkMeshes).mockReset();
  });

  it('curls all three links immediately via slider or API, even without a catalogue', async () => {
    const { el } = await mountViewer({ model: readNativeModel('edu') });
    const name = 'dof_index_left_stretch';
    const root = el.shadowRoot!;
    const input = root.querySelector<HTMLInputElement>('[data-joint="' + name + '"] input')!;
    const viewer = el as unknown as { motionByJoint: Map<string, { motion: THREE.Object3D }> };
    const tip = viewer.motionByJoint.get(name + '_dip')!.motion;
    try {
      expect(root.querySelectorAll('#joints input')).toHaveLength(26);
      input.value = '90';
      input.dispatchEvent(new Event('input'));
      expect(el.jointStates[name + '_pip']).toBeCloseTo(Math.PI / 2);
      expect(tip.rotation.x).toBeCloseTo(-Math.PI / 2);
      el.setJoint(name, Math.PI / 4);
      expect(tip.rotation.x).toBeCloseTo(-24.150018 * Math.PI / 180, 6);
      el.resetPose();
      expect(tip.rotation.x).toBeCloseTo(0, 9);
    } finally {
      el.dispose();
    }
  });

  it('sends only the MCP, keeps its tip with the slider and restores feedback on stop', async () => {
    const { el } = await mountViewer({ model: readNativeModel('5s'), catalogueUrl: './catalogue.json' });
    const name = 'dof_thumb_right_stretch';
    const commands: Record<string, number>[] = [];
    el.addEventListener('commandrequest', (e) => commands.push((e as CustomEvent).detail.values));
    el.jointLimits = Object.fromEntries(el.catalogue!.joints.map((j) => [j.urdfJoint, { min: 0, max: 1.5708 }]));
    el.mode = 'command';
    const input = el.shadowRoot!.querySelector<HTMLInputElement>('[data-joint="' + name + '"] input')!;
    vi.useFakeTimers();
    try {
      el.setJointStates({ [name]: 0 });
      input.value = '90';
      input.dispatchEvent(new Event('input'));
      vi.advanceTimersByTime(1);
      expect(commands).toEqual([{ [name]: Math.PI / 2 }]);
      el.setJointStateSample({ names: [name], positions: [Math.PI / 4], stampMs: 0 });
      vi.advanceTimersByTime(150);
      expect(el.jointStates[name + '_ip']).toBeCloseTo(Math.PI / 2, 8);
      el.stop();
      expect(el.jointStates[name + '_ip']).toBeCloseTo(36.964244 * Math.PI / 180, 6);
      expect(commands).toHaveLength(1);
    } finally {
      el.dispose();
      vi.useRealTimers();
    }
  });

  it('updates just the finger in a saved pose and restores its chain when an edit is cancelled', async () => {
    const { el } = await mountViewer({ model: readNativeModel('edu'), catalogueUrl: './catalogue.json' });
    const driver = 'dof_index_right_stretch';
    const other = 'dof_ring_left_stretch';
    const viewer = el as unknown as { applyNativePose: (name: string) => Promise<void> };
    try {
      el.setJointStates({ [driver]: 0, [other]: Math.PI / 2 });
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
        joints: [{ key: 'index_right_stretch', rad: Math.PI / 4 }],
      }))) as unknown as typeof fetch;
      await viewer.applyNativePose('Grip');
      const saved = el.jointStates;
      expect(saved[driver + '_dip']).toBeCloseTo(24.150018 * Math.PI / 180, 6);
      expect(saved[other + '_dip']).toBeCloseTo(Math.PI / 2);

      el.jointLimits = Object.fromEntries(el.catalogue!.joints.map((j) => [j.urdfJoint, { min: 0, max: 1.5708 }]));
      el.mode = 'command';
      el.setJointStates({ [driver]: Math.PI / 4, [other]: Math.PI / 2 });
      const input = el.shadowRoot!.querySelector<HTMLInputElement>('[data-joint="' + driver + '"] input')!;
      input.value = '90';
      input.dispatchEvent(new Event('input'));
      expect(el.jointStates[driver + '_dip']).toBeCloseTo(Math.PI / 2);
      el.cancelPending();
      expect(el.jointStates).toEqual(saved);
    } finally {
      el.dispose();
    }
  });

  it('loads without a mapping and does not report a mapping error', async () => {
    const { el, errors } = await mountViewer();
    expect(errors).toEqual([]);
    expect(el.model?.joints).toHaveLength(44);
    const internal = el as unknown as { _mapping: unknown; _mappingValidation: unknown };
    expect(internal._mapping).toBeNull();
    expect(internal._mappingValidation).toBeNull();
    expect(el.modelConsistency).toEqual({ ok: true, reason: null });
    el.dispose();
  });

  it('replaces the robot on reload and releases the previous screen and LED textures', async () => {
    const { el, errors } = await mountViewer();
    const viewer = el as unknown as {
      load: () => Promise<void>;
      sceneBundle: { modelRoot: THREE.Group };
    };
    const { modelRoot } = viewer.sceneBundle;
    const previous = modelRoot.children[0]!;
    const screen = new THREE.Texture();
    const leds = new THREE.Texture();
    const stopEyes = vi.spyOn(screen, 'dispose');
    const releaseLeds = vi.spyOn(leds, 'dispose');
    const material = new THREE.MeshStandardMaterial({ map: screen, emissiveMap: leds });
    previous.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    try {
      await viewer.load();
      await viewer.load();
      expect(errors).toEqual([]);
      expect(modelRoot.children).toHaveLength(1);
      expect(previous.parent).toBeNull();
      expect(stopEyes).toHaveBeenCalledTimes(1);
      expect(releaseLeds).toHaveBeenCalledTimes(1);
    } finally {
      el.dispose();
    }
  });

  it('still reports a missing mapping for a legacy model', async () => {
    const { el, errors } = await mountViewer({ model: legacyModel() });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('mapping');
    el.dispose();
  });

  it('takes a catalogue-url, loads it and exposes it', async () => {
    const { el, fetched } = await mountViewer({ catalogueUrl: './joints/pib5s.catalogue.json' });
    expect(fetched.some((url) => url.includes('pib5s.catalogue.json'))).toBe(true);
    expect(el.catalogueUrl).toBe('./joints/pib5s.catalogue.json');
    expect(el.catalogue?.joints).toHaveLength(26);
    expect(el.catalogue?.followers).toHaveLength(18);
    el.dispose();
  });

  it('keeps the viewer usable when the catalogue is broken', async () => {
    const { el, errors } = await mountViewer({
      catalogueUrl: './joints/pib5s.catalogue.json',
      catalogue: { joints: [], followers: [] },
    });
    expect(el.catalogue).toBeNull();
    // A catalogue problem is a warning, not a load error: the model still drives the followers.
    expect(errors).toEqual([]);
    expect(el.model?.joints).toHaveLength(44);
    el.dispose();
  });

  it('applies model mimic to a joint-named sample without a mapping', async () => {
    vi.useFakeTimers();
    try {
      const { el } = await mountViewer();
      el.setJointStateSample(jointSample(0.1, 0));
      vi.advanceTimersByTime(500);
      const states = el.jointStates;
      expect(states.dof_index_left_stretch).toBeCloseTo(0.1, 6);
      expect(states.dof_index_left_stretch_pip).toBeCloseTo(0.1 * PIP_MULTIPLIER, 6);
      expect(states.dof_index_left_stretch_dip).toBeCloseTo(0.1 * DIP_MULTIPLIER, 6);
      expect(states.dof_thumb_left_stretch_ip).toBeUndefined();
      el.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves joint-named states through the model in setJointStates', async () => {
    const { el } = await mountViewer();
    el.setJointStates({ dof_index_right_stretch: 0.36 });
    const states = el.jointStates;
    expect(states.dof_index_right_stretch).toBeCloseTo(0.36, 12);
    expect(states.dof_index_right_stretch_pip).toBeCloseTo(0.36 * PIP_MULTIPLIER, 12);
    expect(states.dof_index_right_stretch_dip).toBeCloseTo(0.36 * DIP_MULTIPLIER, 12);
    el.dispose();
  });

  it('keeps the legacy motor keys in setJointStates on the legacy path', async () => {
    // The legacy mapping does not describe the legacy fixture model, so validation is noisy by
    // design here; the assertion is about the conversion, not the console.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { el } = await mountViewer({ model: legacyModel(), mapping: legacyMapping });
      const internal = el as unknown as { _mapping: JointMappingDocument | null };
      expect(internal._mapping).not.toBeNull();
      el.setJointStates({ elbow_right: 0.25 });
      expect(el.jointStates.rotation_elbow).toBeCloseTo(-0.25, 12);
      // No model mimic here: the mapping coupling still fills the finger.
      expect(el.jointStates.index_finger_pip).toBeCloseTo(-0.25, 12);
      el.dispose();
    } finally {
      quiet.mockRestore();
    }
  });

  it('prefers model mimic over the mapping coupling when both are present', async () => {
    const { el } = await mountViewer();
    const internal = el as unknown as { _mapping: JointMappingDocument | null };
    internal._mapping = structuredClone(legacyMapping);
    el.setJointStates({ elbow_right: 0.25 });
    expect(el.jointStates.rotation_elbow).toBeCloseTo(-0.25, 12);
    // The model owns the followers; the mapping's coupling must not add a second opinion.
    expect(el.jointStates.index_finger_pip).toBeUndefined();
    el.dispose();
  });
});
