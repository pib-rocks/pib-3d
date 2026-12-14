import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import * as THREE from 'three';
import { buildJointPanel } from '../src/joints/panel.js';
import { catalogueByUrdf, type JointCatalogue } from '../src/joints/catalogue.js';
import { SHADOW_HTML, SHADOW_STYLES } from '../src/element/template.js';
import { PibRobotView, registerPibRobotView } from '../src/element/PibRobotView.js';
import { fetchModel, loadLinkMeshes } from '../src/model/loadModel.js';
import type { JointMimic, ModelJoint, MotionEntry, RobotModel } from '../src/types.js';

/**
 * The native pib5s model in miniature: 26 driven `dof_*` joints, 16 followers the linkage forces
 * along and the 2 free thumb IP joints - 44 joints, no motor mapping and no meshes. The catalogue
 * names the driven joints the way the generated file does.
 */

const PIP_MULTIPLIER = 13 / 18;
const DIP_MULTIPLIER = 8 / 18;

/** Driven joints with the CAD limits the catalogue carries, in radians. */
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

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Parent link of every driven joint; the arms hang off the palm, the fingers off their stretch. */
function parentOfDriven(key: string): string {
  const side = /_(left|right)_/.exec(key)?.[1] ?? (/_(left|right)$/.exec(key)?.[1] ?? 'left');
  if (key === 'turn_head_motor') return 'root';
  if (key === 'tilt_forward_motor') return 'head_yaw_link';
  if (key.startsWith('shoulder_vertical')) return 'body';
  if (key.startsWith('shoulder_horizontal')) return 'shoulder_vertical_link_' + side;
  if (key.startsWith('upper_arm')) return 'shoulder_horizontal_link_' + side;
  if (key.startsWith('elbow')) return 'upper_arm_link_' + side;
  if (key.startsWith('lower_arm')) return 'elbow_link_' + side;
  if (key.startsWith('wrist')) return 'lower_arm_link_' + side;
  return `d01_${side[0]}_palm_${side}`;
}

function childOfDriven(key: string): string {
  const side = /_(left|right)_/.exec(key)?.[1] ?? (/_(left|right)$/.exec(key)?.[1] ?? 'left');
  if (key === 'turn_head_motor') return 'head_yaw_link';
  if (key === 'tilt_forward_motor') return 'a81_motor_shaft';
  if (key.startsWith('shoulder_vertical')) return 'shoulder_vertical_link_' + side;
  if (key.startsWith('shoulder_horizontal')) return 'shoulder_horizontal_link_' + side;
  if (key.startsWith('upper_arm')) return 'upper_arm_link_' + side;
  if (key.startsWith('elbow')) return 'elbow_link_' + side;
  if (key.startsWith('lower_arm')) return 'lower_arm_link_' + side;
  if (key.startsWith('wrist')) return `d01_${side[0]}_palm_${side}`;
  return `${key}_link`;
}

function originOf(name: string): number[] {
  // Only the chain starts carry an offset: the three drag handles must not sit on top of another.
  if (name === 'dof_turn_head_motor') return [0, 1.0, 0];
  if (name === 'dof_tilt_forward_motor') return [0, 0.2, 0];
  if (name === 'dof_shoulder_vertical_left') return [-0.25, 0.8, 0];
  if (name === 'dof_shoulder_vertical_right') return [0.25, 0.8, 0];
  return [0, 0, 0];
}

function joint(
  name: string,
  parent: string,
  child: string,
  limit: { lower: number; upper: number },
): ModelJoint {
  return {
    name,
    type: 'revolute',
    parent,
    child,
    origin: { xyz: originOf(name), rpy: [0, 0, 0] },
    axis: [0, 0, 1],
    limit,
  };
}

