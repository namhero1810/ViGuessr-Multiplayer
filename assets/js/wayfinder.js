'use strict';

(function () {
  const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
  const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const HIDDEN_POI_LAYERS = new Set([
    'poi_r20',
    'poi_r7',
    'poi_r1',
    'poi_transit',
    'water_name_point_label',
    'water_name_line_label',
  ]);

  let savedShirt = { color: '#0ea5e9', pattern: 'solid' };
  try {
    const raw = JSON.parse(localStorage.getItem('vg_wf_shirt') || 'null');
    if (raw && raw.color && raw.pattern) savedShirt = raw;
  } catch (_) {}

  const state = {
    mode: 'solo', // 'solo' | 'multiplayer'
    socket: null,
    playerId: null,
    playerToken: sessionStorage.getItem('vg_wf_token') || null,
    roomCode: null,
    room: null,
    shirt: savedShirt,

    // Active race state
    map: null,
    styleCache: null,
    mission: null,
    pos: { lat: 21.0285, lng: 105.8542 },
    bearingDeg: 0,
    charYawRad: 0,
    isMoving: false,
    walkPhase: 0,
    distanceTraveled: 0,
    arrived: false,
    soloRound: 0,
    soloScore: 0,
    soloExcludeIds: [],
    soloPath: [],
    soloStartedPerf: 0,
    soloDurationSec: 120,
    deadlinePerf: null,
    anchoredEndsAt: null,
    anchoredRound: 0,
    rttMs: 0,

    keys: {},
    joyVec: { x: 0, y: 0 },
    rafId: null,
    timerInterval: null,
    lastProgressSentAt: 0,
    replayMap: null,
    robloxLayer: null,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, isError = false) {
    const c = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function switchView(id) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(id).classList.add('active');
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.ceil(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function applyShirtCssPreview(el, shirt) {
    if (!el) return;
    el.style.background = shirt.color;
    el.innerHTML = '';
    if (shirt.pattern === 'vn_flag') {
      el.style.background = '#da251d';
      el.innerHTML = '<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#ffff00;font-size:18px;">★</span>';
    } else if (shirt.pattern === 'stripes') {
      el.style.background = `repeating-linear-gradient(90deg, ${shirt.color} 0 8px, #ffffff 8px 14px)`;
    } else if (shirt.pattern === 'jersey') {
      el.innerHTML = '<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#ffffff;font-weight:800;font-size:14px;">10</span>';
    }
  }

  function syncShirtUI() {
    localStorage.setItem('vg_wf_shirt', JSON.stringify(state.shirt));
    applyShirtCssPreview($('preview-shirt'), state.shirt);

    ['home-swatches', 'lobby-swatches'].forEach((id) => {
      const box = $(id);
      if (!box) return;
      box.querySelectorAll('.swatch').forEach((b) => {
        b.classList.toggle('active', b.dataset.color.toLowerCase() === state.shirt.color.toLowerCase());
      });
    });
    ['home-custom-color', 'lobby-custom-color'].forEach((id) => {
      if ($(id)) $(id).value = state.shirt.color;
    });
    ['home-patterns', 'lobby-patterns'].forEach((id) => {
      const box = $(id);
      if (!box) return;
      box.querySelectorAll('.pattern-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.pattern === state.shirt.pattern);
      });
    });

    if (state.robloxLayer) {
      state.robloxLayer.updateShirt(state.shirt);
    }
  }

  function createShirtTexture(shirt) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    if (shirt.pattern === 'vn_flag') {
      ctx.fillStyle = '#da251d';
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffff00';
      ctx.beginPath();
      for (let i = 0; i < 5; i += 1) {
        const a1 = ((i * 72 - 90) * Math.PI) / 180;
        const a2 = (((i * 72 + 36) - 90) * Math.PI) / 180;
        ctx.lineTo(64 + Math.cos(a1) * 32, 64 + Math.sin(a1) * 32);
        ctx.lineTo(64 + Math.cos(a2) * 13, 64 + Math.sin(a2) * 13);
      }
      ctx.closePath();
      ctx.fill();
    } else if (shirt.pattern === 'stripes') {
      ctx.fillStyle = shirt.color;
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffffff';
      for (let x = 16; x < 128; x += 36) {
        ctx.fillRect(x, 0, 14, 128);
      }
    } else if (shirt.pattern === 'jersey') {
      ctx.fillStyle = shirt.color;
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 128, 14);
      ctx.font = 'bold 54px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('10', 64, 72);
    } else {
      ctx.fillStyle = shirt.color;
      ctx.fillRect(0, 0, 128, 128);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  function createFaceTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fde047';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(18, 20, 7, 10);
    ctx.fillRect(39, 20, 7, 10);
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(32, 36, 11, 0.2, Math.PI - 0.2);
    ctx.stroke();
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  function createRobloxLayer() {
    let camera;
    let scene;
    let renderer;
    let rootGroup;
    let torsoMesh;
    let leftArm;
    let rightArm;
    let leftLeg;
    let rightLeg;
    let beaconMesh;

    const skinMat = new THREE.MeshLambertMaterial({ color: 0xfde047 });
    const legMat = new THREE.MeshLambertMaterial({ color: 0x1e3a8a });
    const hairMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    let shirtMat = new THREE.MeshLambertMaterial({ map: createShirtTexture(state.shirt) });

    return {
      id: 'roblox-3d-layer',
      type: 'custom',
      renderingMode: '3d',
      updateShirt(shirt) {
        if (!shirtMat) return;
        const tex = createShirtTexture(shirt);
        shirtMat.map = tex;
        shirtMat.needsUpdate = true;
      },
      onAdd(_map, gl) {
        camera = new THREE.Camera();
        scene = new THREE.Scene();

        const ambient = new THREE.AmbientLight(0xffffff, 0.82);
        const sun = new THREE.DirectionalLight(0xffffff, 0.65);
        sun.position.set(40, -60, 120);
        scene.add(ambient);
        scene.add(sun);

        rootGroup = new THREE.Group();

        // Ground shadow disc
        const shadowGeo = new THREE.CircleGeometry(1.1, 20);
        const shadowMat = new THREE.MeshBasicMaterial({
          color: 0x0c2d48,
          transparent: true,
          opacity: 0.35,
        });
        const shadow = new THREE.Mesh(shadowGeo, shadowMat);
        shadow.position.z = 0.05;
        rootGroup.add(shadow);

        // Legs (pivoted at hip z = 1.6)
        const legGeo = new THREE.BoxGeometry(0.65, 0.65, 1.5);
        legGeo.translate(0, 0, -0.75);
        leftLeg = new THREE.Mesh(legGeo, legMat);
        leftLeg.position.set(-0.38, 0, 1.55);
        rightLeg = new THREE.Mesh(legGeo, legMat);
        rightLeg.position.set(0.38, 0, 1.55);
        rootGroup.add(leftLeg, rightLeg);

        // Torso
        const torsoGeo = new THREE.BoxGeometry(1.5, 0.8, 1.7);
        torsoMesh = new THREE.Mesh(torsoGeo, shirtMat);
        torsoMesh.position.set(0, 0, 2.4);
        rootGroup.add(torsoMesh);

        // Arms (pivoted at shoulder z = 3.1)
        const armGeo = new THREE.BoxGeometry(0.55, 0.6, 1.55);
        armGeo.translate(0, 0, -0.75);
        leftArm = new THREE.Mesh(armGeo, skinMat);
        leftArm.position.set(-1.08, 0, 3.15);
        rightArm = new THREE.Mesh(armGeo, skinMat);
        rightArm.position.set(1.08, 0, 3.15);
        rootGroup.add(leftArm, rightArm);

        // Head + face front (+Y) + hair cap
        const headGeo = new THREE.BoxGeometry(1.1, 1.1, 1.1);
        const faceMat = new THREE.MeshLambertMaterial({ map: createFaceTexture() });
        const headMats = [skinMat, skinMat, skinMat, faceMat, skinMat, skinMat];
        const head = new THREE.Mesh(headGeo, headMats);
        head.position.set(0, 0, 3.85);
        const hair = new THREE.Mesh(new THREE.BoxGeometry(1.16, 1.16, 0.32), hairMat);
        hair.position.set(0, 0, 4.35);
        rootGroup.add(head, hair);

        // Destination 3D Beacon (visible when close)
        const beaconGeo = new THREE.CylinderGeometry(1.8, 1.8, 60, 24, 1, true);
        beaconGeo.rotateX(Math.PI / 2);
        beaconGeo.translate(0, 0, 30);
        const beaconMat = new THREE.MeshBasicMaterial({
          color: 0x10b981,
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
        });
        beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
        beaconMesh.visible = false;
        scene.add(beaconMesh);

        scene.add(rootGroup);

        renderer = new THREE.WebGLRenderer({
          canvas: _map.getCanvas(),
          context: gl,
          antialias: true,
        });
        renderer.autoClear = false;
      },
      render(_gl, matrix) {
        if (!scene || !camera || !renderer || !rootGroup) return;

        const merc = maplibregl.MercatorCoordinate.fromLngLat(
          [state.pos.lng, state.pos.lat],
          0
        );
        const scale = merc.meterInMercatorCoordinateUnits() * 3.8; // visible human scale on city street

        const swing = state.isMoving ? Math.sin(state.walkPhase) * 0.65 : 0;
        leftLeg.rotation.x = swing;
        rightLeg.rotation.x = -swing;
        leftArm.rotation.x = -swing * 0.8;
        rightArm.rotation.x = swing * 0.8;

        const m = new THREE.Matrix4().fromArray(matrix);
        const l = new THREE.Matrix4()
          .makeTranslation(merc.x, merc.y, merc.z)
          .scale(new THREE.Vector3(scale, -scale, scale))
          .multiply(new THREE.Matrix4().makeRotationZ(-state.charYawRad));

        camera.projectionMatrix = m.multiply(l);
        rootGroup.visible = true;
        beaconMesh.visible = false;
        renderer.resetState();
        renderer.render(scene, camera);

        // Render green beacon at destination when <= 180m
        if (state.mission && state.mission.target) {
          const d = haversineMeters(
            state.pos.lat,
            state.pos.lng,
            state.mission.target.lat,
            state.mission.target.lng
          );
          if (d <= 180) {
            const tMerc = maplibregl.MercatorCoordinate.fromLngLat(
              [state.mission.target.lng, state.mission.target.lat],
              0
            );
            const tScale = tMerc.meterInMercatorCoordinateUnits() * 2.4;
            const tm = new THREE.Matrix4().fromArray(matrix);
            const tl = new THREE.Matrix4()
              .makeTranslation(tMerc.x, tMerc.y, tMerc.z)
              .scale(new THREE.Vector3(tScale, -tScale, tScale));
            camera.projectionMatrix = tm.multiply(tl);
            rootGroup.visible = false;
            beaconMesh.visible = true;
            renderer.resetState();
            renderer.render(scene, camera);
          }
        }
      },
    };
  }

  async function getCustom3DStyle() {
    if (state.styleCache) return state.styleCache;
    const res = await fetch(OPENFREEMAP_STYLE);
    const style = await res.json();
    style.layers = style.layers
      .filter((layer) => !HIDDEN_POI_LAYERS.has(layer.id))
      .map((layer) => {
        if (layer.id === 'building-3d') {
          return {
            ...layer,
            paint: {
              ...(layer.paint || {}),
              'fill-extrusion-color': '#bae6fd',
              'fill-extrusion-opacity': 0.88,
            },
          };
        }
        if (layer.id === 'water') {
          return {
            ...layer,
            paint: {
              ...(layer.paint || {}),
              'fill-color': '#7dd3fc',
            },
          };
        }
        return layer;
      });
    state.styleCache = style;
    return style;
  }

  function isBlockedAt(lat, lng) {
    if (!state.map) return false;
    try {
      const pt = state.map.project([lng, lat]);
      const queryLayers = ['building-3d', 'building', 'water'].filter((id) =>
        Boolean(state.map.getLayer(id))
      );
      if (queryLayers.length === 0) return false;
      const hits = state.map.queryRenderedFeatures(pt, { layers: queryLayers });
      return hits && hits.length > 0;
    } catch (_) {
      return false;
    }
  }

  function stepMovement(dtSec) {
    if (!state.map || !state.mission || state.arrived) return;

    let ix = state.joyVec.x;
    let iy = state.joyVec.y;
    if (state.keys['KeyW'] || state.keys['ArrowUp']) iy -= 1;
    if (state.keys['KeyS'] || state.keys['ArrowDown']) iy += 1;
    if (state.keys['KeyA'] || state.keys['ArrowLeft']) ix -= 1;
    if (state.keys['KeyD'] || state.keys['ArrowRight']) ix += 1;

    if (state.keys['KeyQ']) {
      state.bearingDeg -= 95 * dtSec;
      state.map.setBearing(state.bearingDeg);
    }
    if (state.keys['KeyE']) {
      state.bearingDeg += 95 * dtSec;
      state.map.setBearing(state.bearingDeg);
    }

    const mag = Math.hypot(ix, iy);
    if (mag < 0.05) {
      state.isMoving = false;
      return;
    }

    state.isMoving = true;
    state.walkPhase += dtSec * 14;

    const nx = ix / mag;
    const ny = iy / mag;
    const speedMps = state.keys['ShiftLeft'] || state.keys['ShiftRight'] ? 42 : 28;
    const stepMeters = speedMps * dtSec;

    const bearingRad = (state.bearingDeg * Math.PI) / 180;
    const cosB = Math.cos(bearingRad);
    const sinB = Math.sin(bearingRad);
    // Screen right (nx) and screen up (-ny) rotated by camera bearing
    const eastNorm = nx * cosB - ny * sinB;
    const northNorm = -nx * sinB - ny * cosB;

    state.charYawRad = Math.atan2(eastNorm, northNorm);

    const metersPerLat = 111320;
    const metersPerLng = 111320 * Math.cos((state.pos.lat * Math.PI) / 180);

    const dLat = (northNorm * stepMeters) / metersPerLat;
    const dLng = (eastNorm * stepMeters) / metersPerLng;

    const currentlyBlocked = isBlockedAt(state.pos.lat, state.pos.lng);
    let nextLat = state.pos.lat + dLat;
    let nextLng = state.pos.lng + dLng;

    if (!currentlyBlocked && isBlockedAt(nextLat, nextLng)) {
      if (!isBlockedAt(state.pos.lat + dLat, state.pos.lng)) {
        nextLng = state.pos.lng;
      } else if (!isBlockedAt(state.pos.lat, state.pos.lng + dLng)) {
        nextLat = state.pos.lat;
      } else {
        return;
      }
    }

    const moved = haversineMeters(state.pos.lat, state.pos.lng, nextLat, nextLng);
    state.pos = { lat: nextLat, lng: nextLng };
    state.distanceTraveled += moved;

    if (state.mode === 'solo') {
      const last = state.soloPath[state.soloPath.length - 1];
      if (!last || haversineMeters(last[0], last[1], nextLat, nextLng) >= 15) {
        state.soloPath.push([nextLat, nextLng]);
      }
      $('wf-hud-status').textContent = `${Math.round(state.distanceTraveled)} m`;
    }

    state.map.jumpTo({ center: [state.pos.lng, state.pos.lat] });
    state.map.triggerRepaint();

    const target = state.mission.target;
    const distToTarget = haversineMeters(nextLat, nextLng, target.lat, target.lng);
    const arrivedNow = distToTarget <= (target.arriveRadiusMeters || 65);

    if (state.mode === 'solo') {
      if (arrivedNow) {
        finishSoloRound(true);
      }
    } else if (state.mode === 'multiplayer') {
      const nowPerf = performance.now();
      if (arrivedNow || nowPerf - state.lastProgressSentAt >= 350) {
        state.lastProgressSentAt = nowPerf;
        state.socket.emit(
          'wf:progress',
          { code: state.roomCode, lat: nextLat, lng: nextLng, arrived: arrivedNow },
          () => {}
        );
        if (arrivedNow) {
          state.arrived = true;
          $('wf-arrived-overlay').style.display = 'block';
        }
      }
    }
  }

  function startLoop() {
    if (state.rafId) cancelAnimationFrame(state.rafId);
    let last = performance.now();
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      stepMovement(dt);
      state.rafId = requestAnimationFrame(frame);
    };
    state.rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  async function init3DMap(mission) {
    state.mission = mission;
    state.pos = { lat: mission.start.lat, lng: mission.start.lng };
    state.bearingDeg = 0;
    state.charYawRad = 0;
    state.distanceTraveled = 0;
    state.arrived = false;
    $('wf-arrived-overlay').style.display = 'none';

    $('wf-mission-name').textContent = mission.target.name;
    $('wf-mission-district').textContent = mission.target.district || '';
    $('wf-mission-district').style.display = mission.target.district ? 'block' : 'none';

    if (state.map) {
      state.map.jumpTo({ center: [state.pos.lng, state.pos.lat], zoom: 16.8, pitch: 62, bearing: 0 });
      state.map.triggerRepaint();
      startLoop();
      return;
    }

    const style = await getCustom3DStyle();
    const map = new maplibregl.Map({
      container: 'wf-map',
      style,
      center: [state.pos.lng, state.pos.lat],
      zoom: 16.8,
      minZoom: 15.8,
      maxZoom: 18.2,
      pitch: 62,
      bearing: 0,
      antialias: true,
      dragPan: false,
    });

    map.on('rotate', () => {
      state.bearingDeg = map.getBearing();
    });

    map.on('load', () => {
      state.robloxLayer = createRobloxLayer();
      map.addLayer(state.robloxLayer);
      startLoop();
    });

    state.map = map;
  }

  function startTimer(remainingMs) {
    state.deadlinePerf = performance.now() + Math.max(0, remainingMs);
    if (state.timerInterval) return;
    const tick = () => {
      if (state.deadlinePerf === null) return;
      const remain = Math.max(0, (state.deadlinePerf - performance.now()) / 1000);
      const el = $('wf-hud-timer');
      el.textContent = formatTime(remain);
      el.classList.toggle('urgent', remain <= 20);
      if (state.mode === 'solo' && remain <= 0 && !state.arrived) {
        finishSoloRound(false);
      }
    };
    tick();
    state.timerInterval = setInterval(tick, 200);
  }

  function renderReplayMap(summary) {
    if (state.replayMap) {
      state.replayMap.remove();
      state.replayMap = null;
    }
    const map = L.map('wf-replay-map', { attributionControl: false }).setView(
      [summary.target.lat, summary.target.lng],
      14
    );
    L.tileLayer(OSM_TILES, { maxZoom: 19 }).addTo(map);

    const items = [];
    const startM = L.circleMarker([summary.start.lat, summary.start.lng], {
      radius: 8,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#0ea5e9',
      fillOpacity: 1,
    })
      .addTo(map)
      .bindPopup(`Xuất phát: ${summary.start.name}`);
    items.push(startM);

    const targetM = L.circleMarker([summary.target.lat, summary.target.lng], {
      radius: 10,
      color: '#ffffff',
      weight: 3,
      fillColor: '#10b981',
      fillOpacity: 1,
    })
      .addTo(map)
      .bindPopup(`Đích đến: ${summary.target.name}`);
    items.push(targetM);

    for (const r of summary.results) {
      if (Array.isArray(r.path) && r.path.length > 1) {
        const poly = L.polyline(r.path, { color: r.color, weight: 4, opacity: 0.85 }).addTo(map);
        items.push(poly);
      }
    }

    const group = L.featureGroup(items);
    map.fitBounds(group.getBounds().pad(0.2));
    state.replayMap = map;
    setTimeout(() => map.invalidateSize(), 150);
  }

  function showResultView(summary, isSolo = false, isMatchEnd = false) {
    stopLoop();
    switchView('wf-result');

    $('wf-result-title').textContent = isMatchEnd
      ? 'KẾT THÚC CUỘC ĐUA'
      : `KẾT QUẢ VÒNG ${summary.roundNumber}`;

    $('wf-target-info').textContent = `Đích đến: ${summary.target.name} (${summary.target.address || summary.target.district})`;
    $('wf-result-heading').textContent = isMatchEnd ? 'Bảng xếp hạng chung cuộc' : 'Bảng xếp hạng vòng';

    const listEl = $('wf-result-list');
    listEl.innerHTML = '';
    summary.results.forEach((r, idx) => {
      const row = document.createElement('div');
      row.className = 'result-row';

      const left = document.createElement('div');
      left.style.cssText = 'display:flex;align-items:center;gap:10px;';
      const badge = document.createElement('span');
      badge.className = 'shirt-badge';
      applyShirtCssPreview(badge, r.shirt || { color: r.color, pattern: 'solid' });

      const info = document.createElement('div');
      const nameDiv = document.createElement('div');
      nameDiv.style.fontWeight = '700';
      nameDiv.textContent = `#${idx + 1} ${r.name}`;

      const subDiv = document.createElement('div');
      subDiv.style.cssText = 'font-size:12px;color:var(--ink-500);font-weight:600;';
      subDiv.textContent = r.arrived
        ? `Về đích sau ${(r.finishTimeMs / 1000).toFixed(1)}s`
        : `Còn cách ${r.remainingMeters} m`;

      info.appendChild(nameDiv);
      info.appendChild(subDiv);
      left.appendChild(badge);
      left.appendChild(info);

      const pts = document.createElement('div');
      pts.style.cssText = 'font-weight:800;color:var(--sky-700);';
      pts.textContent = isMatchEnd ? `${r.totalScore.toLocaleString()} đ` : `+${r.roundPoints.toLocaleString()} đ`;

      row.appendChild(left);
      row.appendChild(pts);
      listEl.appendChild(row);
    });

    const isHost = !isSolo && state.room && state.room.hostId === state.playerId;
    $('btn-wf-solo-next').style.display = isSolo ? 'block' : 'none';
    $('btn-wf-next').style.display = !isSolo && !isMatchEnd && isHost ? 'block' : 'none';
    $('btn-wf-again').style.display = !isSolo && isMatchEnd && isHost ? 'block' : 'none';
    $('wf-wait-host').style.display = !isSolo && !isHost ? 'block' : 'none';

    renderReplayMap(summary);
  }

  async function startSoloRound() {
    state.mode = 'solo';
    state.soloRound += 1;
    switchView('wf-race');
    $('wf-hud-round').textContent = `Vòng ${state.soloRound}`;
    $('wf-hud-status').textContent = '0 m';

    try {
      const qs = state.soloExcludeIds.slice(-15).join(',');
      const res = await fetch('/api/wayfinder/round?exclude=' + encodeURIComponent(qs));
      const data = await res.json();
      if (!data.ok || !data.pair) throw new Error(data.error || 'Lỗi tải dữ liệu.');

      const pair = data.pair;
      state.soloExcludeIds.push(pair.target.id);
      state.soloPath = [[pair.start.lat, pair.start.lng]];
      state.soloStartedPerf = performance.now();

      await init3DMap(pair);
      startTimer(state.soloDurationSec * 1000);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function finishSoloRound(arrived) {
    state.arrived = true;
    const elapsedMs = Math.round(performance.now() - state.soloStartedPerf);
    const target = state.mission.target;
    const remain = arrived
      ? 0
      : Math.round(haversineMeters(state.pos.lat, state.pos.lng, target.lat, target.lng));
    const pts = arrived
      ? 5000
      : Math.round(1200 * Math.max(0, 1 - remain / Math.max(500, state.mission.straightDistanceMeters)));
    state.soloScore += pts;

    showResultView(
      {
        roundNumber: state.soloRound,
        start: state.mission.start,
        target: state.mission.target,
        results: [
          {
            name: $('wf-nickname').value.trim() || 'Bạn',
            color: state.shirt.color,
            shirt: state.shirt,
            arrived,
            finishTimeMs: elapsedMs,
            remainingMeters: remain,
            roundPoints: pts,
            totalScore: state.soloScore,
            path: state.soloPath,
          },
        ],
      },
      true,
      false
    );
  }

  function handleMpState(room) {
    if (!room) return;
    const prevPhase = state.room ? state.room.phase : null;
    const prevRound = state.room ? state.room.roundNumber : 0;
    state.room = room;
    state.roomCode = room.code;

    if (room.phase === 'LOBBY') {
      stopLoop();
      switchView('wf-lobby');
      const isHost = room.hostId === state.playerId;
      $('wf-lobby-code').textContent = room.code;
      $('wf-player-count').textContent = String(room.players.length);

      const listEl = $('wf-player-list');
      listEl.innerHTML = '';
      room.players.forEach((p) => {
        const li = document.createElement('li');
        li.className = 'player-item';
        const left = document.createElement('div');
        left.style.cssText = 'display:flex;align-items:center;gap:10px;';
        const badge = document.createElement('span');
        badge.className = 'shirt-badge';
        applyShirtCssPreview(badge, p.shirt || { color: p.color, pattern: 'solid' });
        const nameSpan = document.createElement('span');
        nameSpan.textContent = p.name + (p.id === state.playerId ? ' (Bạn)' : '');
        left.appendChild(badge);
        left.appendChild(nameSpan);
        li.appendChild(left);
        if (p.isHost) {
          const tag = document.createElement('span');
          tag.className = 'host-tag';
          tag.textContent = 'CHỦ PHÒNG';
          li.appendChild(tag);
        }
        listEl.appendChild(li);
      });

      $('wf-setting-rounds').value = String(room.settings.totalRounds);
      $('wf-setting-duration').value = String(room.settings.roundDurationSec);
      $('wf-setting-difficulty').value = room.settings.difficulty;
      ['wf-setting-rounds', 'wf-setting-duration', 'wf-setting-difficulty'].forEach((id) => {
        $(id).disabled = !isHost;
      });

      const connectedCount = room.players.filter((p) => p.connected).length;
      const startBtn = $('btn-wf-start');
      const msg = $('wf-start-msg');
      if (!isHost) {
        startBtn.disabled = true;
        startBtn.textContent = 'CHỜ CHỦ PHÒNG BẮT ĐẦU...';
        msg.textContent = '';
      } else if (connectedCount < 2) {
        startBtn.disabled = true;
        startBtn.textContent = 'BẮT ĐẦU ĐUA';
        msg.textContent = 'Phòng cần ít nhất 2 người chơi để bắt đầu';
      } else {
        startBtn.disabled = false;
        startBtn.textContent = 'BẮT ĐẦU ĐUA';
        msg.textContent = '';
      }
      return;
    }

    if (room.phase === 'RACE_ACTIVE') {
      state.mode = 'multiplayer';
      switchView('wf-race');
      $('wf-hud-round').textContent = `Vòng ${room.roundNumber}/${room.settings.totalRounds}`;
      const arrivedCount = room.players.filter((p) => p.arrived).length;
      $('wf-hud-status').textContent = `Về đích: ${arrivedCount}/${room.players.length}`;

      if (prevPhase !== 'RACE_ACTIVE' || prevRound !== room.roundNumber) {
        init3DMap(room.mission);
      }

      if (typeof room.remainingMs === 'number') {
        const cand = performance.now() + Math.max(0, room.remainingMs - Math.min(state.rttMs / 2, 1000));
        if (
          state.deadlinePerf === null ||
          state.anchoredRound !== room.roundNumber ||
          state.anchoredEndsAt !== room.roundEndsAt ||
          Math.abs(cand - state.deadlinePerf) > 1500
        ) {
          state.anchoredRound = room.roundNumber;
          state.anchoredEndsAt = room.roundEndsAt;
          startTimer(Math.max(0, room.remainingMs - Math.min(state.rttMs / 2, 1000)));
        }
      }
      return;
    }

    if (room.phase === 'ROUND_RESULT' || room.phase === 'MATCH_END') {
      if (room.latestRoundSummary) {
        showResultView(room.latestRoundSummary, false, room.phase === 'MATCH_END');
      }
    }
  }

  function emitAsync(ev, payload) {
    return new Promise((resolve, reject) => {
      state.socket.emit(ev, payload, (res) => {
        if (res && res.ok) resolve(res.data);
        else reject(new Error((res && res.error) || 'Lỗi kết nối.'));
      });
    });
  }

  function bindAvatarControls(swatchBoxId, colorInputId, patternBoxId, isLobby) {
    const updateShirt = (patch) => {
      state.shirt = { ...state.shirt, ...patch };
      syncShirtUI();
      if (isLobby && state.roomCode) {
        emitAsync('wf:update_avatar', { code: state.roomCode, shirt: state.shirt }).catch(() => {});
      }
    };

    $(swatchBoxId).querySelectorAll('.swatch').forEach((btn) => {
      btn.addEventListener('click', () => updateShirt({ color: btn.dataset.color }));
    });
    $(colorInputId).addEventListener('input', (e) => updateShirt({ color: e.target.value }));
    $(patternBoxId).querySelectorAll('.pattern-btn').forEach((btn) => {
      btn.addEventListener('click', () => updateShirt({ pattern: btn.dataset.pattern }));
    });
  }

  function bindJoystick() {
    const zone = $('wf-joystick-zone');
    const knob = $('wf-joystick-knob');
    if (!zone || !knob) return;
    let activeId = null;

    const handleMove = (clientX, clientY) => {
      const rect = zone.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = rect.width / 2 - 16;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      state.joyVec = { x: dx / maxR, y: dy / maxR };
    };

    zone.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      activeId = t.identifier;
      handleMove(t.clientX, t.clientY);
    });
    zone.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === activeId) handleMove(t.clientX, t.clientY);
      }
    });
    const reset = () => {
      activeId = null;
      knob.style.transform = 'translate(0px, 0px)';
      state.joyVec = { x: 0, y: 0 };
    };
    zone.addEventListener('touchend', reset);
    zone.addEventListener('touchcancel', reset);
  }

  function bindEvents() {
    const savedNick = localStorage.getItem('vg_mp_nick');
    if (savedNick) $('wf-nickname').value = savedNick;
    const params = new URLSearchParams(window.location.search);
    if (params.get('room')) $('wf-room-code').value = params.get('room').toUpperCase();

    bindAvatarControls('home-swatches', 'home-custom-color', 'home-patterns', false);
    bindAvatarControls('lobby-swatches', 'lobby-custom-color', 'lobby-patterns', true);
    bindJoystick();
    syncShirtUI();

    $('btn-wf-solo').addEventListener('click', startSoloRound);
    $('btn-wf-solo-next').addEventListener('click', startSoloRound);

    $('btn-wf-create').addEventListener('click', async () => {
      try {
        const nick = $('wf-nickname').value.trim();
        if (nick) localStorage.setItem('vg_mp_nick', nick);
        const res = await emitAsync('wf:create', {
          name: nick || 'Người chơi',
          token: state.playerToken,
          shirt: state.shirt,
        });
        state.playerId = res.playerId;
        state.playerToken = res.playerToken;
        sessionStorage.setItem('vg_wf_token', res.playerToken);
        history.replaceState(null, '', `?room=${res.code}`);
        handleMpState(res.state);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-wf-join').addEventListener('click', async () => {
      const code = $('wf-room-code').value.trim().toUpperCase();
      if (!code) return showToast('Vui lòng nhập mã phòng.', true);
      try {
        const nick = $('wf-nickname').value.trim();
        if (nick) localStorage.setItem('vg_mp_nick', nick);
        const res = await emitAsync('wf:join', {
          code,
          name: nick || 'Người chơi',
          token: state.playerToken,
          shirt: state.shirt,
        });
        state.playerId = res.playerId;
        state.playerToken = res.playerToken;
        sessionStorage.setItem('vg_wf_token', res.playerToken);
        history.replaceState(null, '', `?room=${res.code}`);
        handleMpState(res.state);
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-wf-copy').addEventListener('click', async () => {
      const url = `${window.location.origin}/wayfinder.html?room=${state.roomCode}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast(`Đã sao chép link mời phòng ${state.roomCode}!`);
      } catch (_) {
        showToast(url);
      }
    });

    $('btn-wf-leave').addEventListener('click', async () => {
      await emitAsync('wf:leave', {});
      state.roomCode = null;
      state.room = null;
      history.replaceState(null, '', 'wayfinder.html');
      switchView('wf-home');
    });

    ['wf-setting-rounds', 'wf-setting-duration', 'wf-setting-difficulty'].forEach((id) => {
      $(id).addEventListener('change', async () => {
        try {
          await emitAsync('wf:settings', {
            code: state.roomCode,
            settings: {
              totalRounds: Number($('wf-setting-rounds').value),
              roundDurationSec: Number($('wf-setting-duration').value),
              difficulty: $('wf-setting-difficulty').value,
            },
          });
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    $('btn-wf-start').addEventListener('click', async () => {
      try {
        await emitAsync('wf:start', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-wf-next').addEventListener('click', async () => {
      try {
        await emitAsync('wf:next_round', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-wf-again').addEventListener('click', async () => {
      try {
        await emitAsync('wf:play_again', { code: state.roomCode });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('btn-wf-exit-race').addEventListener('click', () => {
      stopLoop();
      if (state.mode === 'multiplayer' && state.roomCode) {
        emitAsync('wf:leave', {}).catch(() => {});
        state.roomCode = null;
        state.room = null;
      }
      switchView('wf-home');
    });

    $('btn-wf-compass').addEventListener('click', () => {
      state.bearingDeg = 0;
      if (state.map) state.map.easeTo({ bearing: 0, duration: 250 });
    });

    window.addEventListener('keydown', (e) => {
      state.keys[e.code] = true;
    });
    window.addEventListener('keyup', (e) => {
      state.keys[e.code] = false;
    });
    window.addEventListener('blur', () => {
      state.keys = {};
    });
  }

  function initSocket() {
    const socket = io();
    state.socket = socket;

    socket.on('connect', () => {
      const t0 = performance.now();
      socket.emit('time:ping', t0, () => {
        state.rttMs = performance.now() - t0;
      });
    });

    socket.on('wf:state', (room) => handleMpState(room));
    socket.on('wf:countdown_triggered', (payload) => {
      if (payload && typeof payload.remainingMs === 'number') {
        state.anchoredEndsAt = payload.roundEndsAt;
        startTimer(Math.max(0, payload.remainingMs - Math.min(state.rttMs / 2, 1000)));
      }
      showToast('Đã có người về đích! Còn 20 giây cuối!');
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initSocket();
    bindEvents();
  });
})();
