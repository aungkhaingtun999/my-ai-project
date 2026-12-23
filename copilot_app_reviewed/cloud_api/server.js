import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import pg from 'pg';
import { createHmac } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { registerRestaurantCoreRoutes } from './restaurant-core-routes.js';
import { registerKitchenRoutes } from './kitchen-routes.js';
import { registerPaymentRoutes } from './payment-routes.js';
import { registerSplitBillRoutes } from './split-bill-routes.js';
import { registerCashDrawerRoutes, requireOpenCashShiftId } from './cash-drawer-routes.js';
import { registerStaffRoutes } from './staff-routes.js';
import { registerInventoryRoutes } from './inventory-routes.js';

if (!process.env.DATABASE_URL || !process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('DATABASE_URL and a random JWT_SECRET of at least 32 characters are required');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 });
const platformPool = process.env.PLATFORM_DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000, application_name: 'dinecloud-platform-control-plane' })
  : null;
const requirePlatformPool = () => {
  if (!platformPool) throw err(503, 'Platform control-plane database connection is not configured');
  return platformPool;
};
const tenantContextSecret = process.env.TENANT_CONTEXT_HMAC_SECRET;
if (!tenantContextSecret || Buffer.byteLength(tenantContextSecret, 'utf8') < 32 || !platformPool) {
  throw new Error('TENANT_CONTEXT_HMAC_SECRET (32+ bytes) and PLATFORM_DATABASE_URL are required');
}
const contextSecretState = await platformPool.query(
  'SELECT public.app_configure_context_secret($1) AS ok',
  [tenantContextSecret]
);
if (contextSecretState.rows[0]?.ok !== true) {
  throw new Error('Tenant context secret does not match the database bootstrap secret; refusing to start');
}
const signTenantContext = (tenantId, actorId) => {
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  const payload = tenantId + '.' + actorId + '.' + expiresAt;
  const signature = createHmac('sha256', tenantContextSecret).update(payload).digest('hex');
  return payload + '.' + signature;
};
const signIdentityAssertion = actorId => {
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  const payload = actorId + '.' + expiresAt;
  const signature = createHmac('sha256', tenantContextSecret).update(payload).digest('hex');
  return payload + '.' + signature;
};
const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', dotfiles: 'deny', etag: true, maxAge: '1h' }));
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
const asyncH = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const err = (status, message) => Object.assign(new Error(message), { status });
const uuid = z.string().uuid();
const tpath = z.object({ tenantId: uuid });
const money = z.number().int().min(0).max(1000000000);
const parse = (schema, value) => schema.parse(value);
const tx = async (tenantId, actorId, fn) => {
  if (!tenantId || !actorId) throw err(401, 'Verified tenant actor context required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.context_token', $1, true)", [signTenantContext(tenantId, actorId)]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
};
const platformTx = async fn => {
  const client = await requirePlatformPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
};
async function actor(req, res, next) {
  try {
    const raw = req.headers.authorization || '';
    if (!raw.startsWith('Bearer ')) throw err(401, 'Authentication required');
    let claims;
    try { claims = jwt.verify(raw.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: process.env.JWT_ISSUER || 'dinecloud-api' }); }
    catch { throw err(401, 'Invalid token'); }
    const result = await pool.query('SELECT * FROM public.dinecloud_actor_profile($1)', [signIdentityAssertion(claims.sub)]);
    if (!result.rowCount || result.rows[0].disabled) throw err(401, 'Account unavailable');
    req.actor = result.rows[0];
    next();
  } catch (error) { next(error); }
}
const owner = (req, res, next) => req.actor?.platform_admin ? next() : next(err(403, 'Platform owner only'));
async function tenantGuard(req, res, next) {
  try {
    const { tenantId } = parse(tpath, req.params);
    const result = await pool.query('SELECT * FROM public.dinecloud_tenant_access($1,$2,$3)', [tenantId, req.actor.id, signTenantContext(tenantId, req.actor.id)]);
    if (!result.rowCount) throw err(403, 'No tenant membership');
    const membership = result.rows[0];
    if (membership.status !== 'active' || !['active', 'trialing'].includes(membership.subscription_status) || new Date(membership.current_period_end) <= new Date()) {
      throw err(403, 'Tenant subscription inactive');
    }
    req.tenantId = tenantId;
    req.role = membership.role;
    next();
  } catch (error) { next(error); }
}
const requireRoles = (...roles) => (req, res, next) => roles.includes(req.role) ? next() : next(err(403, 'Insufficient permissions'));
const base = '/v1/tenants/:tenantId';

