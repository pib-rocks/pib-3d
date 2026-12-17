import { expect, it } from 'vitest';
import * as THREE from 'three';
import { setPrintLighting } from '../src/scene/printLighting.js';

it('restores legacy lights without adding any renderer passes or lights', () => {
  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight();
  light.name = 'pib-key-light';
  scene.add(light);
  const renderer = { toneMappingExposure: 1.05 } as THREE.WebGLRenderer;
  setPrintLighting(renderer, scene, true);
  expect(renderer.toneMappingExposure).toBe(1.36);
  expect(light.position.toArray()).toEqual([3.35, 3.8, 2.4]);
  setPrintLighting(renderer, scene, false);
  expect(renderer.toneMappingExposure).toBe(1.05);
  expect(light.position.toArray()).toEqual([2.5, 4, 2]);
  expect(scene.children.length).toBe(1);
});
