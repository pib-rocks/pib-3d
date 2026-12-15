import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { PibRobotView, registerPibRobotView } from '../src/element/PibRobotView.js';
import {
  buildCommandFromPending,
  buildNativeCommandFromPending,
  CommandSendScheduler,
  motorLimitsProvided,
  validateDrivenValue,
} from '../src/joints/commandPath.js';
import { buildJointPanel } from '../src/joints/panel.js';
import { catalogueByUrdf, type JointCatalogue } from '../src/joints/catalogue.js';
import type { JointMappingEntry } from '../src/joints/mapping.js';
import type {
  JointLimitMap,
  MotionEntry,
  MotorLimitMap,
  RobotModel,
} from '../src/types.js';

const elbowEntry: JointMappingEntry = {
  urdfJoint: 'rotation_elbow',
  motor: 'elbow_right',
  class: 'driven',
  type: 'revolute',
  direction: 1,
  gearRatio: 1,
  zeroOffsetDeg: 0,
  limitsRad: [-1.5, 1.5],
  axisDot: 1,
  verifiedOnHardware: true,
};

const verifiedMapping = {
  schemaVersion: 1,
  robotVariant: 'test',
  joints: [elbowEntry],
};

const elbowLimits: MotorLimitMap = {
  elbow_right: { minDeg: -45, maxDeg: 90 },
};

function verifiedFixtureMapping() {
  return {
    schemaVersion: 1,
    robotVariant: 'pib5advanced',
    joints: [
      {
        ...elbowEntry,
        verifiedOnHardware: true,
      },
    ],
  };
}

describe('motorLimitsProvided', () => {
  it('requires limits for every driven motor', () => {
    expect(motorLimitsProvided(verifiedMapping, {})).toBe(false);
    expect(motorLimitsProvided(verifiedMapping, elbowLimits)).toBe(true);
  });
});

describe('validateDrivenValue', () => {
  it('refuses values outside database limits with limit in message', () => {
    const rad = (100 * Math.PI) / 180;
    const err = validateDrivenValue(elbowEntry, rad, elbowLimits);
    expect(err).toMatch(/90/);
    expect(err).toMatch(/elbow_right/);
  });
});

describe('buildCommandFromPending', () => {
  it('builds motors map in centideg', () => {
    const rad = Math.PI / 4;
    const built = buildCommandFromPending(
      { rotation_elbow: rad },
      verifiedMapping,
      elbowLimits,
      'ui',
      () => 'id-1',
    );
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.command.payload.commandId).toBe('id-1');
      expect(built.command.payload.motors.elbow_right).toBeCloseTo(4500, 0);
    }
  });

  it('refuses out-of-limit pending without building payload', () => {
    const rad = (100 * Math.PI) / 180;
    const built = buildCommandFromPending(
      { rotation_elbow: rad },
      verifiedMapping,
      elbowLimits,
      'ui',
      () => 'id-1',
    );
    expect(built.ok).toBe(false);
  });
});

describe('buildNativeCommandFromPending', () => {
  const nativeLimits = { dof_elbow_right: { min: -0.7, max: 0.7 } };

  it('sends joint radians and no motor values', () => {
    const built = buildNativeCommandFromPending(
      { dof_elbow_right: 0.4 },
      nativeLimits,
      'ui',
      () => 'native-1',
    );
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.command.payload.native).toBe(true);
      expect(built.command.payload.values).toEqual({ dof_elbow_right: 0.4 });
      expect(built.command.payload.motors).toEqual({});
      expect(built.command.joints).toEqual(['dof_elbow_right']);
    }
  });

  it('refuses a joint without limits or outside them', () => {
    expect(
      buildNativeCommandFromPending({ dof_other: 0 }, nativeLimits, 'ui', () => 'x').ok,
    ).toBe(false);
    expect(
      buildNativeCommandFromPending({ dof_elbow_right: 0.9 }, nativeLimits, 'ui', () => 'x').ok,
    ).toBe(false);
  });
});

