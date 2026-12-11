import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'portfolio-rig-'));
const output = join(temporary, 'rig.mjs');
await build({
  stdin: {
    contents: `export { sculptStage } from './src/scripts/walk/figure'; export { makePerson, pose } from './src/scripts/walk/person'; export { advanceRoot, advanceGait, advanceTravel } from './src/scripts/walk/locomotion'; export { weigh, sphere, smin, polygonize } from './src/scripts/walk/sculpt'; export { dims, LOOKS, HEAD_R } from './src/scripts/walk/looks'; export * as THREE from 'three';`,
    resolveDir: root,
  },
  bundle: true, platform: 'node', format: 'esm', outfile: output,
});
const { advanceRoot, advanceGait, advanceTravel, sculptStage, makePerson, pose, weigh, sphere, smin, polygonize, dims, LOOKS, HEAD_R, THREE } = await import(pathToFileURL(output).href);
await rm(temporary, { recursive: true });

test('root motion stays within walking speed in either direction and never overshoots', () => {
  for (const target of [-100, -0.0001, 0, 0.0001, 100]) {
    for (const dt of [0, 1 / 120, 1 / 60, 0.1]) {
      const next = advanceRoot(0, target, dt);
      assert(Math.abs(next) <= 1.75 * dt + 1e-10);
      assert(Math.abs(next) <= Math.abs(target));
      assert.equal(Math.sign(next), dt === 0 ? 0 : Math.sign(target));
    }
  }
});

test('reversing displacement reverses gait without a phase discontinuity', () => {
  const phase = advanceGait(0.6, 0.2, 0.5);
  assert(Math.abs(advanceGait(phase, -0.2, 0.5) - 0.6) < 1e-10);
});

