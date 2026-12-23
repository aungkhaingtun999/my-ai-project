import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSplitBillPlan, splitBillEqually } from '../public/split-bill-core.js';

test('equal shares distribute indivisible MMK without losing value', () => {
  assert.deepEqual(splitBillEqually(10001, 3), [3334, 3334, 3333]);
  assert.equal(splitBillEqually(10001, 3).reduce((a,b)=>a+b,0), 10001);
});
test('item allocations preserve source quantities and reconcile discount exactly', () => {
  const plan = buildSplitBillPlan(
    [{id:'rice',quantity:2,unit_price_ks:6500},{id:'tea',quantity:1,unit_price_ks:2000}],
    [{label:'Guest A',allocations:[{order_item_id:'rice',quantity:1}]},
     {label:'Guest B',allocations:[{order_item_id:'rice',quantity:1},{order_item_id:'tea',quantity:1}]}],
    1000
  );
  assert.deepEqual(plan.map(x=>x.subtotal_ks),[6500,8500]);
  assert.equal(plan.reduce((s,x)=>s+x.discount_ks,0),1000);
  for(const bill of plan){assert.equal(bill.allocations.reduce((s,x)=>s+x.discount_ks,0),bill.discount_ks);assert.equal(bill.allocations.reduce((s,x)=>s+x.total_ks,0),bill.total_ks);}
  assert.equal(plan.reduce((s,x)=>s+x.total_ks,0),14000);
});
test('rejects under-allocation and over-allocation', () => {
  const items=[{id:'x',quantity:2,unit_price_ks:100},{id:'y',quantity:1,unit_price_ks:50}];
  assert.throws(()=>buildSplitBillPlan(items,[{label:'A',allocations:[{order_item_id:'x',quantity:1}]},{label:'B',allocations:[{order_item_id:'y',quantity:1}]}]),/exactly once/);
  assert.throws(()=>buildSplitBillPlan(items,[{label:'A',allocations:[{order_item_id:'x',quantity:2}]},{label:'B',allocations:[{order_item_id:'x',quantity:1},{order_item_id:'y',quantity:1}]}]),/exceed/);
});
test('rejects duplicate or missing source items and invalid bill count', () => {
  assert.throws(()=>buildSplitBillPlan([{id:'x',quantity:1,unit_price_ks:100},{id:'x',quantity:1,unit_price_ks:100}],[{label:'A',allocations:[{order_item_id:'x',quantity:1}]},{label:'B',allocations:[{order_item_id:'x',quantity:1}]}]),/duplicate/);
  assert.throws(()=>splitBillEqually(10,1),/2 to 100/);
});

test('discount apportionment remains exact when multiplication exceeds Number safe integer', () => {
  const plan=buildSplitBillPlan(
    [{id:'a',quantity:1,unit_price_ks:1000000000},{id:'b',quantity:1,unit_price_ks:1000000000}],
    [{label:'A',allocations:[{order_item_id:'a',quantity:1}]},{label:'B',allocations:[{order_item_id:'b',quantity:1}]}],
    1000000000
  );
  assert.deepEqual(plan.map(x=>x.discount_ks),[500000000,500000000]);
  assert.equal(plan.reduce((s,x)=>s+x.total_ks,0),1000000000);
});

test('zero-priced items can be allocated without creating a negative or fractional bill', () => {
  const plan=buildSplitBillPlan(
    [{id:'free-item',quantity:1,unit_price_ks:0},{id:'paid-item',quantity:1,unit_price_ks:1200}],
    [{label:'Guest A',allocations:[{order_item_id:'free-item',quantity:1}]},
     {label:'Guest B',allocations:[{order_item_id:'paid-item',quantity:1}]}],
    0
  );
  assert.deepEqual(plan.map(x=>x.total_ks),[0,1200]);
  assert.equal(plan.reduce((sum,bill)=>sum+bill.total_ks,0),1200);
});

test('full discount may produce zero-value bills while preserving exact reconciliation', () => {
  const plan=buildSplitBillPlan(
    [{id:'a',quantity:1,unit_price_ks:700},{id:'b',quantity:1,unit_price_ks:300}],
    [{label:'Guest A',allocations:[{order_item_id:'a',quantity:1}]},
     {label:'Guest B',allocations:[{order_item_id:'b',quantity:1}]}],
    1000
  );
  assert.deepEqual(plan.map(x=>x.total_ks),[0,0]);
  assert.deepEqual(plan.map(x=>x.discount_ks),[700,300]);
  assert.equal(plan.reduce((sum,bill)=>sum+bill.total_ks,0),0);
});
