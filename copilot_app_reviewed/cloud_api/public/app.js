(() => {
  const $ = id => document.getElementById(id);
  const tokenKey = 'dinecloud_platform_session';
  let token = sessionStorage.getItem(tokenKey);
  const showLogin = message => {
    $('loginPanel').classList.remove('hidden'); $('dashboardPanel').classList.add('hidden');
    $('loginMessage').textContent = message || '';
  };
  const showDashboard = () => {
    $('loginPanel').classList.add('hidden'); $('dashboardPanel').classList.remove('hidden');
  };
  async function api(url, options={}) {
    const response = await fetch(url, { ...options, headers: { 'Content-Type':'application/json', ...(token ? {Authorization:'Bearer '+token}:{}), ...(options.headers||{}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const details = Array.isArray(data.details)
        ? data.details.map(item => [item.path, item.message].filter(Boolean).join(': ')).join('; ')
        : '';
      throw new Error([data.error || 'Request failed ('+response.status+')', details].filter(Boolean).join(' — '));
    }
    return data;
  }
  function dateForInput(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0,10);
  }
  function makeField(label, value, type, options) {
    const wrap = document.createElement('label');
    wrap.className = 'inline-field';
    const caption = document.createElement('span'); caption.textContent = label;
    const input = document.createElement(type === 'select' ? 'select' : 'input');
    if (type !== 'select') input.type = type;
    if (type === 'select') for (const [v,t] of options) { const option=document.createElement('option'); option.value=v; option.textContent=t; input.appendChild(option); }
    input.value = value ?? '';
    wrap.append(caption,input);
    return {wrap,input};
  }
  async function loadTenants() {
    const dashboardMessage = $('dashboardMessage');
    const tenantList = $('tenantList');
    if (dashboardMessage) dashboardMessage.textContent = 'Loading tenants…';
    if (tenantList) tenantList.replaceChildren();
    if (!dashboardMessage || !tenantList) {
      if (dashboardMessage) dashboardMessage.textContent = 'Dashboard markup is incomplete. Please refresh this page.';
      return;
    }
    try {
      const rows = await api('/v1/owner/tenants');
      if (!rows.length) $('dashboardMessage').textContent = 'No tenants registered yet. Use the form above to register the first tenant.';
      else $('dashboardMessage').textContent = rows.length+' tenant(s) registered.';
      for (const tenant of rows) {
        const card=document.createElement('article'); card.className='tenant-card';
        const heading=document.createElement('div'); heading.className='tenant-heading';
        const name=document.createElement('strong'); name.textContent=tenant.name;
        const slug=document.createElement('span'); slug.className='pill'; slug.textContent=tenant.slug;
        heading.append(name,slug); card.append(heading);
        const grid=document.createElement('div'); grid.className='tenant-fields';
        const status=makeField('Tenant status',tenant.status,'select',[['active','Active'],['suspended','Suspended'],['closed','Closed']]);
        const plan=makeField('Plan',tenant.plan || 'starter','select',[['starter','Starter'],['pro','Pro'],['enterprise','Enterprise']]);
        const sub=makeField('Subscription',tenant.subscription_status || 'active','select',[['trialing','Trialing'],['active','Active'],['past_due','Past due'],['canceled','Canceled']]);
        const expiry=makeField('Expiry date',dateForInput(tenant.current_period_end),'date');
        grid.append(status.wrap,plan.wrap,sub.wrap,expiry.wrap); card.append(grid);
        const actions=document.createElement('div'); actions.className='actions';
        const save=document.createElement('button'); save.type='button'; save.textContent='Save changes';
        const message=document.createElement('p'); message.className='message';
        save.addEventListener('click',async()=>{
          if (!expiry.input.value) { message.textContent='Please select a subscription expiry date.'; return; }
          save.disabled=true; message.textContent='Saving…';
          try {
            const periodEnd=new Date(expiry.input.value+'T23:59:59.000Z');
            if (periodEnd <= new Date()) throw new Error('Expiry date must be in the future.');
            await api('/v1/owner/tenants/'+encodeURIComponent(tenant.id),{method:'PATCH',body:JSON.stringify({
              status:status.input.value,plan:plan.input.value,subscription_status:sub.input.value,period_end:periodEnd.toISOString()
            })});
            message.textContent='Changes saved.';
            await loadTenants();
          } catch(error) { message.textContent=error.message; save.disabled=false; }
        });
        actions.append(save); card.append(actions,message); $('tenantList').append(card);
      }
    } catch (error) {
      $('dashboardMessage').textContent=error.message;
      if (/authentication|token/i.test(error.message)) signOut();
    }
  }
  function signOut() { sessionStorage.removeItem(tokenKey); token=null; $('password').value=''; showLogin('You have been signed out.'); }
  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault(); $('loginButton').disabled=true; $('loginMessage').textContent='Signing in…';
    try {
      const result = await api('/v1/auth/login', {method:'POST',body:JSON.stringify({email:$('email').value.trim(),password:$('password').value})});
      if (!result.user || result.user.platform_admin !== true) throw new Error('This account is not a Platform Owner account. Use the restaurant sign-in instead.');
      token=result.access_token; sessionStorage.setItem(tokenKey,token);
      $('identity').textContent='Signed in as '+(result.user.name || result.user.email);
      $('password').value=''; showDashboard();
      await loadTenants();
    } catch(error) {
      if (token) {
        showDashboard();
        const message=$('dashboardMessage');
        if (message) message.textContent='Signed in, but dashboard loading failed: '+error.message;
      } else {
        sessionStorage.removeItem(tokenKey);
        showLogin(error.message);
      }
    }
    finally { $('loginButton').disabled=false; }
  });
  $('createTenantForm').addEventListener('submit',async event=>{
    event.preventDefault(); $('createTenantButton').disabled=true; $('createTenantMessage').textContent='Creating tenant…';
    try {
      const end=new Date($('periodEnd').value+'T23:59:59.000Z');
      if (!Number.isFinite(end.getTime()) || end<=new Date()) throw new Error('Subscription expiry date must be in the future.');
      const payload={
        name:$('tenantName').value.trim(),slug:$('tenantSlug').value.trim().toLowerCase(),plan:$('tenantPlan').value,
        period_end:end.toISOString(),admin_name:$('adminName').value.trim(),admin_email:$('adminEmail').value.trim(),
        admin_password:$('adminPassword').value
      };
      await api('/v1/owner/tenants',{method:'POST',body:JSON.stringify(payload)});
      $('createTenantForm').reset(); $('tenantPlan').value='starter';
      $('createTenantMessage').textContent='Tenant and Restaurant Owner account created successfully. Share the temporary password securely with the owner.';
      await loadTenants();
    } catch(error) {
      $('createTenantMessage').textContent=error.message;
    }
    finally { $('createTenantButton').disabled=false; }
  });
  $('logoutButton').addEventListener('click',signOut);
  $('refreshButton').addEventListener('click',loadTenants);
  if (token) { api('/v1/me').then(user => {
    if (!user.user || user.user.platform_admin !== true) throw new Error('Not a Platform Owner account');
    $('identity').textContent='Signed in as '+(user.user.full_name || user.user.email);
    showDashboard(); return loadTenants();
  }).catch(() => signOut()); }
})();