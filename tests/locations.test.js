'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fetchMapillaryLocation,
  prewarmRegionUrls,
  getBankStats,
  clearPanoCache,
  getPoolSize,
} = require('../server/locations');
const { haversineMeters } = require('../server/scoring');
const { getDistrict, pointInPolygon } = require('../server/districts');

test('50 adjacent Mapillary frames on one street collapse into 1 spatial grid cell', async () => {
  clearPanoCache();

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      data: Array.from({ length: 50 }, (_, i) => ({
        id: `linh-dam-${i}`,
        is_pano: true,
        thumb_2048_url: `https://example.com/${i}.jpg`,
        geometry: {
          type: 'Point',
          // 2m apart along one street
          coordinates: [105.825 + i * 0.00002, 20.967 + i * 0.00002],
        },
      })),
    }),
  });

  const loc = await fetchMapillaryLocation('HN', new Set(), {
    fetchImpl: mockFetch,
    maxWaves: 1,
    parallelPerWave: 1,
    disableBackgroundWarm: true,
  });

  assert.ok(loc.id.startsWith('linh-dam-'));
  assert.equal(getPoolSize('HN'), 1);
});

test('5 consecutive city rounds in HN stay >= 1200m apart across diverse zones', async () => {
  clearPanoCache();

  let seq = 0;
  const mockFetch = async (url) => {
    const u = new URL(url);
    const lat = Number(u.searchParams.get('lat'));
    const lng = Number(u.searchParams.get('lng'));
    seq += 1;
    return {
      ok: true,
      json: async () => ({
        data: [
          {
            id: `hn-pano-${seq}`,
            is_pano: true,
            thumb_2048_url: `https://example.com/hn-${seq}.jpg`,
            geometry: { type: 'Point', coordinates: [lng, lat] },
          },
        ],
      }),
    };
  };

  const usedIds = new Set();
  const excludeCoords = [];
  const picked = [];

  for (let r = 0; r < 5; r += 1) {
    const loc = await fetchMapillaryLocation('HN', usedIds, {
      fetchImpl: mockFetch,
      excludeCoords,
      disableBackgroundWarm: true,
    });
    usedIds.add(loc.id);
    excludeCoords.push({ lat: loc.lat, lng: loc.lng });
    picked.push(loc);
  }

  for (let i = 0; i < picked.length; i += 1) {
    for (let j = i + 1; j < picked.length; j += 1) {
      assert.notEqual(picked[i].id, picked[j].id);
      const d = haversineMeters(picked[i].lat, picked[i].lng, picked[j].lat, picked[j].lng);
      assert.ok(d >= 1200, `Pair (${i},${j}) too close: ${d}m`);
    }
  }
});

test('5 consecutive district rounds in HN_HOAN_KIEM stay inside polygon and >= 350m apart', async () => {
  clearPanoCache();
  const hk = getDistrict('HN_HOAN_KIEM');

  let seq = 0;
  const mockFetch = async (url) => {
    const u = new URL(url);
    const lat = Number(u.searchParams.get('lat'));
    const lng = Number(u.searchParams.get('lng'));
    seq += 1;
    return {
      ok: true,
      json: async () => ({
        data: [
          {
            id: `hk-pano-${seq}`,
            is_pano: true,
            thumb_2048_url: `https://example.com/hk-${seq}.jpg`,
            geometry: { type: 'Point', coordinates: [lng, lat] },
          },
        ],
      }),
    };
  };

  const usedIds = new Set();
  const excludeCoords = [];
  const picked = [];

  for (let r = 0; r < 5; r += 1) {
    const loc = await fetchMapillaryLocation('HN', usedIds, {
      districtCode: 'HN_HOAN_KIEM',
      fetchImpl: mockFetch,
      excludeCoords,
      disableBackgroundWarm: true,
    });
    assert.equal(pointInPolygon(loc.lat, loc.lng, hk.polygon), true);
    usedIds.add(loc.id);
    excludeCoords.push({ lat: loc.lat, lng: loc.lng });
    picked.push(loc);
  }

  for (let i = 0; i < picked.length; i += 1) {
    for (let j = i + 1; j < picked.length; j += 1) {
      const d = haversineMeters(picked[i].lat, picked[i].lng, picked[j].lat, picked[j].lng);
      assert.ok(d >= 350, `District pair (${i},${j}) too close: ${d}m`);
    }
  }
});

