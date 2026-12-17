import type * as THREE from 'three';

export interface ModelLink {
  name: string;
  mesh: string;
  parts?: string[];
  /** Physical components already supplied by an Onshape GLB export. */
  cadHardware?: ('camera' | 'display' | 'mic' | 'buttons')[];
}

export interface JointLimit {
  lower: number;
  upper: number;
}

/**
 * A joint that follows another one: URDF `<mimic joint="..." multiplier="..." offset="..."/>`.
 * The follower has no motor of its own; its angle is derived from the master.
 */
export interface JointMimic {
  joint: string;
  multiplier: number;
  offset: number;
}

export interface ModelJoint {
  name: string;
  type: string;
  parent: string;
  child: string;
  origin: { xyz: number[]; rpy: number[] };
  axis: number[];
  limit?: JointLimit;
  mimic?: JointMimic;
}

export interface RobotModel {
  build?: string;
  /** Opt-in lighting profile for the native GLB print palette. */
  pibFinish?: boolean;
  links: ModelLink[];
  joints: ModelJoint[];
  stats?: unknown;
}

export interface MotionEntry {
  joint: ModelJoint;
  motion: THREE.Object3D;
  axis: THREE.Vector3;
}

export type ViewerMode = 'read' | 'preview' | 'command';

export type JointChangeSource = 'ui' | 'api';

export interface ReadyDetail {
  links: number;
  joints: number;
}

export interface JointChangeDetail {
  joint: string;
  value: number;
  source: JointChangeSource;
}

export interface SelectionChangeDetail {
  link: string;
  joint: string;
}

export interface ErrorDetail {
  message: string;
}

export interface MotorLimitDeg {
  minDeg: number;
  maxDeg: number;
}

export type MotorLimitMap = Record<string, MotorLimitDeg>;

/**
 * Operational range of a model joint, in radians. Unlike a motor limit it needs no motor name:
 * a native model names its driven joints itself, so the range is keyed by the joint.
 */
export interface JointLimitRad {
  min: number;
  max: number;
}

/** Operational joint ranges keyed by model joint name (`dof_*`). */
export type JointLimitMap = Record<string, JointLimitRad>;

export interface CommandRequestDetail {
  commandId: string;
  values: Record<string, number>;
  motors: Record<string, number>;
  source: JointChangeSource;
}

export interface CommandRejectedDetail {
  commandId: string;
  reason: string;
}

export interface CommandAcceptedDetail {
  commandId: string;
}

export interface EStopDetail {
  source: 'ui' | 'api';
}

export interface PosePoint {
  x: number;
  y: number;
  z: number;
}

export interface RobotPose {
  base: PosePoint;
  hand: PosePoint;
}

export type ArmSide = 'left' | 'right';

export interface PoseChangeDetail {
  side: ArmSide;
  base: PosePoint;
  hand: PosePoint;
}
