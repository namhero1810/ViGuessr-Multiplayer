'use strict';

const crypto = require('crypto');
const { fetchMapillaryLocation, getRegionInfo, REGIONS } = require('./locations');
const { getDistrict, pointInPolygon } = require('./districts');
const { haversineMeters, calculateScore, getDuelsMultiplier, resolveDuelsRound } = require('./scoring');

const PLAYER_COLORS = [
  '#EF4444', // Red
  '#0284C7', // Sky Blue
  '#F59E0B', // Amber
  '#10B981', // Emerald
  '#8B5CF6', // Violet
  '#EC4899', // Pink
  '#06B6D4', // Cyan
  '#F97316', // Orange
  '#65A30D', // Lime
  '#4F46E5', // Indigo
  '#0D9488', // Teal
  '#E11D48', // Rose
  '#7C3AED', // Purple
  '#0EA5E9', // Light Blue
  '#C026D3', // Fuchsia
  '#CA8A04', // Yellow
];

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 16;

function generateRoomCode(existingRooms) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    }
    if (!existingRooms.has(code)) {
      return code;
    }
  }
  throw new Error('Không thể tạo mã phòng mới');
}

function sanitizeName(name) {
  const cleaned = String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 20);
  return cleaned || `Người chơi-${Math.floor(100 + Math.random() * 900)}`;
}

function isValidCoord(coord) {
  return (
    coord &&
    typeof coord.lat === 'number' &&
    typeof coord.lng === 'number' &&
    Number.isFinite(coord.lat) &&
    Number.isFinite(coord.lng) &&
    coord.lat >= -90 &&
    coord.lat <= 90 &&
    coord.lng >= -180 &&
    coord.lng <= 180
  );
}