test('pre-warmed Pano Bank serves rounds instantly with previewUrl + imageUrl and min separation', async () => {
  clearPanoCache();
  const stats = getBankStats();
  assert.ok(stats.total >= 150, `Expected >= 150 bank panos, got ${stats.total}`);

  const mockFetch = async (url) => {
    const id = new URL(url).pathname.replace('/', '');
    return {
      ok: true,
      json: async () => ({
        id,
        thumb_1024_url: `https://example.com/${id}-1024.jpg`,
        thumb_2048_url: `https://example.com/${id}-2048.jpg`,
        thumb_original_url: `https://example.com/${id}-orig.jpg`,
      }),
    };
  };

  await prewarmRegionUrls('HN', null, 5, { fetchImpl: mockFetch });

  const usedIds = new Set();
  const excludeCoords = [];
  const picked = [];
  for (let r = 0; r < 5; r += 1) {
    const loc = await fetchMapillaryLocation('HN', usedIds, {
      useBank: true,
      fetchImpl: mockFetch,
      excludeCoords,
    });
    assert.ok(loc.previewUrl.includes('-1024.jpg'));
    assert.ok(loc.imageUrl.includes('-2048.jpg'));
    assert.ok(loc.originalUrl.includes('-orig.jpg'));
    usedIds.add(loc.id);
    excludeCoords.push({ lat: loc.lat, lng: loc.lng });
    picked.push(loc);
  }

  for (let i = 0; i < picked.length; i += 1) {
    for (let j = i + 1; j < picked.length; j += 1) {
      const d = haversineMeters(picked[i].lat, picked[i].lng, picked[j].lat, picked[j].lng);
      assert.ok(d >= 1200, `Bank pair (${i},${j}) too close: ${d}m`);
    }
  }
});

test('consecutive matches do not repeat recently played locations even with pre-warmed urlCache', async () => {
  clearPanoCache();
  const mockFetch = async (url) => {
    const id = new URL(url).pathname.replace('/', '');
    return {
      ok: true,
      json: async () => ({
        id,
        thumb_1024_url: `https://example.com/${id}-1024.jpg`,
        thumb_2048_url: `https://example.com/${id}-2048.jpg`,
        thumb_original_url: `https://example.com/${id}-orig.jpg`,
      }),
    };
  };

  await prewarmRegionUrls('HN', null, 5, { fetchImpl: mockFetch });

  // Match 1 (3 rounds)
  const match1Ids = new Set();
  const match1Coords = [];
  for (let r = 0; r < 3; r += 1) {
    const loc = await fetchMapillaryLocation('HN', match1Ids, {
      useBank: true,
      fetchImpl: mockFetch,
      excludeCoords: match1Coords,
      disableBackgroundWarm: true,
    });
    match1Ids.add(loc.id);
    match1Coords.push({ lat: loc.lat, lng: loc.lng });
  }

  // Match 2 (new empty excludeIds, simulating Duels -> Party reset)
  const match2Ids = new Set();
  const match2Coords = [];
  for (let r = 0; r < 5; r += 1) {
    const loc = await fetchMapillaryLocation('HN', match2Ids, {
      useBank: true,
      fetchImpl: mockFetch,
      excludeCoords: match2Coords,
      disableBackgroundWarm: true,
    });
    assert.equal(match1Ids.has(loc.id), false, `Match 2 repeated Match 1 id ${loc.id}`);
    match2Ids.add(loc.id);
    match2Coords.push({ lat: loc.lat, lng: loc.lng });
  }
});
