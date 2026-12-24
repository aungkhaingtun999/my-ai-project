import { requireOpenCashShiftId } from './cash-drawer-routes.js';
// DineCloud split-bill ledger API. Original order items remain canonical.
import { buildSplitBillPlan } from './public/split-bill-core.js';

export function registerSplitBillRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base } = deps;
  const roles = requireRoles('restaurant_admin','manager','cashier');

  app.get(base + '/orders/:id/bill-source', actor, tenantGuard, roles, asyncH(async(req,res)=>{
    const orderId=parse(uuid,req.params.id);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const order=(await c.query(`SELECT id,order_number,status,subtotal_ks,discount_ks,total_ks FROM orders
        WHERE tenant_id=$1 AND id=$2`,[req.tenantId,orderId])).rows[0];
      if(!order)throw err(404,'Order not found');
      const items=(await c.query(`SELECT id::text AS id,name_snapshot,quantity,unit_price_ks
        FROM order_items WHERE tenant_id=$1 AND order_id=$2 ORDER BY id`,[req.tenantId,orderId])).rows;
      return {order,items};
    });
    res.json(result);
  }));

  app.get(base + '/orders/:id/bills', actor, tenantGuard, roles, asyncH(async(req,res)=>{
    const orderId=parse(uuid,req.params.id);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const order=(await c.query('SELECT id,order_number,status,total_ks FROM orders WHERE tenant_id=$1 AND id=$2',[req.tenantId,orderId])).rows[0];
      if(!order)throw err(404,'Order not found');
      const bills=(await c.query(`SELECT id,bill_number,label,status,subtotal_ks,discount_ks,total_ks,created_at,paid_at
        FROM order_bills WHERE tenant_id=$1 AND order_id=$2 ORDER BY bill_number`,[req.tenantId,orderId])).rows;
      const items=(await c.query(`SELECT bi.id,bi.bill_id,bi.order_item_id,bi.quantity,bi.unit_price_ks,bi.subtotal_ks,bi.discount_ks,bi.total_ks,oi.name_snapshot
        FROM order_bill_items bi JOIN order_items oi ON oi.tenant_id=bi.tenant_id AND oi.id=bi.order_item_id
        WHERE bi.tenant_id=$1 AND bi.order_id=$2 ORDER BY bi.created_at,bi.id`,[req.tenantId,orderId])).rows;
      const payments=(await c.query(`SELECT id,bill_id,method,amount_ks,received_ks,status,reference,created_at,confirmed_at
        FROM payments WHERE tenant_id=$1 AND order_id=$2 ORDER BY created_at,id`,[req.tenantId,orderId])).rows;
      return {order,bills:bills.map(b=>({...b,items:items.filter(i=>i.bill_id===b.id),payments:payments.filter(p=>p.bill_id===b.id)}))};
    });
    res.json(result);
  }));

  app.post(base + '/orders/:id/bills', actor, tenantGuard, roles, asyncH(async(req,res)=>{
    const orderId=parse(uuid,req.params.id);
    const body=parse(z.object({
      bills:z.array(z.object({label:z.string().trim().min(1).max(80),allocations:z.array(z.object({
        order_item_id:uuid,quantity:z.number().int().min(1).max(1000)
      }).strict()).min(1)}).strict()).min(2).max(100)
    }).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const order=(await c.query(`SELECT id,total_ks,discount_ks,status,dining_table_id FROM orders
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[req.tenantId,orderId])).rows[0];
      if(!order)throw err(404,'Order not found');
      if(!['open','held'].includes(order.status))throw err(409,'Only open or held orders can be split');
      const existing=(await c.query('SELECT id FROM order_bills WHERE tenant_id=$1 AND order_id=$2',[req.tenantId,orderId])).rowCount;
      if(existing)throw err(409,'Order already has split bills');
      const payments=(await c.query('SELECT id FROM payments WHERE tenant_id=$1 AND order_id=$2',[req.tenantId,orderId])).rowCount;
      if(payments)throw err(409,'An order cannot be split after payment has started');
      const sourceRows=(await c.query(`SELECT id::text AS id,quantity,unit_price_ks FROM order_items
        WHERE tenant_id=$1 AND order_id=$2 ORDER BY id FOR UPDATE`,[req.tenantId,orderId])).rows;
      const source=sourceRows.map(item=>({...item,quantity:Number(item.quantity),unit_price_ks:Number(item.unit_price_ks)}));
      if(source.some(item=>!Number.isSafeInteger(item.quantity)||!Number.isSafeInteger(item.unit_price_ks)))throw err(422,'Order item amount exceeds supported safe integer range');
      const plan=buildSplitBillPlan(source,body.bills,Number(order.discount_ks));
      const created=[];
      for(let i=0;i<plan.length;i++){
        const bill=plan[i];
        const row=(await c.query(`INSERT INTO order_bills(tenant_id,order_id,bill_number,label,subtotal_ks,discount_ks,total_ks,created_by,status,paid_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $7::bigint=0 THEN 'paid' ELSE 'open' END,CASE WHEN $7::bigint=0 THEN now() ELSE NULL END)
          RETURNING id,bill_number,label,status,subtotal_ks,discount_ks,total_ks,paid_at`,
          [req.tenantId,orderId,i+1,bill.label,bill.subtotal_ks,bill.discount_ks,bill.total_ks,req.actor.id])).rows[0];
        for(const item of bill.allocations){
          await c.query(`INSERT INTO order_bill_items(tenant_id,bill_id,order_id,order_item_id,quantity,unit_price_ks,subtotal_ks,discount_ks,total_ks)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [req.tenantId,row.id,orderId,item.order_item_id,item.quantity,item.unit_price_ks,item.subtotal_ks,item.discount_ks,item.total_ks]);
        }
        created.push(row);
      }
      if(Number(order.total_ks)===0){
        await c.query(`UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.tenantId,orderId]);
        if(order.dining_table_id)await c.query(`UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2`,[req.tenantId,order.dining_table_id]);
      }
      await c.query(`INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details)
        VALUES($1,$2,'order.split_bills_created',$3,$4)`,
        [req.tenantId,req.actor.id,orderId,JSON.stringify({bill_count:created.length,total_ks:created.reduce((s,b)=>s+Number(b.total_ks),0)})]);
      return created;
    });
    res.status(201).json({bills:result});
  }));

  app.post(base + '/bills/:billId/payments', actor, tenantGuard, roles, asyncH(async(req,res)=>{
    const billId=parse(uuid,req.params.billId);
    const body=parse(z.object({idempotency_key:uuid,method:z.enum(['cash','kpay','wave_money','card','bank_transfer']),
      amount_ks:money.min(1),received_ks:money,reference:z.string().trim().max(160).default('')}).strict().superRefine((v,ctx)=>{
        if(v.method==='cash'&&v.received_ks<v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Cash received must cover this payment'});
        if(v.method!=='cash'&&v.received_ks!==v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Non-cash received amount must equal payment amount'});
        if(v.method!=='cash'&&!v.reference)ctx.addIssue({code:'custom',path:['reference'],message:'Reference is required'});
      }),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':bill-payment:'+body.idempotency_key]);
      const duplicate=(await c.query(`SELECT id,bill_id,order_id,method,amount_ks,received_ks,status,reference
        FROM payments WHERE tenant_id=$1 AND idempotency_key=$2`,[req.tenantId,body.idempotency_key])).rows[0];
      if(duplicate){if(duplicate.bill_id!==billId)throw err(409,'Idempotency key already used');return {payment:duplicate,duplicate:true};}
      const ref=(await c.query('SELECT order_id FROM order_bills WHERE tenant_id=$1 AND id=$2',[req.tenantId,billId])).rows[0];
      if(!ref)throw err(404,'Bill not found');
      const order=(await c.query(`SELECT id,total_ks,status,dining_table_id FROM orders
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[req.tenantId,ref.order_id])).rows[0];
      if(!order||!['open','held'].includes(order.status))throw err(409,'Order is not payable');
      const bill=(await c.query(`SELECT id,total_ks,status FROM order_bills
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[req.tenantId,billId])).rows[0];
      if(!bill||bill.status!=='open')throw err(409,'Bill is not open');
      const sums=(await c.query(`SELECT
        COALESCE(SUM(amount_ks) FILTER(WHERE status='confirmed'),0)::bigint AS paid,
        COALESCE(SUM(amount_ks) FILTER(WHERE status='pending'),0)::bigint AS pending
        FROM payments WHERE tenant_id=$1 AND bill_id=$2`,[req.tenantId,billId])).rows[0];
      const available=Number(bill.total_ks)-Number(sums.paid)-Number(sums.pending);
      if(body.amount_ks>available)throw err(422,'Payment exceeds bill remaining balance');
      const status=body.method==='cash'?'confirmed':'pending';
      const shiftId=status==='confirmed'&&body.method==='cash'?await requireOpenCashShiftId(c,req.tenantId,req.actor.id):null;
      const payment=(await c.query(`INSERT INTO payments(tenant_id,order_id,bill_id,method,amount_ks,received_ks,status,idempotency_key,reference,confirmed_by,confirmed_at,shift_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $7='confirmed' THEN now() ELSE NULL END,$11)
        RETURNING id,bill_id,order_id,method,amount_ks,received_ks,status,reference,shift_id,created_at,confirmed_at`,
        [req.tenantId,order.id,billId,body.method,body.amount_ks,body.received_ks,status,body.idempotency_key,body.reference,status==='confirmed'?req.actor.id:null,shiftId])).rows[0];
      const totals=await c.query(`SELECT
        COALESCE(SUM(amount_ks) FILTER(WHERE status='confirmed'),0)::bigint AS paid,
        COALESCE(SUM(amount_ks) FILTER(WHERE status='pending'),0)::bigint AS pending
        FROM payments WHERE tenant_id=$1 AND bill_id=$2`,[req.tenantId,billId]);
      if(Number(totals.rows[0].paid)===Number(bill.total_ks)){
        await c.query(`UPDATE order_bills SET status='paid',paid_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.tenantId,billId]);
      }
      const orderPaid=(await c.query(`SELECT COALESCE(SUM(amount_ks),0)::bigint AS paid FROM payments
        WHERE tenant_id=$1 AND order_id=$2 AND status='confirmed'`,[req.tenantId,order.id])).rows[0];
      if(Number(orderPaid.paid)===Number(order.total_ks)){
        await c.query(`UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.tenantId,order.id]);
        if(order.dining_table_id)await c.query(`UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2`,[req.tenantId,order.dining_table_id]);
      }
      await c.query(`INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details)
        VALUES($1,$2,'bill.payment_created',$3,$4)`,
        [req.tenantId,req.actor.id,billId,JSON.stringify({payment_id:payment.id,amount_ks:body.amount_ks,status})]);
      return {payment,duplicate:false,bill:{id:billId,paid_ks:totals.rows[0].paid,pending_ks:totals.rows[0].pending,due_ks:Number(bill.total_ks)-Number(totals.rows[0].paid)}};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.post(base + '/bill-payments/:paymentId/confirm',actor,tenantGuard,requireRoles('restaurant_admin','manager'),asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const body=parse(z.object({reference:z.string().trim().max(160).optional()}).strict(),req.body??{});
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const ref=(await c.query('SELECT order_id,bill_id FROM payments WHERE tenant_id=$1 AND id=$2',[req.tenantId,paymentId])).rows[0];
      if(!ref||!ref.bill_id)throw err(404,'Bill payment not found');
      const order=(await c.query('SELECT id,total_ks,status,dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,ref.order_id])).rows[0];
      const bill=(await c.query('SELECT id,total_ks,status FROM order_bills WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,ref.bill_id])).rows[0];
      const payment=(await c.query('SELECT * FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,paymentId])).rows[0];
      if(!order||!bill||!payment)throw err(404,'Bill payment not found');
      if(payment.status==='confirmed')return {payment,duplicate:true};
      if(payment.status!=='pending'||bill.status!=='open'||!['open','held'].includes(order.status))throw err(409,'Bill payment cannot be confirmed');
      const reserved=(await c.query(`SELECT COALESCE(SUM(amount_ks),0)::bigint AS amount FROM payments
        WHERE tenant_id=$1 AND bill_id=$2 AND status='confirmed'`,[req.tenantId,bill.id])).rows[0];
      if(Number(reserved.amount)+Number(payment.amount_ks)>Number(bill.total_ks))throw err(409,'Confirmation would overpay bill');
      const updated=(await c.query(`UPDATE payments SET status='confirmed',confirmed_by=$3,confirmed_at=now(),
        reference=CASE WHEN $4::text IS NULL OR $4='' THEN reference ELSE $4 END,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING id,bill_id,order_id,method,amount_ks,received_ks,status,reference,confirmed_at`,
        [req.tenantId,paymentId,req.actor.id,body.reference??null])).rows[0];
      const billPaid=(await c.query(`SELECT COALESCE(SUM(amount_ks),0)::bigint AS paid FROM payments
        WHERE tenant_id=$1 AND bill_id=$2 AND status='confirmed'`,[req.tenantId,bill.id])).rows[0];
      if(Number(billPaid.paid)===Number(bill.total_ks))await c.query(`UPDATE order_bills SET status='paid',paid_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.tenantId,bill.id]);
      const orderPaid=(await c.query(`SELECT COALESCE(SUM(amount_ks),0)::bigint AS paid FROM payments
        WHERE tenant_id=$1 AND order_id=$2 AND status='confirmed'`,[req.tenantId,order.id])).rows[0];
      if(Number(orderPaid.paid)===Number(order.total_ks)){
        await c.query(`UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.tenantId,order.id]);
        if(order.dining_table_id)await c.query(`UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2`,[req.tenantId,order.dining_table_id]);
      }
      await c.query(`INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details)
        VALUES($1,$2,'bill.payment_confirmed',$3,$4)`,
        [req.tenantId,req.actor.id,bill.id,JSON.stringify({payment_id:paymentId,amount_ks:payment.amount_ks})]);
      return {payment:updated,duplicate:false,bill:{id:bill.id,paid_ks:billPaid.paid}};
    });
    res.json(result);
  }));
}
