'use strict';

/* Frontend for GlowCast for Hue. Opens already paired if possible; elevates the
   service via Homebrew Channel (like PicCap) so TV-power automation can work;
   then pair -> pick area -> Start, with live brightness/speed sliders and an
   "automatic with the TV" switch. Talks to luna via PalmServiceBridge.
   UI is bilingual (Polish / English); the switch is persisted in localStorage. */

var SVC = 'luna://com.tytus77.glowcast.service/';
var HB = 'luna://org.webosbrew.hbchannel.service';
var APP_ID = 'com.tytus77.glowcast';
var SVC_ID = 'com.tytus77.glowcast.service';
var ELEVATE = '/media/developer/apps/usr/palm/services/org.webosbrew.hbchannel.service/elevate-service';

var state = { host: null, appKey: null, savedConfigId: null, elevating: false };

/* ===================== i18n ===================== */
var STR = {
  pl: {
    subtitle: 'Synchronizuj światła Philips Hue z obrazem na telewizorze.',
    stepBridge: 'Mostek Hue',
    pairPress: 'Naciśnij, aby sparować.',
    pairSearching: 'Szukam mostka…',
    pairPushLink: 'Naciśnij teraz przycisk (link) na mostku Hue…',
    pairedOk: 'Sparowano ✓',
    pairedSaved: 'Sparowano ✓ (zapamiętane)',
    pairNotFound: 'Nie wykryto naciśnięcia przycisku. Spróbuj ponownie.',
    pairNoBridge: 'Nie znaleziono mostka. Podaj IP ręcznie poniżej.',
    pairErrManual: '{e} Podaj IP ręcznie poniżej.',
    pairNeedIp: 'Wpisz adres IP mostka.',
    pairChecking: 'Sprawdzam {ip}…',
    pairNoZones: 'Sparowano, ale nie mogę pobrać stref: {e}',
    btnPair: 'Znajdź i sparuj mostek',
    manualHint: 'Jeśli nie znaleziono, wpisz IP mostka (aplikacja Hue → Ustawienia → Mostek):',
    manualPlaceholder: 'np. 192.168.1.50',
    btnManual: 'Sparuj',
    stepArea: 'Strefa Entertainment',
    areaDefault: '— najpierw sparuj mostek —',
    zone: 'Strefa',
    lights: 'świateł',
    stepSync: 'Synchronizacja',
    autoLabel: 'Włączaj automatycznie z telewizorem',
    darkLabel: 'Tylko gdy ciemno na dworze',
    cityLabel: 'Miasto:',
    cityOther: 'Inne (współrzędne)…',
    latPlaceholder: 'szer. (np. 52.23)',
    lonPlaceholder: 'dł. (np. 21.01)',
    btnCoords: 'Zapisz',
    offsetLabel: 'Korekta zachodu:',
    offNone: 'bez korekty (zachód słońca)',
    offEarlier: '{n} min wcześniej',
    offLater: '{n} min później',
    timesLine: 'Zapali się ok. {on} · zgaśnie ok. {off}',
    btnStart: 'Włącz synchronizację',
    btnStop: 'Wyłącz',
    runOff: 'Wyłączona.',
    runStarting: 'Uruchamiam…',
    runOn: 'Włączona ✓ ({n} świateł)',
    runOnShort: 'Włączona ✓',
    runRetry: 'Czekam na sieć/mostek, ponawiam…',
    testStarting: 'Test kolorów…',
    testOn: 'Test uruchomiony — patrz na lampy ({n})',
    err: 'Błąd: {e}',
    stepBright: 'Jasność i szybkość',
    brightLabel: 'Jasność świateł',
    speedLabel: 'Szybkość zmian',
    endDark: 'ciemno', endLight: 'jasno',
    endSmooth: 'płynnie', endInstant: 'błyskawicznie',
    stepAuto: 'Automatyka',
    permGranting: 'Uprawnienia: nadaję (root)…',
    permRoot: 'Uprawnienia: root ✓',
    permNone: 'Uprawnienia: brak (jail)',
    permFail: 'Uprawnienia: nie udało się nadać (zainstaluj/uruchom Homebrew Channel)',
    bootYes: 'Autostart po restarcie: zainstalowany ✓',
    bootNo: 'Autostart po restarcie: nie',
    powerEvents: 'Zdarzenia zasilania: {n}{s}',
    lastErr: 'Ostatni błąd: {e}',
    outDash: 'Na dworze: —',
    outDarkActive: 'Na dworze: ciemno ✓ (auto-start aktywny, rano zgaśnie)',
    outLightWait: 'Na dworze: jasno — auto-start o zachodzie słońca',
    outOff: 'Na dworze: {s} (tryb nocny wyłączony)',
    outDark: 'ciemno', outLight: 'jasno',
    btnDiagShow: 'Pokaż diagnostykę',
    btnDiagHide: 'Ukryj diagnostykę',
    stepDiag: 'Diagnostyka',
    dtlsDash: 'DTLS: —',
    dtlsOk: 'DTLS: połączono ✓',
    dtlsConnecting: 'DTLS: łączenie…',
    dtlsErr: 'DTLS: BŁĄD ({d})',
    capDash: 'Przechwytywanie: —',
    capFlowing: 'Przechwytywanie: połączone, klatki płyną ✓',
    capWaitFrames: 'Przechwytywanie: połączone, czekam na klatki…',
    capIdle: 'Przechwytywanie: połączone, ale brak klatek',
    capWaitPiccap: 'Przechwytywanie: czeka na PicCap (:19400)',
    capNV12: 'Przechwytywanie: PicCap wysyła NV12 — ustaw RGB (NV12 = OFF)',
    capPortBusy: 'Przechwytywanie: PORT 19400 ZAJĘTY — zrestartuj TV',
    capBindErr: 'Przechwytywanie: błąd otwarcia portu 19400',
    capTest: 'Przechwytywanie: pominięte (tryb testu)',
    capOther: 'Przechwytywanie: {c}',
    frames: 'Klatki: {n}',
    lastColor: 'Ostatni kolor: {c}',
    testBtn: 'Test kolorów (bez przechwytywania)',
    diagHint: 'Jeśli lampy zmieniają kolory, DTLS działa — problem jest w przechwytywaniu.'
  },
  en: {
    subtitle: 'Sync your Philips Hue lights with whatever is on your TV.',
    stepBridge: 'Hue Bridge',
    pairPress: 'Tap to pair.',
    pairSearching: 'Searching for the bridge…',
    pairPushLink: 'Now press the button (link) on the Hue Bridge…',
    pairedOk: 'Paired ✓',
    pairedSaved: 'Paired ✓ (remembered)',
    pairNotFound: 'No button press detected. Please try again.',
    pairNoBridge: 'No bridge found. Enter the IP manually below.',
    pairErrManual: '{e} Enter the IP manually below.',
    pairNeedIp: 'Enter the bridge IP address.',
    pairChecking: 'Checking {ip}…',
    pairNoZones: 'Paired, but could not load zones: {e}',
    btnPair: 'Find and pair the bridge',
    manualHint: 'If none was found, enter the bridge IP (Hue app → Settings → Bridge):',
    manualPlaceholder: 'e.g. 192.168.1.50',
    btnManual: 'Pair',
    stepArea: 'Entertainment area',
    areaDefault: '— pair the bridge first —',
    zone: 'Zone',
    lights: 'lights',
    stepSync: 'Sync',
    autoLabel: 'Start automatically with the TV',
    darkLabel: 'Only when it is dark outside',
    cityLabel: 'City:',
    cityOther: 'Other (coordinates)…',
    latPlaceholder: 'lat (e.g. 52.23)',
    lonPlaceholder: 'lon (e.g. 21.01)',
    btnCoords: 'Save',
    offsetLabel: 'Sunset offset:',
    offNone: 'no offset (sunset)',
    offEarlier: '{n} min earlier',
    offLater: '{n} min later',
    timesLine: 'On ~{on} · off ~{off}',
    btnStart: 'Start sync',
    btnStop: 'Stop',
    runOff: 'Off.',
    runStarting: 'Starting…',
    runOn: 'On ✓ ({n} lights)',
    runOnShort: 'On ✓',
    runRetry: 'Waiting for network/bridge, retrying…',
    testStarting: 'Color test…',
    testOn: 'Test running — watch the lamps ({n})',
    err: 'Error: {e}',
    stepBright: 'Brightness and speed',
    brightLabel: 'Brightness',
    speedLabel: 'Change speed',
    endDark: 'dark', endLight: 'bright',
    endSmooth: 'smooth', endInstant: 'instant',
    stepAuto: 'Automation',
    permGranting: 'Permissions: granting (root)…',
    permRoot: 'Permissions: root ✓',
    permNone: 'Permissions: none (jailed)',
    permFail: 'Permissions: could not grant (install/run Homebrew Channel)',
    bootYes: 'Autostart after reboot: installed ✓',
    bootNo: 'Autostart after reboot: no',
    powerEvents: 'Power events: {n}{s}',
    lastErr: 'Last error: {e}',
    outDash: 'Outside: —',
    outDarkActive: 'Outside: dark ✓ (auto-start active, turns off at dawn)',
    outLightWait: 'Outside: light — auto-start at sunset',
    outOff: 'Outside: {s} (night mode off)',
    outDark: 'dark', outLight: 'light',
    btnDiagShow: 'Show diagnostics',
    btnDiagHide: 'Hide diagnostics',
    stepDiag: 'Diagnostics',
    dtlsDash: 'DTLS: —',
    dtlsOk: 'DTLS: connected ✓',
    dtlsConnecting: 'DTLS: connecting…',
    dtlsErr: 'DTLS: ERROR ({d})',
    capDash: 'Capture: —',
    capFlowing: 'Capture: connected, frames flowing ✓',
    capWaitFrames: 'Capture: connected, waiting for frames…',
    capIdle: 'Capture: connected, but no frames',
    capWaitPiccap: 'Capture: waiting for PicCap (:19400)',
    capNV12: 'Capture: PicCap is sending NV12 — set RGB (NV12 = OFF)',
    capPortBusy: 'Capture: PORT 19400 BUSY — restart the TV',
    capBindErr: 'Capture: could not open port 19400',
    capTest: 'Capture: skipped (test mode)',
    capOther: 'Capture: {c}',
    frames: 'Frames: {n}',
    lastColor: 'Last color: {c}',
    testBtn: 'Color test (no capture)',
    diagHint: 'If the lamps change color, DTLS works — the problem is the capture.'
  }
};

