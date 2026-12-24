// ⚠️ BACKUP COPY — the LIVE copy is the Apps Script bound to the Master Sheet (Extensions → Apps Script,
//    script 1XUtPB_VjV8XVuoR5W_9OvDfgz2r3h5rEBOkKv_hZCY3RQh-xkDNj6bNE, deployment AKfycbw5uhfIZeX…). Published
//    from ~/LPP/apps-script-live/beeaware with clasp (push, then redeploy that deployment to keep the URL).
//    It needs the APP_KEY script property — the shared app password. No secrets in this file.

// LPP Search API v14 (v13 + notification details, real contact times, name check on pin saves, Dec 24 2026)
// v13: swarm details and where each swarm came from, Dec 23 2026
// v12: wrong-password limit, Oct 29 2026
// v11: 'Registered Since' column M on registry records, Oct 11 2026
// Replace your entire Apps Script with this, then redeploy
// (Deploy → Manage deployments → pencil → New version → Deploy)

const SHEET_ID = '1UED2EPSARAUhNua4mUGSgxkO2q18v3PkzkrVWmg5Ngk';

// ── App password ──────────────────────────────────────────────────────────────────────────
// This web app is reachable by anyone who has its URL, and the URL is in BeeAware's public code.
// So every request must carry the app password (the same one as FieldPro and the LPP Log), kept in
// Project Settings → Script properties as APP_KEY — never in this code. If APP_KEY is missing,
// everything is refused (fails closed). The Firebase sign-in in the app says who you are; this is
// what protects the registry (incl. the Hypersensitive list) and stops anonymous edits/deletes.
// Wrong-password limit (2026-10-29, same scheme as the LPP Log / FieldPro / SoilTracks backends):
// without one, anyone with the URL could try passwords forever, and the password is shared with
// those apps. Apps Script does not reveal the caller's IP, so the main limit is shared by every
// caller: after PW_MAX_FAILS wrong passwords within PW_WINDOW_SEC, password checks stop for
// PW_LOCK_SEC and each request gets "too_many_attempts" without its password being looked at, so
// guessing during the pause learns nothing. The pages also send a random device id kept in the
// browser. A device that has unlocked with the current password is remembered (KNOWN_DEVICES in
// Script properties, hashed together with APP_KEY, so changing the password forgets them all) and
// keeps working through a pause, so a stranger's guessing can't lock the real phones out. One device
// gets PW_DEVICE_FAILS wrong tries per window before it alone is paused. A request with no password
// at all is refused but not counted.
var PW_MAX_FAILS = 50;
var PW_DEVICE_FAILS = 10;
var PW_WINDOW_SEC = 3600;
var PW_LOCK_SEC = 3600;
var KNOWN_DEVICES_MAX = 40;

// null when the request may go ahead; otherwise { message:'unauthorized' }
// or { message:'too_many_attempts', retryAfter:<seconds> }.
function appKeyRefusal_(key, device) {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  // Trimmed on both sides: a space or line break pasted into the property must not lock the apps out.
  var want = all.APP_KEY ? String(all.APP_KEY).trim() : '';
  if (!want) return { message:'unauthorized' };
  key = typeof key === 'string' ? key.trim() : '';
  device = (typeof device === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(device)) ? device : '';

  var cache = CacheService.getScriptCache();
  var now = Date.now();
  var tag = device ? sha256Hex_(want + '|' + device).slice(0, 32) : '';
  var known = all.KNOWN_DEVICES ? String(all.KNOWN_DEVICES).split(',') : [];
  var isKnown = !!tag && known.indexOf(tag) >= 0;

  var until = tag ? Number(cache.get('pw_dlock_' + tag)) || 0 : 0;
  if (until <= now && !isKnown) until = Number(cache.get('pw_lock')) || 0;
  if (until > now) return { message:'too_many_attempts', retryAfter:Math.ceil((until - now) / 1000) };

  if (!key) return { message:'unauthorized' };
  if (sameText_(key, want)) {
    if (tag && !isKnown) {
      known.push(tag);
      props.setProperty('KNOWN_DEVICES', known.slice(-KNOWN_DEVICES_MAX).join(','));
    }
    return null;
  }

  // Wrong password. The lock keeps simultaneous guesses from overwriting each other's count.
  var lock = LockService.getScriptLock();
  var locked = lock.tryLock(5000);
  try {
    countFailure_(cache, now, 'pw_fails', 'pw_lock', PW_MAX_FAILS);
    if (tag) countFailure_(cache, now, 'pw_dfails_' + tag, 'pw_dlock_' + tag, PW_DEVICE_FAILS);
  } finally {
    if (locked) lock.releaseLock();
  }
  return { message:'unauthorized' };
}

