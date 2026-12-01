'use strict';

(function () {
  const state = {
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    socket: null,
    regions: [],
    regionsByCode: {},
    districtsByCode: {},
    playerId: null,
    playerToken: sessionStorage.getItem('vg_mp_token') || null,
    roomCode: null,
    room: null,
    rttMs: 0,
    activeRoundDeadlinePerf: null,
    anchoredRoundNumber: 0,
    anchoredRoundEndsAt: null,
    prepareDeadlinePerf: null,
    timerInterval: null,
    prepareInterval: null,
    panoViewer: null,
    currentImageId: null,
    readySentForRound: 0,
    readyWatchdogTimer: null,
    minimap: null,
    minimapAreaKey: null,
    minimapMarker: null,
    draftCoord: null,
    resultMap: null,
    mapSize: 'compact',
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, isError = false) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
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

  function pointInPolygon(lat, lng, polygon) {
    if (!Array.isArray(polygon) || polygon.length < 3) return true;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const xi = polygon[i][0];
      const yi = polygon[i][1];
      const xj = polygon[j][0];
      const yj = polygon[j][1];
      const intersect =
        yi > lng !== yj > lng &&
        lat < ((xj - xi) * (lng - yi)) / (yj - yi + 1e-15) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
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
        html: `<div style="width:22px;height:22px;border-radius:50%;background:#10b981;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;font-size:12px;color:#fff;">★</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
    }
    return L.divIcon({
      className: 'custom-pin-icon',
      html: `<div style="width:16px;height:16px;border-radius:50%;background:${color};border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.45);"></div>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
  }

  function applyDistrictMask(map, district) {
    if (!district || !Array.isArray(district.polygon)) return;
    const vietnamOuterRing = [
      [8, 100],
      [8, 112],
      [24, 112],
      [24, 100],
    ];
    L.polygon([vietnamOuterRing, district.polygon], {
      stroke: false,
      fillColor: '#0c2340',
      fillOpacity: 0.62,
      interactive: false,
      noClip: true,
    }).addTo(map);

    const border = L.polygon(district.polygon, {
      color: '#0284c7',
      weight: 3,
      fillOpacity: 0,
      interactive: false,
      noClip: true,
    }).addTo(map);

    const bounds = border.getBounds();
    map.fitBounds(bounds, { padding: [16, 16] });
    map.setMaxBounds(bounds.pad(0.25));
  }

  function getAreaLabel(room) {
    const reg = state.regionsByCode[room.settings.region];
    const dist = room.settings.district
      ? state.districtsByCode[room.settings.district]
      : null;
    if (dist && reg) return `${dist.name} • ${reg.name}`;
    return reg ? reg.name : room.settings.region;
  }

  function populateDistrictSelect(regionCode, selectedDistrict) {
    const select = $('setting-district');
    const reg = state.regionsByCode[regionCode];
    const districts = (reg && reg.districts) || [];
    select.innerHTML = '';

    districts.forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.code;
      opt.textContent = d.name;
      select.appendChild(opt);
    });

    if (selectedDistrict && districts.some((d) => d.code === selectedDistrict)) {
      select.value = selectedDistrict;
    } else if (districts[0]) {
      select.value = districts[0].code;
    }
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
        tag.textContent = 'CHỦ PHÒNG';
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

    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === room.settings.mode);
      btn.disabled = !isHost;
    });

    const isDistrictMode = Boolean(room.settings.district);
    $('setting-scope').value = isDistrictMode ? 'district' : 'city';
    $('setting-region').value = room.settings.region;
    populateDistrictSelect(room.settings.region, room.settings.district);

    const reg = state.regionsByCode[room.settings.region];
    const hasDistricts = reg && Array.isArray(reg.districts) && reg.districts.length > 0;
    $('group-district').style.display = isDistrictMode && hasDistricts ? 'block' : 'none';

    $('setting-rounds').value = String(room.settings.totalRounds);
    $('setting-hp').value = String(room.settings.initialHp);
    $('setting-duration').value = String(room.settings.roundDurationSec);
    $('setting-countdown').value = String(room.settings.guessCountdownSec);

    const isDuels = room.settings.mode === 'duels';
    $('group-total-rounds').style.display = isDuels ? 'none' : 'block';
    $('group-initial-hp').style.display = isDuels ? 'block' : 'none';
    $('group-countdown').style.display = isDuels ? 'none' : 'block';

    [
      'setting-scope',
      'setting-region',
      'setting-district',
      'setting-rounds',
      'setting-hp',
      'setting-duration',
      'setting-countdown',
    ].forEach((id) => {
      $(id).disabled = !isHost;
    });

    const connectedCount = room.players.filter((p) => p.connected).length;
    const startBtn = $('btn-start-game');
    const validMsg = $('start-validation-msg');

    if (!isHost) {
      startBtn.disabled = true;
      startBtn.textContent = 'CHỜ CHỦ PHÒNG BẮT ĐẦU...';
      validMsg.textContent = '';
    } else if (isDuels && connectedCount !== 2) {
      startBtn.disabled = true;
      startBtn.textContent = 'BẮT ĐẦU TRẬN ĐẤU';
      validMsg.textContent = 'Phòng 1v1 Duels cần đúng 2 người chơi để bắt đầu.';
    } else if (!isDuels && connectedCount < 2) {
      startBtn.disabled = true;
      startBtn.textContent = 'BẮT ĐẦU TRẬN ĐẤU';
      validMsg.textContent = 'Phòng cần ít nhất 2 người chơi để bắt đầu';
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
    author.style.color = msg.playerColor || '#0284c7';
    author.textContent = `${msg.playerName}:`;

    const text = document.createElement('span');
    text.textContent = msg.text;

    line.appendChild(author);
    line.appendChild(text);
    box.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }

  function destroyPanoViewer() {
    if (state.readyWatchdogTimer) {
      clearTimeout(state.readyWatchdogTimer);
      state.readyWatchdogTimer = null;
    }
    if (state.panoViewer) {
      try {
        state.panoViewer.destroy();
      } catch (_) {}
      state.panoViewer = null;
    }
  }

  function notifyClientReady(roundNumber) {
    if (state.readyWatchdogTimer) {
      clearTimeout(state.readyWatchdogTimer);
      state.readyWatchdogTimer = null;
    }
    if (state.readySentForRound === roundNumber) return;
    state.readySentForRound = roundNumber;
    if (state.roomCode) {
      state.socket.emit('game:client_ready', { code: state.roomCode });
    }
  }

  let cachedMaxTexSize = null;
  function getMaxWebglTextureSize() {
    if (cachedMaxTexSize !== null) return cachedMaxTexSize;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (gl) {
        cachedMaxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
        return cachedMaxTexSize;
      }
    } catch (_) {}
    cachedMaxTexSize = 4096;
    return cachedMaxTexSize;
  }

  function scheduleHdUpgrade(viewer, locationData) {
    const fastUrl = locationData.previewUrl || locationData.imageUrl;
    const origUrl = locationData.originalUrl || locationData.fallbackUrl;
    const medUrl = locationData.imageUrl;
    const primaryUrl = getMaxWebglTextureSize() >= 8192 ? (origUrl || medUrl) : medUrl;
    const backupUrl = medUrl && medUrl !== primaryUrl ? medUrl : null;
    if (!primaryUrl || primaryUrl === fastUrl) return;

    const trySwap = (url, fallbackNext) => {
      const hdImg = new Image();
      hdImg.crossOrigin = 'anonymous';
      hdImg.onload = () => {
        if (state.currentImageId !== locationData.id || state.panoViewer !== viewer) return;
        try {
          const pos = viewer.getPosition();
          const zoom = viewer.getZoomLevel();
          viewer
            .setPanorama(url, {
              position: pos,
              zoom,
              transition: false,
              showLoader: false,
            })
            .catch(() => {
              if (fallbackNext) trySwap(fallbackNext, null);
            });
        } catch (_) {
          if (fallbackNext) trySwap(fallbackNext, null);
        }
      };
      hdImg.onerror = () => {
        if (fallbackNext) trySwap(fallbackNext, null);
      };
      hdImg.src = url;
    };

    trySwap(primaryUrl, backupUrl);
  }

  function loadPanorama(locationData, roundNumber) {
    const panoEl = $('mp-pano');
    const fastUrl = locationData && (locationData.previewUrl || locationData.imageUrl);
    if (!locationData || !fastUrl) return;
    if (state.currentImageId === locationData.id && state.panoViewer) return;

    state.currentImageId = locationData.id;
    destroyPanoViewer();
    panoEl.innerHTML = '';

    // 5s client watchdog guarantees no stalled WebGL driver ever blocks the room
    state.readyWatchdogTimer = setTimeout(() => {
      notifyClientReady(roundNumber);
    }, 5000);

    const mountFallback = (url) => {
      destroyPanoViewer();
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Ảnh đường phố 360°';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
      img.onload = () => notifyClientReady(roundNumber);
      img.onerror = () => notifyClientReady(roundNumber);
      panoEl.appendChild(img);
    };

    try {
      if (window.PhotoSphereViewer && window.PhotoSphereViewer.Viewer) {
        const viewer = new window.PhotoSphereViewer.Viewer({
          container: panoEl,
          panorama: fastUrl,
          loadingImg: null,
          defaultYaw: 0,
          defaultPitch: 0,
          defaultZoomLvl: 45,
          minFov: 28,
          maxFov: 75,
          fisheye: false,
          moveInertia: 0.75,
          navbar: ['zoom', 'fullscreen'],
          mousewheel: true,
          touchmoveTwoFingers: true,
        });

        let upgraded = false;
        const onLoaded = () => {
          notifyClientReady(roundNumber);
          if (!upgraded) {
            upgraded = true;
            scheduleHdUpgrade(viewer, locationData);
          }
        };

        viewer.addEventListener('ready', onLoaded);
        viewer.addEventListener('panorama-loaded', onLoaded);

        viewer.addEventListener('panorama-error', () => {
          mountFallback(locationData.fallbackUrl || locationData.imageUrl);
        });

        state.panoViewer = viewer;
      } else {
        mountFallback(fastUrl);
      }
    } catch (_) {
      mountFallback(fastUrl);
    }
  }

  function renderPreparingOverlay(room) {
    const loadingEl = $('mp-pano-loading');
    loadingEl.classList.add('visible');

    const connected = room.players.filter((p) => p.connected);
    const readyCount = connected.filter((p) => p.ready).length;
    $('mp-prepare-progress').textContent = `Đã sẵn sàng: ${readyCount}/${connected.length} người chơi`;

    const chipsEl = $('mp-prepare-players');
    chipsEl.innerHTML = '';
    connected.forEach((p) => {
      const chip = document.createElement('span');
      chip.className = `prep-chip${p.ready ? ' ready' : ''}`;
      chip.textContent = p.ready ? `✓ ${p.name}` : `... ${p.name}`;
      chipsEl.appendChild(chip);
    });

    if (typeof room.prepareRemainingMs === 'number') {
      state.prepareDeadlinePerf = performance.now() + Math.max(0, room.prepareRemainingMs);
    }

    if (state.prepareInterval) clearInterval(state.prepareInterval);
    const updateTimeoutText = () => {
      if (!state.room || state.room.phase !== 'ROUND_PREPARING' || !state.prepareDeadlinePerf) {
        $('mp-prepare-timeout').textContent = '';
        return;
      }
      const remain = Math.max(0, Math.ceil((state.prepareDeadlinePerf - performance.now()) / 1000));
      $('mp-prepare-timeout').textContent = `Tự bắt đầu sau ${remain}s`;
    };
    updateTimeoutText();
    state.prepareInterval = setInterval(updateTimeoutText, 250);
  }

  function hidePreparingOverlay() {
    if (state.prepareInterval) {
      clearInterval(state.prepareInterval);
      state.prepareInterval = null;
    }
    $('mp-pano-loading').classList.remove('visible');
  }

  function initOrResetMinimap(room) {
    const reg = state.regionsByCode[room.settings.region];
    const dist = room.settings.district
      ? state.districtsByCode[room.settings.district]
      : null;
    const areaKey = `${room.settings.region}:${room.settings.district || ''}`;
    const center = dist ? dist.center : reg ? reg.center : [21.0285, 105.8542];
    const zoom = dist ? 14 : reg ? reg.defaultZoom : 12;

    state.draftCoord = null;

    if (state.minimap && state.minimapAreaKey === areaKey) {
      if (state.minimapMarker) {
        state.minimap.removeLayer(state.minimapMarker);
        state.minimapMarker = null;
      }
      if (dist && Array.isArray(dist.polygon)) {
        const bounds = L.polygon(dist.polygon).getBounds();
        state.minimap.fitBounds(bounds, { padding: [16, 16] });
      } else {
        state.minimap.setView(center, zoom);
      }
      setTimeout(() => state.minimap.invalidateSize(), 120);
      return;
    }

    if (state.minimap) {
      state.minimap.remove();
      state.minimap = null;
      state.minimapMarker = null;
    }
    state.minimapAreaKey = areaKey;

    const map = L.map('mp-minimap', {
      zoomControl: true,
      attributionControl: false,
      renderer: L.svg({ padding: 2 }),
    }).setView(center, zoom);

    L.tileLayer(state.tileUrl, { maxZoom: 19 }).addTo(map);

    if (dist) {
      applyDistrictMask(map, dist);
    }

    map.on('click', (e) => {
      const me = state.room && state.room.players.find((p) => p.id === state.playerId);
      if (!state.room || state.room.phase !== 'ROUND_ACTIVE' || (me && me.lockedIn)) {
        return;
      }

      if (dist && !pointInPolygon(e.latlng.lat, e.latlng.lng, dist.polygon)) {
        showToast(`Vui lòng chọn bên trong ${dist.name}!`, true);
        return;
      }

      const coord = { lat: e.latlng.lat, lng: e.latlng.lng };
      state.draftCoord = coord;

      if (state.minimapMarker) {
        state.minimapMarker.setLatLng(e.latlng);
      } else {
        const myColor = (me && me.color) || '#0284c7';
        state.minimapMarker = L.marker(e.latlng, {
          icon: createColoredIcon(myColor, false),
        }).addTo(map);
      }

      const btn = $('btn-submit-guess');
      btn.disabled = false;
      btn.textContent = 'CHỐT VỊ TRÍ';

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
      $('hud-party-round').textContent = `Vòng ${room.roundNumber}/${room.settings.totalRounds}`;
      $('hud-party-region').textContent = getAreaLabel(room);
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
    if (room.phase === 'ROUND_PREPARING') {
      submitBtn.disabled = true;
      submitBtn.textContent = 'ĐANG CHỜ ĐỒNG BỘ...';
    } else if (me && me.lockedIn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'ĐÃ CHỐT VỊ TRÍ';
    } else if (!state.draftCoord) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'CHỌN VỊ TRÍ ĐỂ CHỐT';
    }
  }

  function syncActiveDeadline(room, force = false) {
    if (!room || room.phase !== 'ROUND_ACTIVE' || typeof room.remainingMs !== 'number') {
      return;
    }
    const oneWayMs = Math.min(Math.max(0, state.rttMs / 2), 1000);
    const candidateDeadline = performance.now() + Math.max(0, room.remainingMs - oneWayMs);

    const shouldReanchor =
      force ||
      state.activeRoundDeadlinePerf === null ||
      state.anchoredRoundNumber !== room.roundNumber ||
      state.anchoredRoundEndsAt !== room.roundEndsAt ||
      Math.abs(candidateDeadline - state.activeRoundDeadlinePerf) > 1500;

    if (shouldReanchor) {
      state.activeRoundDeadlinePerf = candidateDeadline;
      state.anchoredRoundNumber = room.roundNumber;
      state.anchoredRoundEndsAt = room.roundEndsAt;
    }
  }

  function startSyncedTimer(room) {
    syncActiveDeadline(room, false);
    if (state.timerInterval) {
      return;
    }

    const tick = () => {
      if (!state.room || state.room.phase !== 'ROUND_ACTIVE' || state.activeRoundDeadlinePerf === null) {
        return;
      }
      const remainSec = Math.max(0, (state.activeRoundDeadlinePerf - performance.now()) / 1000);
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
    state.timerInterval = setInterval(tick, 200);
  }

  function renderResultMapForSummary(roundSummary) {
    if (state.resultMap) {
      state.resultMap.remove();
      state.resultMap = null;
    }

    const map = L.map('mp-result-map', {
      attributionControl: false,
      renderer: L.svg({ padding: 2 }),
    }).setView(
      [roundSummary.trueLocation.lat, roundSummary.trueLocation.lng],
      13
    );
    L.tileLayer(state.tileUrl, { maxZoom: 19 }).addTo(map);

    if (roundSummary.trueLocation.districtCode) {
      const d = state.districtsByCode[roundSummary.trueLocation.districtCode];
      if (d) applyDistrictMask(map, d);
    }

    const trueLatLng = [roundSummary.trueLocation.lat, roundSummary.trueLocation.lng];
    const markers = [];

    const trueMarker = L.marker(trueLatLng, {
      icon: createColoredIcon('#10b981', true),
    })
      .addTo(map)
      .bindPopup(`<strong>Đáp án thật</strong>`);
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
    hidePreparingOverlay();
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
        duelsBanner.textContent = `Hòa điểm vòng này! (Hệ số x${ds.multiplier.toFixed(1)})`;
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
        podiumBox.innerHTML = `<h2>${winner ? `CHIẾN THẮNG: ${winner.name}` : 'HÒA TRẬN'}</h2>`;
      } else {
        const sorted = [...room.players].sort((a, b) => b.totalScore - a.totalScore);
        podiumBox.innerHTML = `<h2>QUÁN QUÂN: ${sorted[0] ? sorted[0].name : ''}</h2><p>Tổng điểm: ${sorted[0] ? sorted[0].totalScore.toLocaleString() : 0}</p>`;
      }
    } else {
      podiumBox.style.display = 'none';
    }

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
          ? `Còn ${r.hp.toLocaleString()} HP • ${r.totalScore.toLocaleString()} điểm`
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

    if (room.phase === 'LOBBY') {
      if (state.timerInterval) {
        clearInterval(state.timerInterval);
        state.timerInterval = null;
      }
      state.activeRoundDeadlinePerf = null;
      state.anchoredRoundNumber = 0;
      state.anchoredRoundEndsAt = null;
      hidePreparingOverlay();
      destroyPanoViewer();
      state.currentImageId = null;
      renderLobby(room);
      return;
    }

    if (room.phase === 'LOADING_ROUND') {
      switchView('view-game');
      $('mp-pano-loading').classList.add('visible');
      $('mp-prepare-progress').textContent = 'Đang tìm ảnh 360°...';
      return;
    }

    if (room.phase === 'ROUND_PREPARING') {
      switchView('view-game');
      if (prevPhase !== 'ROUND_PREPARING' || prevRound !== room.roundNumber) {
        state.readySentForRound = 0;
        loadPanorama(room.currentLocation, room.roundNumber);
        initOrResetMinimap(room);
      }
      updateGameHud(room);
      renderPreparingOverlay(room);
      return;
    }

    if (room.phase === 'ROUND_ACTIVE') {
      switchView('view-game');
      hidePreparingOverlay();
      loadPanorama(room.currentLocation, room.roundNumber);
      if (prevRound !== room.roundNumber || !state.minimap) {
        initOrResetMinimap(room);
      }
      updateGameHud(room);
      startSyncedTimer(room);
      return;
    }

    if (room.phase === 'ROUND_RESULT' || room.phase === 'MATCH_END') {
      renderResultOrMatchEnd(room);
    }
  }

  function setMinimapSize(size) {
    state.mapSize = size;
    const dock = $('minimap-dock');
    dock.classList.remove('size-medium', 'size-full');
    if (size === 'medium') dock.classList.add('size-medium');
    if (size === 'full') dock.classList.add('size-full');

    document.querySelectorAll('.size-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.size === size);
    });

    if (state.minimap) {
      setTimeout(() => state.minimap.invalidateSize(), 220);
    }
  }

  async function loadRegionsMeta() {
    try {
      const res = await fetch('/api/regions');
      const data = await res.json();
      if (data && data.tileUrl) state.tileUrl = data.tileUrl;
      if (data && Array.isArray(data.regions)) {
        state.regions = data.regions;
        data.regions.forEach((r) => {
          state.regionsByCode[r.code] = r;
          (r.districts || []).forEach((d) => {
            state.districtsByCode[d.code] = d;
          });
        });
      }
    } catch (_) {}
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
        showToast('Vui lòng nhập mã phòng.', true);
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
        showToast(`Đã sao chép link mời phòng ${state.roomCode}!`);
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

    const sendSettings = async (patch) => {
      try {
        await emitAsync('room:settings', {
          code: state.roomCode,
          settings: patch,
        });
      } catch (err) {
        showToast(err.message, true);
      }
    };

    $('setting-scope').addEventListener('change', () => {
      const scope = $('setting-scope').value;
      let region = $('setting-region').value;
      if (scope === 'district') {
        if (region === 'ALL') region = 'HN';
        const reg = state.regionsByCode[region];
        const firstDist = reg && reg.districts && reg.districts[0] ? reg.districts[0].code : null;
        sendSettings({ region, district: firstDist });
      } else {
        sendSettings({ district: null });
      }
    });

    $('setting-region').addEventListener('change', () => {
      const region = $('setting-region').value;
      const scope = $('setting-scope').value;
      if (scope === 'district' && region !== 'ALL') {
        const reg = state.regionsByCode[region];
        const firstDist = reg && reg.districts && reg.districts[0] ? reg.districts[0].code : null;
        sendSettings({ region, district: firstDist });
      } else {
        sendSettings({ region, district: null });
      }
    });

    $('setting-district').addEventListener('change', () => {
      sendSettings({ district: $('setting-district').value || null });
    });

    ['setting-rounds', 'setting-hp', 'setting-duration', 'setting-countdown'].forEach((id) => {
      $(id).addEventListener('change', () => {
        sendSettings({
          totalRounds: Number($('setting-rounds').value),
          initialHp: Number($('setting-hp').value),
          roundDurationSec: Number($('setting-duration').value),
          guessCountdownSec: Number($('setting-countdown').value),
        });
      });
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

    document.querySelectorAll('.size-btn').forEach((btn) => {
      btn.addEventListener('click', () => setMinimapSize(btn.dataset.size));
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
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        if (state.room && state.room.phase === 'ROUND_ACTIVE' && state.draftCoord) {
          e.preventDefault();
          submitCurrentGuess();
        }
      } else if (e.key === 'm' || e.key === 'M') {
        if (state.room && (state.room.phase === 'ROUND_ACTIVE' || state.room.phase === 'ROUND_PREPARING')) {
          const order = ['compact', 'medium', 'full'];
          const next = order[(order.indexOf(state.mapSize) + 1) % order.length];
          setMinimapSize(next);
        }
      }
    });
  }

  function measureRtt(socket) {
    let bestRtt = Infinity;
    let samples = 0;
    const sampleOnce = () => {
      const t0 = performance.now();
      socket.emit('time:ping', t0, () => {
        const rtt = performance.now() - t0;
        if (rtt < bestRtt) {
          bestRtt = rtt;
          state.rttMs = rtt;
        }
        samples += 1;
        if (samples < 3) {
          setTimeout(sampleOnce, 300);
        }
      });
    };
    sampleOnce();
  }

  function initSocket() {
    const socket = io();
    state.socket = socket;

    socket.on('connect', () => {
      measureRtt(socket);
    });
    socket.on('room:state', (room) => handleRoomState(room));
    socket.on('room:chat_message', (msg) => appendChatMessage(msg));
    socket.on('room:toast', (payload) => {
      if (payload && payload.message) showToast(payload.message);
    });
    socket.on('round:countdown_triggered', (payload) => {
      if (payload && typeof payload.remainingMs === 'number') {
        const oneWayMs = Math.min(Math.max(0, state.rttMs / 2), 1000);
        state.activeRoundDeadlinePerf =
          performance.now() + Math.max(0, payload.remainingMs - oneWayMs);
        state.anchoredRoundEndsAt = payload.roundEndsAt;
      }
      showToast('Có người vừa chốt! Còn 15 giây cuối!');
    });
    socket.on('round:loading', () => {
      if (state.room) {
        switchView('view-game');
        $('mp-pano-loading').classList.add('visible');
        $('mp-prepare-progress').textContent = 'Đang tìm ảnh 360°...';
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    await loadRegionsMeta();
    initSocket();
    bindEvents();
  });
})();
