'use strict';

const {
  getDistrict,
  getDistrictsByCity,
  pointInPolygon,
} = require('./districts');

const DEFAULT_MAPILLARY_TOKEN =
  process.env.MAPILLARY_TOKEN ||
  'MLY|24113623194974280|5bf83fa202912f1cc3210b2cf968fb65';

const URL_TTL_MS = 45 * 60 * 1000;
const MAX_POOL_SIZE = 400;

const CITY_REGIONS = {
  HN: {
    code: 'HN',
    name: 'Hà Nội',
    bbox: [105.7700, 20.9600, 105.8800, 21.0500],
    center: [21.0285, 105.8542],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [21.0285, 105.8542],
      [21.0369, 105.8347],
      [21.0168, 105.8270],
      [21.0245, 105.8412],
      [21.0338, 105.8005],
    ],
  },
  TPHCM: {
    code: 'TPHCM',
    name: 'TP. Hồ Chí Minh',
    bbox: [106.6200, 10.7100, 106.7500, 10.8300],
    center: [10.7769, 106.7009],
    defaultZoom: 12,
    scaleMeters: 22000,
    seedCenters: [
      [10.7769, 106.7009],
      [10.7798, 106.6990],
      [10.7553, 106.6667],
      [10.7950, 106.6750],
      [10.7880, 106.7150],
    ],
  },
  DN: {
    code: 'DN',
    name: 'Đà Nẵng',
    bbox: [108.1700, 16.0000, 108.2500, 16.1000],
    center: [16.0610, 108.2210],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [16.0610, 108.2210],
      [16.0718, 108.2242],
      [16.0595, 108.2448],
      [16.0472, 108.2100],
    ],
  },
  HUE: {
    code: 'HUE',
    name: 'Huế',
    bbox: [107.5200, 16.4200, 107.6500, 16.5100],
    center: [16.4637, 107.5909],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [16.4637, 107.5909],
      [16.4698, 107.5784],
      [16.4565, 107.5990],
      [16.4530, 107.5720],
    ],
  },
  HP: {
    code: 'HP',
    name: 'Hải Phòng',
    bbox: [106.6500, 20.8000, 106.7500, 20.9000],
    center: [20.8561, 106.6822],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [20.8561, 106.6822],
      [20.8449, 106.6881],
      [20.8610, 106.6740],
      [20.8380, 106.7050],
    ],
  },
  ND: {
    code: 'ND',
    name: 'Nam Định',
    bbox: [106.0000, 20.3500, 106.2500, 20.5000],
    center: [20.4275, 106.1684],
    defaultZoom: 12,
    scaleMeters: 25000,
    seedCenters: [
      [20.4275, 106.1684],
      [20.4200, 106.1780],
      [20.4360, 106.1590],
    ],
  },
};

const REGIONS = {
  ...CITY_REGIONS,
  ALL: {
    code: 'ALL',
    name: 'Toàn Việt Nam',
    center: [16.05, 106.5],
    defaultZoom: 6,
    scaleMeters: 1500000,
  },
};

const CITY_CODES = Object.keys(CITY_REGIONS);

// Pano Pool Cache: poolKey -> Map<imageId, entry>
const panoPools = new Map();

function clearPanoCache() {
  panoPools.clear();
}

function getRegionInfo(regionCode) {
  return REGIONS[regionCode] || REGIONS.HN;
}

function getRegionsList() {
  return [
    REGIONS.HN,
    REGIONS.TPHCM,
    REGIONS.DN,
    REGIONS.HUE,
    REGIONS.HP,
    REGIONS.ND,
    REGIONS.ALL,
  ].map((r) => ({
    code: r.code,
    name: r.name,
    center: r.center,
    defaultZoom: r.defaultZoom,
    scaleMeters: r.scaleMeters,
    districts:
      r.code === 'ALL'
        ? []
        : getDistrictsByCity(r.code).map((d) => ({
            code: d.code,
            cityCode: d.cityCode,
            name: d.name,
            center: d.center,
            bbox: d.bbox,
            scaleMeters: d.scaleMeters,
            polygon: d.polygon,
          })),
  }));
}

function randomInRange(min, max) {
  return Math.random() * (max - min) + min;
}

function samplePointForTarget(city, district, useSeed, exactSeed) {
  const seeds =
    district && district.seedCenters && district.seedCenters.length > 0
      ? district.seedCenters
      : city.seedCenters;

  if (useSeed && seeds && seeds.length > 0) {
    const seed = seeds[Math.floor(Math.random() * seeds.length)];
    if (exactSeed) {
      return { lat: seed[0], lng: seed[1] };
    }
    return {
      lat: seed[0] + randomInRange(-0.001, 0.001),
      lng: seed[1] + randomInRange(-0.001, 0.001),
    };
  }

  const bbox = district ? district.bbox : city.bbox;
  const [minLng, minLat, maxLng, maxLat] = bbox;

  if (district && Array.isArray(district.polygon)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const lat = randomInRange(minLat, maxLat);
      const lng = randomInRange(minLng, maxLng);
      if (pointInPolygon(lat, lng, district.polygon)) {
        return { lat, lng };
      }
    }
    if (seeds && seeds.length > 0) {
      const seed = seeds[Math.floor(Math.random() * seeds.length)];
      return { lat: seed[0], lng: seed[1] };
    }
  }

  return {
    lat: randomInRange(minLat, maxLat),
    lng: randomInRange(minLng, maxLng),
  };
}

