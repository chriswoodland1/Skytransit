const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createUserStore } = require('./user-store');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 8787);
const PUBLIC = __dirname;
const MAX_RADIUS_NM = 250;
const ADMIN_EMAIL = 'erdeikrisztian95@gmail.com';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DATA_FILE = process.env.USER_DATA_FILE || path.join(__dirname, 'data', 'users.json');
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
let defaultUserStore = null;

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

if (IS_PRODUCTION && !process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET must be configured in production.');
  process.exitCode = 1;
}
try { defaultUserStore = createUserStore({ dataFile: DATA_FILE, production: IS_PRODUCTION }); }
catch (error) { console.error(error.message); process.exitCode = 1; }

function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store, private, max-age=0', 'Pragma': 'no-cache', 'Vary': 'Cookie', ...headers });
  res.end(body);
}

function json(res, code, value, headers) { send(res, code, JSON.stringify(value), undefined, headers); }
function redirect(res, location) { send(res, 302, '', 'text/plain; charset=utf-8', { Location: location }); }
function normalizeEmail(value) { return String(value || '').trim().toLowerCase(); }
function escapeHtml(value) { return String(value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); }
function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf('='); return [decodeURIComponent(i < 0 ? v : v.slice(0, i)), decodeURIComponent(i < 0 ? '' : v.slice(i + 1))];
  }));
}
function b64url(value) { return Buffer.from(value).toString('base64url'); }
function sign(value) { return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url'); }
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function createSession(user) {
  const payload = b64url(JSON.stringify({ email: user.email, name: user.name, role: user.role || 'beta', exp: Date.now() + SESSION_TTL_MS }));
  return `${payload}.${sign(payload)}`;
}
function readSession(req) {
  const token = parseCookies(req).skytransit_session;
  if (!token) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra || !safeEqual(sign(payload), signature)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!session.email || !session.exp || session.exp <= Date.now()) return null;
    return session;
  } catch { return null; }
}
function sessionCookie(token, req, maxAge = Math.floor(SESSION_TTL_MS / 1000)) {
  const secure = IS_PRODUCTION || req.headers['x-forwarded-proto'] === 'https';
  return `skytransit_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve({ salt, hash: key.toString('hex') })));
}
async function verifyPassword(password, record) {
  const candidate = await hashPassword(password, record.salt);
  return safeEqual(candidate.hash, record.passwordHash);
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 16_384) throw new Error('PAYLOAD_TOO_LARGE'); }
  try { return JSON.parse(raw || '{}'); } catch { throw new Error('INVALID_JSON'); }
}

function emailProvider() {
  return process.env.BREVO_API_KEY && process.env.BREVO_SENDER_EMAIL ? 'brevo' : null;
}
function emailConfigured() { return emailProvider() !== null; }
async function notifyRegistration(user, fetchImpl = global.fetch) {
  if (emailProvider() !== 'brevo') return false;
  const recipient = normalizeEmail(process.env.NOTIFY_EMAIL || ADMIN_EMAIL);
  const created = new Date(user.createdAt).toLocaleString('hu-HU', { timeZone: process.env.TZ || 'Europe/Budapest' });
  const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'api-key': process.env.BREVO_API_KEY },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      sender: { name: process.env.BREVO_SENDER_NAME || 'SkyTransit', email: normalizeEmail(process.env.BREVO_SENDER_EMAIL) },
      to: [{ email: recipient }],
      subject: 'Új SkyTransit Beta regisztráció',
      textContent: `Új felhasználó regisztrált.\n\nNév: ${user.name}\nE-mail: ${user.email}\nIdőpont: ${created}`,
      htmlContent: `<h2>Új SkyTransit Beta regisztráció</h2><p><strong>Név:</strong> ${escapeHtml(user.name)}</p><p><strong>E-mail:</strong> ${escapeHtml(user.email)}</p><p><strong>Időpont:</strong> ${escapeHtml(created)}</p>`
    })
  });
  const responseBody = await response.text();
  if (!response.ok) {
    let detail = responseBody.slice(0, 300);
    try { detail = JSON.parse(responseBody).message || detail; } catch {}
    throw new Error(`Brevo API ${response.status}: ${detail || 'request failed'}`);
  }
  return true;
}

async function handleRegister(req, res, userStore) {
  try {
    const body = await readBody(req); const email = normalizeEmail(body.email); const password = String(body.password || ''); const name = String(body.name || '').trim().slice(0, 80);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { error: 'Adj meg egy érvényes e-mail-címet.' });
    if (email === ADMIN_EMAIL) return json(res, 403, { error: 'Ehhez a címhez az admin belépést használd.' });
    if (password.length < 10 || password.length > 200) return json(res, 400, { error: 'A jelszó legalább 10 karakter legyen.' });
    if (await userStore.findByEmail(email)) return json(res, 409, { error: 'Ezzel az e-mail-címmel már van fiók.' });
    const secured = await hashPassword(password);
    const record = { email, name: name || email.split('@')[0], salt: secured.salt, passwordHash: secured.hash, role: 'beta', createdAt: new Date().toISOString() };
    try { await userStore.create(record); }
    catch (error) { if (error.code === 'DUPLICATE_USER') return json(res, 409, { error: 'Ezzel az e-mail-címmel már van fiók.' }); throw error; }
    const user = { email, name: name || email.split('@')[0], role: 'beta' };
    notifyRegistration(record).catch(error => console.error('Registration email failed:', error.message));
    return json(res, 201, { user }, { 'Set-Cookie': sessionCookie(createSession(user), req) });
  } catch (error) { console.error('Registration failed:', error.message); return json(res, error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 503, { error: 'A regisztrációs kérés nem feldolgozható.' }); }
}

async function handleLogin(req, res, userStore) {
  try {
    const body = await readBody(req); const email = normalizeEmail(body.email); const password = String(body.password || '');
    let user = null; let valid = false;
    if (email === ADMIN_EMAIL) {
      if (!process.env.ADMIN_PASSWORD) return json(res, 503, { error: 'Az admin fiók még nincs aktiválva a szerveren.' });
      valid = safeEqual(password, process.env.ADMIN_PASSWORD);
      user = { email: ADMIN_EMAIL, name: 'Krisztián', role: 'admin' };
    } else {
      const record = await userStore.findByEmail(email);
      if (record) { valid = await verifyPassword(password, record); user = { email: record.email, name: record.name, role: 'beta' }; }
      else await hashPassword(password || 'invalid-password');
    }
    if (!valid) return json(res, 401, { error: 'Hibás e-mail-cím vagy jelszó.' });
    return json(res, 200, { user }, { 'Set-Cookie': sessionCookie(createSession(user), req) });
  } catch (error) { console.error('Login failed:', error.message); return json(res, 503, { error: 'A belépési kérés nem feldolgozható.' }); }
}

function fetchJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'SkyTransit/7.0', Accept: 'application/json' } }, response => {
      let data = ''; response.setEncoding('utf8'); response.on('data', chunk => data += chunk);
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error(`Provider HTTP ${response.statusCode}`));
        try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid provider JSON')); }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Provider timeout'))); request.on('error', reject);
  });
}
function normalizeAircraft(a) {
  const lat = Number(a.lat), lon = Number(a.lon); if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const altitudeFt = Number(a.alt_geom ?? a.alt_baro), groundSpeedKt = Number(a.gs), trackDeg = Number(a.track ?? a.true_heading ?? a.mag_heading), verticalRateFpm = Number(a.geom_rate ?? a.baro_rate ?? 0);
  return { hex: String(a.hex || '').replace(/^~/, ''), flight: String(a.flight || '').trim(), registration: a.r || a.registration || '', type: a.t || a.type || '', lat, lon, altitudeFt: Number.isFinite(altitudeFt) ? altitudeFt : null, groundSpeedKt: Number.isFinite(groundSpeedKt) ? groundSpeedKt : null, trackDeg: Number.isFinite(trackDeg) ? trackDeg : null, verticalRateFpm: Number.isFinite(verticalRateFpm) ? verticalRateFpm : 0, seenSec: Number.isFinite(Number(a.seen)) ? Number(a.seen) : null, seenPosSec: Number.isFinite(Number(a.seen_pos)) ? Number(a.seen_pos) : null, squawk: a.squawk || '', category: a.category || '', source: 'adsb.lol' };
}
async function handleAircraft(reqUrl, res) {
  const lat = Number(reqUrl.searchParams.get('lat')), lon = Number(reqUrl.searchParams.get('lon')), radius = Math.min(MAX_RADIUS_NM, Math.max(5, Number(reqUrl.searchParams.get('radius') || 100)));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return json(res, 400, { error: 'Invalid lat/lon' });
  try { const data = await fetchJson(`https://api.adsb.lol/v2/lat/${lat.toFixed(5)}/lon/${lon.toFixed(5)}/dist/${radius.toFixed(0)}`); const aircraft = Array.isArray(data.ac) ? data.ac.map(normalizeAircraft).filter(Boolean) : []; return json(res, 200, { now: Date.now(), total: aircraft.length, aircraft, provider: 'ADSB.lol', providerMessage: data.msg || null }); }
  catch (error) { return json(res, 502, { error: error.message, provider: 'ADSB.lol' }); }
}
async function handleWeather(reqUrl, res) {
  const lat = Number(reqUrl.searchParams.get('lat')), lon = Number(reqUrl.searchParams.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return json(res, 400, { error: 'Invalid lat/lon' });
  try { const data = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&current=temperature_2m,cloud_cover,visibility,wind_speed_10m,wind_direction_10m,weather_code&hourly=cloud_cover,visibility,wind_speed_10m,weather_code&forecast_days=2&timezone=auto`, 10000); return json(res, 200, { ...data, provider: 'Open-Meteo' }); }
  catch (error) { return json(res, 502, { error: error.message, provider: 'Open-Meteo' }); }
}
function serveFile(filename, res, cache = false) {
  const file = path.join(PUBLIC, filename); const extension = path.extname(file).toLowerCase();
  fs.readFile(file, (error, buffer) => error ? send(res, 404, 'Not found', 'text/plain; charset=utf-8') : send(res, 200, buffer, mime[extension] || 'application/octet-stream', cache ? { 'Cache-Control': 'public, max-age=3600' } : {}));
}
function serveStatic(reqUrl, res) {
  const pathname = decodeURIComponent(reqUrl.pathname); const allowed = new Set(['/styles.css', '/account.css', '/app.js', '/session.js', '/access.css', '/access.js', '/i18n.css', '/i18n.js', '/admin.css', '/admin.js', '/manifest.webmanifest']);
  if (!allowed.has(pathname)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  return serveFile(pathname.slice(1), res, pathname.endsWith('.webmanifest'));
}

function createServer(options = {}) {
  const userStore = options.userStore || defaultUserStore;
  if (!userStore) throw new Error('User store is not configured.');
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`); const session = readSession(req);
    if (reqUrl.pathname === '/health') {
      try { await userStore.ready(); return json(res, 200, { ok: true, service: 'SkyTransit', version: '7.2-beta', storage: process.env.DATABASE_URL ? 'postgres' : 'file' }); }
      catch { return json(res, 503, { ok: false, service: 'SkyTransit', error: 'Database unavailable' }); }
    }
    if (reqUrl.pathname === '/api/auth/register' && req.method === 'POST') return handleRegister(req, res, userStore);
    if (reqUrl.pathname === '/api/auth/login' && req.method === 'POST') return handleLogin(req, res, userStore);
    if (reqUrl.pathname === '/api/auth/logout' && req.method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', req, 0) });
    if (reqUrl.pathname === '/api/session') return session ? json(res, 200, { authenticated: true, user: { email: session.email, name: session.name, role: session.role } }) : json(res, 401, { authenticated: false });
    if (reqUrl.pathname === '/api/admin/users') {
      if (!session) return json(res, 401, { error: 'Authentication required' });
      if (session.role !== 'admin' || session.email !== ADMIN_EMAIL) return json(res, 403, { error: 'Admin access required' });
      let users; try { users = await userStore.listPublic(); } catch (error) { console.error('Admin user list failed:', error.message); return json(res, 503, { error: 'Database unavailable' }); }
      return json(res, 200, { users, total: users.length, emailNotifications: emailConfigured(), emailProvider: emailProvider() });
    }
    if (reqUrl.pathname === '/api/aircraft') return session ? handleAircraft(reqUrl, res) : json(res, 401, { error: 'Authentication required' });
    if (reqUrl.pathname === '/api/weather') return session ? handleWeather(reqUrl, res) : json(res, 401, { error: 'Authentication required' });
    if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') return serveFile('index.html', res);
    if (reqUrl.pathname === '/beta-access') return session ? redirect(res, '/app') : serveFile('beta-access.html', res);
    if (reqUrl.pathname === '/app' || reqUrl.pathname === '/app/') return session ? serveFile('app.html', res) : redirect(res, '/beta-access');
    if (reqUrl.pathname === '/admin' || reqUrl.pathname === '/admin/') return session?.role === 'admin' && session.email === ADMIN_EMAIL ? serveFile('admin.html', res) : session ? send(res, 403, 'Forbidden', 'text/plain; charset=utf-8') : redirect(res, '/beta-access');
    if (reqUrl.pathname === '/app.html') return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    return serveStatic(reqUrl, res);
  });
}

if (require.main === module && process.exitCode !== 1) {
  defaultUserStore.ready().then(() => createServer().listen(PORT, '0.0.0.0', () => console.log(`SkyTransit V7.2 Beta running on http://localhost:${PORT}`))).catch(error => { console.error('Database startup check failed:', error.message); process.exitCode = 1; });
}
module.exports = { createServer, ADMIN_EMAIL, notifyRegistration };
