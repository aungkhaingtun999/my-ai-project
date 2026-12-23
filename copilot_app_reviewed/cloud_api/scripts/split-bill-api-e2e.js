import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';

const { Pool } = pg;
const admin = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
const apiUrl = process.env.TEST_API_DATABASE_URL;
const secret = 'ci-only-dinecloud-jwt-secret-32-chars-minimum';
const tenantId = randomUUID();
const userId = randomUUID();
const tableId = randomUUID();
const menuId = randomUUID();
const orderId = randomUUID();
const orderItemA = randomUUID();
const orderItemB = randomUUID();
const token = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'dinecloud-api', subject: userId, expiresIn: '10m' });
const child = spawn(process.execPath, ['server.js'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, DATABASE_URL: apiUrl, JWT_SECRET: secret, PORT: '18991' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', b => { logs += b.toString(); });
child.stderr.on('data', b => { logs += b.toString(); });

async function request(path, method = 'GET', body) {
  const response = await fetch('http://127.0.0.1:18991' + path, {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error('API exited before health check: ' + logs);
    try { const r = await fetch('http://127.0.0.1:18991/health'); if (r.ok) return; } catch {}
    await delay(500);
  }
  throw new Error('API did not become healthy: ' + logs);
}
try {
  await admin.query('INSERT INTO tenants(id,name,slug) VALUES($1,$2,$3)', [tenantId, 'CI DineCloud Test', 'ci-dinecloud-' + tenantId.slice(0,8)]);
  await admin.query("INSERT INTO subscriptions(tenant_id,plan,status,current_period_end) VALUES($1,'pro','active',now()+interval '30 days')", [tenantId]);
  await admin.query('INSERT INTO users(id,email,password_hash,full_name) VALUES($1,$2,$3,$4)', [userId, 'ci-' + userId + '@example.test', 'not-used-by-jwt-test', 'CI Manager']);
  await admin.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'restaurant_admin')", [tenantId,userId]);
  await admin.query('INSERT INTO dining_tables(id,tenant_id,label) VALUES($1,$2,$3)', [tableId,tenantId,'CI-1']);
  await admin.query('INSERT INTO menu_items(id,tenant_id,name,price_ks) VALUES($1,$2,$3,1000)', [menuId,tenantId,'CI Item']);
  await admin.query(`INSERT INTO orders(id,tenant_id,idempotency_key,created_by,dining_table_id,order_type,status,subtotal_ks,discount_ks,total_ks)
    VALUES($1,$2,$3,$4,$5,'dine_in','open',3000,0,3000)`, [orderId,tenantId,randomUUID(),userId,tableId]);
  await admin.query(`INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity)
    VALUES($1,$2,$3,$4,'CI Item',1000,2),($5,$2,$3,$4,'CI Item',1000,1)`,
    [orderItemA,tenantId,orderId,menuId,orderItemB]);

  await waitForServer();
  const base = '/v1/tenants/' + tenantId;
  const split = await request(base + '/orders/' + orderId + '/bills', 'POST', { bills: [
    { label: 'Guest 1', allocations: [{ order_item_id: orderItemA, quantity: 1 }] },
    { label: 'Guest 2', allocations: [{ order_item_id: orderItemA, quantity: 1 }, { order_item_id: orderItemB, quantity: 1 }] }
  ]});
  assert.equal(split.status, 201, JSON.stringify(split.data));
  assert.deepEqual(split.data.bills.map(b => Number(b.total_ks)), [1000, 2000]);
  const [bill1,bill2] = split.data.bills;

  const ordinaryPayment = await request(base + '/orders/' + orderId + '/payments', 'POST', {
    idempotency_key: randomUUID(), method: 'cash', amount_ks: 1000, received_ks: 1000
  });
  assert.equal(ordinaryPayment.status, 409, 'split bill must reject ordinary order payment');

  const digitalKey = randomUUID();
  const digital = await request(base + '/bills/' + bill1.id + '/payments', 'POST', {
    idempotency_key: digitalKey, method: 'kpay', amount_ks: 1000, received_ks: 1000, reference: 'CI-KPAY-1'
  });
  assert.equal(digital.status, 201, JSON.stringify(digital.data));
  assert.equal(digital.data.payment.status, 'pending');
  const duplicateDigital = await request(base + '/bills/' + bill1.id + '/payments', 'POST', {
    idempotency_key: digitalKey, method: 'kpay', amount_ks: 1000, received_ks: 1000, reference: 'CI-KPAY-1'
  });
  assert.equal(duplicateDigital.status, 200);
  assert.equal(duplicateDigital.data.duplicate, true);

  const confirm = await request(base + '/bill-payments/' + digital.data.payment.id + '/confirm', 'POST', {});
  assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
  assert.equal(confirm.data.payment.status, 'confirmed');

  const overpay = await request(base + '/bills/' + bill2.id + '/payments', 'POST', {
    idempotency_key: randomUUID(), method: 'cash', amount_ks: 2001, received_ks: 2001
  });
  assert.equal(overpay.status, 422, 'bill overpayment must be rejected');

  const cashKey = randomUUID();
  const cash = await request(base + '/bills/' + bill2.id + '/payments', 'POST', {
    idempotency_key: cashKey, method: 'cash', amount_ks: 2000, received_ks: 2100
  });
  assert.equal(cash.status, 201, JSON.stringify(cash.data));
  assert.equal(cash.data.payment.status, 'confirmed');

  const billsState = await request(base + '/orders/' + orderId + '/bills');
  assert.equal(billsState.status, 200);
  assert.equal(billsState.data.order.status, 'paid');
  assert.deepEqual(billsState.data.bills.map(b => b.status), ['paid','paid']);

  const refundKey = randomUUID();
  const refund = await request(base + '/payments/' + digital.data.payment.id + '/refunds', 'POST', {
    idempotency_key: refundKey, amount_ks: 400, reason: 'CI partial refund'
  });
  assert.equal(refund.status, 201, JSON.stringify(refund.data));
  assert.equal(refund.data.refund.bill_id, bill1.id);
  const refundConfirm = await request('/v1/tenants/' + tenantId + '/refunds/' + refund.data.refund.id + '/confirm', 'POST', {});
  assert.equal(refundConfirm.status, 200, JSON.stringify(refundConfirm.data));
  assert.equal(refundConfirm.data.refund.status, 'confirmed');
  const afterPartialRefund = await request(base + '/orders/' + orderId + '/bills');
  assert.equal(afterPartialRefund.data.order.status, 'paid', 'partial refund must not mark the whole order refunded');
  assert.deepEqual(afterPartialRefund.data.bills.map(b => b.status), ['paid','paid'], 'bill settlement status remains paid; refunds are tracked separately');

  const excessiveRefund = await request(base + '/payments/' + digital.data.payment.id + '/refunds', 'POST', {
    idempotency_key: randomUUID(), amount_ks: 601, reason: 'CI excessive refund'
  });
  assert.equal(excessiveRefund.status, 422, 'refunds must not exceed the remaining refundable payment amount');

  const finalRefundKey = randomUUID();
  const finalRefund = await request(base + '/payments/' + digital.data.payment.id + '/refunds', 'POST', {
    idempotency_key: finalRefundKey, amount_ks: 600, reason: 'CI final refund'
  });
  assert.equal(finalRefund.status, 201, JSON.stringify(finalRefund.data));
  const finalRefundConfirm = await request('/v1/tenants/' + tenantId + '/refunds/' + finalRefund.data.refund.id + '/confirm', 'POST', {});
  assert.equal(finalRefundConfirm.status, 200, JSON.stringify(finalRefundConfirm.data));
  assert.equal(finalRefundConfirm.data.refund.status, 'confirmed');
  const duplicateRefundConfirm = await request('/v1/tenants/' + tenantId + '/refunds/' + finalRefund.data.refund.id + '/confirm', 'POST', {});
  assert.equal(duplicateRefundConfirm.status, 200);
  assert.equal(duplicateRefundConfirm.data.duplicate, true, 'refund confirmation must be idempotent');
  const afterBillOneFullRefund = await request(base + '/orders/' + orderId + '/bills');
  assert.equal(afterBillOneFullRefund.data.order.status, 'paid', 'refunding one fully paid bill must not refund the whole order while another bill remains paid');

  const secondBillRefund = await request(base + '/payments/' + cash.data.payment.id + '/refunds', 'POST', {
    idempotency_key: randomUUID(), amount_ks: 2000, reason: 'CI refund remaining bill'
  });
  assert.equal(secondBillRefund.status, 201, JSON.stringify(secondBillRefund.data));
  assert.equal(secondBillRefund.data.refund.bill_id, bill2.id);
  const secondBillRefundConfirm = await request('/v1/tenants/' + tenantId + '/refunds/' + secondBillRefund.data.refund.id + '/confirm', 'POST', {});
  assert.equal(secondBillRefundConfirm.status, 200, JSON.stringify(secondBillRefundConfirm.data));
  assert.equal(secondBillRefundConfirm.data.refund.status, 'confirmed');
  const afterFullOrderRefund = await request(base + '/orders/' + orderId + '/bills');
  assert.equal(afterFullOrderRefund.data.order.status, 'refunded', 'order must be refunded only when all confirmed payments have been fully refunded');

  const audit = await admin.query(`SELECT
    (SELECT count(*) FROM order_bills WHERE tenant_id=$1 AND order_id=$2) AS bills,
    (SELECT count(*) FROM payments WHERE tenant_id=$1 AND order_id=$2 AND bill_id IS NOT NULL) AS linked_payments,
    (SELECT count(*) FROM payment_refunds WHERE tenant_id=$1 AND order_id=$2 AND bill_id=$3) AS linked_refunds,
    (SELECT count(*) FROM audit_events WHERE tenant_id=$1 AND entity_id=$2 AND action='order.split_bills_created') AS split_audits,
    (SELECT count(*) FROM audit_events WHERE tenant_id=$1 AND entity_id=$2 AND action='refund.confirmed') AS refund_confirm_audits`,
    [tenantId,orderId,bill1.id]);
  assert.equal(Number(audit.rows[0].bills), 2);
  assert.equal(Number(audit.rows[0].linked_payments), 2);
  assert.equal(Number(audit.rows[0].linked_refunds), 2);
  assert.equal(Number(audit.rows[0].split_audits), 1);
  assert.equal(Number(audit.rows[0].refund_confirm_audits), 3);

  const zeroOrderId = randomUUID();
  const zeroItemId = randomUUID();
  await admin.query("INSERT INTO menu_items(id,tenant_id,name,price_ks) VALUES($1,$2,'Zero Item',0)", [zeroItemId,tenantId]);
  await admin.query(`INSERT INTO orders(id,tenant_id,idempotency_key,created_by,dining_table_id,order_type,status,subtotal_ks,discount_ks,total_ks)
    VALUES($1,$2,$3,$4,$5,'dine_in','open',0,0,0)`, [zeroOrderId,tenantId,randomUUID(),userId,tableId]);
  await admin.query(`INSERT INTO order_items(tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity)
    VALUES($1,$2,$3,'Zero Item',0,2)`, [tenantId,zeroOrderId,zeroItemId]);
  const zeroSource = await request(base + '/orders/' + zeroOrderId + '/bill-source');
  assert.equal(zeroSource.status, 200);
  const zeroItem = zeroSource.data.items[0];
  const zeroSplit = await request(base + '/orders/' + zeroOrderId + '/bills', 'POST', { bills: [
    { label: 'Zero Guest 1', allocations: [{ order_item_id: zeroItem.id, quantity: 1 }] },
    { label: 'Zero Guest 2', allocations: [{ order_item_id: zeroItem.id, quantity: 1 }] }
  ]});
  assert.equal(zeroSplit.status, 201, JSON.stringify(zeroSplit.data));
  assert.deepEqual(zeroSplit.data.bills.map(b => b.status), ['paid','paid']);
  const zeroState = await request(base + '/orders/' + zeroOrderId + '/bills');
  assert.equal(zeroState.data.order.status, 'paid');
  console.log('POSTGRES API E2E PASS: split allocation, payment guard, digital confirmation, idempotency, overpayment, cash settlement, bill-linked partial/full refunds, cross-bill refund totals, refund limits/idempotency, audit linkage, zero-value settlement');
} finally {
  child.kill('SIGTERM');
  // The disposable PostgreSQL service is destroyed by the CI runner after this job.
  await admin.end();
}
