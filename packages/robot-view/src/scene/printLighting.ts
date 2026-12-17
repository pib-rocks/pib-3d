import type * as THREE from 'three';

/** The default look is restored when the viewer switches back to older models. */
export function setPrintLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene, enabled: boolean): void {
  renderer.toneMappingExposure = enabled ? 1.36 : 1.05;
  const key = scene.getObjectByName('pib-key-light');
  if (enabled) key?.position.set(3.35, 3.8, 2.4);
  else key?.position.set(2.5, 4, 2);
}