test('the actual adult rig keeps stance feet stable at supported forward and reverse speeds', () => {
  const sculpt = sculptStage(5);
  for (const speed of [1, -1, 1.75, -1.75]) {
    const person = makePerson(5, sculpt);
    let previous;
    const drift = [];
    for (let frame = 0; frame < 300; frame++) {
      const dt = 1 / 60;
      person.position.x += speed * dt;
      pose(person, { phase: 0, moving: 1, mode: 'walk', t: frame * dt, time: frame * dt, look: 0, dt, signedSpeed: speed, dx: speed * dt });
      person.updateMatrixWorld(true);
      const foot = person.footF.getWorldPosition(new THREE.Vector3());
      const phase = ((person.joints.gait % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const stance = phase > Math.PI / 2 + 0.1 && phase < 1.5 * Math.PI - 0.1;
      if (previous?.stance && stance && frame > 120) drift.push(Math.abs(foot.x - previous.x) / dt);
      previous = { x: foot.x, stance };
    }
    assert(drift.length > 20, `stance samples missing at speed ${speed}`);
    const mean = drift.reduce((sum, value) => sum + value, 0) / drift.length;
    // Allow the small ankle displacement from pelvic rotation, not root sliding.
    assert(mean < 0.06, `stance-foot drift ${mean} at speed ${speed}`);
  }
});


test('travel accelerates gently, brakes at its destination, and is frame-rate independent', () => {
  const finishes = [];
  for (const hz of [30, 60, 120]) {
    let state = { position: 0, velocity: 0 };
    for (let i = 0; i < hz * 8; i++) {
      const next = advanceTravel(state.position, state.velocity, 4, 1 / hz);
      assert(Math.abs(next.velocity) <= 1.65 + 1e-9);
      assert(Math.abs(next.velocity - state.velocity) <= 3.8 / hz + 1e-6);
      assert(next.position <= 4);
      state = next;
    }
    assert(Math.abs(state.position - 4) < 0.001);
    finishes.push(state.position);
  }
  assert(Math.max(...finishes) - Math.min(...finishes) < 0.001);
});

test('travel reverses with continuous velocity and settles at a new target', () => {
  let state = { position: 2, velocity: 1.65 };
  for (let i = 0; i < 600; i++) {
    const next = advanceTravel(state.position, state.velocity, -2, 1 / 60);
    assert(Math.abs(next.velocity - state.velocity) <= 3.8 / 60 + 1e-6);
    assert(next.position >= -2);
    state = next;
  }
  assert(Math.abs(state.position + 2) < 0.001);
});

test('skin weights stay finite, sum to one, and keep the four nearest bones', () => {
  // The nearest bone is listed last, so insertion order cannot pass this.
  const segs = [
    { bone: 15, a: [8, 0, 0], b: [8, 1, 0] },
    { bone: 14, a: [4, 0, 0], b: [4, 1, 0] },
    { bone: 13, a: [3, 0, 0], b: [3, 1, 0] },
    { bone: 12, a: [2, 0, 0], b: [2, 1, 0] },
    { bone: 11, a: [0, 1, 0], b: [0, 2, 0] },
    { bone: 10, a: [0, 0, 0], b: [0, 1, 0] },
  ];
  const onBone = weigh(0, 0.5, 0, segs, 0.02);
  assert.deepEqual(onBone.i, [10, 11, 12, 13]);
  assert.equal(onBone.w.length, 4);
  for (let k = 0; k < 4; k++) {
    assert(Number.isFinite(onBone.w[k]) && onBone.w[k] >= 0);
    if (k > 0) assert(onBone.w[k] <= onBone.w[k - 1]);
  }
  assert(Math.abs(onBone.w.reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
  assert(onBone.w[0] > 0.9);
  assert(!onBone.i.includes(14) && !onBone.i.includes(15));

  const alone = weigh(0, 0.5, 0, [segs[5]], 0.02);
  assert.deepEqual(alone.i, [10, 0, 0, 0]);
  assert(Math.abs(alone.w[0] - 1) < 1e-9);
  assert.equal(alone.w[1] + alone.w[2] + alone.w[3], 0);

  // Two segments of one bone keep a single influence, using the closer segment.
  const shared = weigh(0, 0.5, 0, [...segs, { bone: 10, a: [0, 0, 0], b: [0, 0.2, 0] }], 0.02);
  assert.equal(shared.i.filter((bone) => bone === 10).length, 1);
  assert(Math.abs(shared.w.reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
});

test('every age keeps a standing skeleton the sculpt and the rig can share', () => {
  // A new look without a matching head radius would sculpt NaNs. Both tables drive dims.
  assert.equal(LOOKS.length, HEAD_R.length);
  assert(LOOKS.length >= 2);
  let previousHeight = 0;
  for (let stage = 0; stage < LOOKS.length; stage++) {
    const d = dims(stage);
    assert.equal(d.H, LOOKS[stage].H);
    assert.equal(d.r, HEAD_R[stage]);
    assert.equal(d.b, LOOKS[stage].build);
    assert.equal(d.S, LOOKS[stage].shoulder);
    assert(d.H >= previousHeight, `height shrank at stage ${stage}`);
    previousHeight = d.H;
    // Feet clear the ground, and each joint sits above the one it bends.
    assert(d.ankleY > 0 && d.ankleY < d.kneeY && d.kneeY < d.hipY);
    assert(d.hipY < d.shJY && d.shJY < d.shY && d.shY < d.headY && d.headY < d.H);
    assert(d.wristY > d.ankleY && d.wristY < d.elbowY && d.elbowY < d.shJY);
    // Arms hang out past the hips, further at the wrist than at the elbow.
    assert(d.shZ > d.zL && d.elbowOut > 0 && d.wristOut > d.elbowOut);
    for (const value of [d.legLen, d.torsoLen, d.armR]) assert(Number.isFinite(value) && value > 0);
  }
  // Only the youngest stage uses the shorter leg fraction.
  const child = dims(0).legLen / dims(0).H;
  for (let stage = 1; stage < LOOKS.length; stage++) assert(dims(stage).legLen / dims(stage).H > child);
});

test('a sculpted sphere is closed, sits on the surface, and faces outward', () => {
  // The fallback body is this same pipeline: a signed distance, a smooth join, then marching cubes.
  const radius = 0.5;
  const field = sphere([0, 0, 0], radius);
  assert(field(0, 0, 0) < 0);
  assert(Math.abs(field(radius, 0, 0)) < 1e-12);
  assert(Math.abs(field(0, -radius, 0)) < 1e-12);
  assert(field(0, 0, radius + 0.25) > 0.2);
  // Equal distances dip by a quarter of the blend radius; a wide gap stays a hard minimum.
  assert(Math.abs(smin(0.2, 0.2, 0.16) - 0.16) < 1e-12);
  assert.equal(smin(1, -1, 0.2), -1);
  assert.equal(smin(0.4, -0.1, 0), -0.1);
  assert(smin(0.3, 0.5, 0.4) <= Math.min(0.3, 0.5));

  const geo = polygonize(field, [-1, -1, -1], [1, 1, 1], 0.2);
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const index = geo.getIndex();
  assert(pos.count > 20);
  assert(index && index.count >= 60 && index.count % 3 === 0);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const dist = Math.hypot(x, y, z);
    assert(Number.isFinite(dist) && Math.abs(dist - radius) < 0.12, `vertex ${dist} off the sphere`);
    const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
    assert(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-5);
    assert(nx * x + ny * y + nz * z > 0, 'vertex normal points into the sphere');
  }
  const idx = index.array;
  const edges = new Map();
  const edgeKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const ux = pos.getX(b) - ax, uy = pos.getY(b) - ay, uz = pos.getZ(b) - az;
    const wx = pos.getX(c) - ax, wy = pos.getY(c) - ay, wz = pos.getZ(c) - az;
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    const mx = (ax + pos.getX(b) + pos.getX(c)) / 3;
    const my = (ay + pos.getY(b) + pos.getY(c)) / 3;
    const mz = (az + pos.getZ(b) + pos.getZ(c)) / 3;
    assert(cx * mx + cy * my + cz * mz > 0, 'triangle winds inward');
    for (const [u, v] of [[a, b], [b, c], [c, a]]) edges.set(edgeKey(u, v), (edges.get(edgeKey(u, v)) ?? 0) + 1);
  }
  for (const count of edges.values()) assert.equal(count, 2);
});