function countFailure_(cache, now, countKey, lockKey, max) {
  var c = null;
  try { c = JSON.parse(cache.get(countKey) || 'null'); } catch (e) {}
  if (!c || now - c.t0 >= PW_WINDOW_SEC * 1000) c = { n:0, t0:now };
  c.n++;
  if (c.n >= max) {
    cache.put(lockKey, String(now + PW_LOCK_SEC * 1000), PW_LOCK_SEC);
    cache.remove(countKey);
  } else {
    var left = Math.ceil((c.t0 + PW_WINDOW_SEC * 1000 - now) / 1000);
    cache.put(countKey, JSON.stringify(c), Math.max(1, left));
  }
}

// Compares hashes, so the time taken says nothing about how much of a guess was right.
function sameText_(a, b) {
  var x = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, a, Utilities.Charset.UTF_8);
  var y = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b, Utilities.Charset.UTF_8);
  var diff = 0;
  for (var i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function(b){ return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function doGet(e) {
  var p = e.parameter || {};
  var refused = appKeyRefusal_(p.key, p.device);
  if (refused) return jsonResponse({ error: refused.message, retryAfter: refused.retryAfter });
  const action = e.parameter.action;
  try {
    if (action === 'getRegistry')    return getRegistry();
    if (action === 'getSwarms')      return getSwarms();
    if (action === 'getHives')       return getHives();
    if (action === 'getContactLogs') return getContactLogs();
    if (action === 'getSearchLogs')  return getSearchLogs();
    if (action === 'getAll')         return getAll();
    if (action === 'getUngeocodedRecords') return getUngeocodedRecords();
  } catch (err) {
    return jsonResponse({ error: err.message });
  }
  return jsonResponse({ error: 'Unknown action: ' + action });
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    var refused = appKeyRefusal_(data.key, data.device);
    if (refused) return jsonResponse({ error: refused.message, retryAfter: refused.retryAfter });
    const action = data.action;
    if (action === 'logSearch')          return logSearch(data);
    if (action === 'logContact')         return logContact(data);
    if (action === 'addSwarm')           return addSwarm(data);
    if (action === 'updateSwarm')        return updateSwarm(data);
    if (action === 'deleteSwarm')        return deleteSwarm(data);
    if (action === 'addHive')            return addHive(data);
    if (action === 'updateHive')         return updateHive(data);
    if (action === 'deleteHive')         return deleteHive(data);
    if (action === 'updateRecordCoords') return updateRecordCoords(data);
    if (action === 'updateRecordLocation') return updateRecordLocation(data);
    if (action === 'verifyRecord')      return verifyRecord(data);
    if (action === 'logLocationFix')    return logLocationFix(data);
    if (action === 'censusGeocodeBatch') return censusGeocodeBatch(data);
    return jsonResponse({ error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ error: err.message });
  }
}

// ── REGISTRY ────────────────────────────────────────────
function getRegistry() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const records = [];
  ['Apiary', 'Hypersensitive'].forEach(tabName => {
    const sheet = ss.getSheetByName(tabName);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    const type = tabName === 'Apiary' ? 'Apiary' : 'Hyper';
    for (let i = 1; i < data.length; i++) {
      if (!data[i][0]) continue;
      const rec = rowToRecord(data[i], type);
      rec.tab = tabName;
      rec.row = i + 1;
      records.push(rec);
    }
  });
  return jsonResponse({ records: records, count: records.length });
}