describe('CommandSendScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces two flush requests before the timer fires', () => {
    const flushes: string[] = [];
    const sched = new CommandSendScheduler(120, (source) => flushes.push(source));
    sched.requestFlush('ui');
    sched.requestFlush('api');
    expect(flushes).toEqual([]);
    vi.advanceTimersByTime(0);
    expect(flushes).toEqual(['api']);
  });
});

describe('PibRobotView command lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registerPibRobotView();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function mountWithMapping() {
    const el = new PibRobotView();
    const internal = el as unknown as {
      _mapping: typeof verifiedFixtureMapping;
      _mappingValidation: { ok: boolean; errors: string[]; warnings: string[] };
      _effectiveMode: 'command';
      _mode: 'command';
      _motorLimits: MotorLimitMap;
      _pendingJoints: Record<string, number>;
      _acceptedJoints: Record<string, number>;
      _actualJoints: Record<string, number>;
      _jointStates: Record<string, number>;
      motionByJoint: Map<
        string,
        { joint: { name: string; type: string; axis: number[] }; motion: THREE.Object3D; axis: THREE.Vector3 }
      >;
      panel: {
        setJointPending: ReturnType<typeof vi.fn>;
        setJointMessage: ReturnType<typeof vi.fn>;
        clearAllPending: ReturnType<typeof vi.fn>;
        setJointUi: ReturnType<typeof vi.fn>;
        applyMotorLimits: ReturnType<typeof vi.fn>;
      } | null;
      syncCommandedPanel: () => void;
      onDemand: { requestRender: () => void; dispose: () => void } | null;
    };
    internal._mapping = verifiedFixtureMapping();
    internal._mappingValidation = { ok: true, errors: [], warnings: [] };
    internal._mode = 'command';
    internal._effectiveMode = 'command';
    internal._motorLimits = { ...elbowLimits };
    internal._actualJoints = { rotation_elbow: 0 };
    internal._acceptedJoints = { rotation_elbow: 0 };
    internal._jointStates = { rotation_elbow: 0 };
    const motion = new THREE.Object3D();
    internal.motionByJoint = new Map([
      [
        'rotation_elbow',
        {
          joint: {
            name: 'rotation_elbow',
            type: 'revolute',
            axis: [0, 0, 1],
          },
          motion,
          axis: new THREE.Vector3(0, 0, 1),
        },
      ],
    ]);
    internal.panel = {
      setJointPending: vi.fn(),
      setJointMessage: vi.fn(),
      clearAllPending: vi.fn(),
      setJointUi: vi.fn(),
      applyMotorLimits: vi.fn(),
    };
    internal.syncCommandedPanel = vi.fn();
    internal.onDemand = { requestRender: vi.fn(), dispose: vi.fn() };
    return el;
  }

  it('commands straight from the slider drag, without an approval step', () => {
    const el = mountWithMapping();
    const values: Array<Record<string, number>> = [];
    el.addEventListener('commandrequest', (e) => {
      values.push((e as CustomEvent<{ values: Record<string, number> }>).detail.values);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.2,
    );
    vi.advanceTimersByTime(0);
    expect(values).toHaveLength(1);
    expect(values[0]!.rotation_elbow).toBeCloseTo(0.2, 9);
  });

  it('takes a named pose from the backend and commands it', async () => {
    const el = mountWithMapping();
    (el as unknown as { _posesUrl: string })._posesUrl = '/api/pose';
    const values: Array<Record<string, number>> = [];
    el.addEventListener('commandrequest', (e) => {
      values.push((e as CustomEvent<{ values: Record<string, number> }>).detail.values);
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ motorPositions: [{ motorName: 'elbow_right', position: 3000 }] }),
    }));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await (el as unknown as { applyNamedPose: (name: string) => Promise<void> }).applyNamedPose(
        'Calibration',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    vi.advanceTimersByTime(0);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/pose/by-name/Calibration',
      expect.anything(),
    );
    expect(values).toHaveLength(1);
    expect(values[0]!.rotation_elbow).toBeCloseTo((30 * Math.PI) / 180, 6);
  });

  // --- native poses: a model without a mapping answers in model joint radians ----------------

  const NATIVE_MODEL: RobotModel = {
    build: 'native-pose-test',
    links: [
      { name: 'base', mesh: 'base.glb' },
      { name: 'upper', mesh: 'upper.glb' },
      { name: 'fore', mesh: 'fore.glb' },
      { name: 'hand', mesh: 'hand.glb' },
    ],
    joints: [
      {
        name: 'dof_elbow_right',
        type: 'revolute',
        parent: 'upper',
        child: 'fore',
        origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
        axis: [0, 0, 1],
        limit: { lower: -1.5, upper: 1.5 },
      },
      {
        name: 'dof_elbow_right_follower',
        type: 'revolute',
        parent: 'fore',
        child: 'hand',
        origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
        axis: [0, 0, 1],
        limit: { lower: -0.75, upper: 0.75 },
        mimic: { joint: 'dof_elbow_right', multiplier: 0.5, offset: 0 },
      },
    ],
  };

  const NATIVE_CATALOGUE: JointCatalogue = {
    schemaVersion: 1,
    variant: 'test',
    joints: [
      {
        key: 'elbow_right',
        urdfJoint: 'dof_elbow_right',
        type: 'revolute',
        limitsRad: [-1.5, 1.5],
        nominalDeg: [-85.94, 85.94],
        mimic: null,
      },
    ],
    followers: [
      {
        urdfJoint: 'dof_elbow_right_follower',
        follows: 'dof_elbow_right',
        multiplier: 0.5,
        ratio: '1/2',
        offset: 0,
      },
    ],
  };

  const NATIVE_LIMITS: JointLimitMap = { dof_elbow_right: { min: -1.5, max: 1.5 } };

  /**
   * A native element with a real panel: the Soll marker only exists if the panel built the row, so
   * a mocked handle would prove nothing about what the user sees.
   */
  function mountNative() {
    const el = new PibRobotView();
    const motions = NATIVE_MODEL.joints.map((joint) => ({
      joint,
      motion: new THREE.Object3D(),
      axis: new THREE.Vector3(...joint.axis),
    }));
    const internal = el as unknown as {
      _model: RobotModel;
      _catalogue: JointCatalogue;
      _mapping: null;
      _modelConsistency: { ok: boolean; reason: string | null };
      _mode: 'command';
      _effectiveMode: 'command';
      _jointLimits: JointLimitMap | null;
      _posesUrl: string;
      _jointStates: Record<string, number>;
      _actualJoints: Record<string, number>;
      _acceptedJoints: Record<string, number>;
      _pendingJoints: Record<string, number>;
      _uiOwned: Set<string>;
      motionByJoint: Map<string, (typeof motions)[number]>;
      panel: { setJointUi: (j: string, v: number) => void } | null;
      onDemand: { requestRender: () => void; dispose: () => void } | null;
      applyNamedPose: (name: string, poseId?: string) => Promise<void>;
    };
    internal._model = NATIVE_MODEL;
    internal._catalogue = NATIVE_CATALOGUE;
    internal._mapping = null;
    internal._modelConsistency = { ok: true, reason: null };
    internal._mode = 'command';
    internal._effectiveMode = 'command';
    internal._jointLimits = { ...NATIVE_LIMITS };
    internal._posesUrl = '/api/pose';
    internal._jointStates = { dof_elbow_right: 0 };
    internal._actualJoints = { dof_elbow_right: 0 };
    internal._acceptedJoints = { dof_elbow_right: 0 };
    internal._pendingJoints = {};
    internal.motionByJoint = new Map(motions.map((m) => [m.joint.name, m]));
    internal.onDemand = { requestRender: vi.fn(), dispose: vi.fn() };
    internal.panel = buildJointPanel({
      root: el.shadowRoot!,
      model: NATIVE_MODEL,
      parentOf: new Map(NATIVE_MODEL.joints.map((j) => [j.child, j.parent])),
      motions,
      mappingByJoint: new Map(),
      catalogueByUrdf: catalogueByUrdf(NATIVE_CATALOGUE),
      jointLimits: internal._jointLimits,
      onJointChange: () => {},
      onRequestRender: () => {},
    });
    return { el, internal };
  }

  function poseFetch(body: unknown, ok = true) {
    return vi.fn(async () => ({ ok, json: async () => body }));
  }

  async function withFetch<T>(
    mock: ReturnType<typeof poseFetch>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock as unknown as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  it('takes a native pose by name from /by-name/<name>/joints and commands its joint radians', async () => {
    const { el, internal } = mountNative();
    const requests: Array<{ values: Record<string, number>; motors: Record<string, number>; native?: boolean }> = [];
    el.addEventListener('commandrequest', (e) => {
      requests.push((e as CustomEvent<(typeof requests)[number]>).detail);
    });
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 0.4 }] });

    await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));
    vi.advanceTimersByTime(0);

    // The slash in the pose name stays a path segment: nothing is escaped that a router needs.
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/pose/by-name/Startup/Resting/joints');
    expect(internal._jointStates.dof_elbow_right).toBeCloseTo(0.4, 9);
    // The follower comes from the model mimic, not from the pose payload.
    expect(internal._jointStates.dof_elbow_right_follower).toBeCloseTo(0.2, 9);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.native).toBe(true);
    expect(requests[0]!.motors).toEqual({});
    expect(requests[0]!.values.dof_elbow_right).toBeCloseTo(0.4, 9);
    el.dispose();
  });

  it('takes a native pose by poseId from /<poseId>/joints', async () => {
    const { el, internal } = mountNative();
    const fetchMock = poseFetch({
      joints: [
        { key: 'elbow_right', rad: 0.25 },
        { urdfJoint: 'dof_elbow_right', rad: 0.35 },
      ],
    });

    await withFetch(fetchMock, () => internal.applyNamedPose('Greeting', 'pose-42'));

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/pose/pose-42/joints');
    // The later entry for the same joint wins; a key resolves through the catalogue.
    expect(internal._jointStates.dof_elbow_right).toBeCloseTo(0.35, 9);
    expect(internal._jointStates.dof_elbow_right_follower).toBeCloseTo(0.175, 9);
    el.dispose();
  });

  it('leaves a native pose joint unowned, so live samples still move it', async () => {
    const { el, internal } = mountNative();
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 0.4 }] });
    await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));

    // A pose is a measurement the hardware has to follow: the row must not be locked to it.
    expect(internal._uiOwned.has('dof_elbow_right')).toBe(false);

    el.setJointStateSample({
      names: ['dof_elbow_right'],
      positions: [0.9],
      stampMs: 1000,
    });
    vi.advanceTimersByTime(500);
    expect(el.jointStates.dof_elbow_right).toBeCloseTo(0.9, 6);
    el.dispose();
  });

  it('shows the Soll marker on the native row once the pose is acknowledged', async () => {
    const { el, internal } = mountNative();
    let commandId = '';
    el.addEventListener('commandrequest', (e) => {
      commandId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
    });
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 0.4 }] });
    await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));
    // The pose is queued on the send scheduler; the flush is what names the command.
    vi.advanceTimersByTime(0);
    expect(commandId).not.toBe('');

    const marker = el.shadowRoot!.querySelector(
      '[data-joint="dof_elbow_right"] .track .mark.soll',
    ) as HTMLElement;
    expect(marker).not.toBeNull();
    expect(marker.classList.contains('on')).toBe(false);

    el.confirmCommand(commandId);
    expect(marker.classList.contains('on')).toBe(true);
    expect(marker.style.left).not.toBe('');
    el.dispose();
  });

  it('approves a native pending command without a mapping', () => {
    const { el, internal } = mountNative();
    const requests: Array<{ native?: boolean; values: Record<string, number> }> = [];
    el.addEventListener('commandrequest', (e) => {
      requests.push((e as CustomEvent<(typeof requests)[number]>).detail);
    });
    internal._pendingJoints = { dof_elbow_right: 0.3 };

    el.approve('api');
    vi.advanceTimersByTime(0);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.native).toBe(true);
    expect(requests[0]!.values.dof_elbow_right).toBeCloseTo(0.3, 9);
    el.dispose();
  });

  it('clamps a pose value a hair outside the joint limit and warns', async () => {
    const { el, internal } = mountNative();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const requests: Array<{ values: Record<string, number> }> = [];
    el.addEventListener('commandrequest', (e) => {
      requests.push((e as CustomEvent<(typeof requests)[number]>).detail);
    });
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 1.5005 }] });
    let warned: string[] = [];
    try {
      await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));
      vi.advanceTimersByTime(0);
      warned = warn.mock.calls.map((call) => String(call[0]));
    } finally {
      warn.mockRestore();
    }

    expect(internal._jointStates.dof_elbow_right).toBeCloseTo(1.5, 6);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.values.dof_elbow_right).toBeCloseTo(1.5, 6);
    expect(warned.some((line) => line.includes('dof_elbow_right'))).toBe(true);
    el.dispose();
  });

  it('refuses a pose outside the joint limit and commands nothing', async () => {
    const { el, internal } = mountNative();
    const requests: unknown[] = [];
    el.addEventListener('commandrequest', (e) => requests.push(e));
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 1.6 }] });

    await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));
    vi.advanceTimersByTime(0);

    expect(requests).toHaveLength(0);
    expect(internal._jointStates.dof_elbow_right).toBe(0);
    expect(internal._pendingJoints).toEqual({});
    const notice = el.shadowRoot!.querySelector('#pose-status') as HTMLElement;
    expect(notice.classList.contains('on')).toBe(true);
    expect(notice.textContent).toContain('dof_elbow_right');
    el.dispose();
  });

  it('refuses a pose for a joint without limits before moving any joint', async () => {
    const { el, internal } = mountNative();
    internal._jointLimits = null;
    const fetchMock = poseFetch({ joints: [{ key: 'elbow_right', rad: 0.4 }] });

    await withFetch(fetchMock, () => internal.applyNamedPose('Startup/Resting'));

    expect(internal._jointStates.dof_elbow_right).toBe(0);
    const notice = el.shadowRoot!.querySelector('#pose-status') as HTMLElement;
    expect(notice.classList.contains('on')).toBe(true);
    expect(notice.textContent).toContain('Gelenkgrenzen');
    el.dispose();
  });

  it('reports an unreachable native pose in #pose-status, not in the IK line', async () => {
    const { el, internal } = mountNative();
    const fetchMock = poseFetch({}, false);

    await withFetch(fetchMock, () => internal.applyNamedPose('Nope'));

    const notice = el.shadowRoot!.querySelector('#pose-status') as HTMLElement;
    expect(notice.classList.contains('on')).toBe(true);
    expect(notice.textContent).toContain('Nope');
    const ik = el.shadowRoot!.querySelector('#ik-status') as HTMLElement;
    expect(ik.hidden).toBe(true);
    el.dispose();
  });

  it('coalesces a fast drag into one command with the latest value', () => {
    const el = mountWithMapping();
    const values: Array<Record<string, number>> = [];
    el.addEventListener('commandrequest', (e) => {
      values.push((e as CustomEvent<{ values: Record<string, number> }>).detail.values);
    });
    const drag = (v: number) =>
      (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
        'rotation_elbow',
        v,
      );
    drag(0.1);
    drag(0.2);
    drag(0.3);
    vi.advanceTimersByTime(0);
    expect(values).toHaveLength(1);
    expect(values[0]!.rotation_elbow).toBeCloseTo(0.3, 9);
  });

  it('approve emits exactly one commandrequest with unique commandId', () => {
    const el = mountWithMapping();
    const ids: string[] = [];
    el.addEventListener('commandrequest', (e) => {
      const ev = e as CustomEvent<{ commandId: string }>;
      ids.push(ev.detail.commandId);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.3,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('preventDefault leads to commandrejected and revert', () => {
    const el = mountWithMapping();
    const rejected: string[] = [];
    el.addEventListener('commandrejected', (e) => {
      rejected.push((e as CustomEvent<{ reason: string }>).detail.reason);
    });
    el.addEventListener('commandrequest', (e) => e.preventDefault());
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.3,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    expect(rejected.length).toBe(1);
    expect((el as unknown as { _jointStates: Record<string, number> })._jointStates.rotation_elbow).toBe(
      0,
    );
  });

  it('two approvals inside minCommandIntervalMs produce one command with latest values', () => {
    const el = mountWithMapping();
    el.minCommandIntervalMs = 120;
    const payloads: Array<Record<string, number>> = [];
    el.addEventListener('commandrequest', (e) => {
      payloads.push((e as CustomEvent<{ values: Record<string, number> }>).detail.values);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.2,
    );
    el.approve('ui');
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.5,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]!.rotation_elbow).toBeCloseTo(0.5, 5);
  });

  it('stop clears pending and emits estop; further approve sends nothing', () => {
    const el = mountWithMapping();
    const commands: unknown[] = [];
    const estops: unknown[] = [];
    el.addEventListener('commandrequest', (e) => commands.push(e));
    el.addEventListener('estop', (e) => estops.push(e));
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.4,
    );
    el.stop('ui');
    expect(estops).toHaveLength(1);
    el.approve('ui');
    vi.advanceTimersByTime(200);
    expect(commands).toHaveLength(0);
  });

  it('refuses command mode without limits via guardReason', () => {
    const el = new PibRobotView();
    const internal = el as unknown as {
      _mapping: typeof verifiedFixtureMapping;
      _mappingValidation: { ok: boolean; errors: string[]; warnings: string[] };
      _mode: 'command';
      _motorLimits: MotorLimitMap;
      updateModeUi: () => void;
    };
    internal._mapping = verifiedFixtureMapping();
    internal._mappingValidation = { ok: true, errors: [], warnings: [] };
    internal._mode = 'command';
    internal._motorLimits = {};
    internal.updateModeUi();
    expect(el.effectiveMode).toBe('preview');
    expect(el.guardReason).toBe('limits not provided');
  });

  it('assigns unique commandIds across successive approvals', () => {
    const el = mountWithMapping();
    el.minCommandIntervalMs = 0;
    const ids = new Set<string>();
    let lastId = '';
    el.addEventListener('commandrequest', (e) => {
      lastId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
      ids.add(lastId);
    });
    for (const v of [0.1, 0.2]) {
      (el as unknown as { handleUiJointChange: (j: string, n: number) => void }).handleUiJointChange(
        'rotation_elbow',
        v,
      );
      el.approve('ui');
      vi.advanceTimersByTime(0);
      el.confirmCommand(lastId);
    }
    expect(ids.size).toBe(2);
  });

  it('confirmCommand accepts in-flight command and emits commandaccepted', () => {
    const el = mountWithMapping();
    let commandId = '';
    el.addEventListener('commandrequest', (e) => {
      commandId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
    });
    const accepted: string[] = [];
    el.addEventListener('commandaccepted', (e) => {
      accepted.push((e as CustomEvent<{ commandId: string }>).detail.commandId);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.35,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    el.confirmCommand(commandId);
    expect(accepted).toEqual([commandId]);
    expect(el.commandedStates.rotation_elbow).toBeCloseTo(0.35, 5);
    const internal = el as unknown as {
      _pendingJoints: Record<string, number>;
      _acceptedJoints: Record<string, number>;
    };
    expect(Object.keys(internal._pendingJoints)).toHaveLength(0);
    expect(internal._acceptedJoints.rotation_elbow).toBeCloseTo(0.35, 5);
  });

  it('rejectCommand keeps the value the user set and reports the reason', () => {
    const el = mountWithMapping();
    let commandId = '';
    el.addEventListener('commandrequest', (e) => {
      commandId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
    });
    const reasons: string[] = [];
    el.addEventListener('commandrejected', (e) => {
      reasons.push((e as CustomEvent<{ reason: string }>).detail.reason);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.4,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    el.rejectCommand(commandId, 'hardware fault');
    expect(reasons).toEqual(['hardware fault']);
    // The slider is master: a refused command must not snap it back to the measured position.
    expect(
      (el as unknown as { _jointStates: Record<string, number> })._jointStates.rotation_elbow,
    ).toBeCloseTo(0.4, 9);
  });

  it('auto-rejects after ackTimeoutMs with no acknowledgement', () => {
    const el = mountWithMapping();
    el.ackTimeoutMs = 3000;
    let commandId = '';
    el.addEventListener('commandrequest', (e) => {
      commandId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
    });
    const reasons: string[] = [];
    el.addEventListener('commandrejected', (e) => {
      reasons.push((e as CustomEvent<{ reason: string }>).detail.reason);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.25,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(3000);
    expect(reasons).toEqual(['no acknowledgement']);
    expect(
      (el as unknown as { _jointStates: Record<string, number> })._jointStates.rotation_elbow,
    ).toBeCloseTo(0.25, 9);
    expect(commandId).toBeTruthy();
  });

  it('second approve while in flight does not emit another commandrequest', () => {
    const el = mountWithMapping();
    const commands: unknown[] = [];
    el.addEventListener('commandrequest', (e) => commands.push(e));
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.2,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.6,
    );
    el.approve('ui');
    vi.advanceTimersByTime(500);
    expect(commands).toHaveLength(1);
  });

  it('confirmCommand ignores unknown commandId', () => {
    const el = mountWithMapping();
    expect(() => el.confirmCommand('not-a-real-id')).not.toThrow();
    el.addEventListener('commandrequest', (e) => {
      const id = (e as CustomEvent<{ commandId: string }>).detail.commandId;
      expect(() => el.confirmCommand('wrong')).not.toThrow();
      el.confirmCommand(id);
    });
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.15,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
  });

  it('stop during in-flight drops command; late confirm is ignored', () => {
    const el = mountWithMapping();
    let commandId = '';
    el.addEventListener('commandrequest', (e) => {
      commandId = (e as CustomEvent<{ commandId: string }>).detail.commandId;
    });
    const accepted: unknown[] = [];
    el.addEventListener('commandaccepted', (e) => accepted.push(e));
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.45,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    el.stop('ui');
    el.confirmCommand(commandId);
    expect(accepted).toHaveLength(0);
  });

  it('dispose clears ack timer so timeout does not fire', () => {
    const el = mountWithMapping();
    el.ackTimeoutMs = 5000;
    el.addEventListener('commandrequest', () => {});
    const rejected: unknown[] = [];
    el.addEventListener('commandrejected', (e) => rejected.push(e));
    (el as unknown as { handleUiJointChange: (j: string, v: number) => void }).handleUiJointChange(
      'rotation_elbow',
      0.3,
    );
    el.approve('ui');
    vi.advanceTimersByTime(0);
    el.dispose();
    vi.advanceTimersByTime(10000);
    expect(rejected).toHaveLength(0);
  });
});