function nativeModel(): RobotModel {
  const joints: ModelJoint[] = [];
  for (const { key, limitsRad } of DRIVEN) {
    const name = `dof_${key}`;
    joints.push(
      joint(name, parentOfDriven(key), childOfDriven(key), {
        lower: limitsRad[0],
        upper: limitsRad[1],
      }),
    );
  }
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
  // The thumb IP has no linkage: it stays where it is unless something drives it.
  for (const side of SIDES) {
    const name = `dof_thumb_${side}_stretch_ip`;
    joints.push(joint(name, `dof_thumb_${side}_stretch_link`, `${name}_link`, { lower: 0, upper: 1.5708 }));
  }

  const linkNames = new Set<string>(['root', 'body', 'head_yaw_link', 'a81_motor_shaft']);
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

function nativeCatalogue(): JointCatalogue {
  const followers: JointCatalogue['followers'] = [];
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
      nominalDeg: [toDeg(limitsRad[0]), toDeg(limitsRad[1])],
      mimic: null,
    })),
    followers,
    stats: { links: 45, joints: 44, driven: DRIVEN.length, followers: followers.length },
  };
}

const model = nativeModel();
const catalogueMap = catalogueByUrdf(nativeCatalogue());

function mountPanel(
  options: {
    mode?: 'preview' | 'read' | 'command';
    labelsByMotor?: Record<string, string>;
    jointLimits?: Record<string, { min: number; max: number }>;
  } = {},
) {
  const host = document.createElement('div');
  host.attachShadow({ mode: 'open' }).innerHTML =
    `<style>${SHADOW_STYLES}</style>${SHADOW_HTML}`;
  const root = host.shadowRoot!;
  const parentOf = new Map(model.joints.map((j) => [j.child, j.parent]));
  const motions: MotionEntry[] = model.joints.map((j) => ({
    joint: j,
    motion: new THREE.Object3D(),
    axis: new THREE.Vector3(...j.axis),
  }));
  const panel = buildJointPanel({
    root,
    model,
    parentOf,
    motions,
    mappingByJoint: new Map(),
    catalogueByUrdf: catalogueMap,
    jointLimits: options.jointLimits ?? null,
    labelsByMotor: options.labelsByMotor,
    onJointChange: () => {},
    onRequestRender: () => {},
  });
  const mode = options.mode ?? 'preview';
  panel.applyMode(mode, mode);
  return { root, panel };
}

function groupHeadings(root: ShadowRoot): string[] {
  return [...root.querySelectorAll('#joints h2')].map((h) => h.textContent ?? '');
}

describe('synthetic native fixture', () => {
  it('has the shape of the native model: 44 joints, 26 driven, 16 mimic, 2 free', () => {
    expect(model.joints).toHaveLength(44);
    expect(model.joints.filter((j) => j.name.startsWith('dof_'))).toHaveLength(44);
    expect(model.joints.filter((j) => j.mimic)).toHaveLength(16);
    expect(model.joints.filter((j) => !j.mimic && !DRIVEN.some((d) => `dof_${d.key}` === j.name))).toHaveLength(2);
    expect(catalogueMap.size).toBe(26);
  });
});