function rowToRecord(row, type) {
  const rec = {
    name: row[0] || '',
    addressType: row[1] || '',
    address: row[2] || '',
    phoneDay: row[3] || '',
    phoneNight: row[4] || '',
    phoneAlt: row[5] || '',
    email: row[6] || '',
    township: row[7] || '',
    county: row[8] || '',
    flag: row[9] || '',           // Column J - GEOCODE FAILED marker
    verified: row[10] || '',      // Column K - verification status (VERIFIED, NEEDS_REVIEW, blank)
    confidence: row[11] || '',    // Column L - geocoder confidence (ROOFTOP, PARCEL, STREET, ZIP)
    since: row[12] || 2026,       // Column M - year first seen in a PA Plants pull; blank = in the first pull (2026)
    type: type,
    lat: null,
    lng: null
  };
  const match = String(rec.address).match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
  if (match) {
    rec.lat = parseFloat(match[1]);
    rec.lng = parseFloat(match[2]);
  }
  return rec;
}

// Get ONLY records without GPS coords (for geocoder)
function getUngeocodedRecords() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const records = [];
  ['Apiary', 'Hypersensitive'].forEach(tabName => {
    const sheet = ss.getSheetByName(tabName);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      if (!data[i][0]) continue;
      const address = String(data[i][2] || '');
      const hasCoords = address.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
      if (!hasCoords) {
        records.push({
          tab: tabName,
          row: i + 1,
          name: data[i][0],
          address: address,
          township: data[i][7] || '',
          county: data[i][8] || ''
        });
      }
    }
  });
  return jsonResponse({ records: records, count: records.length });
}

// Pin saves go by row number. If the rows moved since the phone loaded the list, that row can be a
// different person, so the name the phone was looking at has to match the one in column A.
function wrongPerson_(sheet, data) {
  if (data.name === undefined || data.name === null || data.name === '') return false;   // older page
  return String(sheet.getRange(data.row, 1).getValue()).trim() !== String(data.name).trim();
}
const WRONG_PERSON = 'The list has changed since this page loaded. Reload the page and try again.';

// Update a single record's coords (append "lat, lng" to address)
function updateRecordCoords(data) {
  if (!data.tab || !data.row) return jsonResponse({ error: 'Missing tab/row' });
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName(data.tab);
  if (!sheet) return jsonResponse({ error: 'Tab not found: ' + data.tab });

  if (wrongPerson_(sheet, data)) return jsonResponse({ error: WRONG_PERSON });
  const cell = sheet.getRange(data.row, 3); // Address column (C)
  let address = String(cell.getValue() || '');

  // Skip if already has coords
  if (address.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/)) {
    return jsonResponse({ success: true, skipped: true });
  }

  if (data.lat && data.lng) {
    // Append coords to address
    address = address.trim().replace(/,\s*$/, '');
    const newAddress = `${address}, ${data.lat}, ${data.lng}`;
    cell.setValue(newAddress);
    return jsonResponse({ success: true });
  } else if (data.failed) {
    // Mark as failed for review (in column J, beyond our normal columns)
    sheet.getRange(data.row, 10).setValue('GEOCODE FAILED');
    return jsonResponse({ success: true, marked_failed: true });
  }

  return jsonResponse({ error: 'No coords provided' });
}

// Mark a record as verified (column K)
function verifyRecord(data) {
  if (!data.tab || !data.row) return jsonResponse({ error: 'Missing tab/row' });
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName(data.tab);
  if (!sheet) return jsonResponse({ error: 'Tab not found' });
  if (wrongPerson_(sheet, data)) return jsonResponse({ error: WRONG_PERSON });
  sheet.getRange(data.row, 11).setValue(data.status || 'VERIFIED');
  return jsonResponse({ success: true });
}

