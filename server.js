const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 8787);
// Serve frontend either from /public (local package layout) or repo root (GitHub/Render layout).
const PUBLIC = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;
const MAX_RADIUS_NM = 250;

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function fetchJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'SkyTransit/1.0 (personal transit predictor)',
        'Accept': 'application/json'
      }
    }, (r) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', chunk => data += chunk);
      r.on('end', () => {
        if (r.statusCode < 200 || r.statusCode >= 300) {
          return reject(new Error(`ADSB provider HTTP ${r.statusCode}: ${data.slice(0,180)}`));
        }
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('Invalid JSON from ADSB provider')); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('ADSB provider timeout')));
    req.on('error', reject);
  });
}

function normalizeAircraft(a) {
  const lat = Number(a.lat), lon = Number(a.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const altRaw = a.alt_geom ?? a.alt_baro;
  const altitudeFt = typeof altRaw === 'number' ? altRaw : Number.parseFloat(altRaw);
  const gs = Number(a.gs);
  const track = Number(a.track ?? a.true_heading ?? a.mag_heading);
  const vr = Number(a.geom_rate ?? a.baro_rate ?? 0);
  return {
    hex: String(a.hex || '').replace(/^~/, ''),
    flight: String(a.flight || '').trim(),
    registration: a.r || a.registration || '',
    type: a.t || a.type || '',
    lat, lon,
    altitudeFt: Number.isFinite(altitudeFt) ? altitudeFt : null,
    groundSpeedKt: Number.isFinite(gs) ? gs : null,
    trackDeg: Number.isFinite(track) ? track : null,
    verticalRateFpm: Number.isFinite(vr) ? vr : 0,
    seenSec: Number.isFinite(Number(a.seen)) ? Number(a.seen) : null,
    seenPosSec: Number.isFinite(Number(a.seen_pos)) ? Number(a.seen_pos) : null,
    squawk: a.squawk || '',
    category: a.category || '',
    source: 'adsb.lol'
  };
}

async function handleAircraft(reqUrl, res) {
  const lat = Number(reqUrl.searchParams.get('lat'));
  const lon = Number(reqUrl.searchParams.get('lon'));
  const radius = Math.min(MAX_RADIUS_NM, Math.max(5, Number(reqUrl.searchParams.get('radius') || 100)));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return send(res, 400, JSON.stringify({ error: 'Invalid lat/lon' }));
  }
  try {
    const upstream = `https://api.adsb.lol/v2/lat/${lat.toFixed(5)}/lon/${lon.toFixed(5)}/dist/${radius.toFixed(0)}`;
    const data = await fetchJson(upstream);
    const aircraft = Array.isArray(data.ac) ? data.ac.map(normalizeAircraft).filter(Boolean) : [];
    send(res, 200, JSON.stringify({
      now: Date.now(),
      total: aircraft.length,
      aircraft,
      provider: 'ADSB.lol',
      providerMessage: data.msg || null
    }));
  } catch (err) {
    send(res, 502, JSON.stringify({ error: err.message, provider: 'ADSB.lol' }));
  }
}

async function handleWeather(reqUrl, res) {
  const lat = Number(reqUrl.searchParams.get('lat'));
  const lon = Number(reqUrl.searchParams.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return send(res, 400, JSON.stringify({ error: 'Invalid lat/lon' }));
  }
  try {
    const upstream = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&current=temperature_2m,cloud_cover,visibility,wind_speed_10m,wind_direction_10m,weather_code&hourly=cloud_cover,visibility,wind_speed_10m,weather_code&forecast_days=2&timezone=auto`;
    const data = await fetchJson(upstream, 10000);
    send(res, 200, JSON.stringify({ ...data, provider: 'Open-Meteo' }));
  } catch (err) {
    send(res, 502, JSON.stringify({ error: err.message, provider: 'Open-Meteo' }));
  }
}

function serveStatic(reqUrl, res) {
  let pathname = decodeURIComponent(reqUrl.pathname);
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      const fallback = path.join(PUBLIC, 'index.html');
      return fs.readFile(fallback, (e, buf) => e ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, buf, mime['.html']));
    }
    fs.readFile(file, (e, buf) => {
      if (e) return send(res, 500, 'Read error', 'text/plain');
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': ['.html','.js','.css'].includes(ext) ? 'no-store, max-age=0' : 'public, max-age=3600' });
      res.end(buf);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (reqUrl.pathname === '/health') return send(res, 200, JSON.stringify({ ok: true, service: 'SkyTransit' }));
  if (reqUrl.pathname === '/api/aircraft') return handleAircraft(reqUrl, res);
  if (reqUrl.pathname === '/api/weather') return handleWeather(reqUrl, res);
  serveStatic(reqUrl, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`SkyTransit running on http://localhost:${PORT}`);
});
