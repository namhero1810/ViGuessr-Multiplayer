'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: Client } = require('socket.io-client');
const { createServer } = require('../server/index');
const {
  getLandmarks,
  pickWayfinderPair,
  calculateWayfinderScore,
  sanitizeShirt,
} = require('../server/wayfinderManager');
const { haversineMeters } = require('../server/scoring');

function connectClient(port) {
  return new Promise((resolve, reject) => {
    const socket = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      forceNew: true,
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.emit(event, payload, (res) => {
      if (res && res.ok) resolve(res.data);
      else reject(new Error((res && res.error) || `Failed on ${event}`));
    });
  });
}

function waitForEvent(socket, eventName) {
  return new Promise((resolve) => {
    socket.once(eventName, resolve);
  });
}

test('hanoi_landmarks.json has 35 valid landmarks and pickWayfinderPair stays in 1-2.6km range', () => {
  const landmarks = getLandmarks();
  assert.equal(landmarks.length, 35);
  const ids = new Set();
  for (const l of landmarks) {
    assert.ok(!ids.has(l.id), `Duplicate id ${l.id}`);
    ids.add(l.id);
    assert.ok(l.lat > 20.95 && l.lat < 21.1, `${l.id} lat out of Hanoi`);
    assert.ok(l.lng > 105.75 && l.lng < 105.92, `${l.id} lng out of Hanoi`);
  }

  for (let i = 0; i < 10; i += 1) {
    const pair = pickWayfinderPair();
    assert.notEqual(pair.start.id, pair.target.id);
    const d = haversineMeters(pair.start.lat, pair.start.lng, pair.target.lat, pair.target.lng);
    assert.ok(d >= 900 && d <= 2700, `Pair distance out of range: ${d}`);
  }
});

test('calculateWayfinderScore and sanitizeShirt behave correctly', () => {
  assert.equal(
    calculateWayfinderScore({ arrived: true, finishTimeMs: 30000, fastestFinishMs: 30000 }),
    5000
  );
  assert.equal(
    calculateWayfinderScore({ arrived: true, finishTimeMs: 40000, fastestFinishMs: 30000 }),
    4650
  );
  assert.ok(
    calculateWayfinderScore({ arrived: false, remainingMeters: 500, straightDistanceMeters: 1500 }) > 0
  );

  assert.deepEqual(sanitizeShirt({ color: '#ef4444', pattern: 'vn_flag' }), {
    color: '#ef4444',
    pattern: 'vn_flag',
  });
  assert.deepEqual(sanitizeShirt({ color: 'invalid', pattern: 'bad' }), {
    color: '#0ea5e9',
    pattern: 'solid',
  });
});

test('Wayfinder 3D multiplayer full flow: shirt customizer, anti-teleport, 20s countdown, route replay', async () => {
  let fakeNow = 1700000000000;
  const server = createServer({
    nowFn: () => fakeNow,
    emptyRoomGraceMs: 50,
    disableRateLimit: true,
  });
  const { port } = await server.start(0);

  const p1 = await connectClient(port);
  const p2 = await connectClient(port);

  try {
    const httpRes = await fetch(`http://127.0.0.1:${port}/wayfinder.html`);
    assert.equal(httpRes.status, 200);
    const apiRes = await fetch(`http://127.0.0.1:${port}/api/wayfinder/round`);
    assert.equal(apiRes.status, 200);
    const apiJson = await apiRes.json();
    assert.equal(apiJson.ok, true);
    assert.ok(apiJson.pair.target.name);

    const created = await emitAck(p1, 'wf:create', {
      name: 'Racer1',
      shirt: { color: '#ef4444', pattern: 'vn_flag' },
    });
    const code = created.code;
    assert.ok(code.startsWith('W'));

    await emitAck(p2, 'wf:join', {
      code,
      name: 'Racer2',
      shirt: { color: '#10b981', pattern: 'stripes' },
    });

    const avatarState = await emitAck(p2, 'wf:update_avatar', {
      code,
      shirt: { color: '#f59e0b', pattern: 'jersey' },
    });
    const racer2 = avatarState.players.find((p) => p.name === 'Racer2');
    assert.deepEqual(racer2.shirt, { color: '#f59e0b', pattern: 'jersey' });

    await emitAck(p1, 'wf:settings', {
      code,
      settings: { totalRounds: 1, roundDurationSec: 120, difficulty: 'normal' },
    });

    const started = await emitAck(p1, 'wf:start', { code });
    assert.equal(started.phase, 'RACE_ACTIVE');
    assert.ok(typeof started.remainingMs === 'number');

    const { start, target } = started.mission;

    // Teleport (>120 m/s in < 0.2s) must be rejected
    await assert.rejects(
      emitAck(p1, 'wf:progress', { code, lat: target.lat, lng: target.lng }),
      /Tốc độ di chuyển không hợp lệ/
    );

    // Move smoothly along realistic steps (fake clock advances 6s per step -> ~55 m/s)
    const steps = 6;
    let countdownTriggered = false;
    for (let s = 1; s <= steps; s += 1) {
      fakeNow += 6000;
      const frac = s / steps;
      const lat = start.lat + (target.lat - start.lat) * frac;
      const lng = start.lng + (target.lng - start.lng) * frac;
      const res = await emitAck(p1, 'wf:progress', { code, lat, lng });
      if (res.countdownTriggered) countdownTriggered = true;
    }
    assert.equal(countdownTriggered, true);

    // p2 also moves & arrives -> finishes round and returns route replay paths
    const resultPromise = waitForEvent(p1, 'wf:round_result');
    for (let s = 1; s <= steps; s += 1) {
      fakeNow += 6000;
      const frac = s / steps;
      const lat = start.lat + (target.lat - start.lat) * frac;
      const lng = start.lng + (target.lng - start.lng) * frac;
      await emitAck(p2, 'wf:progress', { code, lat, lng });
    }
    const summary = await resultPromise;
    assert.equal(summary.roundNumber, 1);
    assert.equal(summary.results.length, 2);
    assert.ok(summary.results[0].path.length >= 2);
    assert.equal(summary.results[0].arrived, true);
  } finally {
    p1.disconnect();
    p2.disconnect();
    await server.close();
  }
});
