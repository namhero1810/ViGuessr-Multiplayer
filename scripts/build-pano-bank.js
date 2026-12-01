'use strict';

const fs = require('fs');
const path = require('path');
const {
  CITY_REGIONS,
  DEFAULT_MAPILLARY_TOKEN,
  getCellKey,
} = require('../server/locations');
const { getAllDistrictsMap, pointInPolygon } = require('../server/districts');

const TOKEN = process.env.MAPILLARY_TOKEN || DEFAULT_MAPILLARY_TOKEN;

function randomInRange(min, max) {
  return Math.random() * (max - min) + min;
}

async function queryPoint(lat, lng) {
  const url =
    `https://graph.mapillary.com/images` +
    `?access_token=${encodeURIComponent(TOKEN)}` +
    `&fields=id,geometry,is_pano` +
    `&lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}` +
    `&radius=50&limit=50&is_pano=1`;

  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return [];
  const json = await res.json();
  if (!json || !Array.isArray(json.data)) return [];
  return json.data.filter(
    (img) =>
      img &&
      img.is_pano &&
      img.geometry &&
      Array.isArray(img.geometry.coordinates) &&
      img.geometry.coordinates.length >= 2
  );
}

async function harvestDistrict(district, targetCells = 14) {
  const cellMap = new Map();
  const [minLng, minLat, maxLng, maxLat] = district.bbox;
  const seeds = district.seedCenters || [];

  for (let wave = 1; wave <= 10 && cellMap.size < targetCells; wave += 1) {
    const pts = [];
    for (let i = 0; i < 4; i += 1) {
      if (wave <= 6) {
        let found = null;
        for (let t = 0; t < 20; t += 1) {
          const lat = randomInRange(minLat, maxLat);
          const lng = randomInRange(minLng, maxLng);
          if (pointInPolygon(lat, lng, district.polygon)) {
            found = { lat, lng };
            break;
          }
        }
        if (found) {
          pts.push(found);
          continue;
        }
      }
      if (seeds.length > 0) {
        const s = seeds[(wave + i) % seeds.length];
        const j = wave >= 9 ? 0.0005 : 0.002;
        pts.push({
          lat: s[0] + randomInRange(-j, j),
          lng: s[1] + randomInRange(-j, j),
        });
      }
    }

    const batches = await Promise.all(
      pts.map((p) => queryPoint(p.lat, p.lng).catch(() => []))
    );

    for (const batch of batches) {
      for (const img of batch) {
        const lat = img.geometry.coordinates[1];
        const lng = img.geometry.coordinates[0];
        if (!pointInPolygon(lat, lng, district.polygon)) continue;
        const cell = getCellKey(lat, lng, true);
        if (!cellMap.has(cell)) {
          cellMap.set(cell, {
            id: String(img.id),
            lat: Math.round(lat * 1e6) / 1e6,
            lng: Math.round(lng * 1e6) / 1e6,
            cityCode: district.cityCode,
            districtCode: district.code,
          });
        }
      }
    }
  }

  return Array.from(cellMap.values());
}

async function harvestCityExtras(city, existingCityCells, targetTotalCells = 45) {
  const cellMap = new Map(existingCityCells);
  const [minLng, minLat, maxLng, maxLat] = city.bbox;
  const seeds = city.seedCenters || [];
  const extras = [];

  for (let wave = 1; wave <= 12 && cellMap.size < targetTotalCells; wave += 1) {
    const pts = [];
    for (let i = 0; i < 5; i += 1) {
      if (i % 2 === 0 && seeds.length > 0) {
        const s = seeds[(wave * 5 + i) % seeds.length];
        pts.push({
          lat: s[0] + randomInRange(-0.008, 0.008),
          lng: s[1] + randomInRange(-0.008, 0.008),
        });
      } else {
        pts.push({
          lat: randomInRange(minLat, maxLat),
          lng: randomInRange(minLng, maxLng),
        });
      }
    }

    const batches = await Promise.all(
      pts.map((p) => queryPoint(p.lat, p.lng).catch(() => []))
    );

    for (const batch of batches) {
      for (const img of batch) {
        const lat = img.geometry.coordinates[1];
        const lng = img.geometry.coordinates[0];
        const cell = getCellKey(lat, lng, false);
        if (!cellMap.has(cell)) {
          const item = {
            id: String(img.id),
            lat: Math.round(lat * 1e6) / 1e6,
            lng: Math.round(lng * 1e6) / 1e6,
            cityCode: city.code,
            districtCode: null,
          };
          cellMap.set(cell, item);
          extras.push(item);
        }
      }
    }
  }

  return { extras, totalCityCells: cellMap.size };
}

async function main() {
  const mergeArg = process.argv.find((a) => a.startsWith('--merge-districts='));
  const outPath = path.join(__dirname, '..', 'server', 'data', 'pano_bank.json');
  const byId = new Map();

  if (mergeArg) {
    const codes = new Set(mergeArg.replace('--merge-districts=', '').split(',').map((s) => s.trim()).filter(Boolean));
    if (fs.existsSync(outPath)) {
      const existing = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      for (const item of existing) byId.set(item.id, item);
    }
    const allDistricts = getAllDistrictsMap();
    for (const code of codes) {
      const d = allDistricts[code];
      if (!d) continue;
      const items = await harvestDistrict(d, 16);
      for (const item of items) {
        if (!byId.has(item.id)) byId.set(item.id, item);
      }
      console.log(`Merged District ${d.code}: ${items.length} cells`);
    }
    const allItems = Array.from(byId.values());
    fs.writeFileSync(outPath, JSON.stringify(allItems), 'utf8');
    console.log(`Saved ${allItems.length} total unique 360 panos to ${outPath}`);
    return;
  }

  const districts = Object.values(getAllDistrictsMap());
  const cityCells = new Map();

  for (const d of districts) {
    const items = await harvestDistrict(d, 14);
    for (const item of items) {
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
      }
      let cMap = cityCells.get(item.cityCode);
      if (!cMap) {
        cMap = new Map();
        cityCells.set(item.cityCode, cMap);
      }
      const cCell = getCellKey(item.lat, item.lng, false);
      if (!cMap.has(cCell)) cMap.set(cCell, item);
    }
    console.log(`District ${d.code}: ${items.length} cells`);
  }

  for (const city of Object.values(CITY_REGIONS)) {
    const existing = cityCells.get(city.code) || new Map();
    const { extras, totalCityCells } = await harvestCityExtras(city, existing, 45);
    for (const item of extras) {
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
    console.log(`City ${city.code}: +${extras.length} extra cells (total ~${totalCityCells} city cells)`);
  }

  const allItems = Array.from(byId.values());
  fs.writeFileSync(outPath, JSON.stringify(allItems), 'utf8');
  console.log(`Saved ${allItems.length} total unique 360 panos to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