app.get('/health', asyncH(async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); }));
app.get('/ready', asyncH(async (_req, res) => {
  if (!platformPool) return res.status(503).json({ ready: false, dependencies: { database: 'unknown', platform_database: 'not_configured' } });
  try {
    await Promise.all([pool.query('SELECT 1'), platformPool.query('SELECT 1')]);
    return res.json({ ready: true, dependencies: { database: 'ok', platform_database: 'ok' } });
  } catch {
    return res.status(503).json({ ready: false, dependencies: { database: 'unavailable', platform_database: 'unavailable' } });
  }
}));
app.post('/v1/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false }), asyncH(async (req, res) => {
  const body = parse(z.object({ email: z.string().email().max(254), password: z.string().min(1).max(1000) }).strict(), req.body);
  const result = await pool.query('SELECT * FROM public.dinecloud_auth_lookup($1)', [body.email]);
  if (!result.rowCount || result.rows[0].disabled || !(await argon2.verify(result.rows[0].password_hash, body.password))) throw err(401, 'Invalid credentials');
  const user = result.rows[0];
  const memberships = await pool.query('SELECT * FROM public.dinecloud_auth_memberships($1)', [signIdentityAssertion(user.id)]);
  const token = jwt.sign({}, process.env.JWT_SECRET, { algorithm: 'HS256', issuer: process.env.JWT_ISSUER || 'dinecloud-api', subject: user.id, expiresIn: '30m' });
  res.json({ access_token: token, token_type: 'Bearer', expires_in: 1800, user: { id: user.id, email: user.email, name: user.full_name, platform_admin: user.platform_admin }, memberships: memberships.rows });
}));
app.get('/v1/me', actor, asyncH(async (req, res) => {
  const memberships = await pool.query('SELECT * FROM public.dinecloud_auth_memberships($1)', [signIdentityAssertion(req.actor.id)]);
  res.json({ user: req.actor, memberships: memberships.rows });
}));
app.get('/v1/owner/tenants', actor, owner, asyncH(async (_req, res) => {
  const result = await pool.query(`SELECT t.id,t.name,t.slug,t.status,s.plan,s.status AS subscription_status,s.current_period_end
    FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id=t.id ORDER BY t.created_at DESC LIMIT 500`);
  res.json(result.rows);
}));
app.post('/v1/owner/tenants', actor, owner, asyncH(async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(2).max(160), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/),
    plan: z.enum(['starter', 'pro', 'enterprise']), period_end: z.string().datetime({ offset: true }),
    admin_email: z.string().email().max(254), admin_name: z.string().trim().min(2).max(160), admin_password: z.string().min(14).max(200)
  }).strict(), req.body);
  if (new Date(body.period_end) <= new Date()) throw err(422, 'period_end must be in the future');
  const hash = await argon2.hash(body.admin_password, { type: argon2.argon2id });
  const controlPlane = requirePlatformPool();
  const result = await platformTx(async client => {
    const tenant = (await client.query(
      'INSERT INTO tenants(name,slug) VALUES($1,$2) RETURNING id,name,slug,status',
      [body.name, body.slug]
    )).rows[0];
    await client.query(
      'INSERT INTO subscriptions(tenant_id,plan,status,current_period_end) VALUES($1,$2,$3,$4)',
      [tenant.id, body.plan, 'active', body.period_end]
    );
    const user = (await client.query(
      'INSERT INTO users(email,password_hash,full_name) VALUES(lower($1),$2,$3) ON CONFLICT DO NOTHING RETURNING id',
      [body.admin_email, hash, body.admin_name]
    )).rows[0];
    if (!user) throw err(409, 'Admin email already exists');
    await client.query(
      'INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)',
      [tenant.id, user.id, 'restaurant_admin']
    );
    return tenant;
  }).catch(error => {
    if (error.code === '23505') throw err(409, 'Admin email or tenant slug already exists');
    throw error;
  });
  res.status(201).json(result);
}));
app.patch('/v1/owner/tenants/:id', actor, owner, asyncH(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const body = parse(z.object({
    status: z.enum(['active', 'suspended', 'closed']).optional(), plan: z.enum(['starter', 'pro', 'enterprise']).optional(),
    subscription_status: z.enum(['trialing', 'active', 'past_due', 'canceled']).optional(), period_end: z.string().datetime({ offset: true }).optional()
  }).strict().refine(value => Object.keys(value).length > 0), req.body);
  const controlPlane = requirePlatformPool();
  const result = await platformTx(async client => {
    if (body.status) await client.query(
      'UPDATE tenants SET status=$2,updated_at=now() WHERE id=$1',
      [id, body.status]
    );
    if (body.plan || body.subscription_status || body.period_end) await client.query(
      'UPDATE subscriptions SET plan=COALESCE($2,plan),status=COALESCE($3,status),current_period_end=COALESCE($4,current_period_end) WHERE tenant_id=$1',
      [id, body.plan || null, body.subscription_status || null, body.period_end || null]
    );
    const row = await client.query(
      'SELECT t.id,t.status,s.plan,s.status AS subscription_status,s.current_period_end FROM tenants t JOIN subscriptions s ON s.tenant_id=t.id WHERE t.id=$1',
      [id]
    );
    if (!row.rowCount) throw err(404, 'Tenant not found');
    return row.rows[0];
  });
  res.json(result);
}));

