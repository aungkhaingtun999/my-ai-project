// DineCloud Batch 3A: append-only multi-tender payment ledger.
export function registerPaymentRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base } = deps;
  const paymentRoles = requireRoles('restaurant_admin','manager','cashier');
  const tender = z.enum(['cash','kpay','wave_money','card','bank_transfer']);

  async function paymentSnapshot(c, tenantId, orderId) {
    const result = await c.query(`SELECT o.id,o.order_number,o.status,o.total_ks,
      COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='confirmed'),0)::bigint AS paid_ks,
      COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='pending'),0)::bigint AS pending_ks,
      GREATEST(o.total_ks-COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status='confirmed'),0),0)::bigint AS due_ks,
      GREATEST(o.total_ks-COALESCE(SUM(p.amount_ks) FILTER (WHERE p.status IN ('confirmed','pending')),0),0)::bigint AS available_ks
      FROM orders o LEFT JOIN payments p ON p.tenant_id=o.tenant_id AND p.order_id=o.id
      WHERE o.tenant_id=$1 AND o.id=$2
      GROUP BY o.tenant_id,o.id`,[tenantId,orderId]);
    return result.rows[0] || null;
  }

  app.get(base + '/orders/:id/payments', actor, tenantGuard, paymentRoles, asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const result=await tx(req.tenantId,async c=>{
      const order=await paymentSnapshot(c,req.tenantId,id);
      if(!order)throw err(404,'Order not found');
      const rows=(await c.query(`SELECT id,method,amount_ks,received_ks,status,reference,created_at,confirmed_at
        FROM payments WHERE tenant_id=$1 AND order_id=$2 ORDER BY created_at,id`,[req.tenantId,id])).rows;
      return {order,payments:rows};
    });
    res.json(result);
  }));

  app.post(base + '/orders/:id/payments', actor, tenantGuard, paymentRoles, asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({
      idempotency_key:uuid,method:tender,amount_ks:money.min(1),received_ks:money,
      reference:z.string().trim().max(160).default('')
    }).strict().superRefine((v,ctx)=>{
      if(v.method==='cash' && v.received_ks<v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Cash received must cover this payment'});
      if(v.method!=='cash' && v.received_ks!==v.amount_ks)ctx.addIssue({code:'custom',path:['received_ks'],message:'Non-cash received amount must equal payment amount'});
      if(v.method!=='cash' && !v.reference)ctx.addIssue({code:'custom',path:['reference'],message:'Reference is required for digital/card/bank payments'});
    }),req.body);
    const result=await tx(req.tenantId,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':payment:'+b.idempotency_key]);
      const duplicate=await c.query('SELECT id,order_id,method,amount_ks,received_ks,status,reference FROM payments WHERE tenant_id=$1 AND idempotency_key=$2',[req.tenantId,b.idempotency_key]);
      if(duplicate.rowCount){if(duplicate.rows[0].order_id!==id)throw err(409,'Idempotency key already used for another order');return {payment:duplicate.rows[0],duplicate:true,order:await paymentSnapshot(c,req.tenantId,id)};}
      const order=(await c.query(`SELECT id,total_ks,status,dining_table_id FROM orders
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[req.tenantId,id])).rows[0];
      if(!order)throw err(404,'Order not found');
      if(!['open','held'].includes(order.status))throw err(409,'Only open or held orders can receive payments');
      const snap=await paymentSnapshot(c,req.tenantId,id);
      if(b.amount_ks>Number(snap.available_ks))throw err(422,'Payment exceeds the unreserved remaining balance');
      const status=b.method==='cash'?'confirmed':'pending';
      const payment=(await c.query(`INSERT INTO payments
        (tenant_id,order_id,method,amount_ks,received_ks,status,idempotency_key,reference,confirmed_by,confirmed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $6='confirmed' THEN now() ELSE NULL END)
        RETURNING id,method,amount_ks,received_ks,status,reference,created_at,confirmed_at`,
        [req.tenantId,id,b.method,b.amount_ks,b.received_ks,status,b.idempotency_key,b.reference,status==='confirmed'?req.actor.id:null])).rows[0];
      let updated=await paymentSnapshot(c,req.tenantId,id);
      if(Number(updated.paid_ks)===Number(updated.total_ks)){
        await c.query("UPDATE orders SET status='paid',closed_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2",[req.tenantId,id]);
        if(order.dining_table_id)await c.query("UPDATE dining_tables SET table_status='free' WHERE tenant_id=$1 AND id=$2",[req.tenantId,order.dining_table_id]);
      }
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'payment.created',id,JSON.stringify({payment_id:payment.id,method:b.method,amount_ks:b.amount_ks,status})]);
      updated=await paymentSnapshot(c,req.tenantId,id);
      return {payment,duplicate:false,order:updated};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.post(base + '/payments/:paymentId/confirm',actor,tenantGuard,paymentRoles,asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const b=parse(z.object({reference:z.string().trim().max(160).optional()}).strict(),req.body??{});
    const result=await tx(req.tenantId,async c=>{
      const p=(await c.query('SELECT * FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,paymentId])).rows[0];
      if(!p)throw err(404,'Payment not found');
      if(p.status==='confirmed')return {payment:p,duplicate:true};
      if(p.status!=='pending')throw err(409,'Only pending payments can be confirmed');
      const order=(await c.query("SELECT id,total_ks,status,dining_table_id FROM orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[req.tenantId,p.order_id])).rows[0];
      if(!order||!['open','held'].includes(order.status))throw err(409,'Order is not payable');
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
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'payment.confirmed',p.order_id,JSON.stringify({payment_id:paymentId,method:p.method,amount_ks:p.amount_ks})]);
      updated=await paymentSnapshot(c,req.tenantId,p.order_id);
      return {payment,duplicate:false,order:updated};
    });
    res.json(result);
  }));

  app.post(base + '/payments/:paymentId/fail',actor,tenantGuard,requireRoles('restaurant_admin','manager'),asyncH(async(req,res)=>{
    const paymentId=parse(uuid,req.params.paymentId);
    const b=parse(z.object({reason:z.string().trim().min(3).max(240)}).strict(),req.body);
    const result=await tx(req.tenantId,async c=>{
      const p=(await c.query("UPDATE payments SET status='failed',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status='pending' RETURNING id,order_id,method,amount_ks,status",[req.tenantId,paymentId])).rows[0];
      if(!p){const old=(await c.query('SELECT id,status,order_id,method,amount_ks FROM payments WHERE tenant_id=$1 AND id=$2',[req.tenantId,paymentId])).rows[0];if(!old)throw err(404,'Payment not found');if(old.status!=='failed')throw err(409,'Only pending payments can be marked failed');return old;}
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'payment.failed',p.order_id,JSON.stringify({payment_id:paymentId,reason:b.reason})]);
      return p;
    });
    res.json(result);
  }));
}