class RoomManager {
  constructor(options = {}) {
    this.locationProvider = options.locationProvider || fetchMapillaryLocation;
    this.nowFn = options.nowFn || (() => Date.now());
    this.scheduleFn = options.scheduleFn || ((fn, ms) => setTimeout(fn, ms));
    this.cancelScheduleFn = options.cancelScheduleFn || ((id) => clearTimeout(id));
    this.onRoundActivated = options.onRoundActivated || null;
    this.onRoundFinished = options.onRoundFinished || null;
    this.emptyRoomGraceMs = options.emptyRoomGraceMs ?? 30000;
    this.prepareTimeoutMs = options.prepareTimeoutMs ?? 10000;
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
    if (room.prepareTimer) {
      this.cancelScheduleFn(room.prepareTimer);
      room.prepareTimer = null;
    }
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

  createRoom({ socketId, name, token }) {
    if (this.rooms.size >= this.maxRooms) {
      throw new Error('Máy chủ hiện đang đầy phòng, vui lòng thử lại sau ít phút.');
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
      connected: true,
      totalScore: 0,
      hp: 6000,
      currentGuess: null,
      draftGuess: null,
      lockedIn: false,
      lockedAt: null,
    };

    const room = {
      code,
      phase: 'LOBBY',
      hostId: playerId,
      settings: {
        mode: 'party',
        region: 'HN',
        district: null,
        totalRounds: 5,
        roundDurationSec: 60,
        guessCountdownSec: 15,
        initialHp: 6000,
        multiplierStartRound: 5,
      },
      players: new Map([[playerId, player]]),
      roundNumber: 0,
      usedImageIds: new Set(),
      recentMatchImageIds: [],
      usedCoords: [],
      currentLocation: null,
      prefetchedLocationPromise: null,
      readyPlayerIds: new Set(),
      prepareEndsAt: null,
      roundStartedAt: null,
      roundEndsAt: null,
      countdownTriggeredBy: null,
      countdownTriggeredAt: null,
      roundHistory: [],
      chatMessages: [],
      prepareTimer: null,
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

  joinRoom({ code, socketId, name, token }) {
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
      throw new Error('Trận đấu đang diễn ra, không thể tham gia mới.');
    }

    if (room.players.size >= MAX_PLAYERS) {
      throw new Error(`Phòng đã đầy (tối đa ${MAX_PLAYERS} người chơi).`);
    }

    if (room.settings.mode === 'duels' && room.players.size >= 2) {
      throw new Error('Phòng 1v1 Duels chỉ hỗ trợ tối đa 2 đấu thủ.');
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
      connected: true,
      totalScore: 0,
      hp: room.settings.initialHp,
      currentGuess: null,
      draftGuess: null,
      lockedIn: false,
      lockedAt: null,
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
    if (!room) {
      throw new Error('Phòng không tồn tại.');
    }
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping || mapping.code !== normalizedCode) {
      throw new Error('Bạn không thuộc phòng này.');
    }
    const player = room.players.get(mapping.playerId);
    if (!player) {
      throw new Error('Không tìm thấy thông tin người chơi.');
    }
    return { room, player };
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

    if (patch.mode === 'party' || patch.mode === 'duels') {
      if (patch.mode === 'duels' && room.players.size > 2) {
        throw new Error('Chế độ 1v1 Duels chỉ cho phép tối đa 2 người trong phòng.');
      }
      next.mode = patch.mode;
      if (next.mode === 'duels') {
        next.guessCountdownSec = 15;
      }
    }

    if (typeof patch.region === 'string' && REGIONS[patch.region]) {
      if (patch.region !== next.region) {
        next.district = null;
      }
      next.region = patch.region;
    }

    if (patch.district !== undefined) {
      if (patch.district === null || patch.district === '') {
        next.district = null;
      } else {
        const d = getDistrict(patch.district);
        if (d && d.cityCode === next.region) {
          next.district = d.code;
        } else {
          next.district = null;
        }
      }
    }

    if (next.region === 'ALL') {
      next.district = null;
    }

    if (patch.totalRounds !== undefined) {
      const rounds = Number(patch.totalRounds);
      if (Number.isInteger(rounds) && rounds >= 1 && rounds <= 20) {
        next.totalRounds = rounds;
      }
    }

    if (patch.roundDurationSec !== undefined) {
      const dur = Number(patch.roundDurationSec);
      if (Number.isInteger(dur) && dur >= 15 && dur <= 300) {
        next.roundDurationSec = dur;
      }
    }

    if (patch.guessCountdownSec !== undefined) {
      const cd = Number(patch.guessCountdownSec);
      if (cd === 0 || cd === 15 || cd === 10 || cd === 30) {
        next.guessCountdownSec = next.mode === 'duels' ? 15 : cd;
      }
    }

    if (patch.initialHp !== undefined) {
      const hp = Number(patch.initialHp);
      if (Number.isInteger(hp) && hp >= 1000 && hp <= 20000) {
        next.initialHp = hp;
      }
    }

    room.settings = next;
    for (const p of room.players.values()) {
      p.hp = next.initialHp;
    }

    return this.getPublicRoomState(room.code);
  }

  async startMatch(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể bắt đầu trận đấu.');
    }
    if (room.phase !== 'LOBBY') {
      throw new Error('Trận đấu đã bắt đầu rồi.');
    }

    const connectedPlayers = Array.from(room.players.values()).filter((p) => p.connected);
    if (room.settings.mode === 'duels') {
      if (connectedPlayers.length !== 2) {
        throw new Error('Phòng 1v1 Duels cần đúng 2 người chơi để bắt đầu.');
      }
    } else if (connectedPlayers.length < 2) {
      throw new Error('Phòng cần ít nhất 2 người chơi để bắt đầu.');
    }

    room.phase = 'LOADING_ROUND';
    room.roundNumber = 0;
    room.usedImageIds.clear();
    room.usedCoords = [];
    room.roundHistory = [];
    room.currentLocation = null;
    room.prefetchedLocationPromise = null;
    room.matchWinnerId = null;

    for (const p of room.players.values()) {
      p.totalScore = 0;
      p.hp = room.settings.initialHp;
      p.currentGuess = null;
      p.draftGuess = null;
      p.lockedIn = false;
      p.lockedAt = null;
    }

    return this._startNextRoundInternal(room);
  }

  async nextRound(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.hostId !== player.id) {
      throw new Error('Chỉ chủ phòng mới có thể chuyển vòng tiếp theo.');
    }
    if (room.phase !== 'ROUND_RESULT') {
      throw new Error('Chưa thể chuyển vòng ở trạng thái hiện tại.');
    }
    return this._startNextRoundInternal(room);
  }

