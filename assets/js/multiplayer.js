'use strict';

(function () {
  const REGION_META = {
    HN: { name: 'Hà Nội', center: [21.0285, 105.8542], zoom: 12 },
    TPHCM: { name: 'TP. Hồ Chí Minh', center: [10.7769, 106.7009], zoom: 12 },
    DN: { name: 'Đà Nẵng', center: [16.0610, 108.2210], zoom: 12 },
    HUE: { name: 'Huế', center: [16.4637, 107.5909], zoom: 12 },
    HP: { name: 'Hải Phòng', center: [20.8561, 106.6822], zoom: 12 },
    ND: { name: 'Nam Định', center: [20.4275, 106.1684], zoom: 12 },
    ALL: { name: 'Toàn Việt Nam', center: [16.05, 106.5], zoom: 6 },
  };

  const state = {
    socket: null,
    playerId: null,
    playerToken: sessionStorage.getItem('vg_mp_token') || null,
    roomCode: null,
    room: null,
    clockOffsetMs: 0,
    timerInterval: null,
    panoViewer: null,
    currentImageId: null,
    minimap: null,
    minimapMarker: null,
    draftCoord: null,
    resultMap: null,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, isError = false) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.ceil(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function formatDistance(meters) {
    if (meters === null || meters === undefined) return 'Không đoán';
    if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
    return `${Math.round(meters)} m`;
  }

  function switchView(viewId) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(viewId).classList.add('active');
  }

  function emitAsync(event, payload) {
    return new Promise((resolve, reject) => {
      state.socket.emit(event, payload, (res) => {
        if (res && res.ok) resolve(res.data);
        else reject(new Error((res && res.error) || 'Lỗi kết nối máy chủ.'));
      });
    });
  }

  function getNickname() {
    const val = $('input-nickname').value.trim();
    if (val) localStorage.setItem('vg_mp_nick', val);
    return val || 'Người chơi';
  }

  function createColoredIcon(color, isAnswer = false) {
    if (isAnswer) {
      return L.divIcon({
        className: 'custom-pin-icon',
        html: `<div style="width:22px;height:22px;border-radius:50%;background:#10b981;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;font-size:12px;">★</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
    }
    return L.divIcon({
      className: 'custom-pin-icon',
      html: `<div style="width:16px;height:16px;border-radius:50%;background:${color};border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.6);"></div>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
  }

  function renderLobby(room) {
    switchView('view-lobby');
    const isHost = room.hostId === state.playerId;

    $('lobby-room-code').textContent = room.code;
    $('lobby-player-count').textContent = String(room.players.length);
    $('lobby-mode-pill').textContent =
      room.settings.mode === 'duels' ? '1v1 Duels' : 'Party Room';

    const listEl = $('lobby-player-list');
    listEl.innerHTML = '';
    for (const p of room.players) {
      const li = document.createElement('li');
      li.className = 'player-item';

      const left = document.createElement('div');
      left.className = 'player-left';

      const dot = document.createElement('span');
      dot.className = 'player-dot';
      dot.style.backgroundColor = p.color;

      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name + (p.id === state.playerId ? ' (Bạn)' : '');

      left.appendChild(dot);
      left.appendChild(nameSpan);

      const right = document.createElement('div');
      if (p.isHost) {
        const tag = document.createElement('span');
        tag.className = 'host-tag';
        tag.textContent = 'HOST';
        right.appendChild(tag);
      }
      if (!p.connected) {
        const off = document.createElement('span');
        off.className = 'offline-tag';
        off.textContent = ' (Mất kết nối)';
        right.appendChild(off);
      }

      li.appendChild(left);
      li.appendChild(right);
      listEl.appendChild(li);
    }

    // Sync settings controls
    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === room.settings.mode);
      btn.disabled = !isHost;
    });

    $('setting-region').value = room.settings.region;
    $('setting-rounds').value = String(room.settings.totalRounds);
    $('setting-hp').value = String(room.settings.initialHp);
    $('setting-duration').value = String(room.settings.roundDurationSec);
    $('setting-countdown').value = String(room.settings.guessCountdownSec);

    const isDuels = room.settings.mode === 'duels';
    $('group-total-rounds').style.display = isDuels ? 'none' : 'block';
    $('group-initial-hp').style.display = isDuels ? 'block' : 'none';
    $('group-countdown').style.display = isDuels ? 'none' : 'block';

    [
      'setting-region',
      'setting-rounds',
      'setting-hp',
      'setting-duration',
      'setting-countdown',
    ].forEach((id) => {
      $(id).disabled = !isHost;
    });

    $('host-only-hint').textContent = isHost
      ? 'Bạn là chủ phòng'
      : 'Chỉ chủ phòng được chỉnh';

    const connectedCount = room.players.filter((p) => p.connected).length;
    const startBtn = $('btn-start-game');
    const validMsg = $('start-validation-msg');

    if (!isHost) {
      startBtn.disabled = true;
      startBtn.textContent = 'ĐANG CHỜ CHỦ PHÒNG BẮT ĐẦU...';
      validMsg.textContent = '';
    } else if (isDuels && connectedCount !== 2) {
      startBtn.disabled = true;
      startBtn.textContent = 'BẮT ĐẦU TRẬN ĐẤU';
      validMsg.textContent = `1v1 Duels cần đúng 2 người chơi (hiện có ${connectedCount}).`;
    } else if (!isDuels && connectedCount < 2) {
      startBtn.disabled = true;
      startBtn.textContent = 'BẮT ĐẦU TRẬN ĐẤU';
      validMsg.textContent = 'Party Room cần ít nhất 2 người chơi để bắt đầu.';
    } else {
      startBtn.disabled = false;
      startBtn.textContent = 'BẮT ĐẦU TRẬN ĐẤU';
      validMsg.textContent = '';
    }

    renderChatMessages(room.chatMessages || []);
  }

  function renderChatMessages(messages) {
    const box = $('lobby-chat-messages');
    box.innerHTML = '';
    for (const msg of messages) {
      appendChatMessage(msg);
    }
  }

  function appendChatMessage(msg) {
    const box = $('lobby-chat-messages');
    const line = document.createElement('div');
    line.className = 'chat-line';

    const author = document.createElement('strong');
    author.style.color = msg.playerColor || '#5dd5a2';
    author.textContent = `${msg.playerName}:`;

    const text = document.createElement('span');
    text.textContent = msg.text;

    line.appendChild(author);
    line.appendChild(text);
    box.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }

  function destroyPanoViewer() {
    if (state.panoViewer) {
      try {
        state.panoViewer.destroy();
      } catch (_) {}
      state.panoViewer = null;
    }
  }

  function loadPanorama(locationData) {
    const panoEl = $('mp-pano');
    const loadingEl = $('mp-pano-loading');

    if (!locationData || !locationData.imageUrl) {
      loadingEl.classList.add('visible');
      return;
    }

    if (state.currentImageId === locationData.id && state.panoViewer) {
      return;
    }

    state.currentImageId = locationData.id;
    destroyPanoViewer();
    panoEl.innerHTML = '';
    loadingEl.classList.add('visible');

    try {
      if (window.PhotoSphereViewer && window.PhotoSphereViewer.Viewer) {
        const viewer = new window.PhotoSphereViewer.Viewer({
          container: panoEl,
          panorama: locationData.imageUrl,
          loadingImg: null,
          defaultYaw: 0,
          defaultZoomLvl: -96,
          navbar: ['zoom', 'fullscreen'],
          mousewheel: true,
          touchmoveTwoFingers: true,
        });

        viewer.addEventListener('panorama-loaded', () => {
          loadingEl.classList.remove('visible');
        });

        viewer.addEventListener('panorama-error', () => {
          loadingEl.classList.remove('visible');
          destroyPanoViewer();
          panoEl.innerHTML = `<img src="${locationData.imageUrl}" alt="Street View" style="width:100%;height:100%;object-fit:cover;" />`;
        });

        state.panoViewer = viewer;
      } else {
        loadingEl.classList.remove('visible');
        panoEl.innerHTML = `<img src="${locationData.imageUrl}" alt="Street View" style="width:100%;height:100%;object-fit:cover;" />`;
      }
    } catch (_) {
      loadingEl.classList.remove('visible');
      panoEl.innerHTML = `<img src="${locationData.imageUrl}" alt="Street View" style="width:100%;height:100%;object-fit:cover;" />`;
    }
  }

  function initOrResetMinimap(regionCode) {
    const meta = REGION_META[regionCode] || REGION_META.HN;
    if (state.minimap) {
      state.minimap.remove();
      state.minimap = null;
      state.minimapMarker = null;
    }
    state.draftCoord = null;

    const map = L.map('mp-minimap', {
      zoomControl: true,
      attributionControl: false,
    }).setView(meta.center, meta.zoom);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    map.on('click', (e) => {
      const me = state.room && state.room.players.find((p) => p.id === state.playerId);
      if (!state.room || state.room.phase !== 'ROUND_ACTIVE' || (me && me.lockedIn)) {
        return;
      }

      const coord = { lat: e.latlng.lat, lng: e.latlng.lng };
      state.draftCoord = coord;

      if (state.minimapMarker) {
        state.minimapMarker.setLatLng(e.latlng);
      } else {
        const myColor = (me && me.color) || '#5dd5a2';
        state.minimapMarker = L.marker(e.latlng, {
          icon: createColoredIcon(myColor, false),
        }).addTo(map);
      }

      const btn = $('btn-submit-guess');
      btn.disabled = false;
      btn.textContent = 'CHỐT VỊ TRÍ (SPACE)';

      state.socket.emit('game:draft_guess', {
        code: state.roomCode,
        coord,
      });
    });

    state.minimap = map;
    setTimeout(() => map.invalidateSize(), 150);
  }

  function updateGameHud(room) {
    const isDuels = room.settings.mode === 'duels';
    $('hud-party').style.display = isDuels ? 'none' : 'flex';
    $('hud-duels').style.display = isDuels ? 'grid' : 'none';

    const me = room.players.find((p) => p.id === state.playerId);

    if (!isDuels) {
      const regionName = (REGION_META[room.settings.region] || REGION_META.HN).name;
      $('hud-party-round').textContent = `Vòng ${room.roundNumber}/${room.settings.totalRounds}`;
      $('hud-party-region').textContent = regionName;
      const lockedCount = room.players.filter((p) => p.lockedIn).length;
      $('hud-party-locked').textContent = `Đã chốt: ${lockedCount}/${room.players.length}`;
      $('hud-party-score').textContent = `${me ? me.totalScore.toLocaleString() : 0} điểm`;
      $('hud-party-urgent').style.display = room.countdownTriggeredBy ? 'inline-block' : 'none';
    } else {
      const [p1, p2] = room.players;
      const maxHp = room.settings.initialHp || 6000;
      $('hud-duel-round').textContent = `Vòng ${room.roundNumber}`;
      $('hud-duel-mult').textContent = `x${(room.multiplier || 1).toFixed(1)}`;
      $('hud-duel-urgent').style.display = room.countdownTriggeredBy ? 'inline-block' : 'none';

      if (p1) {
        $('duel-p1-dot').style.backgroundColor = p1.color;
        $('duel-p1-name').textContent = p1.name + (p1.id === state.playerId ? ' (Bạn)' : '');
        $('duel-p1-lock').textContent = p1.lockedIn ? '✓ Đã chốt' : '';
        $('duel-p1-hp-bar').style.width = `${Math.max(0, Math.min(100, (p1.hp / maxHp) * 100))}%`;
        $('duel-p1-hp-text').textContent = `${p1.hp.toLocaleString()} HP`;
      }
      if (p2) {
        $('duel-p2-dot').style.backgroundColor = p2.color;
        $('duel-p2-name').textContent = p2.name + (p2.id === state.playerId ? ' (Bạn)' : '');
        $('duel-p2-lock').textContent = p2.lockedIn ? '✓ Đã chốt' : '';
        $('duel-p2-hp-bar').style.width = `${Math.max(0, Math.min(100, (p2.hp / maxHp) * 100))}%`;
        $('duel-p2-hp-text').textContent = `${p2.hp.toLocaleString()} HP`;
      }
    }

    const submitBtn = $('btn-submit-guess');
    if (me && me.lockedIn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'ĐÃ CHỐT! ĐANG CHỜ ĐỐI THỦ...';
    } else if (!state.draftCoord) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'CHỌN VỊ TRÍ ĐỂ CHỐT';
    }
  }

  function startSyncedTimer(room) {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }

    const tick = () => {
      if (!state.room || state.room.phase !== 'ROUND_ACTIVE' || !state.room.roundEndsAt) {
        return;
      }
      const adjustedNow = Date.now() + state.clockOffsetMs;
      const remainSec = Math.max(0, (state.room.roundEndsAt - adjustedNow) / 1000);
      const text = formatDuration(remainSec);

      const isUrgent = remainSec <= 15;
      const partyTimer = $('hud-party-timer');
      const duelTimer = $('hud-duel-timer');
      partyTimer.textContent = text;
      duelTimer.textContent = text;
      partyTimer.classList.toggle('urgent', isUrgent);
      duelTimer.classList.toggle('urgent', isUrgent);
    };

    tick();
    state.timerInterval = setInterval(tick, 250);
  }

  function renderResultMapForSummary(roundSummary) {
    if (state.resultMap) {
      state.resultMap.remove();
      state.resultMap = null;
    }

    const map = L.map('mp-result-map').setView(
      [roundSummary.trueLocation.lat, roundSummary.trueLocation.lng],
      13
    );
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    const trueLatLng = [roundSummary.trueLocation.lat, roundSummary.trueLocation.lng];
    const markers = [];

    const trueMarker = L.marker(trueLatLng, {
      icon: createColoredIcon('#10b981', true),
    })
      .addTo(map)
      .bindPopup(`<strong>Đáp án thật</strong> (${roundSummary.trueLocation.cityCode})`);
    markers.push(trueMarker);

    for (const r of roundSummary.results) {
      if (!r.guess) continue;
      const gLatLng = [r.guess.lat, r.guess.lng];
      const m = L.marker(gLatLng, {
        icon: createColoredIcon(r.color, false),
      })
        .addTo(map)
        .bindPopup(
          `<strong>${r.name}</strong><br/>Cách ${formatDistance(r.distanceMeters)} • +${r.roundPoints} điểm`
        );
      markers.push(m);

      L.polyline([gLatLng, trueLatLng], {
        color: r.color,
        weight: 2.5,
        dashArray: '6, 6',
      }).addTo(map);
    }

    const group = new L.featureGroup(markers);
    map.fitBounds(group.getBounds().pad(0.2));
    state.resultMap = map;
    setTimeout(() => map.invalidateSize(), 150);
  }

  function renderResultOrMatchEnd(room) {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
    destroyPanoViewer();
    state.currentImageId = null;

    switchView('view-result');
    const isHost = room.hostId === state.playerId;
    const isMatchEnd = room.phase === 'MATCH_END';
    const isDuels = room.settings.mode === 'duels';
    const summary = room.latestRoundSummary;

    $('result-title').textContent = isMatchEnd
      ? 'KẾT THÚC TRẬN ĐẤU'
      : `KẾT QUẢ VÒNG ${summary ? summary.roundNumber : room.roundNumber}`;

    const podiumBox = $('match-podium');
    const duelsBanner = $('duels-round-banner');
    const roundTabsEl = $('match-round-tabs');

    if (summary && summary.duelsSummary) {
      const ds = summary.duelsSummary;
      duelsBanner.style.display = 'block';
      if (ds.damage === 0) {
        duelsBanner.textContent = `Hòa điểm vòng này! Không ai bị trừ máu (Hệ số x${ds.multiplier.toFixed(1)}).`;
      } else {
        const winner = room.players.find((p) => p.id === ds.winnerOfRoundId);
        const loser = room.players.find((p) => p.id === ds.loserOfRoundId);
        duelsBanner.textContent = `${winner ? winner.name : 'Đấu thủ'} thắng vòng! Gây ${ds.damage.toLocaleString()} sát thương (x${ds.multiplier.toFixed(1)}) vào ${loser ? loser.name : 'đối thủ'}.`;
      }
    } else {
      duelsBanner.style.display = 'none';
    }

    if (isMatchEnd) {
      podiumBox.style.display = 'block';
      const winner = room.players.find((p) => p.id === room.matchWinnerId);
      if (isDuels) {
        podiumBox.innerHTML = `<h2>${winner ? `CHIẾN THẮNG: ${winner.name}` : 'HÒA TRẬN'}</h2><p>Trận 1v1 Duels kết thúc sau ${room.roundNumber} vòng.</p>`;
      } else {
        const sorted = [...room.players].sort((a, b) => b.totalScore - a.totalScore);
        podiumBox.innerHTML = `<h2>QUÁN QUÂN: ${sorted[0] ? sorted[0].name : ''}</h2><p>Tổng điểm: ${sorted[0] ? sorted[0].totalScore.toLocaleString() : 0} điểm</p>`;
      }
    } else {
      podiumBox.style.display = 'none';
    }

    // Round tabs on Match End
    if (isMatchEnd && Array.isArray(room.roundHistory) && room.roundHistory.length > 0) {
      roundTabsEl.style.display = 'flex';
      roundTabsEl.innerHTML = '';
      room.roundHistory.forEach((item, idx) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = `round-tab${idx === room.roundHistory.length - 1 ? ' active' : ''}`;
        tab.textContent = `Vòng ${item.roundNumber}`;
        tab.addEventListener('click', () => {
          roundTabsEl.querySelectorAll('.round-tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          renderResultMapForSummary(item);
        });
        roundTabsEl.appendChild(tab);
      });
    } else {
      roundTabsEl.style.display = 'none';
    }

    $('result-table-heading').textContent = isMatchEnd
      ? 'Bảng xếp hạng chung cuộc'
      : 'Chi tiết vòng này';

    const listEl = $('result-list');
    listEl.innerHTML = '';
    const rows = isMatchEnd
      ? [...room.players].sort((a, b) =>
          isDuels ? b.hp - a.hp : b.totalScore - a.totalScore
        )
      : summary
      ? summary.results
      : [];

    rows.forEach((r, idx) => {
      const row = document.createElement('div');
      row.className = 'result-row';

      const left = document.createElement('div');
      left.className = 'result-row-left';

      const dot = document.createElement('span');
      dot.className = 'player-dot';
      dot.style.backgroundColor = r.color;

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.style.fontWeight = '700';
      title.textContent = `#${idx + 1} ${r.name}`;

      const sub = document.createElement('div');
      sub.className = 'result-row-sub';
      sub.textContent = isMatchEnd
        ? isDuels
          ? `Còn ${r.hp.toLocaleString()} HP • Tổng ${r.totalScore.toLocaleString()} điểm`
          : `Tổng điểm: ${r.totalScore.toLocaleString()}`
        : `${formatDistance(r.distanceMeters)}${r.autoSubmitted ? ' (tự chốt)' : ''}`;

      info.appendChild(title);
      info.appendChild(sub);
      left.appendChild(dot);
      left.appendChild(info);

      const score = document.createElement('div');
      score.className = 'result-row-score';
      score.textContent = isMatchEnd
        ? isDuels
          ? `${r.hp.toLocaleString()} HP`
          : `${r.totalScore.toLocaleString()} đ`
        : `+${r.roundPoints.toLocaleString()} đ`;

      row.appendChild(left);
      row.appendChild(score);
      listEl.appendChild(row);
    });

    $('btn-next-round').style.display = !isMatchEnd && isHost ? 'block' : 'none';
    $('btn-play-again').style.display = isMatchEnd && isHost ? 'block' : 'none';
    $('waiting-host-msg').style.display = !isHost ? 'block' : 'none';

    if (summary) {
      renderResultMapForSummary(summary);
    }
  }

  function handleRoomState(room) {
    if (!room) return;
    const prevPhase = state.room ? state.room.phase : null;
    const prevRound = state.room ? state.room.roundNumber : 0;
    state.room = room;
    state.roomCode = room.code;

    if (room.serverNow) {
      state.clockOffsetMs = room.serverNow - Date.now();
    }

    if (room.phase === 'LOBBY') {
      destroyPanoViewer();
      state.currentImageId = null;
      renderLobby(room);
      return;
    }

    if (room.phase === 'LOADING_ROUND') {
      switchView('view-game');
      $('mp-pano-loading').classList.add('visible');
      return;
    }

    if (room.phase === 'ROUND_ACTIVE') {
      switchView('view-game');
      if (prevPhase !== 'ROUND_ACTIVE' || prevRound !== room.roundNumber) {
        initOrResetMinimap(room.settings.region);
      }
      loadPanorama(room.currentLocation);
      updateGameHud(room);
      startSyncedTimer(room);
      return;
    }

    if (room.phase === 'ROUND_RESULT' || room.phase === 'MATCH_END') {
      renderResultOrMatchEnd(room);
    }
  }

  function bindEvents() {
    const savedNick = localStorage.getItem('vg_mp_nick');
    if (savedNick) $('input-nickname').value = savedNick;

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    if (urlRoom) {
      $('input-room-code').value = urlRoom.toUpperCase();
    }

    $('btn-create-room').addEventListener('click', async () => {
      try {
        const res = await emitAsync('room:create', {
          name: getNickname(),
          token: state.playerToken,
        });
        state.playerId = res.playerId;
        state.playerToken = res.playerToken;
        sessionStorage.setItem('vg_mp_token', res.playerToken);
        history.replaceState(null, '', `?room=${res.code}`);
        handleRoomState(res.state);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-join-room').addEventListener('click', async () => {
      const code = $('input-room-code').value.trim().toUpperCase();
      if (!code) {
        showToast('Vui lòng nhập mã phòng 6 ký tự.', true);
        return;
      }
      try {
        const res = await emitAsync('room:join', {
          code,
          name: getNickname(),
          token: state.playerToken,
        });
        state.playerId = res.playerId;
        state.playerToken = res.playerToken;
        sessionStorage.setItem('vg_mp_token', res.playerToken);
        history.replaceState(null, '', `?room=${res.code}`);
        handleRoomState(res.state);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-copy-invite').addEventListener('click', async () => {
      const url = `${window.location.origin}/multiplayer.html?room=${state.roomCode}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast(`Đã copy link mời phòng ${state.roomCode}!`);
      } catch (_) {
        showToast(url);
      }
    });

    $('btn-leave-room').addEventListener('click', async () => {
      await emitAsync('room:leave', {});
      state.roomCode = null;
      state.room = null;
      history.replaceState(null, '', 'multiplayer.html');
      switchView('view-home');
    });

    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await emitAsync('room:settings', {
            code: state.roomCode,
            settings: { mode: btn.dataset.mode },
          });
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    const settingHandler = async () => {
      try {
        await emitAsync('room:settings', {
          code: state.roomCode,
          settings: {
            region: $('setting-region').value,
            totalRounds: Number($('setting-rounds').value),
            initialHp: Number($('setting-hp').value),
            roundDurationSec: Number($('setting-duration').value),
            guessCountdownSec: Number($('setting-countdown').value),
          },
        });
      } catch (err) {
        showToast(err.message, true);
      }
    };

    [
      'setting-region',
      'setting-rounds',
      'setting-hp',
      'setting-duration',
      'setting-countdown',
    ].forEach((id) => {
      $(id).addEventListener('change', settingHandler);
    });

    $('lobby-chat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('lobby-chat-input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      try {
        await emitAsync('room:chat', { code: state.roomCode, text });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-start-game').addEventListener('click', async () => {
      try {
        await emitAsync('game:start', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    const submitCurrentGuess = async () => {
      if (!state.draftCoord) return;
      try {
        await emitAsync('game:submit_guess', {
          code: state.roomCode,
          coord: state.draftCoord,
        });
      } catch (err) {
        showToast(err.message, true);
      }
    };

    $('btn-submit-guess').addEventListener('click', submitCurrentGuess);

    $('btn-toggle-pin-size').addEventListener('click', () => {
      $('minimap-dock').classList.toggle('expanded');
      if (state.minimap) {
        setTimeout(() => state.minimap.invalidateSize(), 220);
      }
    });

    $('btn-next-round').addEventListener('click', async () => {
      try {
        await emitAsync('game:next_round', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-play-again').addEventListener('click', async () => {
      try {
        await emitAsync('game:play_again', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (state.room && state.room.phase === 'ROUND_ACTIVE' && state.draftCoord) {
          e.preventDefault();
          submitCurrentGuess();
        }
      }
    });
  }

  function initSocket() {
    const socket = io();
    state.socket = socket;

    socket.on('room:state', (room) => handleRoomState(room));
    socket.on('room:chat_message', (msg) => appendChatMessage(msg));
    socket.on('room:toast', (payload) => {
      if (payload && payload.message) showToast(payload.message);
    });
    socket.on('round:countdown_triggered', () => {
      showToast('Có người vừa chốt! Còn 15 giây cuối!');
    });
    socket.on('round:loading', () => {
      if (state.room) {
        switchView('view-game');
        $('mp-pano-loading').classList.add('visible');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initSocket();
    bindEvents();
  });
})();
