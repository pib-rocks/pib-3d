import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  alignModelToBaseFrame,
  linkOriginInBaseMetres,
} from '../src/scene/baseFrame.js';

describe('alignModelToBaseFrame (REP-103 base_footprint)', () => {
  it('seats the lowest mesh at y=0 and converts URDF Z-up offsets to REP-103 base_footprint', () => {
    const modelRoot = new THREE.Group();
    // Same Z-up -> Three.js Y-up rotation used by buildRobotHierarchy.
    modelRoot.rotation.x = -Math.PI / 2;

    const rootNode = new THREE.Object3D();
    rootNode.name = 'root';
    modelRoot.add(rootNode);

    // Fingertips hang at z_root = -0.6524 m in native pib5advanced/pib5edu.
    const fingertip = new THREE.Mesh(
      new THREE.BoxGeometry(0.01, 0.01, 0.01),
      new THREE.MeshBasicMaterial(),
    );
    fingertip.position.set(0, 0, -0.6474); // box half-height 0.005 -> min z = -0.6524
    rootNode.add(fingertip);

    // Palm sits at [0, -0.2260, -0.46045] m in root.
    const palmRight = new THREE.Object3D();
    palmRight.name = 'd01_r_palm_right';
    palmRight.position.set(0, -0.226, -0.46045);
    rootNode.add(palmRight);

    const frame = alignModelToBaseFrame(modelRoot, rootNode);
    const rootPos = linkOriginInBaseMetres(rootNode, frame);
    const palmPos = linkOriginInBaseMetres(palmRight, frame);

    expect(rootPos.x).toBeCloseTo(0, 4);
    expect(rootPos.y).toBeCloseTo(0, 4);
    expect(rootPos.z).toBeCloseTo(0.6524, 4);

    expect(palmPos.x).toBeCloseTo(0, 4);
    expect(palmPos.y).toBeCloseTo(-0.226, 4);
    expect(palmPos.z).toBeCloseTo(0.19195, 4);
  });
});
