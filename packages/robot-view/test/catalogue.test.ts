import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  CATALOGUE_DRIVEN_COUNT,
  CATALOGUE_FOLLOWER_COUNT,
  catalogueByKey,
  catalogueByUrdf,
  loadCatalogue,
  parseCatalogue,
} from '../src/joints/catalogue.js';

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

function drivenJoint(key: string): Record<string, unknown> {
  return {
    key,
    urdfJoint: `dof_${key}`,
    type: 'revolute',
    limitsRad: [0, 1.5708],
    nominalDeg: [0, 90.00021],
    mimic: null,
  };
}

function fingerFollowers(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const finger of FINGERS) {
    for (const side of SIDES) {
      const master = `${finger}_${side}_stretch`;
      out.push({
        urdfJoint: `dof_${master}_pip`,
        follows: `dof_${master}`,
        multiplier: 13 / 18,
        ratio: '13/18',
        offset: 0,
      });
      out.push({
        urdfJoint: `dof_${master}_dip`,
        follows: `dof_${master}`,
        multiplier: 8 / 18,
        ratio: '8/18',
        offset: 0,
      });
    }
  }
  return out;
}

/** The shape of the generated catalogue: 26 driven joints, 18 followers, 16 of them driven. */
function validCatalogue(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    variant: 'pib5advanced',
    source: { urdf: 'pib_5s.urdf', sha256: '0'.repeat(64) },
    joints: DRIVEN_KEYS.map(drivenJoint),
    followers: [
      ...fingerFollowers(),
      { urdfJoint: 'dof_thumb_left_stretch_ip', follows: null, multiplier: 0, ratio: '0', offset: 0 },
      {
        urdfJoint: 'dof_thumb_right_stretch_ip',
        follows: null,
        multiplier: 0,
        ratio: '0',
        offset: 0,
      },
    ],
    stats: { links: 45, joints: 44, driven: 26, followers: 18 },
  };
}

