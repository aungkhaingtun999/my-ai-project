// DineCloud Batch 4B: cashier shift lifecycle and cash movement ledger.
export async function requireOpenCashShiftId(c, tenantId, cashierId) {
  const row=(await c.query("SELECT id FROM cash_drawer_shifts WHERE tenant_id=$1 AND cashier_id=$2 AND status='open' FOR UPDATE",[tenantId,cashierId])).rows[0];
  if(!row)throw Object.assign(new Error('Open a cashier shift before accepting cash payments'),{status:409});
  return row.id;
}

export function calculateExpectedCash({ opening, cashSales, cashRefunds, cashIn, cashOut }) {
  return opening + cashSales - cashRefunds + cashIn - cashOut;
}

export function registerCashDrawerRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, money, tx, err, base } = deps;
  const staffRoles = requireRoles('restaurant_admin','manager','cashier');
  const managerRoles = requireRoles('restaurant_admin','manager');

  async function snapshot(c, tenantId, shiftId, lock = false) {
    const shift = (await c.query(
      'SELECT id,cashier_id,status,opening_cash_ks,opened_at,closed_at,expected_cash_ks,counted_cash_ks,variance_ks,close_note,approval_status,approved_by,approved_at,approval_note FROM cash_drawer_shifts WHERE tenant_id=$1 AND id=$2' + (lock ? ' FOR UPDATE' : ''),
      [tenantId, shiftId]
    )).rows[0];
    if (!shift) throw err(404,'Cashier shift not found');
    const totals = (await c.query(`SELECT
      COALESCE((SELECT SUM(amount_ks) FROM payments WHERE tenant_id=$1 AND shift_id=$2 AND method='cash' AND status='confirmed'),0)::bigint AS cash_sales_ks,
      COALESCE((SELECT SUM(r.amount_ks) FROM payment_refunds r JOIN payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
        WHERE r.tenant_id=$1 AND r.shift_id=$2 AND r.status='confirmed' AND p.method='cash'),0)::bigint AS cash_refunds_ks,
      COALESCE((SELECT SUM(amount_ks) FROM cash_drawer_movements WHERE tenant_id=$1 AND shift_id=$2 AND movement_type='cash_in'),0)::bigint AS cash_in_ks,
      COALESCE((SELECT SUM(amount_ks) FROM cash_drawer_movements WHERE tenant_id=$1 AND shift_id=$2 AND movement_type='cash_out'),0)::bigint AS cash_out_ks`,[tenantId,shiftId])).rows[0];
    const expected = Number(shift.opening_cash_ks)+Number(totals.cash_sales_ks)-Number(totals.cash_refunds_ks)+Number(totals.cash_in_ks)-Number(totals.cash_out_ks);
    return {...shift,...totals,calculated_expected_cash_ks:expected};
  }

  app.get(base+'/cash-drawer/current',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const row=(await c.query("SELECT id FROM cash_drawer_shifts WHERE tenant_id=$1 AND cashier_id=$2 AND status='open'",[req.tenantId,req.actor.id])).rows[0];
      return row ? await snapshot(c,req.tenantId,row.id) : null;
    });
    res.json({shift:result});
  }));

  app.post(base+'/cash-drawer/shifts/open',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const b=parse(z.object({opening_cash_ks:money}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const member=(await c.query('SELECT active FROM memberships WHERE tenant_id=$1 AND user_id=$2',[req.tenantId,req.actor.id])).rows[0];
      if(!member?.active)throw err(403,'Active tenant membership required');
      const existing=(await c.query("SELECT id FROM cash_drawer_shifts WHERE tenant_id=$1 AND cashier_id=$2 AND status='open' FOR UPDATE",[req.tenantId,req.actor.id])).rows[0];
      if(existing)return { ...(await snapshot(c,req.tenantId,existing.id)),duplicate:true };
      const row=(await c.query(`INSERT INTO cash_drawer_shifts(tenant_id,cashier_id,opening_cash_ks,opened_by)
        VALUES($1,$2,$3,$2) RETURNING id`,[req.tenantId,req.actor.id,b.opening_cash_ks])).rows[0];
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'cash_drawer.shift_opened',row.id,JSON.stringify({opening_cash_ks:b.opening_cash_ks})]);
      return {...(await snapshot(c,req.tenantId,row.id)),duplicate:false};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.post(base+'/cash-drawer/movements',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const b=parse(z.object({idempotency_key:uuid,movement_type:z.enum(['cash_in','cash_out']),amount_ks:money.min(1),reason:z.string().trim().min(2).max(240)}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.tenantId+':cash-movement:'+b.idempotency_key]);
      const duplicate=(await c.query(`SELECT m.id,m.shift_id,m.movement_type,m.amount_ks,m.reason,s.cashier_id
        FROM cash_drawer_movements m JOIN cash_drawer_shifts s ON s.tenant_id=m.tenant_id AND s.id=m.shift_id
        WHERE m.tenant_id=$1 AND m.idempotency_key=$2`,[req.tenantId,b.idempotency_key])).rows[0];
      if(duplicate){if(duplicate.cashier_id!==req.actor.id)throw err(409,'Idempotency key already used');return {movement:duplicate,duplicate:true};}
      const shift=(await c.query("SELECT id FROM cash_drawer_shifts WHERE tenant_id=$1 AND cashier_id=$2 AND status='open' FOR UPDATE",[req.tenantId,req.actor.id])).rows[0];
      if(!shift)throw err(409,'Open a cashier shift before recording cash movements');
      if(b.movement_type==='cash_out'){
        const s=await snapshot(c,req.tenantId,shift.id);
        if(b.amount_ks>s.calculated_expected_cash_ks)throw err(422,'Cash out exceeds the available drawer balance');
      }
      const movement=(await c.query(`INSERT INTO cash_drawer_movements(tenant_id,shift_id,movement_type,amount_ks,reason,idempotency_key,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,shift_id,movement_type,amount_ks,reason,created_at`,
        [req.tenantId,shift.id,b.movement_type,b.amount_ks,b.reason,b.idempotency_key,req.actor.id])).rows[0];
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'cash_drawer.'+b.movement_type,movement.id,JSON.stringify({shift_id:shift.id,amount_ks:b.amount_ks,reason:b.reason})]);
      return {movement,duplicate:false};
    });
    res.status(result.duplicate?200:201).json(result);
  }));

  app.get(base+'/cash-drawer/shifts/:id',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const s=await snapshot(c,req.tenantId,id);
      if(s.cashier_id!==req.actor.id&&!['restaurant_admin','manager'].includes(req.role))throw err(403,'Shift access denied');
      const movements=(await c.query('SELECT id,movement_type,amount_ks,reason,created_at FROM cash_drawer_movements WHERE tenant_id=$1 AND shift_id=$2 ORDER BY created_at,id',[req.tenantId,id])).rows;
      return {...s,movements};
    });
    res.json(result);
  }));

  // Closed-shift history is tenant-scoped; cashiers can see only their own shifts.
  app.get(base+'/cash-drawer/shifts',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const q=parse(z.object({
      from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      cashier_id:uuid.optional(),
      limit:z.coerce.number().int().min(1).max(100).default(50)
    }).strict(),req.query);
    if(q.from&&q.to&&q.from>q.to)throw err(422,'From date must not be after To date');
    if(q.cashier_id&&!['restaurant_admin','manager'].includes(req.role))throw err(403,'Manager/admin access required for cashier filtering');
    const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`SELECT s.id,s.cashier_id,u.full_name AS cashier_name,s.opening_cash_ks,
      s.expected_cash_ks,s.counted_cash_ks,s.variance_ks,s.opened_at,s.closed_at,s.close_note,
      s.approval_status,s.approved_at,au.full_name AS approver_name
      FROM cash_drawer_shifts s
      JOIN users u ON u.id=s.cashier_id
      LEFT JOIN users au ON au.id=s.approved_by
      WHERE s.tenant_id=$1 AND s.status='closed'
        AND ($2::date IS NULL OR s.closed_at >= $2::date)
        AND ($3::date IS NULL OR s.closed_at < ($3::date + interval '1 day'))
        AND ($4::uuid IS NULL OR s.cashier_id=$4)
        AND ($5::boolean OR s.cashier_id=$6)
      ORDER BY s.closed_at DESC,s.id DESC LIMIT $7`,
      [req.tenantId,q.from||null,q.to||null,q.cashier_id||null,['restaurant_admin','manager'].includes(req.role),req.actor.id,q.limit])).rows);
    res.json({shifts:rows,limit:q.limit});
  }));

  // Printable Z-Report: immutable closed-shift totals plus its cash movement ledger.
  app.get(base+'/cash-drawer/shifts/:id/z-report',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const report=await tx(req.tenantId, req.actor.id, async c=>{
      const s=await snapshot(c,req.tenantId,id);
      if(s.status!=='closed')throw err(409,'Z-Report is available only after shift closure');
      if(s.cashier_id!==req.actor.id&&!['restaurant_admin','manager'].includes(req.role))throw err(403,'Shift report access denied');
      const people=(await c.query(`SELECT cashier.full_name AS cashier_name,opener.full_name AS opened_by_name,
        closer.full_name AS closed_by_name,approver.full_name AS approver_name
        FROM cash_drawer_shifts s
        JOIN users cashier ON cashier.id=s.cashier_id
        JOIN users opener ON opener.id=s.opened_by
        JOIN users closer ON closer.id=s.closed_by
        LEFT JOIN users approver ON approver.id=s.approved_by
        WHERE s.tenant_id=$1 AND s.id=$2`,[req.tenantId,id])).rows[0];
      const movements=(await c.query(`SELECT m.id,m.movement_type,m.amount_ks,m.reason,m.created_at,u.full_name AS created_by_name
        FROM cash_drawer_movements m JOIN users u ON u.id=m.created_by
        WHERE m.tenant_id=$1 AND m.shift_id=$2 ORDER BY m.created_at,m.id`,[req.tenantId,id])).rows;
      return {...s,...people,movements,report_type:'Z-REPORT'};
    });
    res.json(report);
  }));

  app.get(base+'/cash-drawer/approvals/pending',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const rows=await tx(req.tenantId, req.actor.id, async c=>(await c.query(`SELECT s.id,s.cashier_id,u.full_name AS cashier_name,s.opening_cash_ks,s.expected_cash_ks,
      s.counted_cash_ks,s.variance_ks,s.closed_at,s.close_note
      FROM cash_drawer_shifts s JOIN users u ON u.id=s.cashier_id
      WHERE s.tenant_id=$1 AND s.status='closed' AND s.approval_status='pending'
      ORDER BY s.closed_at ASC LIMIT 100`,[req.tenantId])).rows);
    res.json(rows);
  }));

  app.post(base+'/cash-drawer/shifts/:id/approve',actor,tenantGuard,managerRoles,asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({approval_note:z.string().trim().max(500).default('')}).strict(),req.body??{});
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const shift=(await c.query('SELECT id,cashier_id,status,approval_status,variance_ks FROM cash_drawer_shifts WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.tenantId,id])).rows[0];
      if(!shift)throw err(404,'Cashier shift not found');
      if(shift.cashier_id===req.actor.id)throw err(403,'A different manager must approve this shift variance');
      if(shift.status!=='closed'||shift.approval_status!=='pending')throw err(409,'Shift does not require approval');
      const approved=(await c.query(`UPDATE cash_drawer_shifts SET approval_status='approved',approved_by=$3,approved_at=now(),approval_note=$4
        WHERE tenant_id=$1 AND id=$2 AND approval_status='pending'
        RETURNING id,approval_status,approved_by,approved_at,approval_note,variance_ks`,
        [req.tenantId,id,req.actor.id,b.approval_note])).rows[0];
      if(!approved)throw err(409,'Shift approval state changed');
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'cash_drawer.shift_variance_approved',id,JSON.stringify({variance_ks:shift.variance_ks,approval_note:b.approval_note})]);
      return approved;
    });
    res.json(result);
  }));

  app.post(base+'/cash-drawer/shifts/:id/close',actor,tenantGuard,staffRoles,asyncH(async(req,res)=>{
    const id=parse(uuid,req.params.id);
    const b=parse(z.object({counted_cash_ks:money,close_note:z.string().trim().max(500).default('')}).strict(),req.body);
    const result=await tx(req.tenantId, req.actor.id, async c=>{
      const s=await snapshot(c,req.tenantId,id,true);
      if(s.cashier_id!==req.actor.id&&!['restaurant_admin','manager'].includes(req.role))throw err(403,'Shift close access denied');
      if(s.status==='closed')return {...s,duplicate:true};
      const expected=s.calculated_expected_cash_ks,variance=b.counted_cash_ks-expected;
      const closed=(await c.query(`UPDATE cash_drawer_shifts SET status='closed',closed_at=now(),closed_by=$3,
        expected_cash_ks=$4,counted_cash_ks=$5,variance_ks=$6,close_note=$7,approval_status=CASE WHEN $6::bigint=0 THEN 'not_required' ELSE 'pending' END
        WHERE tenant_id=$1 AND id=$2 AND status='open'
        RETURNING id,status,expected_cash_ks,counted_cash_ks,variance_ks,closed_at,close_note,approval_status`,
        [req.tenantId,id,req.actor.id,expected,b.counted_cash_ks,variance,b.close_note])).rows[0];
      if(!closed)throw err(409,'Shift was already closed');
      await c.query('INSERT INTO audit_events(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)',
        [req.tenantId,req.actor.id,'cash_drawer.shift_closed',id,JSON.stringify({expected_cash_ks:expected,counted_cash_ks:b.counted_cash_ks,variance_ks:variance,close_note:b.close_note})]);
      return {...s,...closed,duplicate:false};
    });
    res.json(result);
  }));
}
