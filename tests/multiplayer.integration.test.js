'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: Client } = require('socket.io-client');
const { createServer } = require('../server/index');

function createMockLocationProvider() {
  let seq = 0;
  return async (regionCode, _exclude, opts = {}) => {
    seq += 1;
    return {
      id: `mock-pano-${seq}`,
      lat: 21.0285 + seq * 0.0002,
      lng: 105.8524 + seq * 0.0002,
      imageUrl: `https://example.com/pano-2048-${seq}.jpg`,
      fallbackUrl: `https://example.com/pano-orig-${seq}.jpg`,
      isPano: true,
      cityCode: regionCode === 'ALL' ? 'HN' : regionCode,
      districtCode: opts.districtCode || null,
    };
  };
}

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

test('Party Room: synced ROUND_PREPARING -> ROUND_ACTIVE barrier, anti-cheat, 2 rounds, play again', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
    prepareTimeoutMs: 5000,
    disableRateLimit: true,
  });
  const { port } = await server.start(0);

  const c1 = await connectClient(port);
  const c2 = await connectClient(port);
  const c3 = await connectClient(port);

  try {
    const created = await emitAck(c1, 'room:create', { name: 'HostPlayer' });
    const code = created.code;
    assert.equal(code.length, 6);

    await emitAck(c2, 'room:join', { code, name: 'Player2' });
    await emitAck(c3, 'room:join', { code, name: 'Player3' });

    await emitAck(c1, 'room:settings', {
      code,
      settings: { mode: 'party', region: 'HN', totalRounds: 2, roundDurationSec: 60 },
    });

    const prep1 = await emitAck(c1, 'game:start', { code });
    assert.equal(prep1.phase, 'ROUND_PREPARING');
    assert.equal(prep1.roundEndsAt, null);
    assert.equal(prep1.currentLocation.lat, undefined);

    // Only 2/3 ready -> must stay ROUND_PREPARING
    const r1Ready1 = await emitAck(c1, 'game:client_ready', { code });
    assert.equal(r1Ready1.activated, false);
    const r1Ready2 = await emitAck(c2, 'game:client_ready', { code });
    assert.equal(r1Ready2.activated, false);

    // 3rd client ready -> activates ROUND_ACTIVE for all!
    const startedPromise = waitForEvent(c1, 'round:started');
    const r1Ready3 = await emitAck(c3, 'game:client_ready', { code });
    assert.equal(r1Ready3.activated, true);
    const activeState = await startedPromise;
    assert.equal(activeState.phase, 'ROUND_ACTIVE');
    assert.ok(activeState.roundEndsAt > Date.now());
    assert.ok(typeof activeState.remainingMs === 'number' && activeState.remainingMs > 50000);

    const pingRes = await new Promise((resolve) => c1.emit('time:ping', 123.45, resolve));
    assert.equal(pingRes.clientSentPerf, 123.45);
    assert.ok(typeof pingRes.serverNow === 'number');

    // Round 1 guesses
    await emitAck(c1, 'game:submit_guess', { code, coord: { lat: 21.0287, lng: 105.8526 } });
    await emitAck(c2, 'game:submit_guess', { code, coord: { lat: 21.038, lng: 105.8552 } });
    const resultPromise = waitForEvent(c1, 'round:result');
    await emitAck(c3, 'game:submit_guess', { code, coord: { lat: 21.09, lng: 105.9 } });
    const r1Summary = await resultPromise;
    assert.equal(r1Summary.roundNumber, 1);
    assert.equal(r1Summary.results[0].name, 'HostPlayer');
    assert.equal(r1Summary.results[0].roundPoints, 5000);

    // Round 2
    await emitAck(c1, 'game:next_round', { code });
    await emitAck(c1, 'game:client_ready', { code });
    await emitAck(c2, 'game:client_ready', { code });
    await emitAck(c3, 'game:client_ready', { code });

    await emitAck(c1, 'game:submit_guess', { code, coord: { lat: 21.0289, lng: 105.8528 } });
    await emitAck(c2, 'game:submit_guess', { code, coord: { lat: 21.0289, lng: 105.8528 } });
    const matchEndedPromise = waitForEvent(c1, 'match:ended');
    await emitAck(c3, 'game:submit_guess', { code, coord: { lat: 21.0289, lng: 105.8528 } });
    const finalState = await matchEndedPromise;
    assert.equal(finalState.phase, 'MATCH_END');
    assert.equal(finalState.roundHistory.length, 2);

    const lobbyState = await emitAck(c1, 'game:play_again', { code });
    assert.equal(lobbyState.phase, 'LOBBY');
  } finally {
    c1.disconnect();
    c2.disconnect();
    c3.disconnect();
    await server.close();
  }
});

