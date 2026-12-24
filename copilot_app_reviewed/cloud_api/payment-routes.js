import { requireOpenCashShiftId } from './cash-drawer-routes.js';
// DineCloud Batch 3A/3B: multi-tender payment and append-only refund ledger.
export function canRefund(amount, refundable) {
  return Number.isSafeInteger(amount) && amount > 0 &&
    Number.isSafeInteger(refundable) && refundable >= 0 && amount <= refundable;
}

export function registerPaymentRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base } = deps;
  const paymentRoles = requireRoles('restaurant_admin','manager','cashier');
  const managerRoles = requireRoles('restaurant_admin','manager');
  const tender = z.enum(['cash','kpay','wave_money','card','bank_transfer']);

  async function paymentSnapshot(c, tenantId, orderId) {
    const result = await c.query(`SELECT o.id,o.order_number,o.status,o.total_ks,
      COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='confirmed'),0)::bigint AS paid_ks,
      COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='pending'),0)::bigint AS pending_ks,
      GREATEST(o.total_ks-COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='confirmed'),0),0)::bigint AS due_ks,
      GREATEST(o.total_ks-COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status IN ('confirmed','pending')),0),0)::bigint AS available_ks
      FROM orders o LEFT JOIN payments p ON p.tenant_id=o.tenant_id AND p.order_id=o.id
      WHERE o.tenant_id=$1 AND o.id=$2 GROUP BY o.tenant_id,o.id`,[tenantId,orderId]);
    return result.rows[0] || null;
  }

  app.get(base + '/orders/paid', actor, tenantGuard, managerRoles, asyncH(async(req,res)=>{
    const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`SELECT id,order_number,status,total_ks,closed_at,created_at
      FROM orders WHERE tenant_id=$1 AND status IN ('paid','refunded')
      ORDER BY closed_at DESC NULLS LAST,created_at DESC LIMIT 100`,[req.tenantId])).rows);
    res.json(rows);
  }));

  app.get(base + '/orders/:id/payments', actor, tenantGuard, paymentRoles, asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const order=await paymentSnapshot(c,req.tenantId,id);
      if(!order)throw err(404,'Order not found');
      const payments=(await c.query(`SELECT id,bill_id,method,amount_ks,received_ks,status,reference,created_at,confirmed_at
        FROM payments WHERE tenant_id=$1 AND order_id=$2 ORDER BY created_at,id`,[req.tenantId,id])).rows;
      const refunds=(await c.query(`SELECT id,payment_id,bill_id,amount_ks,status,reason,reference,created_at,confirmed_at
        FROM payment_refunds WHERE tenant_id=$1 AND order_id=$2 ORDER BY created_at,id`,[req.tenantId,id])).rows;
      return {order,payments,refunds};
    });
    res.json(result);
  }));

  app.post(base + '/orders/:id/payments', actor, tenantGuard, paymentRoles, asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({idempotency_key:uuid,method:tender,amount_ks:money.min(1),received_ks:money,reference:z.string().trim().max(160).default('')}).strict().superRefine((v,ctx)=>{
      if(v.method==='cash'&&v.received_ks<v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Cash received must cover this payment'});
      if(v.method!=='cash'&&v.received_ks!==v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Non-cash received amount must equal payment amount'});
      if(v.method!=='cash'&&!v.reference)ctx.addIssue({code:'custom',path:['reference'],message:'Reference is required for digital/card/bank payments'});
    }),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':payment:'+b.idempotency_key]);
      const duplicate=await c.query('SELECT id,order_id,method,amount_ks,received_ks,status,reference FROM payments WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
      if(duplicate.rowCount){if(duplicate.rows[0].order_id!==id)throw err(409,'Idempotency key already used for another order');return {payment:duplicate.rows[0],duplicate:true,order:await paymentSnapshot(c,req.tenantId,id)};}
      const order=(await c.query("SELECT id,total_ks,status,dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[req.tenantId,id])).rows[0];
      if(!order)throw err(404,'Order not found');
      if(!['open','held'].includes(order.status))throw err(409,'Only open or held orders can receive payments');
      const split=(await c.query('SELECT id FROM order_bills WHERE tenant_id=$1 AND order_id=$2 LIMIT 1',[req.tenantId,id])).rowCount;
      if(split)throw err(409,'This order uses split bills; collect payment against an individual bill');
      const snap=await paymentSnapshot(c,req.tenantId,id);
      if(b.amount_ks>Number(snap.available_ks))throw err(422,'Payment exceeds the unreserved remaining balance');
      const status=b.method==='cash'?'confirmed':'pending';
      const shiftId=status==='confirmed'&&b.method==='cash'?await requireOpenCashShiftId(c,req.tenantId,req.actor.id):null;
      const payment=(await c.query(`INSERT INTO payments(tenant_id,order_id,method,amount_ks,received_ks,status,idempotency_key,reference,confirmed_by,confirmed_at,shift_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $6='confirmed' THEN now() ELSE NULL END,$10)
        RETURNING id,method,amount_ks,received_ks,status,reference,shift_id,created_at,confirmed_at`,
        [req.tenantId,id,b.method,b.amount_ks,b.received_ks,status,b.idempotency_key,b.reference,status==='confirmed'?req.actor.id:null,shiftId])).rows[0];
      let updated=await paymentSnapshot(c,req.tenantId,id);
      if(Number(updated.paid_ks)===Number(updated.total_ks)){
        await c.query("UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2",[req.tenantId,id]);
        if(order.dining_table_id)await c.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2",[req.tenantId,order.dining_table_id]);
      }
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'payment.created',id,JSON.stringify({payment_id:payment.id,method:b.method,amount_ks:b.amount_ks,status})]);
      updated=await paymentSnapshot(c,req.tenantId,id);
      return {payment,duplicate:false,order:updated};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.post(base + '/payments/:paymentId/confirm',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const b=parse(z.object({reference:z.string().trim().max(160).optional()}).strict(),req.body??{});
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const ref=(await c.query('SELECT id,order_id,bill_id FROM payments WHERE tenant_id=$1 AND id=$2',[req.tenantId,paymentId])).rows[0];
      if(!ref)throw err(404,'Payment not found');
      if(ref.bill_id)throw err(409,'This is a split-bill payment; use the bill payment confirmation endpoint');
      const order=(await c.query("SELECT id,total_ks,status,dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[req.tenantId,ref.order_id])).rows[0];
      if(!order||!['open','held'].includes(order.status))throw err(409,'Order is not payable');
      const split=(await c.query('SELECT id FROM order_bills WHERE tenant_id=$1 AND order_id=$2 LIMIT 1',[req.tenantId,ref.order_id])).rowCount;
      if(split)throw err(409,'This order uses split bills; use bill payment confirmation');
      const p=(await c.query('SELECT * FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,paymentId])).rows[0];
      if(!p)throw err(404,'Payment not found');
      if(p.status==='confirmed')return {payment:p,duplicate:true};
      if(p.status!=='pending')throw err(409,'Only pending payments can be confirmed');
      if(p.order_id!==order.id)throw err(409,'Payment order changed during confirmation');
      const snap=await paymentSnapshot(c,req.tenantId,p.order_id);
      if(Number(p.amount_ks)>Number(snap.due_ks))throw err(409,'Confirmation would overpay this order');
      const payment=(await c.query(`UPDATE payments SET status='confirmed',confirmed_by=$3,confirmed_at=now(),
        reference=CASE WHEN $4::text IS NULL OR $4='' THEN reference ELSE $4 END,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 RETURNING id,method,amount_ks,received_ks,status,reference,created_at,confirmed_at`,
        [req.tenantId,paymentId,req.actor.id,b.reference??null])).rows[0];
      let updated=await paymentSnapshot(c,req.tenantId,p.order_id);
      if(Number(updated.paid_ks)===Number(updated.total_ks)){
        await c.query("UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2",[req.tenantId,p.order_id]);
        if(order.dining_table_id)await c.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2",[req.tenantId,order.dining_table_id]);
      }
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'payment.confirmed',p.order_id,JSON.stringify({payment_id:paymentId,method:p.method,amount_ks:p.amount_ks})]);
      updated=await paymentSnapshot(c,req.tenantId,p.order_id);
      return {payment,duplicate:false,order:updated};
    });
    res.json(result);
  }));

  app.post(base + '/payments/:paymentId/fail',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const b=parse(z.object({reason:z.string().trim().min(3).max(240)}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const p=(await c.query("UPDATE payments SET status='failed',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status='pending' RETURNING id,order_id,method,amount_ks,status",[req.tenantId,paymentId])).rows[0];
      if(!p){const old=(await c.query('SELECT id,status,order_id,method,amount_ks FROM payments WHERE tenant_id=$1 AND id=$2',[req.tenantId,paymentId])).rows[0];if(!old)throw err(404,'Payment not found');if(old.status!=='failed')throw err(409,'Only pending payments can be marked failed');return old;}
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'payment.failed',p.order_id,JSON.stringify({payment_id:paymentId,reason:b.reason})]);
      return p;
    });
    res.json(result);
  }));

  app.post(base + '/payments/:paymentId/refunds',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const b=parse(z.object({idempotency_key:uuid,amount_ks:money.min(1),reason:z.string().trim().min(3).max(240),reference:z.string().trim().max(160).default('')}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':refund:'+b.idempotency_key]);
      const duplicate=(await c.query('SELECT id,payment_id,order_id,bill_id,amount_ks,status,reason,reference FROM payment_refunds WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key])).rows[0];
      if(duplicate){if(duplicate.payment_id!==paymentId)throw err(409,'Refund idempotency key already used for another payment');return {refund:duplicate,duplicate:true};}
      const ref=(await c.query('SELECT id,order_id,bill_id FROM payments WHERE tenant_id=$1 AND id=$2',[req.tenantId,paymentId])).rows[0];
      if(!ref)throw err(404,'Payment not found');
      const order=(await c.query("SELECT id,status FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[req.tenantId,ref.order_id])).rows[0];
      if(!order||!['paid','refunded'].includes(order.status))throw err(409,'Only paid orders can be refunded');
      const p=(await c.query("SELECT id,order_id,bill_id,method,amount_ks,status FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[req.tenantId,paymentId])).rows[0];
      if(!p||p.order_id!==order.id)throw err(409,'Payment order changed during refund');
      if(p.status!=='confirmed')throw err(409,'Only confirmed payments can be refunded');
      const reserved=(await c.query("SELECT COALESCE(SUM(amount_ks),0)::bigint AS amount FROM payment_refunds WHERE tenant_id=$1 AND payment_id=$2 AND status IN ('pending','confirmed')",[req.tenantId,paymentId])).rows[0];
      const refundable=Number(p.amount_ks)-Number(reserved.amount);
      if(!canRefund(b.amount_ks,refundable))throw err(422,'Refund exceeds the unreserved refundable amount');
      const refund=(await c.query(`INSERT INTO payment_refunds(tenant_id,order_id,payment_id,bill_id,idempotency_key,amount_ks,status,reason,reference,created_by)
        VALUES($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9)
        RETURNING id,payment_id,order_id,bill_id,amount_ks,status,reason,reference,created_at`,
        [req.tenantId,p.order_id,paymentId,p.bill_id,b.idempotency_key,b.amount_ks,b.reason,b.reference,req.actor.id])).rows[0];
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'refund.requested',p.order_id,JSON.stringify({refund_id:refund.id,payment_id:paymentId,bill_id:ref.bill_id,amount_ks:b.amount_ks,reason:b.reason})]);
      return {refund,duplicate:false};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.post(base + '/refunds/:refundId/confirm',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const refundId=parse(uuid,req.params.refundId);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const ref=(await c.query('SELECT id,order_id,payment_id,bill_id FROM payment_refunds WHERE tenant_id=$1 AND id=$2',[req.tenantId,refundId])).rows[0];
      if(!ref)throw err(404,'Refund not found');
      const order=(await c.query('SELECT id,status FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,ref.order_id])).rows[0];
      if(!order||!['paid','refunded'].includes(order.status))throw err(409,'Order is not refundable');
      const payment=(await c.query('SELECT id,order_id,bill_id,method,amount_ks,status FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,ref.payment_id])).rows[0];
      if(!payment||payment.order_id!==order.id||payment.status!=='confirmed')throw err(409,'Original payment is not confirmed');
      const refund=(await c.query('SELECT * FROM payment_refunds WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,refundId])).rows[0];
      if(!refund)throw err(404,'Refund not found');
      if(refund.status==='confirmed')return {refund,duplicate:true};
      if(refund.status!=='pending')throw err(409,'Only pending refunds can be confirmed');
      const reserved=(await c.query("SELECT COALESCE(SUM(amount_ks),0)::bigint AS amount FROM payment_refunds WHERE tenant_id=$1 AND payment_id=$2 AND status IN ('pending','confirmed')",[req.tenantId,payment.id])).rows[0];
      if(Number(reserved.amount)>Number(payment.amount_ks))throw err(409,'Refund reservations exceed original payment');
      const shiftId=payment.method==='cash'?await requireOpenCashShiftId(c,req.tenantId,req.actor.id):null;
      if(shiftId){
        const drawer=(await c.query(`SELECT (s.opening_cash_ks
          +COALESCE((SELECT SUM(amount_ks) FROM payments WHERE tenant_id=$1 AND shift_id=$2 AND method='cash' AND status='confirmed'),0)
          -COALESCE((SELECT SUM(r.amount_ks) FROM payment_refunds r JOIN payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
            WHERE r.tenant_id=$1 AND r.shift_id=$2 AND r.status='confirmed' AND p.method='cash'),0)
          +COALESCE((SELECT SUM(amount_ks) FROM cash_drawer_movements WHERE tenant_id=$1 AND shift_id=$2 AND movement_type='cash_in'),0)
          -COALESCE((SELECT SUM(amount_ks) FROM cash_drawer_movements WHERE tenant_id=$1 AND shift_id=$2 AND movement_type='cash_out'),0))::bigint AS available_cash_ks
          FROM cash_drawer_shifts s WHERE s.tenant_id=$1 AND s.id=$2`,[req.tenantId,shiftId])).rows[0];
        if(Number(refund.amount_ks)>Number(drawer.available_cash_ks))throw err(422,'Cash refund exceeds available drawer cash');
      }
      const updated=(await c.query(`UPDATE payment_refunds SET status='confirmed',confirmed_by=$3,confirmed_at=now(),updated_at=now(),shift_id=$4
        WHERE tenant_id=$1 AND id=$2 RETURNING id,payment_id,order_id,bill_id,amount_ks,status,reason,reference,confirmed_at,shift_id`,
        [req.tenantId,refundId,req.actor.id,shiftId])).rows[0];
      const totals=(await c.query(`SELECT
        COALESCE((SELECT SUM(amount_ks) FROM payments WHERE tenant_id=$1 AND order_id=$2 AND status='confirmed'),0)::bigint AS paid,
        COALESCE((SELECT SUM(amount_ks) FROM payment_refunds WHERE tenant_id=$1 AND order_id=$2 AND status='confirmed'),0)::bigint AS refunded`,[req.tenantId,refund.order_id])).rows[0];
      if(Number(totals.refunded)>=Number(totals.paid)){
        await c.query("UPDATE orders SET status='refunded',updated_at=now() WHERE tenant_id=$1 AND id=$2",[req.tenantId,refund.order_id]);
      }
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',[req.tenantId,req.actor.id,'refund.confirmed',refund.order_id,JSON.stringify({refund_id:refundId,payment_id:payment.id,bill_id:refund.bill_id,amount_ks:refund.amount_ks})]);
      return {refund:updated,duplicate:false,totals};
    });
    res.json(result);
  }));
}