// Replace coords for a record (used when correcting bad geocoding)
// Strips old coords from address text, appends new ones
function updateRecordLocation(data) {
  if (!data.tab || !data.row || data.lat == null || data.lng == null) {
    return jsonResponse({ error: 'Missing tab/row/lat/lng' });
  }
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName(data.tab);
  if (!sheet) return jsonResponse({ error: 'Tab not found: ' + data.tab });

  if (wrongPerson_(sheet, data)) return jsonResponse({ error: WRONG_PERSON });
  const cell = sheet.getRange(data.row, 3); // Column C - Address
  let address = String(cell.getValue() || '');

  // Strip existing coords pattern (lat, lng) — handles both with and without leading comma/space
  address = address.replace(/,?\s*-?\d+\.\d+,\s*-?\d+\.\d+\s*$/, '').trim();
  address = address.replace(/,\s*$/, ''); // trailing comma

  const newAddress = `${address}, ${data.lat}, ${data.lng}`;
  cell.setValue(newAddress);

  // Also clear "GEOCODE FAILED" marker if present
  const flagCell = sheet.getRange(data.row, 10);
  if (String(flagCell.getValue() || '').toUpperCase().includes('FAILED')) {
    flagCell.setValue('FIXED');
  }

  // If marked verified (data.verified=true), mark column K as VERIFIED
  if (data.verified) {
    sheet.getRange(data.row, 11).setValue('VERIFIED');
  }

  // Confidence level from auto-geocoders (column L)
  if (data.confidence) {
    sheet.getRange(data.row, 12).setValue(data.confidence);
  }

  return jsonResponse({ success: true, newAddress: newAddress });
}