var lang = 'pl';
try { var sv = window.localStorage.getItem('hsg_lang'); if (sv === 'en' || sv === 'pl') lang = sv; } catch (e) {}

function t(key, params) {
  var s = (STR[lang] && STR[lang][key]);
  if (s == null) s = (STR.pl[key] != null ? STR.pl[key] : key);
  if (params) { for (var k in params) { s = s.split('{' + k + '}').join(params[k]); } }
  return s;
}

/* last rendered state, so a language switch can repaint dynamic lines */
var last = { auto: null, native: null, running: false, retrying: false };
var pairState = { key: 'pairPress', params: null, cls: 'mut' };
var runState = { key: 'runOff', params: null, cls: 'mut' };

/* ===================== luna ===================== */
function lunaCall(uri, params) {
  return new Promise(function (resolve, reject) {
    try {
      var bridge = new window.PalmServiceBridge();
      bridge.onservicecallback = function (msg) {
        var r;
        try { r = JSON.parse(msg); } catch (e) { return reject(e); }
        if (r && r.returnValue === false) return reject(r);
        resolve(r);
      };
      bridge.call(uri, JSON.stringify(params || {}));
    } catch (e) { reject(e); }
  });
}
function call(method, params) { return lunaCall(SVC + method, params); }

var $ = function (id) { return document.getElementById(id); };
function errText(e) { return (e && (e.errorText || e.message)) || e || ''; }

