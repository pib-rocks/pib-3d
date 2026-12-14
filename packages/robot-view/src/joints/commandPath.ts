import type { ModelJoint } from '../types.js';
import {
  modelRadToMotorCentideg,
  motorCentidegToModelRad,
  type JointMappingDocument,
  type JointMappingEntry,
} from './mapping.js';
import { toUi } from './math.js';

export interface MotorLimitDeg {
  minDeg: number;
  maxDeg: number;
}

export type MotorLimitMap = Record<string, MotorLimitDeg>;

export interface CommandPayload {
  commandId: string;
  /** Natural model joint values in radians, keyed by `dof_*`. */
  values: Record<string, number>;
  /** Legacy motor targets in centidegrees; empty for a native (mapping-free) model. */
  motors: Record<string, number>;
  /** True when the host must send `values` as joint radians, not `motors`. */
  native?: boolean;
  source: 'ui' | 'api';
}

export interface BuiltCommand {
  payload: CommandPayload;
  joints: string[];
}

export function motorLimitsProvided(
  mapping: JointMappingDocument,
  limits: MotorLimitMap,
): boolean {
  if (!limits || Object.keys(limits).length === 0) return false;
  for (const entry of mapping.joints) {
    if (entry.class !== 'driven' || !entry.motor) continue;
    const lim = limits[entry.motor];
    if (!lim || typeof lim.minDeg !== 'number' || typeof lim.maxDeg !== 'number') {
      return false;
    }
  }
  return true;
}

export function uiRangeFromMotorLimits(
  entry: JointMappingEntry,
  joint: ModelJoint,
  limits: MotorLimitMap,
): [number, number] | null {
  if (!entry.motor) return null;
  const lim = limits[entry.motor];
  if (!lim) return null;
  const minRad = motorCentidegToModelRad(entry, lim.minDeg * 100);
  const maxRad = motorCentidegToModelRad(entry, lim.maxDeg * 100);
  const lo = Math.min(minRad, maxRad);
  const hi = Math.max(minRad, maxRad);
  // The motor range alone lies outside the joint range on both sides (the elbow motor allows 90
  // degrees where the joint ends at 68, the finger motors +45 where the joint ends at 0). Offering
  // those values is what got commands refused: the motor controller answers "outside allowed
  // range" and the slider falls back. The slider must only offer what both allow.
  const jLimit = joint.limit;
  const jLo = jLimit ? Math.min(jLimit.lower, jLimit.upper) : -Infinity;
  const jHi = jLimit ? Math.max(jLimit.lower, jLimit.upper) : Infinity;
  const loC = Math.max(lo, jLo);
  const hiC = Math.min(hi, jHi);
  if (!(hiC > loC)) return null;
  return [Math.round(toUi(joint, loC)), Math.round(toUi(joint, hiC))];
}

export function validateDrivenValue(
  entry: JointMappingEntry,
  modelRad: number,
  limits: MotorLimitMap,
): string | null {
  if (entry.class !== 'driven' || !entry.motor) {
    return `joint "${entry.urdfJoint}" is not driven`;
  }
  const lim = limits[entry.motor];
  if (!lim) {
    return `no limits for motor "${entry.motor}"`;
  }
  const cd = modelRadToMotorCentideg(entry, modelRad);
  const minCd = lim.minDeg * 100;
  const maxCd = lim.maxDeg * 100;
  const lo = Math.min(minCd, maxCd);
  const hi = Math.max(minCd, maxCd);
  if (cd < lo - 1e-6 || cd > hi + 1e-6) {
    return (
      `motor "${entry.motor}" centideg ${cd.toFixed(0)} outside limit ` +
      `[${lim.minDeg}°, ${lim.maxDeg}°]`
    );
  }
  return null;
}

