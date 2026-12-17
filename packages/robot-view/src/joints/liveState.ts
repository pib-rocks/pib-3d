import type { JointMappingDocument, JointMappingEntry } from './mapping.js';
import { motorRadToModelRad } from './mapping.js';
import { fingerLinkage, type FingerLinkage } from './fingerLinkage.js';
import type { RobotModel } from '../types.js';

export interface JointStateSample {
  names: string[];
  positions: number[];
  stampMs: number;
}

export interface SampleToModelResult {
  values: Record<string, number>;
  unknown: string[];
  dropped: boolean;
}

// Loaded models are immutable. Reuse the name index across live samples and pose updates.
const nameIndex = new WeakMap<RobotModel, Set<string>>();

function jointNames(model: RobotModel | null): Set<string> | null {
  if (!model) return null;
  let names = nameIndex.get(model);
  if (!names) {
    names = new Set(model.joints.map((j) => j.name));
    nameIndex.set(model, names);
  }
  return names;
}

export function mappingByMotor(mapping: JointMappingDocument): Map<string, JointMappingEntry> {
  const out = new Map<string, JointMappingEntry>();
  for (const entry of mapping.joints) {
    if (entry.motor) out.set(entry.motor, entry);
  }
  return out;
}

/**
 * Finger joints hang off one knuckle. The linkage forces every joint of a finger to bend by the
 * same angle as the joint the motor drives, so the driven value is copied to each follower -
 * multiplied by the coupling factor, which is -1 where the CAD axis points the other way (the
 * thumb). Values are resolved breadth-first so a follower of a follower still lands.
 */
export function applyCouplings(
  values: Record<string, number>,
  mapping: JointMappingDocument,
): Record<string, number> {
  const followers = mapping.joints.filter((entry) => entry.coupling);
  if (!followers.length) return values;

  const resolved = new Set<string>();
  const out = { ...values };
  let pending = followers;
  while (pending.length) {
    const next: JointMappingEntry[] = [];
    for (const entry of pending) {
      const coupling = entry.coupling!;
      const source = out[coupling.follows];
      if (source === undefined && !resolved.has(coupling.follows)) {
        next.push(entry);
        continue;
      }
      out[entry.urdfJoint] = (source ?? 0) * coupling.factor;
      resolved.add(entry.urdfJoint);
    }
    if (next.length === pending.length) {
      // Unresolvable chain (a cycle or an unknown source): leave the rest at zero.
      for (const entry of next) out[entry.urdfJoint] = 0;
      break;
    }
    pending = next;
  }
  return out;
}

/**
 * Apply the model's own mimic joints: every joint that carries a `mimic` entry takes
 * `master * multiplier + offset`. Resolved breadth-first so a follower of a follower still lands,
 * the same way the URDF evaluator does it.
 */
export function applyMimic(
  values: Record<string, number>,
  model: RobotModel,
): Record<string, number> {
  const followers = model.joints.filter((joint) => joint.mimic);
  if (!followers.length) return values;

  const resolved = new Set<string>();
  const out = { ...values };
  let pending = followers;
  while (pending.length) {
    const next: typeof followers = [];
    for (const joint of pending) {
      const mimic = joint.mimic!;
      const source = out[mimic.joint];
      if (source === undefined && !resolved.has(mimic.joint)) {
        next.push(joint);
        continue;
      }
      out[joint.name] = (source ?? 0) * mimic.multiplier + mimic.offset;
      resolved.add(joint.name);
    }
    if (next.length === pending.length) {
      // Unresolvable chain (a cycle or an unknown master): leave the rest at zero.
      for (const joint of next) out[joint.name] = 0;
      break;
    }
    pending = next;
  }
  return out;
}

/**
 * The native hand has rigid rods. Its URDF mimic entries are the linear fallback for other
 * consumers. Use one source of follower angles per model, never apply both in succession.
 */
export function applyModelOrMapping(
  values: Record<string, number>,
  model: RobotModel | null,
  mapping: JointMappingDocument | null,
): Record<string, number> {
  const hand = fingerLinkage(model);
  if (hand) {
    const out = { ...values };
    hand.fill(out);
    return out;
  }
  if (model?.joints.some((joint) => joint.mimic)) return applyMimic(values, model);
  if (mapping) return applyCouplings(values, mapping);
  return values;
}

export function sampleToModelJoints(
  sample: JointStateSample,
  mapping: JointMappingDocument | null,
  previousStampMs: number | null,
  model: RobotModel | null = null,
): SampleToModelResult {
  if (previousStampMs != null && sample.stampMs <= previousStampMs) {
    return { values: {}, unknown: [], dropped: true };
  }

  const byMotor = mapping ? mappingByMotor(mapping) : new Map<string, JointMappingEntry>();
  const modelJoints = jointNames(model);
  const values: Record<string, number> = {};
  const unknown: string[] = [];

  for (let i = 0; i < sample.names.length; i++) {
    const name = sample.names[i]!;
    const position = sample.positions[i]!;
    // A sample that already names a model joint (`dof_*`) carries model radians: the native
    // publisher speaks the model's language, so no motor conversion may touch it.
    if (modelJoints?.has(name)) {
      values[name] = position;
      continue;
    }
    const entry = byMotor.get(name);
    if (!entry) {
      unknown.push(name);
      continue;
    }
    values[entry.urdfJoint] = motorRadToModelRad(entry, position);
  }

  return { values: applyModelOrMapping(values, model, mapping), unknown, dropped: false };
}

