'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const {
  getRegionsList,
  getRegionInfo,
  fetchMapillaryLocation,
  prewarmRegionUrls,
} = require('./locations');
const { getDistrict } = require('./districts');
const { RoomManager } = require('./roomManager');
const { WayfinderManager, pickWayfinderPair } = require('./wayfinderManager');
const { RateLimiter, getClientIp } = require('./rateLimit');

function parseAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw || !raw.trim()) return false;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function createServer(options = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: parseAllowedOrigins() },
  });

  const rateLimiter = new RateLimiter();
  const activeSocketsByIp = new Map();
  const locationFetcher = options.locationProvider || fetchMapillaryLocation;

  const roomManager = new RoomManager({
    locationProvider: locationFetcher,
    nowFn: options.nowFn,
    scheduleFn: options.scheduleFn,
    cancelScheduleFn: options.cancelScheduleFn,
    emptyRoomGraceMs: options.emptyRoomGraceMs,
    prepareTimeoutMs: options.prepareTimeoutMs,
    maxRooms: options.maxRooms,
    onRoundActivated: (code, state) => {
      io.to(code).emit('round:started', state);
      io.to(code).emit('room:state', state);
    },
    onRoundFinished: (code, result) => {
      io.to(code).emit('round:result', result.roundSummary);
      if (result.isMatchOver) {
        io.to(code).emit('match:ended', result.state);
      }
      io.to(code).emit('room:state', result.state);
    },
  });

  const wayfinderManager = new WayfinderManager({
    nowFn: options.nowFn,
    scheduleFn: options.scheduleFn,
    cancelScheduleFn: options.cancelScheduleFn,
    emptyRoomGraceMs: options.emptyRoomGraceMs,
    maxRooms: options.maxRooms,
    onRoundFinished: (code, result) => {
      io.to(code).emit('wf:round_result', result.roundSummary);
      io.to(code).emit('wf:state', result.state);
    },
  });

  const staticRoot = path.join(__dirname, '..');
  app.use(express.static(staticRoot));

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      rooms: roomManager.rooms.size,
      uptime: Math.round(process.uptime()),
    });
  });

  app.get('/api/regions', (_req, res) => {
    res.json({
      regions: getRegionsList(),
      tileUrl: process.env.MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    });
  });

  app.get('/api/wayfinder/round', (req, res) => {
    try {
      const excludeRaw = String(req.query.exclude || '').trim();
      const excludeIds = new Set(
        excludeRaw ? excludeRaw.split(',').map((s) => s.trim()).filter(Boolean) : []
      );
      const pair = pickWayfinderPair(excludeIds);
      return res.json({ ok: true, pair });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/location', async (req, res) => {
    const ip = getClientIp(req);
    if (!options.disableRateLimit) {
      const rl = rateLimiter.check(`loc:${ip}`, 40, 60 * 1000);
      if (!rl.allowed) {
        return res.status(429).json({
          ok: false,
          error: 'Bạn thao tác quá nhanh, vui lòng đợi vài giây.',
        });
      }
    }

    const region = String(req.query.region || 'HN').trim();
    const districtCode = req.query.district ? String(req.query.district).trim() : null;
    const excludeRaw = String(req.query.exclude || '').trim();
    const excludeIds = new Set(
      excludeRaw
        ? excludeRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(-60)
        : []
    );

    const excludeCoordsRaw = String(req.query.excludeCoords || '').trim();
    const excludeCoords = [];
    if (excludeCoordsRaw) {
      for (const pair of excludeCoordsRaw.split(';').slice(-30)) {
        const [latStr, lngStr] = pair.split(',');
        const lat = Number(latStr);
        const lng = Number(lngStr);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          excludeCoords.push({ lat, lng });
        }
      }
    }

    try {
      const loc = await locationFetcher(region, excludeIds, {
        districtCode,
        excludeCoords,
      });
      const district = districtCode ? getDistrict(districtCode) : null;
      const regionInfo = getRegionInfo(loc.cityCode || region);
      return res.json({
        ok: true,
        location: {
          ...loc,
          scaleMeters: district ? district.scaleMeters : regionInfo.scaleMeters,
        },
      });
    } catch (err) {
      return res.status(503).json({
        ok: false,
        error: err && err.message ? err.message : 'Không tải được địa điểm.',
      });
    }
  });

  function replyOk(ack, data) {
    if (typeof ack === 'function') ack({ ok: true, data });
  }

  function replyErr(ack, err) {
    const message = err && err.message ? err.message : 'Đã có lỗi xảy ra.';
    if (typeof ack === 'function') ack({ ok: false, error: message });
  }

  io.use((socket, next) => {
    if (options.disableRateLimit) return next();
    const ip = getClientIp(socket);
    const current = activeSocketsByIp.get(ip) || 0;
    if (current >= 15) {
      return next(new Error('Quá nhiều kết nối từ địa chỉ IP của bạn.'));
    }
    activeSocketsByIp.set(ip, current + 1);
    socket.data.clientIp = ip;
    return next();
  });

  io.on('connection', (socket) => {
    const ip = socket.data.clientIp || getClientIp(socket);

    socket.on('time:ping', (clientSentPerf, ack) => {
      if (typeof ack === 'function') {
        ack({ serverNow: Date.now(), clientSentPerf });
      }
    });

    socket.on('room:create', (payload = {}, ack) => {
      try {
        if (!options.disableRateLimit) {
          const rl = rateLimiter.check(`create:${ip}`, 10, 60 * 1000);
          if (!rl.allowed) {
            throw new Error('Bạn tạo phòng quá nhanh, vui lòng đợi ít giây.');
          }
        }
        const res = roomManager.createRoom({
          socketId: socket.id,
          name: payload.name,
          token: payload.token,
        });
        socket.join(res.code);
        replyOk(ack, res);
        io.to(res.code).emit('room:state', res.state);
        if (!options.locationProvider) {
          prewarmRegionUrls(res.state.settings.region, res.state.settings.district, 6).catch(() => {});
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('room:join', (payload = {}, ack) => {
      try {
        const res = roomManager.joinRoom({
          code: payload.code,
          socketId: socket.id,
          name: payload.name,
          token: payload.token,
        });
        socket.join(res.code);
        replyOk(ack, res);
        io.to(res.code).emit('room:state', res.state);
        if (!options.locationProvider) {
          prewarmRegionUrls(res.state.settings.region, res.state.settings.district, 6).catch(() => {});
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('room:settings', (payload = {}, ack) => {
      try {
        const state = roomManager.updateSettings(payload.code, socket.id, payload.settings);
        replyOk(ack, state);
        io.to(state.code).emit('room:state', state);
        if (!options.locationProvider && (payload.settings?.region || payload.settings?.district !== undefined)) {
          prewarmRegionUrls(state.settings.region, state.settings.district, 6).catch(() => {});
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('game:start', async (payload = {}, ack) => {
      try {
        const code = String(payload.code || '').trim().toUpperCase();
        io.to(code).emit('round:loading', { roundNumber: 1 });
        const { state } = await roomManager.startMatch(code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('round:preparing', state);
        io.to(state.code).emit('room:state', state);
      } catch (err) {
        const code = String(payload.code || '').trim().toUpperCase();
        const fallbackState = roomManager.getPublicRoomState(code);
        if (fallbackState) {
          io.to(code).emit('room:state', fallbackState);
        }
        replyErr(ack, err);
      }
    });

    socket.on('game:client_ready', (payload = {}, ack) => {
      try {
        const res = roomManager.markClientReady(payload.code, socket.id);
        replyOk(ack, res);
        if (res.ignored) return;
        const code = res.state.code;
        if (res.activated) {
          io.to(code).emit('round:started', res.state);
          io.to(code).emit('room:state', res.state);
        } else {
          io.to(code).emit('round:ready_progress', {
            readyCount: res.readyCount,
            totalCount: res.totalCount,
          });
          io.to(code).emit('room:state', res.state);
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('game:draft_guess', (payload = {}, ack) => {
      try {
        const res = roomManager.setDraftGuess(payload.code, socket.id, payload.coord);
        replyOk(ack, res);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('game:submit_guess', (payload = {}, ack) => {
      try {
        const res = roomManager.submitGuess(payload.code, socket.id, payload.coord);
        replyOk(ack, {
          playerId: res.playerId,
          countdownTriggered: res.countdownTriggered,
          roundEndsAt: res.roundEndsAt,
        });

        const code = res.state.code;
        io.to(code).emit('round:player_locked', {
          playerId: res.playerId,
          roundEndsAt: res.roundEndsAt,
        });

        if (res.countdownTriggered) {
          io.to(code).emit('round:countdown_triggered', {
            triggeredBy: res.playerId,
            roundEndsAt: res.roundEndsAt,
            remainingMs: res.remainingMs,
            serverNow: Date.now(),
          });
        }

        if (res.roundResult) {
          io.to(code).emit('round:result', res.roundResult.roundSummary);
          if (res.roundResult.isMatchOver) {
            io.to(code).emit('match:ended', res.roundResult.state);
          }
          io.to(code).emit('room:state', res.roundResult.state);
        } else {
          io.to(code).emit('room:state', res.state);
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('game:next_round', async (payload = {}, ack) => {
      try {
        const code = String(payload.code || '').trim().toUpperCase();
        io.to(code).emit('round:loading', {});
        const { state } = await roomManager.nextRound(code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('round:preparing', state);
        io.to(state.code).emit('room:state', state);
      } catch (err) {
        const code = String(payload.code || '').trim().toUpperCase();
        const fallbackState = roomManager.getPublicRoomState(code);
        if (fallbackState) {
          io.to(code).emit('room:state', fallbackState);
        }
        replyErr(ack, err);
      }
    });

    socket.on('game:play_again', (payload = {}, ack) => {
      try {
        const state = roomManager.playAgain(payload.code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('room:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('room:chat', (payload = {}, ack) => {
      try {
        if (!options.disableRateLimit) {
          const rl = rateLimiter.check(`chat:${socket.id}`, 20, 60 * 1000);
          if (!rl.allowed) {
            throw new Error('Bạn nhắn quá nhanh, vui lòng chậm lại.');
          }
        }
        const msg = roomManager.addChatMessage(payload.code, socket.id, payload.text);
        const code = String(payload.code || '').trim().toUpperCase();
        replyOk(ack, msg);
        io.to(code).emit('room:chat_message', msg);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('room:leave', (_payload, ack) => {
      const info = roomManager.leaveCurrentRoom(socket.id);
      if (info) {
        socket.leave(info.code);
        if (!info.deleted && info.state) {
          io.to(info.code).emit('room:state', info.state);
          if (info.newHostName) {
            io.to(info.code).emit('room:toast', {
              message: `${info.newHostName} đã trở thành chủ phòng mới.`,
            });
          }
        }
      }
      replyOk(ack, { left: true });
    });

    // --- Wayfinder 3D events ---
    socket.on('wf:create', (payload = {}, ack) => {
      try {
        const res = wayfinderManager.createRoom({
          socketId: socket.id,
          name: payload.name,
          token: payload.token,
          shirt: payload.shirt,
        });
        socket.join(res.code);
        replyOk(ack, res);
        io.to(res.code).emit('wf:state', res.state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:join', (payload = {}, ack) => {
      try {
        const res = wayfinderManager.joinRoom({
          code: payload.code,
          socketId: socket.id,
          name: payload.name,
          token: payload.token,
          shirt: payload.shirt,
        });
        socket.join(res.code);
        replyOk(ack, res);
        io.to(res.code).emit('wf:state', res.state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:update_avatar', (payload = {}, ack) => {
      try {
        const state = wayfinderManager.updateAvatar(payload.code, socket.id, payload.shirt);
        replyOk(ack, state);
        io.to(state.code).emit('wf:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:settings', (payload = {}, ack) => {
      try {
        const state = wayfinderManager.updateSettings(payload.code, socket.id, payload.settings);
        replyOk(ack, state);
        io.to(state.code).emit('wf:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:start', (payload = {}, ack) => {
      try {
        const state = wayfinderManager.startMatch(payload.code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('wf:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:progress', (payload = {}, ack) => {
      try {
        const res = wayfinderManager.reportProgress(payload.code, socket.id, payload);
        replyOk(ack, {
          justArrived: Boolean(res.justArrived),
          countdownTriggered: Boolean(res.countdownTriggered),
        });
        const code = res.state.code;
        if (res.countdownTriggered) {
          io.to(code).emit('wf:countdown_triggered', {
            remainingMs: res.remainingMs,
            roundEndsAt: res.roundEndsAt,
          });
        }
        if (res.roundResult) {
          io.to(code).emit('wf:round_result', res.roundResult.roundSummary);
          io.to(code).emit('wf:state', res.roundResult.state);
        } else if (res.justArrived) {
          io.to(code).emit('wf:state', res.state);
        }
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:next_round', (payload = {}, ack) => {
      try {
        const state = wayfinderManager.nextRound(payload.code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('wf:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:play_again', (payload = {}, ack) => {
      try {
        const state = wayfinderManager.playAgain(payload.code, socket.id);
        replyOk(ack, state);
        io.to(state.code).emit('wf:state', state);
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('wf:leave', (_payload, ack) => {
      const info = wayfinderManager.leaveCurrentRoom(socket.id);
      if (info) {
        socket.leave(info.code);
        if (!info.deleted && info.state) {
          io.to(info.code).emit('wf:state', info.state);
        }
      }
      replyOk(ack, { left: true });
    });

    socket.on('disconnect', () => {
      if (!options.disableRateLimit && socket.data.clientIp) {
        const prev = activeSocketsByIp.get(socket.data.clientIp) || 1;
        if (prev <= 1) activeSocketsByIp.delete(socket.data.clientIp);
        else activeSocketsByIp.set(socket.data.clientIp, prev - 1);
      }
      const info = roomManager.handleDisconnect(socket.id);
      if (info && !info.deleted && info.state) {
        io.to(info.code).emit('room:state', info.state);
        if (info.newHostName) {
          io.to(info.code).emit('room:toast', {
            message: `${info.newHostName} đã trở thành chủ phòng mới.`,
          });
        }
      }
      const wfInfo = wayfinderManager.handleDisconnect(socket.id);
      if (wfInfo && !wfInfo.deleted && wfInfo.state) {
        io.to(wfInfo.code).emit('wf:state', wfInfo.state);
      }
    });
  });

  async function start(port = process.env.PORT || 3000) {
    await new Promise((resolve) => {
      httpServer.listen(port, resolve);
    });
    const addr = httpServer.address();
    return {
      port: typeof addr === 'object' && addr ? addr.port : port,
      httpServer,
      io,
      roomManager,
    };
  }

  async function close() {
    rateLimiter.destroy();
    roomManager.destroy();
    wayfinderManager.destroy();
    await new Promise((resolve) => io.close(() => resolve()));
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
  }

  return { app, httpServer, io, roomManager, start, close };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer();
  server.start(port).then((info) => {
    console.log(`VNGUESSR server đang chạy tại http://localhost:${info.port}`);
    prewarmRegionUrls('HN', null, 6).catch(() => {});
    prewarmRegionUrls('TPHCM', null, 4).catch(() => {});
  });
}

module.exports = { createServer };