// Log a location correction so admins can audit changes
function logLocationFix(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Location Fixes');
  if (!sheet) {
    sheet = ss.insertSheet('Location Fixes');
    sheet.appendRow(['Timestamp','User Email','User Name','Tab','Row','Record Name','Old Lat','Old Lng','New Lat','New Lng','Method','Note']);
    sheet.getRange(1, 1, 1, 12).setFontWeight('bold').setBackground('#3a8dde').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([
    new Date(), data.userEmail||'', data.userName||'', data.tab||'', data.row||'',
    data.recordName||'', data.oldLat||'', data.oldLng||'', data.newLat||'', data.newLng||'',
    data.method||'', data.note||''
  ]);
  return jsonResponse({ success: true });
}

// Bulk Census geocoder - processes up to ~25 records per call, writes back to sheet
function censusGeocodeBatch(data) {
  const items = data.items || [];
  if (items.length === 0) return jsonResponse({ error: 'No items' });
  if (items.length > 30) return jsonResponse({ error: 'Max 30 per batch' });

  const ss = SpreadsheetApp.openById(SHEET_ID);
  const results = [];

  for (const item of items) {
    try {
      const clean = String(item.address || '').replace(/,?\s*-?\d+\.\d+,\s*-?\d+\.\d+\s*$/, '').trim();
      if (!clean) {
        results.push({ tab: item.tab, row: item.row, status: 'fail', reason: 'no address' });
        continue;
      }

      const url = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address='
        + encodeURIComponent(clean) + '&benchmark=Public_AR_Current&format=json';

      const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (response.getResponseCode() !== 200) {
        results.push({ tab: item.tab, row: item.row, status: 'fail', reason: 'http ' + response.getResponseCode() });
        continue;
      }

      const json = JSON.parse(response.getContentText());
      const matches = json?.result?.addressMatches || [];
      if (matches.length === 0) {
        results.push({ tab: item.tab, row: item.row, status: 'fail', reason: 'no match' });
        continue;
      }

      const m = matches[0];
      const lat = parseFloat(m.coordinates.y);
      const lng = parseFloat(m.coordinates.x);

      let confidence = 'LOW';
      const matched = String(m.matchedAddress || '').toUpperCase();
      const side = String(m.tigerLine?.side || '').toUpperCase();
      const hasNumber = /^\d+\s/.test(matched);
      if (hasNumber && (side === 'L' || side === 'R')) confidence = 'HIGH';
      else if (hasNumber) confidence = 'MEDIUM';

      const sheet = ss.getSheetByName(item.tab);
      if (sheet && wrongPerson_(sheet, item)) {
        results.push({ tab: item.tab, row: item.row, status: 'fail', reason: 'list changed, reload the page' });
        continue;
      }
      if (sheet) {
        const cell = sheet.getRange(item.row, 3);
        let addr = String(cell.getValue() || '');
        addr = addr.replace(/,?\s*-?\d+\.\d+,\s*-?\d+\.\d+\s*$/, '').trim().replace(/,\s*$/, '');
        cell.setValue(`${addr}, ${lat}, ${lng}`);
        sheet.getRange(item.row, 12).setValue(confidence);
      }

      results.push({ tab: item.tab, row: item.row, status: 'ok', lat: lat, lng: lng, confidence: confidence, matched: m.matchedAddress });
    } catch(e) {
      results.push({ tab: item.tab, row: item.row, status: 'fail', reason: e.message });
    }
  }

  return jsonResponse({ success: true, results: results });
}

// ── SWARMS ──────────────────────────────────────────────
function getSwarms() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Swarms');
  if (!sheet) sheet = createSwarmSheet(ss);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return jsonResponse({ swarms: [] });
  const swarms = [];
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (!row[0]) continue;
    swarms.push({
      id: i + 1,
      date: row[0] ? new Date(row[0]).toISOString() : '',
      address: row[1] || '',
      lat: row[2] ? parseFloat(row[2]) : null,
      lng: row[3] ? parseFloat(row[3]) : null,
      status: row[4] || 'Active',
      notes: row[5] || '',
      loggedBy: row[6] || '',
      loggedByEmail: row[7] || '',
      likelySource: row[8] || ''
    });
    const rec = swarms[swarms.length - 1];
    SWARM_EXTRA.forEach(function (f, n) { rec[f[0]] = row[9 + n] === undefined ? '' : String(row[9 + n]); });
  }
  swarms.sort((a, b) => b.date.localeCompare(a.date));
  return jsonResponse({ swarms: swarms });
}

// Swarm details (Dec 2026), columns J onward: [field name in the app, column heading].
// Only ever add to the END of this list — the order is the column order in the Sheet.
const SWARM_EXTRA = [
  ['uid', 'ID'], ['place', 'Where It Was'], ['height', 'How High'], ['size', 'Size'],
  ['heard', 'Heard From'], ['caller', 'Caller'], ['callerPhone', 'Caller Phone'],
  ['queen', 'Queen'], ['sourceType', 'Source Type'], ['sourceName', 'Source Name'],
  ['sourceLat', 'Source Lat'], ['sourceLng', 'Source Lng'], ['sourceSure', 'Source Sure?'],
  ['wentTo', 'Went To'], ['later', 'How It Did']
];

function createSwarmSheet(ss) {
  const sheet = ss.insertSheet('Swarms');
  sheet.appendRow(['Date', 'Address', 'Lat', 'Lng', 'Status', 'Notes', 'Logged By', 'Logged By Email', 'Likely Source Apiaries']);
  sheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#E8A020').setFontColor('#FFFFFF');
  sheet.setFrozenRows(1);
  return sheet;
}

