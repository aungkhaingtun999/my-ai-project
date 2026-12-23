import { calculatePosTotals } from './pos-core.js';
(() => {
 const $=id=>document.getElementById(id),token=sessionStorage.getItem('dinecloud_restaurant_session');
 let memberships=[],menu=[],tables=[],cart=new Map(),tenantId='',pendingCheckoutKey=null;
 const money=n=>Number(n||0).toLocaleString()+' MMK';
 async function api(url,opts={}){const r=await fetch(url,{...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok){const detail=Array.isArray(d.details)?d.details.map(x=>x.message).join('; '):'';throw new Error([d.error||'Request failed ('+r.status+')',detail].filter(Boolean).join(' — '));}return d;}
 function signOut(){sessionStorage.removeItem('dinecloud_restaurant_session');location.href='/restaurant.html';}
 function totals(){
  const result=calculatePosTotals([...cart.entries()],menu,$('discount').value||0,$('received').value||0);
  $('subtotal').textContent=money(result.subtotal);$('discountTotal').textContent=money(result.discount);$('total').textContent=money(result.total);
  $('receivedTotal').textContent=money(result.received);$('change').textContent=money(result.change);$('due').textContent=money(result.due);
  $('checkout').disabled=!result.valid||result.due>0||( $('orderType').value==='dine_in'&&!$('table').value);
  $('cashLabel').textContent='Cash received';
  return result;
 }
 function drawCart(){
  const root=$('cart');root.replaceChildren();
  if(!cart.size){root.textContent='No items selected.';totals();return;}
  for(const [id,q] of cart){
   const item=menu.find(x=>x.id===id);if(!item)continue;
   const row=document.createElement('article');row.className='pos-cart-line';
   const info=document.createElement('div');info.className='pos-cart-info';
   const title=document.createElement('strong');title.textContent=item.name;
   const unit=document.createElement('span');unit.textContent=money(item.price_ks)+' each';
   const line=document.createElement('strong');line.textContent=money(q*Number(item.price_ks));
   info.append(title,unit);row.append(info,line);
   const actions=document.createElement('div');actions.className='pos-quantity';
   for(const [label,delta] of [['−',-1],['+',1]]){
    const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=label;b.setAttribute('aria-label',label==='+'?'Increase quantity':'Decrease quantity');
    b.addEventListener('click',()=>{const next=q+delta;if(next<1)cart.delete(id);else if(next<=100)cart.set(id,next);drawCart();});actions.append(b);
   }
   const qty=document.createElement('span');qty.textContent='Qty '+q;actions.append(qty);row.append(actions);root.append(row);
  }
  totals();
 }
 async function load(){
  tenantId=$('tenant').value;const m=memberships.find(x=>x.tenant_id===tenantId);
  if(!m)throw new Error('Tenant membership missing.');
  if(!['restaurant_admin','manager','cashier'].includes(m.role))throw new Error('Your role cannot use POS.');
  const base='/v1/tenants/'+encodeURIComponent(tenantId);
  [menu,tables]=await Promise.all([api(base+'/menu'),api(base+'/tables')]);menu=menu.filter(x=>x.is_active);
  $('menu').replaceChildren();
  if(!menu.length){$('menu').textContent='No active menu items. Add menu items in Restaurant Workspace.';}
  for(const item of menu){
   const b=document.createElement('button');b.type='button';b.className='pos-menu-item';
   const n=document.createElement('strong');n.textContent=item.name;const p=document.createElement('span');p.textContent=money(item.price_ks);b.append(n,p);
   b.addEventListener('click',()=>{const next=(cart.get(item.id)||0)+1;if(next<=100)cart.set(item.id,next);drawCart();});$('menu').append(b);
  }
  const t=$('table');t.replaceChildren();
  for(const x of tables.filter(x=>x.is_active)){const o=document.createElement('option');o.value=x.id;o.textContent=x.label;t.append(o);}
  if(!t.options.length){const o=document.createElement('option');o.value='';o.textContent='No active tables';t.append(o);}
  $('tableHint').textContent=t.options.length?'':'Add a dining table in Restaurant Workspace, or choose Takeaway.';
  $('tableWrap').classList.toggle('hidden',$('orderType').value==='takeaway');cart.clear();pendingCheckoutKey=null;drawCart();
  $('status').textContent='Menu and tables loaded.';
 }
 $('orderType').addEventListener('change',()=>{$('tableWrap').classList.toggle('hidden',$('orderType').value==='takeaway');totals();});
 $('table').addEventListener('change',totals);
 $('discount').addEventListener('input',totals);$('received').addEventListener('input',totals);
 $('clear').addEventListener('click',()=>{cart.clear();pendingCheckoutKey=null;$('discount').value='0';$('received').value='0';drawCart();$('receipt').textContent='Order cleared.';});
 $('checkout').addEventListener('click',async()=>{
  const t=totals();
  if(!cart.size){$('receipt').textContent='Add at least one menu item.';return;}
  if(!t.valid||t.due>0){$('receipt').textContent='Check item quantities, discount and cash received.';return;}
  if($('orderType').value==='dine_in'&&!$('table').value){$('receipt').textContent='Add a dining table or choose Takeaway.';return;}
  const b=$('checkout');b.disabled=true;$('receipt').textContent='Processing payment…';
  if(!pendingCheckoutKey)pendingCheckoutKey=crypto.randomUUID();
  try{
   const result=await api('/v1/tenants/'+encodeURIComponent(tenantId)+'/orders/checkout',{method:'POST',body:JSON.stringify({
    idempotency_key:pendingCheckoutKey,order_type:$('orderType').value,
    dining_table_id:$('orderType').value==='dine_in'&&$('table').value?$('table').value:null,
    discount_ks:t.discount,received_ks:t.received,items:[...cart].map(([menu_item_id,quantity])=>({menu_item_id,quantity}))
   })});
   $('receipt').textContent='Paid · Order #'+result.order_number+' · Total '+money(result.total_ks)+' · Change '+money(result.change_ks);
   cart.clear();pendingCheckoutKey=null;$('discount').value='0';$('received').value='0';drawCart();
  }catch(e){$('receipt').textContent=e.message+' If the connection was interrupted, retry the same order without changing its items.';}
  finally{totals();}
 });
 $('logout').addEventListener('click',signOut);
 if(!token){signOut();return;}
 api('/v1/me').then(async r=>{if(!r.user||r.user.platform_admin)throw new Error('Restaurant account required.');memberships=(r.memberships||[]).filter(x=>x.active!==false);if(!memberships.length)throw new Error('No active restaurant membership.');$('identity').textContent='Signed in as '+(r.user.full_name||r.user.email);for(const m of memberships){const o=document.createElement('option');o.value=m.tenant_id;o.textContent=m.role+' · '+m.tenant_id.slice(0,8);$('tenant').append(o);}await load();})
 .catch(e=>{ $('status').textContent=e.message;if(/invalid token|unavailable|Authentication/i.test(e.message))signOut();});
 $('tenant').addEventListener('change',()=>load().catch(e=>$('status').textContent=e.message));
})();
