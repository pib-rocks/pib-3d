/**
 * The joint catalogue is the driven authority of the native model: one entry per `dof_*` joint the
 * robot can drive, plus the followers the linkage forces along with them. The viewer reads it next
 * to the model so it no longer depends on the legacy motor mapping to know which joints exist.
 */

export interface CatalogueJoint {
  key: string;
  urdfJoint: string;
  type: string;
  limitsRad: [number, number] | null;
  nominalDeg: [number, number] | null;
  mimic: unknown | null;
}

export interface CatalogueFollower {
  urdfJoint: string;
  follows: string | null;
  multiplier: number;
  ratio: string;
  offset: number;
}

export interface JointCatalogue {
  schemaVersion: number;
  variant: string;
  joints: CatalogueJoint[];
  followers: CatalogueFollower[];
  stats?: { links?: number; joints?: number; driven?: number; followers?: number };
}

/** Driven joints the native pib5s model exposes. */
export const CATALOGUE_DRIVEN_COUNT = 26;
/** Followers the native pib5s linkage moves along with the driven joints. */
export const CATALOGUE_FOLLOWER_COUNT = 18;

export interface LoadCatalogueResult {
  catalogue: JointCatalogue | null;
  error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pair(value: unknown): [number, number] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [a, b] = value;
  if (typeof a !== 'number' || typeof b !== 'number') return null;
  return [a, b];
}

function fail(message: string): never {
  throw new Error(`catalogue: ${message}`);
}

function parseJoint(value: unknown, index: number): CatalogueJoint {
  if (!isRecord(value)) fail(`joint #${index} is not an object`);
  const key = value.key;
  const urdfJoint = value.urdfJoint;
  if (typeof key !== 'string' || !key) fail(`joint #${index} has no key`);
  if (typeof urdfJoint !== 'string' || !urdfJoint) {
    fail(`joint "${key}" has no urdfJoint`);
  }
  return {
    key,
    urdfJoint,
    type: typeof value.type === 'string' ? value.type : 'revolute',
    limitsRad: pair(value.limitsRad),
    nominalDeg: pair(value.nominalDeg),
    mimic: value.mimic ?? null,
  };
}

function parseFollower(value: unknown, index: number): CatalogueFollower {
  if (!isRecord(value)) fail(`follower #${index} is not an object`);
  const urdfJoint = value.urdfJoint;
  if (typeof urdfJoint !== 'string' || !urdfJoint) fail(`follower #${index} has no urdfJoint`);
  const follows = value.follows;
  if (follows != null && typeof follows !== 'string') {
    fail(`follower "${urdfJoint}" has a non-string follows`);
  }
  const multiplier = value.multiplier;
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier)) {
    fail(`follower "${urdfJoint}" has no numeric multiplier`);
  }
  const offset = value.offset;
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    fail(`follower "${urdfJoint}" has no numeric offset`);
  }
  return {
    urdfJoint,
    follows: follows ?? null,
    multiplier,
    ratio: typeof value.ratio === 'string' ? value.ratio : String(multiplier),
    offset,
  };
}

/**
 * Validate a catalogue document. Throws on the first structural problem and always names the
 * offender (joint key, URDF name or follower), so a broken catalogue fails the load loudly instead
 * of leaving fingers at zero.
 */
export function parseCatalogue(value: unknown): JointCatalogue {
  if (Array.isArray(value)) fail('expected an object, found an array');
  if (!isRecord(value)) fail('expected an object');
  if (!Array.isArray(value.joints)) fail('missing joints array');
  if (!Array.isArray(value.followers)) fail('missing followers array');

  const joints = value.joints.map((entry, i) => parseJoint(entry, i));
  const followers = value.followers.map((entry, i) => parseFollower(entry, i));

  if (value.schemaVersion != null && typeof value.schemaVersion !== 'number') {
    fail(`schemaVersion must be a number, found ${typeof value.schemaVersion}`);
  }

  if (joints.length !== CATALOGUE_DRIVEN_COUNT) {
    fail(`expected ${CATALOGUE_DRIVEN_COUNT} driven joints, found ${joints.length}`);
  }
  if (followers.length !== CATALOGUE_FOLLOWER_COUNT) {
    fail(`expected ${CATALOGUE_FOLLOWER_COUNT} followers, found ${followers.length}`);
  }

  const byUrdf = new Map<string, CatalogueJoint>();
  const byKey = new Map<string, CatalogueJoint>();
  for (const joint of joints) {
    const dupUrdf = byUrdf.get(joint.urdfJoint);
    if (dupUrdf) fail(`duplicate urdfJoint "${joint.urdfJoint}"`);
    const dupKey = byKey.get(joint.key);
    if (dupKey) fail(`duplicate key "${joint.key}"`);
    byUrdf.set(joint.urdfJoint, joint);
    byKey.set(joint.key, joint);
  }

  const followerNames = new Set<string>();
  for (const follower of followers) {
    if (followerNames.has(follower.urdfJoint)) {
      fail(`duplicate follower "${follower.urdfJoint}"`);
    }
    followerNames.add(follower.urdfJoint);
    if (byUrdf.has(follower.urdfJoint)) {
      fail(`follower "${follower.urdfJoint}" is also listed as a driven joint`);
    }
    if (follower.follows != null && !byUrdf.has(follower.follows)) {
      fail(`follower "${follower.urdfJoint}" follows unknown master "${follower.follows}"`);
    }
  }

  const stats = isRecord(value.stats) ? (value.stats as JointCatalogue['stats']) : undefined;
  return {
    schemaVersion: typeof value.schemaVersion === 'number' ? value.schemaVersion : 1,
    variant: typeof value.variant === 'string' ? value.variant : '',
    joints,
    followers,
    ...(stats ? { stats } : {}),
  };
}

export async function loadCatalogue(url: string): Promise<LoadCatalogueResult> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      return {
        catalogue: null,
        error: `Failed to load catalogue (${res.status} ${res.statusText}) from ${url}`,
      };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { catalogue: null, error: `Invalid catalogue JSON from ${url}: ${message}` };
    }
    return { catalogue: parseCatalogue(body), error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { catalogue: null, error: `Failed to load catalogue from ${url}: ${message}` };
  }
}

export function catalogueByUrdf(catalogue: JointCatalogue): Map<string, CatalogueJoint> {
  return new Map(catalogue.joints.map((joint) => [joint.urdfJoint, joint]));
}

export function catalogueByKey(catalogue: JointCatalogue): Map<string, CatalogueJoint> {
  return new Map(catalogue.joints.map((joint) => [joint.key, joint]));
}
