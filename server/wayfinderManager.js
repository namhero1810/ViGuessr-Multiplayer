'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { haversineMeters } = require('./scoring');
const { PLAYER_COLORS } = require('./roomManager');

const LANDMARKS_PATH = path.join(__dirname, 'data', 'hanoi_landmarks.json');
let LANDMARKS = [];
try {
  LANDMARKS = JSON.parse(fs.readFileSync(LANDMARKS_PATH, 'utf8'));
} catch (_) {
  LANDMARKS = [];
}

const SHIRT_PATTERNS = ['solid', 'vn_flag', 'stripes', 'jersey'];
const DEFAULT_SHIRT = { color: '#0ea5e9', pattern: 'solid' };
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 16;

function getLandmarks() {
  return LANDMARKS;
}

function sanitizeShirt(shirt) {
  const rawColor = shirt && typeof shirt.color === 'string' ? shirt.color.trim() : '';
  const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : DEFAULT_SHIRT.color;
  const pattern =
    shirt && SHIRT_PATTERNS.includes(shirt.pattern) ? shirt.pattern : DEFAULT_SHIRT.pattern;
  return { color, pattern };
}

function sanitizeName(name) {
  const cleaned = String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 20);
  return cleaned || `Người chơi-${Math.floor(100 + Math.random() * 900)}`;
}

function generateRoomCode(existingRooms) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let code = 'W';
    for (let i = 0; i < 5; i += 1) {
      code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    }
    if (!existingRooms.has(code)) return code;
  }
  throw new Error('Không thể tạo mã phòng mới');
}

function pickWayfinderPair(excludeTargetIds = new Set()) {
  if (LANDMARKS.length < 2) {
    throw new Error('Không đủ dữ liệu địa danh Hà Nội.');
  }

  let availableTargets = LANDMARKS.filter((l) => !excludeTargetIds.has(l.id));
  if (availableTargets.length === 0) {
    availableTargets = LANDMARKS;
  }

  const target = availableTargets[Math.floor(Math.random() * availableTargets.length)];

  let startCandidates = LANDMARKS.filter((l) => {
    if (l.id === target.id) return false;
    const d = haversineMeters(l.lat, l.lng, target.lat, target.lng);
    return d >= 1000 && d <= 2600;
  });

  if (startCandidates.length === 0) {
    startCandidates = LANDMARKS.filter((l) => {
      if (l.id === target.id) return false;
      const d = haversineMeters(l.lat, l.lng, target.lat, target.lng);
      return d >= 600 && d <= 3800;
    });
  }

  if (startCandidates.length === 0) {
    startCandidates = LANDMARKS.filter((l) => l.id !== target.id);
  }

  const start = startCandidates[Math.floor(Math.random() * startCandidates.length)];
  const straightDistanceMeters = Math.round(
    haversineMeters(start.lat, start.lng, target.lat, target.lng)
  );

  return {
    start: { ...start },
    target: { ...target },
    straightDistanceMeters,
  };
}

function calculateWayfinderScore({
  arrived,
  finishTimeMs,
  fastestFinishMs,
  remainingMeters,
  straightDistanceMeters,
}) {
  if (arrived) {
    const deltaSec = Math.max(0, (finishTimeMs - fastestFinishMs) / 1000);
    return Math.max(1500, Math.min(5000, Math.round(5000 - deltaSec * 35)));
  }
  const denom = Math.max(500, straightDistanceMeters || 1500);
  const progress = Math.max(0, Math.min(1, 1 - (remainingMeters ?? denom) / denom));
  return Math.round(1200 * progress);
}

class WayfinderManager {
  constructor(options = {}) {
    this.nowFn = options.nowFn || (() => Date.now());
    this.scheduleFn = options.scheduleFn || ((fn, ms) => setTimeout(fn, ms));
    this.cancelScheduleFn = options.cancelScheduleFn || ((id) => clearTimeout(id));
    this.onRoundFinished = options.onRoundFinished || null;
    this.emptyRoomGraceMs = options.emptyRoomGraceMs ?? 30000;
    this.maxRooms = options.maxRooms ?? 500;

    this.rooms = new Map();
    this.socketToRoom = new Map();
  }