function renderPair() { var e = $('pairStatus'); e.textContent = t(pairState.key, pairState.params); e.className = 'status ' + (pairState.cls || 'mut'); }
function renderRun() { var e = $('runStatus'); e.textContent = t(runState.key, runState.params); e.className = 'status ' + (runState.cls || 'mut'); }
function setPair(key, cls, params) { pairState = { key: key, cls: cls || 'mut', params: params || null }; renderPair(); }
function setRun(key, cls, params) { runState = { key: key, cls: cls || 'mut', params: params || null }; renderRun(); }
function showManual(show) { $('manualWrap').style.display = show ? 'block' : 'none'; }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ===================== elevation ===================== */
async function ensureElevated(auto) {
  if (auto && auto.elevated) { return true; }
  if (state.elevating) return false;
  state.elevating = true;
  $('dgElev').textContent = t('permGranting');
  $('dgElev').className = 'diag mut';
  var cmd = ELEVATE + ' ' + APP_ID + '; ' + ELEVATE + ' ' + SVC_ID;
  try {
    await lunaCall(HB, { method: 'exec', parameters: { command: cmd } });
  } catch (e) {
    state.elevating = false;
    $('dgElev').textContent = t('permFail');
    $('dgElev').className = 'diag err';
    return false;
  }
  try { await call('quit'); } catch (e) { /* it exits */ }
  for (var i = 0; i < 15; i++) {
    await sleep(1500);
    try { var s = await call('status'); if (s.automation && s.automation.elevated) { state.elevating = false; return true; } }
    catch (e) { /* respawning */ }
  }
  state.elevating = false;
  return false;
}

