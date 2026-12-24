import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePosTotals } from '../public/pos-core.js';

const menu = [{ id: 'rice', name: 'Chicken Fried Rice', price_ks: 6500 }];

test('two Chicken Fried Rice items total 13,000 MMK', () => {
  const result = calculatePosTotals([['rice', 2]], menu, 0, 15000);
  assert.equal(result.subtotal, 13000);
  assert.equal(result.total, 13000);
  assert.equal(result.change, 2000);
  assert.equal(result.due, 0);
  assert.equal(result.valid, true);
});

test('discount reduces the payable total and calculates correct change', () => {
  const result = calculatePosTotals([['rice', 2]], menu, 1000, 13000);
  assert.equal(result.subtotal, 13000);
  assert.equal(result.total, 12000);
  assert.equal(result.change, 1000);
  assert.equal(result.valid, true);
});

test('insufficient cash shows amount still due', () => {
  const result = calculatePosTotals([['rice', 1]], menu, 0, 5000);
  assert.equal(result.total, 6500);
  assert.equal(result.due, 1500);
  assert.equal(result.change, 0);
});

test('discount greater than subtotal is rejected', () => {
  const result = calculatePosTotals([['rice', 1]], menu, 7000, 7000);
  assert.equal(result.valid, false);
});

test('quantity outside the server limit is rejected', () => {
  const result = calculatePosTotals([['rice', 101]], menu, 0, 1000000);
  assert.equal(result.valid, false);
});

test('unknown menu item is rejected', () => {
  const result = calculatePosTotals([['unknown', 1]], menu, 0, 6500);
  assert.equal(result.valid, false);
});