app.get(base + '/categories', actor, tenantGuard, asyncH(async (req, res) => {
  const rows = await tx(req.tenantId, req.actor.id, async client => (await client.query('SELECT id,name,sort_order FROM menu_categories WHERE tenant_id=$1 ORDER BY sort_order,name', [req.tenantId])).rows);
  res.json(rows);
}));
app.post(base + '/categories', actor, tenantGuard, requireRoles('restaurant_admin', 'manager'), asyncH(async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(120), sort_order: z.number().int().min(-10000).max(10000).default(0) }).strict(), req.body);
  const row = await tx(req.tenantId, req.actor.id, async client => (await client.query('INSERT INTO menu_categories(tenant_id,name,sort_order) VALUES($1,$2,$3) RETURNING id,name,sort_order', [req.tenantId, body.name, body.sort_order])).rows[0]);
  res.status(201).json(row);
}));
app.get(base + '/menu', actor, tenantGuard, asyncH(async (req, res) => {
  const rows = await tx(req.tenantId, req.actor.id, async client => (await client.query('SELECT id,category_id,name,price_ks,is_active FROM menu_items WHERE tenant_id=$1 ORDER BY name LIMIT 1000', [req.tenantId])).rows);
  res.json(rows);
}));
app.post(base + '/menu', actor, tenantGuard, requireRoles('restaurant_admin', 'manager'), asyncH(async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(160), category_id: uuid.nullable().default(null), price_ks: money, is_active: z.boolean().default(true) }).strict(), req.body);
  const row = await tx(req.tenantId, req.actor.id, async client => (await client.query('INSERT INTO menu_items(tenant_id,name,category_id,price_ks,is_active) VALUES($1,$2,$3,$4,$5) RETURNING *', [req.tenantId, body.name, body.category_id, body.price_ks, body.is_active])).rows[0]);
  res.status(201).json(row);
}));
app.patch(base + '/menu/:id', actor, tenantGuard, requireRoles('restaurant_admin', 'manager'), asyncH(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const body = parse(z.object({ name: z.string().trim().min(1).max(160).optional(), category_id: uuid.nullable().optional(), price_ks: money.optional(), is_active: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 0), req.body);
  const row = await tx(req.tenantId, req.actor.id, async client => (await client.query(
    'UPDATE menu_items SET name=COALESCE($3,name), category_id=CASE WHEN $4::boolean THEN $5::uuid ELSE category_id END, price_ks=COALESCE($6,price_ks),is_active=COALESCE($7,is_active) WHERE tenant_id=$1 AND id=$2 RETURNING *',
    [req.tenantId, id, body.name || null, Object.hasOwn(body, 'category_id'), body.category_id ?? null, body.price_ks ?? null, body.is_active ?? null]
  )).rows[0]);
  if (!row) throw err(404, 'Item not found');
  res.json(row);
}));
app.get(base + '/tables', actor, tenantGuard, asyncH(async (req, res) => {
  const rows = await tx(req.tenantId, req.actor.id, async client => (await client.query('SELECT id,label,is_active FROM dining_tables WHERE tenant_id=$1 ORDER BY label LIMIT 500', [req.tenantId])).rows);
  res.json(rows);
}));
app.post(base + '/tables', actor, tenantGuard, requireRoles('restaurant_admin', 'manager'), asyncH(async (req, res) => {
  const body = parse(z.object({ label: z.string().trim().min(1).max(40) }).strict(), req.body);
  const row = await tx(req.tenantId, req.actor.id, async client => (await client.query('INSERT INTO dining_tables(tenant_id,label) VALUES($1,$2) RETURNING id,label,is_active', [req.tenantId, body.label])).rows[0]);
  res.status(201).json(row);
}));
registerRestaurantCoreRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base });
registerKitchenRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, tx, err, base });
registerPaymentRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base });
registerSplitBillRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base });
registerCashDrawerRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base });
registerStaffRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, tx, err, base, argon2 });
registerInventoryRoutes(app, { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, tx, err, base });

