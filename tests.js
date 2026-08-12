const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skytransit-v7-'));
delete process.env.DATABASE_URL;
process.env.USER_DATA_FILE = path.join(testDir, 'users.json');
process.env.SESSION_SECRET = 'test-only-session-secret-at-least-32-characters';
process.env.ADMIN_PASSWORD = 'test-only-admin-password';
delete process.env.BREVO_API_KEY; delete process.env.BREVO_SENDER_EMAIL; delete process.env.BREVO_SENDER_NAME;
const { createServer, ADMIN_EMAIL, notifyRegistration } = require('./server');
const { createUserStore, MemoryUserStore } = require('./user-store');

const D = Math.PI / 180, R = 180 / Math.PI, RE = 6371000;
function destinationPoint(lat, lon, bearingDeg, distanceM) { const p1=lat*D,l1=lon*D,br=bearingDeg*D,d=distanceM/RE; const p2=Math.asin(Math.sin(p1)*Math.cos(d)+Math.cos(p1)*Math.sin(d)*Math.cos(br)); const l2=l1+Math.atan2(Math.sin(br)*Math.sin(d)*Math.cos(p1),Math.cos(d)-Math.sin(p1)*Math.sin(p2)); return {lat:p2*R,lon:((l2*R+540)%360)-180}; }
function angularSep(aAz,aAlt,bAz,bAlt) { const a1=aAlt*D,a2=bAlt*D,dAz=(aAz-bAz)*D; return Math.acos(Math.max(-1,Math.min(1,Math.sin(a1)*Math.sin(a2)+Math.cos(a1)*Math.cos(a2)*Math.cos(dAz))))*R; }

async function run() {
  assert.throws(() => createUserStore({ production: true, databaseUrl: '' }), /DATABASE_URL/);
  const p = destinationPoint(0, 0, 90, 111194.9);
  assert(Math.abs(p.lat) < 0.01); assert(Math.abs(p.lon - 1) < 0.01);
  assert(angularSep(0,45,0,45) < 1e-6); assert(Math.abs(angularSep(0,0,90,0) - 90) < 1e-6);

  process.env.BREVO_API_KEY = 'test-brevo-api-key'; process.env.BREVO_SENDER_EMAIL = 'sender@example.com'; process.env.BREVO_SENDER_NAME = 'SkyTransit';
  let brevoRequest;
  const notified = await notifyRegistration({ name: 'Beta Tesztelő', email: 'beta@example.com', createdAt: '2026-08-12T08:00:00.000Z' }, async (url, options) => {
    brevoRequest = { url, options, body: JSON.parse(options.body) };
    return { ok: true, status: 201, text: async () => JSON.stringify({ messageId: 'test-message' }) };
  });
  assert.equal(notified, true); assert.equal(brevoRequest.url, 'https://api.brevo.com/v3/smtp/email'); assert.equal(brevoRequest.options.method, 'POST');
  assert.equal(brevoRequest.options.headers['api-key'], 'test-brevo-api-key'); assert.equal(brevoRequest.body.sender.email, 'sender@example.com'); assert.equal(brevoRequest.body.to[0].email, ADMIN_EMAIL); assert.match(brevoRequest.body.subject, /SkyTransit/);
  delete process.env.BREVO_API_KEY; delete process.env.BREVO_SENDER_EMAIL; delete process.env.BREVO_SENDER_NAME;

  const userStore = new MemoryUserStore();
  const server = createServer({ userStore }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let response = await fetch(`${base}/`); assert.equal(response.status, 200); assert.match(await response.text(), /SkyTransit V7\.1 Beta/);
    response = await fetch(`${base}/app`, { redirect: 'manual' }); assert.equal(response.status, 302); assert.equal(response.headers.get('location'), '/beta-access');
    response = await fetch(`${base}/admin`, { redirect: 'manual' }); assert.equal(response.status, 302); assert.equal(response.headers.get('location'), '/beta-access');
    response = await fetch(`${base}/api/session`); assert.equal(response.status, 401); assert.match(response.headers.get('cache-control'), /no-store/);
    response = await fetch(`${base}/api/aircraft?lat=47&lon=19`); assert.equal(response.status, 401);

    response = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ name: 'Beta Tesztelő', email: 'beta@example.com', password: 'long-test-password' }) });
    assert.equal(response.status, 201); const betaCookie = response.headers.get('set-cookie').split(';')[0]; assert.match(response.headers.get('set-cookie'), /HttpOnly/); assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
    response = await fetch(`${base}/app`, { headers: { cookie: betaCookie } }); assert.equal(response.status, 200); assert.match(await response.text(), /SkyTransit V7\.2 Beta Pro/);
    response = await fetch(`${base}/api/session`, { headers: { cookie: betaCookie } }); assert.equal(response.status, 200); assert.equal((await response.json()).user.role, 'beta');
    response = await fetch(`${base}/api/admin/users`, { headers: { cookie: betaCookie } }); assert.equal(response.status, 403);
    const stored = JSON.stringify(userStore.users); assert(!stored.includes('long-test-password')); assert(stored.includes('passwordHash'));
    response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ email: 'beta@example.com', password: 'long-test-password' }) }); assert.equal(response.status, 200);

    response = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ email: ADMIN_EMAIL, password: 'another-password' }) }); assert.equal(response.status, 403);
    response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ email: ADMIN_EMAIL, password: 'wrong-password' }) }); assert.equal(response.status, 401);
    response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ email: ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }) });
    assert.equal(response.status, 200); const adminCookie = response.headers.get('set-cookie').split(';')[0];
    response = await fetch(`${base}/api/session`, { headers: { cookie: adminCookie } }); const admin = await response.json(); assert.equal(admin.user.email, ADMIN_EMAIL); assert.equal(admin.user.role, 'admin');
    response = await fetch(`${base}/admin`, { headers: { cookie: adminCookie } }); assert.equal(response.status, 200); assert.match(await response.text(), /Beta regisztrációk/);
    response = await fetch(`${base}/api/admin/users`, { headers: { cookie: adminCookie } }); assert.equal(response.status, 200); const overview = await response.json(); assert.equal(overview.total, 1); assert.equal(overview.emailNotifications, false); assert.equal(overview.users[0].email, 'beta@example.com'); assert(!JSON.stringify(overview).includes('passwordHash')); assert(!JSON.stringify(overview).includes('salt'));
    response = await fetch(`${base}/i18n.js`); assert.equal(response.status, 200); const languagePack = await response.text(); assert.match(languagePack, /Deutsch/); assert.match(languagePack, /Español/); assert.match(languagePack, /English/);

    response = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: adminCookie } }); assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
    console.log('Math, auth, admin, i18n, session and protected route tests passed');
  } finally { await new Promise(resolve => server.close(resolve)); fs.rmSync(testDir, { recursive: true, force: true }); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