  destroy() {
    for (const room of this.rooms.values()) {
      this._clearRoomTimers(room);
    }
    this.rooms.clear();
    this.socketToRoom.clear();
  }

  _clearRoomTimers(room) {
    if (room.roundTimer) {
      this.cancelScheduleFn(room.roundTimer);
      room.roundTimer = null;
    }
    if (room.cleanupTimer) {
      this.cancelScheduleFn(room.cleanupTimer);
      room.cleanupTimer = null;
    }
  }

  _pickAvailableColor(room) {
    const used = new Set(Array.from(room.players.values()).map((p) => p.color));
    for (const color of PLAYER_COLORS) {
      if (!used.has(color)) return color;
    }
    return PLAYER_COLORS[room.players.size % PLAYER_COLORS.length];
  }

  createRoom({ socketId, name, token, shirt }) {
    if (this.rooms.size >= this.maxRooms) {
      throw new Error('Máy chủ hiện đang đầy phòng.');
    }

    this.leaveCurrentRoom(socketId);

    const code = generateRoomCode(this.rooms);
    const playerId = crypto.randomUUID();
    const playerToken = token || crypto.randomUUID();

    const player = {
      id: playerId,
      token: playerToken,
      socketId,
      name: sanitizeName(name),
      color: PLAYER_COLORS[0],
      shirt: sanitizeShirt(shirt),
      connected: true,
      totalScore: 0,
      currentPos: null,
      lastPosAt: 0,
      path: [],
      arrived: false,
      finishTimeMs: null,
    };

    const room = {
      code,
      phase: 'LOBBY',
      hostId: playerId,
      settings: {
        totalRounds: 3,
        roundDurationSec: 120,
        difficulty: 'normal',
        arrivalCountdownSec: 20,
      },
      players: new Map([[playerId, player]]),
      roundNumber: 0,
      usedTargetIds: new Set(),
      currentPair: null,
      roundStartedAt: null,
      roundEndsAt: null,
      countdownTriggeredBy: null,
      roundHistory: [],
      roundTimer: null,
      cleanupTimer: null,
      matchWinnerId: null,
    };

    this.rooms.set(code, room);
    this.socketToRoom.set(socketId, { code, playerId });

    return {
      code,
      playerId,
      playerToken,
      state: this.getPublicRoomState(code),
    };
  }

  joinRoom({ code, socketId, name, token, shirt }) {
    const normalizedCode = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(normalizedCode);
    if (!room) {
      throw new Error(`Không tìm thấy phòng "${normalizedCode}".`);
    }

    if (room.cleanupTimer) {
      this.cancelScheduleFn(room.cleanupTimer);
      room.cleanupTimer = null;
    }

    if (token) {
      for (const existing of room.players.values()) {
        if (existing.token === token) {
          this.leaveCurrentRoom(socketId, existing.id);
          existing.socketId = socketId;
          existing.connected = true;
          if (name && String(name).trim()) {
            existing.name = sanitizeName(name);
          }
          if (shirt) {
            existing.shirt = sanitizeShirt(shirt);
          }
          this.socketToRoom.set(socketId, { code: normalizedCode, playerId: existing.id });
          return {
            code: normalizedCode,
            playerId: existing.id,
            playerToken: existing.token,
            reconnected: true,
            state: this.getPublicRoomState(normalizedCode),
          };
        }
      }
    }

    if (room.phase !== 'LOBBY') {
      throw new Error('Cuộc đua đang diễn ra, không thể tham gia mới.');
    }
    if (room.players.size >= MAX_PLAYERS) {
      throw new Error(`Phòng đã đầy (tối đa ${MAX_PLAYERS} người).`);
    }

    this.leaveCurrentRoom(socketId);

    const playerId = crypto.randomUUID();
    const playerToken = token || crypto.randomUUID();
    const player = {
      id: playerId,
      token: playerToken,
      socketId,
      name: sanitizeName(name),
      color: this._pickAvailableColor(room),
      shirt: sanitizeShirt(shirt),
      connected: true,
      totalScore: 0,
      currentPos: null,
      lastPosAt: 0,
      path: [],
      arrived: false,
      finishTimeMs: null,
    };

    room.players.set(playerId, player);
    this.socketToRoom.set(socketId, { code: normalizedCode, playerId });

    return {
      code: normalizedCode,
      playerId,
      playerToken,
      reconnected: false,
      state: this.getPublicRoomState(normalizedCode),
    };
  }