/* ===================== pairing ===================== */
async function pairWithHost(host) {
  state.host = host;
  setPair('pairPushLink');
  for (var i = 0; i < 15; i++) {
    var r = await call('pair', { host: host });
    if (r.paired) {
      state.appKey = r.appKey;
      setPair('pairedOk', 'ok');
      await loadAreas();
      showManual(false);
      return true;
    }
    await sleep(2000);
  }
  setPair('pairNotFound', 'err');
  return false;
}

async function pairFlow() {
  $('btnPair').disabled = true;
  try {
    setPair('pairSearching');
    var d = await call('discover');
    var bridges = d.bridges || [];
    if (!bridges.length) { setPair('pairNoBridge', 'err'); showManual(true); return; }
    await pairWithHost(bridges[0].ip);
  } catch (e) {
    setPair('pairErrManual', 'err', { e: errText(e) });
    showManual(true);
  } finally { $('btnPair').disabled = false; }
}

async function pairManual() {
  var ip = ($('manualIp').value || '').trim();
  if (!ip) { setPair('pairNeedIp', 'err'); return; }
  $('btnManual').disabled = true;
  try {
    setPair('pairChecking', 'mut', { ip: ip });
    var d = await call('discover', { ip: ip });
    if (d.bridges && d.bridges.length) await pairWithHost(d.bridges[0].ip);
  } catch (e) { setPair('err', 'err', { e: errText(e) }); }
  finally { $('btnManual').disabled = false; }
}

async function loadAreas() {
  var r = await call('configs', { host: state.host, appKey: state.appKey });
  var sel = $('selArea');
  sel.innerHTML = '';
  (r.configs || []).forEach(function (c) {
    var o = document.createElement('option');
    o.value = c.id;
    o.textContent = (c.name || t('zone')) + ' (' + c.channels + ' ' + t('lights') + ')';
    if (state.savedConfigId && c.id === state.savedConfigId) o.selected = true;
    sel.appendChild(o);
  });
  var has = !!(r.configs && r.configs.length);
  $('btnStart').disabled = !has;
  $('btnTest').disabled = !has;
}

/* ===================== run ===================== */
async function start() {
  try {
    setRun('runStarting');
    var r = await call('start', { host: state.host, appKey: state.appKey, configId: $('selArea').value });
    setRun('runOn', 'ok', { n: r.channels });
    $('btnStop').disabled = false;
  } catch (e) { setRun('err', 'err', { e: errText(e) }); }
}

async function stop() {
  try { await call('stop'); setRun('runOff'); $('btnStop').disabled = true; }
  catch (e) { setRun('err', 'err', { e: errText(e) }); }
}

async function toggleAuto() {
  var on = $('autoChk').checked;
  try { await call('setAuto', { on: on }); }
  catch (e) { $('autoChk').checked = !on; }
}

/* ===================== location (cities + manual coordinates) ===================== */
/* [name, lat, lon]. Polish cities first (default audience), then major world
   cities; "Other" reveals manual lat/lon so the dusk mode works anywhere. */
