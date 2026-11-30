'use strict';

const EARTH_RADIUS_METERS = 6371000;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Computes exact surface distance between two coordinates using the Haversine formula.
 * Returns distance in meters rounded to 1 decimal place.
 */
function haversineMeters(lat1, lng1, lat2, lng2) {
  if (
    lat1 === null ||
    lat1 === undefined ||
    lng1 === null ||
    lng1 === undefined ||
    lat2 === null ||
    lat2 === undefined ||
    lng2 === null ||
    lng2 === undefined
  ) {
    return null;
  }

  if (lat1 === lat2 && lng1 === lng2) {
    return 0;
  }

  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(EARTH_RADIUS_METERS * c * 10) / 10;
}

/**
 * GeoGuessr-style exponential score (0..5000) scaled by map size.
 */
function calculateScore(distanceMeters, scaleMeters = 18000) {
  if (
    distanceMeters === null ||
    distanceMeters === undefined ||
    Number.isNaN(distanceMeters) ||
    !Number.isFinite(distanceMeters)
  ) {
    return 0;
  }
  if (distanceMeters <= 25) {
    return 5000;
  }
  const safeScale = Math.max(1000, scaleMeters || 18000);
  const raw = 5000 * Math.exp((-10 * distanceMeters) / safeScale);
  return Math.max(0, Math.min(5000, Math.round(raw)));
}

/**
 * Duels damage multiplier: x1.0 before `startRound`, then +0.5 each round starting at `startRound`.
 */
function getDuelsMultiplier(roundNumber, startRound = 5) {
  if (roundNumber < startRound) {
    return 1;
  }
  return 1 + (roundNumber - startRound + 1) * 0.5;
}

/**
 * Resolves a 1v1 Duels round between exactly two fighters.
 * @param {Array<{id: string, roundPoints: number, hp: number}>} fighters
 * @param {number} roundNumber
 * @param {number} multiplierStartRound
 */
function resolveDuelsRound(fighters, roundNumber, multiplierStartRound = 5) {
  if (!Array.isArray(fighters) || fighters.length !== 2) {
    throw new Error('1v1 Duels requires exactly 2 fighters');
  }

  const [a, b] = fighters;
  const multiplier = getDuelsMultiplier(roundNumber, multiplierStartRound);
  const diff = Math.abs((a.roundPoints || 0) - (b.roundPoints || 0));
  const damage = Math.round(diff * multiplier);

  let winnerOfRoundId = null;
  let loserOfRoundId = null;

  const updatedHpById = {
    [a.id]: a.hp,
    [b.id]: b.hp,
  };

  if (a.roundPoints > b.roundPoints) {
    winnerOfRoundId = a.id;
    loserOfRoundId = b.id;
    updatedHpById[b.id] = Math.max(0, b.hp - damage);
  } else if (b.roundPoints > a.roundPoints) {
    winnerOfRoundId = b.id;
    loserOfRoundId = a.id;
    updatedHpById[a.id] = Math.max(0, a.hp - damage);
  }

  const aDead = updatedHpById[a.id] <= 0;
  const bDead = updatedHpById[b.id] <= 0;
  const isMatchOver = aDead || bDead;

  let matchWinnerId = null;
  if (isMatchOver) {
    if (updatedHpById[a.id] > updatedHpById[b.id]) {
      matchWinnerId = a.id;
    } else if (updatedHpById[b.id] > updatedHpById[a.id]) {
      matchWinnerId = b.id;
    }
  }

  return {
    multiplier,
    damage,
    winnerOfRoundId,
    loserOfRoundId,
    updatedHpById,
    isMatchOver,
    matchWinnerId,
  };
}

module.exports = {
  haversineMeters,
  calculateScore,
  getDuelsMultiplier,
  resolveDuelsRound,
};
