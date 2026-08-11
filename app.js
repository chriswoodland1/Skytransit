(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    observer: null,
    aircraft: [],
    candidates: [],
    nextEvent: null,
    quickMoon: null,
    quickSun: null,
    timer: null,
    sound: true,
    lastAlertKey: null,
    astroReady: false,
    targetMode: 'auto',
    animationTick: 0,
    lastFetchOk: false,
    weather: null,
    map: null,
    mapLayer: null,
    showAllPlanes: true,
    savedSpots: JSON.parse(localStorage.getItem('skytransit.savedSpots') || '[]'),
    history: JSON.parse(localStorage.getItem('skytransit.history') || '[]')
  };

  const R_EARTH = 6371000;
  const FT_TO_M = 0.3048;
  const M_TO_NM = 1 / 1852;
  const KT_TO_MPS = 0.514444;
  const FPM_TO_MPS = 0.00508;
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;

  function wrap360(x) { return ((x % 360) + 360) % 360; }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function deg2rad(x) { return x * DEG; }
  function rad2deg(x) { return x * RAD; }
  function signedAngleDiff(a, b) { return ((((a - b) + 540) % 360) - 180); }
  function angularSep(aAz, aAlt, bAz, bAlt) {
    const a1 = deg2rad(aAlt), a2 = deg2rad(bAlt), dAz = deg2rad(aAz - bAz);
    return rad2deg(Math.acos(clamp(Math.sin(a1) * Math.sin(a2) + Math.cos(a1) * Math.cos(a2) * Math.cos(dAz), -1, 1)));
  }

  function destinationPoint(lat, lon, bearingDeg, distanceM) {
    const p1 = deg2rad(lat), l1 = deg2rad(lon), br = deg2rad(bearingDeg), d = distanceM / R_EARTH;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(br));
    const l2 = l1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { lat: rad2deg(p2), lon: ((rad2deg(l2) + 540) % 360) - 180 };
  }

  function geodeticToEcef(lat, lon, altM) {
    const a = 6378137.0, e2 = 6.69437999014e-3;
    const p = deg2rad(lat), l = deg2rad(lon), sp = Math.sin(p), cp = Math.cos(p);
    const N = a / Math.sqrt(1 - e2 * sp * sp);
    return {
      x: (N + altM) * cp * Math.cos(l),
      y: (N + altM) * cp * Math.sin(l),
      z: (N * (1 - e2) + altM) * sp
    };
  }

  function aircraftHorizontal(plane, observer, secondsAhead) {
    if (!Number.isFinite(plane.altitudeFt) || !Number.isFinite(plane.trackDeg) || !Number.isFinite(plane.groundSpeedKt)) return null;
    const age = Math.max(0, plane.seenPosSec ?? plane.seenSec ?? 0);
    const t = secondsAhead + Math.min(age, 20);
    const dist = plane.groundSpeedKt * KT_TO_MPS * t;
    const p = destinationPoint(plane.lat, plane.lon, plane.trackDeg, dist);
    const altM = Math.max(0, plane.altitudeFt * FT_TO_M + plane.verticalRateFpm * FPM_TO_MPS * t);
    const ac = geodeticToEcef(p.lat, p.lon, altM);
    const ob = geodeticToEcef(observer.lat, observer.lon, observer.altM || 0);
    const dx = ac.x - ob.x, dy = ac.y - ob.y, dz = ac.z - ob.z;
    const lat0 = deg2rad(observer.lat), lon0 = deg2rad(observer.lon);
    const east = -Math.sin(lon0) * dx + Math.cos(lon0) * dy;
    const north = -Math.sin(lat0) * Math.cos(lon0) * dx - Math.sin(lat0) * Math.sin(lon0) * dy + Math.cos(lat0) * dz;
    const up = Math.cos(lat0) * Math.cos(lon0) * dx + Math.cos(lat0) * Math.sin(lon0) * dy + Math.sin(lat0) * dz;
    const range = Math.sqrt(east * east + north * north + up * up);
    return { az: wrap360(rad2deg(Math.atan2(east, north))), alt: rad2deg(Math.asin(up / range)), rangeM: range, lat: p.lat, lon: p.lon, altM };
  }

  function bodyHorizontal(body, date, observer) {
    if (!window.Astronomy) return null;
    const obs = new Astronomy.Observer(observer.lat, observer.lon, observer.altM || 0);
    const eq = Astronomy.Equator(body, date, obs, true, true);
    const hor = Astronomy.Horizon(date, obs, eq.ra, eq.dec, 'normal');
    let radiusDeg;
    if (body === Astronomy.Body.Moon) {
      const km = eq.dist * 149597870.7;
      radiusDeg = rad2deg(Math.asin(1737.4 / km));
    } else {
      const km = eq.dist * 149597870.7;
      radiusDeg = rad2deg(Math.asin(695700 / km));
    }
    return { az: hor.azimuth, alt: hor.altitude, radiusDeg, distAu: eq.dist };
  }

  function evaluatePlaneBody(plane, body, now, observer, lookaheadSec, marginDeg) {
    let best = null;
    const coarseStep = lookaheadSec <= 180 ? 1 : 2;
    for (let t = 0; t <= lookaheadSec; t += coarseStep) {
      const ac = aircraftHorizontal(plane, observer, t);
      if (!ac || ac.alt < -2) continue;
      const celestial = bodyHorizontal(body, new Date(now.getTime() + t * 1000), observer);
      if (!celestial || celestial.alt < -2) continue;
      const sep = angularSep(ac.az, ac.alt, celestial.az, celestial.alt);
      if (!best || sep < best.sep) best = { t, sep, ac, celestial };
    }
    if (!best) return null;

    let refined = best;
    for (let t = Math.max(0, best.t - coarseStep); t <= Math.min(lookaheadSec, best.t + coarseStep); t += 0.1) {
      const ac = aircraftHorizontal(plane, observer, t);
      const celestial = bodyHorizontal(body, new Date(now.getTime() + t * 1000), observer);
      if (!ac || !celestial) continue;
      const sep = angularSep(ac.az, ac.alt, celestial.az, celestial.alt);
      if (sep < refined.sep) refined = { t, sep, ac, celestial };
    }

    refined.body = body;
    refined.bodyName = body === Astronomy.Body.Moon ? 'Hold' : 'Nap';
    refined.bodyKey = body === Astronomy.Body.Moon ? 'moon' : 'sun';
    refined.hitLimit = refined.celestial.radiusDeg + marginDeg;
    refined.isHit = refined.sep <= refined.hitLimit;
    refined.isNear = !refined.isHit && refined.sep <= Math.max(1.2, refined.hitLimit * 4);
    refined.eventTime = new Date(now.getTime() + refined.t * 1000);
    return refined;
  }

  function bodyMatchesMode(item) {
    if (state.targetMode === 'auto') return true;
    return item.bodyKey === state.targetMode;
  }

  function getVisibleCandidates() {
    return state.candidates.filter(bodyMatchesMode);
  }

  function getBodyLabelForMode() {
    if (state.targetMode === 'moon') return 'Hold';
    if (state.targetMode === 'sun') return 'Nap';
    return 'Automatikus';
  }

  function getPrimaryCandidate() {
    const visible = getVisibleCandidates();
    return visible.find(x => x.isHit && x.t >= 0.2) || visible.find(x => x.isNear) || visible[0] || null;
  }

  function getBestForBody(bodyKey) {
    const pool = state.candidates.filter(x => x.bodyKey === bodyKey);
    return pool.find(x => x.isHit && x.t >= 0.2) || pool.find(x => x.isNear) || pool[0] || null;
  }

  function updateSummaries() {
    state.quickMoon = getBestForBody('moon');
    state.quickSun = getBestForBody('sun');
    state.nextEvent = getVisibleCandidates().find(x => x.isHit && x.t >= 0.2) || null;

    $('activeModeCard').textContent = getBodyLabelForMode();
    $('candidateTitle').textContent = state.targetMode === 'auto' ? 'Repülők a Nap / Hold környékén' : `Repülők a ${getBodyLabelForMode().toLowerCase()} környékén`;
    $('calcMode').textContent = state.targetMode === 'auto' ? 'automatikus összesítés + külön elemzés' : `${getBodyLabelForMode()} mód + külön elemzés`;

    const moonCount = state.candidates.filter(x => x.bodyKey === 'moon' && (x.isHit || x.isNear)).length;
    const sunCount = state.candidates.filter(x => x.bodyKey === 'sun' && (x.isHit || x.isNear)).length;
    $('modeSummary').textContent = `Hold jelöltek: ${moonCount} · Nap jelöltek: ${sunCount} · aktív nézet: ${getBodyLabelForMode()}.`;

    renderQuickCard('moonQuick', 'moonQuickSub', state.quickMoon, 'Hold');
    renderQuickCard('sunQuick', 'sunQuickSub', state.quickSun, 'Nap');
  }

  function renderQuickCard(valueId, subId, item, fallbackName) {
    if (!item) {
      $(valueId).textContent = fallbackName;
      $(subId).textContent = 'nincs közeli jelölt';
      return;
    }
    $(valueId).textContent = item.isHit ? `ETA ${formatTime(item.t)}` : `${item.sep.toFixed(2)}° eltérés`;
    $(subId).textContent = `${item.plane.flight || item.plane.registration || item.plane.hex} · ${item.isHit ? 'találat' : item.isNear ? 'közel' : 'figyelve'}`;
  }


  const WINGSPAN_M = {
    A20N:35.8,A21N:35.8,A319:35.8,A320:35.8,A321:35.8,B738:35.8,B737:35.8,B739:35.8,
    B38M:35.9,B39M:35.9,B744:64.4,B748:68.4,B772:60.9,B773:60.9,B77W:64.8,B788:60.1,B789:60.1,
    B78X:68.3,A332:60.3,A333:60.3,A339:64.0,A343:60.3,A359:64.8,A35K:64.8,A388:79.8,E190:28.7,E195:28.7,
    CRJ9:24.9,AT72:27.1,DH8D:28.4,C172:11.0
  };

  function wingspanFor(type){ return WINGSPAN_M[String(type||'').toUpperCase()] || 36; }
  function bearingText(deg){ const dirs=['É','ÉK','K','DK','D','DNY','NY','ÉNY']; return dirs[Math.round(wrap360(deg)/45)%8]; }
  function photoMetrics(c){
    if(!c) return null;
    const range=Math.max(100,c.ac.rangeM);
    const wing=wingspanFor(c.plane.type);
    const apparentDeg=rad2deg(2*Math.atan((wing/2)/range));
    const focal=Number($('focal')?.value||600);
    const sensor=Number($('sensor')?.value||23.5);
    const fovDeg=rad2deg(2*Math.atan(sensor/(2*focal)));
    const framePct=clamp(apparentDeg/fovDeg*100,0,999);
    const bodyDiameter=c.celestial.radiusDeg*2;
    const bodyPct=clamp(bodyDiameter/fovDeg*100,0,999);
    return {wing,apparentDeg,fovDeg,framePct,bodyPct};
  }

  function weatherFactor(){
    const w=state.weather?.current; if(!w) return 0.78;
    const cloud=Number(w.cloud_cover??50); const vis=Number(w.visibility??10000); const wind=Number(w.wind_speed_10m??15);
    return clamp((1-cloud/120)*0.62 + clamp(vis/20000,0,1)*0.25 + (1-clamp(wind/55,0,1))*0.13,0.08,1);
  }

  function scoreCandidate(c){
    const center=clamp(1-c.sep/Math.max(0.12,c.hitLimit*3),0,1);
    const elevation=clamp((c.celestial.alt+2)/55,0,1);
    const freshness=clamp(1-Number(c.plane.seenPosSec??c.plane.seenSec??8)/20,0,1);
    const range=clamp(1-Math.max(0,c.ac.rangeM-25000)/180000,0,1);
    const stability=clamp(1-Math.abs(Number(c.plane.verticalRateFpm||0))/4500,0.25,1);
    const score=(center*.44+elevation*.16+freshness*.13+range*.11+stability*.06+weatherFactor()*.10)*100;
    return Math.round(clamp(score,0,100));
  }

  function perfectSpotFor(c){
    if(!c||!state.observer) return null;
    const eastAng=deg2rad(signedAngleDiff(c.ac.az,c.celestial.az)*Math.cos(deg2rad(c.celestial.alt)));
    const northAng=deg2rad(c.ac.alt-c.celestial.alt);
    const east=-eastAng*c.ac.rangeM;
    const north=-northAng*c.ac.rangeM;
    const distance=Math.hypot(east,north);
    if(!Number.isFinite(distance)||distance<8) return {distance:0,bearing:0,lat:state.observer.lat,lon:state.observer.lon};
    const capped=Math.min(distance,5000);
    const bearing=wrap360(rad2deg(Math.atan2(east,north)));
    const p=destinationPoint(state.observer.lat,state.observer.lon,bearing,capped);
    return {distance:capped,bearing,lat:p.lat,lon:p.lon,rawDistance:distance};
  }

  function analyze() {
    if (!state.observer || !state.astroReady) return;
    const now = new Date();
    const lookaheadSec = Number($('lookahead').value) * 60;
    const margin = Number($('margin').value);
    const out = [];

    for (const plane of state.aircraft) {
      if (!Number.isFinite(plane.altitudeFt) || !Number.isFinite(plane.groundSpeedKt) || !Number.isFinite(plane.trackDeg)) continue;
      const moon = evaluatePlaneBody(plane, Astronomy.Body.Moon, now, state.observer, lookaheadSec, margin);
      const sun = evaluatePlaneBody(plane, Astronomy.Body.Sun, now, state.observer, lookaheadSec, margin);
      if (moon) out.push({ plane, ...moon });
      if (sun) out.push({ plane, ...sun });
    }

    out.sort((a, b) => (b.isHit - a.isHit) || (b.isNear - a.isNear) || a.sep - b.sep || a.t - b.t);
    state.candidates = out.slice(0, 60).map(c => ({ ...c, score: scoreCandidate(c) }));
    state.candidates.forEach(c => { c.spot = perfectSpotFor(c); c.photo = photoMetrics(c); });
    state.candidates.sort((a,b) => (b.isHit-a.isHit) || (b.isNear-a.isNear) || (b.score-a.score) || a.t-b.t);
    updateSummaries();
    renderHero();
    renderCandidates();
    renderTransitMeta();
    renderPro();
    renderIntel();
    renderMap();
    maybeAlert();
  }

  async function fetchAircraft() {
    if (!state.observer) return;
    setLive('loading');
    const radius = Number($('radius').value);
    try {
      const r = await fetch(`/api/aircraft?lat=${encodeURIComponent(state.observer.lat)}&lon=${encodeURIComponent(state.observer.lon)}&radius=${radius}`, { cache: 'no-store' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      state.aircraft = data.aircraft || [];
      state.lastFetchOk = true;
      $('provider').textContent = `${data.provider || 'ADSB'} · élő`;
      $('lastUpdate').textContent = new Date(data.now || Date.now()).toLocaleTimeString('hu-HU');
      setLive('live');
      analyze();
    } catch (e) {
      state.lastFetchOk = false;
      setLive('error', e.message);
      $('provider').textContent = 'ADSB.lol hiba';
      $('lastUpdate').textContent = new Date().toLocaleTimeString('hu-HU');
    }
  }


  async function fetchWeather() {
    if (!state.observer) return;
    try {
      const r = await fetch(`/api/weather?lat=${encodeURIComponent(state.observer.lat)}&lon=${encodeURIComponent(state.observer.lon)}`, { cache:'no-store' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      state.weather = data;
      renderWeather();
      analyze();
    } catch (e) {
      $('weatherText').textContent = 'Időjárási adat nem érhető el';
    }
  }

  function renderWeather() {
    const w = state.weather?.current;
    if (!w) return;
    const cloud = Number(w.cloud_cover ?? 0), vis = Number(w.visibility ?? 0), wind = Number(w.wind_speed_10m ?? 0);
    const score = Math.round(weatherFactor() * 100);
    $('weatherScore').textContent = `${score}/100`;
    $('weatherText').textContent = score >= 80 ? 'kiváló fotós idő' : score >= 60 ? 'jó / változó körülmények' : score >= 40 ? 'közepes körülmények' : 'gyenge fotós idő';
    $('cloudValue').textContent = `${Math.round(cloud)}%`;
    $('visibilityValue').textContent = `${(vis / 1000).toFixed(1)} km`;
    $('windValue').textContent = `${Math.round(wind)} km/h`;
  }

  function renderPro() {
    const c = getPrimaryCandidate();
    if (!c) {
      $('photoAdvice').textContent = 'A legjobb jelölt fotós becslése itt jelenik meg.';
      $('spotMain').textContent = '—';
      $('spotSub').textContent = 'Megbecsüljük, merre érdemes elmozdulni a középpontos tranzithoz.';
      return;
    }
    c.photo = photoMetrics(c);
    c.spot = perfectSpotFor(c);
    const p = c.photo, score = c.score ?? scoreCandidate(c);
    const safety = c.bodyKey === 'sun' ? ' ☀ NAPSZŰRŐ KÖTELEZŐ.' : '';
    $('photoAdvice').innerHTML = `<b>${c.bodyName} · ${escapeHtml(c.plane.flight || c.plane.registration || c.plane.hex)}</b> · fotóesély <b>${score}/100</b> · gép ~${p.apparentDeg.toFixed(3)}° · képszélesség ~${p.framePct.toFixed(1)}% · korong ~${p.bodyPct.toFixed(1)}% a képszélességből.${safety}`;
    if (c.spot && c.spot.distance > 0) {
      $('spotMain').innerHTML = `<span class="spot-distance">${Math.round(c.spot.distance)} m</span> ${bearingText(c.spot.bearing)} (${Math.round(c.spot.bearing)}°)`;
      $('spotSub').textContent = `Becsült elmozdulás a középpontosabb ${c.bodyName.toLowerCase()}-tranzithoz. Nagy távolságnál ez közelítő javaslat.`;
    } else {
      $('spotMain').textContent = '🎯 Már közel középen';
      $('spotSub').textContent = 'A jelenlegi pozíció nagyon közel van a számított optimális vonalhoz.';
    }
  }

  function renderIntel() {
    const arr = getVisibleCandidates().filter(c => c.isHit || c.isNear).slice(0, 8);
    $('intelCount').textContent = String(arr.length);
    $('intelList').innerHTML = arr.length ? arr.map(c => `<div class="intel-item"><div class="intel-row"><div><div class="intel-title">${c.bodyKey === 'moon' ? '🌙' : '☀'} ${escapeHtml(c.plane.flight || c.plane.registration || c.plane.hex)} · ${formatTime(c.t)}</div><div class="intel-sub">${c.bodyName} · ${c.sep.toFixed(3)}° · ${Math.round(c.plane.altitudeFt || 0).toLocaleString('hu-HU')} ft · ${c.spot && c.spot.distance ? `Perfect Spot ${Math.round(c.spot.distance)} m ${bearingText(c.spot.bearing)}` : 'hely megfelelő'}</div></div><div class="score ${c.score < 55 ? 'low' : c.score < 75 ? 'mid' : ''}">${c.score}</div></div><div class="score-bar"><i style="width:${c.score}%"></i></div></div>`).join('') : '<div class="empty">Nincs közeli, rangsorolható esemény.</div>';
    renderSavedSpots();
    renderHistory();
  }

  function renderSavedSpots() {
    $('savedSpots').innerHTML = state.savedSpots.length ? state.savedSpots.slice().reverse().map(x => `<div class="intel-item"><div class="intel-title">★ ${escapeHtml(x.name)}</div><div class="intel-sub">${x.lat.toFixed(5)}, ${x.lon.toFixed(5)} · ${new Date(x.time).toLocaleString('hu-HU')}</div></div>`).join('') : '<div class="empty">Még nincs mentett hely.</div>';
  }

  function renderHistory() {
    $('historyList').innerHTML = state.history.length ? state.history.slice().reverse().slice(0, 12).map(x => `<div class="intel-item"><div class="intel-title">${x.body === 'Hold' ? '🌙' : '☀'} ${escapeHtml(x.flight)} · ${x.score}/100</div><div class="intel-sub">${new Date(x.time).toLocaleString('hu-HU')} · eltérés ${Number(x.sep).toFixed(3)}°</div></div>`).join('') : '<div class="empty">Még nincs naplózott esemény.</div>';
  }

  function ensureMap() {
    if (state.map || !window.L) return;
    state.map = L.map('map', { zoomControl:true }).setView([47.5, 19.0], 7);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom:18, attribution:'&copy; OpenStreetMap contributors' }).addTo(state.map);
    state.mapLayer = L.layerGroup().addTo(state.map);
  }

  function planeIcon(c) {
    const bg = c?.bodyKey === 'moon' ? '#dceeff' : c?.bodyKey === 'sun' ? '#ffc857' : '#4be3ff';
    return L.divIcon({ className:'', html:`<div class="target-icon" style="border-color:${bg};box-shadow:0 0 12px ${bg}80">✈</div>`, iconSize:[28,28], iconAnchor:[14,14] });
  }

  function renderMap() {
    ensureMap();
    if (!state.map || !state.observer) return;
    state.mapLayer.clearLayers();
    L.circleMarker([state.observer.lat, state.observer.lon], { radius:7, weight:2, color:'#62e6a7', fillColor:'#62e6a7', fillOpacity:.8 }).bindPopup('<b>📍 Saját helyzet</b>').addTo(state.mapLayer);
    const visible = getVisibleCandidates(), selected = getPrimaryCandidate(), byHex = new Map();
    visible.slice(0, 30).forEach(c => { if (!byHex.has(c.plane.hex) || c.score > (byHex.get(c.plane.hex)?.score || 0)) byHex.set(c.plane.hex, c); });
    const planes = state.showAllPlanes ? state.aircraft.slice(0, 120) : Array.from(byHex.values()).map(c => c.plane);
    planes.forEach(pl => {
      const c = byHex.get(pl.hex), pos = aircraftHorizontal(pl, state.observer, 0);
      if (!pos) return;
      const m = L.marker([pos.lat, pos.lon], { icon:planeIcon(c) }).addTo(state.mapLayer);
      m.bindPopup(`<div class="map-popup"><b>${escapeHtml(pl.flight || pl.registration || pl.hex)}</b><br><small>${escapeHtml(pl.type || '')} · ${Math.round(pl.altitudeFt || 0).toLocaleString('hu-HU')} ft · ${formatKmh(pl.groundSpeedKt)}</small>${c ? `<br>${c.bodyKey === 'moon' ? '🌙' : '☀'} ${c.bodyName} · <span class="map-score">${c.score}/100</span> · ETA ${formatTime(c.t)}` : ''}</div>`);
      if (c && (c.isHit || c.isNear)) {
        const p2 = destinationPoint(pos.lat, pos.lon, pl.trackDeg, pl.groundSpeedKt * KT_TO_MPS * Math.min(c.t + 60, 600));
        L.polyline([[pos.lat, pos.lon], [p2.lat, p2.lon]], { weight:2, opacity:.7, dashArray:'8 8', color:c.bodyKey === 'moon' ? '#dceeff' : '#ffc857' }).addTo(state.mapLayer);
      }
    });
    if (selected?.spot) {
      L.marker([selected.spot.lat, selected.spot.lon], { icon:L.divIcon({ className:'', html:'<div class="spot-icon">🎯</div>', iconSize:[26,26], iconAnchor:[13,13] }) }).bindPopup(`<b>Perfect Spot</b><br>${Math.round(selected.spot.distance)} m ${bearingText(selected.spot.bearing)}`).addTo(state.mapLayer);
      L.polyline([[state.observer.lat, state.observer.lon], [selected.spot.lat, selected.spot.lon]], { color:'#62e6a7', weight:3, dashArray:'5 7' }).addTo(state.mapLayer);
    }
  }

  function setLive(mode, detail = '') {
    const d = $('liveDot'), t = $('liveText');
    d.className = 'dot ' + (mode === 'live' ? 'live' : mode === 'error' ? 'err' : 'idle');
    t.textContent = mode === 'live' ? 'élő adatok' : mode === 'loading' ? 'frissítés…' : mode === 'error' ? `adatforrás hiba${detail ? ' · ' + detail : ''}` : 'helyzetre vár';
  }

  function updateCelestialNow() {
    if (!state.observer || !state.astroReady) return;
    const now = new Date();
    const sun = bodyHorizontal(Astronomy.Body.Sun, now, state.observer);
    const moon = bodyHorizontal(Astronomy.Body.Moon, now, state.observer);
    if (sun) {
      $('sunValue').textContent = `${sun.az.toFixed(1)}° / ${sun.alt.toFixed(1)}°`;
      $('sunSub').textContent = sun.alt > 0 ? 'horizont felett' : 'horizont alatt';
    }
    if (moon) {
      $('moonValue').textContent = `${moon.az.toFixed(1)}° / ${moon.alt.toFixed(1)}°`;
      $('moonSub').textContent = moon.alt > 0 ? `korongsugár ~${moon.radiusDeg.toFixed(3)}°` : 'horizont alatt';
    }
  }

  function formatTime(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  function formatClock(d) { return d.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  function formatNm(m) { return `${(m * M_TO_NM).toFixed(1)} NM`; }
  function formatKmh(kt) { return Number.isFinite(kt) ? `${Math.round(kt * 1.852)} km/h` : '—'; }

  function renderHero() {
    const primary = getPrimaryCandidate();
    const visible = getVisibleCandidates();
    const activeBodyPos = state.observer && state.astroReady
      ? bodyHorizontal(state.targetMode === 'sun' ? Astronomy.Body.Sun : Astronomy.Body.Moon, new Date(), state.observer)
      : null;

    if (!primary) {
      $('nextTarget').innerHTML = `<span class="moon-glyph">${state.targetMode === 'sun' ? '☀' : state.targetMode === 'moon' ? '◐' : '◐'}</span> Nincs biztos találat`;
      $('countdown').textContent = '--:--';
      if (state.targetMode !== 'auto' && activeBodyPos && activeBodyPos.alt < 0) {
        $('nextMeta').textContent = `A ${getBodyLabelForMode().toLowerCase()} jelenleg horizont alatt van, ezért most nem fotózható tranzit.`;
      } else if (visible[0]) {
        $('nextMeta').textContent = `Legközelebbi jelölt: ${visible[0].plane.flight || visible[0].plane.registration || visible[0].plane.hex} · ${visible[0].bodyName} · eltérés ${visible[0].sep.toFixed(2)}°.`;
      } else {
        $('nextMeta').textContent = 'A jelenlegi előrejelzési ablakban nincs korongot metsző vagy közeli pálya.';
      }
      return;
    }

    $('nextTarget').innerHTML = `<span class="moon-glyph">${primary.bodyKey === 'moon' ? '◐' : '☀'}</span> ${primary.bodyName}-tranzit figyelés`;
    $('countdown').textContent = formatTime((primary.eventTime - Date.now()) / 1000);
    $('nextMeta').textContent = `${primary.plane.flight || primary.plane.registration || primary.plane.hex} · várható: ${formatClock(primary.eventTime)} · minimum eltérés: ${primary.sep.toFixed(3)}° · géptáv: ${formatNm(primary.ac.rangeM)} · égitest azimut/magasság: ${primary.celestial.az.toFixed(1)}° / ${primary.celestial.alt.toFixed(1)}°`;
  }

  function renderCandidates() {
    const list = $('candidateList');
    const visible = getVisibleCandidates();
    $('planeCount').textContent = `${visible.length} jelölt / ${state.aircraft.length} gép`;
    if (!visible.length) {
      list.innerHTML = `<div class="empty">Nincs értékelhető ${state.targetMode === 'auto' ? 'Nap/Hold' : getBodyLabelForMode().toLowerCase()}-közeli repülőgép a jelenlegi keresési körben.</div>`;
      return;
    }

    list.innerHTML = visible.slice(0, 12).map(c => {
      const name = c.plane.flight || c.plane.registration || c.plane.hex || 'ismeretlen';
      const status = c.isHit ? 'TALÁLAT' : c.isNear ? 'KÖZEL' : 'FIGYELVE';
      const cls = c.isHit ? 'hit' : c.isNear ? 'near' : 'miss';
      return `<div class="candidate ${c.isHit || c.isNear ? 'hot' : ''}">
        <div>
          <div class="plane-name">✈ ${escapeHtml(name)} <span class="body-chip ${c.bodyKey}">${c.bodyKey === 'moon' ? '🌙 HOLD' : '☀ NAP'}</span></div>
          <div class="plane-sub">${escapeHtml(c.plane.type || c.plane.registration || c.plane.hex)} · ${formatKmh(c.plane.groundSpeedKt)} · irány ${Number.isFinite(c.plane.trackDeg) ? Math.round(c.plane.trackDeg) + '°' : '—'}</div>
        </div>
        <div class="metric"><small>minimum</small><b>${c.sep.toFixed(3)}°</b></div>
        <div class="metric"><small>ETA</small><b>${formatTime(c.t)}</b></div>
        <div class="metric"><small>táv / mag.</small><b>${formatNm(c.ac.rangeM)} · ${c.plane.altitudeFt ? Math.round(c.plane.altitudeFt).toLocaleString('hu-HU') + ' ft' : '—'}</b></div>
        <div class="badge ${cls}">${status}</div>
      </div>`;
    }).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  }

  function drawDial() {
    const canvas = $('skyDial'), ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2, r = 165;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = '#20445f';
    ctx.lineWidth = 1;
    for (let rr of [55, 110, 165]) { ctx.beginPath(); ctx.arc(0, 0, rr, 0, Math.PI * 2); ctx.stroke(); }
    for (let a = 0; a < 360; a += 30) {
      const x = Math.sin(deg2rad(a)) * r, y = -Math.cos(deg2rad(a)) * r;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(x, y); ctx.globalAlpha = a % 90 === 0 ? .38 : .14; ctx.stroke();
    }
    ctx.globalAlpha = 1; ctx.fillStyle = '#86a0b5'; ctx.font = 'bold 13px Arial'; ctx.textAlign = 'center';
    ctx.fillText('É', 0, -183); ctx.fillText('K', 183, 4); ctx.fillText('D', 0, 193); ctx.fillText('NY', -183, 4);

    const toDial = (pos) => {
      if (!pos || pos.alt < 0) return null;
      const rr = r * (1 - clamp(pos.alt, 0, 90) / 90), a = deg2rad(pos.az);
      return { x: Math.sin(a) * rr, y: -Math.cos(a) * rr };
    };

    const plotBody = (pos, color, label, active) => {
      const p = toDial(pos); if (!p) return;
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = active ? 24 : 15;
      ctx.beginPath(); ctx.arc(p.x, p.y, active ? 9 : 7, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0; ctx.fillStyle = '#dceeff'; ctx.font = '11px Arial'; ctx.fillText(label, p.x, p.y - 14);
      if (active) { ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, 14, 0, Math.PI * 2); ctx.stroke(); }
    };

    if (state.observer && state.astroReady) {
      const now = new Date();
      const sunPos = bodyHorizontal(Astronomy.Body.Sun, now, state.observer);
      const moonPos = bodyHorizontal(Astronomy.Body.Moon, now, state.observer);
      plotBody(sunPos, '#ffd166', 'Nap', state.targetMode === 'sun');
      plotBody(moonPos, '#dceeff', 'Hold', state.targetMode === 'moon');
    }

    const c = getPrimaryCandidate();
    if (c && state.observer) {
      const windowSec = 28;
      const pts = [];
      for (let dt = -windowSec; dt <= windowSec; dt += 2) {
        const t = clamp(c.t + dt, 0, Number($('lookahead').value) * 60);
        const ac = aircraftHorizontal(c.plane, state.observer, t);
        const point = toDial(ac);
        if (point) pts.push({ ...point, t });
      }
      if (pts.length > 1) {
        ctx.save();
        ctx.strokeStyle = c.bodyKey === 'moon' ? '#dceeff' : '#ffc857';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 7]);
        ctx.lineDashOffset = -(state.animationTick / 42);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        pts.slice(1).forEach(p => ctx.lineTo(p.x, p.y));
        ctx.stroke();
        ctx.restore();
      }

      const currentAc = aircraftHorizontal(c.plane, state.observer, 0);
      const currentPt = toDial(currentAc) || toDial(c.ac);
      if (currentPt) {
        ctx.fillStyle = '#4be3ff'; ctx.shadowColor = '#4be3ff'; ctx.shadowBlur = 18;
        ctx.beginPath(); ctx.arc(currentPt.x, currentPt.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
        ctx.fillStyle = '#dceeff'; ctx.font = '11px Arial';
        ctx.fillText(c.plane.flight || 'gép', currentPt.x, currentPt.y - 12);
      }
    }
    ctx.restore();
  }

  function drawTransitView() {
    const canvas = $('transitCanvas');
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
    ctx.clearRect(0, 0, w, h);

    const c = getPrimaryCandidate();
    if (!c || !state.observer) {
      ctx.fillStyle = '#0d1c2c';
      ctx.beginPath(); ctx.arc(cx, cy, 150, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#1b3c52'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#86a0b5'; ctx.textAlign = 'center'; ctx.font = 'bold 18px Arial'; ctx.fillText('Nincs kiválasztott tranzitjelölt', cx, cy - 8);
      ctx.font = '13px Arial'; ctx.fillText('A Hold / Nap és a repülő relatív pályája itt fog megjelenni.', cx, cy + 18);
      $('transitBadge').textContent = 'nincs jelölt';
      return;
    }

    const spanSec = 32;
    const samples = [];
    let maxAbs = 0.9;
    for (let dt = -spanSec; dt <= spanSec; dt += 1) {
      const t = clamp(c.t + dt, 0, Number($('lookahead').value) * 60);
      const ac = aircraftHorizontal(c.plane, state.observer, t);
      const cel = bodyHorizontal(c.body, new Date(Date.now() + t * 1000), state.observer);
      if (!ac || !cel) continue;
      const dx = signedAngleDiff(ac.az, cel.az) * Math.cos(deg2rad(Math.max(-80, Math.min(80, cel.alt))));
      const dy = ac.alt - cel.alt;
      maxAbs = Math.max(maxAbs, Math.abs(dx), Math.abs(dy), c.hitLimit * 2.4);
      samples.push({ dx, dy, t });
    }

    const windowDeg = clamp(maxAbs * 1.25, 0.8, 3.2);
    const radiusPx = 165;
    const scale = radiusPx / windowDeg;
    const bodyColor = c.bodyKey === 'moon' ? '#dceeff' : '#ffc857';
    const bodyRadius = Math.max(14, c.celestial.radiusDeg * scale);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = '#1d3950';
    ctx.lineWidth = 1;
    for (let rr of [radiusPx / 3, radiusPx * 2 / 3, radiusPx]) { ctx.beginPath(); ctx.arc(0, 0, rr, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(-radiusPx, 0); ctx.lineTo(radiusPx, 0); ctx.moveTo(0, -radiusPx); ctx.lineTo(0, radiusPx); ctx.stroke();

    ctx.fillStyle = bodyColor;
    ctx.shadowColor = bodyColor; ctx.shadowBlur = 26;
    ctx.beginPath(); ctx.arc(0, 0, bodyRadius, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    if (c.bodyKey === 'moon') {
      ctx.fillStyle = '#0d1c2c';
      ctx.beginPath(); ctx.arc(bodyRadius * 0.32, 0, bodyRadius * 0.9, -Math.PI / 2, Math.PI / 2, false); ctx.fill();
    }
    ctx.strokeStyle = '#ffffff50'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(0, 0, bodyRadius, 0, Math.PI * 2); ctx.stroke();

    if (samples.length > 1) {
      ctx.save();
      ctx.strokeStyle = bodyColor;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([12, 8]);
      ctx.lineDashOffset = -(state.animationTick / 35);
      ctx.beginPath();
      ctx.moveTo(samples[0].dx * scale, -samples[0].dy * scale);
      samples.slice(1).forEach(p => ctx.lineTo(p.dx * scale, -p.dy * scale));
      ctx.stroke();
      ctx.restore();

      const hitIndex = samples.reduce((best, p, idx) => Math.hypot(p.dx, p.dy) < Math.hypot(samples[best].dx, samples[best].dy) ? idx : best, 0);
      const phase = c.eventTime > Date.now()
        ? clamp((Date.now() - (c.eventTime.getTime() - spanSec * 1000)) / (spanSec * 2000), 0, 1)
        : ((state.animationTick / 1600) % 1);
      const animIndex = clamp(Math.round(phase * (samples.length - 1)), 0, samples.length - 1);
      const animPt = samples[animIndex];
      const hitPt = samples[hitIndex];

      ctx.fillStyle = '#4be3ff';
      ctx.shadowColor = '#4be3ff'; ctx.shadowBlur = 18;
      ctx.beginPath(); ctx.arc(animPt.dx * scale, -animPt.dy * scale, 7, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#9fe8ff'; ctx.font = '11px Arial'; ctx.textAlign = 'center';
      ctx.fillText(c.plane.flight || c.plane.registration || 'gép', animPt.dx * scale, -animPt.dy * scale - 14);

      ctx.strokeStyle = '#ffffff90'; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.arc(hitPt.dx * scale, -hitPt.dy * scale, 10, 0, Math.PI * 2); ctx.stroke();
    }

    ctx.fillStyle = '#86a0b5';
    ctx.font = '12px Arial'; ctx.textAlign = 'left'; ctx.fillText(`bal/jobb: azimut eltérés`, -radiusPx, radiusPx + 20);
    ctx.textAlign = 'right'; ctx.fillText(`fel/le: magasság eltérés`, radiusPx, radiusPx + 20);
    ctx.restore();

    $('transitBadge').textContent = `${c.bodyName} · ${c.isHit ? 'találat' : c.isNear ? 'közel' : 'figyelve'}`;
  }

  function renderTransitMeta() {
    const c = getPrimaryCandidate();
    $('transitTitle').textContent = state.targetMode === 'auto' ? 'Az aktuális legjobb célpont környezete' : `${getBodyLabelForMode()} tranzit-gömb`;
    if (!c) {
      $('transitMeta').textContent = 'A kiválasztott Hold- vagy Nap-jelölt várható áthaladása itt jelenik meg animált vonallal.';
      return;
    }
    $('transitMeta').textContent = `${c.bodyName} célpont · ${c.plane.flight || c.plane.registration || c.plane.hex} · várható idő: ${formatClock(c.eventTime)} · ETA: ${formatTime(c.t)} · minimum eltérés: ${c.sep.toFixed(3)}° · sebesség: ${formatKmh(c.plane.groundSpeedKt)} · irány: ${Number.isFinite(c.plane.trackDeg) ? Math.round(c.plane.trackDeg) + '°' : '—'}.`;
  }

  function beep() {
    if (!state.sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ac = new AudioCtx();
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(.0001, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(.12, ac.currentTime + .02);
      g.gain.exponentialRampToValueAtTime(.0001, ac.currentTime + .35);
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + .38);
    } catch (_) { }
  }

  function maybeAlert() {
    const e = state.nextEvent;
    if (!e) {
      $('alertState').textContent = 'készenlét';
      return;
    }
    const sec = (e.eventTime - Date.now()) / 1000;
    const key = `${e.plane.hex}-${e.bodyName}-${Math.round(e.eventTime.getTime() / 10000)}`;
    if (sec > 0 && sec < 60) {
      $('alertState').textContent = `RIASZTÁS: ${e.bodyName} ${Math.round(sec)} mp`;
      if (state.lastAlertKey !== key) { state.lastAlertKey = key; beep(); }
    } else {
      $('alertState').textContent = `${e.bodyName} figyelés`; 
    }
    if (sec <= 1 && sec >= -3 && !state.history.some(x => x.key === key)) {
      state.history.push({ key, body:e.bodyName, flight:e.plane.flight||e.plane.registration||e.plane.hex, score:e.score||scoreCandidate(e), sep:e.sep, time:e.eventTime.getTime() });
      state.history = state.history.slice(-50);
      localStorage.setItem('skytransit.history', JSON.stringify(state.history));
      renderHistory();
    }
  }

  function startPolling() {
    clearInterval(state.timer);
    const ms = Number($('interval').value) * 1000;
    state.timer = setInterval(fetchAircraft, ms);
  }

  function locate() {
    if (!navigator.geolocation) { setLive('error', 'GPS nem támogatott'); return; }
    $('locateBtn').textContent = 'GPS keresés…';
    navigator.geolocation.getCurrentPosition(pos => {
      state.observer = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        altM: Number.isFinite(pos.coords.altitude) ? pos.coords.altitude : 0,
        accuracy: pos.coords.accuracy
      };
      $('gpsValue').textContent = `${state.observer.lat.toFixed(5)}, ${state.observer.lon.toFixed(5)}`;
      $('gpsAcc').textContent = `pontosság: ±${Math.round(pos.coords.accuracy)} m`;
      $('locateBtn').textContent = 'GPS frissítése';
      updateCelestialNow();
      fetchAircraft();
      fetchWeather();
      startPolling();
    }, err => {
      $('locateBtn').textContent = 'GPS használata';
      setLive('error', err.message);
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 });
  }

  function setMode(mode) {
    state.targetMode = mode;
    ['modeAuto', 'modeMoon', 'modeSun'].forEach(id => $(id).classList.remove('active'));
    $(mode === 'auto' ? 'modeAuto' : mode === 'moon' ? 'modeMoon' : 'modeSun').classList.add('active');
    updateSummaries();
    renderHero();
    renderCandidates();
    renderTransitMeta();
  }

  function wire() {
    $('locateBtn').addEventListener('click', locate);
    $('refreshBtn').addEventListener('click', fetchAircraft);
    $('soundBtn').addEventListener('click', () => {
      state.sound = !state.sound;
      $('soundBtn').textContent = `🔔 Hang: ${state.sound ? 'be' : 'ki'}`;
      if (state.sound) beep();
    });
    $('modeAuto').addEventListener('click', () => setMode('auto'));
    $('modeMoon').addEventListener('click', () => setMode('moon'));
    $('modeSun').addEventListener('click', () => setMode('sun'));

    const bind = (id, label, fmt, reanalyze = true) => $(id).addEventListener('input', () => {
      $(label).textContent = fmt($(id).value);
      if (id === 'interval') startPolling();
      if (id === 'radius' && state.observer) fetchAircraft();
      if (reanalyze) analyze();
    });
    bind('radius', 'radiusLabel', v => v, false);
    bind('lookahead', 'lookaheadLabel', v => v);
    bind('margin', 'marginLabel', v => Number(v).toFixed(2));
    bind('interval', 'intervalLabel', v => v, false);
    $('focal').addEventListener('input', () => { $('focalLabel').textContent = $('focal').value; renderPro(); });
    $('sensor').addEventListener('change', renderPro);
    $('qualityTarget').addEventListener('change', renderPro);
    $('centerMapBtn').addEventListener('click', () => { if (state.map && state.observer) state.map.setView([state.observer.lat, state.observer.lon], 10); });
    $('toggleAllPlanesBtn').addEventListener('click', () => { state.showAllPlanes = !state.showAllPlanes; $('toggleAllPlanesBtn').textContent = `Minden gép: ${state.showAllPlanes ? 'be' : 'ki'}`; renderMap(); });
    $('saveSpotBtn').addEventListener('click', () => { const c = getPrimaryCandidate(), sp = c?.spot || state.observer; if (!sp) return; state.savedSpots.push({ name:c ? `${c.bodyName} · ${c.plane.flight || c.plane.registration || c.plane.hex}` : 'Saját hely', lat:sp.lat, lon:sp.lon, time:Date.now() }); localStorage.setItem('skytransit.savedSpots', JSON.stringify(state.savedSpots)); renderSavedSpots(); });
    $('clearSpotsBtn').addEventListener('click', () => { state.savedSpots = []; localStorage.removeItem('skytransit.savedSpots'); renderSavedSpots(); });
    $('clearHistoryBtn').addEventListener('click', () => { state.history = []; localStorage.removeItem('skytransit.history'); renderHistory(); });
  }

  function waitAstro() {
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (window.Astronomy) {
        clearInterval(t);
        state.astroReady = true;
        $('astroBadge').textContent = 'Astronomy Engine: aktív';
        $('astroBadge').className = 'pill ok';
        updateCelestialNow();
        analyze();
      } else if (tries > 50) {
        clearInterval(t);
        $('astroBadge').textContent = 'Astronomy Engine: nem érhető el';
        $('astroBadge').className = 'pill warn';
      }
    }, 100);
  }

  function animate(ts) {
    state.animationTick = ts || 0;
    drawDial();
    drawTransitView();
    requestAnimationFrame(animate);
  }

  wire();
  waitAstro();
  ensureMap();
  renderSavedSpots();
  renderHistory();
  setMode('auto');
  requestAnimationFrame(animate);
  setInterval(() => { updateCelestialNow(); renderHero(); maybeAlert(); }, 1000);
})();