var CITIES = [
  ['Warszawa', 52.2297, 21.0122], ['Kraków', 50.0647, 19.9450],
  ['Łódź', 51.7592, 19.4560], ['Wrocław', 51.1079, 17.0385],
  ['Poznań', 52.4064, 16.9252], ['Gdańsk', 54.3520, 18.6466],
  ['Szczecin', 53.4285, 14.5528], ['Katowice', 50.2649, 19.0238],
  ['Lublin', 51.2465, 22.5684], ['Białystok', 53.1325, 23.1688],
  ['London', 51.5074, -0.1278], ['Berlin', 52.5200, 13.4050],
  ['Paris', 48.8566, 2.3522], ['Amsterdam', 52.3676, 4.9041],
  ['Madrid', 40.4168, -3.7038], ['Rome', 41.9028, 12.4964],
  ['Vienna', 48.2082, 16.3738], ['Stockholm', 59.3293, 18.0686],
  ['New York', 40.7128, -74.0060], ['Los Angeles', 34.0522, -118.2437],
  ['Chicago', 41.8781, -87.6298], ['Toronto', 43.6532, -79.3832],
  ['Sydney', -33.8688, 151.2093], ['Tokyo', 35.6762, 139.6503]
];
var OTHER = 'other';

function coordsVisible(show) { $('coordsWrap').style.display = show ? 'flex' : 'none'; }

function fillCities(lat, lon) {
  var sel = $('selCity');
  sel.innerHTML = '';
  var bestIdx = -1, bestD = 1e9;
  CITIES.forEach(function (c, i) {
    var o = document.createElement('option');
    o.value = i; o.textContent = c[0]; sel.appendChild(o);
    if (lat != null && lon != null) {
      var d = Math.abs(c[1] - lat) + Math.abs(c[2] - lon);
      if (d < bestD) { bestD = d; bestIdx = i; }
    }
  });
  var oo = document.createElement('option');
  oo.value = OTHER; oo.textContent = t('cityOther'); sel.appendChild(oo);
  if (lat != null && lon != null && bestD > 0.4) {
    sel.value = OTHER;
    $('inLat').value = lat; $('inLon').value = lon;
    coordsVisible(true);
  } else {
    sel.selectedIndex = bestIdx < 0 ? 0 : bestIdx;
    coordsVisible(false);
  }
}

function selectedCoords() {
  var v = $('selCity').value;
  if (v === OTHER) {
    var la = parseFloat(($('inLat').value || '').replace(',', '.'));
    var lo = parseFloat(($('inLon').value || '').replace(',', '.'));
    if (isNaN(la) || isNaN(lo)) return null;
    return [la, lo];
  }
  var c = CITIES[parseInt(v, 10) || 0];
  return [c[1], c[2]];
}

async function sendDark() {
  var on = $('darkChk').checked;
  var co = selectedCoords();
  if (!co) return; // Other selected but coordinates not entered yet
  try { await call('setDark', { on: on, lat: co[0], lon: co[1] }); }
  catch (e) { $('darkChk').checked = !on; }
}

function onCityChange() {
  coordsVisible($('selCity').value === OTHER);
  if ($('selCity').value !== OTHER && $('darkChk').checked) sendDark();
}

/* dusk/dawn offset: + = lights on earlier / off later */
function fillOffset(val) {
  var sel = $('selOffset');
  var keep = (val == null ? (sel.value !== '' ? sel.value : 0) : val);
  sel.innerHTML = '';
  for (var v = 90; v >= -90; v -= 15) {
    var o = document.createElement('option');
    o.value = v;
    o.textContent = v === 0 ? t('offNone') : (v > 0 ? t('offEarlier', { n: v }) : t('offLater', { n: -v }));
    sel.appendChild(o);
  }
  sel.value = String(parseInt(keep, 10) || 0);
}
async function sendOffset() {
  var m = parseInt($('selOffset').value, 10) || 0;
  try { await call('setOffset', { offsetMin: m }); } catch (e) {}
}
function fmtTime(iso) {
  if (!iso) return '—';
  var d = new Date(iso);
  var hh = d.getHours(), mm = d.getMinutes();
  return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
}

/* ===================== diagnostics ===================== */
async function testColors() {
  try {
    setRun('testStarting');
    var r = await call('test', { host: state.host, appKey: state.appKey, configId: $('selArea').value });
    setRun('testOn', 'ok', { n: r.channels });
    $('btnStop').disabled = false;
  } catch (e) { setRun('err', 'err', { e: errText(e) }); }
}

function toggleDiag() {
  var p = $('diagPanel');
  var show = p.style.display === 'none';
  p.style.display = show ? 'block' : 'none';
  $('btnDiag').textContent = show ? t('btnDiagHide') : t('btnDiagShow');
}

