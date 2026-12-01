'use strict';

(function () {
  let tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  const params = new URLSearchParams(window.location.search);
  const regionCode = params.get('location') || 'HN';
  const districtCode = params.get('district') || null;

  const state = {
    round: 0,
    totalScore: 0,
    excludeIds: [],
    excludeCoords: [],
    currentLocation: null,
    guessCoord: null,
    regionInfo: null,
    districtInfo: null,
    panoViewer: null,
    map: null,
    guessMarker: null,
    resultMap: null,
    mapSize: 'compact',
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, isError = false) {
    const c = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => el.remove(), 3000);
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

  function calculateScore(distMeters, scaleMeters) {
    if (distMeters <= 25) return 5000;
    const safeScale = Math.max(1000, scaleMeters || 18000);
    return Math.max(0, Math.min(5000, Math.round(5000 * Math.exp((-10 * distMeters) / safeScale))));
  }

  function formatDistance(meters) {
    if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
    return `${Math.round(meters)} m`;
  }

  function destroyPano() {
    if (state.panoViewer) {
      try {
        state.panoViewer.destroy();
      } catch (_) {}
      state.panoViewer = null;
    }
  }

  function applyDistrictMask(map, district) {
    if (!district || !Array.isArray(district.polygon)) return;
    const worldRing = [
      [90, -180],
      [90, 180],
      [-90, 180],
      [-90, -180],
    ];
    L.polygon([worldRing, district.polygon], {
      stroke: false,
      fillColor: '#0c2340',
      fillOpacity: 0.62,
      interactive: false,
    }).addTo(map);

    const border = L.polygon(district.polygon, {
      color: '#0284c7',
      weight: 3,
      fillOpacity: 0,
      interactive: false,
    }).addTo(map);

    const bounds = border.getBounds();
    map.fitBounds(bounds, { padding: [16, 16] });
    map.setMaxBounds(bounds.pad(0.25));
  }

  function initMinimap() {
    if (state.map) {
      state.map.remove();
      state.map = null;
      state.guessMarker = null;
    }
    state.guessCoord = null;
    $('check-btn').disabled = true;

    const center = state.districtInfo
      ? state.districtInfo.center
      : state.regionInfo
      ? state.regionInfo.center
      : [21.0285, 105.8542];
    const zoom = state.districtInfo ? 14 : state.regionInfo ? state.regionInfo.defaultZoom : 12;

    const map = L.map('map', { attributionControl: false }).setView(center, zoom);
    L.tileLayer(tileUrl, { maxZoom: 19 }).addTo(map);

    if (state.districtInfo) {
      applyDistrictMask(map, state.districtInfo);
    }

    map.on('click', (e) => {
      if (state.districtInfo && !pointInPolygon(e.latlng.lat, e.latlng.lng, state.districtInfo.polygon)) {
        showToast(`Vui lòng chọn bên trong ${state.districtInfo.name}!`, true);
        return;
      }

      state.guessCoord = { lat: e.latlng.lat, lng: e.latlng.lng };
      if (state.guessMarker) {
        state.guessMarker.setLatLng(e.latlng);
      } else {
        state.guessMarker = L.marker(e.latlng).addTo(map);
      }
      $('check-btn').disabled = false;
    });

    state.map = map;
    setTimeout(() => map.invalidateSize(), 120);
  }

  function mountPanorama(loc) {
    const panoEl = $('pano');
    const loadingEl = $('pano-loading');
    destroyPano();
    panoEl.innerHTML = '';

    const showFallbackImg = (url) => {
      loadingEl.classList.remove('visible');
      panoEl.innerHTML = `<img src="${url}" alt="Ảnh đường phố" style="width:100%;height:100%;object-fit:cover;" />`;
    };

    try {
      if (window.PhotoSphereViewer && window.PhotoSphereViewer.Viewer) {
        const viewer = new window.PhotoSphereViewer.Viewer({
          container: panoEl,
          panorama: loc.imageUrl,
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
          destroyPano();
          showFallbackImg(loc.fallbackUrl || loc.imageUrl);
        });

        state.panoViewer = viewer;
      } else {
        showFallbackImg(loc.imageUrl);
      }
    } catch (_) {
      showFallbackImg(loc.imageUrl);
    }
  }

  async function startRound() {
    $('result-modal').classList.remove('open');
    $('pano-loading').classList.add('visible');

    state.round += 1;
    $('hud-round').textContent = `Vòng ${state.round}`;
    initMinimap();

    const qs = new URLSearchParams({
      region: regionCode,
      exclude: state.excludeIds.slice(-40).join(','),
    });
    if (state.excludeCoords.length > 0) {
      qs.set(
        'excludeCoords',
        state.excludeCoords
          .slice(-20)
          .map((c) => `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`)
          .join(';')
      );
    }
    if (districtCode) qs.set('district', districtCode);

    try {
      const res = await fetch('/api/location?' + qs.toString());
      const data = await res.json();
      if (!data.ok || !data.location) {
        throw new Error(data.error || 'Không tải được địa điểm.');
      }
      state.currentLocation = data.location;
      state.excludeIds.push(data.location.id);
      state.excludeCoords.push({ lat: data.location.lat, lng: data.location.lng });
      mountPanorama(data.location);
    } catch (err) {
      $('pano-loading').classList.remove('visible');
      showToast(err.message, true);
    }
  }

  function submitGuess() {
    if (!state.guessCoord || !state.currentLocation) return;
    $('check-btn').disabled = true;

    const trueLoc = state.currentLocation;
    const distMeters = haversineMeters(
      state.guessCoord.lat,
      state.guessCoord.lng,
      trueLoc.lat,
      trueLoc.lng
    );
    const scaleMeters = state.districtInfo
      ? state.districtInfo.scaleMeters
      : trueLoc.scaleMeters || 18000;
    const pts = calculateScore(distMeters, scaleMeters);
    state.totalScore += pts;

    $('hud-score').textContent = `${state.totalScore.toLocaleString()} điểm`;
    $('result-distance').textContent = formatDistance(distMeters);
    $('result-points').textContent = `+${pts.toLocaleString()}`;
    $('result-modal').classList.add('open');

    if (state.resultMap) {
      state.resultMap.remove();
      state.resultMap = null;
    }

    const rMap = L.map('result-map', { attributionControl: false }).setView(
      [trueLoc.lat, trueLoc.lng],
      13
    );
    L.tileLayer(tileUrl, { maxZoom: 19 }).addTo(rMap);

    if (state.districtInfo) {
      applyDistrictMask(rMap, state.districtInfo);
    }

    const trueMarker = L.circleMarker([trueLoc.lat, trueLoc.lng], {
      radius: 9,
      color: '#ffffff',
      weight: 3,
      fillColor: '#10b981',
      fillOpacity: 1,
    })
      .addTo(rMap)
      .bindPopup('Đáp án thật');

    const guessMarker = L.circleMarker([state.guessCoord.lat, state.guessCoord.lng], {
      radius: 8,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#0284c7',
      fillOpacity: 1,
    })
      .addTo(rMap)
      .bindPopup('Vị trí bạn chọn');

    L.polyline(
      [
        [trueLoc.lat, trueLoc.lng],
        [state.guessCoord.lat, state.guessCoord.lng],
      ],
      { color: '#0284c7', weight: 3, dashArray: '6, 6' }
    ).addTo(rMap);

    const group = L.featureGroup([trueMarker, guessMarker]);
    rMap.fitBounds(group.getBounds().pad(0.25));
    state.resultMap = rMap;
    setTimeout(() => rMap.invalidateSize(), 150);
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

    if (state.map) {
      setTimeout(() => state.map.invalidateSize(), 220);
    }
  }

  async function boot() {
    try {
      const res = await fetch('/api/regions');
      const data = await res.json();
      if (data && data.tileUrl) tileUrl = data.tileUrl;
      if (data && Array.isArray(data.regions)) {
        state.regionInfo = data.regions.find((r) => r.code === regionCode) || data.regions[0];
        if (districtCode && state.regionInfo && Array.isArray(state.regionInfo.districts)) {
          state.districtInfo =
            state.regionInfo.districts.find((d) => d.code === districtCode) || null;
        }
      }
    } catch (_) {}

    $('hud-region').textContent = state.districtInfo
      ? `${state.districtInfo.name} • ${state.regionInfo.name}`
      : state.regionInfo
      ? state.regionInfo.name
      : regionCode;

    $('check-btn').addEventListener('click', submitGuess);
    $('next-round-btn').addEventListener('click', startRound);

    document.querySelectorAll('.size-btn').forEach((btn) => {
      btn.addEventListener('click', () => setMinimapSize(btn.dataset.size));
    });

    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && state.guessCoord && !$('result-modal').classList.contains('open')) {
        e.preventDefault();
        submitGuess();
      } else if (e.key === 'm' || e.key === 'M') {
        const order = ['compact', 'medium', 'full'];
        const next = order[(order.indexOf(state.mapSize) + 1) % order.length];
        setMinimapSize(next);
      }
    });

    startRound();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
