import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RobotModel } from '../../src/types.js';

/** Read the actual exported pivots and mimic tags. No meshes or CAD ZIPs needed. */
export function readNativeModel(variant: 'edu' | '5s'): RobotModel {
  const path = resolve(import.meta.dirname, '../../../../urdf/pib_' + variant + '.generated.urdf');
  const xml = new DOMParser().parseFromString(readFileSync(path, 'utf8'), 'application/xml');
  const links = Array.from(xml.querySelectorAll('robot > link'), (el) => ({
    name: el.getAttribute('name')!,
    mesh: '',
  }));
  const joints = Array.from(xml.querySelectorAll('robot > joint'), (el) => {
    const attr = (tag: string, key: string) => el.querySelector(tag)!.getAttribute(key)!;
    const vec = (tag: string, key: string) => attr(tag, key).split(/\s+/).map(Number);
    const mimic = el.querySelector('mimic');
    return {
      name: el.getAttribute('name')!,
      type: el.getAttribute('type')!,
      parent: attr('parent', 'link'),
      child: attr('child', 'link'),
      origin: { xyz: vec('origin', 'xyz'), rpy: vec('origin', 'rpy') },
      axis: vec('axis', 'xyz'),
      limit: { lower: Number(attr('limit', 'lower')), upper: Number(attr('limit', 'upper')) },
      mimic: mimic ? {
        joint: attr('mimic', 'joint'),
        multiplier: Number(attr('mimic', 'multiplier')),
        offset: Number(attr('mimic', 'offset')),
      } : undefined,
    };
  });
  return { links, joints };
}
