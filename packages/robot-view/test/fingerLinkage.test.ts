import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fingerLinkage } from '../src/joints/fingerLinkage.js';
import {
  LiveJointInterpolator,
  resolveJointStateMap,
  sampleToModelJoints,
} from '../src/joints/liveState.js';
import { readNativeModel } from './fixtures/nativeModel.js';

const deg = Math.PI / 180;
const index = 'dof_index_left_stretch';
const thumb = 'dof_thumb_right_stretch';
const reference = readFileSync(resolve(import.meta.dirname, 'fixtures/pib5-finger-deg.csv'), 'utf8')
  .trim().split('\n').slice(1).map((line) => line.split(',').map(Number));

describe.each(['edu', '5s'] as const)('pib %s hand', (variant) => {
  const model = readNativeModel(variant);

  it('matches the 91 simulated poses on both hands from just the 26 driven inputs', () => {
    const drivers = model.joints.map((j) => j.name).filter((name) => !/_(pip|dip|ip)$/.test(name));
    expect(drivers).toHaveLength(26);
    expect(reference).toHaveLength(91);
    let worst = 0;
    for (const [mcp, pip, dip, ip] of reference) {
      const positions = drivers.map((name) => name.endsWith('_stretch') ? mcp * deg : 0.2);
      const { values } = sampleToModelJoints({ names: drivers, positions, stampMs: 1 }, null, null, model);
      expect(Object.keys(values)).toHaveLength(44);
      for (const joint of model.joints) {
        const name = joint.name;
        const expected = name.endsWith('_pip') ? pip : name.endsWith('_dip') ? dip :
          name.endsWith('_ip') ? ip : name.endsWith('_stretch') ? mcp : 0.2 / deg;
        worst = Math.max(worst, Math.abs(values[name] / deg - expected));
      }
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('matches independent Onshape spot readings between the samples', () => {
    for (const [mcp, pip, dip] of [
      [1.258819, 0.761972, 0.421680],
      [36.486975, 27.007403, 17.880069],
      [60.455503, 50.665863, 38.662974],
    ]) {
      const values = resolveJointStateMap({ [index]: mcp * deg }, null, model);
      expect(values[index + '_pip'] / deg).toBeCloseTo(pip, 3);
      expect(values[index + '_dip'] / deg).toBeCloseTo(dip, 3);
    }
    const pose = resolveJointStateMap({ [thumb]: 0.739822 * deg }, null, model);
    expect(pose[thumb + '_ip'] / deg).toBeCloseTo(0.502835, 3);
  });

  it('limits the followers and never opens an unrelated finger on a partial update', () => {
    const frame = { [index]: 1.5708, [thumb]: -0.02, dof_thumb_right_opposition: 1.2 };
    expect(resolveJointStateMap(frame, null, model)).toEqual({
      ...frame, [index + '_pip']: Math.PI / 2, [index + '_dip']: Math.PI / 2, [thumb + '_ip']: 0,
    });
    expect(Object.keys(frame)).toHaveLength(3);
  });

  it('keeps the existing model rules when geometry or a mimic is different', () => {
    const altered = structuredClone(model);
    const pip = altered.joints.find((j) => j.name === index + '_pip')!;
    pip.origin.xyz[2] += 0.001;
    expect(fingerLinkage(altered)).toBeNull();
    expect(resolveJointStateMap({ [index]: 1 }, null, altered)[index + '_pip']).toBeCloseTo(13 / 18);
    const custom = structuredClone(model);
    custom.joints.find((j) => j.name === index + '_pip')!.mimic!.offset = 0.05;
    expect(fingerLinkage(custom)).toBeNull();
  });

  it('keeps each interpolated frame on the curve, including when opening', () => {
    vi.useFakeTimers();
    const frames: Record<string, number>[] = [];
    const live = new LiveJointInterpolator((frame) => frames.push(frame), vi.fn());
    try {
      live.seedDisplay({ [index]: 0 });
      for (const [stampMs, angle] of [[0, 90], [150, 0]]) {
        live.pushSample({ names: [index], positions: [angle * deg], stampMs }, null, model);
        vi.advanceTimersByTime(150);
      }
      expect(frames[0][index] / deg).toBeCloseTo(36);
      for (const frame of frames) {
        const pose = resolveJointStateMap({ [index]: frame[index] }, null, model);
        expect(frame[index + '_dip']).toBeCloseTo(pose[index + '_dip'], 10);
        expect(frame[index + '_pip']).toBeCloseTo(pose[index + '_pip'], 10);
      }
      vi.advanceTimersByTime(250);
      expect(frames.at(-1)![index + '_dip']).toBe(0);
    } finally {
      live.dispose();
      vi.useRealTimers();
    }
  });
});
