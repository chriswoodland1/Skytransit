(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    observer: null,
    aircraft: [],
    candidates: [],
    timer: null,
    countdownTimer: null,
    nextEvent: null,
    sound: true,
    lastAlertKey: null,
    astroReady: false
  };

  const R_EARTH = 6371000;
  const FT_TO_M = 0.3048;
  const KT_TO_MPS = 0.514444;
  const FPM_TO_MPS = 0.00508;
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;

  function wrap360(x) { return ((x % 360) + 360) % 360; }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function deg2rad(x) { return x * DEG; }
  function rad2deg(x) { return x * RAD; }
  function angularSep(aAz, aAlt, bAz, bAlt) {
    const a1 = deg2rad(aAlt), a2 = deg2rad(bAlt), dAz = deg2rad(aAz - bAz);
    return rad2deg(Math.acos(clamp(Math.sin(a1)*Math.sin(a2)+Math.cos(a1)*Math.cos(a2)*Math.cos(dAz), -1, 1)));
  }

  function destinationPoint(lat, lon, bearingDeg, distanceM) {
    const p1 = deg2rad(lat), l1 = deg2rad(lon), br = deg2rad(bearingDeg), d = distanceM / R_EARTH;
    const p2 = Math.asin(Math.sin(p1)*Math.cos(d) + Math.cos(p1)*Math.sin(d)*Math.cos(br));
    const l2 = l1 + Math.atan2(Math.sin(br)*Math.sin(d)*Math.cos(p1), Math.cos(d)-Math.sin(p1)*Math.sin(p2));
    return { lat: rad2deg(p2), lon: ((rad2deg(l2)+540)%360)-180 };
  }

  function geodeticToEcef(lat, lon, altM) {
    // WGS84 ellipsoid.
    const a = 6378137.0, e2 = 6.69437999014e-3;
    const p = deg2rad(lat), l = deg2rad(lon), sp = Math.sin(p), cp = Math.cos(p);
    const N = a / Math.sqrt(1 - e2*sp*sp);
    return {
      x:(N+altM)*cp*Math.cos(l),
      y:(N+altM)*cp*Math.sin(l),
      z:(N*(1-e2)+altM)*sp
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
    const dx = ac.x-ob.x, dy = ac.y-ob.y, dz = ac.z-ob.z;
    const lat0 = deg2rad(observer.lat), lon0 = deg2rad(observer.lon);
    const east = -Math.sin(lon0)*dx + Math.cos(lon0)*dy;
    const north = -Math.sin(lat0)*Math.cos(lon0)*dx - Math.sin(lat0)*Math.sin(lon0)*dy + Math.cos(lat0)*dz;
    const up = Math.cos(lat0)*Math.cos(lon0)*dx + Math.cos(lat0)*Math.sin(lon0)*dy + Math.sin(lat0)*dz;
    const range = Math.sqrt(east*east+north*north+up*up);
    return { az: wrap360(rad2deg(Math.atan2(east,north))), alt: rad2deg(Math.asin(up/range)), rangeM: range, lat:p.lat, lon:p.lon, altM };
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
    return { az: hor.azimuth, alt: hor.altitude, radiusDeg, distAu:eq.dist };
  }

  function evaluatePlaneBody(plane, body, now, observer, lookaheadSec, marginDeg) {
    let best = null;
    const coarseStep = lookaheadSec <= 180 ? 1 : 2;
    for (let t=0; t<=lookaheadSec; t+=coarseStep) {
      const ac = aircraftHorizontal(plane, observer, t);
      if (!ac || ac.alt < -2) continue;
      const celestial = bodyHorizontal(body, new Date(now.getTime()+t*1000), observer);
      if (!celestial || celestial.alt < -2) continue;
      const sep = angularSep(ac.az, ac.alt, celestial.az, celestial.alt);
      if (!best || sep < best.sep) best = { t, sep, ac, celestial };
    }
    if (!best) return null;

    // Refine around the coarse minimum to 0.1 s.
    let refined = best;
    for (let t=Math.max(0,best.t-coarseStep); t<=Math.min(lookaheadSec,best.t+coarseStep); t+=0.1) {
      const ac = aircraftHorizontal(plane, observer, t);
      const celestial = bodyHorizontal(body, new Date(now.getTime()+t*1000), observer);
      if (!ac || !celestial) continue;
      const sep = angularSep(ac.az, ac.alt, celestial.az, celestial.alt);
      if (sep < refined.sep) refined = { t, sep, ac, celestial };
    }
    refined.bodyName = body === Astronomy.Body.Moon ? 'Hold' : 'Nap';
    refined.body = body;
    refined.hitLimit = refined.celestial.radiusDeg + marginDeg;
    refined.isHit = refined.sep <= refined.hitLimit;
    refined.isNear = !refined.isHit && refined.sep <= Math.max(1.2, refined.hitLimit*3);
    refined.eventTime = new Date(now.getTime()+refined.t*1000);
    return refined;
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
      const best = [moon,sun].filter(Boolean).sort((a,b) => a.sep-b.sep)[0];
      if (best) out.push({ plane, ...best });
    }
    out.sort((a,b) => (b.isHit-a.isHit) || (b.isNear-a.isNear) || a.sep-b.sep || a.t-b.t);
    state.candidates = out.slice(0,20);
    state.nextEvent = out.filter(x => x.isHit && x.t >= 0.2).sort((a,b)=>a.t-b.t)[0] || null;
    renderCandidates();
    renderHero();
    drawDial();
    maybeAlert();
  }

  async function fetchAircraft() {
    if (!state.observer) return;
    setLive('loading');
    const radius = Number($('radius').value);
    try {
      const r = await fetch(`/api/aircraft?lat=${encodeURIComponent(state.observer.lat)}&lon=${encodeURIComponent(state.observer.lon)}&radius=${radius}`, { cache:'no-store' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      state.aircraft = data.aircraft || [];
      $('provider').textContent = `${data.provider || 'ADSB'} · élő`;
      $('lastUpdate').textContent = new Date(data.now || Date.now()).toLocaleTimeString('hu-HU');
      $('planeCount').textContent = `${state.aircraft.length} gép`;
      setLive('live');
      analyze();
    } catch (e) {
      setLive('error', e.message);
      $('provider').textContent = 'ADSB.lol hiba';
      $('lastUpdate').textContent = new Date().toLocaleTimeString('hu-HU');
    }
  }

  function setLive(mode, detail='') {
    const d=$('liveDot'), t=$('liveText');
    d.className='dot '+(mode==='live'?'live':mode==='error'?'err':'idle');
    t.textContent = mode==='live' ? 'élő adatok' : mode==='loading' ? 'frissítés…' : mode==='error' ? `adatforrás hiba${detail?' · '+detail:''}` : 'helyzetre vár';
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
      $('moonSub').textContent = `korongsugár ~${moon.radiusDeg.toFixed(3)}°`;
    }
  }

  function formatTime(sec) {
    sec=Math.max(0,Math.round(sec)); const m=Math.floor(sec/60), s=sec%60; return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }
  function formatClock(d){ return d.toLocaleTimeString('hu-HU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}); }

  function renderHero() {
    const ev=state.nextEvent;
    if (!ev) {
      $('nextTarget').innerHTML='<span class="moon-glyph">◐</span> Nincs biztos találat';
      $('countdown').textContent='--:--';
      const near=state.candidates.find(x=>x.isNear);
      $('nextMeta').textContent = near ? `Legközelebbi jelölt: ${near.plane.flight || near.plane.registration || near.plane.hex} · ${near.bodyName} · eltérés ${near.sep.toFixed(2)}°` : 'A jelenlegi előrejelzési ablakban nincs korongot metsző pálya.';
      return;
    }
    $('nextTarget').innerHTML=`<span class="moon-glyph">${ev.bodyName==='Hold'?'◐':'☀'}</span> ${ev.bodyName}-tranzit`;
    const sec=(ev.eventTime-Date.now())/1000;
    $('countdown').textContent=formatTime(sec);
    $('nextMeta').textContent=`${ev.plane.flight || ev.plane.registration || ev.plane.hex} · ${formatClock(ev.eventTime)} · eltérés ${ev.sep.toFixed(3)}° · azimut ${ev.celestial.az.toFixed(1)}° · magasság ${ev.celestial.alt.toFixed(1)}°`;
  }

  function renderCandidates() {
    const list=$('candidateList');
    if (!state.candidates.length) { list.innerHTML='<div class="empty">Nincs értékelhető repülőgép a jelenlegi keresési körben.</div>'; return; }
    list.innerHTML=state.candidates.slice(0,12).map(c=>{
      const name=c.plane.flight||c.plane.registration||c.plane.hex||'ismeretlen';
      const status=c.isHit?'TALÁLAT':c.isNear?'KÖZEL':'figyelve';
      const cls=c.isHit?'hit':c.isNear?'near':'miss';
      return `<div class="candidate ${c.isHit||c.isNear?'hot':''}">
        <div><div class="plane-name">✈ ${escapeHtml(name)}</div><div class="plane-sub">${escapeHtml(c.plane.type||c.plane.registration||c.plane.hex)} · ${c.bodyName}</div></div>
        <div class="metric"><small>minimum</small><b>${c.sep.toFixed(3)}°</b></div>
        <div class="metric"><small>ETA</small><b>${formatTime(c.t)}</b></div>
        <div class="metric"><small>magasság</small><b>${c.plane.altitudeFt?Math.round(c.plane.altitudeFt).toLocaleString('hu-HU')+' ft':'—'}</b></div>
        <div class="badge ${cls}">${status}</div>
      </div>`;
    }).join('');
  }

  function escapeHtml(s){return String(s).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));}

  function drawDial() {
    const canvas=$('skyDial'), ctx=canvas.getContext('2d'), w=canvas.width, h=canvas.height, cx=w/2, cy=h/2, r=165;
    ctx.clearRect(0,0,w,h);
    ctx.save(); ctx.translate(cx,cy);
    ctx.strokeStyle='#20445f'; ctx.lineWidth=1;
    for (let rr of [55,110,165]){ctx.beginPath();ctx.arc(0,0,rr,0,Math.PI*2);ctx.stroke();}
    for(let a=0;a<360;a+=30){const x=Math.sin(deg2rad(a))*r,y=-Math.cos(deg2rad(a))*r;ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(x,y);ctx.globalAlpha=a%90===0?.38:.14;ctx.stroke();}
    ctx.globalAlpha=1;ctx.fillStyle='#86a0b5';ctx.font='bold 13px Arial';ctx.textAlign='center';ctx.fillText('É',0,-183);ctx.fillText('K',183,4);ctx.fillText('D',0,193);ctx.fillText('NY',-183,4);
    const plot=(pos,color,label,size=7)=>{if(!pos||pos.alt<0)return;const rr=r*(1-clamp(pos.alt,0,90)/90),a=deg2rad(pos.az),x=Math.sin(a)*rr,y=-Math.cos(a)*rr;ctx.fillStyle=color;ctx.shadowColor=color;ctx.shadowBlur=15;ctx.beginPath();ctx.arc(x,y,size,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;ctx.fillStyle='#dceeff';ctx.font='11px Arial';ctx.fillText(label,x,y-12);};
    if(state.observer&&state.astroReady){const now=new Date();plot(bodyHorizontal(Astronomy.Body.Sun,now,state.observer),'#ffd166','Nap',8);plot(bodyHorizontal(Astronomy.Body.Moon,now,state.observer),'#dceeff','Hold',7);}
    const c=state.nextEvent||state.candidates[0]; if(c) plot(c.ac,'#4be3ff',c.plane.flight||'gép',6);
    ctx.restore();
  }

  function beep() {
    if(!state.sound)return;
    try{const AudioCtx=window.AudioContext||window.webkitAudioContext;const ac=new AudioCtx();const o=ac.createOscillator(),g=ac.createGain();o.frequency.value=880;g.gain.setValueAtTime(.0001,ac.currentTime);g.gain.exponentialRampToValueAtTime(.12,ac.currentTime+.02);g.gain.exponentialRampToValueAtTime(.0001,ac.currentTime+.35);o.connect(g);g.connect(ac.destination);o.start();o.stop(ac.currentTime+.38);}catch(_){ }
  }

  function maybeAlert(){
    const e=state.nextEvent;if(!e)return;const sec=(e.eventTime-Date.now())/1000;const key=`${e.plane.hex}-${e.bodyName}-${Math.round(e.eventTime.getTime()/10000)}`;
    if(sec>0&&sec<60&&state.lastAlertKey!==key){state.lastAlertKey=key;beep();$('alertState').textContent=`RIASZTÁS: ${e.bodyName} ${Math.round(sec)} mp`;}
  }

  function startPolling(){clearInterval(state.timer);const ms=Number($('interval').value)*1000;state.timer=setInterval(fetchAircraft,ms);}

  function locate(){
    if(!navigator.geolocation){setLive('error','GPS nem támogatott');return;}
    $('locateBtn').textContent='GPS keresés…';
    navigator.geolocation.getCurrentPosition(pos=>{
      state.observer={lat:pos.coords.latitude,lon:pos.coords.longitude,altM:Number.isFinite(pos.coords.altitude)?pos.coords.altitude:0,accuracy:pos.coords.accuracy};
      $('gpsValue').textContent=`${state.observer.lat.toFixed(5)}, ${state.observer.lon.toFixed(5)}`;
      $('gpsAcc').textContent=`pontosság: ±${Math.round(pos.coords.accuracy)} m`;
      $('locateBtn').textContent='GPS frissítése';
      updateCelestialNow();drawDial();fetchAircraft();startPolling();
    },err=>{$('locateBtn').textContent='GPS használata';setLive('error',err.message);},{enableHighAccuracy:true,timeout:12000,maximumAge:10000});
  }

  function wire(){
    $('locateBtn').addEventListener('click',locate);$('refreshBtn').addEventListener('click',fetchAircraft);
    $('soundBtn').addEventListener('click',()=>{state.sound=!state.sound;$('soundBtn').textContent=`🔔 Hang: ${state.sound?'be':'ki'}`;if(state.sound)beep();});
    const bind=(id,label,fmt,reanalyze=true)=>$(id).addEventListener('input',()=>{$(label).textContent=fmt($(id).value);if(id==='interval')startPolling();if(reanalyze)analyze();});
    bind('radius','radiusLabel',v=>v,false);bind('lookahead','lookaheadLabel',v=>v);bind('margin','marginLabel',v=>Number(v).toFixed(2));bind('interval','intervalLabel',v=>v,false);
  }

  function waitAstro(){
    let tries=0;const t=setInterval(()=>{tries++;if(window.Astronomy){clearInterval(t);state.astroReady=true;$('astroBadge').textContent='Astronomy Engine: aktív';$('astroBadge').className='pill ok';updateCelestialNow();analyze();drawDial();}else if(tries>50){clearInterval(t);$('astroBadge').textContent='Astronomy Engine: nem érhető el';$('astroBadge').className='pill warn';}},100);
  }

  wire(); waitAstro(); drawDial();
  setInterval(()=>{updateCelestialNow();renderHero();drawDial();maybeAlert();},1000);
})();