// Adds the headings for the detail columns the first time one is saved. Existing rows are not touched.
function ensureSwarmHeadings_(sheet) {
  const need = 9 + SWARM_EXTRA.length;
  if (sheet.getMaxColumns() < need) sheet.insertColumnsAfter(sheet.getMaxColumns(), need - sheet.getMaxColumns());
  const range = sheet.getRange(1, 10, 1, SWARM_EXTRA.length);
  const have = range.getValues()[0];
  const want = SWARM_EXTRA.map(function (f) { return f[1]; });
  have.forEach(function (h, n) { if (h !== '' && h !== want[n]) throw new Error('Swarms tab: column ' + (10 + n) + ' is already used for "' + h + '"'); });
  if (have.some(function (h) { return h === ''; })) {
    range.setValues([want]).setFontWeight('bold').setBackground('#E8A020').setFontColor('#FFFFFF');
  }
}

// Text that starts with = + - or @ would be read as a formula (a phone number like +1 717… would break)
function plain_(v) {
  const t = v === undefined || v === null ? '' : String(v);
  return /^[=+\-@]/.test(t) && isNaN(Number(t)) ? "'" + t : t;
}

// The row for a swarm: by its own ID when it has one (safe if rows shift), else by row number.
function swarmRow_(sheet, data) {
  const last = sheet.getLastRow();
  if (data.uid && last > 1 && sheet.getMaxColumns() >= 10) {
    const ids = sheet.getRange(2, 10, last - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(data.uid)) return i + 2;
  }
  const row = Number(data.id);
  if (!row || row < 2 || row > last) return 0;
  // A row number may only be used for a row that has no ID yet, or the same one
  if (data.uid && sheet.getMaxColumns() >= 10) {
    const there = String(sheet.getRange(row, 10).getValue() || '');
    if (there && there !== String(data.uid)) return 0;
  }
  return row;
}

function addSwarm(data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    let sheet = ss.getSheetByName('Swarms');
    if (!sheet) sheet = createSwarmSheet(ss);
    ensureSwarmHeadings_(sheet);
    // The phone re-sends a save when it never heard back; don't log the same swarm twice
    if (data.uid) {
      const row = swarmRow_(sheet, { uid: data.uid });
      if (row) return jsonResponse({ success: true, id: row, repeat: true });
    }
    sheet.appendRow([
      data.date ? new Date(data.date) : new Date(),
      plain_(data.address), data.lat || '', data.lng || '',
      data.status || 'Active', plain_(data.notes),
      data.loggedBy || '', data.loggedByEmail || '', data.likelySource || ''
    ].concat(SWARM_EXTRA.map(function (f) { return plain_(data[f[0]]); })));
    return jsonResponse({ success: true, id: sheet.getLastRow() });
  } finally { lock.releaseLock(); }
}

function updateSwarm(data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sheet = ss.getSheetByName('Swarms');
    const row = sheet ? swarmRow_(sheet, data) : 0;
    if (!row) return jsonResponse({ error: 'Swarm not found' });
    if (data.date) sheet.getRange(row, 1).setValue(new Date(data.date));
    // Move / fix location: update Lat (col 3) & Lng (col 4), and Address (col 2) for GPS-based swarms
    if (data.lat != null && data.lng != null) {
      sheet.getRange(row, 3).setValue(data.lat);
      sheet.getRange(row, 4).setValue(data.lng);
    }
    if (data.address !== undefined && data.address !== '') sheet.getRange(row, 2).setValue(plain_(data.address));
    if (data.status) sheet.getRange(row, 5).setValue(data.status);
    if (data.notes !== undefined) sheet.getRange(row, 6).setValue(plain_(data.notes));
    // Details: write only the fields that were sent
    const sent = SWARM_EXTRA.filter(function (f) { return data[f[0]] !== undefined; });
    if (sent.length) {
      ensureSwarmHeadings_(sheet);
      sent.forEach(function (f) { sheet.getRange(row, 10 + SWARM_EXTRA.indexOf(f)).setValue(plain_(data[f[0]])); });
    }
    return jsonResponse({ success: true, id: row });
  } finally { lock.releaseLock(); }
}