export function buildCommandFromPending(
  pending: Record<string, number>,
  mapping: JointMappingDocument,
  limits: MotorLimitMap,
  source: 'ui' | 'api',
  newCommandId: () => string,
): { ok: true; command: BuiltCommand } | { ok: false; reason: string } {
  const byJoint = new Map(mapping.joints.map((e) => [e.urdfJoint, e]));
  const values: Record<string, number> = {};
  const motors: Record<string, number> = {};
  const joints: string[] = [];

  for (const [joint, rad] of Object.entries(pending)) {
    const entry = byJoint.get(joint);
    if (!entry) {
      return { ok: false, reason: `unknown joint "${joint}"` };
    }
    const err = validateDrivenValue(entry, rad, limits);
    if (err) return { ok: false, reason: err };
    if (!entry.motor) {
      return { ok: false, reason: `driven joint "${joint}" has no motor` };
    }
    values[joint] = rad;
    motors[entry.motor] = modelRadToMotorCentideg(entry, rad);
    joints.push(joint);
  }

  if (joints.length === 0) {
    return { ok: false, reason: 'no pending joint values to approve' };
  }

  return {
    ok: true,
    command: {
      joints,
      payload: {
        commandId: newCommandId(),
        values,
        motors,
        source,
      },
    },
  };
}

/**
 * Build a command for a native model without `mapping.json`. The host sends `values` (model joint
 * radians keyed by `dof_*`) directly to the joint-space controller; there is no motor conversion
 * here, so `motors` stays empty and `native` is set.
 */
export function buildNativeCommandFromPending(
  pending: Record<string, number>,
  limits: Record<string, { min: number; max: number }>,
  source: 'ui' | 'api',
  newCommandId: () => string,
): { ok: true; command: BuiltCommand } | { ok: false; reason: string } {
  const values: Record<string, number> = {};
  const joints: string[] = [];

  for (const [joint, rad] of Object.entries(pending)) {
    const limit = limits[joint];
    if (!limit) {
      return { ok: false, reason: `no limits for joint "${joint}"` };
    }
    const lo = Math.min(limit.min, limit.max);
    const hi = Math.max(limit.min, limit.max);
    if (rad < lo - 1e-6 || rad > hi + 1e-6) {
      return {
        ok: false,
        reason: `joint "${joint}" ${rad.toFixed(3)} rad outside limit [${lo.toFixed(3)}, ${hi.toFixed(3)}]`,
      };
    }
    values[joint] = rad;
    joints.push(joint);
  }

  if (joints.length === 0) {
    return { ok: false, reason: 'no pending joint values to approve' };
  }

  return {
    ok: true,
    command: {
      joints,
      payload: {
        commandId: newCommandId(),
        values,
        motors: {},
        native: true,
        source,
      },
    },
  };
}

/**
 * A command id. `crypto.randomUUID()` only exists in secure contexts, and the robot serves the
 * console over plain http on the local network - there it is undefined, the id generator throws
 * inside the send scheduler, and every approval silently does nothing. Build the v4 UUID from
 * `crypto.getRandomValues()` instead, which works in insecure contexts, with a plain fallback.
 */
export function newCommandId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return [h.slice(0, 4).join(""), h.slice(4, 6).join(""), h.slice(6, 8).join(""),
          h.slice(8, 10).join(""), h.slice(10, 16).join("")].join("-");
}

export type FlushHandler = (source: 'ui' | 'api') => void;

/** Coalesces rapid approve() calls and enforces min spacing between successful sends. */
export class CommandSendScheduler {
  private lastSentMs = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSource: 'ui' | 'api' = 'ui';

  constructor(
    private intervalMs: number,
    private readonly onFlush: FlushHandler,
  ) {}

  get hasScheduledFlush(): boolean {
    return this.flushTimer != null;
  }

  requestFlush(source: 'ui' | 'api'): void {
    this.pendingSource = source;
    if (this.flushTimer != null) return;
    const now = Date.now();
    const delay =
      this.lastSentMs === 0 ? 0 : Math.max(0, this.intervalMs - (now - this.lastSentMs));
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.onFlush(this.pendingSource);
    }, delay);
  }

  markSent(): void {
    this.lastSentMs = Date.now();
  }

  reset(): void {
    if (this.flushTimer != null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.lastSentMs = 0;
  }

  cancelScheduled(): void {
    if (this.flushTimer != null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
