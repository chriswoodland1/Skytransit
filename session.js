(() => {
  const account = document.getElementById('accountName');
  const logout = document.getElementById('logoutBtn');
  fetch('/api/session', { cache: 'no-store' }).then(async response => {
    if (!response.ok) return location.replace('/beta-access');
    const { user } = await response.json();
    account.textContent = user.role === 'admin' ? `Admin · ${user.name || user.email}` : (user.name || user.email);
    account.classList.toggle('admin', user.role === 'admin');
    const adminLink = document.getElementById('adminLink'); if (adminLink) adminLink.hidden = user.role !== 'admin';
  }).catch(() => location.replace('/beta-access'));
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try { await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }); }
    finally { location.replace('/'); }
  });
})();