function deleteSwarm(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName('Swarms');
  if (!sheet || !data.id) return jsonResponse({ error: 'Swarm not found' });
  sheet.deleteRow(data.id);
  return jsonResponse({ success: true });
}

// ── UNREGISTERED HIVES ──────────────────────────────────
function getHives() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Hives');
  if (!sheet) sheet = createHiveSheet(ss);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return jsonResponse({ hives: [] });
  const hives = [];
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (row[3] === '' || row[4] === '') continue; // need lat & lng
    hives.push({
      id: i + 1,
      date: row[0] ? new Date(row[0]).toISOString() : '',
      label: row[1] || '',
      address: row[2] || '',
      lat: row[3] ? parseFloat(row[3]) : null,
      lng: row[4] ? parseFloat(row[4]) : null,
      status: row[5] || 'Active',
      notes: row[6] || '',
      loggedBy: row[7] || '',
      loggedByEmail: row[8] || '',
      county: row[9] || ''
    });
  }
  hives.sort((a, b) => b.date.localeCompare(a.date));
  return jsonResponse({ hives: hives });
}

function createHiveSheet(ss) {
  const sheet = ss.insertSheet('Hives');
  sheet.appendRow(['Date', 'Label', 'Address', 'Lat', 'Lng', 'Status', 'Notes', 'Logged By', 'Logged By Email', 'County']);
  sheet.getRange(1, 1, 1, 10).setFontWeight('bold').setBackground('#9333EA').setFontColor('#FFFFFF');
  sheet.setFrozenRows(1);
  return sheet;
}

function addHive(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Hives');
  if (!sheet) sheet = createHiveSheet(ss);
  sheet.appendRow([
    data.date ? new Date(data.date) : new Date(),
    data.label || '', data.address || '',
    data.lat || '', data.lng || '',
    data.status || 'Active', data.notes || '',
    data.loggedBy || '', data.loggedByEmail || '', data.county || ''
  ]);
  return jsonResponse({ success: true });
}

function updateHive(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName('Hives');
  if (!sheet || !data.id) return jsonResponse({ error: 'Hive not found' });
  // Move / fix location: update Lat (col 4) & Lng (col 5), and Address (col 3) for GPS-based hives
  if (data.lat != null && data.lng != null) {
    sheet.getRange(data.id, 4).setValue(data.lat);
    sheet.getRange(data.id, 5).setValue(data.lng);
  }
  if (data.address !== undefined && data.address !== '') sheet.getRange(data.id, 3).setValue(data.address);
  if (data.status) sheet.getRange(data.id, 6).setValue(data.status);
  if (data.notes !== undefined) sheet.getRange(data.id, 7).setValue(data.notes);
  return jsonResponse({ success: true });
}

function deleteHive(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName('Hives');
  if (!sheet || !data.id) return jsonResponse({ error: 'Hive not found' });
  sheet.deleteRow(data.id);
  return jsonResponse({ success: true });
}

// ── ALL (registry + swarms + hives) ─────────────────────
function getAll() {
  const reg = JSON.parse(getRegistry().getContent());
  const sw  = JSON.parse(getSwarms().getContent());
  const hv  = JSON.parse(getHives().getContent());
  return jsonResponse({
    registry: reg.records || [],
    swarms: sw.swarms || [],
    hives: hv.hives || []
  });
}

// ── LOGS ────────────────────────────────────────────────
// When it really happened. A save made with no signal arrives later, so the phone sends its own time.
function whenIt_(at) {
  const d = at ? new Date(at) : null;
  return d && !isNaN(d) && d.getTime() < Date.now() + 300000 ? d : new Date();
}

function logSearch(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName('Search Log');
  if (!sheet) {
    sheet = ss.insertSheet('Search Log');
    sheet.appendRow(['Timestamp', 'User Email', 'User Name', 'Searched Address', 'Lat', 'Lng', 'Hypers Found', 'Apiaries Found', 'Result']);
    sheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#2E7D32').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([whenIt_(data.at), data.userEmail||'', data.userName||'', plain_(data.address),
    data.lat||'', data.lng||'', data.hyperCount||0, data.apiaryCount||0, data.result||'']);
  return jsonResponse({ success: true });
}