test('ROUND_PREPARING safety timeout auto-activates round if a player stalls', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
    prepareTimeoutMs: 120,
    disableRateLimit: true,
  });
  const { port } = await server.start(0);

  const p1 = await connectClient(port);
  const p2 = await connectClient(port);

  try {
    const created = await emitAck(p1, 'room:create', { name: 'Fast' });
    const code = created.code;
    await emitAck(p2, 'room:join', { code, name: 'Slow' });
    await emitAck(p1, 'game:start', { code });

    const startedPromise = waitForEvent(p1, 'round:started');
    await emitAck(p1, 'game:client_ready', { code });
    // p2 never sends client_ready -> 120ms safety timeout activates round
    const active = await startedPromise;
    assert.equal(active.phase, 'ROUND_ACTIVE');
  } finally {
    p1.disconnect();
    p2.disconnect();
    await server.close();
  }
});

test('District mode enforces polygon boundary and 1v1 Duels knockout works', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
    disableRateLimit: true,
  });
  const { port } = await server.start(0);

  const p1 = await connectClient(port);
  const p2 = await connectClient(port);

  try {
    const created = await emitAck(p1, 'room:create', { name: 'FighterA' });
    const code = created.code;
    await emitAck(p2, 'room:join', { code, name: 'FighterB' });

    await emitAck(p1, 'room:settings', {
      code,
      settings: {
        mode: 'duels',
        region: 'HN',
        district: 'HN_HOAN_KIEM',
        initialHp: 4000,
        roundDurationSec: 90,
      },
    });

    await emitAck(p1, 'game:start', { code });
    await emitAck(p1, 'game:client_ready', { code });
    await emitAck(p2, 'game:client_ready', { code });

    // Outside Hoan Kiem must be rejected
    await assert.rejects(
      emitAck(p1, 'game:submit_guess', {
        code,
        coord: { lat: 21.0205, lng: 105.7639 },
      }),
      /Quận Hoàn Kiếm/
    );

    const countdownEvent = waitForEvent(p2, 'round:countdown_triggered');
    const firstGuessRes = await emitAck(p1, 'game:submit_guess', {
      code,
      coord: { lat: 21.0287, lng: 105.8526 }, // inside Hoan Kiem, exact 5000
    });
    assert.equal(firstGuessRes.countdownTriggered, true);
    await countdownEvent;

    const matchEndPromise = waitForEvent(p1, 'match:ended');
    await emitAck(p2, 'game:submit_guess', {
      code,
      coord: { lat: 21.0365, lng: 105.8470 }, // ~1km away inside Hoan Kiem -> low pts -> KO!
    });
    const endState = await matchEndPromise;
    assert.equal(endState.phase, 'MATCH_END');
    const fighterB = endState.players.find((p) => p.name === 'FighterB');
    assert.equal(fighterB.hp, 0);
  } finally {
    p1.disconnect();
    p2.disconnect();
    await server.close();
  }
});

test('Host migration, chat, and /api/location endpoint work', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
    disableRateLimit: true,
  });
  const { port } = await server.start(0);

  const c1 = await connectClient(port);
  const c2 = await connectClient(port);

  try {
    const locRes = await fetch(`http://127.0.0.1:${port}/api/location?region=HN&district=HN_HOAN_KIEM`);
    assert.equal(locRes.status, 200);
    const locJson = await locRes.json();
    assert.equal(locJson.ok, true);
    assert.equal(locJson.location.districtCode, 'HN_HOAN_KIEM');

    const created = await emitAck(c1, 'room:create', { name: 'OriginalHost' });
    const code = created.code;
    await emitAck(c2, 'room:join', { code, name: 'NextHost' });

    const chatPromise = waitForEvent(c2, 'room:chat_message');
    await emitAck(c1, 'room:chat', { code, text: 'Chào anh em!' });
    const chatMsg = await chatPromise;
    assert.equal(chatMsg.text, 'Chào anh em!');

    const toastPromise = waitForEvent(c2, 'room:toast');
    c1.disconnect();
    const toast = await toastPromise;
    assert.match(toast.message, /NextHost/);
  } finally {
    c1.disconnect();
    c2.disconnect();
    await server.close();
  }
});