function dtlsLabel(d) {
  if (!d) return t('dtlsDash');
  if (d === 'connected') return t('dtlsOk');
  if (d === 'connecting') return t('dtlsConnecting');
  if (d === 'waiting') return t('dtlsDash');
  return t('dtlsErr', { d: d });
}
function capLabel(c, frames) {
  if (!c) return t('capDash');
  if (c === 'connected') return (frames > 0) ? t('capFlowing') : t('capWaitFrames');
  if (c === 'connected-idle') return t('capIdle');
  if (c === 'waiting') return t('capWaitPiccap');
  if (c === 'nv12_unsupported') return t('capNV12');
  if (c === 'port_busy') return t('capPortBusy');
  if (c === 'bind_error') return t('capBindErr');
  if (c === 'test') return t('capTest');
  return t('capOther', { c: c });
}

function renderAutomation(a) {
  if (!a) return;
  last.auto = a;
  $('dgElev').textContent = a.elevated ? t('permRoot') : t('permNone');
  $('dgElev').className = 'diag ' + (a.elevated ? 'ok' : 'err');
  $('dgBoot').textContent = a.bootInstalled ? t('bootYes') : t('bootNo');
  $('dgBoot').className = 'diag ' + (a.bootInstalled ? 'ok' : 'mut');
  $('dgPower').textContent = t('powerEvents', { n: (a.powerEvents || 0), s: (a.lastPowerState ? ' (' + a.lastPowerState + ')' : '') });
  $('dgPower').className = 'diag ' + ((a.powerEvents || 0) > 0 ? 'ok' : 'mut');
  $('dgErr').textContent = a.lastError ? t('lastErr', { e: a.lastError }) : '';
  $('dgErr').className = 'diag ' + (a.lastError ? 'err' : 'mut');
  if (typeof a.auto === 'boolean') $('autoChk').checked = a.auto;
  if (typeof a.darkOnly === 'boolean') $('darkChk').checked = a.darkOnly;
  var ds = $('darkStatus');
  if (a.darkOnly) {
    ds.textContent = a.darkOutside ? t('outDarkActive') : t('outLightWait');
    ds.className = 'status ' + (a.darkOutside ? 'ok' : 'mut');
  } else {
    ds.textContent = t('outOff', { s: (a.darkOutside ? t('outDark') : t('outLight')) });
    ds.className = 'status mut';
  }
  var dt = $('darkTimes');
  if (a.darkOnly && (a.onTime || a.offTime)) {
    dt.textContent = t('timesLine', { on: fmtTime(a.onTime), off: fmtTime(a.offTime) });
    dt.style.display = '';
  } else {
    dt.textContent = '';
    dt.style.display = 'none';
  }
  if (typeof a.offsetMin === 'number' && document.activeElement !== $('selOffset')) {
    $('selOffset').value = String(a.offsetMin);
  }
}

function renderNative(n) {
  last.native = n;
  var dtlsBad = n && n.dtls && n.dtls !== 'waiting' && n.dtls !== 'connecting' && n.dtls !== 'connected';
  $('stDtls').className = 'diag ' + (n && n.dtls === 'connected' ? 'ok' : (dtlsBad ? 'err' : 'mut'));
  $('stDtls').textContent = dtlsLabel(n && n.dtls);
  var capBad = n && (n.capture === 'port_busy' || n.capture === 'bind_error' || n.capture === 'nv12_unsupported');
  var capLive = n && n.capture === 'connected' && n.frames > 0;
  $('stCap').className = 'diag ' + (capLive ? 'ok' : (capBad ? 'err' : 'mut'));
  $('stCap').textContent = capLabel(n && n.capture, n && n.frames);
  $('stFrames').textContent = t('frames', { n: (n ? n.frames : '—') });
  $('stColor').textContent = t('lastColor', { c: (n && n.last ? 'RGB(' + n.last.join(', ') + ')' : '—') });
}

function refreshStatus() {
  call('status').then(function (s) {
    renderAutomation(s && s.automation);
    renderNative(s && s.native);
    last.running = !!(s && s.running);
    last.retrying = !!(s && s.retrying);
    var n = s && s.native;
    if (s && s.running) { $('btnStop').disabled = false; if (n && n.frames > 0) setRun('runOnShort', 'ok'); }
    else if (s && s.retrying) setRun('runRetry', 'mut');
  }).catch(function () {});
}