// Notification details (7 Pa. Code 128.112), columns I onward of both contact logs.
// Only ever add to the END of this list. Dates and times are kept as text exactly as entered.
const CONTACT_EXTRA = [
  ['method', 'How'], ['jobDate', 'Job Date'], ['jobStart', 'Earliest Start'], ['jobEnd', 'Latest Finish'],
  ['products', 'Products'], ['savedAt', 'Saved At']
];
function ensureContactHeadings_(sheet) {
  const n = CONTACT_EXTRA.length, need = 8 + n;
  if (sheet.getMaxColumns() < need) sheet.insertColumnsAfter(sheet.getMaxColumns(), need - sheet.getMaxColumns());
  const range = sheet.getRange(1, 9, 1, n), have = range.getValues()[0];
  const want = CONTACT_EXTRA.map(function (f) { return f[1]; });
  have.forEach(function (h, i) { if (h !== '' && h !== want[i]) throw new Error('Contact log: column ' + (9 + i) + ' is already used for "' + h + '"'); });
  if (have.some(function (h) { return h === ''; })) range.setValues([want]).setFontWeight('bold').setBackground('#2E7D32').setFontColor('#FFFFFF');
}

function logContact(data) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheetName = data.contactType === 'Hyper' ? 'Hyper Contact Log' : 'Apiary Contact Log';
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(['Timestamp', 'User Email', 'User Name', 'Contact Name', 'Contact Address', 'Phone Called', 'Note', 'Searched Address']);
    sheet.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#2E7D32').setFontColor('#FFFFFF');
    sheet.setFrozenRows(1);
  }
  ensureContactHeadings_(sheet);
  const asText = function (v) { return v ? "'" + String(v) : ''; };
  sheet.appendRow([whenIt_(data.at), data.userEmail||'', data.userName||'', plain_(data.contactName),
    plain_(data.contactAddress), plain_(data.phoneCalled), plain_(data.note), plain_(data.searchedAddress),
    plain_(data.method), asText(data.jobDate), asText(data.jobStart), asText(data.jobEnd), plain_(data.products), new Date()]);
  return jsonResponse({ success: true });
}

function getContactLogs() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const logs = [];
  ['Hyper Contact Log', 'Apiary Contact Log'].forEach(tabName => {
    const sheet = ss.getSheetByName(tabName);
    if (!sheet) return;
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return;
    const type = tabName.includes('Hyper') ? 'Hyper' : 'Apiary';
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[0]) continue;
      logs.push({
        timestamp: row[0] ? new Date(row[0]).toISOString() : '',
        userEmail: row[1]||'', userName: row[2]||'', contactName: row[3]||'',
        contactAddress: row[4]||'', phoneCalled: row[5]||'', note: row[6]||'',
        searchedAddress: row[7]||'', type: type,
        method: row[8]||'', jobDate: String(row[9]||''), jobStart: String(row[10]||''), jobEnd: String(row[11]||''), products: row[12]||''
      });
    }
  });
  logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return jsonResponse({ logs: logs });
}

function getSearchLogs() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName('Search Log');
  if (!sheet) return jsonResponse({ logs: [] });
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return jsonResponse({ logs: [] });
  const logs = [];
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (!row[0]) continue;
    logs.push({
      timestamp: row[0] ? new Date(row[0]).toISOString() : '',
      userEmail: row[1]||'', userName: row[2]||'', address: row[3]||'',
      lat: row[4]||'', lng: row[5]||'', hyperCount: row[6]||0,
      apiaryCount: row[7]||0, result: row[8]||''
    });
  }
  logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return jsonResponse({ logs: logs });
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}