function parseError(value: unknown): string {
  try {
    parseCatalogue(value);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error('parseCatalogue did not throw');
}

describe('parseCatalogue', () => {
  it('accepts the 26 driven / 18 follower shape', () => {
    const doc = validCatalogue();
    const catalogue = parseCatalogue(doc);
    expect(catalogue.joints).toHaveLength(CATALOGUE_DRIVEN_COUNT);
    expect(catalogue.followers).toHaveLength(CATALOGUE_FOLLOWER_COUNT);
    expect(catalogue.joints).toHaveLength(26);
    expect(catalogue.followers).toHaveLength(18);
    expect(catalogue.variant).toBe('pib5advanced');
    expect(catalogue.stats).toEqual({ links: 45, joints: 44, driven: 26, followers: 18 });
    expect(catalogue.joints[0]).toMatchObject({
      key: 'elbow_left',
      urdfJoint: 'dof_elbow_left',
      limitsRad: [0, 1.5708],
    });
  });

  it('keeps a null limitsRad and a free follower', () => {
    const doc = validCatalogue();
    (doc.joints as Record<string, unknown>[])[0]!.limitsRad = null;
    const catalogue = parseCatalogue(doc);
    expect(catalogue.joints[0]!.limitsRad).toBeNull();
    const free = catalogue.followers.find((f) => f.urdfJoint === 'dof_thumb_left_stretch_ip');
    expect(free?.follows).toBeNull();
    expect(free?.multiplier).toBe(0);
  });

  it('rejects 25 driven joints and names the count', () => {
    const doc = validCatalogue();
    doc.joints = (doc.joints as Record<string, unknown>[]).slice(1);
    expect(parseError(doc)).toBe('catalogue: expected 26 driven joints, found 25');
  });

  it('rejects 27 driven joints and names the count', () => {
    const doc = validCatalogue();
    (doc.joints as Record<string, unknown>[]).push(drivenJoint('wrist_extra'));
    expect(parseError(doc)).toBe('catalogue: expected 26 driven joints, found 27');
  });

  it('rejects 17 followers and names the count', () => {
    const doc = validCatalogue();
    doc.followers = (doc.followers as Record<string, unknown>[]).slice(1);
    expect(parseError(doc)).toBe('catalogue: expected 18 followers, found 17');
  });

  it('rejects 19 followers and names the count', () => {
    const doc = validCatalogue();
    (doc.followers as Record<string, unknown>[]).push({
      urdfJoint: 'dof_extra_follower',
      follows: 'dof_index_left_stretch',
      multiplier: 0.5,
      ratio: '1/2',
      offset: 0,
    });
    expect(parseError(doc)).toBe('catalogue: expected 18 followers, found 19');
  });

  it('rejects a duplicate urdfJoint and names it', () => {
    const doc = validCatalogue();
    (doc.joints as Record<string, unknown>[])[1] = drivenJoint('elbow_left');
    expect(parseError(doc)).toContain('duplicate');
    expect(parseError(doc)).toContain('dof_elbow_left');
  });

  it('rejects a duplicate key and names it', () => {
    const doc = validCatalogue();
    (doc.joints as Record<string, unknown>[])[1]!.key = 'elbow_left';
    expect(parseError(doc)).toContain('duplicate key "elbow_left"');
  });

  it('rejects a follower with an unknown master and names both joints', () => {
    const doc = validCatalogue();
    (doc.followers as Record<string, unknown>[])[0]!.follows = 'dof_no_such_master';
    const message = parseError(doc);
    expect(message).toContain('dof_index_left_stretch_pip');
    expect(message).toContain('dof_no_such_master');
  });

  it('rejects a follower listed as driven', () => {
    const doc = validCatalogue();
    (doc.followers as Record<string, unknown>[])[0]!.urdfJoint = 'dof_elbow_left';
    expect(parseError(doc)).toContain('dof_elbow_left');
  });

  it('rejects a duplicate follower', () => {
    const doc = validCatalogue();
    const followers = doc.followers as Record<string, unknown>[];
    followers[1] = { ...followers[0]! };
    expect(parseError(doc)).toContain('duplicate follower');
  });

  it('rejects a non-object document', () => {
    expect(parseError([])).toContain('expected an object');
    expect(parseError(null)).toBe('catalogue: expected an object');
  });
});

describe('catalogue maps', () => {
  it('indexes the driven joints by urdfJoint and by key', () => {
    const catalogue = parseCatalogue(validCatalogue());
    const byUrdf = catalogueByUrdf(catalogue);
    const byKey = catalogueByKey(catalogue);
    expect(byUrdf.size).toBe(26);
    expect(byKey.size).toBe(26);
    expect(byUrdf.get('dof_wrist_right')?.key).toBe('wrist_right');
    expect(byKey.get('wrist_right')?.urdfJoint).toBe('dof_wrist_right');
    expect(byKey.has('dof_wrist_right')).toBe(false);
  });
});

describe('loadCatalogue', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockFetch(impl: () => Promise<unknown>): void {
    globalThis.fetch = vi.fn(impl) as unknown as typeof fetch;
  }

  it('loads and parses a catalogue', async () => {
    mockFetch(async () => ({ ok: true, json: async () => validCatalogue() }));
    const { catalogue, error } = await loadCatalogue('./catalogue.json');
    expect(error).toBeNull();
    expect(catalogue?.joints).toHaveLength(26);
  });

  it('reports an HTTP failure without throwing', async () => {
    mockFetch(async () => ({ ok: false, status: 404, statusText: 'Not Found' }));
    const { catalogue, error } = await loadCatalogue('./catalogue.json');
    expect(catalogue).toBeNull();
    expect(error).toContain('404');
  });

  it('reports a structural error without throwing', async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ joints: [], followers: [] }) }));
    const { catalogue, error } = await loadCatalogue('./catalogue.json');
    expect(catalogue).toBeNull();
    expect(error).toContain('expected 26 driven joints, found 0');
  });

  it('reports a rejected request without throwing', async () => {
    mockFetch(async () => {
      throw new Error('offline');
    });
    const { catalogue, error } = await loadCatalogue('./catalogue.json');
    expect(catalogue).toBeNull();
    expect(error).toContain('offline');
  });
});
