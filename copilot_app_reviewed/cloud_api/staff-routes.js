// Tenant-scoped staff account and role management.
export function registerStaffRoutes(app, deps) {
  const { actor, tenantGuard, requireRoles, asyncH, parse, z, uuid, tx, err, base, argon2 } = deps;
  const ownerOnly = requireRoles('restaurant_admin');
  const staffRole = z.enum(['manager', 'cashier', 'waiter']);

  app.get(base + '/staff', actor, tenantGuard, ownerOnly, asyncH(async (req, res) => {
    const rows = await tx(req.tenantId, req.actor.id, async c => (await c.query(
      `SELECT u.id,u.email,u.full_name,m.role,m.active,m.created_at
       FROM memberships m JOIN users u ON u.id=m.user_id
       WHERE m.tenant_id=$1 AND m.role IN ('manager','cashier','waiter')
       ORDER BY m.active DESC,m.created_at,u.email`,
      [req.tenantId]
    )).rows);
    res.json(rows);
  }));

  app.post(base + '/staff', actor, tenantGuard, ownerOnly, asyncH(async (req, res) => {
    const body = parse(z.object({
      email: z.string().trim().email().max(254),
      full_name: z.string().trim().min(2).max(160),
      password: z.string().min(14).max(200),
      role: staffRole
    }).strict(), req.body);
    const passwordHash = await argon2.hash(body.password, { type: argon2.argon2id });
    const row = await tx(req.tenantId, req.actor.id, async c => {
      const result = await c.query(
        'SELECT * FROM public.dinecloud_create_staff($1,$2,$3,$4)',
        [body.email, passwordHash, body.full_name, body.role]
      );
      return result.rows[0];
    }).catch(error => {
      if (error.code === '23505') throw err(409, 'Email already belongs to an account');
      if (error.code === '22023') throw err(422, 'Invalid staff account or role');
      throw error;
    });
    res.status(201).json(row);
  }));

  app.patch(base + '/staff/:userId/role', actor, tenantGuard, ownerOnly, asyncH(async (req, res) => {
    const userId = parse(uuid, req.params.userId);
    const body = parse(z.object({ role: staffRole }).strict(), req.body);
    const row = await tx(req.tenantId, req.actor.id, async c => {
      const result = await c.query(
        'SELECT * FROM public.dinecloud_assign_staff_role($1,$2)',
        [userId, body.role]
      );
      return result.rows[0];
    }).catch(error => {
      if (error.code === 'P0002') throw err(404, 'Active staff member not found');
      if (error.code === '22023') throw err(422, 'Role is not assignable');
      throw error;
    });
    res.json(row);
  }));

  app.patch(base + '/staff/:userId/deactivate', actor, tenantGuard, ownerOnly, asyncH(async (req, res) => {
    const userId = parse(uuid, req.params.userId);
    parse(z.object({}).strict(), req.body ?? {});
    const row = await tx(req.tenantId, req.actor.id, async c => {
      const result = await c.query(
        'SELECT * FROM public.dinecloud_deactivate_staff($1)',
        [userId]
      );
      return result.rows[0];
    }).catch(error => {
      if (error.code === 'P0002') throw err(404, 'Active staff member not found');
      if (error.code === '42501') throw err(403, 'This staff account cannot be deactivated');
      throw error;
    });
    res.json(row);
  }));

  app.get(base + '/staff/audit', actor, tenantGuard, ownerOnly, asyncH(async (req, res) => {
    const rows = await tx(req.tenantId, req.actor.id, async c => (await c.query(
      `SELECT id,actor_id,action,entity_id,details,created_at
       FROM audit_events WHERE tenant_id=$1 AND action LIKE 'staff.%'
       ORDER BY created_at DESC LIMIT 200`,
      [req.tenantId]
    )).rows);
    res.json(rows);
  }));
}