describe('joint panel on a native model', () => {
  it('renders one row per catalogue joint and none for a follower', () => {
    const { root } = mountPanel();
    const rows = [...root.querySelectorAll('.j')];
    expect(rows.length).toBe(26);
    expect(rows.map((row) => (row as HTMLElement).dataset.jointClass)).toEqual(
      Array.from({ length: 26 }, () => 'driven'),
    );
    for (const name of [
      'dof_index_left_stretch_pip',
      'dof_index_left_stretch_dip',
      'dof_thumb_right_stretch_ip',
    ]) {
      expect(root.querySelector(`[data-joint="${name}"]`)).toBeNull();
    }
  });

  it('offers exactly 26 sliders, one per driven joint', () => {
    const { root } = mountPanel();
    expect(root.querySelectorAll('#joints input').length).toBe(26);
  });

  it('labels, groups and orders the rows by the catalogue key', () => {
    const { root } = mountPanel();
    expect(groupHeadings(root)).toEqual([
      'Kopf · 2',
      'Linker Arm · 6',
      'Rechter Arm · 6',
      'Linke Hand · 6',
      'Rechte Hand · 6',
    ]);
    const headRow = root.querySelector('[data-joint="dof_turn_head_motor"]');
    expect(headRow?.querySelector('.name')?.textContent).toBe('Turn Head Motor');
    const names = [...root.querySelectorAll('#joints .j .name')].map((n) => n.textContent);
    expect(names).toContain('Upper Arm Left Rotation');
    expect(names).toContain('Index Left Stretch');
  });

  it('orders the arm region anatomically instead of in CAD order', () => {
    const { root } = mountPanel();
    const labels: string[] = [];
    let region = '';
    for (const node of [...root.querySelector('#joints')!.children]) {
      if (node.tagName === 'H2') region = node.textContent ?? '';
      else if (region.startsWith('Linker Arm') && (node as HTMLElement).dataset.joint) {
        labels.push(node.querySelector('.name')?.textContent ?? '');
      }
    }
    expect(labels).toEqual([
      'Shoulder Vertical Left',
      'Shoulder Horizontal Left',
      'Upper Arm Left Rotation',
      'Elbow Left',
      'Lower Arm Left Rotation',
      'Wrist Left',
    ]);
  });

  it('starts every slider on the natural range of its joint', () => {
    const { root } = mountPanel();
    const wrist = root.querySelector('[data-joint="dof_wrist_left"] input') as HTMLInputElement;
    expect(wrist.min).toBe('-30');
    expect(wrist.max).toBe('30');
    const elbow = root.querySelector('[data-joint="dof_elbow_left"] input') as HTMLInputElement;
    expect(elbow.min).toBe('0');
    expect(elbow.max).toBe('135');
  });

  it('intersects the natural range with the operational joint limit', () => {
    const { panel } = mountPanel();
    expect(panel.getInput('dof_wrist_left')!.max).toBe('30');

    panel.applyJointLimits({ dof_wrist_left: { min: -0.261799, max: 0.174533 } });
    const row = panel.getInput('dof_wrist_left')!;
    expect(row.min).toBe('-15');
    expect(row.max).toBe('10');
  });

  it('narrows a one-sided joint inside its own range', () => {
    const { panel } = mountPanel({ jointLimits: { dof_elbow_left: { min: 0.349066, max: 1.5708 } } });
    const input = panel.getInput('dof_elbow_left')!;
    // Natural 0..135°, operational 20..90°: the slider offers the overlap only.
    expect(input.min).toBe('20');
    expect(input.max).toBe('90');
  });

  it('ignores an inverted or empty intersection and keeps the natural range', () => {
    const { panel } = mountPanel({
      jointLimits: {
        dof_wrist_left: { min: 0.5, max: -0.5 },
        dof_elbow_left: { min: 2.0, max: 2.0 },
      },
    });
    expect(panel.getInput('dof_wrist_left')!.min).toBe('-30');
    expect(panel.getInput('dof_wrist_left')!.max).toBe('30');
    expect(panel.getInput('dof_elbow_left')!.min).toBe('0');
    expect(panel.getInput('dof_elbow_left')!.max).toBe('135');
  });

  it('ignores a limit that lies entirely outside the natural range', () => {
    const { panel } = mountPanel({
      jointLimits: { dof_wrist_right: { min: 1.0, max: 2.0 } },
    });
    const input = panel.getInput('dof_wrist_right')!;
    expect(input.min).toBe('-30');
    expect(input.max).toBe('30');
  });

  it('takes a host label that is keyed by the catalogue key', () => {
    const { root } = mountPanel({ labelsByMotor: { turn_head_motor: 'Head Rotation' } });
    const row = root.querySelector('[data-joint="dof_turn_head_motor"]');
    expect(row?.querySelector('.name')?.textContent).toBe('Head Rotation');
  });

  it('applies a label set after the build by catalogue key', () => {
    const { root, panel } = mountPanel();
    panel.applyLabels({ wrist_right: 'Right Wrist' });
    const row = root.querySelector('[data-joint="dof_wrist_right"]');
    expect(row?.querySelector('.name')?.textContent).toBe('Right Wrist');
  });

  it('renders telemetry that is keyed by the catalogue key', () => {
    const { root, panel } = mountPanel();
    panel.setJointTelemetry({ wrist_left: { currentMa: 290, temperatureC: 66 } });
    const row = root.querySelector('[data-joint="dof_wrist_left"]');
    expect(row?.querySelector('.curr')?.textContent).toBe('290 mA');
    expect(row?.querySelector('.temp')?.textContent).toBe('66 °C');
    expect(row?.querySelector('.temp')?.classList.contains('amber')).toBe(true);
    expect(root.querySelector('#joints')?.classList.contains('has-temp-col')).toBe(true);
  });

  it('enables native rows in preview, locks them in read and gates command mode on joint limits', () => {
    const preview = mountPanel({ mode: 'preview' });
    const previewInputs = [...preview.root.querySelectorAll('#joints input')] as HTMLInputElement[];
    expect(previewInputs.filter((i) => i.disabled).length).toBe(0);

    // Read mode is a display lock for every model, native or mapped.
    const read = mountPanel({ mode: 'read' });
    const readInputs = [...read.root.querySelectorAll('#joints input')] as HTMLInputElement[];
    expect(readInputs.filter((i) => i.disabled).length).toBe(26);

    // Without limits there is nothing safe to command: the row stays disabled and says why.
    const command = mountPanel({ mode: 'command' });
    const commandInputs = [
      ...command.root.querySelectorAll('#joints input'),
    ] as HTMLInputElement[];
    expect(commandInputs.filter((i) => i.disabled).length).toBe(26);
    expect(commandInputs[0]!.title).toBe('Keine Gelenkgrenzen — nicht befehlbar');

    // With the operational range from /joints the native rows are commandable without a mapping.
    const limits = Object.fromEntries(
      DRIVEN.map(({ key, limitsRad }) => [`dof_${key}`, { min: limitsRad[0], max: limitsRad[1] }]),
    );
    const nativeCommand = mountPanel({ mode: 'command', jointLimits: limits });
    const nativeInputs = [
      ...nativeCommand.root.querySelectorAll('#joints input'),
    ] as HTMLInputElement[];
    expect(nativeInputs.filter((i) => i.disabled).length).toBe(0);

    // Not commanded, but the joint is still shown at its measured value.
    const row = command.root.querySelector('[data-joint="dof_wrist_left"]');
    expect(row?.querySelector('.val')?.textContent).toBe('0°');
  });
});

