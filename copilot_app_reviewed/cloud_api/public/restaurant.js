(() => {
 const $=id=>document.getElementById(id), key='dinecloud_restaurant_session';
 let token=sessionStorage.getItem(key), memberships=[];
 async function api(url,opts={}) {
  const response=await fetch(url,{...opts,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(opts.headers||{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||'Request failed ('+response.status+')');
  return data;
 }
 function signOut(message='You have been signed out.') {
  sessionStorage.removeItem(key);token=null;memberships=[];
  $('portalPanel').classList.add('hidden');$('loginPanel').classList.remove('hidden');
  $('password').value='';$('loginMessage').textContent=message;
 }
 function showPortal(){ $('loginPanel').classList.add('hidden');$('portalPanel').classList.remove('hidden'); }
 async function loadWorkspace() {
  const id=$('tenantSelect').value;
  const membership=memberships.find(m=>m.tenant_id===id);
  if(!membership) throw new Error('No membership for this restaurant.');
  $('tenantName').textContent='Restaurant workspace';
  $('portalMessage').textContent='Loading workspace…';$('menuList').replaceChildren();
  const base='/v1/tenants/'+encodeURIComponent(id);
  try {
   const [categories,menu,tables,orders]=await Promise.all([
    api(base+'/categories'),api(base+'/menu'),api(base+'/tables'),api(base+'/orders?limit=10')
   ]);
   $('categoryCount').textContent=categories.length;
   $('menuCount').textContent=menu.length;
   $('tableCount').textContent=tables.length;
   $('orderCount').textContent=orders.length;
   const title=document.createElement('h2');title.textContent='Menu for your restaurant';$('tenantName').textContent='Restaurant workspace';
   if(!menu.length){$('menuList').textContent='No menu items have been added yet.';}
   else for(const item of menu){
    const card=document.createElement('article');card.className='tenant-card';
    const name=document.createElement('strong');name.textContent=item.name;
    const price=document.createElement('p');price.textContent=Number(item.price_ks).toLocaleString()+' MMK';
    const status=document.createElement('span');status.className='pill';status.textContent=item.is_active?'Active':'Inactive';
    card.append(name,price,status);$('menuList').append(card);
   }
   $('portalMessage').textContent='Signed in as '+membership.role+'. Workspace data loaded.';
  } catch(error) {
   $('portalMessage').textContent=error.message;
   if(/authentication|invalid token|account unavailable/i.test(error.message)) signOut('Session expired. Please sign in again.');
  }
 }
 $('loginForm').addEventListener('submit',async e=>{
  e.preventDefault();$('loginButton').disabled=true;$('loginMessage').textContent='Signing in…';
  try {
   const result=await api('/v1/auth/login',{method:'POST',body:JSON.stringify({email:$('email').value.trim(),password:$('password').value})});
   if(!result.user||result.user.platform_admin===true) throw new Error('This is a Platform Owner account. Please use the Platform Owner login page.');
   memberships=(result.memberships||[]).filter(m=>['restaurant_admin','manager','cashier'].includes(m.role));
   if(!memberships.length) throw new Error('No active restaurant membership was found for this account.');
   token=result.access_token;sessionStorage.setItem(key,token);
   $('identity').textContent='Signed in as '+(result.user.name||result.user.email);
   $('tenantSelect').replaceChildren();
   for(const m of memberships){const o=document.createElement('option');o.value=m.tenant_id;o.textContent=m.role+' · '+m.tenant_id.slice(0,8);$('tenantSelect').append(o);}
   $('password').value='';showPortal();await loadWorkspace();
  } catch(error){signOut(error.message);}
  finally{$('loginButton').disabled=false;}
 });
 $('tenantSelect').addEventListener('change',()=>loadWorkspace().catch(e=>$('portalMessage').textContent=e.message));
 $('logoutButton').addEventListener('click',()=>signOut());
 if(token){api('/v1/me').then(result=>{
  if(!result.user||result.user.platform_admin===true) throw new Error('Not a restaurant account');
  memberships=(result.memberships||[]).filter(m=>['restaurant_admin','manager','cashier'].includes(m.role));
  if(!memberships.length) throw new Error('No active restaurant membership was found.');
  $('identity').textContent='Signed in as '+(result.user.full_name||result.user.email);
  $('tenantSelect').replaceChildren();
  for(const m of memberships){const o=document.createElement('option');o.value=m.tenant_id;o.textContent=m.role+' · '+m.tenant_id.slice(0,8);$('tenantSelect').append(o);}
  showPortal();return loadWorkspace();
 }).catch(e=>signOut(e.message));}
})();