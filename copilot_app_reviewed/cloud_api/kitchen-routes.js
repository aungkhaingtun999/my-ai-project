// DineCloud Batch 2: kitchen ticket lifecycle and tenant-scoped KDS.
export function registerKitchenRoutes(app,deps){
 const {actor,tenantGuard,requireRoles,asyncH,parse,z,uuid,tx,err,base}=deps;
 const staff=requireRoles('restaurant_admin','manager','cashier','waiter');
 const kitchen=requireRoles('restaurant_admin','manager','cashier','waiter');
 app.get(base+'/kitchen/stations',actor,tenantGuard,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query('SELECT id,name,sort_order,is_active FROM kitchen_stations WHERE tenant_id=$1 ORDER BY sort_order,name',[req.tenantId])).rows);res.json(rows);
 }));
 app.post(base+'/kitchen/stations',actor,tenantGuard,requireRoles('restaurant_admin','manager'),asyncH(async(req,res)=>{
  const b=parse(z.object({name:z.string().trim().min(1).max(80),sort_order:z.number().int().min(-10000).max(10000).default(0)}).strict(),req.body);
  const row=await tx(req.tenantId, req.actor.id, async c=>(await c.query('INSERT INTO kitchen_stations(tenant_id,name,sort_order) VALUES($1,$2,$3) RETURNING id,name,sort_order,is_active',[req.tenantId,b.name,b.sort_order])).rows[0]);res.status(201).json(row);
 }));
 app.get(base+'/kitchen/board',actor,tenantGuard,staff,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`SELECT ti.id AS ticket_item_id,ti.item_name,ti.quantity,ti.notes,ti.status AS item_status,ti.queued_at,ti.started_at,ti.ready_at,
    t.id AS ticket_id,t.ticket_number,t.status AS ticket_status,t.sent_at,o.id AS order_id,o.order_number,o.order_type,dt.label AS table_label,
    ks.id AS station_id,ks.name AS station_name
    FROM kitchen_ticket_items ti JOIN kitchen_tickets t ON t.tenant_id=ti.tenant_id AND t.id=ti.ticket_id
    JOIN orders o ON o.tenant_id=t.tenant_id AND o.id=t.order_id
    LEFT JOIN dining_tables dt ON dt.tenant_id=o.tenant_id AND dt.id=o.dining_table_id
    LEFT JOIN kitchen_stations ks ON ks.tenant_id=ti.tenant_id AND ks.id=ti.station_id
    WHERE ti.tenant_id=$1 AND ti.status IN ('queued','preparing','ready')
    ORDER BY CASE ti.status WHEN 'queued' THEN 0 WHEN 'preparing' THEN 1 ELSE 2 END,ti.queued_at,t.ticket_number`,[req.tenantId])).rows);res.json(rows);
 }));
 app.post(base+'/orders/:id/send-kitchen',actor,tenantGuard,requireRoles('restaurant_admin','manager','cashier','waiter'),asyncH(async(req,res)=>{
  const id=parse(uuid,req.params.id),b=parse(z.object({station_id:uuid.nullable().optional(),notes:z.string().max(500).default('')}).strict(),req.body);
  const result=await tx(req.tenantId, req.actor.id, async c=>{
   const o=(await c.query("SELECT id,order_number,status FROM orders WHERE tenant_id=$1 AND id=$2 AND status IN ('open','held') FOR UPDATE",[req.tenantId,id])).rows[0];if(!o)throw err(409,'Only an open order can be sent to kitchen');
   if(b.station_id){const st=await c.query('SELECT id FROM kitchen_stations WHERE tenant_id=$1 AND id=$2 AND is_active=true',[req.tenantId,b.station_id]);if(!st.rowCount)throw err(422,'Invalid kitchen station');}
   const items=(await c.query(`SELECT oi.id,oi.name_snapshot,oi.quantity FROM order_items oi
     LEFT JOIN kitchen_ticket_items ti ON ti.tenant_id=oi.tenant_id AND ti.order_item_id=oi.id
     WHERE oi.tenant_id=$1 AND oi.order_id=$2 AND ti.id IS NULL ORDER BY oi.id FOR UPDATE OF oi`,[req.tenantId,id])).rows;
   if(!items.length){const existing=(await c.query('SELECT id,ticket_number,status FROM kitchen_tickets WHERE tenant_id=$1 AND order_id=$2 ORDER BY sent_at DESC LIMIT 1',[req.tenantId,id])).rows[0];if(existing)return {...existing,added_items:0,duplicate:true};throw err(422,'Order has no items');}
   let ticket=(await c.query("SELECT id,ticket_number,status FROM kitchen_tickets WHERE tenant_id=$1 AND order_id=$2 AND status IN ('queued','preparing') ORDER BY sent_at DESC LIMIT 1 FOR UPDATE",[req.tenantId,id])).rows[0];
   if(!ticket)ticket=(await c.query("INSERT INTO kitchen_tickets(tenant_id,order_id) VALUES($1,$2) RETURNING id,ticket_number,status",[req.tenantId,id])).rows[0];
   for(const item of items)await c.query('INSERT INTO kitchen_ticket_items(tenant_id,ticket_id,order_item_id,station_id,item_name,quantity,notes) VALUES($1,$2,$3,$4,$5,$6,$7)',[req.tenantId,ticket.id,item.id,b.station_id??null,item.name_snapshot,item.quantity,b.notes]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'order.sent_to_kitchen',id,JSON.stringify({ticket_id:ticket.id,item_count:items.length})]);
   return {...ticket,added_items:items.length,duplicate:false};
  });res.status(result.duplicate?200:201).json(result);
 }));
 app.patch(base+'/kitchen/items/:id/status',actor,tenantGuard,kitchen,asyncH(async(req,res)=>{
  const id=parse(uuid,req.params.id),b=parse(z.object({status:z.enum(['queued','preparing','ready','served','cancelled'])}).strict(),req.body);
  const row=await tx(req.tenantId, req.actor.id, async c=>{
   const old=(await c.query('SELECT id,ticket_id,status FROM kitchen_ticket_items WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,id])).rows[0];if(!old)throw err(404,'Kitchen item not found');
   const allowed={queued:['preparing','cancelled'],preparing:['ready','cancelled'],ready:['served','preparing'],served:[],cancelled:[]};
   if(old.status!==b.status&&!allowed[old.status].includes(b.status))throw err(409,'Invalid kitchen status transition');
   const stamp=b.status==='preparing'?'started_at':b.status==='ready'?'ready_at':b.status==='served'?'served_at':null;
   const updated=(await c.query('UPDATE kitchen_ticket_items SET status=$3,started_at=CASE WHEN $3=\'preparing\' THEN COALESCE(started_at,now()) ELSE started_at END,ready_at=CASE WHEN $3=\'ready\' THEN now() ELSE ready_at END,served_at=CASE WHEN $3=\'served\' THEN now() ELSE served_at END WHERE tenant_id=$1 AND id=$2 RETURNING id,ticket_id,status',[req.tenantId,id,b.status])).rows[0];
   const counts=(await c.query("SELECT COUNT(*) FILTER(WHERE status IN ('queued','preparing','ready'))::int AS active,COUNT(*) FILTER(WHERE status='ready')::int AS ready,COUNT(*) FILTER(WHERE status='served')::int AS served,COUNT(*) FILTER(WHERE status='cancelled')::int AS cancelled FROM kitchen_ticket_items WHERE tenant_id=$1 AND ticket_id=$2",[req.tenantId,old.ticket_id])).rows[0];
   const ticketStatus=Number(counts.active)===0?(Number(counts.cancelled)>0&&Number(counts.served)===0?'cancelled':'served'):Number(counts.ready)===Number(counts.active)?'ready':Number(counts.ready)+Number(counts.served)>0?'preparing':(await c.query("SELECT COUNT(*)::int AS n FROM kitchen_ticket_items WHERE tenant_id=$1 AND ticket_id=$2 AND status='preparing'",[req.tenantId,old.ticket_id])).rows[0].n>0?'preparing':'queued';
   await c.query('UPDATE kitchen_tickets SET status=$3,started_at=CASE WHEN $3 IN (\'preparing\',\'ready\',\'served\') THEN COALESCE(started_at,now()) ELSE started_at END,ready_at=CASE WHEN $3=\'ready\' THEN COALESCE(ready_at,now()) ELSE ready_at END,served_at=CASE WHEN $3=\'served\' THEN now() ELSE served_at END WHERE tenant_id=$1 AND id=$2',[req.tenantId,old.ticket_id,ticketStatus]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'kitchen.item_status_changed',id,JSON.stringify({from:old.status,to:b.status})]);return updated;
  });res.json(row);
 }));
}
