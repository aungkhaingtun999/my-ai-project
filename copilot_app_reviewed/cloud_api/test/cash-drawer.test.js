import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateExpectedCash } from '../cash-drawer-routes.js';

test('cash drawer expected cash includes opening float, cash sales and cash in/out',()=>{
  assert.equal(calculateExpectedCash({opening:5000,cashSales:2000,cashRefunds:0,cashIn:300,cashOut:100}),7200);
});

test('cash refunds reduce the expected physical drawer balance',()=>{
  assert.equal(calculateExpectedCash({opening:5000,cashSales:2000,cashRefunds:2000,cashIn:300,cashOut:100}),5200);
});

test('cash drawer variance is a signed count difference',()=>{
  const expected=calculateExpectedCash({opening:1000,cashSales:500,cashRefunds:100,cashIn:0,cashOut:50});
  assert.equal(1350-expected,0);
  assert.equal(1300-expected,-50);
});
