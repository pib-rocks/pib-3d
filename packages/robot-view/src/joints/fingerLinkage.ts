import type { ModelJoint, RobotModel } from '../types.js';

const DEG = Math.PI / 180;
const STOP = Math.PI / 2;

/**
 * One planar four-bar, in mm. In the straight pose the fixed and moving rod pins
 * are (-h,h) and (d,e)+(-h,-h), h = radius/sqrt(2). Rotate (d,e) by the
 * input angle. Intersect the two circles about that hinge and the fixed pin,
 * taking the branch through the open hand. Return the LOCAL output angle.
 */
function fourBar(q: number, d: number, e: number, radius: number): number {
  const h = radius / Math.SQRT2;
  const x = -h - (d * Math.cos(q) - e * Math.sin(q));
  const y = h - (d * Math.sin(q) + e * Math.cos(q));
  const rodSquared = d * d + (e - 2 * h) ** 2;
  const distanceSquared = x * x + y * y;
  const cosine = (radius ** 2 + distanceSquared - rodSquared) /
    (2 * radius * Math.sqrt(distanceSquared));
  const angle = Math.atan2(y, x) + 3 * Math.PI / 4 + Math.acos(cosine) - q;
  return angle > Math.PI ? angle - 2 * Math.PI : angle;
}

// Sample each linkage once. An input between degree marks uses the four nearest
// samples (Newton cubic), including at the stops. No trigonometry per frame.
function tabulate(solve: (mcp: number) => number) {
  const table = Float64Array.from({ length: 91 }, (_, i) => solve(i * DEG));
  table[0] = 0;
  table[90] = STOP;
  return (mcp: number): number => {
    if (mcp <= 0) return 0;
    if (mcp >= STOP) return STOP;
    const degrees = mcp / DEG;
    const i = Math.max(0, Math.min(87, Math.floor(degrees) - 1));
    const t = degrees - i;
    const a = table[i], b = table[i + 1], c = table[i + 2], d = table[i + 3];
    const second = (c - 2 * b + a) / 2;
    const third = (d - 3 * c + 3 * b - a) / 6;
    return a + t * (b - a + (t - 1) * (second + (t - 2) * third));
  };
}

const pip = (q: number) => fourBar(q, 36, 0.9, 7);
const pipAngle = tabulate(pip);
const dipAngle = tabulate((q) => fourBar(pip(q), 31, 0.9, 7));
const thumbAngle = tabulate((q) => fourBar(q, 45, 1.8, 7.4));

interface Follower {
  name: string;
  angle: (mcp: number) => number;
}

export class FingerLinkage {
  readonly byDriver = new Map<string, Follower[]>();
  readonly driverOf = new Map<string, string>();

  add(driver: string, ...followers: Follower[]): void {
    this.byDriver.set(driver, followers);
    for (const follower of followers) this.driverOf.set(follower.name, driver);
  }

  /** Work on the caller's copy. A partial measurement only moves the fingers it names. */
  fill(values: Record<string, number>): void {
    for (const [driver, followers] of this.byDriver) {
      const q = values[driver];
      if (q === undefined) continue;
      for (const follower of followers) values[follower.name] = follower.angle(q);
    }
  }
}

function hinge(j: ModelJoint | undefined): j is ModelJoint {
  return !!j && j.type === 'revolute' && j.limit?.lower === 0 &&
    Math.abs(j.limit.upper - STOP) < 1e-5 &&
    j.axis[0] === -1 && j.axis[1] === 0 && j.axis[2] === 0;
}

function segment(j: ModelJoint | undefined, parent: ModelJoint, d: number, e: number): j is ModelJoint {
  if (!hinge(j) || j.parent !== parent.child) return false;
  const [x, y, z] = j.origin.xyz;
  return Math.abs(x) < 1e-6 && Math.abs(y - e / 1000) < 1e-6 &&
    Math.abs(z - d / 1000) < 1e-6 && j.origin.rpy.every((v) => Math.abs(v) < 1e-5);
}

function fallback(j: ModelJoint, driver: string, ratio: number): boolean {
  return j.mimic?.joint === driver && j.mimic.offset === 0 &&
    Math.abs(j.mimic.multiplier - ratio) < 1e-8;
}

// Only replace the known linear approximation of the native pib 5 hand. A new
// CAD geometry, a custom mimic or a legacy mapping keeps its own behaviour.
function identify(model: RobotModel): FingerLinkage | null {
  if (model.joints.length !== 44 || model.joints.filter((j) => j.mimic).length !== 16) return null;
  const joints = new Map(model.joints.map((j) => [j.name, j]));
  const hand = new FingerLinkage();
  for (const side of ['left', 'right']) {
    for (const digit of ['index', 'middle', 'ring', 'pinky', 'thumb']) {
      const driver = 'dof_' + digit + '_' + side + '_stretch';
      const mcp = joints.get(driver);
      if (!hinge(mcp)) return null;
      if (digit === 'thumb') {
        const ip = joints.get(driver + '_ip');
        if (!segment(ip, mcp, 45, 1.8)) return null;
        hand.add(driver, { name: ip.name, angle: thumbAngle });
      } else {
        const middle = joints.get(driver + '_pip');
        const tip = joints.get(driver + '_dip');
        if (!segment(middle, mcp, 36, 0.9) || !segment(tip, middle, 31, 0.9) ||
            !fallback(middle, driver, 13 / 18) || !fallback(tip, driver, 8 / 18)) return null;
        hand.add(driver, { name: middle.name, angle: pipAngle }, { name: tip.name, angle: dipAngle });
      }
    }
  }
  return hand;
}

const cache = new WeakMap<RobotModel, FingerLinkage | null>();

export function fingerLinkage(model: RobotModel | null): FingerLinkage | null {
  if (!model) return null;
  let hand = cache.get(model);
  if (hand === undefined) {
    hand = identify(model);
    cache.set(model, hand);
  }
  return hand;
}
