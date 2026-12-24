// SwarmKit — everything about a swarm record that more than one page needs: reading old and new
// records the same way, finding the hives close by, the log/edit form, and saving.
// Used by map.html, search.html and swarms.html. Needs Leaflet and the app-password script first.
//
// The point of the log is WHERE SWARMS COME FROM: a registered beekeeper's hive, a hive nobody
// registered, a feral colony, or one of Devon's own. "Close by" is only ever a clue, so the app never
// fills in a source by itself; Devon picks it and says whether he's sure.
(function () {
  const API = 'https://script.google.com/macros/s/AKfycbw5uhfIZeX-i0zGVNU6XllGZQ4TNTwA4THXRQWIS8pq3yKtMBqntV3slaEqGPAk-R5hDQ/exec';
  const OUTBOX = 'lpp_outbox';                 // shared with map.html and search.html
  const MILE = 5280;
  const DAY = 86400000;

  const OUTCOMES = ['Waiting', 'Caught', 'Gone', 'Left it'];
  const SOURCES = ['Registered beekeeper', 'Unregistered hive', 'Feral colony', 'My own hive', "Don't know"];
  const FIELDS = ['uid', 'place', 'height', 'size', 'heard', 'caller', 'callerPhone', 'queen',
    'sourceType', 'sourceName', 'sourceLat', 'sourceLng', 'sourceSure', 'wentTo', 'later'];
  const CHOICES = {
    status: OUTCOMES,
    place: ['Tree', 'Bush', 'Building', 'Ground', 'Other'],
    height: ['Reach', 'Ladder', 'Too high'],
    size: ['Softball', 'Basketball', 'Bigger'],
    heard: ['Phone call', 'Swarmed', 'Facebook', 'Saw it myself', 'Other'],
    queen: ['Marked', 'Not marked', "Didn't see her"],
    sourceType: SOURCES,
    sourceSure: ['Sure', 'Best guess'],
    later: ['Stayed', 'Left', 'Made it through winter', 'Died']
  };

  const esc = s => String(s == null ? '' : s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  const readJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };

  function feet(a, b, c, d) {
    const r = Math.PI / 180;
    const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
    return 2 * 20902231 * Math.asin(Math.sqrt(x));
  }
  const far = ft => ft < 1000 ? Math.round(ft / 10) * 10 + ' ft' : (ft / MILE).toFixed(ft < MILE * 10 ? 1 : 0) + ' mi';

  // ── Reading records ────────────────────────────────────
  // The 2023–24 points were all imported into the Swarms tab, each with a tag at the front of its note.
  // Devon, Dec 23 2026: every swarm logged so far was caught; the other points are unregistered hives.
  // Sorted out here when read, so the Sheet itself keeps exactly what was imported.
  function norm(raw) {
    const r = Object.assign({}, raw);
    const tag = (String(r.notes || '').match(/^\[([^\]]+)\]\s*/) || [])[1] || '';
    r.lat = r.lat ? Number(r.lat) : null;
    r.lng = r.lng ? Number(r.lng) : null;
    r.note = tag ? String(r.notes).replace(/^\[[^\]]+\]\s*/, '') : String(r.notes || '');
    r.kind = /^Historical/i.test(tag) ? 'address' : /^(Managed Colony|Cutout)/i.test(tag) ? 'hive' : 'swarm';
    if (r.kind === 'hive') {
      r.cutout = /^Cutout/i.test(tag);
      r.label = (r.cutout ? 'Cutout' : 'Managed hive — unregistered') + (r.note && !/^Point \d+$/.test(r.note) ? ' · ' + r.note : '');
      if (r.cutout || r.status === 'Retrieved') r.status = 'Removed';
      r.notes = '';   // already in the label
      return r;
    }
    if (r.status === 'Removed') { r.kind = 'removed'; return r; }   // logged by mistake; the row stays in the Sheet
    r.year = r.date ? new Date(r.date).getFullYear() : null;
    r.yearOnly = /^\d{4} Swarm$/i.test(tag);   // imported with a stand-in June 15 date
    // Old statuses. 'Active' on a record with no ID predates this log, so it was caught.
    r.status = r.status === 'Retrieved' || (r.status === 'Active' && !r.uid) ? 'Caught' : r.status === 'Active' ? 'Waiting' : (r.status || 'Waiting');
    FIELDS.forEach(f => { if (r[f] == null) r[f] = ''; });
    r.days = Math.floor((Date.now() - new Date(r.date).getTime()) / DAY);
    return r;
  }

  // Saves still waiting on the phone count too, so nothing looks lost in a dead zone
  function withPending(rawSwarms) {
    const list = rawSwarms.map(r => Object.assign({}, r));
    for (const p of readJson(OUTBOX, [])) {
      if (p.action !== 'addSwarm' && p.action !== 'updateSwarm') continue;
      const { action, key, device, ...rec } = p;
      const at = list.find(r => (rec.uid && r.uid === rec.uid) || (rec.id && r.id === rec.id));
      if (at) Object.keys(rec).forEach(k => { if (rec[k] !== undefined) at[k] = rec[k]; });
      else if (action === 'addSwarm') list.unshift(rec);
    }
    return list;
  }

  function split(rawSwarms, rawHives) {
    const all = withPending(rawSwarms || []).map(norm);
    return {
      swarms: all.filter(r => r.kind === 'swarm'),
      addresses: all.filter(r => r.kind === 'address'),
      // 's12' = row 12 of the Swarms tab, so it can't be mixed up with row 12 of the Hives tab
      hives: (rawHives || []).concat(all.filter(r => r.kind === 'hive').map(r => Object.assign(r, { id: 's' + r.id, inSwarmTab: true })))
    };
  }

  const dateText = s => s.yearOnly ? `${s.year}, day not recorded`
    : s.date ? new Date(s.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'No date';

  // ── Hives close by ─────────────────────────────────────
  const isFeral = h => /feral|open-air|cutout/i.test((h.label || '') + ' ' + (h.notes || ''));
  function places(registry, hives) {
    return (registry || []).filter(r => r.type === 'Apiary' && r.lat && r.lng)
      .map(r => ({ name: r.name, type: 'Registered beekeeper', lat: r.lat, lng: r.lng, phone: r.phoneDay || '' }))
      .concat((hives || []).filter(h => h.lat && h.lng)
        .map(h => ({ name: h.label || 'Unregistered hive', type: isFeral(h) ? 'Feral colony' : 'Unregistered hive', lat: h.lat, lng: h.lng, phone: '' })));
  }
  function closeTo(lat, lng, all, maxFt) {
    const out = [];
    for (const p of all) {
      if (Math.abs(p.lat - lat) > maxFt / 360000 || Math.abs(p.lng - lng) > maxFt / 270000) continue;
      const ft = feet(lat, lng, p.lat, p.lng);
      if (ft <= maxFt) out.push(Object.assign({ ft }, p));
    }
    out.sort((a, b) => a.ft - b.ft);
    // One beekeeper can be on the list twice for the same yard
    return out.filter((p, i) => !out.slice(0, i).some(q => q.name === p.name && feet(q.lat, q.lng, p.lat, p.lng) < 300));
  }

  // Swarms tied to the same source, most first
  function bySource(swarms) {
    const m = new Map();
    for (const s of swarms) {
      if (!s.sourceType || s.sourceType === "Don't know" || !(s.sourceName || s.sourceLat)) continue;
      const k = s.sourceType + '|' + String(s.sourceName).toLowerCase().trim() + '|' + (s.sourceLat ? Number(s.sourceLat).toFixed(3) + ',' + Number(s.sourceLng).toFixed(3) : '');
      if (!m.has(k)) m.set(k, { type: s.sourceType, name: s.sourceName || s.sourceType, lat: Number(s.sourceLat) || null, lng: Number(s.sourceLng) || null, list: [] });
      m.get(k).list.push(s);
    }
    return [...m.values()].sort((a, b) => b.list.length - a.list.length);
  }

  // ── Saving ─────────────────────────────────────────────
  function queue(p) { const q = readJson(OUTBOX, []); q.push(p); localStorage.setItem(OUTBOX, JSON.stringify(q)); }

  // → 'sent' | 'queued'; throws when the Sheet answered and said no
  async function send(payload) {
    // Anything already waiting has to go first, or an edit could arrive before the swarm it edits
    if (!navigator.onLine || readJson(OUTBOX, []).length) { queue(payload); if (navigator.onLine) return (await flush()) ? 'sent' : 'queued'; return 'queued'; }
    let data;
    try { data = await post(payload); } catch (e) { queue(payload); return 'queued'; }
    if (data.error) {
      if (/unauthorized|too_many/.test(data.error)) { queue(payload); return 'queued'; }
      throw new Error(data.error);
    }
    return 'sent';
  }
  async function post(payload) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 25000);
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(payload), signal: stop.signal });
      return JSON.parse(await res.text());
    } finally { clearTimeout(t); }
  }
  // Sends what's waiting, in order. Something the Sheet refuses stays on the phone without holding up the rest.
  let flushing = null;
  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      let i = 0;
      while (navigator.onLine) {
        const q = readJson(OUTBOX, []);
        if (i >= q.length) return q.length === 0;
        let d;
        try { d = await post(q[i]); } catch (e) { return false; }
        if (d.error && /unauthorized|too_many/.test(d.error)) return false;
        if (d.error && !/not found/i.test(d.error)) { i++; continue; }
        const now = readJson(OUTBOX, []); now.splice(i, 1);
        localStorage.setItem(OUTBOX, JSON.stringify(now));
      }
      return false;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  // ── Address helpers ────────────────────────────────────
  async function getJson(url, ms) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), ms);
    try { const r = await fetch(url, { signal: stop.signal }); return r.ok ? await r.json() : null; }
    catch (e) { return null; } finally { clearTimeout(t); }
  }
  // "Near", because the lookup gives the closest address it knows, not always the right property
  async function nearAddress(lat, lng) {
    const j = await getJson(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`, 5000);
    const a = j && j.address;
    if (!a || !a.road) return `GPS: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    const town = a.city || a.town || a.village || a.hamlet || a.municipality || '';
    return `Near ${a.house_number ? a.house_number + ' ' : ''}${a.road}${town ? ', ' + town : ''}`;
  }

  // ── The form ───────────────────────────────────────────
  const CSS = `
  .sk-bg{position:fixed;inset:0;z-index:5000;background:#0d1f13;overflow-y:auto;-webkit-overflow-scrolling:touch;font-family:'DM Sans',-apple-system,sans-serif;color:#f5f0e8}
  .sk{max-width:480px;margin:0 auto;padding:calc(14px + env(safe-area-inset-top)) 16px calc(110px + env(safe-area-inset-bottom))}
  .sk *{box-sizing:border-box}
  .sk h2{font-size:22px;margin:0;font-weight:700}.sk h3{font-size:16px;margin:26px 0 4px;font-weight:700;color:#a5e07c}
  .sk .q{font-size:14px;font-weight:600;margin:16px 0 7px;color:#f5f0e8}
  .sk .h{font-size:13px;line-height:1.45;color:#c3cdbf;margin:4px 0 0}
  .sk .chips{display:flex;flex-wrap:wrap;gap:7px}
  .sk button{font-family:inherit;cursor:pointer;-webkit-appearance:none}
  .sk .chip{padding:11px 14px;min-height:44px;font-size:14px;font-weight:600;border-radius:10px;border:1px solid #4d6b55;background:#152b1b;color:#f5f0e8}
  .sk .chip[aria-pressed=true]{background:#7ec850;border-color:#7ec850;color:#0d1f13}
  .sk input,.sk textarea{width:100%;padding:12px 13px;font-size:16px;font-family:inherit;border-radius:10px;border:1px solid #4d6b55;background:#0a170e;color:#f5f0e8;color-scheme:dark}
  .sk input::placeholder,.sk textarea::placeholder{color:#93a093}
  .sk input:focus,.sk textarea:focus,.sk button:focus-visible{outline:2px solid #a5e07c;outline-offset:1px}
  .sk .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .sk .mapbox{position:relative;margin-top:10px}.sk #skMap{height:230px;border-radius:12px;overflow:hidden;border:1px solid #4d6b55}
  .sk .cross{position:absolute;left:50%;top:50%;width:44px;height:44px;transform:translate(-50%,-50%);z-index:500;pointer-events:none}
  .sk .near{display:flex;width:100%;justify-content:space-between;align-items:center;gap:10px;text-align:left;padding:11px 13px;min-height:48px;margin-top:6px;border-radius:10px;border:1px solid #4d6b55;background:#152b1b;color:#f5f0e8;font-size:14px}
  .sk .near[aria-pressed=true]{background:#7ec850;border-color:#7ec850;color:#0d1f13}
  .sk .near small{display:block;font-size:12.5px;color:#c3cdbf}.sk .near[aria-pressed=true] small{color:#0d1f13}
  .sk .near b{white-space:nowrap}
  .sk .err{color:#ffb4a8;font-size:14px;margin-top:10px}
  .sk-bar{position:fixed;left:0;right:0;bottom:0;background:#0d1f13;border-top:1px solid #2f4a37;padding:10px 16px calc(10px + env(safe-area-inset-bottom));z-index:5001}
  .sk-bar>div{max-width:448px;margin:0 auto;display:grid;grid-template-columns:1fr 2fr;gap:8px}
  .sk-bar button{padding:14px;font-size:16px;font-weight:700;border-radius:12px;border:1px solid #4d6b55;background:none;color:#f5f0e8;font-family:inherit;cursor:pointer}
  .sk-bar .go{background:#7ec850;border-color:#7ec850;color:#0d1f13}.sk-bar button:disabled{opacity:.6}`;

  const localDT = d => { const z = new Date(d); z.setMinutes(z.getMinutes() - z.getTimezoneOffset()); return z.toISOString().slice(0, 16); };
  const newId = () => 'sw' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // opts: registry, hives (already split), record (to edit), lat/lng/address (known spot), onWhich, onSaved(payload, how)
  function open(opts) {
    close();
    if (!document.getElementById('sk-css')) { const s = document.createElement('style'); s.id = 'sk-css'; s.textContent = CSS; document.head.appendChild(s); }
    const rec = opts.record || null;
    const v = {};
    FIELDS.forEach(f => { v[f] = rec ? rec[f] || '' : ''; });
    v.status = rec ? rec.status : 'Waiting';
    const all = places(opts.registry, opts.hives);
    let spotSet = !!(rec ? rec.lat : opts.lat);
    let address = rec ? rec.address || '' : opts.address || '';
    let typed = null;                        // where a typed address was found
    let moved = false;                       // the address no longer matches the spot
    const startDate = localDT(rec && rec.date ? rec.date : Date.now());

    const bg = document.createElement('div');
    bg.className = 'sk-bg'; bg.id = 'skForm'; bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true'); bg.setAttribute('aria-label', rec ? 'Edit swarm' : 'Log a swarm');
    const chips = f => `<div class="chips" data-f="${f}">${CHOICES[f].map(c => `<button type="button" class="chip" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>`;
    const text = (f, ph, extra) => `<input id="sk_${f}" data-t="${f}" value="${esc(v[f])}" placeholder="${esc(ph)}" autocomplete="off" ${extra || ''}>`;
    bg.innerHTML = `<div class="sk">
      <h2>${rec ? 'Edit swarm' : 'Log a swarm'}</h2>
      ${opts.onWhich ? '<p class="h">A bare cluster with no comb. <a href="#" id="skWhich" style="color:#a5e07c">Not sure it’s a swarm?</a></p>' : ''}
      <div class="q">Where is it?</div>
      <div class="two"><button type="button" class="chip" id="skGps">Use my location</button><button type="button" class="chip" id="skLayer">Street map</button></div>
      <div style="display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:8px"><input id="skFind" placeholder="Or type an address" aria-label="Address" autocomplete="off"><button type="button" class="chip" id="skFindGo">Find</button></div>
      <div class="mapbox"><div id="skMap"></div><svg class="cross" viewBox="0 0 44 44" fill="none" aria-hidden="true"><g stroke="#000" stroke-width="5" opacity=".55"><circle cx="22" cy="22" r="11"/><path d="M22 1v14M22 29v14M1 22h14M29 22h14"/></g><g stroke="#fff" stroke-width="2.5"><circle cx="22" cy="22" r="11"/><path d="M22 1v14M22 29v14M1 22h14M29 22h14"/></g></svg></div>
      <p class="h" id="skSpot" aria-live="polite"></p>
      <div class="q"><label for="skDate">When</label></div><input type="datetime-local" id="skDate" value="${startDate}">
      ${rec && rec.yearOnly ? `<p class="h">Only the year (${rec.year}) was recorded. Change this if you know the day.</p>` : ''}
      <div class="q">What happened?</div>${chips('status')}
      <div id="skCaught"><div class="q"><label for="sk_wentTo">Which hive or yard did it go to?</label></div>${text('wentTo', 'Hive 12, home yard')}
        <div class="q">How did it do?</div>${chips('later')}</div>

      <h3>Where did it come from?</h3>
      <p class="h">Leave it blank if you don’t know yet. You can come back to it.</p>
      <div class="q">Kind of source</div>${chips('sourceType')}
      <div class="q">Closest hives you have on the map</div><div id="skNear"></div>
      <div class="q"><label for="sk_sourceName">Name or place</label></div>${text('sourceName', 'Big oak behind the church')}
      <div class="q">How sure are you?</div>${chips('sourceSure')}
      <div class="q">Queen</div>${chips('queen')}
      <p class="h">A marked queen came out of a beekeeper’s hive.</p>

      <h3>The swarm</h3>
      <div class="q">What was it on?</div>${chips('place')}
      <div class="q">How high?</div>${chips('height')}
      <div class="q">How big?</div>${chips('size')}
      <div class="q">How did you hear about it?</div>${chips('heard')}
      <div class="q">Caller</div><div class="two">${text('caller', 'Name', 'aria-label="Caller name"')}${text('callerPhone', 'Phone', 'type="tel" aria-label="Caller phone"')}</div>
      <div class="q"><label for="skNotes">Notes</label></div><textarea id="skNotes" rows="3">${esc(rec ? rec.note : '')}</textarea>
      <div class="err" id="skErr" role="alert"></div>
      ${rec ? '<button type="button" class="chip" id="skRemove" style="margin-top:26px;color:#ffb4a8;border-color:#8a4a40">Remove this swarm</button>' : ''}
    </div>
    <div class="sk-bar"><div><button type="button" id="skCancel">Cancel</button><button type="button" class="go" id="skSave">Save swarm</button></div></div>`;
    document.body.appendChild(bg);
    const $ = id => document.getElementById(id);

    // Map with a fixed crosshair: move the map under it
    const last = readJson('lpp_last_spot', null);
    const at = rec && rec.lat ? [rec.lat, rec.lng] : opts.lat ? [opts.lat, opts.lng] : last || [40.27, -76.88];
    const m = L.map('skMap', { attributionControl: false }).setView(at, spotSet ? 18 : 13);
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 });
    const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
    sat.addTo(m);
    bg._map = m;

    const spotText = t => { $('skSpot').textContent = t; };
    function spot() {
      const c = m.getCenter();
      near(c.lat, c.lng);
      if (!spotSet) spotText('Move the map until the crosshair is on the swarm.');
    }
    function near(lat, lng) {
      const box = $('skNear');
      if (!spotSet) { box.innerHTML = '<p class="h">Set the location first.</p>'; return; }
      const list = closeTo(lat, lng, all, 2 * MILE).slice(0, 6);
      box.innerHTML = list.length ? '' : '<p class="h">No hives on the map within 2 miles. That points to a feral colony, or a hive nobody has told you about.</p>';
      for (const p of list) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'near';
        b.innerHTML = `<span>${esc(p.name)}<small>${esc(p.type)}</small></span><b>${far(p.ft)}</b>`;
        const on = () => v.sourceName === p.name && Number(v.sourceLat).toFixed(5) === Number(p.lat).toFixed(5);
        b.setAttribute('aria-pressed', on());
        b.onclick = () => {
          if (on()) { v.sourceName = v.sourceLat = v.sourceLng = v.sourceType = v.sourceSure = ''; }
          else { v.sourceName = p.name; v.sourceLat = p.lat; v.sourceLng = p.lng; v.sourceType = p.type; v.sourceSure = v.sourceSure || 'Best guess'; }
          $('sk_sourceName').value = v.sourceName;
          paint(); near(lat, lng);
        };
        box.appendChild(b);
      }
    }
    // A hand-placed spot only counts zoomed in, where the crosshair can sit on one property
    let okAt = spotSet ? L.latLng(at) : null;
    m.on('moveend', () => {
      const c = m.getCenter();
      if (okAt && feet(okAt.lat, okAt.lng, c.lat, c.lng) < 15) spotSet = true;
      else if (m.getZoom() >= 16) { okAt = c; spotSet = moved = true; spotText('Swarm is at the crosshair.'); }
      else { spotSet = false; near(c.lat, c.lng); spotText('Zoom in and put the crosshair on the swarm.'); return; }
      spot();
    });

    $('skLayer').onclick = () => { const s = m.hasLayer(sat); m.removeLayer(s ? sat : street); (s ? street : sat).addTo(m); $('skLayer').textContent = s ? 'Satellite' : 'Street map'; };
    function gps(quiet) {
      if (!navigator.geolocation) { if (!quiet) spotText('This device can’t share its location. Move the map instead.'); return; }
      spotText('Getting your location...');
      navigator.geolocation.getCurrentPosition(p => {
        if ($('skForm') !== bg || (quiet && spotSet)) return;
        spotSet = moved = true;
        okAt = L.latLng(p.coords.latitude, p.coords.longitude);
        m.setView(okAt, 18, { animate: false });
        spotText(`Accurate to about ${Math.round(p.coords.accuracy * 3.281)} ft. Move the map if the swarm is off to one side.`);
        spot();
      }, () => { if ($('skForm') === bg && !spotSet) spotText('Couldn’t get your location. Move the map or type an address.'); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
    }
    $('skGps').onclick = () => gps(false);
    async function find() {
      const q = $('skFind').value.trim();
      if (!q) return;
      spotText('Looking...');
      const j = await findHouse(q).catch(() => null);
      if ($('skForm') !== bg) return;
      if (!j) { spotText('Couldn’t find that address in Pennsylvania. Add the town, or move the map instead.'); return; }
      const house = j.exact;
      // Only a match on the house itself counts as a location; a road or town is just a place to start
      okAt = house ? L.latLng(j.lat, j.lng) : null;
      typed = okAt;
      m.setView([j.lat, j.lng], house ? 18 : j.many ? 13 : 15, { animate: false });
      spotSet = house; moved = true; if (house) address = q;
      spot();
      spotText(house ? 'Found it. Move the map if the swarm is off to one side.' : j.many ? 'More than one place in Pennsylvania matches. Add the town, or move the map to the swarm.' : 'Couldn’t match the exact house. Move the map until the crosshair is on the swarm.');
    }
    $('skFindGo').onclick = find;
    $('skFind').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); find(); } };

    function paint() {
      bg.querySelectorAll('.chips').forEach(g => g.querySelectorAll('.chip').forEach(b => b.setAttribute('aria-pressed', v[g.dataset.f] === b.dataset.v)));
      $('skCaught').style.display = v.status === 'Caught' ? '' : 'none';
    }
    bg.querySelectorAll('.chips').forEach(g => {
      g.onclick = e => {
        const b = e.target.closest('.chip'); if (!b) return;
        const f = g.dataset.f;
        v[f] = v[f] === b.dataset.v && f !== 'status' ? '' : b.dataset.v;   // tap again to clear
        if (f === 'sourceType' && (v[f] === "Don't know" || v[f] === 'My own hive' || !v[f])) {
          v.sourceName = v.sourceLat = v.sourceLng = ''; $('sk_sourceName').value = '';
          if (v[f] === "Don't know" || !v[f]) v.sourceSure = '';
          const c = m.getCenter(); near(c.lat, c.lng);
        }
        paint();
      };
    });
    bg.querySelectorAll('[data-t]').forEach(i => { i.oninput = () => {
      v[i.dataset.t] = i.value.trim();
      if (i.dataset.t === 'sourceName') { v.sourceLat = v.sourceLng = ''; const c = m.getCenter(); near(c.lat, c.lng); }  // typed over the picked one
    }; });
    if (opts.onWhich) $('skWhich').onclick = e => { e.preventDefault(); close(); opts.onWhich(); };
    $('skCancel').onclick = close;

    $('skSave').onclick = async () => {
      const btn = $('skSave'), c = m.getCenter();
      $('skErr').textContent = '';
      if (!spotSet) { $('skErr').textContent = 'Set the location first: use your location, find an address, or move the map.'; return; }
      const when = $('skDate').value ? new Date($('skDate').value) : null;
      if (!when || isNaN(when)) { $('skErr').textContent = 'Enter the date.'; return; }
      if (v.sourceName && !v.sourceType) { $('skErr').textContent = 'Pick what kind of source it is.'; return; }
      btn.disabled = true; btn.textContent = 'Saving...';
      try {
        const dateChanged = $('skDate').value !== startDate;
        const p = { action: rec ? 'updateSwarm' : 'addSwarm' };
        FIELDS.forEach(f => { p[f] = v[f]; });
        p.uid = v.uid || newId();
        p.status = v.status;
        const note = $('skNotes').value.trim();
        if (rec) {
          if (rec.id) p.id = rec.id;
          if (dateChanged) p.date = when.toISOString();
          // Keep the import tag while the day is still unknown
          const tag = !dateChanged && rec.yearOnly ? String(rec.notes).match(/^\[[^\]]+\]\s*/)[0] : '';
          p.notes = tag + note;
        } else { p.date = when.toISOString(); p.notes = note; }
        if (!rec || moved) {
          p.lat = +c.lat.toFixed(6); p.lng = +c.lng.toFixed(6);
          // Nudged to the back yard is still the address he typed
          const kept = typed ? feet(typed.lat, typed.lng, c.lat, c.lng) < 300 : !moved;
          p.address = !kept || !address ? await nearAddress(p.lat, p.lng) : address;
        }
        if (!rec) {
          const me = readJson('lpp_user', {});
          p.loggedBy = me.name || ''; p.loggedByEmail = me.email || '';
          p.likelySource = closeTo(p.lat, p.lng, all.filter(x => x.type === 'Registered beekeeper'), 2 * MILE).slice(0, 5).map(x => x.name).join('; ');
        }
        localStorage.setItem('lpp_last_spot', JSON.stringify([c.lat, c.lng]));
        const how = await send(p);
        close();
        if (opts.onSaved) opts.onSaved(p, how);
      } catch (e) {
        $('skErr').textContent = 'Couldn’t save: ' + e.message;
        btn.disabled = false; btn.textContent = 'Save swarm';
      }
    };

    if (rec) $('skRemove').onclick = async () => {
      if (!confirm('Remove this swarm from the app? Use this for a test or a mistake. The row stays in your Google Sheet, marked Removed.')) return;
      const p = { action: 'updateSwarm', status: 'Removed' };
      if (rec.uid) p.uid = rec.uid;
      if (rec.id) p.id = rec.id;
      $('skRemove').disabled = $('skSave').disabled = true;
      try {
        const how = await send(p);
        close();
        if (opts.onSaved) opts.onSaved(p, how);
      } catch (e) {
        $('skErr').textContent = 'Couldn’t remove it: ' + e.message;
        $('skRemove').disabled = $('skSave').disabled = false;
      }
    };

    paint(); spot();
    if (spotSet) spotText(address || 'Move the map if this isn’t quite the spot.');
    else gps(true);
  }

  function close() { const f = document.getElementById('skForm'); if (!f) return; if (f._map) f._map.remove(); f.remove(); }

  // Put a save into a raw list (the shape the Sheet returns), so the screen is right before the next load
  function merge(rawSwarms, p) {
    const { action, ...rec } = p;
    const at = rawSwarms.find(r => (r.uid && r.uid === rec.uid) || (rec.id && r.id === rec.id));
    if (at) Object.assign(at, rec); else rawSwarms.unshift(rec);
    return rawSwarms;
  }

  window.addEventListener('online', () => { flush(); });
  window.SwarmKit = { API, OUTCOMES, SOURCES, norm, split, places, closeTo, bySource, dateText, feet, far, esc, open, close, send, flush, merge, isFeral,
    pending: () => readJson(OUTBOX, []).length,
    savedText: (how, p) => how === 'sent' ? (p && p.status === 'Removed' ? 'Swarm removed' : 'Swarm saved') : 'No signal. Saved on this phone and will send by itself.' };
})();
