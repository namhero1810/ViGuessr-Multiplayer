'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const { getRegionsList } = require('./locations');
const { RoomManager } = require('./roomManager');

function createServer(options = {}) {
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: false },
  });

  const roomManager = new RoomManager({
    locationProvider: options.locationProvider,
    nowFn: options.nowFn,
    scheduleFn: options.scheduleFn,
    cancelScheduleFn: options.cancelScheduleFn,
    emptyRoomGraceMs: options.emptyRoomGraceMs,
    onRoundFinished: (code, result) => {
      io.to(code).emit('round:result', result.roundSummary);
      if (result.isMatchOver) {
        io.to(code).emit('match:ended', result.state);
      }
      io.to(code).emit('room:state', result.state);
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
    res.json({ regions: getRegionsList() });
  });

  function replyOk(ack, data) {
    if (typeof ack === 'function') ack({ ok: true, data });
  }

  function replyErr(ack, err) {
    const message = err && err.message ? err.message : 'Đã có lỗi xảy ra.';
    if (typeof ack === 'function') ack({ ok: false, error: message });
  }

  io.on('connection', (socket) => {
    socket.on('room:create', (payload = {}, ack) => {
      try {
        const res = roomManager.createRoom({
          socketId: socket.id,
          name: payload.name,
          token: payload.token,
        });
        socket.join(res.code);
        replyOk(ack, res);
        io.to(res.code).emit('room:state', res.state);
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
      } catch (err) {
        replyErr(ack, err);
      }
    });

    socket.on('room:settings', (payload = {}, ack) => {
      try {
        const state = roomManager.updateSettings(payload.code, socket.id, payload.settings);
        replyOk(ack, state);
        io.to(state.code).emit('room:state', state);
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
        io.to(state.code).emit('round:started', state);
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
        io.to(state.code).emit('round:started', state);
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

    socket.on('disconnect', () => {
      const info = roomManager.handleDisconnect(socket.id);
      if (info && !info.deleted && info.state) {
        io.to(info.code).emit('room:state', info.state);
        if (info.newHostName) {
          io.to(info.code).emit('room:toast', {
            message: `${info.newHostName} đã trở thành chủ phòng mới.`,
          });
        }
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
    roomManager.destroy();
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
    console.log(`ViGuessr Multiplayer server listening on http://localhost:${info.port}`);
  });
}

module.exports = { createServer };
