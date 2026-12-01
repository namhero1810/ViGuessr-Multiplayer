'use strict';

const fs = require('fs');
const path = require('path');

const TARGETS = [
  // Hà Nội (7)
  { code: 'HN_HOAN_KIEM', cityCode: 'HN', name: 'Quận Hoàn Kiếm', query: 'Quận Hoàn Kiếm, Hà Nội, Vietnam', scaleMeters: 4500, seedCenters: [[21.0285, 105.8542], [21.0338, 105.8515]] },
  { code: 'HN_BA_DINH', cityCode: 'HN', name: 'Quận Ba Đình', query: 'Quận Ba Đình, Hà Nội, Vietnam', scaleMeters: 5500, seedCenters: [[21.0369, 105.8347], [21.0320, 105.8210]] },
  { code: 'HN_DONG_DA', cityCode: 'HN', name: 'Quận Đống Đa', query: 'Quận Đống Đa, Hà Nội, Vietnam', scaleMeters: 5500, seedCenters: [[21.0168, 105.8270], [21.0110, 105.8220]] },
  { code: 'HN_HAI_BA_TRUNG', cityCode: 'HN', name: 'Quận Hai Bà Trưng', query: 'Quận Hai Bà Trưng, Hà Nội, Vietnam', scaleMeters: 6000, seedCenters: [[21.0105, 105.8515], [21.0035, 105.8450]] },
  { code: 'HN_CAU_GIAY', cityCode: 'HN', name: 'Quận Cầu Giấy', query: 'Quận Cầu Giấy, Hà Nội, Vietnam', scaleMeters: 6500, seedCenters: [[21.0338, 105.7945], [21.0275, 105.7920]] },
  { code: 'HN_TAY_HO', cityCode: 'HN', name: 'Quận Tây Hồ', query: 'Quận Tây Hồ, Hà Nội, Vietnam', scaleMeters: 7500, seedCenters: [[21.0580, 105.8230], [21.0710, 105.8180]] },
  { code: 'HN_THANH_XUAN', cityCode: 'HN', name: 'Quận Thanh Xuân', query: 'Quận Thanh Xuân, Hà Nội, Vietnam', scaleMeters: 6000, seedCenters: [[20.9960, 105.8080], [20.9910, 105.8170]] },
  { code: 'HN_HOANG_MAI', cityCode: 'HN', name: 'Quận Hoàng Mai', query: 'Quận Hoàng Mai, Hà Nội, Vietnam', scaleMeters: 7500, seedCenters: [[20.9745, 105.8445], [20.9675, 105.8260], [20.9850, 105.8590]] },
  { code: 'HN_LONG_BIEN', cityCode: 'HN', name: 'Quận Long Biên', query: 'Quận Long Biên, Hà Nội, Vietnam', scaleMeters: 9000, seedCenters: [[21.0455, 105.8870], [21.0530, 105.9040], [21.0310, 105.8950]] },
  { code: 'HN_NAM_TU_LIEM', cityCode: 'HN', name: 'Quận Nam Từ Liêm', query: 'Quận Nam Từ Liêm, Hà Nội, Vietnam', scaleMeters: 8000, seedCenters: [[21.0205, 105.7640], [21.0080, 105.7780], [21.0310, 105.7710]] },
  { code: 'HN_BAC_TU_LIEM', cityCode: 'HN', name: 'Quận Bắc Từ Liêm', query: 'Quận Bắc Từ Liêm, Hà Nội, Vietnam', scaleMeters: 8500, seedCenters: [[21.0640, 105.7780], [21.0550, 105.7640], [21.0730, 105.7880]] },
  { code: 'HN_HA_DONG', cityCode: 'HN', name: 'Quận Hà Đông', query: 'Quận Hà Đông, Hà Nội, Vietnam', scaleMeters: 8500, seedCenters: [[20.9715, 105.7785], [20.9630, 105.7660], [20.9790, 105.7880]] },

  // TP. Hồ Chí Minh (7)
  { code: 'HCM_Q1', cityCode: 'TPHCM', name: 'Quận 1', query: 'Quận 1, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 5000, seedCenters: [[10.7769, 106.7009], [10.7798, 106.6990]] },
  { code: 'HCM_Q3', cityCode: 'TPHCM', name: 'Quận 3', query: 'Quận 3, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 4500, seedCenters: [[10.7820, 106.6860], [10.7760, 106.6890]] },
  { code: 'HCM_Q5', cityCode: 'TPHCM', name: 'Quận 5', query: 'Quận 5, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 4500, seedCenters: [[10.7553, 106.6667], [10.7540, 106.6780]] },
  { code: 'HCM_Q7', cityCode: 'TPHCM', name: 'Quận 7', query: 'Quận 7, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 8000, seedCenters: [[10.7320, 106.7210], [10.7280, 106.7060]] },
  { code: 'HCM_Q10', cityCode: 'TPHCM', name: 'Quận 10', query: 'Quận 10, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 4500, seedCenters: [[10.7730, 106.6680], [10.7680, 106.6650]] },
  { code: 'HCM_BINH_THANH', cityCode: 'TPHCM', name: 'Quận Bình Thạnh', query: 'Quận Bình Thạnh, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 7000, seedCenters: [[10.8020, 106.7100], [10.7930, 106.7140]] },
  { code: 'HCM_PHU_NHUAN', cityCode: 'TPHCM', name: 'Quận Phú Nhuận', query: 'Quận Phú Nhuận, Thành phố Hồ Chí Minh, Vietnam', scaleMeters: 4500, seedCenters: [[10.7990, 106.6800], [10.7940, 106.6760]] },

  // Đà Nẵng (4)
  { code: 'DN_HAI_CHAU', cityCode: 'DN', name: 'Quận Hải Châu', query: 'Quận Hải Châu, Đà Nẵng, Vietnam', scaleMeters: 6500, seedCenters: [[16.0610, 108.2210], [16.0718, 108.2242]] },
  { code: 'DN_THANH_KHE', cityCode: 'DN', name: 'Quận Thanh Khê', query: 'Quận Thanh Khê, Đà Nẵng, Vietnam', scaleMeters: 5500, seedCenters: [[16.0640, 108.1930], [16.0580, 108.1870]] },
  { code: 'DN_SON_TRA', cityCode: 'DN', name: 'Quận Sơn Trà', query: 'Quận Sơn Trà, Đà Nẵng, Vietnam', scaleMeters: 8000, seedCenters: [[16.0720, 108.2390], [16.0620, 108.2450]] },
  { code: 'DN_NGU_HANH_SON', cityCode: 'DN', name: 'Quận Ngũ Hành Sơn', query: 'Quận Ngũ Hành Sơn, Đà Nẵng, Vietnam', scaleMeters: 8500, seedCenters: [[16.0310, 108.2470], [16.0040, 108.2620]] },

  // Hải Phòng (3)
  { code: 'HP_HONG_BANG', cityCode: 'HP', name: 'Quận Hồng Bàng', query: 'Quận Hồng Bàng, Hải Phòng, Vietnam', scaleMeters: 6000, seedCenters: [[20.8610, 106.6740], [20.8580, 106.6800]] },
  { code: 'HP_NGO_QUYEN', cityCode: 'HP', name: 'Quận Ngô Quyền', query: 'Quận Ngô Quyền, Hải Phòng, Vietnam', scaleMeters: 5500, seedCenters: [[20.8561, 106.6880], [20.8480, 106.7010]] },
  { code: 'HP_LE_CHAN', cityCode: 'HP', name: 'Quận Lê Chân', query: 'Quận Lê Chân, Hải Phòng, Vietnam', scaleMeters: 5500, seedCenters: [[20.8449, 106.6840], [20.8370, 106.6820]] },

  // Huế & Nam Định (2)
  { code: 'HUE_TRUNG_TAM', cityCode: 'HUE', name: 'Trung tâm Huế', query: 'Thành phố Huế, Thừa Thiên Huế, Vietnam', scaleMeters: 8500, seedCenters: [[16.4637, 107.5909], [16.4698, 107.5784]] },
  { code: 'ND_TP', cityCode: 'ND', name: 'TP. Nam Định', query: 'Thành phố Nam Định, Nam Định, Vietnam', scaleMeters: 7500, seedCenters: [[20.4275, 106.1684], [20.4200, 106.1780]] },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function simplifyRing(ring, maxPoints = 55) {
  if (!Array.isArray(ring) || ring.length === 0) return [];
  // GeoJSON ring is [lng, lat]; convert to [lat, lng]
  const pts = ring.map(([lng, lat]) => [
    Math.round(lat * 100000) / 100000,
    Math.round(lng * 100000) / 100000,
  ]);

  // Remove closing duplicate if present
  const first = pts[0];
  const last = pts[pts.length - 1];
  const clean =
    first[0] === last[0] && first[1] === last[1] ? pts.slice(0, -1) : pts;

  if (clean.length <= maxPoints) return clean;
  const step = clean.length / maxPoints;
  const sampled = [];
  for (let i = 0; i < maxPoints; i += 1) {
    sampled.push(clean[Math.floor(i * step)]);
  }
  return sampled;
}

function extractLargestRing(geojson) {
  if (!geojson) return null;
  if (geojson.type === 'Polygon' && Array.isArray(geojson.coordinates)) {
    return geojson.coordinates[0];
  }
  if (geojson.type === 'MultiPolygon' && Array.isArray(geojson.coordinates)) {
    let best = null;
    for (const poly of geojson.coordinates) {
      if (poly[0] && (!best || poly[0].length > best.length)) {
        best = poly[0];
      }
    }
    return best;
  }
  return null;
}

function computeStats(polygon) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of polygon) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return {
    bbox: [minLng, minLat, maxLng, maxLat],
    center: [
      Math.round(((minLat + maxLat) / 2) * 100000) / 100000,
      Math.round(((minLng + maxLng) / 2) * 100000) / 100000,
    ],
  };
}

function makeFallbackPolygon(seed) {
  const [lat, lng] = seed;
  const dLat = 0.014;
  const dLng = 0.016;
  return [
    [lat - dLat, lng - dLng],
    [lat - dLat, lng + dLng],
    [lat + dLat, lng + dLng],
    [lat + dLat, lng - dLng],
  ];
}

async function fetchDistrict(item) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
    item.query
  )}&format=json&polygon_geojson=1&limit=1`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'VNGuessr-Builder/1.0' },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0 && data[0].geojson) {
        const ring = extractLargestRing(data[0].geojson);
        if (ring && ring.length >= 4) {
          const polygon = simplifyRing(ring, 55);
          const stats = computeStats(polygon);
          return {
            code: item.code,
            cityCode: item.cityCode,
            name: item.name,
            scaleMeters: item.scaleMeters,
            seedCenters: item.seedCenters,
            center: stats.center,
            bbox: stats.bbox,
            polygon,
            source: 'nominatim',
          };
        }
      }
    }
  } catch (err) {
    console.warn(`Warning for ${item.code}:`, err.message);
  }

  const polygon = makeFallbackPolygon(item.seedCenters[0]);
  const stats = computeStats(polygon);
  return {
    code: item.code,
    cityCode: item.cityCode,
    name: item.name,
    scaleMeters: item.scaleMeters,
    seedCenters: item.seedCenters,
    center: stats.center,
    bbox: stats.bbox,
    polygon,
    source: 'fallback',
  };
}

async function main() {
  const onlyMissing = process.argv.includes('--only-missing');
  const outDir = path.join(__dirname, '..', 'server', 'data');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'districts.json');

  let out = {};
  if (onlyMissing && fs.existsSync(outFile)) {
    try {
      out = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    } catch (_) {
      out = {};
    }
  }

  for (const item of TARGETS) {
    if (onlyMissing && out[item.code]) {
      continue;
    }
    const d = await fetchDistrict(item);
    out[d.code] = d;
    console.log(`${d.code} (${d.name}): ${d.polygon.length} pts [${d.source}]`);
    await sleep(1100);
  }

  fs.writeFileSync(outFile, JSON.stringify(out, null, 2), 'utf8');
  console.log(`Saved ${Object.keys(out).length} districts to ${outFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
