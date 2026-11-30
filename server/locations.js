'use strict';

const DEFAULT_MAPILLARY_TOKEN =
  process.env.MAPILLARY_TOKEN ||
  'MLY|24113623194974280|5bf83fa202912f1cc3210b2cf968fb65';

const CITY_REGIONS = {
  HN: {
    code: 'HN',
    name: 'Hà Nội',
    bbox: [105.7700, 20.9600, 105.8800, 21.0500],
    center: [21.0285, 105.8542],
    defaultZoom: 12,
    scaleMeters: 18000,
    seedCenters: [
      [21.0285, 105.8542], // Hồ Hoàn Kiếm
      [21.0369, 105.8347], // Ba Đình
      [21.0168, 105.8270], // Đống Đa
      [21.0245, 105.8412], // Hai Bà Trưng
      [21.0338, 105.8005], // Cầu Giấy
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
      [10.7769, 106.7009], // Quận 1
      [10.7798, 106.6990], // Nhà thờ Đức Bà
      [10.7553, 106.6667], // Quận 5
      [10.7950, 106.6750], // Phú Nhuận
      [10.7880, 106.7150], // Bình Thạnh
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
      [16.0610, 108.2210], // Cầu Rồng
      [16.0718, 108.2242], // Hải Châu
      [16.0595, 108.2448], // Mỹ Khê
      [16.0472, 108.2100], // Thanh Khê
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
      [16.4637, 107.5909], // Trung tâm Huế
      [16.4698, 107.5784], // Kinh thành Huế
      [16.4565, 107.5990], // Phú Hội
      [16.4530, 107.5720], // Đống Đa Huế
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
      [20.8561, 106.6822], // Nhà hát lớn Hải Phòng
      [20.8449, 106.6881], // Lê Chân
      [20.8610, 106.6740], // Hồng Bàng
      [20.8380, 106.7050], // Ngô Quyền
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
      [20.4275, 106.1684], // TP Nam Định
      [20.4200, 106.1780], // Hồ Vị Xuyên
      [20.4360, 106.1590], // Ga Nam Định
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
  }));
}

function randomInRange(min, max) {
  return Math.random() * (max - min) + min;
}

function samplePointForCity(city, useSeed, exactSeed = false) {
  if (useSeed && city.seedCenters && city.seedCenters.length > 0) {
    const seed = city.seedCenters[Math.floor(Math.random() * city.seedCenters.length)];
    if (exactSeed) {
      return { lat: seed[0], lng: seed[1] };
    }
    const lat = seed[0] + randomInRange(-0.001, 0.001);
    const lng = seed[1] + randomInRange(-0.001, 0.001);
    return { lat, lng };
  }
  const [minLng, minLat, maxLng, maxLat] = city.bbox;
  return {
    lat: randomInRange(minLat, maxLat),
    lng: randomInRange(minLng, maxLng),
  };
}

async function queryMapillaryPoint(lat, lng, radius, token, fetchImpl) {
  const url =
    `https://graph.mapillary.com/images` +
    `?access_token=${encodeURIComponent(token)}` +
    `&fields=id,thumb_original_url,geometry,is_pano` +
    `&lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}` +
    `&radius=${radius}&limit=50&is_pano=1`;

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
      img.thumb_original_url &&
      img.geometry &&
      Array.isArray(img.geometry.coordinates) &&
      img.geometry.coordinates.length >= 2
  );
}

/**
 * Fetches a random Mapillary 360° panorama inside the requested region.
 * Never uses Mapillary `bbox=` because Mapillary rejects bbox queries on large ranges.
 */
async function fetchMapillaryLocation(regionCode = 'HN', excludeIds = new Set(), options = {}) {
  const token = options.token || DEFAULT_MAPILLARY_TOKEN;
  const fetchImpl = options.fetchImpl || global.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in this Node environment');
  }

  const maxWaves = options.maxWaves || 10;
  const parallelPerWave = options.parallelPerWave || 3;

  for (let wave = 1; wave <= maxWaves; wave += 1) {
    const cityCode =
      regionCode === 'ALL'
        ? CITY_CODES[Math.floor(Math.random() * CITY_CODES.length)]
        : CITY_REGIONS[regionCode]
        ? regionCode
        : 'HN';
    const city = CITY_REGIONS[cityCode];

    const radius = 50;
    const useSeed = wave >= 7;
    const exactSeed = wave >= 9;

    const tasks = [];
    for (let i = 0; i < parallelPerWave; i += 1) {
      const pt = samplePointForCity(city, useSeed, exactSeed);
      tasks.push(
        queryMapillaryPoint(pt.lat, pt.lng, radius, token, fetchImpl).catch(() => [])
      );
    }

    const results = await Promise.all(tasks);
    const candidates = [];
    for (const batch of results) {
      for (const img of batch) {
        const idStr = String(img.id);
        if (!excludeIds.has(idStr)) {
          candidates.push(img);
        }
      }
    }

    if (candidates.length > 0) {
      const picked = candidates[Math.floor(Math.random() * candidates.length)];
      return {
        id: String(picked.id),
        lat: picked.geometry.coordinates[1],
        lng: picked.geometry.coordinates[0],
        imageUrl: picked.thumb_original_url,
        isPano: Boolean(picked.is_pano),
        cityCode,
      };
    }
  }

  throw new Error(`Không tìm thấy ảnh 360° Mapillary phù hợp cho khu vực ${regionCode}. Vui lòng thử lại.`);
}

module.exports = {
  CITY_REGIONS,
  REGIONS,
  CITY_CODES,
  DEFAULT_MAPILLARY_TOKEN,
  getRegionInfo,
  getRegionsList,
  fetchMapillaryLocation,
};
