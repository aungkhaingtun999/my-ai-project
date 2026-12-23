import test from 'node:test';
import assert from 'node:assert/strict';
import { canRefund } from '../payment-routes.js';
import { canUseLegacyCheckout } from '../restaurant-core-routes.js';

test('refund accepts a positive amount within the unreserved payment balance',()=>{
  assert.equal(canRefund(2500,6500),true);
});
test('refund rejects zero, negative, fractional and over-balance amounts',()=>{
  for(const amount of [0,-1,1.5,6501,Number.MAX_SAFE_INTEGER+1]) assert.equal(canRefund(amount,6500),false);
});
test('refund rejects invalid or negative refundable balances',()=>{
  for(const balance of [-1,1.5,Number.MAX_SAFE_INTEGER+1]) assert.equal(canRefund(1,balance),false);
  assert.equal(canRefund(1,0),false);
});
test('multiple partial refunds may be made without exceeding the remaining balance',()=>{
  let remaining=6500;
  for(const part of [1000,2000,1500]){assert.equal(canRefund(part,remaining),true);remaining-=part;}
  assert.equal(remaining,2000);
  assert.equal(canRefund(2001,remaining),false);
});

test('legacy cash checkout is blocked whenever split bills exist',()=>{
  assert.equal(canUseLegacyCheckout(0),true);
  for(const count of [1,2,100]) assert.equal(canUseLegacyCheckout(count),false);
  for(const count of [-1,1.5,Number.MAX_SAFE_INTEGER+1]) assert.equal(canUseLegacyCheckout(count),false);
});