// --- element path: the head handle and the palm handles on a native model ----------------------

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

const VIEW_WIDTH = 949;
const VIEW_HEIGHT = 475;

vi.mock('../src/scene/createScene.js', () => ({
  createScene: (_canvas: HTMLCanvasElement, width: number, height: number) => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, width / height || 1, 0.01, 200);
    camera.position.set(0, 1, 2);
    camera.lookAt(0, 0.8, 0);
    camera.updateMatrixWorld(true);
    const controls = Object.assign(new EventTarget(), {
      target: new THREE.Vector3(),
      update: () => {},
      dispose: () => {},
      enabled: true,
      autoRotate: false,
    });
    const domElement = document.createElement('canvas');
    domElement.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: VIEW_WIDTH,
        height: VIEW_HEIGHT,
        right: VIEW_WIDTH,
        bottom: VIEW_HEIGHT,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const renderer = Object.assign(new EventTarget(), {
      setSize: () => {},
      setPixelRatio: () => {},
      render: () => {},
      dispose: () => {},
      domElement,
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

interface MountedViewer {
  el: PibRobotView;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  dom: HTMLElement;
  ikRequests: { url: string; body: unknown }[];
}

async function mountNativeViewer(): Promise<MountedViewer> {
  vi.mocked(fetchModel).mockResolvedValue(model);
  vi.mocked(loadLinkMeshes).mockImplementation(async (m) => {
    const linkNodes = new Map<string, THREE.Object3D>();
    for (const link of m.links) {
      const node = new THREE.Group();
      node.name = link.name;
      if (link.name === 'root') {
        // One tiny stand-in mesh keeps the bounding box finite: the frame seating measures it.
        node.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1)));
      }
      linkNodes.set(link.name, node);
    }
    return { linkNodes, partsOf: new Map(m.links.map((l) => [l.name, [l.name]])) };
  });

  const ikRequests: { url: string; body: unknown }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
    if (url.includes('/kinematics/inverse')) {
      ikRequests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(
        JSON.stringify({
          jointNames: ['shoulder_vertical_right', 'wrist_right'],
          jointsRad: [0.1, 0.2],
          reach: { ok: true, distanceMm: 0, blockedBy: null },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(null, { status: 404, statusText: 'Not Found' });
  }) as unknown as typeof fetch;

  const el = new PibRobotView();
  el.catalogueUrl = './joints/pib5s.catalogue.json';
  el.ikUrl = '/api/kinematics/inverse';
  // A native model loads without a mapping, and says so once; the load itself is what matters here.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await (el as unknown as { load: () => Promise<void> }).load();
  } finally {
    warn.mockRestore();
  }
  const bundle = (el as unknown as {
    sceneBundle: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer };
  }).sceneBundle;
  return {
    el,
    scene: bundle.scene,
    camera: bundle.camera,
    dom: bundle.renderer.domElement,
    ikRequests,
  };
}

function handleScreenPoint(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  name: string,
): { x: number; y: number } {
  const mesh = scene.children.find((child) => child.name === name) as THREE.Mesh;
  const screen = mesh.getWorldPosition(new THREE.Vector3()).project(camera);
  return {
    x: ((screen.x + 1) / 2) * VIEW_WIDTH,
    y: ((1 - screen.y) / 2) * VIEW_HEIGHT,
  };
}

function fire(dom: HTMLElement, type: string, pointerId: number, clientX: number, clientY: number): void {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  dom.dispatchEvent(event);
}

describe('PibRobotView drag handles on a native model', () => {
  const originalFetch = globalThis.fetch;
  beforeAll(() => {
    registerPibRobotView();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.mocked(fetchModel).mockReset();
    vi.mocked(loadLinkMeshes).mockReset();
  });

  it('places the head handle on the native head link without a mapping', async () => {
    const { el, scene } = await mountNativeViewer();
    const names = scene.children.map((child) => child.name).filter(Boolean);
    expect(names).toContain('ik-handle:head');
    expect(names).toContain('ik-handle:left');
    expect(names).toContain('ik-handle:right');
    // The panel is native, not the 44-row fallback.
    expect(el.shadowRoot!.querySelectorAll('#joints .j').length).toBe(26);
    el.dispose();
  });

  it('drags the native head joints and sends no inverse kinematics request', async () => {
    const { el, scene, camera, dom, ikRequests } = await mountNativeViewer();
    const point = handleScreenPoint(scene, camera, 'ik-handle:head');

    fire(dom, 'pointerdown', 7, point.x, point.y);
    fire(dom, 'pointermove', 7, point.x + 40, point.y + 20);

    const states = el.jointStates;
    expect(states.dof_turn_head_motor).toBeCloseTo(0.4, 5);
    expect(states.dof_tilt_forward_motor).toBeCloseTo(-0.2, 5);
    expect(ikRequests).toHaveLength(0);
    el.dispose();
  });

  it('maps palm drag answers onto native dof_* joints and sends a 6-DOF seed without a mapping', async () => {
    const { el, scene, camera, dom, ikRequests } = await mountNativeViewer();
    const point = handleScreenPoint(scene, camera, 'ik-handle:right');

    fire(dom, 'pointerdown', 8, point.x, point.y);
    fire(dom, 'pointermove', 8, point.x + 20, point.y);
    await vi.waitFor(() => expect(Object.keys(el.jointStates).length).toBeGreaterThan(0));

    expect(ikRequests[0]!.body).toMatchObject({
      side: 'right',
      seedRad: [0, 0, 0, 0, 0, 0],
    });
    expect(el.jointStates).toMatchObject({
      dof_shoulder_vertical_right: expect.any(Number),
      dof_wrist_right: expect.any(Number),
    });
    expect(el.jointStates.dof_shoulder_vertical_right).toBeCloseTo(0.1, 4);
    // First apply uses dt=0.12s at 60 deg/s (~0.12566 rad max delta from 0 seed).
    expect(el.jointStates.dof_wrist_right).toBeCloseTo((60 * Math.PI * 0.12) / 180, 4);
    el.dispose();
  });

  it('narrows the native sliders through the jointLimits property', async () => {
    const { el } = await mountNativeViewer();
    const input = () =>
      el.shadowRoot!.querySelector('[data-joint="dof_wrist_left"] input') as HTMLInputElement;
    expect(input().min).toBe('-30');

    el.jointLimits = { dof_wrist_left: { min: -0.261799, max: 0.174533 } };
    expect(input().min).toBe('-15');
    expect(input().max).toBe('10');
    expect(el.jointLimits).toEqual({ dof_wrist_left: { min: -0.261799, max: 0.174533 } });

    el.jointLimits = null;
    expect(input().min).toBe('-30');
    expect(input().max).toBe('30');
    el.dispose();
  });
});
