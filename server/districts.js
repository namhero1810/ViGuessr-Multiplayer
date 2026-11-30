'use strict';

const fs = require('fs');
const path = require('path');

const DATA_PATH = path.join(__dirname, 'data', 'districts.json');
let DISTRICTS = {};
try {
  DISTRICTS = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
} catch (_) {
  DISTRICTS = {};
}

/**
 * Ray-casting point-in-polygon check.
 * Polygon vertices are [lat, lng].
 */
function pointInPolygon(lat, lng, polygon) {
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Array.isArray(polygon) ||
    polygon.length < 3
  ) {
    return false;
  }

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

function getBoundsFromPolygon(polygon) {
  if (!Array.isArray(polygon) || polygon.length === 0) return null;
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
  return { minLat, maxLat, minLng, maxLng };
}

function getDistrict(districtCode) {
  if (!districtCode) return null;
  return DISTRICTS[String(districtCode)] || null;
}

function getDistrictsByCity(cityCode) {
  return Object.values(DISTRICTS).filter((d) => d.cityCode === cityCode);
}

function getAllDistrictsMap() {
  return DISTRICTS;
}

module.exports = {
  pointInPolygon,
  getBoundsFromPolygon,
  getDistrict,
  getDistrictsByCity,
  getAllDistrictsMap,
};
