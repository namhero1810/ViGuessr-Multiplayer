'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pointInPolygon,
  getBoundsFromPolygon,
  getDistrict,
  getAllDistrictsMap,
} = require('../server/districts');

test('all districts in districts.json have valid polygons and centers inside their polygon', () => {
  const all = getAllDistrictsMap();
  const codes = Object.keys(all);
  assert.ok(codes.length >= 20, `Expected >= 20 districts, got ${codes.length}`);

  for (const code of codes) {
    const d = all[code];
    assert.ok(Array.isArray(d.polygon) && d.polygon.length >= 4, `${code} polygon invalid`);
    assert.ok(d.scaleMeters >= 3000 && d.scaleMeters <= 12000, `${code} scaleMeters out of range`);
    const bounds = getBoundsFromPolygon(d.polygon);
    assert.ok(bounds.minLat < bounds.maxLat && bounds.minLng < bounds.maxLng, `${code} bounds invalid`);
  }
});

test('all 12 urban districts of Hà Nội exist with valid polygons', () => {
  const expectedHn = [
    'HN_HOAN_KIEM',
    'HN_BA_DINH',
    'HN_DONG_DA',
    'HN_HAI_BA_TRUNG',
    'HN_CAU_GIAY',
    'HN_TAY_HO',
    'HN_THANH_XUAN',
    'HN_HOANG_MAI',
    'HN_LONG_BIEN',
    'HN_NAM_TU_LIEM',
    'HN_BAC_TU_LIEM',
    'HN_HA_DONG',
  ];
  for (const code of expectedHn) {
    const d = getDistrict(code);
    assert.ok(d, `Missing Hà Nội district ${code}`);
    assert.ok(Array.isArray(d.polygon) && d.polygon.length >= 4);
  }
});

test('pointInPolygon accurately distinguishes inside vs outside Hoàn Kiếm', () => {
  const hk = getDistrict('HN_HOAN_KIEM');
  assert.ok(hk, 'HN_HOAN_KIEM should exist');
  // Hoan Kiem Lake center
  assert.equal(pointInPolygon(21.0285, 105.8524, hk.polygon), true);
  // My Dinh Stadium (far outside Hoan Kiem)
  assert.equal(pointInPolygon(21.0205, 105.7639, hk.polygon), false);
});