const checkoutSchema = z.object({
  idempotency_key: uuid, order_type: z.enum(['dine_in', 'takeaway']), dining_table_id: uuid.nullable().default(null),
  discount_ks: money.default(0), received_ks: money,
  items: z.array(z.object({ menu_item_id: uuid, quantity: z.number().int().min(1).max(100) }).strict()).min(1).max(100)
}).strict().refine(value => value.order_type !== 'takeaway' || value.dining_table_id === null, { message: 'Takeaway cannot have dining table' });
app.post(base + '/orders/checkout', actor, tenantGuard, requireRoles('restaurant_admin', 'manager', 'cashier'), asyncH(async (req, res) => {
  const body = parse(checkoutSchema, req.body);
  const result = await tx(req.tenantId, req.actor.id, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [req.tenantId + ':' + body.idempotency_key]);
    const old = await client.query('SELECT id,order_number,total_ks,status FROM orders WHERE tenant_id=$1 AND idempotency_key=$2', [req.tenantId, body.idempotency_key]);
    if (old.rowCount) return { ...old.rows[0], duplicate: true };
    if (body.order_type === 'dine_in' && body.dining_table_id) {
      const table = await client.query('SELECT id FROM dining_tables WHERE tenant_id=$1 AND id=$2 AND is_active=true', [req.tenantId, body.dining_table_id]);
      if (!table.rowCount) throw err(422, 'Invalid or inactive table');
    }
    if (new Set(body.items.map(item => item.menu_item_id)).size !== body.items.length) throw err(422, 'Duplicate menu item');
    const ids = body.items.map(item => item.menu_item_id);
    const menu = await client.query('SELECT id,name,price_ks FROM menu_items WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND is_active=true FOR SHARE', [req.tenantId, ids]);
    if (menu.rowCount !== ids.length) throw err(422, 'Invalid/inactive menu item');
    const index = new Map(menu.rows.map(item => [item.id, item]));
    let subtotal = 0;
    for (const line of body.items) subtotal += Number(index.get(line.menu_item_id).price_ks) * line.quantity;
    if (!Number.isSafeInteger(subtotal) || body.discount_ks > subtotal || body.received_ks < subtotal - body.discount_ks) throw err(422, 'Invalid totals or cash received');
    const total = subtotal - body.discount_ks;
    const shiftId = await requireOpenCashShiftId(client, req.tenantId, req.actor.id);
    const order = (await client.query(
      'INSERT INTO orders(tenant_id,idempotency_key,created_by,dining_table_id,order_type,subtotal_ks,discount_ks,total_ks) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,order_number,total_ks,status',
      [req.tenantId, body.idempotency_key, req.actor.id, body.dining_table_id, body.order_type, subtotal, body.discount_ks, total]
    )).rows[0];
    for (const line of body.items) {
      const item = index.get(line.menu_item_id);
      await client.query('INSERT INTO order_items(tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity) VALUES($1,$2,$3,$4,$5,$6)', [req.tenantId, order.id, item.id, item.name, item.price_ks, line.quantity]);
    }
    await client.query('INSERT INTO payments(tenant_id,order_id,method,amount_ks,received_ks,status,idempotency_key,confirmed_by,confirmed_at,shift_id) VALUES($1,$2,$3,$4,$5,\'confirmed\',$6,$7,now(),$8)', [req.tenantId, order.id, 'cash', total, body.received_ks, body.idempotency_key, req.actor.id, shiftId]);
    await client.query('UPDATE orders SET closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2', [req.tenantId, order.id]);
    if (body.dining_table_id) await client.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2", [req.tenantId, body.dining_table_id]);
    await client.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)', [req.tenantId, req.actor.id, 'order.cash_checkout', order.id, JSON.stringify({ total_ks: total })]);
    return { ...order, duplicate: false, change_ks: body.received_ks - total };
  });
  res.status(result.duplicate ? 200 : 201).json(result);
}));
app.get(base + '/orders', actor, tenantGuard, requireRoles('restaurant_admin', 'manager', 'cashier', 'waiter'), asyncH(async (req, res) => {
  const limit = parse(z.coerce.number().int().min(1).max(100).default(50), req.query.limit);
  const rows = await tx(req.tenantId, req.actor.id, async client => (await client.query('SELECT id,order_number,order_type,status,total_ks,created_at FROM orders WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT $2', [req.tenantId, limit])).rows);
  res.json(rows);
}));
app.get(base + '/reports/daily', actor, tenantGuard, requireRoles('restaurant_admin', 'manager'), asyncH(async (req, res) => {
  const rows = await tx(req.tenantId, req.actor.id, async client => (await client.query(`SELECT (created_at AT TIME ZONE 'Asia/Yangon')::date AS business_date,COUNT(*)::integer AS orders,COALESCE(SUM(total_ks),0)::text AS gross_ks
    FROM orders WHERE tenant_id=$1 AND status='paid' AND created_at>=now()-interval '30 days' GROUP BY 1 ORDER BY 1 DESC`, [req.tenantId])).rows);
  res.json(rows);
}));
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((error, req, res, next) => {
  if (error instanceof ZodError) return res.status(422).json({ error: 'Validation error', details: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
  if (error.code === '23505') return res.status(409).json({ error: 'Duplicate record' });
  if (error.code === '23503' || error.code === '23514' || error.code === '22P02') return res.status(422).json({ error: 'Invalid related record or constraint' });
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error('Unhandled API error', error);
  res.status(500).json({ error: 'Internal server error' });
});
const port = Number(process.env.PORT || 8080);
const server = app.listen(port, () => console.log(`DineCloud API listening on :${port}`));
async function shutdown() { server.close(); await pool.end(); if (platformPool) await platformPool.end(); }
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
