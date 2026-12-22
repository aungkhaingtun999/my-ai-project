// Integration sketch only. Do not mount until separately reviewed and tested.
import { z } from 'zod';
const uuid=z.string().uuid();
const proposal=z.object({status:z.enum(['active','suspended','closed']).optional(),plan:z.enum(['starter','pro','enterprise']).optional(),subscription_status:z.enum(['trialing','active','past_due','canceled']).optional(),period_end:z.string().datetime({offset:true}).optional()}).strict().refine(x=>Object.keys(x).length>0,'At least one change required');
const bad=(status,message)=>Object.assign(new Error(message),{status});
export function installMakerChecker(app,{pool,tx,actor,owner,asyncH}){
 app.patch('/v1/owner/tenants/:id',actor,owner,(_req,res)=>res.status(410).json({error:'Use two-person change workflow'}));
 app.post('/v1/owner/changes',actor,owner,asyncH(async(req,res)=>{
  const tenantId=uuid.parse(req.body?.tenant_id),change=proposal.parse(req.body?.change);
  if(change.period_end&&Date.parse(change.period_end)<=Date.now())throw bad(422,'Expiry must be future');
  const data=await tx(null,async c=>{
   const t=await c.query('SELECT id FROM tenants WHERE id=$1',[tenantId]);if(!t.rowCount)throw bad(404,'Tenant not found');
   const r=await c.query('INSERT INTO owner_change_requests(target_tenant_id,proposed,maker_user_id) VALUES($1,$2::jsonb,$3) RETURNING id,status,created_at',[tenantId,JSON.stringify(change),req.actor.id]);
   await c.query("INSERT INTO owner_change_audit(request_id,actor_user_id,event) VALUES($1,$2,'proposed')",[r.rows[0].id,req.actor.id]);return r.rows[0];
  });res.status(202).json(data);
 }));
 app.get('/v1/owner/changes',actor,owner,asyncH(async(req,res)=>{
  const status=z.enum(['pending','approved','rejected']).parse(req.query.status||'pending');
  const q=await pool.query('SELECT id,target_tenant_id,proposed,maker_user_id,checker_user_id,status,created_at,resolved_at FROM owner_change_requests WHERE status=$1 ORDER BY created_at LIMIT 100',[status]);res.json(q.rows);
 }));
 app.post('/v1/owner/changes/:id/decision',actor,owner,asyncH(async(req,res)=>{
  const id=uuid.parse(req.params.id),decision=z.object({decision:z.enum(['approve','reject'])}).strict().parse(req.body).decision;
  const result=await tx(null,async c=>{
   const q=await c.query('SELECT * FROM owner_change_requests WHERE id=$1 FOR UPDATE',[id]);if(!q.rowCount)throw bad(404,'Request not found');
   const request=q.rows[0];if(request.status!=='pending')throw bad(409,'Already resolved');
   if(request.maker_user_id===req.actor.id)throw bad(403,'Maker cannot check own request');
   const change=proposal.parse(request.proposed);
   if(decision==='approve'){
    await c.query('UPDATE tenants SET status=COALESCE($2,status),updated_at=now() WHERE id=$1',[request.target_tenant_id,change.status||null]);
    if(change.plan||change.subscription_status||change.period_end){
     const s=await c.query('UPDATE subscriptions SET plan=COALESCE($2,plan),status=COALESCE($3,status),current_period_end=COALESCE($4,current_period_end) WHERE tenant_id=$1 RETURNING id',[request.target_tenant_id,change.plan||null,change.subscription_status||null,change.period_end||null]);
     if(!s.rowCount)throw bad(409,'Subscription missing');
    }
   }
   const status=decision==='approve'?'approved':'rejected';
   await c.query('UPDATE owner_change_requests SET status=$2,checker_user_id=$3,resolved_at=now() WHERE id=$1',[id,status,req.actor.id]);
   await c.query('INSERT INTO owner_change_audit(request_id,actor_user_id,event) VALUES($1,$2,$3)',[id,req.actor.id,status]);
   return {id,status,target_tenant_id:request.target_tenant_id};
  });res.json(result);
 }));
}
