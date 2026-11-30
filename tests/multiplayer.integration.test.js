'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: Client } = require('socket.io-client');
const { createServer } = require('../server/index');

function createMockLocationProvider() {
  let seq = 0;
  return async (regionCode) => {
    seq += 1;
    return {
      id: `mock-pano-${seq}`,
      lat: 21.0285 + seq * 0.001,
      lng: 105.8542 + seq * 0.001,
      imageUrl: `https://example.com/pano-${seq}.jpg`,
      isPano: true,
      cityCode: regionCode === 'ALL' ? 'HN' : regionCode,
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

test('Party Room full lifecycle: 3 players, anti-cheat, 2 rounds, play again', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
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

    const round1Started = await emitAck(c1, 'game:start', { code });
    assert.equal(round1Started.phase, 'ROUND_ACTIVE');
    assert.equal(round1Started.roundNumber, 1);
    // Anti-cheat check: true coordinates must NOT be exposed during active round
    assert.equal(round1Started.currentLocation.lat, undefined);
    assert.equal(round1Started.currentLocation.lng, undefined);
    assert.ok(round1Started.currentLocation.imageUrl);

    // Round 1 guesses: c1 is dead-on, c2 is ~1km away, c3 misses
    await emitAck(c1, 'game:submit_guess', {
      code,
      coord: { lat: 21.0295, lng: 105.8552 },
    });
    await emitAck(c2, 'game:submit_guess', {
      code,
      coord: { lat: 21.038, lng: 105.8552 },
    });

    const resultPromise = waitForEvent(c1, 'round:result');
    await emitAck(c3, 'game:submit_guess', {
      code,
      coord: { lat: 21.09, lng: 105.9 },
    });
    const r1Summary = await resultPromise;
    assert.equal(r1Summary.roundNumber, 1);
    assert.ok(r1Summary.trueLocation.lat);
    assert.equal(r1Summary.results[0].name, 'HostPlayer');
    assert.equal(r1Summary.results[0].roundPoints, 5000);

    // Round 2
    await emitAck(c1, 'game:next_round', { code });
    await emitAck(c1, 'game:submit_guess', {
      code,
      coord: { lat: 21.0305, lng: 105.8562 },
    });
    await emitAck(c2, 'game:submit_guess', {
      code,
      coord: { lat: 21.0305, lng: 105.8562 },
    });

    const matchEndedPromise = waitForEvent(c1, 'match:ended');
    await emitAck(c3, 'game:submit_guess', {
      code,
      coord: { lat: 21.0305, lng: 105.8562 },
    });
    const finalState = await matchEndedPromise;
    assert.equal(finalState.phase, 'MATCH_END');
    assert.equal(finalState.roundHistory.length, 2);

    // Play again returns cleanly to lobby
    const lobbyState = await emitAck(c1, 'game:play_again', { code });
    assert.equal(lobbyState.phase, 'LOBBY');
    assert.equal(lobbyState.players.length, 3);
  } finally {
    c1.disconnect();
    c2.disconnect();
    c3.disconnect();
    await server.close();
  }
});

test('1v1 Duels: 15s countdown trigger, HP deduction, multiplier, and knockout', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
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
        initialHp: 4000,
        roundDurationSec: 90,
      },
    });

    await emitAck(p1, 'game:start', { code });

    const countdownEvent = waitForEvent(p2, 'round:countdown_triggered');
    const firstGuessRes = await emitAck(p1, 'game:submit_guess', {
      code,
      coord: { lat: 21.0295, lng: 105.8552 }, // exact 5000 pts
    });
    assert.equal(firstGuessRes.countdownTriggered, true);
    await countdownEvent;

    const matchEndPromise = waitForEvent(p1, 'match:ended');
    await emitAck(p2, 'game:submit_guess', {
      code,
      coord: { lat: 21.09, lng: 105.9 }, // far away -> < 1000 pts -> >4000 damage -> instant KO!
    });
    const endState = await matchEndPromise;
    assert.equal(endState.phase, 'MATCH_END');
    const fighterA = endState.players.find((p) => p.name === 'FighterA');
    const fighterB = endState.players.find((p) => p.name === 'FighterB');
    assert.equal(fighterA.hp, 4000);
    assert.equal(fighterB.hp, 0);
    assert.equal(endState.matchWinnerId, fighterA.id);
  } finally {
    p1.disconnect();
    p2.disconnect();
    await server.close();
  }
});

test('Host migration and room chat work cleanly', async () => {
  const server = createServer({
    locationProvider: createMockLocationProvider(),
    emptyRoomGraceMs: 50,
  });
  const { port } = await server.start(0);

  const c1 = await connectClient(port);
  const c2 = await connectClient(port);

  try {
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