/**
 * Resolve URDF joint keys, native model joint names and motor-name keys to model radians, then
 * derive the followers from the model mimic or - without a native model - from the mapping.
 */
export function resolveJointStateMap(
  map: Record<string, number>,
  mapping: JointMappingDocument | null,
  model: RobotModel | null = null,
): Record<string, number> {
  const byMotor = mapping ? mappingByMotor(mapping) : new Map<string, JointMappingEntry>();
  const modelJoints = jointNames(model);
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(map)) {
    if (modelJoints?.has(key)) {
      out[key] = value;
      continue;
    }
    const motorEntry = byMotor.get(key);
    if (motorEntry) {
      out[motorEntry.urdfJoint] = motorRadToModelRad(motorEntry, value);
      continue;
    }
    out[key] = value;
  }
  return applyModelOrMapping(out, model, mapping);
}

export type LiveFrameCallback = (values: Record<string, number>) => void;

export class LiveJointInterpolator {
  private hand: FingerLinkage | null = null;
  private previousStampMs: number | null = null;
  private periodMs = 50;
  private displayed: Record<string, number> = {};
  private target: Record<string, number> = {};
  private wallDeadlineMs = 0;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private animating = false;
  private stampWallOffsetMs: number | null = null;
  private readonly warnedUnknown = new Set<string>();

  constructor(
    private readonly onFrame: LiveFrameCallback,
    private readonly onUnknown: (motors: string[]) => void,
  ) {}

  get isAnimating(): boolean {
    return this.animating;
  }

  seedDisplay(values: Record<string, number>): void {
    this.displayed = { ...values };
  }

  pushSample(
    sample: JointStateSample,
    mapping: JointMappingDocument | null,
    model: RobotModel | null = null,
  ): { dropped: boolean; values: Record<string, number> } {
    // A robot clock that jumped backwards once (NTP step, ROS time reset) would otherwise drop
    // every later sample: the interpolation would freeze for the rest of the session. A second of
    // regression is a re-baseline, not a duplicate.
    if (this.previousStampMs != null && sample.stampMs < this.previousStampMs - 1000) {
      this.previousStampMs = null;
    }
    const { values, unknown, dropped } = sampleToModelJoints(
      sample,
      mapping,
      this.previousStampMs,
      model,
    );
    if (dropped) return { dropped: true, values: {} };
    this.hand = fingerLinkage(model);

    const freshUnknown = unknown.filter((m) => !this.warnedUnknown.has(m));
    if (freshUnknown.length) {
      for (const m of freshUnknown) this.warnedUnknown.add(m);
      this.onUnknown(freshUnknown);
    }

    if (this.previousStampMs != null) {
      const delta = sample.stampMs - this.previousStampMs;
      if (delta > 0 && delta < 1000) this.periodMs = delta;
    } else {
      this.stampWallOffsetMs = Date.now() - sample.stampMs;
    }
    this.previousStampMs = sample.stampMs;

    for (const [joint, v] of Object.entries(values)) {
      this.target[joint] = v;
      if (!(joint in this.displayed)) this.displayed[joint] = v;
    }

    const offset = this.stampWallOffsetMs ?? 0;
    this.wallDeadlineMs = sample.stampMs + offset + 2 * this.periodMs;
    this.ensureAnimating();
    return { dropped: false, values };
  }

  dispose(): void {
    this.clearTimer();
    this.animating = false;
  }

  private clearTimer(): void {
    if (this.timerId != null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private ensureAnimating(): void {
    if (this.animating) return;
    this.animating = true;
    this.scheduleTick();
  }

  private scheduleTick(): void {
    if (this.timerId != null) return;
    this.timerId = setTimeout(() => this.tick(), 16);
  }

  private tick(): void {
    this.timerId = null;
    if (!this.animating) return;

    const now = Date.now();
    if (now >= this.wallDeadlineMs) {
      this.displayed = { ...this.target };
      this.onFrame(this.displayed);
      this.animating = false;
      return;
    }

    const alpha = 0.4;
    const next: Record<string, number> = { ...this.displayed };
    let settling = false;
    for (const [joint, target] of Object.entries(this.target)) {
      // Interpolating the tip itself would make the rod change length mid-stroke.
      const driver = this.hand?.driverOf.get(joint);
      if (driver && this.target[driver] !== undefined) continue;
      const cur = this.displayed[joint] ?? target;
      if (Math.abs(cur - target) < 1e-5) {
        next[joint] = target;
        continue;
      }
      settling = true;
      next[joint] = cur + (target - cur) * alpha;
    }
    this.hand?.fill(next);
    this.displayed = next;
    this.onFrame(this.displayed);

    if (settling && now < this.wallDeadlineMs) {
      this.scheduleTick();
    } else {
      this.displayed = { ...this.target };
      this.onFrame(this.displayed);
      this.animating = false;
    }
  }
}
