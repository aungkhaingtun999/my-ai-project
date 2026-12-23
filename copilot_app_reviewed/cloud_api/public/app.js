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
    if (!response.ok) throw new Error(data.error || 'Request failed ('+response.status+')');
    return data;
  }
  async function loadTenants() {
    $('dashboardMessage').textContent = 'Loading tenants…';
    $('tenantRows').replaceChildren();
    try {
      const rows = await api('/v1/owner/tenants');
      for (const tenant of rows) {
        const tr = document.createElement('tr');
        for (const value of [tenant.name, tenant.slug, tenant.status, tenant.plan || '—']) {
          const td = document.createElement('td'); td.textContent = value ?? '—'; tr.appendChild(td);
        }
        $('tenantRows').appendChild(tr);
      }
      $('dashboardMessage').textContent = rows.length ? rows.length+' tenant(s).' : 'No tenants registered yet.';
    } catch (error) {
      $('dashboardMessage').textContent = error.message;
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
      $('password').value=''; showDashboard(); await loadTenants();
    } catch(error) { token=null; sessionStorage.removeItem(tokenKey); showLogin(error.message); }
    finally { $('loginButton').disabled=false; }
  });
  $('logoutButton').addEventListener('click',signOut);
  $('refreshButton').addEventListener('click',loadTenants);
  if (token) { api('/v1/me').then(user => {
    if (!user.user || user.user.platform_admin !== true) throw new Error('Not a Platform Owner account');
    $('identity').textContent='Signed in as '+(user.user.full_name || user.user.email);
    showDashboard(); return loadTenants();
  }).catch(() => signOut()); }
})();
