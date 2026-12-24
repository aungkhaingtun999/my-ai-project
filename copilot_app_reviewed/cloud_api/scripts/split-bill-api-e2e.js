import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { randomUUID, createHmac } from 'node:crypto';

const { Pool } = pg;
const admin = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL });
const apiUrl = process.env.TEST_API_DATABASE_URL;
const secret = 'ci-only-dinecloud-jwt-secret-32-chars-minimum';
const tenantContextSecret = process.env.TENANT_CONTEXT_HMAC_SECRET;
const tenantId = randomUUID();
const crossTenantId = randomUUID();
const crossTenantMenuId = randomUUID();
const userId = randomUUID();
const managerId = randomUUID();
const cashierId = randomUUID();
const ownerId = randomUUID();
const tableId = randomUUID();
const menuId = randomUUID();
const orderId = randomUUID();
const orderItemA = randomUUID();
const orderItemB = randomUUID();
const token = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'dinecloud-api', subject: userId, expiresIn: '10m' });
const managerToken = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'dinecloud-api', subject: managerId, expiresIn: '10m' });
const cashierToken = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'dinecloud-api', subject: cashierId, expiresIn: '10m' });
const ownerToken = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'dinecloud-api', subject: ownerId, expiresIn: '10m' });
const child = spawn(process.execPath, ['server.js'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, DATABASE_URL: apiUrl, PLATFORM_DATABASE_URL: process.env.PLATFORM_DATABASE_URL, JWT_SECRET: secret, TENANT_CONTEXT_HMAC_SECRET: tenantContextSecret, PORT: '18991' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
child.stdout.on('data', b => { logs += b.toString(); });
child.stderr.on('data', b => { logs += b.toString(); });

async function request(path, method = 'GET', body, authToken = token) {
  const response = await fetch('http://127.0.0.1:18991' + path, {
    method,
    headers: { authorization: 'Bearer ' + authToken, 'content-type': 'application/json' },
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
  await admin.query('INSERT INTO tenants(id,name,slug) VALUES($1,$2,$3)', [crossTenantId, 'CI Cross Tenant', 'ci-cross-' + crossTenantId.slice(0,8)]);
  await admin.query("INSERT INTO subscriptions(tenant_id,plan,status,current_period_end) VALUES($1,'pro','active',now()+interval '30 days')", [crossTenantId]);
  await admin.query('INSERT INTO menu_items(id,tenant_id,name,price_ks) VALUES($1,$2,$3,777)', [crossTenantMenuId,crossTenantId,'Other Tenant Secret Item']);
  await admin.query("INSERT INTO subscriptions(tenant_id,plan,status,current_period_end) VALUES($1,'pro','active',now()+interval '30 days')", [tenantId]);
  await admin.query('INSERT INTO users(id,email,password_hash,full_name) VALUES($1,$2,$3,$4)', [userId, 'ci-' + userId + '@example.test', 'not-used-by-jwt-test', 'CI Manager']);
  await admin.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'restaurant_admin')", [tenantId,userId]);
  await admin.query('INSERT INTO users(id,email,password_hash,full_name) VALUES($1,$2,$3,$4)', [managerId, 'manager-' + managerId + '@example.test', 'not-used-by-jwt-test', 'CI Shift Manager']);
  await admin.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'manager')", [tenantId,managerId]);
  await admin.query('INSERT INTO users(id,email,password_hash,full_name) VALUES($1,$2,$3,$4)', [cashierId, 'cashier-' + cashierId + '@example.test', 'not-used-by-jwt-test', 'CI Cashier']);
  await admin.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'cashier')", [tenantId,cashierId]);
  await admin.query('INSERT INTO users(id,email,password_hash,full_name,platform_admin) VALUES($1,$2,$3,$4,true)', [ownerId, 'owner-' + ownerId + '@example.test', 'not-used-by-jwt-test', 'CI Platform Owner']);
  await admin.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'restaurant_admin')", [tenantId,ownerId]);
  await admin.query('INSERT INTO dining_tables(id,tenant_id,label) VALUES($1,$2,$3)', [tableId,tenantId,'CI-1']);
  await admin.query('INSERT INTO menu_items(id,tenant_id,name,price_ks) VALUES($1,$2,$3,1000)', [menuId,tenantId,'CI Item']);
  await admin.query(`INSERT INTO orders(id,tenant_id,idempotency_key,created_by,dining_table_id,order_type,status,subtotal_ks,discount_ks,total_ks)
    VALUES($1,$2,$3,$4,$5,'dine_in','open',3000,0,3000)`, [orderId,tenantId,randomUUID(),userId,tableId]);
  await admin.query(`INSERT INTO order_items(id,tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity)
    VALUES($1,$2,$3,$4,'CI Item',1000,2),($5,$2,$3,$4,'CI Item',1000,1)`,
    [orderItemA,tenantId,orderId,menuId,orderItemB]);

  await waitForServer();
  const readiness = await fetch('http://127.0.0.1:18991/ready');
  assert.equal(readiness.status, 200, 'readiness must require both runtime and platform database connections');
  assert.deepEqual(await readiness.json(), { ready: true, dependencies: { database: 'ok', platform_database: 'ok' } });
  const base = '/v1/tenants/' + tenantId;
  const crossTenantApi = await request('/v1/tenants/' + crossTenantId + '/menu');
  assert.equal(crossTenantApi.status,403,'a tenant member must not access another tenant API');
  const platformAdminTenantApi = await request('/v1/tenants/' + tenantId + '/menu','GET',undefined,ownerToken);
  assert.equal(platformAdminTenantApi.status,403,'Platform Admin must not enter tenant APIs even if a legacy membership row exists');
  const apiProbe = new pg.Client({ connectionString: apiUrl });
  await apiProbe.connect();
  try {
    const privilegeCheck = await apiProbe.query(`
      SELECT
        has_table_privilege(current_user,'public.users','SELECT') AS can_select_users,
        has_table_privilege(current_user,'public.memberships','SELECT') AS can_select_memberships,
        has_table_privilege(current_user,'public.users','INSERT') AS can_insert_users,
        has_table_privilege(current_user,'public.memberships','UPDATE') AS can_update_memberships,
        has_table_privilege(current_user,'public.audit_events','UPDATE') AS can_update_audit,
        has_table_privilege(current_user,'public.audit_events','DELETE') AS can_delete_audit,
        has_function_privilege(current_user,'public.dinecloud_create_staff(text,text,text,text)','EXECUTE') AS can_execute_staff_provisioner,
        has_function_privilege(current_user,'public.app_context_claims()','EXECUTE') AS can_verify_context,
        has_function_privilege(current_user,'public.app_configure_context_secret(text)','EXECUTE') AS can_configure_context_secret,
        has_function_privilege(current_user,'public.dinecloud_auth_lookup(text)','EXECUTE') AS can_auth_lookup,
        has_function_privilege(current_user,'public.dinecloud_identity_assertion_actor(text)','EXECUTE') AS can_identity_assertion_actor,
        has_function_privilege(current_user,'public.dinecloud_actor_profile(text)','EXECUTE') AS can_actor_profile,
        has_function_privilege(current_user,'public.dinecloud_auth_memberships(text)','EXECUTE') AS can_auth_memberships,
        has_function_privilege(current_user,'public.dinecloud_tenant_access(uuid,uuid,text)','EXECUTE') AS can_tenant_access,
        has_function_privilege(current_user,'public.dinecloud_tenant_staff_list()','EXECUTE') AS can_staff_list,
        has_function_privilege(current_user,'public.dinecloud_active_waiter(uuid)','EXECUTE') AS can_waiter_check,
        has_function_privilege(current_user,'public.dinecloud_tenant_user_name(uuid)','EXECUTE') AS can_tenant_user_name
    `);
    assert.deepEqual(privilegeCheck.rows[0], {
      can_select_users:false,
      can_select_memberships:false,
      can_insert_users:false,
      can_update_memberships:false,
      can_update_audit:false,
      can_delete_audit:false,
      can_execute_staff_provisioner:true,
      can_verify_context:true,
      can_configure_context_secret:false,
      can_auth_lookup:true,
      can_identity_assertion_actor:true,
      can_actor_profile:true,
      can_auth_memberships:true,
      can_tenant_access:true,
      can_staff_list:true,
      can_waiter_check:true,
      can_tenant_user_name:true
    },'runtime role must use narrow identity functions and have no direct global identity table access');
    await assert.rejects(
      apiProbe.query('SELECT id,email,password_hash FROM public.users'),
      error => error.code === '42501',
      'runtime role must not read users or password hashes directly'
    );
    await assert.rejects(
      apiProbe.query('SELECT tenant_id,user_id,role FROM public.memberships'),
      error => error.code === '42501',
      'runtime role must not enumerate global memberships directly'
    );
    const forgedIdentityAssertion = userId+'.'+(Math.floor(Date.now()/1000)+60)+'.'+'0'.repeat(64);
    const forgedIdentity = await apiProbe.query('SELECT public.dinecloud_identity_assertion_actor($1) AS actor_id',[forgedIdentityAssertion]);
    assert.equal(forgedIdentity.rows[0].actor_id,null,'forged identity assertion must not identify an actor');
    const forgedProfile = await apiProbe.query('SELECT * FROM public.dinecloud_actor_profile($1)',[forgedIdentityAssertion]);
    assert.equal(forgedProfile.rowCount,0,'forged identity assertion must not read a user profile');
    const forgedMemberships = await apiProbe.query('SELECT * FROM public.dinecloud_auth_memberships($1)',[forgedIdentityAssertion]);
    assert.equal(forgedMemberships.rowCount,0,'forged identity assertion must not enumerate memberships');
    const validIdentityExpiry = Math.floor(Date.now()/1000)+60;
    const validIdentityPayload = userId+'.'+validIdentityExpiry;
    const validIdentityAssertion = validIdentityPayload+'.'+createHmac('sha256',tenantContextSecret).update(validIdentityPayload).digest('hex');
    const validIdentity = await apiProbe.query('SELECT public.dinecloud_identity_assertion_actor($1) AS actor_id',[validIdentityAssertion]);
    assert.equal(validIdentity.rows[0].actor_id,userId,'valid identity assertion must resolve only its signed actor');
    const validIdentityProfile = await apiProbe.query('SELECT * FROM public.dinecloud_actor_profile($1)',[validIdentityAssertion]);
    assert.equal(validIdentityProfile.rowCount,1,'valid identity assertion must resolve actor profile');
    const validIdentityMemberships = await apiProbe.query('SELECT * FROM public.dinecloud_auth_memberships($1)',[validIdentityAssertion]);
    assert.ok(validIdentityMemberships.rowCount >= 1,'valid identity assertion must resolve actor memberships');
    const rawIdProfile = await apiProbe.query('SELECT * FROM public.dinecloud_actor_profile($1)',[userId]);
    assert.equal(rawIdProfile.rowCount,0,'raw user ID must not be accepted as an identity assertion');
    await assert.rejects(
      apiProbe.query('SELECT secret FROM public.app_context_secret'),
      error => error.code === '42501',
      'runtime role must not read the HMAC signing secret'
    );
    await apiProbe.query('BEGIN');
    await apiProbe.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
    await apiProbe.query("SELECT set_config('app.actor_id',$1,true)",[userId]);
    const legacySpoof = await apiProbe.query('SELECT app_tenant_id() AS tenant_id, app_actor_id() AS actor_id');
    assert.equal(legacySpoof.rows[0].tenant_id,null,'legacy tenant GUC must not establish a trusted tenant context');
    assert.equal(legacySpoof.rows[0].actor_id,null,'legacy actor GUC must not establish a trusted actor context');
    const isolated = await apiProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[crossTenantId]);
    assert.equal(isolated.rowCount,0,'RLS must hide another tenant menu row without a signed context');
    const exp = Math.floor(Date.now()/1000)+60;
    const payload = tenantId+'.'+userId+'.'+exp;
    const validContext = payload+'.'+createHmac('sha256',tenantContextSecret).update(payload).digest('hex');
    await apiProbe.query("SELECT set_config('app.context_token',$1,true)",[validContext]);
    const ownRows = await apiProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[tenantId]);
    assert.equal(ownRows.rowCount,1,'valid server-signed tenant context must permit only the matching tenant');
    const otherRows = await apiProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[crossTenantId]);
    assert.equal(otherRows.rowCount,0,'valid context must still isolate other tenants');
    const forgedPayload = tenantId+'.'+userId+'.'+exp;
    await apiProbe.query("SELECT set_config('app.context_token',$1,true)",[forgedPayload+'.'+'a'.repeat(64)]);
    const forgedRows = await apiProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[tenantId]);
    assert.equal(forgedRows.rowCount,0,'forged tenant context signatures must fail closed');
    const expired = Math.floor(Date.now()/1000)-1;
    const expiredPayload = tenantId+'.'+userId+'.'+expired;
    const expiredContext = expiredPayload+'.'+createHmac('sha256',tenantContextSecret).update(expiredPayload).digest('hex');
    await apiProbe.query("SELECT set_config('app.context_token',$1,true)",[expiredContext]);
    const expiredRows = await apiProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[tenantId]);
    assert.equal(expiredRows.rowCount,0,'expired tenant context signatures must fail closed');
    await apiProbe.query('ROLLBACK');

    await assert.rejects(
      apiProbe.query('UPDATE users SET platform_admin=true WHERE id=$1',[userId]),
      error => error.code === '42501',
      'runtime role must not promote a user to platform admin'
    );
    await assert.rejects(
      apiProbe.query('DELETE FROM memberships WHERE tenant_id=$1 AND user_id=$2',[tenantId,userId]),
      error => error.code === '42501',
      'runtime role must not delete memberships directly'
    );
    await assert.rejects(
      apiProbe.query('UPDATE tenants SET status=\'suspended\' WHERE id=$1',[tenantId]),
      error => error.code === '42501',
      'runtime role must not mutate tenant control-plane records directly'
    );
    await assert.rejects(
      apiProbe.query('INSERT INTO users(email,password_hash,full_name) VALUES($1,$2,$3)', ['intruder@example.test','x','Intruder']),
      error => error.code === '42501',
      'runtime role must not insert users directly'
    );
    await assert.rejects(
      apiProbe.query('DELETE FROM tenants WHERE id=$1',[tenantId]),
      error => error.code === '42501',
      'runtime role must not delete tenants'
    );
  } catch (error) {
    await apiProbe.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {
    await apiProbe.end();
  }

  const platformProbe = new pg.Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
  await platformProbe.connect();
  try {
    const platformRead = await platformProbe.query('SELECT id FROM users WHERE id=$1',[ownerId]);
    assert.equal(platformRead.rowCount,1,'dedicated platform role must retain control-plane reads');
    const secretUnchanged = await platformProbe.query('SELECT public.app_configure_context_secret($1) AS ok',[tenantContextSecret]);
    assert.equal(secretUnchanged.rows[0].ok,true,'platform role may confirm the one-time context secret');
    const secretRotationBlocked = await platformProbe.query('SELECT public.app_configure_context_secret($1) AS ok',['different-ci-secret-value-that-is-at-least-32-bytes']);
    assert.equal(secretRotationBlocked.rows[0].ok,false,'normal startup must not rotate an existing context secret');
    await assert.rejects(
      platformProbe.query('UPDATE users SET platform_admin=false WHERE id=$1',[ownerId]),
      error => error.code === '42501',
      'platform connection must not be able to alter platform_admin'
    );
    await assert.rejects(
      platformProbe.query('DELETE FROM memberships WHERE tenant_id=$1 AND user_id=$2',[tenantId,userId]),
      error => error.code === '42501',
      'platform connection must not delete memberships'
    );
  } finally {
    await platformProbe.end();
  }

  const createdTenant = await request('/v1/owner/tenants','POST',{
    name:'CI Provisioned Tenant',slug:'ci-provisioned-'+ownerId.slice(0,8),plan:'starter',
    period_end:new Date(Date.now()+30*86400000).toISOString(),
    admin_email:'provisioned-'+ownerId+'@example.test',admin_name:'CI Provisioned Admin',
    admin_password:'CI-only-strong-password-2026'
  },ownerToken);
  assert.equal(createdTenant.status,201,JSON.stringify(createdTenant.data));
  // Verify the provisioned Restaurant Owner can authenticate and enter only the new tenant.
  const ownerLogin = await request('/v1/auth/login','POST',{
    email:'provisioned-'+ownerId+'@example.test',
    password:'CI-only-strong-password-2026'
  });
  assert.equal(ownerLogin.status,200,JSON.stringify(ownerLogin.data));
  assert.equal(ownerLogin.data.user.platform_admin,false);
  assert.equal(ownerLogin.data.memberships.length,1);
  assert.equal(ownerLogin.data.memberships[0].tenant_id,createdTenant.data.id);
  const ownerWorkspace = await request('/v1/tenants/'+createdTenant.data.id+'/categories','GET',undefined,ownerLogin.data.access_token);
  assert.equal(ownerWorkspace.status,200,JSON.stringify(ownerWorkspace.data));
  const ownerBase = '/v1/tenants/' + createdTenant.data.id;
  await admin.query('INSERT INTO menu_items(tenant_id,name,price_ks) VALUES($1,$2,$3)',[createdTenant.data.id,'CI Staff Context Probe',123]);

  // Staff provisioning is tenant-scoped and role-limited.
  const staffEmail = 'staff-' + ownerId + '@example.test';
  const staffPassword = 'CI-only-staff-password-2026';
  const createdStaff = await request(ownerBase + '/staff','POST',{
    email:staffEmail,full_name:'CI Staff Account',password:staffPassword,role:'cashier'
  },ownerLogin.data.access_token);
  assert.equal(createdStaff.status,201,JSON.stringify(createdStaff.data));
  assert.equal(createdStaff.data.role,'cashier');
  assert.equal(createdStaff.data.active,true);
  const staffLogin = await request('/v1/auth/login','POST',{email:staffEmail,password:staffPassword});
  assert.equal(staffLogin.status,200,JSON.stringify(staffLogin.data));
  assert.equal(staffLogin.data.user.platform_admin,false);
  assert.equal(staffLogin.data.memberships.length,1);
  assert.equal(staffLogin.data.memberships[0].tenant_id,createdTenant.data.id);
  const staffCrossTenant = await request('/v1/tenants/'+tenantId+'/menu','GET',undefined,staffLogin.data.access_token);
  assert.equal(staffCrossTenant.status,403,'staff must not access a different tenant');
  const staffCannotList = await request(ownerBase+'/staff','GET',undefined,staffLogin.data.access_token);
  assert.equal(staffCannotList.status,403,'cashier cannot administer tenant staff');
  const cashierCannotCreateStaff = await request(ownerBase+'/staff','POST',{
    email:'forbidden-'+ownerId+'@example.test',full_name:'Forbidden Staff',password:'CI-only-forbidden-password',role:'waiter'
  },staffLogin.data.access_token);
  assert.equal(cashierCannotCreateStaff.status,403,'cashier cannot create tenant staff');
  const cashierCannotChangeRole = await request(ownerBase+'/staff/'+createdStaff.data.id+'/role','PATCH',{role:'manager'},staffLogin.data.access_token);
  assert.equal(cashierCannotChangeRole.status,403,'cashier cannot assign staff roles');
  const cashierCannotDeactivate = await request(ownerBase+'/staff/'+createdStaff.data.id+'/deactivate','PATCH',{},staffLogin.data.access_token);
  assert.equal(cashierCannotDeactivate.status,403,'cashier cannot deactivate tenant staff');
  const cashierCannotReadStaffAudit = await request(ownerBase+'/staff/audit','GET',undefined,staffLogin.data.access_token);
  assert.equal(cashierCannotReadStaffAudit.status,403,'cashier cannot read staff audit records');
  const cashierCannotReadPaidOrders = await request(ownerBase+'/orders/paid','GET',undefined,staffLogin.data.access_token);
  assert.equal(cashierCannotReadPaidOrders.status,403,'cashier cannot access manager-only paid order listing');
  const cashierCannotConfirmPayment = await request(ownerBase+'/payments/'+randomUUID()+'/confirm','POST',{},staffLogin.data.access_token);
  assert.equal(cashierCannotConfirmPayment.status,403,'cashier cannot confirm payments reserved for managers');
  const cashierCanViewKitchenBoard = await request(ownerBase+'/kitchen/board','GET',undefined,staffLogin.data.access_token);
  assert.equal(cashierCanViewKitchenBoard.status,200,'cashier can view the tenant kitchen display');
  const cashierCannotCreateKitchenStation = await request(ownerBase+'/kitchen/stations','POST',{name:'Unauthorized Station'},staffLogin.data.access_token);
  assert.equal(cashierCannotCreateKitchenStation.status,403,'cashier cannot administer kitchen stations');
  const cannotEscalateRole = await request(ownerBase+'/staff/'+createdStaff.data.id+'/role','PATCH',{role:'restaurant_admin'},ownerLogin.data.access_token);
  assert.equal(cannotEscalateRole.status,422,'tenant owner cannot assign restaurant_admin to staff');
  const cannotTargetPlatformAdmin = await request(ownerBase+'/staff/'+ownerId+'/role','PATCH',{role:'manager'},ownerLogin.data.access_token);
  assert.equal(cannotTargetPlatformAdmin.status,404,'platform admin cannot be managed as tenant staff');
  const assignedStaff = await request(ownerBase+'/staff/'+createdStaff.data.id+'/role','PATCH',{role:'waiter'},ownerLogin.data.access_token);
  assert.equal(assignedStaff.status,200,JSON.stringify(assignedStaff.data));
  assert.equal(assignedStaff.data.role,'waiter');
  const deactivatedStaff = await request(ownerBase+'/staff/'+createdStaff.data.id+'/deactivate','PATCH',{},ownerLogin.data.access_token);
  assert.equal(deactivatedStaff.status,200,JSON.stringify(deactivatedStaff.data));
  assert.equal(deactivatedStaff.data.active,false);
  const deactivatedMembership = await admin.query('SELECT active FROM memberships WHERE tenant_id=$1 AND user_id=$2',[createdTenant.data.id,createdStaff.data.id]);
  assert.equal(deactivatedMembership.rows[0].active,false,'deactivation preserves the membership row');
  const staleExp = Math.floor(Date.now()/1000)+60;
  const stalePayload = createdTenant.data.id+'.'+createdStaff.data.id+'.'+staleExp;
  const staleContext = stalePayload+'.'+createHmac('sha256',tenantContextSecret).update(stalePayload).digest('hex');
  const staleProbe = new pg.Client({ connectionString: apiUrl });
  await staleProbe.connect();
  try {
    await staleProbe.query('BEGIN');
    await staleProbe.query("SELECT set_config('app.context_token',$1,true)",[staleContext]);
    const staleRows = await staleProbe.query('SELECT id FROM menu_items WHERE tenant_id=$1',[createdTenant.data.id]);
    assert.equal(staleRows.rowCount,0,'a valid but deactivated staff context must lose database access immediately');
    await staleProbe.query('ROLLBACK');
  } finally { await staleProbe.end(); }
  const staffAfterDeactivation = await request(ownerBase+'/menu','GET',undefined,staffLogin.data.access_token);
  assert.equal(staffAfterDeactivation.status,403,'deactivated staff must lose tenant access');
  const staffAudit = await request(ownerBase+'/staff/audit','GET',undefined,ownerLogin.data.access_token);
  assert.equal(staffAudit.status,200,JSON.stringify(staffAudit.data));
  assert.deepEqual(staffAudit.data.map(x=>x.action).sort(),['staff.created','staff.deactivated','staff.role_changed'].sort());
  const ownerCrossTenant = await request('/v1/tenants/'+tenantId+'/categories','GET',undefined,ownerLogin.data.access_token);
  assert.equal(ownerCrossTenant.status,403,'new Restaurant Owner must not access a different tenant');

  // Exercise the new tenant's basic restaurant setup and first cash checkout.
  const ownerCategory = await request(ownerBase+'/categories','POST',{name:'CI Owner Category'},ownerLogin.data.access_token);
  assert.equal(ownerCategory.status,201,JSON.stringify(ownerCategory.data));
  const ownerMenu = await request(ownerBase+'/menu','POST',{name:'CI Owner Meal',category_id:ownerCategory.data.id,price_ks:2500},ownerLogin.data.access_token);
  assert.equal(ownerMenu.status,201,JSON.stringify(ownerMenu.data));
  const ownerTable = await request(ownerBase+'/tables','POST',{label:'OWNER-CI-1'},ownerLogin.data.access_token);
  assert.equal(ownerTable.status,201,JSON.stringify(ownerTable.data));
  const ownerShift = await request(ownerBase+'/cash-drawer/shifts/open','POST',{opening_cash_ks:10000},ownerLogin.data.access_token);
  assert.equal(ownerShift.status,201,JSON.stringify(ownerShift.data));
  const ownerCheckoutBody = {
    idempotency_key:randomUUID(),order_type:'takeaway',dining_table_id:null,
    discount_ks:0,received_ks:2500,items:[{menu_item_id:ownerMenu.data.id,quantity:1}]
  };
  const ownerCheckout = await request(ownerBase+'/orders/checkout','POST',ownerCheckoutBody,ownerLogin.data.access_token);
  assert.equal(ownerCheckout.status,201,JSON.stringify(ownerCheckout.data));
  assert.equal(Number(ownerCheckout.data.total_ks),2500);
  assert.equal(ownerCheckout.data.status,'paid');
  const duplicateOwnerCheckout = await request(ownerBase+'/orders/checkout','POST',ownerCheckoutBody,ownerLogin.data.access_token);
  assert.equal(duplicateOwnerCheckout.status,200,JSON.stringify(duplicateOwnerCheckout.data));
  assert.equal(duplicateOwnerCheckout.data.duplicate,true,'owner checkout must be idempotent');
  // Inventory Batch 1: ingredient isolation, recipe BOM, lot receipt idempotency and FEFO consumption.
  const ingredient = await request(ownerBase+'/inventory/ingredients','POST',{name:'CI Flour',base_unit:'g'},ownerLogin.data.access_token);
  assert.equal(ingredient.status,201,JSON.stringify(ingredient.data));
  const recipe = await request(ownerBase+'/inventory/recipes','POST',{
    menu_item_id:ownerMenu.data.id,yield_quantity:1,
    lines:[{ingredient_id:ingredient.data.id,quantity_per_yield:3}]
  },ownerLogin.data.access_token);
  assert.equal(recipe.status,201,JSON.stringify(recipe.data));
  const supplier=await request(ownerBase+'/inventory/suppliers','POST',{name:'CI Dry Goods Supplier'},ownerLogin.data.access_token);
  assert.equal(supplier.status,201,JSON.stringify(supplier.data));
  // UOM conversion: 500 g received into a kg-based ingredient must store 0.5 kg.
  const oilIngredient=await request(ownerBase+'/inventory/ingredients','POST',{name:'CI Oil',base_unit:'kg'},ownerLogin.data.access_token);
  assert.equal(oilIngredient.status,201,JSON.stringify(oilIngredient.data));
  const oilReceipt=await request(ownerBase+'/inventory/receipts','POST',{
    idempotency_key:randomUUID(),ingredient_id:oilIngredient.data.id,supplier_id:supplier.data.id,
    batch_code:'CI-OIL-GRAM-INPUT',quantity:500,input_unit:'g',unit_cost_ks:0
  },ownerLogin.data.access_token);
  assert.equal(oilReceipt.status,201,JSON.stringify(oilReceipt.data));
  assert.equal(Number(oilReceipt.data.batch.received_quantity),0.5,'grams must convert to kg base unit');
  assert.equal(Number(oilReceipt.data.base_quantity),0.5);
  const poIngredient=await request(ownerBase+'/inventory/ingredients','POST',{name:'CI PO Rice',base_unit:'kg'},ownerLogin.data.access_token);
  assert.equal(poIngredient.status,201,JSON.stringify(poIngredient.data));
  const purchaseOrder=await request(ownerBase+'/inventory/purchase-orders','POST',{
    supplier_id:supplier.data.id,order_number:'CI-PO-'+randomUUID().slice(0,8),
    lines:[{ingredient_id:poIngredient.data.id,quantity:10,unit_cost_ks:2500}]
  },ownerLogin.data.access_token);
  assert.equal(purchaseOrder.status,201,JSON.stringify(purchaseOrder.data));
  const poLine=purchaseOrder.data;
  const poList=await request(ownerBase+'/inventory/purchase-orders','GET',undefined,ownerLogin.data.access_token);
  assert.equal(poList.status,200);
  assert.ok(poList.data.some(x=>x.id===poLine.id),'purchase order must appear in tenant order list');
  const poReceiveBody={idempotency_key:randomUUID(),receipts:[{line_id:(await request(ownerBase+'/inventory/purchase-orders','GET',undefined,ownerLogin.data.access_token)).data.find(x=>x.id===poLine.id).lines[0].id,quantity:4,batch_code:'CI-PO-RICE-LOT',expiry_date:'2099-06-01'}]};
  const poReceived=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',poReceiveBody,ownerLogin.data.access_token);
  assert.equal(poReceived.status,201,JSON.stringify(poReceived.data));
  assert.equal(poReceived.data.status,'partially_received');
  assert.equal(Number(poReceived.data.batches[0].remaining_quantity),4);
  // PO UOM conversion: ordered 10 kg, received as 5,000 g => 5 kg base quantity.
  const riceLineId=poReceiveBody.receipts[0].line_id;
  const convertedReceiptKey=randomUUID();
  const convertedReceiptBody={idempotency_key:convertedReceiptKey,receipts:[{
    line_id:riceLineId,quantity:5000,input_unit:'g',batch_code:'CI-PO-RICE-GRAMS',expiry_date:'2099-06-02'
  }]};
  const convertedReceipt=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',convertedReceiptBody,ownerLogin.data.access_token);
  assert.equal(convertedReceipt.status,201,JSON.stringify(convertedReceipt.data));
  assert.equal(convertedReceipt.data.status,'partially_received');
  assert.equal(Number(convertedReceipt.data.batches[0].input_quantity),5000);
  assert.equal(convertedReceipt.data.batches[0].input_unit,'g');
  assert.equal(Number(convertedReceipt.data.batches[0].base_quantity),5);
  assert.equal(convertedReceipt.data.batches[0].base_unit,'kg');
  assert.equal(Number(convertedReceipt.data.batches[0].received_quantity),5,'batch stock must be recorded in ingredient base unit');
  const convertedReceiptReplay=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',convertedReceiptBody,ownerLogin.data.access_token);
  assert.equal(convertedReceiptReplay.status,200);
  assert.equal(convertedReceiptReplay.data.duplicate,true);
  const changedUnitReplay=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',{
    ...convertedReceiptBody,receipts:[{...convertedReceiptBody.receipts[0],input_unit:'kg'}]
  },ownerLogin.data.access_token);
  assert.equal(changedUnitReplay.status,409,'idempotency fingerprint must include input unit');
  const overReceive=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',{
    idempotency_key:randomUUID(),receipts:[{line_id:riceLineId,quantity:2000,input_unit:'g',batch_code:'CI-PO-RICE-OVER',expiry_date:'2099-06-03'}]
  },ownerLogin.data.access_token);
  assert.equal(overReceive.status,409,'over-receive must be checked after conversion into base unit');
  const incompatibleReceipt=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',{
    idempotency_key:randomUUID(),receipts:[{line_id:riceLineId,quantity:1,input_unit:'ml',batch_code:'CI-PO-RICE-WRONG-UNIT'}]
  },ownerLogin.data.access_token);
  assert.equal(incompatibleReceipt.status,422,'incompatible UOM must be rejected');
  const duplicatePoReceive=await request(ownerBase+'/inventory/purchase-orders/'+poLine.id+'/receive','POST',poReceiveBody,ownerLogin.data.access_token);
  assert.equal(duplicatePoReceive.status,200);
  assert.equal(duplicatePoReceive.data.duplicate,true,'purchase order receipt must be idempotent');
  const cashierPo=await request(base+'/inventory/purchase-orders','GET',undefined,cashierToken);
  assert.equal(cashierPo.status,403,'cashier cannot administer purchase orders');
  const oldLotKey=randomUUID(),newLotKey=randomUUID();
  const oldLot = await request(ownerBase+'/inventory/receipts','POST',{
    idempotency_key:oldLotKey,ingredient_id:ingredient.data.id,supplier_id:supplier.data.id,batch_code:'CI-FLOUR-OLD',
    expiry_date:'2098-01-01',quantity:2,unit_cost_ks:100
  },ownerLogin.data.access_token);
  assert.equal(oldLot.status,201,JSON.stringify(oldLot.data));
  const newLot = await request(ownerBase+'/inventory/receipts','POST',{
    idempotency_key:newLotKey,ingredient_id:ingredient.data.id,supplier_id:supplier.data.id,batch_code:'CI-FLOUR-NEW',
    expiry_date:'2099-01-01',quantity:20,unit_cost_ks:110
  },ownerLogin.data.access_token);
  assert.equal(newLot.status,201,JSON.stringify(newLot.data));
  const duplicateLot = await request(ownerBase+'/inventory/receipts','POST',{
    idempotency_key:oldLotKey,ingredient_id:ingredient.data.id,supplier_id:supplier.data.id,batch_code:'CI-FLOUR-OLD',
    expiry_date:'2098-01-01',quantity:2,unit_cost_ks:100
  },ownerLogin.data.access_token);
  assert.equal(duplicateLot.status,200);
  assert.equal(duplicateLot.data.duplicate,true,'inventory receipt must be idempotent');
  const recipeCosts=await request(ownerBase+'/inventory/recipe-costs','GET',undefined,ownerLogin.data.access_token);
  assert.equal(recipeCosts.status,200,JSON.stringify(recipeCosts.data));
  const flourCost=recipeCosts.data.find(x=>x.menu_item_id===ownerMenu.data.id);
  assert.ok(flourCost,'recipe costing must include the active menu recipe');
  assert.equal(Number(flourCost.estimated_cost_per_yield_ks),327.273,'recipe cost must use remaining-lot weighted average cost');
  const consumptionBody={idempotency_key:randomUUID(),menu_item_id:ownerMenu.data.id,quantity:1};
  const consumed = await request(ownerBase+'/inventory/consume-recipe','POST',consumptionBody,ownerLogin.data.access_token);
  assert.equal(consumed.status,201,JSON.stringify(consumed.data));
  assert.equal(consumed.data.allocations.length,2,'FEFO must split consumption across lots when required');
  assert.equal(consumed.data.allocations[0].batch_id,oldLot.data.batch.id,'earliest expiry must be consumed first');
  assert.equal(consumed.data.allocations[0].quantity,2);
  assert.equal(consumed.data.allocations[1].batch_id,newLot.data.batch.id);
  assert.equal(consumed.data.allocations[1].quantity,1);
  const duplicateConsumption=await request(ownerBase+'/inventory/consume-recipe','POST',consumptionBody,ownerLogin.data.access_token);
  assert.equal(duplicateConsumption.status,200);
  assert.equal(duplicateConsumption.data.duplicate,true,'recipe consumption must be idempotent');
  const inventoryStock=await request(ownerBase+'/inventory/stock','GET',undefined,ownerLogin.data.access_token);
  assert.equal(inventoryStock.status,200,JSON.stringify(inventoryStock.data));
  const flourStock=inventoryStock.data.find(x=>x.ingredient_id===ingredient.data.id);
  assert.equal(Number(flourStock.available_quantity),19);
  const cashierInventory=await request(base+'/inventory/ingredients','GET',undefined,cashierToken);
  assert.equal(cashierInventory.status,403,'cashier cannot administer inventory master data');
  const stockBeforeFailedConsume=Number(flourStock.available_quantity);
  const insufficient=await request(ownerBase+'/inventory/consume-recipe','POST',{
    idempotency_key:randomUUID(),menu_item_id:ownerMenu.data.id,quantity:100
  },ownerLogin.data.access_token);
  assert.equal(insufficient.status,409,'insufficient stock must reject recipe consumption');
  const stockAfterFailedConsume=await request(ownerBase+'/inventory/stock','GET',undefined,ownerLogin.data.access_token);
  assert.equal(Number(stockAfterFailedConsume.data.find(x=>x.ingredient_id===ingredient.data.id).available_quantity),stockBeforeFailedConsume,
    'failed FEFO consumption must not partially decrement any lot');
  const adjustmentKey=randomUUID();
  const adjustmentBody={idempotency_key:adjustmentKey,batch_id:newLot.data.batch.id,direction:'increase',quantity:2,reason:'CI count correction'};
  const stockIncrease=await request(ownerBase+'/inventory/adjustments','POST',adjustmentBody,ownerLogin.data.access_token);
  assert.equal(stockIncrease.status,201,JSON.stringify(stockIncrease.data));
  assert.equal(Number(stockIncrease.data.remaining_quantity),21);
  const duplicateStockIncrease=await request(ownerBase+'/inventory/adjustments','POST',adjustmentBody,ownerLogin.data.access_token);
  assert.equal(duplicateStockIncrease.status,200);
  assert.equal(duplicateStockIncrease.data.duplicate,true);
  const stockDecrease=await request(ownerBase+'/inventory/adjustments','POST',{idempotency_key:randomUUID(),batch_id:newLot.data.batch.id,direction:'decrease',quantity:1,reason:'CI count correction'},ownerLogin.data.access_token);
  assert.equal(stockDecrease.status,201,JSON.stringify(stockDecrease.data));
  const wastage=await request(ownerBase+'/inventory/adjustments','POST',{idempotency_key:randomUUID(),batch_id:newLot.data.batch.id,direction:'wastage',quantity:1,reason:'CI damaged ingredient'},ownerLogin.data.access_token);
  assert.equal(wastage.status,201,JSON.stringify(wastage.data));
  assert.equal(Number(wastage.data.remaining_quantity),19);
  const overAdjustment=await request(ownerBase+'/inventory/adjustments','POST',{idempotency_key:randomUUID(),batch_id:oldLot.data.batch.id,direction:'wastage',quantity:99,reason:'must not overdraw'},ownerLogin.data.access_token);
  assert.equal(overAdjustment.status,409);
  const cashierAdjustment=await request(base+'/inventory/adjustments','POST',{idempotency_key:randomUUID(),batch_id:newLot.data.batch.id,direction:'increase',quantity:1,reason:'cashier denied'},cashierToken);
  assert.equal(cashierAdjustment.status,403);
  const inventoryMovements=await request(ownerBase+'/inventory/movements','GET',undefined,ownerLogin.data.access_token);
  assert.equal(inventoryMovements.status,200);
  assert.equal(inventoryMovements.data.filter(x=>x.ingredient_id===ingredient.data.id).length,7,'ledger retains receipts, FEFO allocations and stock adjustments');

  // Inventory tenant boundary: a valid owner session for this restaurant must
  // never read another tenant's inventory endpoints.
  const otherTenantBase='/v1/tenants/'+crossTenantId;
  for (const endpoint of [
    '/inventory/ingredients','/inventory/suppliers','/inventory/stock',
    '/inventory/purchase-orders','/inventory/recipe-costs','/inventory/movements'
  ]) {
    const denied=await request(otherTenantBase+endpoint,'GET',undefined,ownerLogin.data.access_token);
    assert.equal(denied.status,403,'owner session must not cross tenant boundary for '+endpoint);
  }
  const crossTenantIngredient=await request(otherTenantBase+'/inventory/ingredients','POST',{
    name:'Must Not Leak Across Tenants',base_unit:'g'
  },ownerLogin.data.access_token);
  assert.equal(crossTenantIngredient.status,403,'owner must not create inventory data in another tenant');


  const updatedTenant = await request('/v1/owner/tenants/'+createdTenant.data.id,'PATCH',{
    status:'suspended',plan:'pro',subscription_status:'past_due'
  },ownerToken);
  assert.equal(updatedTenant.status,200,JSON.stringify(updatedTenant.data));
  assert.equal(updatedTenant.data.status,'suspended');
  assert.equal(updatedTenant.data.plan,'pro');
  assert.equal(updatedTenant.data.subscription_status,'past_due');

  // Exercise the KDS ticket lifecycle, duplicate-send protection, and invalid state transitions.
  const kitchenStation = await request(base+'/kitchen/stations','POST',{name:'CI Hot Kitchen'},token);
  assert.equal(kitchenStation.status,201,JSON.stringify(kitchenStation.data));
  const sentKitchen = await request(base+'/orders/'+orderId+'/send-kitchen','POST',{
    station_id:kitchenStation.data.id,notes:'CI kitchen lifecycle'
  },token);
  assert.equal(sentKitchen.status,201,JSON.stringify(sentKitchen.data));
  assert.equal(sentKitchen.data.added_items,2);
  assert.equal(sentKitchen.data.duplicate,false);
  const kitchenBoard = await request(base+'/kitchen/board','GET',undefined,cashierToken);
  assert.equal(kitchenBoard.status,200,JSON.stringify(kitchenBoard.data));
  const ticketItems = kitchenBoard.data.filter(item=>item.ticket_id===sentKitchen.data.id);
  assert.equal(ticketItems.length,2,'KDS board must expose all newly sent order items');
  assert.ok(ticketItems.every(item=>item.item_status==='queued'));
  assert.ok(ticketItems.every(item=>item.station_id===kitchenStation.data.id));
  const duplicateKitchenSend = await request(base+'/orders/'+orderId+'/send-kitchen','POST',{
    station_id:kitchenStation.data.id,notes:'duplicate CI send'
  },token);
  assert.equal(duplicateKitchenSend.status,200,JSON.stringify(duplicateKitchenSend.data));
  assert.equal(duplicateKitchenSend.data.duplicate,true,'sending an already-ticketed order must not duplicate kitchen items');
  assert.equal(duplicateKitchenSend.data.added_items,0);
  const lifecycleItemId=ticketItems[0].ticket_item_id;
  const preparingItem=await request(base+'/kitchen/items/'+lifecycleItemId+'/status','PATCH',{status:'preparing'},cashierToken);
  assert.equal(preparingItem.status,200,JSON.stringify(preparingItem.data));
  assert.equal(preparingItem.data.status,'preparing');
  const readyItem=await request(base+'/kitchen/items/'+lifecycleItemId+'/status','PATCH',{status:'ready'},cashierToken);
  assert.equal(readyItem.status,200,JSON.stringify(readyItem.data));
  assert.equal(readyItem.data.status,'ready');
  const servedItem=await request(base+'/kitchen/items/'+lifecycleItemId+'/status','PATCH',{status:'served'},cashierToken);
  assert.equal(servedItem.status,200,JSON.stringify(servedItem.data));
  assert.equal(servedItem.data.status,'served');
  const invalidKitchenTransition=await request(base+'/kitchen/items/'+lifecycleItemId+'/status','PATCH',{status:'preparing'},cashierToken);
  assert.equal(invalidKitchenTransition.status,409,'served kitchen items must reject backward state transitions');
  const kitchenBoardAfterServe=await request(base+'/kitchen/board','GET',undefined,cashierToken);
  assert.ok(!kitchenBoardAfterServe.data.some(item=>item.ticket_item_id===lifecycleItemId),'served items must leave the active KDS board');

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

  const noShiftCash = await request(base + '/bills/' + bill2.id + '/payments', 'POST', {
    idempotency_key: randomUUID(), method: 'cash', amount_ks: 2000, received_ks: 2100
  });
  assert.equal(noShiftCash.status, 409, 'cash tender must require an open cashier shift');

  const openedShift = await request(base + '/cash-drawer/shifts/open', 'POST', { opening_cash_ks: 5000 });
  assert.equal(openedShift.status, 201, JSON.stringify(openedShift.data));
  const shiftId = openedShift.data.id;
  assert.equal(openedShift.data.status, 'open');
  const duplicateOpen = await request(base + '/cash-drawer/shifts/open', 'POST', { opening_cash_ks: 9999 });
  assert.equal(duplicateOpen.status, 200);
  assert.equal(duplicateOpen.data.duplicate, true, 'cashier cannot create a second concurrent open shift');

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

  const cashInKey=randomUUID();
  const cashIn=await request(base+'/cash-drawer/movements','POST',{idempotency_key:cashInKey,movement_type:'cash_in',amount_ks:300,reason:'CI float top-up'});
  assert.equal(cashIn.status,201,JSON.stringify(cashIn.data));
  const duplicateCashIn=await request(base+'/cash-drawer/movements','POST',{idempotency_key:cashInKey,movement_type:'cash_in',amount_ks:300,reason:'CI float top-up'});
  assert.equal(duplicateCashIn.status,200);
  assert.equal(duplicateCashIn.data.duplicate,true,'cash movement must be idempotent');
  const cashOut=await request(base+'/cash-drawer/movements','POST',{idempotency_key:randomUUID(),movement_type:'cash_out',amount_ks:100,reason:'CI petty cash'});
  assert.equal(cashOut.status,201,JSON.stringify(cashOut.data));
  const excessiveCashOut=await request(base+'/cash-drawer/movements','POST',{idempotency_key:randomUUID(),movement_type:'cash_out',amount_ks:999999,reason:'CI overdraw attempt'});
  assert.equal(excessiveCashOut.status,422,'cash out cannot exceed drawer balance');

  const shiftSnapshot=await request(base+'/cash-drawer/shifts/'+shiftId);
  assert.equal(shiftSnapshot.status,200,JSON.stringify(shiftSnapshot.data));
  assert.equal(Number(shiftSnapshot.data.cash_sales_ks),2000);
  assert.equal(Number(shiftSnapshot.data.cash_refunds_ks),2000);
  assert.equal(Number(shiftSnapshot.data.cash_in_ks),300);
  assert.equal(Number(shiftSnapshot.data.cash_out_ks),100);
  assert.equal(shiftSnapshot.data.calculated_expected_cash_ks,5200);

  const closedShift=await request(base+'/cash-drawer/shifts/'+shiftId+'/close','POST',{counted_cash_ks:5200,close_note:'CI balanced drawer'});
  assert.equal(closedShift.status,200,JSON.stringify({data:closedShift.data,logs}));
  assert.equal(closedShift.data.status,'closed');
  assert.equal(Number(closedShift.data.variance_ks),0);
  const duplicateClose=await request(base+'/cash-drawer/shifts/'+shiftId+'/close','POST',{counted_cash_ks:5000,close_note:'duplicate close'});
  assert.equal(duplicateClose.status,200);
  assert.equal(duplicateClose.data.duplicate,true,'shift close must be idempotent');
  const reportDate=new Date().toISOString().slice(0,10);
  const shiftHistory=await request(base+'/cash-drawer/shifts?from='+reportDate+'&to='+reportDate);
  assert.equal(shiftHistory.status,200,JSON.stringify(shiftHistory.data));
  assert.ok(shiftHistory.data.shifts.some(x=>x.id===shiftId),'cashier history must include the closed shift');
  const cashierFilterDenied=await request(base+'/cash-drawer/shifts?cashier_id='+userId, 'GET', undefined, cashierToken);
  assert.equal(cashierFilterDenied.status,403,'cashier cannot enumerate another cashier by filter');
  const zReport=await request(base+'/cash-drawer/shifts/'+shiftId+'/z-report');
  assert.equal(zReport.status,200,JSON.stringify(zReport.data));
  assert.equal(zReport.data.report_type,'Z-REPORT');
  assert.equal(Number(zReport.data.cash_sales_ks),2000);
  assert.equal(Number(zReport.data.cash_refunds_ks),2000);
  assert.equal(Number(zReport.data.cash_in_ks),300);
  assert.equal(Number(zReport.data.cash_out_ks),100);
  assert.equal(Number(zReport.data.expected_cash_ks),5200);
  assert.equal(zReport.data.movements.length,2,'Z-report must include cash-in/out ledger rows');
  const managerHistory=await request(base+'/cash-drawer/shifts?from='+reportDate+'&to='+reportDate, 'GET', undefined, managerToken);
  assert.equal(managerHistory.status,200,'manager can inspect tenant shift history');
  assert.ok(managerHistory.data.shifts.some(x=>x.id===shiftId));
  const futureHistory=await request(base+'/cash-drawer/shifts?from=2099-01-01');
  assert.equal(futureHistory.status,200);
  assert.equal(futureHistory.data.shifts.length,0,'date filters must exclude shifts outside the requested range');

  const afterCloseMovement=await request(base+'/cash-drawer/movements','POST',{idempotency_key:randomUUID(),movement_type:'cash_in',amount_ks:10,reason:'must fail after close'});
  assert.equal(afterCloseMovement.status,409,'closed shift must reject further movements');

  const varianceShift=await request(base+'/cash-drawer/shifts/open','POST',{opening_cash_ks:100});
  assert.equal(varianceShift.status,201);
  const varianceClose=await request(base+'/cash-drawer/shifts/'+varianceShift.data.id+'/close','POST',{counted_cash_ks:90,close_note:'CI variance approval test'});
  assert.equal(varianceClose.status,200,JSON.stringify(varianceClose.data));
  assert.equal(varianceClose.data.approval_status,'pending','non-zero shift variance must require manager approval');
  const selfApproval=await request(base+'/cash-drawer/shifts/'+varianceShift.data.id+'/approve','POST',{approval_note:'self approval should be blocked'});
  assert.equal(selfApproval.status,403,'cashier cannot approve own variance');
  const pendingApprovals=await request(base+'/cash-drawer/approvals/pending','GET',undefined,managerToken);
  assert.equal(pendingApprovals.status,200);
  assert.ok(pendingApprovals.data.some(x=>x.id===varianceShift.data.id));
  const approvedVariance=await request(base+'/cash-drawer/shifts/'+varianceShift.data.id+'/approve','POST',{approval_note:'Reviewed CI variance' },managerToken);
  assert.equal(approvedVariance.status,200,JSON.stringify(approvedVariance.data));
  assert.equal(approvedVariance.data.approval_status,'approved');
  const duplicateApproval=await request(base+'/cash-drawer/shifts/'+varianceShift.data.id+'/approve','POST',{approval_note:'duplicate' },managerToken);
  assert.equal(duplicateApproval.status,409,'approved variance cannot be approved twice');

  const normalCashOrderId=randomUUID(),legacyCashOrderId=randomUUID();
  for(const id of [normalCashOrderId,legacyCashOrderId]){
    await admin.query(`INSERT INTO orders(id,tenant_id,idempotency_key,created_by,order_type,status,subtotal_ks,discount_ks,total_ks)
      VALUES($1,$2,$3,$4,'takeaway','open',1000,0,1000)`,[id,tenantId,randomUUID(),userId]);
    await admin.query(`INSERT INTO order_items(tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity)
      VALUES($1,$2,$3,'CI Item',1000,1)`,[tenantId,id,menuId]);
  }
  const normalCashWithoutShift=await request(base+'/orders/'+normalCashOrderId+'/payments','POST',{
    idempotency_key:randomUUID(),method:'cash',amount_ks:1000,received_ks:1000
  });
  assert.equal(normalCashWithoutShift.status,409,'normal order cash payment must require a shift');

  const cashOpsShift=await request(base+'/cash-drawer/shifts/open','POST',{opening_cash_ks:1000});
  assert.equal(cashOpsShift.status,201);
  const normalCash=await request(base+'/orders/'+normalCashOrderId+'/payments','POST',{
    idempotency_key:randomUUID(),method:'cash',amount_ks:1000,received_ks:1100
  });
  assert.equal(normalCash.status,201,JSON.stringify(normalCash.data));
  assert.ok(normalCash.data.payment.shift_id,'normal cash payment must link to shift');

  const legacyCash=await request(base+'/orders/'+legacyCashOrderId+'/checkout','POST',{received_ks:1000});
  assert.equal(legacyCash.status,200,JSON.stringify(legacyCash.data));

  const oneShotCash=await request(base+'/orders/checkout','POST',{
    idempotency_key:randomUUID(),order_type:'takeaway',dining_table_id:null,discount_ks:0,received_ks:1000,
    items:[{menu_item_id:menuId,quantity:1}]
  });
  assert.equal(oneShotCash.status,201,JSON.stringify(oneShotCash.data));
  const cashOpsSnapshot=await request(base+'/cash-drawer/shifts/'+cashOpsShift.data.id);
  assert.equal(Number(cashOpsSnapshot.data.cash_sales_ks),3000,'all cash checkout paths must be included in shift reconciliation');
  assert.equal(cashOpsSnapshot.data.calculated_expected_cash_ks,4000);
  const cashOpsClose=await request(base+'/cash-drawer/shifts/'+cashOpsShift.data.id+'/close','POST',{counted_cash_ks:4000,close_note:'All checkout paths verified'});
  assert.equal(cashOpsClose.status,200,JSON.stringify(cashOpsClose.data));
  assert.equal(Number(cashOpsClose.data.variance_ks),0);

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
  console.log('POSTGRES API E2E PASS: split allocation, payment guard, digital confirmation, idempotency, cash settlement, cash shift open/close, tenant-scoped shift history, Z-report and date filtering, cash movements, refund-linked drawer reconciliation, variance approval and self-approval guard, standard/split/legacy/one-shot cash checkout linkage, refund limits/idempotency, audit linkage, zero-value settlement');
} finally {
  child.kill('SIGTERM');
  // The disposable PostgreSQL service is destroyed by the CI runner after this job.
  await admin.end();
}
