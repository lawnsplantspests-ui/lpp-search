// Registry cache, kept in IndexedDB.
// The statewide registry (~12,000 records, ~5 MB) is too big for localStorage, which is also
// shared with FieldPro and the LPP Log (same github.io origin) — filling it would break their saves.
// Every call fails soft: no cache just means the page waits for the network.
(function () {
  const DB = 'lpp_beeaware', STORE = 'kv', KEY = 'registry';

  // The old localStorage copy — drop it so it stops eating the shared quota.
  try { ['lpp_registry', 'lpp_registry_v2', 'lpp_registry_time', 'lpp_registry_v2_time'].forEach(k => localStorage.removeItem(k)); } catch (e) {}

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function run(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req && req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  // A real registry always has both kinds of record. Anything else is a failed load, and checking
  // against it would say nobody is nearby.
  const ok = r => Array.isArray(r) && r.some(x => x.type === 'Apiary') && r.some(x => x.type === 'Hyper');

  // Save to the Sheet and wait for its answer. Throws unless the Sheet says it saved.
  window.sheetSave = async function (api, payload) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 30000);
    let d;
    try { d = JSON.parse(await (await fetch(api, { method: 'POST', body: JSON.stringify(payload), signal: stop.signal })).text()); }
    catch (e) { throw new Error('The Sheet didn’t confirm it. Check your signal and try again.'); }
    finally { clearTimeout(t); }
    if (d.error || !d.success) throw new Error(d.error || 'The Sheet didn’t confirm it.');
    return d;
  };

  // Find a house in Pennsylvania. The lookup gives the middle of a road or town when it doesn't know the
  // house, so 'exact' is only true for a match on the house number (and ZIP, when typed) in one place.
  // → { lat, lng, exact } or null when nothing in Pennsylvania matches. Throws when the lookup is down.
  window.findHouse = async function (q) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 12000);
    let hits;
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=10&countrycodes=us&viewbox=-80.6,42.4,-74.6,39.6&q=' + encodeURIComponent(q), { signal: stop.signal });
      if (!res.ok) throw new Error('lookup ' + res.status);
      hits = (await res.json()).filter(h => (h.address || {}).state === 'Pennsylvania');
    } finally { clearTimeout(t); }
    if (!hits.length) return null;
    const num = (q.match(/^\s*(\d+(?:-\d+)?[a-z]?)(?=[\s,])/i) || [])[1] || '', zip = (q.match(/\b(\d{5})(?:-\d{4})?\s*$/) || [])[1] || '';
    const houses = hits.filter(h => num && String(h.address.house_number || '').toLowerCase().split(/[;,]/).some(x => x.trim() === num.toLowerCase())
      && (!zip || !h.address.postcode || h.address.postcode.slice(0, 5) === zip));
    const apart = houses.some(h => Math.abs(h.lat - houses[0].lat) > 0.0014 || Math.abs(h.lon - houses[0].lon) > 0.0018);
    const hit = houses[0] || hits[0];
    return { lat: +hit.lat, lng: +hit.lon, exact: houses.length > 0 && !apart, many: apart };
  };

  window.RegCache = {
    ok,
    // → { records, time } or null
    async get() { try { const c = await run('readonly', s => s.get(KEY)); return c && ok(c.records) ? c : null; } catch (e) { return null; } },
    async set(records) { if (!ok(records)) return; try { await run('readwrite', s => s.put({ records, time: Date.now() }, KEY)); } catch (e) {} },
    async clear() { try { await run('readwrite', s => s.delete(KEY)); } catch (e) {} }
  };
})();