/* ===================== sliders ===================== */
var ctlTimer = null;
function sendControl() {
  var bright = parseInt($('rngBright').value, 10) / 100;
  var speed = parseInt($('rngSpeed').value, 10) / 100;
  call('control', { bright: bright, speed: speed }).catch(function () {});
}
function onSlide() {
  $('valBright').textContent = $('rngBright').value + '%';
  $('valSpeed').textContent = $('rngSpeed').value + '%';
  if (ctlTimer) return;
  ctlTimer = setTimeout(function () { ctlTimer = null; sendControl(); }, 150);
}
function initSliders(c) {
  if (c && c.bright != null) $('rngBright').value = Math.round(c.bright * 100);
  if (c && c.speed != null) $('rngSpeed').value = Math.round(c.speed * 100);
  $('valBright').textContent = $('rngBright').value + '%';
  $('valSpeed').textContent = $('rngSpeed').value + '%';
  ['rngBright', 'rngSpeed'].forEach(function (id) {
    $(id).addEventListener('input', onSlide);
    $(id).addEventListener('change', sendControl);
  });
}

/* ===================== language switch ===================== */
function applyStatic() {
  document.documentElement.lang = lang;
  var nodes = document.querySelectorAll('[data-i18n]');
  for (var i = 0; i < nodes.length; i++) {
    var k = nodes[i].getAttribute('data-i18n');
    nodes[i].textContent = t(k);
  }
  var ph = document.querySelectorAll('[data-i18n-ph]');
  for (var j = 0; j < ph.length; j++) {
    ph[j].setAttribute('placeholder', t(ph[j].getAttribute('data-i18n-ph')));
  }
}
function setLang(l) {
  if (l !== 'pl' && l !== 'en') return;
  lang = l;
  try { window.localStorage.setItem('hsg_lang', l); } catch (e) {}
  $('langPl').className = (l === 'pl' ? 'on' : '');
  $('langEn').className = (l === 'en' ? 'on' : '');
  applyStatic();
  // repaint the "Other" option label and dynamic lines
  var otherOpt = $('selCity').querySelector('option[value="' + OTHER + '"]');
  if (otherOpt) otherOpt.textContent = t('cityOther');
  fillOffset(null); // relabel offset options in the new language, keep selection
  renderPair(); renderRun();
  if (last.auto) renderAutomation(last.auto);
  renderNative(last.native);
  $('btnDiag').textContent = ($('diagPanel').style.display === 'none') ? t('btnDiagShow') : t('btnDiagHide');
}

/* ===================== init ===================== */
async function init() {
  var c = null;
  try { c = await call('config'); } catch (e) { /* not paired yet */ }
  initSliders(c);
  fillCities(c && c.automation && c.automation.lat, c && c.automation && c.automation.lon);
  fillOffset(c && c.automation && c.automation.offsetMin);
  if (c) {
    renderAutomation(c.automation);
    if (typeof (c.automation && c.automation.auto) === 'boolean') $('autoChk').checked = c.automation.auto;
    if (c.paired) {
      state.host = c.host; state.appKey = c.appKey; state.savedConfigId = c.configId;
      setPair('pairedSaved', 'ok');
      try { await loadAreas(); } catch (e) { setPair('pairNoZones', 'err', { e: errText(e) }); }
    }
    ensureElevated(c.automation).then(function () { refreshStatus(); });
  }
  refreshStatus();
  setInterval(refreshStatus, 1500);
}

$('langPl').addEventListener('click', function () { setLang('pl'); });
$('langEn').addEventListener('click', function () { setLang('en'); });
$('btnPair').addEventListener('click', pairFlow);
$('btnManual').addEventListener('click', pairManual);
$('btnStart').addEventListener('click', start);
$('btnStop').addEventListener('click', stop);
$('btnTest').addEventListener('click', testColors);
$('btnDiag').addEventListener('click', toggleDiag);
$('btnCoords').addEventListener('click', function () { sendDark(); });
$('autoChk').addEventListener('change', toggleAuto);
$('darkChk').addEventListener('change', sendDark);
$('selCity').addEventListener('change', onCityChange);
$('selOffset').addEventListener('change', sendOffset);

// set the initial language (PL default, or the remembered choice) then start
setLang(lang);
init();
