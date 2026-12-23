import { requireOpenCashShiftId } from './cash-drawer-routes.js';
// DineCloud Batch 1 restaurant floor and open-order routes.
export function canUseLegacyCheckout(splitBillCount) {
  return Number.isSafeInteger(splitBillCount) && splitBillCount === 0;
}

export function registerRestaurantCoreRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base } = deps;
  const staffRoles = requireRoles('restaurant_admin', 'manager', 'cashier', 'waiter');

  app.get(base + '/floor-areas', actor, tenantGuard, asyncH(async (req,res) => {
    const rows = await tx(req.tenantId, req.actor.id, async c => (await c.query(
      'SELECT id,name,sort_order FROM floor_areas WHERE tenant_id=$1 ORDER BY sort_order,name',[req.tenantId])).rows);
    res.json(rows);
  }));
  app.post(base + '/floor-areas', actor, tenantGuard, requireRoles('restaurant_admin','manager'), asyncH(async (req,res) => {
    const b=parse(z.object({name:z.string().trim().min(1).max(80),sort_order:z.number().int().min(-10000).max(10000).default(0)}).strict(),req.body);
    const row=await tx(req.tenantId, req.actor.id, async c=>(await c.query(
      'INSERT INTO floor_areas(tenant_id,name,sort_order) VALUES($1,$2,$3) RETURNING id,name,sort_order',
      [req.tenantId,b.name,b.sort_order])).rows[0]);
    res.status(201).json(row);
  }));
  app.get(base + '/floor', actor, tenantGuard, asyncH(async (req,res) => {
    const data=await tx(req.tenantId, req.actor.id, async c=>{
      const areas=(await c.query('SELECT id,name,sort_order FROM floor_areas WHERE tenant_id=$1 ORDER BY sort_order,name',[req.tenantId])).rows;
      const tables=(await c.query(`SELECT t.id,t.label,t.area_id,t.capacity,t.pos_x,t.pos_y,t.table_status,t.is_active,
        o.id AS active_order_id,o.order_number AS active_order_number,o.status AS active_order_status,o.total_ks AS active_order_total
        FROM dining_tables t LEFT JOIN orders o ON o.tenant_id=t.tenant_id AND o.dining_table_id=t.id AND o.status IN ('open','held')
        WHERE t.tenant_id=$1 ORDER BY t.label`,[req.tenantId])).rows;
      return {areas,tables};
    });
    res.json(data);
  }));
  app.patch(base + '/tables/:id/layout', actor, tenantGuard, requireRoles('restaurant_admin','manager'), asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({area_id:uuid.nullable().optional(),capacity:z.number().int().min(1).max(100).optional(),pos_x:z.number().min(0).max(10000).optional(),pos_y:z.number().min(0).max(10000).optional(),table_status:z.enum(['free','occupied','reserved','cleaning']).optional(),is_active:z.boolean().optional()}).strict().refine(x=>Object.keys(x).length>0),req.body);
    const row=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`UPDATE dining_tables SET
      area_id=CASE WHEN $3::boolean THEN $4::uuid ELSE area_id END,
      capacity=COALESCE($5,capacity),pos_x=COALESCE($6,pos_x),pos_y=COALESCE($7,pos_y),
      table_status=COALESCE($8,table_status),is_active=COALESCE($9,is_active)
      WHERE tenant_id=$1 AND id=$2 RETURNING id,label,area_id,capacity,pos_x,pos_y,table_status,is_active`,
      [req.tenantId,id,Object.hasOwn(b,'area_id'),b.area_id??null,b.capacity??null,b.pos_x??null,b.pos_y??null,b.table_status??null,b.is_active??null])).rows[0]);
    if(!row)throw err(404,'Dining table not found');res.json(row);
  }));

  const lineSchema=z.array(z.object({menu_item_id:uuid,quantity:z.number().int().min(1).max(100)}).strict()).min(1).max(100);
  async function replaceLines(c,tenantId,orderId,items,discount) {
    if(new Set(items.map(x=>x.menu_item_id)).size!==items.length)throw err(422,'Duplicate menu item');
    const ids=items.map(x=>x.menu_item_id);
    const menu=await c.query('SELECT id,name,price_ks FROM menu_items WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND is_active=true FOR SHARE',[tenantId,ids]);
    if(menu.rowCount!==ids.length)throw err(422,'Invalid or inactive menu item');
    const byId=new Map(menu.rows.map(x=>[x.id,x]));let subtotal=0;
    for(const line of items)subtotal+=Number(byId.get(line.menu_item_id).price_ks)*line.quantity;
    if(!Number.isSafeInteger(subtotal)||discount>subtotal)throw err(422,'Invalid order totals');
    await c.query('DELETE FROM order_items WHERE tenant_id=$1 AND order_id=$2',[tenantId,orderId]);
    for(const line of items){const item=byId.get(line.menu_item_id);await c.query(
      'INSERT INTO order_items(tenant_id,order_id,menu_item_id,name_snapshot,unit_price_ks,quantity) VALUES($1,$2,$3,$4,$5,$6)',
      [tenantId,orderId,item.id,item.name,item.price_ks,line.quantity]);}
    const total=subtotal-discount;
    await c.query('UPDATE orders SET subtotal_ks=$3,discount_ks=$4,total_ks=$5,updated_at=now() WHERE tenant_id=$1 AND id=$2',[tenantId,orderId,subtotal,discount,total]);
    return {subtotal_ks:subtotal,discount_ks:discount,total_ks:total};
  }
  app.get(base + '/orders/open',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`SELECT o.id,o.order_number,o.order_type,o.dining_table_id,t.label AS table_label,o.waiter_id,o.status,o.notes,o.subtotal_ks,o.discount_ks,o.total_ks,o.created_at,o.updated_at,
      COALESCE(json_agg(json_build_object('menu_item_id',i.menu_item_id,'name',i.name_snapshot,'unit_price_ks',i.unit_price_ks,'quantity',i.quantity)) FILTER(WHERE i.id IS NOT NULL),'[]') AS items
      FROM orders o LEFT JOIN dining_tables t ON t.tenant_id=o.tenant_id AND t.id=o.dining_table_id
      LEFT JOIN order_items i ON i.tenant_id=o.tenant_id AND i.order_id=o.id
      WHERE o.tenant_id=$1 AND o.status IN ('open','held') GROUP BY o.tenant_id,o.id,t.label ORDER BY o.created_at`,[req.tenantId])).rows);
    res.json(rows);
  }));
  app.post(base + '/orders/open',actor,tenantGuard,requireRoles('restaurant_admin','manager','cashier','waiter'),asyncH(async(req,res)=>{
    const b=parse(z.object({idempotency_key:uuid,order_type:z.enum(['dine_in','takeaway']),dining_table_id:uuid.nullable().default(null),waiter_id:uuid.nullable().default(null),notes:z.string().max(1000).default(''),discount_ks:money.default(0),items:lineSchema}).strict().refine(x=>(x.order_type==='dine_in')===!!x.dining_table_id,{message:'Dine-in requires a table; takeaway must not have one'}),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':'+b.idempotency_key]);
      const old=await c.query('SELECT id,order_number,status,total_ks FROM orders WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
      if(old.rowCount)return {...old.rows[0],duplicate:true};
      if(b.dining_table_id){const t=await c.query('SELECT id FROM dining_tables WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR UPDATE',[req.tenantId,b.dining_table_id]);if(!t.rowCount)throw err(422,'Invalid or inactive table');}
      if(b.waiter_id){const w=await c.query("SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND active=true AND role='waiter'",[req.tenantId,b.waiter_id]);if(!w.rowCount)throw err(422,'Waiter is not an active tenant member');}
      const row=(await c.query(`INSERT INTO orders(tenant_id,idempotency_key,created_by,dining_table_id,order_type,status,subtotal_ks,discount_ks,total_ks,waiter_id,notes)
        VALUES($1,$2,$3,$4,$5,'open',0,0,0,$6,$7) RETURNING id,order_number,status`,
        [req.tenantId,b.idempotency_key,req.actor.id,b.dining_table_id,b.order_type,b.waiter_id,b.notes])).rows[0];
      const totals=await replaceLines(c,req.tenantId,row.id,b.items,b.discount_ks);
      if(b.dining_table_id)await c.query("UPDATE dining_tables SET table_status='occupied' WHERE tenant_id=$1 AND id=$2",[req.tenantId,b.dining_table_id]);
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.opened',row.id,JSON.stringify({order_number:row.order_number})]);
      return {...row,...totals,duplicate:false};
    });
    res.status(result.duplicate?200:201).json(result);
  }));
  app.patch(base + '/orders/:id/open',actor,tenantGuard,requireRoles('restaurant_admin','manager','cashier','waiter'),asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({items:lineSchema.optional(),discount_ks:money.optional(),notes:z.string().max(1000).optional(),waiter_id:uuid.nullable().optional()}).strict().refine(x=>Object.keys(x).length>0),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const o=(await c.query("SELECT * FROM orders WHERE tenant_id=$1 AND id=$2 AND status IN ('open','held') FOR UPDATE",[req.tenantId,id])).rows[0];if(!o)throw err(404,'Open order not found');
      let totals={subtotal_ks:Number(o.subtotal_ks),discount_ks:Number(o.discount_ks),total_ks:Number(o.total_ks)};
      if(b.items){
        const sent=await c.query('SELECT 1 FROM kitchen_ticket_items ti JOIN order_items oi ON oi.tenant_id=ti.tenant_id AND oi.id=ti.order_item_id WHERE oi.tenant_id=$1 AND oi.order_id=$2 LIMIT 1',[req.tenantId,id]);
        if(sent.rowCount)throw err(409,'Items already sent to kitchen cannot be replaced. Add a separate change order in the next release.');
        totals=await replaceLines(c,req.tenantId,id,b.items,b.discount_ks??Number(o.discount_ks));
      }
      else if(b.discount_ks!==undefined){if(b.discount_ks>Number(o.subtotal_ks))throw err(422,'Discount exceeds subtotal');totals.discount_ks=b.discount_ks;totals.total_ks=Number(o.subtotal_ks)-b.discount_ks;await c.query('UPDATE orders SET discount_ks=$3,total_ks=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2',[req.tenantId,id,b.discount_ks,totals.total_ks]);}
      if(Object.hasOwn(b,'waiter_id')&&b.waiter_id){const w=await c.query("SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND active=true AND role='waiter'",[req.tenantId,b.waiter_id]);if(!w.rowCount)throw err(422,'Waiter is not an active tenant member');}
      const row=(await c.query('UPDATE orders SET notes=COALESCE($3,notes),waiter_id=CASE WHEN $4::boolean THEN $5::uuid ELSE waiter_id END,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id,status,waiter_id,notes',[req.tenantId,id,b.notes??null,Object.hasOwn(b,'waiter_id'),b.waiter_id??null])).rows[0];
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.updated',id,JSON.stringify({changed_fields:Object.keys(b)})]);
      return {...row,...totals};
    });res.json(result);
  }));
  for(const [action,next] of [['hold','held'],['resume','open']])app.post(base+'/orders/:id/'+action,actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);const row=await tx(req.tenantId, req.actor.id, async c=>{
      const r=(await c.query("UPDATE orders SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status=$4 RETURNING id,order_number,status,dining_table_id,total_ks",[req.tenantId,id,next,action==='hold'?'open':'held'])).rows[0];
      if(!r)throw err(409,'Order cannot change to '+next);
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.'+action,id,'{}']);
      return r;
    });res.json(row);
  }));
  app.post(base+'/orders/:id/checkout',actor,tenantGuard,requireRoles('restaurant_admin','manager','cashier'),asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id),b=parse(z.object({received_ks:money}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':checkout:'+id]);
      const order=(await c.query('SELECT id,order_number,status,total_ks,dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,id])).rows[0];
      if(!order)throw err(404,'Order not found');
      const splitBills=await c.query('SELECT id FROM order_bills WHERE tenant_id=$1 AND order_id=$2 LIMIT 1',[req.tenantId,id]);
      if(!canUseLegacyCheckout(splitBills.rowCount))throw err(409,'This order uses split bills; collect payment against an individual bill');
      if(order.status==='paid'){
        const payment=(await c.query('SELECT amount_ks,received_ks FROM payments WHERE tenant_id=$1 AND order_id=$2',[req.tenantId,id])).rows[0];
        if(payment)return {id:order.id,order_number:order.order_number,status:order.status,total_ks:order.total_ks,change_ks:Number(payment.received_ks)-Number(payment.amount_ks),duplicate:true};
      }
      if(!['open','held'].includes(order.status))throw err(409,'Order is not payable');
      if(b.received_ks<Number(order.total_ks))throw err(422,'Cash received is less than the order total');
      const shiftId=await requireOpenCashShiftId(c,req.tenantId,req.actor.id);
      await c.query("INSERT INTO payments(tenant_id,order_id,method,amount_ks,received_ks,status,confirmed_by,confirmed_at,shift_id) VALUES($1,$2,'cash',$3,$4,'confirmed',$5,now(),$6)",[req.tenantId,id,order.total_ks,b.received_ks,req.actor.id,shiftId]);
      await c.query("UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2",[req.tenantId,id]);
      if(order.dining_table_id)await c.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2",[req.tenantId,order.dining_table_id]);
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.open_order_checkout',id,JSON.stringify({total_ks:Number(order.total_ks)})]);
      return {id:order.id,order_number:order.order_number,status:'paid',total_ks:order.total_ks,change_ks:b.received_ks-Number(order.total_ks),duplicate:false};
    });res.json(result);
  }));
  app.post(base+'/orders/:id/transfer-table',actor,tenantGuard,requireRoles('restaurant_admin','manager','cashier','waiter'),asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id),b=parse(z.object({dining_table_id:uuid}).strict(),req.body);
    const row=await tx(req.tenantId, req.actor.id, async c=>{
      const order=(await c.query("SELECT dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 AND status IN ('open','held') FOR UPDATE",[req.tenantId,id])).rows[0];if(!order)throw err(404,'Open order not found');
      const table=(await c.query('SELECT id FROM dining_tables WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR UPDATE',[req.tenantId,b.dining_table_id])).rows[0];if(!table)throw err(422,'Invalid target table');
      const conflict=await c.query("SELECT 1 FROM orders WHERE tenant_id=$1 AND dining_table_id=$2 AND id<>$3 AND status IN ('open','held')",[req.tenantId,b.dining_table_id,id]);if(conflict.rowCount)throw err(409,'Target table already has an open order');
      await c.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2",[req.tenantId,order.dining_table_id]);
      const updated=(await c.query('UPDATE orders SET dining_table_id=$3,order_type=\'dine_in\',updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id,dining_table_id,status',[req.tenantId,id,b.dining_table_id])).rows[0];
      await c.query("UPDATE dining_tables SET table_status='occupied' WHERE tenant_id=$1 AND id=$2",[req.tenantId,b.dining_table_id]);
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.table_transferred',id,JSON.stringify({from:order.dining_table_id,to:b.dining_table_id})]);return updated;
    });res.json(row);
  }));
}