  _requireMember(code, socketId) {
    const normalizedCode = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(normalizedCode);
    if (!room) throw new Error('Phòng không tồn tại.');
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping || mapping.code !== normalizedCode) {
      throw new Error('Bạn không thuộc phòng này.');
    }
    const player = room.players.get(mapping.playerId);
    if (!player) throw new Error('Không tìm thấy thông tin người chơi.');
    return { room, player };
  }

  updateAvatar(code, socketId, shirt) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.phase !== 'LOBBY') {
      throw new Error('Chỉ có thể đổi áo khi ở phòng chờ.');
    }
    player.shirt = sanitizeShirt(shirt);
    return this.getPublicRoomState(room.code);
  }

  updateSettings(code, socketId, patch = {}) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể thay đổi cài đặt.');
    }
    if (room.phase !== 'LOBBY') {
      throw new Error('Chỉ có thể đổi cài đặt khi ở phòng chờ.');
    }

    const next = { ...room.settings };
    if (patch.totalRounds !== undefined) {
      const r = Number(patch.totalRounds);
      if (Number.isInteger(r) && r >= 1 && r <= 10) next.totalRounds = r;
    }
    if (patch.roundDurationSec !== undefined) {
      const d = Number(patch.roundDurationSec);
      if (Number.isInteger(d) && d >= 45 && d <= 300) next.roundDurationSec = d;
    }
    if (patch.difficulty === 'normal' || patch.difficulty === 'hard') {
      next.difficulty = patch.difficulty;
    }
    room.settings = next;
    return this.getPublicRoomState(room.code);
  }

  startMatch(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể bắt đầu.');
    }
    if (room.phase !== 'LOBBY') {
      throw new Error('Cuộc đua đã bắt đầu.');
    }
    const connected = Array.from(room.players.values()).filter((p) => p.connected);
    if (connected.length < 2) {
      throw new Error('Phòng cần ít nhất 2 người chơi để bắt đầu.');
    }

    room.roundNumber = 0;
    room.usedTargetIds.clear();
    room.roundHistory = [];
    room.matchWinnerId = null;
    for (const p of room.players.values()) {
      p.totalScore = 0;
    }

    return this._startNextRoundInternal(room);
  }

  nextRound(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể chuyển vòng.');
    }
    if (room.phase !== 'ROUND_RESULT') {
      throw new Error('Chưa thể chuyển vòng lúc này.');
    }
    return this._startNextRoundInternal(room);
  }

  _startNextRoundInternal(room) {
    this._clearRoomTimers(room);
    const pair = pickWayfinderPair(room.usedTargetIds);
    room.usedTargetIds.add(pair.target.id);
    room.currentPair = pair;
    room.roundNumber += 1;
    room.phase = 'RACE_ACTIVE';

    const now = this.nowFn();
    room.roundStartedAt = now;
    room.roundEndsAt = now + room.settings.roundDurationSec * 1000;
    room.countdownTriggeredBy = null;

    for (const p of room.players.values()) {
      p.currentPos = { lat: pair.start.lat, lng: pair.start.lng };
      p.lastPosAt = now;
      p.path = [[pair.start.lat, pair.start.lng]];
      p.arrived = false;
      p.finishTimeMs = null;
    }

    room.roundTimer = this.scheduleFn(() => {
      const result = this.finishRound(room.code);
      if (result && typeof this.onRoundFinished === 'function') {
        this.onRoundFinished(room.code, result);
      }
    }, room.settings.roundDurationSec * 1000);

    return this.getPublicRoomState(room.code);
  }

  reportProgress(code, socketId, payload = {}) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.phase !== 'RACE_ACTIVE' || !room.currentPair) {
      return { ignored: true, state: this.getPublicRoomState(room.code) };
    }
    if (player.arrived) {
      return { arrived: true, ignored: true, state: this.getPublicRoomState(room.code) };
    }

    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error('Tọa độ không hợp lệ.');
    }

    const now = this.nowFn();
    if (player.currentPos) {
      const dist = haversineMeters(player.currentPos.lat, player.currentPos.lng, lat, lng);
      const dtSec = Math.max(0.15, (now - player.lastPosAt) / 1000);
      if (dist / dtSec > 120) {
        throw new Error('Tốc độ di chuyển không hợp lệ!');
      }
    }

    player.currentPos = { lat, lng };
    player.lastPosAt = now;

    const lastPt = player.path[player.path.length - 1];
    if (
      !lastPt ||
      haversineMeters(lastPt[0], lastPt[1], lat, lng) >= 15
    ) {
      if (player.path.length < 220) {
        player.path.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
      }
    }

    const target = room.currentPair.target;
    const distToTarget = haversineMeters(lat, lng, target.lat, target.lng);
    const arriveLimit = (target.arriveRadiusMeters || 65) + 15;

    let justArrived = false;
    let countdownTriggered = false;

    if (distToTarget <= arriveLimit) {
      justArrived = true;
      player.arrived = true;
      player.finishTimeMs = Math.max(0, now - room.roundStartedAt);

      const cdSec = room.settings.arrivalCountdownSec || 20;
      if (!room.countdownTriggeredBy && room.roundEndsAt - now > cdSec * 1000) {
        countdownTriggered = true;
        room.countdownTriggeredBy = player.id;
        room.roundEndsAt = now + cdSec * 1000;
        if (room.roundTimer) {
          this.cancelScheduleFn(room.roundTimer);
        }
        room.roundTimer = this.scheduleFn(() => {
          const result = this.finishRound(room.code);
          if (result && typeof this.onRoundFinished === 'function') {
            this.onRoundFinished(room.code, result);
          }
        }, cdSec * 1000);
      }
    }

    const connected = Array.from(room.players.values()).filter((p) => p.connected);
    const allArrived = connected.length > 0 && connected.every((p) => p.arrived);

    let roundResult = null;
    if (allArrived) {
      roundResult = this.finishRound(room.code);
    }

    return {
      justArrived,
      countdownTriggered,
      roundEndsAt: room.roundEndsAt,
      remainingMs: room.roundEndsAt ? Math.max(0, room.roundEndsAt - this.nowFn()) : null,
      roundResult,
      state: this.getPublicRoomState(room.code),
    };
  }

  finishRound(code) {
    const room = this.rooms.get(code);
    if (!room || room.phase !== 'RACE_ACTIVE' || !room.currentPair) {
      return null;
    }

    if (room.roundTimer) {
      this.cancelScheduleFn(room.roundTimer);
      room.roundTimer = null;
    }

    const { start, target, straightDistanceMeters } = room.currentPair;
    const arrivedTimes = Array.from(room.players.values())
      .filter((p) => p.arrived && typeof p.finishTimeMs === 'number')
      .map((p) => p.finishTimeMs);
    const fastestFinishMs = arrivedTimes.length > 0 ? Math.min(...arrivedTimes) : 0;

    const results = [];
    for (const p of room.players.values()) {
      const remainingMeters = p.arrived
        ? 0
        : p.currentPos
        ? haversineMeters(p.currentPos.lat, p.currentPos.lng, target.lat, target.lng)
        : straightDistanceMeters;

      const roundPoints = calculateWayfinderScore({
        arrived: p.arrived,
        finishTimeMs: p.finishTimeMs,
        fastestFinishMs,
        remainingMeters,
        straightDistanceMeters,
      });

      p.totalScore += roundPoints;

      results.push({
        playerId: p.id,
        name: p.name,
        color: p.color,
        shirt: p.shirt,
        arrived: p.arrived,
        finishTimeMs: p.finishTimeMs,
        remainingMeters: Math.round(remainingMeters),
        roundPoints,
        totalScore: p.totalScore,
        path: p.path,
      });
    }

    results.sort((a, b) => {
      if (a.arrived !== b.arrived) return a.arrived ? -1 : 1;
      if (a.arrived && b.arrived) return a.finishTimeMs - b.finishTimeMs;
      return b.roundPoints - a.roundPoints;
    });

    const isMatchOver = room.roundNumber >= room.settings.totalRounds;
    if (isMatchOver) {
      const sorted = Array.from(room.players.values()).sort(
        (a, b) => b.totalScore - a.totalScore
      );
      room.matchWinnerId = sorted[0] ? sorted[0].id : null;
    }

    const roundSummary = {
      roundNumber: room.roundNumber,
      start: { name: start.name, lat: start.lat, lng: start.lng },
      target: {
        name: target.name,
        district: target.district,
        address: target.address,
        lat: target.lat,
        lng: target.lng,
      },
      straightDistanceMeters,
      results,
    };

    room.roundHistory.push(roundSummary);
    room.phase = isMatchOver ? 'MATCH_END' : 'ROUND_RESULT';

    return {
      roundSummary,
      isMatchOver,
      state: this.getPublicRoomState(room.code),
    };
  }

  playAgain(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể chơi lại.');
    }
    this._clearRoomTimers(room);

    room.phase = 'LOBBY';
    room.roundNumber = 0;
    room.currentPair = null;
    room.roundStartedAt = null;
    room.roundEndsAt = null;
    room.countdownTriggeredBy = null;
    room.roundHistory = [];
    room.matchWinnerId = null;

    for (const [pid, p] of room.players.entries()) {
      if (!p.connected) {
        room.players.delete(pid);
      } else {
        p.totalScore = 0;
        p.currentPos = null;
        p.path = [];
        p.arrived = false;
        p.finishTimeMs = null;
      }
    }
    return this.getPublicRoomState(room.code);
  }

  leaveCurrentRoom(socketId, preservePlayerId = null) {
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping) return null;

    this.socketToRoom.delete(socketId);
    const room = this.rooms.get(mapping.code);
    if (!room) return null;
    if (preservePlayerId && mapping.playerId === preservePlayerId) return null;

    const player = room.players.get(mapping.playerId);
    if (!player) return null;

    room.players.delete(mapping.playerId);
    const wasHost = room.hostId === mapping.playerId;

    if (room.players.size === 0) {
      this._clearRoomTimers(room);
      this.rooms.delete(room.code);
      return { code: room.code, deleted: true };
    }

    let newHostName = null;
    if (wasHost) {
      const next =
        Array.from(room.players.values()).find((p) => p.connected) ||
        room.players.values().next().value;
      if (next) {
        room.hostId = next.id;
        newHostName = next.name;
      }
    }

    return {
      code: room.code,
      deleted: false,
      newHostName,
      state: this.getPublicRoomState(room.code),
    };
  }

  handleDisconnect(socketId) {
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping) return null;

    this.socketToRoom.delete(socketId);
    const room = this.rooms.get(mapping.code);
    if (!room) return null;

    const player = room.players.get(mapping.playerId);
    if (!player) return null;

    if (room.phase === 'LOBBY') {
      room.players.delete(mapping.playerId);
      const wasHost = room.hostId === mapping.playerId;
      if (room.players.size === 0) {
        this._clearRoomTimers(room);
        this.rooms.delete(room.code);
        return { code: room.code, deleted: true };
      }
      let newHostName = null;
      if (wasHost) {
        const next = room.players.values().next().value;
        if (next) {
          room.hostId = next.id;
          newHostName = next.name;
        }
      }
      return {
        code: room.code,
        deleted: false,
        newHostName,
        state: this.getPublicRoomState(room.code),
      };
    }

    player.connected = false;
    player.socketId = null;

    const wasHost = room.hostId === mapping.playerId;
    let newHostName = null;
    if (wasHost) {
      const next = Array.from(room.players.values()).find((p) => p.connected);
      if (next) {
        room.hostId = next.id;
        newHostName = next.name;
      }
    }

    const connected = Array.from(room.players.values()).filter((p) => p.connected);
    if (connected.length === 0) {
      if (!room.cleanupTimer) {
        room.cleanupTimer = this.scheduleFn(() => {
          const anyConn = Array.from(room.players.values()).some((p) => p.connected);
          if (!anyConn) {
            this._clearRoomTimers(room);
            this.rooms.delete(room.code);
          }
        }, this.emptyRoomGraceMs);
      }
    } else if (room.phase === 'RACE_ACTIVE' && connected.every((p) => p.arrived)) {
      const roundResult = this.finishRound(room.code);
      if (roundResult && typeof this.onRoundFinished === 'function') {
        this.onRoundFinished(room.code, roundResult);
      }
    }

    return {
      code: room.code,
      deleted: false,
      newHostName,
      state: this.getPublicRoomState(room.code),
    };
  }

  getPublicRoomState(code) {
    const room = this.rooms.get(String(code || '').trim().toUpperCase());
    if (!room) return null;

    const now = this.nowFn();
    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      shirt: p.shirt,
      connected: p.connected,
      isHost: p.id === room.hostId,
      totalScore: p.totalScore,
      arrived: p.arrived,
      finishTimeMs: p.finishTimeMs,
    }));

    let mission = null;
    if (room.currentPair) {
      const { start, target, straightDistanceMeters } = room.currentPair;
      mission = {
        start: { name: start.name, lat: start.lat, lng: start.lng },
        target:
          room.phase === 'RACE_ACTIVE'
            ? {
                id: target.id,
                name: target.name,
                district: room.settings.difficulty === 'normal' ? target.district : null,
                lat: target.lat,
                lng: target.lng,
                arriveRadiusMeters: target.arriveRadiusMeters,
              }
            : {
                id: target.id,
                name: target.name,
                district: target.district,
                address: target.address,
                lat: target.lat,
                lng: target.lng,
                arriveRadiusMeters: target.arriveRadiusMeters,
              },
        straightDistanceMeters,
      };
    }

    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      settings: { ...room.settings },
      players,
      roundNumber: room.roundNumber,
      mission,
      roundStartedAt: room.roundStartedAt,
      roundEndsAt: room.roundEndsAt,
      remainingMs:
        room.phase === 'RACE_ACTIVE' && room.roundEndsAt
          ? Math.max(0, room.roundEndsAt - now)
          : null,
      countdownTriggeredBy: room.countdownTriggeredBy,
      latestRoundSummary:
        room.roundHistory.length > 0
          ? room.roundHistory[room.roundHistory.length - 1]
          : null,
      roundHistory: room.phase === 'MATCH_END' ? room.roundHistory : undefined,
      matchWinnerId: room.matchWinnerId,
    };
  }
}

module.exports = {
  WayfinderManager,
  SHIRT_PATTERNS,
  DEFAULT_SHIRT,
  sanitizeShirt,
  getLandmarks,
  pickWayfinderPair,
  calculateWayfinderScore,
};
