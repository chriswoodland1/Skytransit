(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const t = text => window.SkyI18n?.translate(text) || text;
  async function loadUsers() {
    $('adminStatus').textContent = t('Betöltés…');
    try {
      const response = await fetch('/api/admin/users', { cache: 'no-store' });
      if (response.status === 401) return location.replace('/beta-access');
      if (response.status === 403) return location.replace('/app');
      const data = await response.json(); if (!response.ok) throw new Error(data.error || t('A felhasználók nem tölthetők be.'));
      $('totalUsers').textContent = data.total.toLocaleString(window.SkyI18n?.localeTag || 'hu-HU');
      $('emailStatus').textContent = data.emailNotifications && data.emailProvider === 'brevo' ? 'Brevo API' : t('Nincs beállítva');
      $('emailStatus').className = data.emailNotifications ? 'good' : 'warn';
      $('latestUser').textContent = data.users[0]?.createdAt ? new Date(data.users[0].createdAt).toLocaleDateString(window.SkyI18n?.localeTag || 'hu-HU') : '—';
      $('userRows').innerHTML = data.users.length ? data.users.map(user => `<tr><td><strong>${esc(user.name)}</strong></td><td>${esc(user.email)}</td><td>${new Date(user.createdAt).toLocaleString(window.SkyI18n?.localeTag || 'hu-HU')}</td><td><span class="role-pill">Beta</span></td></tr>`).join('') : `<tr><td colspan="4">${t('Még nincs regisztrált felhasználó.')}</td></tr>`;
      $('adminStatus').textContent = `${data.total} ${t('regisztrált felhasználó')}`;
    } catch (error) { $('adminStatus').textContent = error.message; }
  }
  $('refreshUsers').addEventListener('click', loadUsers);
  $('logoutBtn').addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }); location.replace('/'); });
  loadUsers();
})();
