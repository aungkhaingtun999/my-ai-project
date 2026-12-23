import { createHash } from 'node:crypto';

// Inventory Batch 1: ingredient master, recipe BOM, lot receipts and FEFO consumption.
export function registerInventoryRoutes(app,deps){
 const {actor,tenantGuard,requireRoles,asyncH,parse,z,uuid,tx,err,base}=deps;
 const managers=requireRoles('restaurant_admin','manager');
 const qty=z.number().finite().positive().max(1000000000);
 const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const round3=value=>Math.round((value+Number.EPSILON)*1000)/1000;
 const unitInfo={g:{dimension:'mass',factor:1},kg:{dimension:'mass',factor:1000},ml:{dimension:'volume',factor:1},l:{dimension:'volume',factor:1000},pcs:{dimension:'count',factor:1}};
 const toBase=(quantity,inputUnit,baseUnit)=>{const input=unitInfo[inputUnit],base=unitInfo[baseUnit];if(!input||!base||input.dimension!==base.dimension)throw err(422,'Input unit is incompatible with ingredient base unit');return round3(quantity*input.factor/base.factor);};
 const suppliers=requireRoles('restaurant_admin','manager');

 app.get(base+'/inventory/suppliers',actor,tenantGuard,suppliers,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId,req.actor.id,async c=>(await c.query(
   'SELECT id,name,phone,notes,is_active,created_at FROM inventory_suppliers WHERE tenant_id=$1 ORDER BY name',[req.tenantId])).rows);
  res.json(rows);
 }));
 app.post(base+'/inventory/suppliers',actor,tenantGuard,suppliers,asyncH(async(req,res)=>{
  const b=parse(z.object({name:z.string().trim().min(1).max(160),phone:z.string().trim().max(40).nullable().default(null),notes:z.string().trim().max(1000).nullable().default(null)}).strict(),req.body);
  const row=await tx(req.tenantId,req.actor.id,async c=>(await c.query(
   'INSERT INTO inventory_suppliers(tenant_id,name,phone,notes) VALUES($1,$2,$3,$4) RETURNING id,name,phone,notes,is_active,created_at',
   [req.tenantId,b.name,b.phone,b.notes])).rows[0]);
  res.status(201).json(row);
 }));
 app.get(base+'/inventory/ingredients',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId,req.actor.id,async c=>(await c.query(
   'SELECT id,name,base_unit,is_active,created_at FROM inventory_ingredients WHERE tenant_id=$1 ORDER BY name',[req.tenantId])).rows);
  res.json(rows);
 }));
 app.post(base+'/inventory/ingredients',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const b=parse(z.object({name:z.string().trim().min(1).max(160),base_unit:z.enum(['g','kg','ml','l','pcs'])}).strict(),req.body);
  const row=await tx(req.tenantId,req.actor.id,async c=>(await c.query(
   'INSERT INTO inventory_ingredients(tenant_id,name,base_unit) VALUES($1,$2,$3) RETURNING id,name,base_unit,is_active',
   [req.tenantId,b.name,b.base_unit])).rows[0]);
  res.status(201).json(row);
 }));
 app.post(base+'/inventory/recipes',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const b=parse(z.object({menu_item_id:uuid,yield_quantity:qty.default(1),lines:z.array(z.object({ingredient_id:uuid,quantity_per_yield:qty}).strict()).min(1).max(100)}).strict(),req.body);
  if(new Set(b.lines.map(x=>x.ingredient_id)).size!==b.lines.length)throw err(422,'Duplicate ingredient in recipe');
  const result=await tx(req.tenantId,req.actor.id,async c=>{
   const menu=await c.query('SELECT id FROM menu_items WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR SHARE',[req.tenantId,b.menu_item_id]);
   if(!menu.rowCount)throw err(422,'Menu item is unavailable');
   const ingredients=await c.query('SELECT id FROM inventory_ingredients WHERE tenant_id=$1 AND is_active=true AND id=ANY($2::uuid[]) FOR SHARE',[req.tenantId,b.lines.map(x=>x.ingredient_id)]);
   if(ingredients.rowCount!==b.lines.length)throw err(422,'One or more ingredients are unavailable');
   const recipe=(await c.query('INSERT INTO inventory_recipes(tenant_id,menu_item_id,yield_quantity) VALUES($1,$2,$3) RETURNING id,menu_item_id,yield_quantity,is_active',
    [req.tenantId,b.menu_item_id,b.yield_quantity])).rows[0];
   for(const line of b.lines)await c.query('INSERT INTO inventory_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity_per_yield) VALUES($1,$2,$3,$4)',
    [req.tenantId,recipe.id,line.ingredient_id,line.quantity_per_yield]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
    [req.tenantId,req.actor.id,'inventory.recipe_created',recipe.id,JSON.stringify({menu_item_id:b.menu_item_id,line_count:b.lines.length})]);
   return {...recipe,lines:b.lines};
  });
  res.status(201).json(result);
 }));
 app.post(base+'/inventory/receipts',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const b=parse(z.object({
   idempotency_key:uuid,ingredient_id:uuid,supplier_id:uuid.nullable().optional().default(null),batch_code:z.string().trim().min(1).max(100),input_unit:z.enum(['g','kg','ml','l','pcs']).optional(),
   expiry_date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
   quantity:qty,unit_cost_ks:z.number().int().min(0).max(1000000000).default(0)
  }).strict(),req.body);
  const fingerprint=hash({operation:'receipt',...b});
  const result=await tx(req.tenantId,req.actor.id,async c=>{
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':inventory:'+b.idempotency_key]);
   const old=await c.query('SELECT request_hash,response_json FROM inventory_operations WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
   if(old.rowCount){
    if(old.rows[0].request_hash!==fingerprint)throw err(409,'Idempotency key reused with different inventory receipt');
    return {...old.rows[0].response_json,duplicate:true};
   }
   const ingredient=(await c.query('SELECT id,base_unit FROM inventory_ingredients WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR SHARE',[req.tenantId,b.ingredient_id])).rows[0];
   if(!ingredient)throw err(404,'Active ingredient not found');
   const inputUnit=b.input_unit||ingredient.base_unit;
   const baseQuantity=toBase(b.quantity,inputUnit,ingredient.base_unit);
   if(b.supplier_id){const supplier=await c.query('SELECT id FROM inventory_suppliers WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR SHARE',[req.tenantId,b.supplier_id]);if(!supplier.rowCount)throw err(404,'Active supplier not found');}
   const batch=(await c.query('INSERT INTO inventory_batches(tenant_id,ingredient_id,supplier_id,batch_code,expiry_date,received_quantity,remaining_quantity,unit_cost_ks,created_by) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8) RETURNING id,ingredient_id,supplier_id,batch_code,expiry_date,received_quantity,remaining_quantity,unit_cost_ks',
    [req.tenantId,b.ingredient_id,b.supplier_id,b.batch_code,b.expiry_date,baseQuantity,b.unit_cost_ks,req.actor.id])).rows[0];
   await c.query("INSERT INTO inventory_movements(tenant_id,ingredient_id,batch_id,movement_type,quantity_delta,idempotency_key,actor_id) VALUES($1,$2,$3,'receipt',$4,$5,$6)",
    [req.tenantId,b.ingredient_id,batch.id,b.quantity,b.idempotency_key,req.actor.id]);
   const response={batch,input_quantity:b.quantity,input_unit:inputUnit,base_quantity:baseQuantity,base_unit:ingredient.base_unit,duplicate:false};
   await c.query("INSERT INTO inventory_operations(tenant_id,idempotency_key,operation_type,request_hash,response_json) VALUES($1,$2,'receipt',$3,$4)",
    [req.tenantId,b.idempotency_key,fingerprint,JSON.stringify(response)]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
    [req.tenantId,req.actor.id,'inventory.batch_received',batch.id,JSON.stringify({ingredient_id:b.ingredient_id,quantity:b.quantity,batch_code:b.batch_code})]);
   return response;
  });
  res.status(result.duplicate?200:201).json(result);
 }));
 app.post(base+'/inventory/consume-recipe',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const b=parse(z.object({idempotency_key:uuid,menu_item_id:uuid,quantity:z.number().int().min(1).max(10000)}).strict(),req.body);
  const fingerprint=hash({operation:'recipe.consume',...b});
  const result=await tx(req.tenantId,req.actor.id,async c=>{
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':inventory:'+b.idempotency_key]);
   const old=await c.query('SELECT request_hash,response_json FROM inventory_operations WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
   if(old.rowCount){
    if(old.rows[0].request_hash!==fingerprint)throw err(409,'Idempotency key reused with different recipe consumption');
    return {...old.rows[0].response_json,duplicate:true};
   }
   const recipe=(await c.query('SELECT id,yield_quantity FROM inventory_recipes WHERE tenant_id=$1 AND menu_item_id=$2 AND is_active=true FOR SHARE',[req.tenantId,b.menu_item_id])).rows[0];
   if(!recipe)throw err(404,'Active recipe not found for menu item');
   const lines=(await c.query('SELECT rl.ingredient_id,rl.quantity_per_yield,i.name,i.base_unit FROM inventory_recipe_lines rl JOIN inventory_ingredients i ON i.tenant_id=rl.tenant_id AND i.id=rl.ingredient_id WHERE rl.tenant_id=$1 AND rl.recipe_id=$2 AND i.is_active=true ORDER BY rl.ingredient_id',[req.tenantId,recipe.id])).rows;
   if(!lines.length)throw err(409,'Recipe has no active ingredient lines');
   const requirements=lines.map(line=>({...line,required:round3(Number(line.quantity_per_yield)*b.quantity/Number(recipe.yield_quantity))}));
   const allocations=[];
   for(const line of requirements){
    let needed=line.required;
    const batches=(await c.query('SELECT id,batch_code,expiry_date,remaining_quantity FROM inventory_batches WHERE tenant_id=$1 AND ingredient_id=$2 AND remaining_quantity>0 AND (expiry_date IS NULL OR expiry_date>=CURRENT_DATE) ORDER BY expiry_date ASC NULLS LAST,received_at ASC,id ASC FOR UPDATE',
     [req.tenantId,line.ingredient_id])).rows;
    const available=batches.reduce((sum,row)=>sum+Number(row.remaining_quantity),0);
    if(available+0.000001<needed)throw err(409,'Insufficient non-expired stock for ingredient: '+line.name);
    for(const batch of batches){
     if(needed<=0.000001)break;
     const take=round3(Math.min(needed,Number(batch.remaining_quantity)));
     if(take<=0)continue;
     allocations.push({ingredient_id:line.ingredient_id,ingredient_name:line.name,unit:line.base_unit,batch_id:batch.id,batch_code:batch.batch_code,expiry_date:batch.expiry_date,quantity:take});
     needed=round3(needed-take);
    }
   }
   for(const a of allocations){
    const changed=await c.query('UPDATE inventory_batches SET remaining_quantity=remaining_quantity-$3 WHERE tenant_id=$1 AND id=$2 AND remaining_quantity >= $3',[req.tenantId,a.batch_id,a.quantity]);
    if(changed.rowCount!==1)throw err(409,'Stock changed during FEFO allocation; retry with a new idempotency key');
    await c.query("INSERT INTO inventory_movements(tenant_id,ingredient_id,batch_id,movement_type,quantity_delta,reference_id,idempotency_key,actor_id) VALUES($1,$2,$3,'consumption',$4,$5,$6,$7)",
     [req.tenantId,a.ingredient_id,a.batch_id,-a.quantity,b.menu_item_id,b.idempotency_key,req.actor.id]);
   }
   const response={menu_item_id:b.menu_item_id,quantity:b.quantity,allocations,duplicate:false};
   await c.query("INSERT INTO inventory_operations(tenant_id,idempotency_key,operation_type,request_hash,response_json) VALUES($1,$2,'recipe.consume',$3,$4)",
    [req.tenantId,b.idempotency_key,fingerprint,JSON.stringify(response)]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
    [req.tenantId,req.actor.id,'inventory.recipe_consumed',recipe.id,JSON.stringify({menu_item_id:b.menu_item_id,quantity:b.quantity,allocation_count:allocations.length})]);
   return response;
  });
  res.status(result.duplicate?200:201).json(result);
 }));
 app.post(base+'/inventory/adjustments',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const b=parse(z.object({idempotency_key:uuid,batch_id:uuid,direction:z.enum(['increase','decrease','wastage']),quantity:qty,input_unit:z.enum(['g','kg','ml','l','pcs']).optional(),reason:z.string().trim().min(3).max(500)}).strict(),req.body);
  const fingerprint=hash({operation:'stock.adjust',...b});
  const result=await tx(req.tenantId,req.actor.id,async c=>{
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':inventory:'+b.idempotency_key]);
   const old=await c.query('SELECT request_hash,response_json FROM inventory_operations WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
   if(old.rowCount){if(old.rows[0].request_hash!==fingerprint)throw err(409,'Idempotency key reused with different stock adjustment');return {...old.rows[0].response_json,duplicate:true};}
   const batch=(await c.query('SELECT b.id,b.ingredient_id,b.batch_code,b.remaining_quantity,i.base_unit FROM inventory_batches b JOIN inventory_ingredients i ON i.tenant_id=b.tenant_id AND i.id=b.ingredient_id WHERE b.tenant_id=$1 AND b.id=$2 FOR UPDATE OF b',[req.tenantId,b.batch_id])).rows[0];
   if(!batch)throw err(404,'Inventory batch not found');
   const inputUnit=b.input_unit||batch.base_unit;
   const baseQuantity=toBase(b.quantity,inputUnit,batch.base_unit);
   const delta=b.direction==='increase'?baseQuantity:-baseQuantity;
   if(delta<0 && Number(batch.remaining_quantity)<baseQuantity)throw err(409,'Adjustment exceeds remaining batch quantity');
   const changed=await c.query('UPDATE inventory_batches SET remaining_quantity=remaining_quantity+$3 WHERE tenant_id=$1 AND id=$2 AND remaining_quantity+$3>=0 RETURNING remaining_quantity',[req.tenantId,b.batch_id,delta]);
   if(changed.rowCount!==1)throw err(409,'Stock balance changed; adjustment rejected');
   const movementType=b.direction==='increase'?'adjustment_in':b.direction==='wastage'?'wastage':'adjustment_out';
   const movement=(await c.query('INSERT INTO inventory_movements(tenant_id,ingredient_id,batch_id,movement_type,quantity_delta,reference_id,idempotency_key,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,ingredient_id,batch_id,movement_type,quantity_delta,created_at',
    [req.tenantId,batch.ingredient_id,b.batch_id,movementType,delta,null,b.idempotency_key,req.actor.id])).rows[0];
   const response={movement,input_quantity:b.quantity,input_unit:inputUnit,base_quantity:baseQuantity,base_unit:batch.base_unit,remaining_quantity:changed.rows[0].remaining_quantity,duplicate:false};
   await c.query("INSERT INTO inventory_operations(tenant_id,idempotency_key,operation_type,request_hash,response_json) VALUES($1,$2,'stock.adjust',$3,$4)",[req.tenantId,b.idempotency_key,fingerprint,JSON.stringify(response)]);
   await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
    [req.tenantId,req.actor.id,'inventory.stock_adjusted',batch.id,JSON.stringify({direction:b.direction,quantity:b.quantity,reason:b.reason,movement_id:movement.id})]);
   return response;
  });
  res.status(result.duplicate?200:201).json(result);
 }));
 app.get(base+'/inventory/stock',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId,req.actor.id,async c=>(await c.query('SELECT i.id AS ingredient_id,i.name,i.base_unit,COALESCE(SUM(b.remaining_quantity) FILTER(WHERE b.expiry_date IS NULL OR b.expiry_date>=CURRENT_DATE),0) AS available_quantity,COALESCE(SUM(b.remaining_quantity) FILTER(WHERE b.expiry_date<CURRENT_DATE),0) AS expired_quantity FROM inventory_ingredients i LEFT JOIN inventory_batches b ON b.tenant_id=i.tenant_id AND b.ingredient_id=i.id WHERE i.tenant_id=$1 GROUP BY i.id,i.name,i.base_unit ORDER BY i.name',[req.tenantId])).rows);
  res.json(rows);
 }));
 app.get(base+'/inventory/movements',actor,tenantGuard,managers,asyncH(async(req,res)=>{
  const rows=await tx(req.tenantId,req.actor.id,async c=>(await c.query('SELECT m.id,m.ingredient_id,i.name AS ingredient_name,m.batch_id,b.batch_code,m.movement_type,m.quantity_delta,m.reference_id,m.created_at FROM inventory_movements m JOIN inventory_ingredients i ON i.tenant_id=m.tenant_id AND i.id=m.ingredient_id JOIN inventory_batches b ON b.tenant_id=m.tenant_id AND b.id=m.batch_id WHERE m.tenant_id=$1 ORDER BY m.created_at DESC,m.id DESC LIMIT 500',[req.tenantId])).rows);
  res.json(rows);
 }));
}