  async _startNextRoundInternal(room) {
    this._clearRoomTimers(room);
    room.phase = 'LOADING_ROUND';

    let location = null;
    try {
      if (room.prefetchedLocationPromise) {
        const candidate = await room.prefetchedLocationPromise;
        room.prefetchedLocationPromise = null;
        if (candidate && !room.usedImageIds.has(String(candidate.id))) {
          location = candidate;
        }
      }
    } catch (_) {
      room.prefetchedLocationPromise = null;
      location = null;
    }

    const combinedExcludeIds = new Set([
      ...room.usedImageIds,
      ...room.recentMatchImageIds,
    ]);

    if (!location) {
      try {
        location = await this.locationProvider(
          room.settings.region,
          combinedExcludeIds,
          {
            districtCode: room.settings.district,
            excludeCoords: room.usedCoords.map((c) => ({ lat: c.lat, lng: c.lng })),
            excludeCities: room.usedCoords.slice(-2).map((c) => c.cityCode).filter(Boolean),
          }
        );
      } catch (err) {
        if (room.recentMatchImageIds.length > 0) {
          try {
            location = await this.locationProvider(
              room.settings.region,
              room.usedImageIds,
              {
                districtCode: room.settings.district,
                excludeCoords: room.usedCoords.map((c) => ({ lat: c.lat, lng: c.lng })),
                excludeCities: room.usedCoords.slice(-2).map((c) => c.cityCode).filter(Boolean),
              }
            );
          } catch (err2) {
            room.phase = room.roundNumber === 0 ? 'LOBBY' : 'ROUND_RESULT';
            throw err2;
          }
        } else {
          room.phase = room.roundNumber === 0 ? 'LOBBY' : 'ROUND_RESULT';
          throw err;
        }
      }
    }

    room.roundNumber += 1;
    const locIdStr = String(location.id);
    room.usedImageIds.add(locIdStr);
    room.recentMatchImageIds.push(locIdStr);
    if (room.recentMatchImageIds.length > 50) {
      room.recentMatchImageIds.shift();
    }
    room.usedCoords.push({
      lat: location.lat,
      lng: location.lng,
      cityCode: location.cityCode,
    });
    room.currentLocation = location;
    room.phase = 'ROUND_PREPARING';
    room.readyPlayerIds = new Set();
    room.roundStartedAt = null;
    room.roundEndsAt = null;
    room.countdownTriggeredBy = null;
    room.countdownTriggeredAt = null;

    for (const p of room.players.values()) {
      p.currentGuess = null;
      p.draftGuess = null;
      p.lockedIn = false;
      p.lockedAt = null;
    }

    const now = this.nowFn();
    room.prepareEndsAt = now + this.prepareTimeoutMs;
    room.prepareTimer = this.scheduleFn(() => {
      const state = this._activatePreparedRound(room);
      if (state && typeof this.onRoundActivated === 'function') {
        this.onRoundActivated(room.code, state);
      }
    }, this.prepareTimeoutMs);

    // Background prefetch for the following round
    const shouldPrefetch =
      room.settings.mode === 'duels' || room.roundNumber < room.settings.totalRounds;
    if (shouldPrefetch) {
      const usedSnapshot = new Set([
        ...room.usedImageIds,
        ...room.recentMatchImageIds,
      ]);
      const coordsSnapshot = room.usedCoords.map((c) => ({ lat: c.lat, lng: c.lng }));
      const citiesSnapshot = room.usedCoords.slice(-2).map((c) => c.cityCode).filter(Boolean);
      room.prefetchedLocationPromise = Promise.resolve()
        .then(() =>
          this.locationProvider(room.settings.region, usedSnapshot, {
            districtCode: room.settings.district,
            excludeCoords: coordsSnapshot,
            excludeCities: citiesSnapshot,
          })
        )
        .catch(() => null);
    }

    return {
      state: this.getPublicRoomState(room.code),
    };
  }

