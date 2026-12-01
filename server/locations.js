'use strict';

const {
  getDistrict,
  getDistrictsByCity,
  pointInPolygon,
} = require('./districts');
const { haversineMeters } = require('./scoring');

const DEFAULT_MAPILLARY_TOKEN =
  process.env.MAPILLARY_TOKEN ||
  'MLY|24113623194974280|5bf83fa202912f1cc3210b2cf968fb65';

const URL_TTL_MS = 45 * 60 * 1000;
const MAX_POOL_CELLS = 300;
const CITY_CELL_DEG = 0.004; // ~440m grid cell
const DISTRICT_CELL_DEG = 0.0014; // ~155m grid cell
const DEFAULT_CITY_MIN_DIST = 1200; // meters
const DEFAULT_DISTRICT_MIN_DIST = 350; // meters

const CITY_REGIONS = {
  HN: {
    code: 'HN',
    name: 'Hà Nội',
    bbox: [105.7550, 20.9650, 105.9050, 21.0780],
    center: [21.0285, 105.8542],
    defaultZoom: 12,
    scaleMeters: 20000,
    seedCenters: [
      [21.0285, 105.8542], // Hoàn Kiếm
      [21.0369, 105.8347], // Ba Đình
      [21.0615, 105.8220], // Tây Hồ
      [21.0168, 105.8270], // Đống Đa
      [21.0075, 105.8520], // Hai Bà Trưng
      [21.0338, 105.7945], // Cầu Giấy
      [20.9960, 105.8080], // Thanh Xuân
      [21.0205, 105.7640], // Mỹ Đình - Nam Từ Liêm
      [21.0455, 105.8870], // Long Biên
      [20.9795, 105.8440], // Hoàng Mai
      [20.9715, 105.7785], // Hà Đông
      [21.0585, 105.7830], // Bắc Từ Liêm
    ],
  },
  TPHCM: {
    code: 'TPHCM',
    name: 'TP. Hồ Chí Minh',
    bbox: [106.6150, 10.7150, 106.7600, 10.8400],
    center: [10.7769, 106.7009],
    defaultZoom: 12,
    scaleMeters: 24000,
    seedCenters: [
      [10.7769, 106.7009], // Quận 1
      [10.7820, 106.6860], // Quận 3
      [10.7553, 106.6667], // Quận 5
      [10.7320, 106.7210], // Quận 7
      [10.7730, 106.6680], // Quận 10
      [10.8020, 106.7100], // Bình Thạnh
      [10.7990, 106.6800], // Phú Nhuận
      [10.8015, 106.6525], // Tân Bình
      [10.8350, 106.6740], // Gò Vấp
      [10.8050, 106.7450], // Thảo Điền - Thủ Đức
    ],
  },
  DN: {
    code: 'DN',
    name: 'Đà Nẵng',
    bbox: [108.1650, 15.9950, 108.2650, 16.1050],
    center: [16.0610, 108.2210],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [16.0610, 108.2210], // Cầu Rồng / Hải Châu
      [16.0718, 108.2242], // Hải Châu Bắc
      [16.0640, 108.1930], // Thanh Khê
      [16.0720, 108.2390], // Sơn Trà
      [16.0550, 108.2460], // Mỹ Khê
      [16.0310, 108.2470], // Ngũ Hành Sơn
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
      [16.4790, 107.5960],
    ],
  },
  HP: {
    code: 'HP',
    name: 'Hải Phòng',
    bbox: [106.6450, 20.8000, 106.7500, 20.9000],
    center: [20.8561, 106.6822],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [20.8561, 106.6822],
      [20.8449, 106.6881],
      [20.8610, 106.6740],
      [20.8380, 106.7050],
      [20.8320, 106.6780],
    ],
  },
  ND: {
    code: 'ND',
    name: 'Nam Định',
    bbox: [106.0500, 20.3800, 106.2200, 20.4700],
    center: [20.4275, 106.1684],
    defaultZoom: 12,
    scaleMeters: 22000,
    seedCenters: [
      [20.4275, 106.1684],
      [20.4200, 106.1780],
      [20.4360, 106.1590],
      [20.4140, 106.1620],
      [20.4320, 106.1850],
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

// Spatial Grid Pano Pool Cache: poolKey -> Map<cellKey, entry>
const panoPools = new Map();

function clearPanoCache() {
  panoPools.clear();
}

function getPoolSize(poolKey) {
  const pool = panoPools.get(poolKey);
  return pool ? pool.size : 0;
}

function getCellKey(lat, lng, isDistrict = false) {
  const deg = isDistrict ? DISTRICT_CELL_DEG : CITY_CELL_DEG;
  return `${Math.floor(lat / deg)}:${Math.floor(lng / deg)}`;
}

function minDistanceToAny(lat, lng, excludeCoords = []) {
  if (!Array.isArray(excludeCoords) || excludeCoords.length === 0) {
    return Infinity;
  }
  let min = Infinity;
  for (const c of excludeCoords) {
    if (!c || typeof c.lat !== 'number' || typeof c.lng !== 'number') continue;
    const d = haversineMeters(lat, lng, c.lat, c.lng);
    if (d !== null && d < min) {
      min = d;
    }
  }
  return min;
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

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickDiverseSeeds(seeds, excludeCoords, minDist) {
  if (!Array.isArray(seeds) || seeds.length === 0) return [];
  const far = seeds.filter((s) => minDistanceToAny(s[0], s[1], excludeCoords) >= minDist);
  if (far.length > 0) return shuffleArray(far);
  return [...seeds].sort(
    (a, b) =>
      minDistanceToAny(b[0], b[1], excludeCoords) -
      minDistanceToAny(a[0], a[1], excludeCoords)
  );
}

function sampleWavePoints(city, district, wave, count, excludeCoords, minDist) {
  const points = [];
  const bbox = district ? district.bbox : city.bbox;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const seeds =
    district && district.seedCenters && district.seedCenters.length > 0
      ? district.seedCenters
      : city.seedCenters;
  const diverseSeeds = pickDiverseSeeds(seeds, excludeCoords, minDist);

  for (let i = 0; i < count; i += 1) {
    if (district) {
      // District mode: prioritize polygon interior points far from excludeCoords
      let chosen = null;
      if (wave <= 6 && Array.isArray(district.polygon)) {
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const lat = randomInRange(minLat, maxLat);
          const lng = randomInRange(minLng, maxLng);
          if (
            pointInPolygon(lat, lng, district.polygon) &&
            minDistanceToAny(lat, lng, excludeCoords) >= minDist
          ) {
            chosen = { lat, lng };
            break;
          }
        }
      }
      if (!chosen && diverseSeeds.length > 0) {
        const seed = diverseSeeds[i % diverseSeeds.length];
        const jitter = wave >= 9 ? 0.0005 : 0.0018;
        chosen = {
          lat: seed[0] + randomInRange(-jitter, jitter),
          lng: seed[1] + randomInRange(-jitter, jitter),
        };
      }
      if (!chosen) {
        chosen = {
          lat: randomInRange(minLat, maxLat),
          lng: randomInRange(minLng, maxLng),
        };
      }
      points.push(chosen);
    } else {
      // City mode: mix stratified urban seed zones with wide random bbox probes
      const preferRandomBbox = i % 3 === 2 && wave <= 7;
      let chosen = null;

      if (preferRandomBbox) {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const lat = randomInRange(minLat, maxLat);
          const lng = randomInRange(minLng, maxLng);
          if (minDistanceToAny(lat, lng, excludeCoords) >= minDist) {
            chosen = { lat, lng };
            break;
          }
        }
      }

      if (!chosen && diverseSeeds.length > 0) {
        const seed = diverseSeeds[(wave * count + i) % diverseSeeds.length];
        const jitter = wave >= 9 ? 0.0015 : 0.008;
        chosen = {
          lat: seed[0] + randomInRange(-jitter, jitter),
          lng: seed[1] + randomInRange(-jitter, jitter),
        };
      }

      if (!chosen) {
        chosen = {
          lat: randomInRange(minLat, maxLat),
          lng: randomInRange(minLng, maxLng),
        };
      }
      points.push(chosen);
    }
  }

  return points;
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

function addToPool(poolKey, entries, isDistrict = false) {
  let pool = panoPools.get(poolKey);
  if (!pool) {
    pool = new Map();
    panoPools.set(poolKey, pool);
  }
  // Keep at most 1 representative entry per spatial grid cell
  for (const item of entries) {
    const cellKey = getCellKey(item.lat, item.lng, isDistrict);
    if (pool.has(cellKey)) continue;
    if (pool.size >= MAX_POOL_CELLS) {
      const oldestKey = pool.keys().next().value;
      pool.delete(oldestKey);
    }
    pool.set(cellKey, item);
  }
}

function getEligiblePoolEntries(poolKey, excludeIds, excludeCoords, minDist) {
  const pool = panoPools.get(poolKey);
  if (!pool || pool.size === 0) return [];
  const eligible = [];
  for (const entry of pool.values()) {
    if (excludeIds.has(entry.id)) continue;
    if (minDistanceToAny(entry.lat, entry.lng, excludeCoords) >= minDist) {
      eligible.push(entry);
    }
  }
  return eligible;
}

function warmPoolInBackground(city, district, poolKey, excludeCoords, minDist, token, fetchImpl) {
  const pts = sampleWavePoints(city, district, 1, 1, excludeCoords, minDist);
  if (pts.length === 0) return;
  queryMapillaryPoint(pts[0].lat, pts[0].lng, token, fetchImpl)
    .then((batch) => {
      const now = Date.now();
      const entries = [];
      for (const img of batch) {
        const lat = img.geometry.coordinates[1];
        const lng = img.geometry.coordinates[0];
        if (district && !pointInPolygon(lat, lng, district.polygon)) continue;
        entries.push({
          id: String(img.id),
          lat,
          lng,
          imageUrl: img.thumb_2048_url || img.thumb_original_url,
          fallbackUrl: img.thumb_original_url || img.thumb_2048_url,
          isPano: Boolean(img.is_pano),
          cityCode: city.code,
          districtCode: district ? district.code : null,
          urlFetchedAt: now,
        });
      }
      if (entries.length > 0) {
        addToPool(poolKey, entries, Boolean(district));
      }
    })
    .catch(() => {});
}

/**
 * Fetches a diverse 360° Mapillary panorama in the target city or district.
 * Deduplicates by spatial grid cell and enforces minimum separation from previous rounds.
 */
async function fetchMapillaryLocation(regionCode = 'HN', excludeIds = new Set(), options = {}) {
  const token = options.token || DEFAULT_MAPILLARY_TOKEN;
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in this Node environment');
  }

  const district = options.districtCode ? getDistrict(options.districtCode) : null;
  let effectiveCityCode;
  if (district) {
    effectiveCityCode = district.cityCode;
  } else if (regionCode === 'ALL') {
    const excludeCities = new Set(options.excludeCities || []);
    const freshCities = CITY_CODES.filter((c) => !excludeCities.has(c));
    const poolCities = freshCities.length > 0 ? freshCities : CITY_CODES;
    effectiveCityCode = poolCities[Math.floor(Math.random() * poolCities.length)];
  } else {
    effectiveCityCode = CITY_REGIONS[regionCode] ? regionCode : 'HN';
  }

  const city = CITY_REGIONS[effectiveCityCode];
  const poolKey = district ? district.code : effectiveCityCode;
  const excludeCoords = Array.isArray(options.excludeCoords) ? options.excludeCoords : [];
  const targetMinDist =
    options.minDistanceMeters ??
    (district ? DEFAULT_DISTRICT_MIN_DIST : DEFAULT_CITY_MIN_DIST);
  const minDiverseCells = district ? 6 : 12;

  // 1. Serve from pool only when the pool already has rich spatial diversity
  if (!options.bypassCache) {
    const eligible = getEligiblePoolEntries(
      poolKey,
      excludeIds,
      excludeCoords,
      targetMinDist
    );
    if (eligible.length >= minDiverseCells) {
      const picked = eligible[Math.floor(Math.random() * eligible.length)];
      if (Date.now() - picked.urlFetchedAt > URL_TTL_MS) {
        await refreshImageUrls(picked, token, fetchImpl);
      }
      if (!options.disableBackgroundWarm && getPoolSize(poolKey) < 80) {
        warmPoolInBackground(
          city,
          district,
          poolKey,
          [...excludeCoords, { lat: picked.lat, lng: picked.lng }],
          targetMinDist,
          token,
          fetchImpl
        );
      }
      return { ...picked };
    }
  }

  // 2. Actively probe unvisited zones across the city/district
  const maxWaves = options.maxWaves || 10;
  const parallelPerWave = options.parallelPerWave || 3;

  for (let wave = 1; wave <= maxWaves; wave += 1) {
    const pts = sampleWavePoints(
      city,
      district,
      wave,
      parallelPerWave,
      excludeCoords,
      targetMinDist
    );
    const results = await Promise.all(
      pts.map((pt) => queryMapillaryPoint(pt.lat, pt.lng, token, fetchImpl).catch(() => []))
    );

    const now = Date.now();
    const freshEntries = [];

    for (const batch of results) {
      for (const img of batch) {
        const lat = img.geometry.coordinates[1];
        const lng = img.geometry.coordinates[0];
        if (district && !pointInPolygon(lat, lng, district.polygon)) {
          continue;
        }
        freshEntries.push({
          id: String(img.id),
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
      addToPool(poolKey, freshEntries, Boolean(district));
      const farCandidates = freshEntries.filter(
        (e) =>
          !excludeIds.has(e.id) &&
          minDistanceToAny(e.lat, e.lng, excludeCoords) >= targetMinDist
      );
      if (farCandidates.length > 0) {
        const picked = farCandidates[Math.floor(Math.random() * farCandidates.length)];
        return { ...picked };
      }
    }
  }

  // 3. Relaxed separation fallback from pool if area is small or sparse
  const fallbackSteps = district ? [150, 60, 0] : [600, 250, 0];
  for (const distThreshold of fallbackSteps) {
    const eligible = getEligiblePoolEntries(
      poolKey,
      excludeIds,
      excludeCoords,
      distThreshold
    );
    if (eligible.length > 0) {
      const picked = eligible[Math.floor(Math.random() * eligible.length)];
      if (Date.now() - picked.urlFetchedAt > URL_TTL_MS) {
        await refreshImageUrls(picked, token, fetchImpl);
      }
      return { ...picked };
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
  getPoolSize,
  getCellKey,
  minDistanceToAny,
};