async function queryMapillaryPoint(lat, lng, token, fetchImpl) {
  // Mapillary strictly requires radius <= 50 and rejects large bbox queries
  const url =
    `https://graph.mapillary.com/images` +
    `?access_token=${encodeURIComponent(token)}` +
    `&fields=id,thumb_2048_url,thumb_original_url,geometry,is_pano` +
    `&lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}` +
    `&radius=50&limit=50&is_pano=1`;

  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    return [];
  }
  const json = await response.json();
  if (!json || !Array.isArray(json.data)) {
    return [];
  }
  return json.data.filter(
    (img) =>
      img &&
      img.is_pano &&
      (img.thumb_2048_url || img.thumb_original_url) &&
      img.geometry &&
      Array.isArray(img.geometry.coordinates) &&
      img.geometry.coordinates.length >= 2
  );
}

async function refreshImageUrls(entry, token, fetchImpl) {
  const url =
    `https://graph.mapillary.com/${encodeURIComponent(entry.id)}` +
    `?access_token=${encodeURIComponent(token)}` +
    `&fields=id,thumb_2048_url,thumb_original_url`;

  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return entry;
    const data = await res.json();
    if (data && (data.thumb_2048_url || data.thumb_original_url)) {
      entry.imageUrl = data.thumb_2048_url || data.thumb_original_url;
      entry.fallbackUrl = data.thumb_original_url || data.thumb_2048_url;
      entry.urlFetchedAt = Date.now();
    }
  } catch (_) {}
  return entry;
}

function addToPool(poolKey, entries) {
  let pool = panoPools.get(poolKey);
  if (!pool) {
    pool = new Map();
    panoPools.set(poolKey, pool);
  }
  for (const item of entries) {
    if (pool.size >= MAX_POOL_SIZE && !pool.has(item.id)) {
      const oldestKey = pool.keys().next().value;
      pool.delete(oldestKey);
    }
    pool.set(item.id, item);
  }
}

function pickFromPool(poolKey, excludeIds) {
  const pool = panoPools.get(poolKey);
  if (!pool || pool.size === 0) return null;
  const available = [];
  for (const entry of pool.values()) {
    if (!excludeIds.has(entry.id)) {
      available.push(entry);
    }
  }
  if (available.length === 0) return null;
  return available[Math.floor(Math.random() * available.length)];
}

/**
 * Fetches a 360° Mapillary panorama in the target city or district.
 * Uses Pano Pool Cache + fast 2048px thumbnails (`thumb_2048_url`) for instant multi-player loading.
 */
async function fetchMapillaryLocation(regionCode = 'HN', excludeIds = new Set(), options = {}) {
  const token = options.token || DEFAULT_MAPILLARY_TOKEN;
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in this Node environment');
  }

  const district = options.districtCode ? getDistrict(options.districtCode) : null;
  const effectiveCityCode = district
    ? district.cityCode
    : regionCode === 'ALL'
    ? CITY_CODES[Math.floor(Math.random() * CITY_CODES.length)]
    : CITY_REGIONS[regionCode]
    ? regionCode
    : 'HN';

  const poolKey = district ? district.code : effectiveCityCode;

  // 1. Fast path: serve from Pano Pool Cache when available
  if (!options.bypassCache) {
    const cached = pickFromPool(poolKey, excludeIds);
    if (cached) {
      if (Date.now() - cached.urlFetchedAt > URL_TTL_MS) {
        await refreshImageUrls(cached, token, fetchImpl);
      }
      return { ...cached };
    }
  }

  const city = CITY_REGIONS[effectiveCityCode];
  const maxWaves = options.maxWaves || 10;
  const parallelPerWave = options.parallelPerWave || 3;

  for (let wave = 1; wave <= maxWaves; wave += 1) {
    const useSeed = wave >= 6;
    const exactSeed = wave >= 9;

    const tasks = [];
    for (let i = 0; i < parallelPerWave; i += 1) {
      const pt = samplePointForTarget(city, district, useSeed, exactSeed);
      tasks.push(queryMapillaryPoint(pt.lat, pt.lng, token, fetchImpl).catch(() => []));
    }

    const results = await Promise.all(tasks);
    const now = Date.now();
    const freshEntries = [];

    for (const batch of results) {
      for (const img of batch) {
        const lat = img.geometry.coordinates[1];
        const lng = img.geometry.coordinates[0];
        if (district && !pointInPolygon(lat, lng, district.polygon)) {
          continue;
        }
        const idStr = String(img.id);
        freshEntries.push({
          id: idStr,
          lat,
          lng,
          imageUrl: img.thumb_2048_url || img.thumb_original_url,
          fallbackUrl: img.thumb_original_url || img.thumb_2048_url,
          isPano: Boolean(img.is_pano),
          cityCode: effectiveCityCode,
          districtCode: district ? district.code : null,
          urlFetchedAt: now,
        });
      }
    }

    if (freshEntries.length > 0) {
      addToPool(poolKey, freshEntries);
      const unexcluded = freshEntries.filter((e) => !excludeIds.has(e.id));
      if (unexcluded.length > 0) {
        const picked = unexcluded[Math.floor(Math.random() * unexcluded.length)];
        return { ...picked };
      }
    }
  }

  throw new Error(
    district
      ? `Không tìm thấy ảnh 360° phù hợp trong ${district.name}. Vui lòng thử lại.`
      : `Không tìm thấy ảnh 360° phù hợp cho khu vực ${effectiveCityCode}. Vui lòng thử lại.`
  );
}

module.exports = {
  CITY_REGIONS,
  REGIONS,
  CITY_CODES,
  DEFAULT_MAPILLARY_TOKEN,
  getRegionInfo,
  getRegionsList,
  fetchMapillaryLocation,
  clearPanoCache,
};