  markClientReady(code, socketId) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.phase !== 'ROUND_PREPARING') {
      return {
        activated: false,
        ignored: true,
        state: this.getPublicRoomState(room.code),
      };
    }

    room.readyPlayerIds.add(player.id);
    const connectedPlayers = Array.from(room.players.values()).filter((p) => p.connected);
    const allReady =
      connectedPlayers.length > 0 &&
      connectedPlayers.every((p) => room.readyPlayerIds.has(p.id));

    if (allReady) {
      const state = this._activatePreparedRound(room);
      return {
        activated: true,
        readyCount: connectedPlayers.length,
        totalCount: connectedPlayers.length,
        state,
      };
    }

    const readyCount = connectedPlayers.filter((p) => room.readyPlayerIds.has(p.id)).length;
    return {
      activated: false,
      readyCount,
      totalCount: connectedPlayers.length,
      state: this.getPublicRoomState(room.code),
    };
  }

  _activatePreparedRound(room) {
    if (!room || room.phase !== 'ROUND_PREPARING') {
      return null;
    }

    if (room.prepareTimer) {
      this.cancelScheduleFn(room.prepareTimer);
      room.prepareTimer = null;
    }
    room.prepareEndsAt = null;
    room.phase = 'ROUND_ACTIVE';

    const now = this.nowFn();
    room.roundStartedAt = now;
    room.roundEndsAt = now + room.settings.roundDurationSec * 1000;

    room.roundTimer = this.scheduleFn(() => {
      const result = this.finishRound(room.code);
      if (result && typeof this.onRoundFinished === 'function') {
        this.onRoundFinished(room.code, result);
      }
    }, room.settings.roundDurationSec * 1000);

    return this.getPublicRoomState(room.code);
  }

  _validateDistrictCoord(room, coord) {
    if (!room.settings.district) return;
    const d = getDistrict(room.settings.district);
    if (d && !pointInPolygon(coord.lat, coord.lng, d.polygon)) {
      throw new Error(`Vui lòng chọn vị trí bên trong ${d.name}!`);
    }
  }

  setDraftGuess(code, socketId, coord) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.phase !== 'ROUND_ACTIVE' || player.lockedIn) {
      return { ignored: true };
    }
    if (!isValidCoord(coord)) {
      throw new Error('Tọa độ không hợp lệ.');
    }
    this._validateDistrictCoord(room, coord);
    player.draftGuess = { lat: coord.lat, lng: coord.lng };
    return { ok: true };
  }

  submitGuess(code, socketId, coord) {
    const { room, player } = this._requireMember(code, socketId);
    if (room.phase !== 'ROUND_ACTIVE') {
      throw new Error('Vòng chơi hiện không mở nhận đáp án.');
    }
    if (player.lockedIn) {
      throw new Error('Bạn đã chốt đáp án cho vòng này rồi.');
    }

    const finalCoord = isValidCoord(coord) ? { lat: coord.lat, lng: coord.lng } : player.draftGuess;
    if (!finalCoord) {
      throw new Error('Vui lòng chọn một vị trí trên bản đồ trước khi chốt.');
    }
    this._validateDistrictCoord(room, finalCoord);

    const now = this.nowFn();
    player.currentGuess = finalCoord;
    player.draftGuess = finalCoord;
    player.lockedIn = true;
    player.lockedAt = now;

    let countdownTriggered = false;
    const countdownSec =
      room.settings.mode === 'duels' ? 15 : room.settings.guessCountdownSec;

    if (
      countdownSec > 0 &&
      !room.countdownTriggeredBy &&
      room.roundEndsAt - now > countdownSec * 1000
    ) {
      countdownTriggered = true;
      room.countdownTriggeredBy = player.id;
      room.countdownTriggeredAt = now;
      room.roundEndsAt = now + countdownSec * 1000;

      if (room.roundTimer) {
        this.cancelScheduleFn(room.roundTimer);
      }
      room.roundTimer = this.scheduleFn(() => {
        const result = this.finishRound(room.code);
        if (result && typeof this.onRoundFinished === 'function') {
          this.onRoundFinished(room.code, result);
        }
      }, countdownSec * 1000);
    }

    const activePlayers = Array.from(room.players.values()).filter((p) => p.connected);
    const allLocked = activePlayers.length > 0 && activePlayers.every((p) => p.lockedIn);

    let roundResult = null;
    if (allLocked) {
      roundResult = this.finishRound(room.code);
    }

    return {
      playerId: player.id,
      countdownTriggered,
      roundEndsAt: room.roundEndsAt,
      remainingMs: room.roundEndsAt ? Math.max(0, room.roundEndsAt - this.nowFn()) : null,
      allLocked,
      roundResult,
      state: this.getPublicRoomState(room.code),
    };
  }

  finishRound(code) {
    const room = this.rooms.get(code);
    if (!room || room.phase !== 'ROUND_ACTIVE' || !room.currentLocation) {
      return null;
    }

    if (room.roundTimer) {
      this.cancelScheduleFn(room.roundTimer);
      room.roundTimer = null;
    }

    const trueLoc = room.currentLocation;
    const district = room.settings.district ? getDistrict(room.settings.district) : null;
    const regionInfo = getRegionInfo(room.settings.region);
    const scaleMeters = district ? district.scaleMeters : regionInfo.scaleMeters;

    const results = [];
    for (const p of room.players.values()) {
      const usedGuess = p.currentGuess || p.draftGuess || null;
      const distMeters = usedGuess
        ? haversineMeters(usedGuess.lat, usedGuess.lng, trueLoc.lat, trueLoc.lng)
        : null;
      const roundPoints = calculateScore(distMeters, scaleMeters);
      p.totalScore += roundPoints;

      results.push({
        playerId: p.id,
        name: p.name,
        color: p.color,
        guess: usedGuess,
        autoSubmitted: Boolean(!p.currentGuess && p.draftGuess),
        distanceMeters: distMeters,
        roundPoints,
        totalScore: p.totalScore,
        hpBefore: p.hp,
        hpAfter: p.hp,
      });
    }

    results.sort((a, b) => b.roundPoints - a.roundPoints);

    let duelsSummary = null;
    let isMatchOver = false;

    if (room.settings.mode === 'duels') {
      const fighters = Array.from(room.players.values()).slice(0, 2);
      if (fighters.length === 2) {
        const fighterInputs = fighters.map((f) => {
          const r = results.find((item) => item.playerId === f.id);
          return {
            id: f.id,
            roundPoints: r ? r.roundPoints : 0,
            hp: f.hp,
          };
        });

        duelsSummary = resolveDuelsRound(
          fighterInputs,
          room.roundNumber,
          room.settings.multiplierStartRound
        );

        for (const f of fighters) {
          f.hp = duelsSummary.updatedHpById[f.id];
          const r = results.find((item) => item.playerId === f.id);
          if (r) {
            r.hpAfter = f.hp;
          }
        }

        isMatchOver = duelsSummary.isMatchOver;
        if (isMatchOver) {
          room.matchWinnerId = duelsSummary.matchWinnerId;
        }
      } else {
        isMatchOver = true;
      }
    } else {
      isMatchOver = room.roundNumber >= room.settings.totalRounds;
      if (isMatchOver) {
        const sorted = Array.from(room.players.values()).sort(
          (a, b) => b.totalScore - a.totalScore
        );
        room.matchWinnerId = sorted[0] ? sorted[0].id : null;
      }
    }

    const roundSummary = {
      roundNumber: room.roundNumber,
      trueLocation: {
        lat: trueLoc.lat,
        lng: trueLoc.lng,
        imageId: trueLoc.id,
        imageUrl: trueLoc.imageUrl,
        cityCode: trueLoc.cityCode,
        districtCode: trueLoc.districtCode || null,
      },
      multiplier: duelsSummary ? duelsSummary.multiplier : 1,
      duelsSummary,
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
      throw new Error('Chỉ chủ phòng mới có thể bắt đầu trận mới.');
    }
    this._clearRoomTimers(room);

    room.phase = 'LOBBY';
    room.roundNumber = 0;
    room.usedCoords = [];
    room.currentLocation = null;
    room.prefetchedLocationPromise = null;
    room.readyPlayerIds = new Set();
    room.prepareEndsAt = null;
    room.roundStartedAt = null;
    room.roundEndsAt = null;
    room.countdownTriggeredBy = null;
    room.countdownTriggeredAt = null;
    room.roundHistory = [];
    room.matchWinnerId = null;

    for (const [pid, p] of room.players.entries()) {
      if (!p.connected) {
        room.players.delete(pid);
      } else {
        p.totalScore = 0;
        p.hp = room.settings.initialHp;
        p.currentGuess = null;
        p.draftGuess = null;
        p.lockedIn = false;
        p.lockedAt = null;
      }
    }

    if (room.players.size > 0 && !room.players.has(room.hostId)) {
      room.hostId = room.players.keys().next().value;
    }

    return this.getPublicRoomState(room.code);
  }

  addChatMessage(code, socketId, text) {
    const { room, player } = this._requireMember(code, socketId);
    const cleaned = String(text || '').trim().slice(0, 200);
    if (!cleaned) {
      throw new Error('Tin nhắn trống.');
    }

    const msg = {
      id: crypto.randomUUID(),
      playerId: player.id,
      playerName: player.name,
      playerColor: player.color,
      text: cleaned,
      sentAt: this.nowFn(),
    };
    room.chatMessages.push(msg);
    if (room.chatMessages.length > 50) {
      room.chatMessages.shift();
    }
    return msg;
  }

  leaveCurrentRoom(socketId, preservePlayerId = null) {
    const mapping = this.socketToRoom.get(socketId);
    if (!mapping) return null;

    this.socketToRoom.delete(socketId);
    const room = this.rooms.get(mapping.code);
    if (!room) return null;

    if (preservePlayerId && mapping.playerId === preservePlayerId) {
      return null;
    }

    const player = room.players.get(mapping.playerId);
    if (!player) return null;

    room.players.delete(mapping.playerId);
    const wasHost = room.hostId === mapping.playerId;

    return this._afterPlayerLeft(room, wasHost, player.name);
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
      return this._afterPlayerLeft(room, wasHost, player.name);
    }

    player.connected = false;
    player.socketId = null;

    const wasHost = room.hostId === mapping.playerId;
    let newHostName = null;
    if (wasHost) {
      const nextConnected = Array.from(room.players.values()).find((p) => p.connected);
      if (nextConnected) {
        room.hostId = nextConnected.id;
        newHostName = nextConnected.name;
      }
    }

    const connectedPlayers = Array.from(room.players.values()).filter((p) => p.connected);
    if (connectedPlayers.length === 0) {
      this._scheduleEmptyCleanup(room);
    } else if (room.phase === 'ROUND_PREPARING') {
      if (connectedPlayers.every((p) => room.readyPlayerIds.has(p.id))) {
        const activatedState = this._activatePreparedRound(room);
        if (activatedState && typeof this.onRoundActivated === 'function') {
          this.onRoundActivated(room.code, activatedState);
        }
      }
    } else if (room.phase === 'ROUND_ACTIVE') {
      if (connectedPlayers.every((p) => p.lockedIn)) {
        const roundResult = this.finishRound(room.code);
        if (roundResult && typeof this.onRoundFinished === 'function') {
          this.onRoundFinished(room.code, roundResult);
        }
      }
    }

    return {
      code: room.code,
      deleted: false,
      newHostName,
      leftName: player.name,
      state: this.getPublicRoomState(room.code),
    };
  }

  _afterPlayerLeft(room, wasHost, leftName) {
    if (room.players.size === 0) {
      this._clearRoomTimers(room);
      this.rooms.delete(room.code);
      return { code: room.code, deleted: true, leftName };
    }

    let newHostName = null;
    if (wasHost) {
      const nextConnected =
        Array.from(room.players.values()).find((p) => p.connected) ||
        room.players.values().next().value;
      if (nextConnected) {
        room.hostId = nextConnected.id;
        newHostName = nextConnected.name;
      }
    }

    const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
    if (!anyConnected) {
      this._scheduleEmptyCleanup(room);
    }

    return {
      code: room.code,
      deleted: false,
      newHostName,
      leftName,
      state: this.getPublicRoomState(room.code),
    };
  }

  _scheduleEmptyCleanup(room) {
    if (room.cleanupTimer) return;
    room.cleanupTimer = this.scheduleFn(() => {
      const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
      if (!anyConnected) {
        this._clearRoomTimers(room);
        this.rooms.delete(room.code);
      }
    }, this.emptyRoomGraceMs);
  }

  getPublicRoomState(code) {
    const room = this.rooms.get(String(code || '').trim().toUpperCase());
    if (!room) return null;

    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      connected: p.connected,
      isHost: p.id === room.hostId,
      totalScore: p.totalScore,
      hp: p.hp,
      lockedIn: p.lockedIn,
      ready: room.readyPlayerIds.has(p.id),
    }));

    const hideCoords = room.phase === 'ROUND_PREPARING' || room.phase === 'ROUND_ACTIVE';
    const currentLocation = room.currentLocation
      ? hideCoords
        ? {
            id: room.currentLocation.id,
            previewUrl: room.currentLocation.previewUrl || room.currentLocation.imageUrl,
            imageUrl: room.currentLocation.imageUrl,
            originalUrl:
              room.currentLocation.originalUrl ||
              room.currentLocation.fallbackUrl ||
              room.currentLocation.imageUrl,
            fallbackUrl: room.currentLocation.fallbackUrl || room.currentLocation.imageUrl,
            isPano: room.currentLocation.isPano,
            cityCode: room.currentLocation.cityCode,
            districtCode: room.currentLocation.districtCode || null,
          }
        : {
            id: room.currentLocation.id,
            previewUrl: room.currentLocation.previewUrl || room.currentLocation.imageUrl,
            imageUrl: room.currentLocation.imageUrl,
            originalUrl:
              room.currentLocation.originalUrl ||
              room.currentLocation.fallbackUrl ||
              room.currentLocation.imageUrl,
            fallbackUrl: room.currentLocation.fallbackUrl || room.currentLocation.imageUrl,
            isPano: room.currentLocation.isPano,
            cityCode: room.currentLocation.cityCode,
            districtCode: room.currentLocation.districtCode || null,
            lat: room.currentLocation.lat,
            lng: room.currentLocation.lng,
          }
      : null;

    const multiplier =
      room.settings.mode === 'duels'
        ? getDuelsMultiplier(room.roundNumber || 1, room.settings.multiplierStartRound)
        : 1;

    const now = this.nowFn();
    const remainingMs =
      room.phase === 'ROUND_ACTIVE' && room.roundEndsAt
        ? Math.max(0, room.roundEndsAt - now)
        : null;
    const prepareRemainingMs =
      room.phase === 'ROUND_PREPARING' && room.prepareEndsAt
        ? Math.max(0, room.prepareEndsAt - now)
        : null;

    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      settings: { ...room.settings },
      players,
      roundNumber: room.roundNumber,
      multiplier,
      currentLocation,
      readyPlayerIds: Array.from(room.readyPlayerIds),
      prepareEndsAt: room.prepareEndsAt,
      prepareRemainingMs,
      roundStartedAt: room.roundStartedAt,
      roundEndsAt: room.roundEndsAt,
      remainingMs,
      countdownTriggeredBy: room.countdownTriggeredBy,
      countdownTriggeredAt: room.countdownTriggeredAt,
      serverNow: now,
      latestRoundSummary:
        room.roundHistory.length > 0
          ? room.roundHistory[room.roundHistory.length - 1]
          : null,
      roundHistory:
        room.phase === 'MATCH_END' ? room.roundHistory : undefined,
      matchWinnerId: room.matchWinnerId,
      chatMessages: room.chatMessages,
    };
  }
}

module.exports = {
  RoomManager,
  PLAYER_COLORS,
};
