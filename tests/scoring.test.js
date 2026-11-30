'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  haversineMeters,
  calculateScore,
  getDuelsMultiplier,
  resolveDuelsRound,
} = require('../server/scoring');

test('haversineMeters calculates accurate distance and handles identical/null coords', () => {
  assert.equal(haversineMeters(21.0285, 105.8542, 21.0285, 105.8542), 0);
  assert.equal(haversineMeters(null, 105.8542, 21.0285, 105.8542), null);

  // Hoan Kiem Lake to Ba Dinh Square (~2.2 km)
  const dist = haversineMeters(21.0285, 105.8542, 21.0369, 105.8347);
  assert.ok(dist > 2000 && dist < 2400, `Expected ~2200m, got ${dist}`);
});

test('calculateScore awards 5000 within 25m, 0 for null, and scales with map size', () => {
  assert.equal(calculateScore(null, 18000), 0);
  assert.equal(calculateScore(0, 18000), 5000);
  assert.equal(calculateScore(25, 18000), 5000);

  const cityScore = calculateScore(3000, 18000);
  const countryScore = calculateScore(3000, 1500000);
  assert.ok(cityScore < countryScore, 'Country map should be more forgiving than city map');
  assert.ok(cityScore > 0 && cityScore < 5000);
});

test('getDuelsMultiplier stays 1.0 before round 5 and scales +0.5 from round 5', () => {
  assert.equal(getDuelsMultiplier(1, 5), 1);
  assert.equal(getDuelsMultiplier(4, 5), 1);
  assert.equal(getDuelsMultiplier(5, 5), 1.5);
  assert.equal(getDuelsMultiplier(6, 5), 2);
  assert.equal(getDuelsMultiplier(7, 5), 2.5);
});

test('resolveDuelsRound deducts damage with multiplier and detects knockout', () => {
  const r1 = resolveDuelsRound(
    [
      { id: 'p1', roundPoints: 4500, hp: 6000 },
      { id: 'p2', roundPoints: 3500, hp: 6000 },
    ],
    2
  );
  assert.equal(r1.multiplier, 1);
  assert.equal(r1.damage, 1000);
  assert.equal(r1.winnerOfRoundId, 'p1');
  assert.equal(r1.loserOfRoundId, 'p2');
  assert.equal(r1.updatedHpById.p1, 6000);
  assert.equal(r1.updatedHpById.p2, 5000);
  assert.equal(r1.isMatchOver, false);

  // Round 5 multiplier x1.5 knockout
  const r5 = resolveDuelsRound(
    [
      { id: 'p1', roundPoints: 4000, hp: 6000 },
      { id: 'p2', roundPoints: 1000, hp: 3000 },
    ],
    5
  );
  assert.equal(r5.multiplier, 1.5);
  assert.equal(r5.damage, 4500);
  assert.equal(r5.updatedHpById.p2, 0);
  assert.equal(r5.isMatchOver, true);
  assert.equal(r5.matchWinnerId, 'p1');
});
