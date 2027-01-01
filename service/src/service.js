'use strict';

/**
 * webOS luna service for GlowCast for Hue. Control-plane for the native huestream
 * binary, plus pairing, settings, and TV-power automation.
 *
 * Methods (luna://com.tytus77.glowcast.service/...):
 *   /config          -> saved pairing + settings + elevated/auto (UI opens ready)
 *   /discover /pair /configs          -> bridge discovery & pairing
 *   /start /stop /test                -> manual sync control (+ color test)
 *   /control {bright?, speed?}        -> live brightness/responsiveness, remembered
 *   /setAuto {on}                     -> automation switch "sync with the TV"
 *   /status                           -> running + native + automation state
 *   /boot                             -> poked by boot script after a reboot
 *   /quit                             -> exit the process (used after elevation)
 *
 * ELEVATION: a plain JS service runs jailed and cannot subscribe to tvpower or
 * write the webosbrew boot dir — so automation silently fails. Like PicCap, the
 * FRONTEND elevates us via Homebrew Channel (elevate-service) and restarts us;
 * we report getuid()==0 so the UI can show/drive that. Everything degrades
 * gracefully when not elevated (manual sync still works).
 *
 * AUTOMATION: an explicit switch (config.auto, ON by default). While on, we stay
 * resident (keepAlive), subscribe to tvpower, and keep a boot entry; sync runs
 * whenever the TV is "Active" and stops on standby/off. Resume retries with
 * backoff (Wi-Fi/bridge may not be ready right after wake).
 */

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const Service = require('webos-service');
const bridge = require('./hue/bridge');
const {
  startSync, readStatus, writeControl,
  STATUS_FILE, DEFAULT_BRIGHT, DEFAULT_ALPHA,
} = require('./main');
const sun = require('./sun');

// default location for the "dark outside" calc (Warsaw); user picks a city in UI
const DEFAULT_LAT = 52.2297, DEFAULT_LON = 21.0122;

const SERVICE_ID = 'com.tytus77.glowcast.service';
const service = new Service(SERVICE_ID);

const CONFIG_CANDIDATES = [
  process.env.HSG_CONFIG,
  '/media/internal/glowcast.json',
  path.join(__dirname, '..', 'config.json'),
].filter(Boolean);
// Legacy config from the pre-rename app (Hue Sync GX) — read-only fallback so an
// existing pairing carries over to the renamed app; first save migrates it.
const LEGACY_CONFIG = '/media/internal/huesyncgx.json';

// Boot autostart (rooted webOS / webosbrew), mirrors PicCap's mechanism.
const STARTUP_DIR = '/var/lib/webosbrew/init.d';
const STARTUP_LINK = STARTUP_DIR + '/glowcastautostart';
const STARTUP_SCRIPT = path.join(__dirname, '..', 'glowcastautostart');
const LEGACY_STARTUP_LINK = STARTUP_DIR + '/huesyncgxautostart'; // old app's boot entry

let controller = null;
let currentConfig = null;
let keepAlive = null;

// automation / diagnostic state (surfaced via /status so one photo explains a failure)
let powerEvents = 0;
let lastPowerState = null;
let lastError = null;
let bootInstalled = false;
let startTimer = null;
let darkTimer = null;   // periodic "has it got dark yet?" check while TV is on
let pollTimer = null;   // periodic one-shot power-state poll (subscription fallback)
let autoStarted = false; // true if the current session was started by automation (not by hand)
let manualOff = false;   // user pressed Wyłącz: don't auto-restart until a power cycle / re-enable
let startTries = 0;

function isElevated() {
  try { return typeof process.getuid === 'function' && process.getuid() === 0; }
  catch (_) { return false; }
}

function saveConfig(cfg) {
  currentConfig = Object.assign({}, currentConfig, cfg);
  let saved = false;
  for (const p of CONFIG_CANDIDATES) {
    try { fs.writeFileSync(p, JSON.stringify(currentConfig, null, 2)); saved = true; }
    catch (_) {}
  }
  return saved;
}
function readConfig() {
  for (const p of CONFIG_CANDIDATES) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) {}
  }
  // Carry over pairing/settings from the pre-rename app, if present.
  try { return JSON.parse(fs.readFileSync(LEGACY_CONFIG, 'utf8')); } catch (_) {}
  return null;
}
function clearStatus() { try { fs.unlinkSync(STATUS_FILE); } catch (_) {} }

function isPaired() { return !!(currentConfig && currentConfig.host && currentConfig.appKey && currentConfig.clientKey); }
function autoOn() { return !currentConfig || currentConfig.auto !== false; } // default ON
function darkOnly() { return !!(currentConfig && currentConfig.darkOnly); }   // default OFF
function getLat() { return currentConfig && currentConfig.lat != null ? currentConfig.lat : DEFAULT_LAT; }
function getLon() { return currentConfig && currentConfig.lon != null ? currentConfig.lon : DEFAULT_LON; }
// Dusk/dawn offset in minutes: + = lights on earlier / off later (wider window).
function getOffsetMin() {
  var o = currentConfig && currentConfig.offsetMin;
  if (o == null || isNaN(o)) return 0;
  return Math.max(-90, Math.min(90, o | 0));
}
function isDarkNow() {
  try { return sun.isDarkWithOffset(new Date(), getLat(), getLon(), getOffsetMin()); }
  catch (_) { return true; }
}
// Cached upcoming on/off times (heavy to compute; refresh at most every ~2 min).
let windowCache = null, windowCacheAt = 0;
function getWindowTimes() {
  var now = Date.now();
  if (windowCache && (now - windowCacheAt) < 120000) return windowCache;
  try { windowCache = sun.windowTimes(new Date(), getLat(), getLon(), getOffsetMin()); }
  catch (_) { windowCache = { on: null, off: null }; }
  windowCacheAt = now;
  return windowCache;
}
function invalidateWindowCache() { windowCache = null; windowCacheAt = 0; }
function getBright() { return currentConfig && currentConfig.bright != null ? currentConfig.bright : DEFAULT_BRIGHT; }
function getAlpha() { return currentConfig && currentConfig.alpha != null ? currentConfig.alpha : DEFAULT_ALPHA; }

// ---- residency: keep the JS service alive to react to power events ----
function ensureResident() {
  if (keepAlive || !service.activityManager) return;
  try { service.activityManager.create('keepAlive', (a) => { keepAlive = a; }); }
  catch (e) { lastError = 'keepAlive: ' + e.message; }
}
function releaseResident() {
  if (keepAlive && service.activityManager) {
    try { service.activityManager.complete(keepAlive, () => {}); } catch (_) {}
  }
  keepAlive = null;
}

// ---- boot autostart symlink ----
function installAutostart() {
  try { fs.mkdirSync(STARTUP_DIR, 0o755); } catch (_) {}
  try { fs.chmodSync(STARTUP_SCRIPT, 0o755); } catch (_) {}
  try { fs.unlinkSync(LEGACY_STARTUP_LINK); } catch (_) {} // drop the old app's boot entry
  try { fs.unlinkSync(STARTUP_LINK); } catch (_) {}
  try { fs.symlinkSync(STARTUP_SCRIPT, STARTUP_LINK); bootInstalled = true; }
  catch (e) { bootInstalled = false; lastError = 'boot: ' + e.message; }
  return bootInstalled;
}
function removeAutostart() {
  try { fs.unlinkSync(STARTUP_LINK); } catch (_) {}
  bootInstalled = false;
}

// ---- sync lifecycle ----
function cancelStartTimer() { if (startTimer) { clearTimeout(startTimer); startTimer = null; } startTries = 0; }
function clearDarkTimer() { if (darkTimer) { clearInterval(darkTimer); darkTimer = null; } }

function stopController() {
  cancelStartTimer();
  if (controller) { try { controller.stop(); } catch (_) {} controller = null; }
  clearStatus();
}

function powerActiveish() { return lastPowerState == null || lastPowerState === 'Active'; }

// Dark-mode reconcile loop: while "only when dark" is on, start sync at dusk
// (if the TV is on) and stop it at dawn — but only stop a session WE auto-started,
// so a sync the user starts by hand during the day is never cut off.
function reconcileDark() {
  if (!autoOn() || !isPaired() || !darkOnly()) { clearDarkTimer(); return; }
  if (isDarkNow()) {
    if (!controller && !manualOff && powerActiveish()) { autoStarted = true; scheduleStart('dusk'); }
  } else {
    if (controller && autoStarted) { console.log('[hsg] dawn -> stop'); stopController(); }
  }
}
function ensureDarkLoop() {
  if (autoOn() && isPaired() && darkOnly()) {
    if (!darkTimer) darkTimer = setInterval(reconcileDark, 5 * 60 * 1000); // every 5 min
    reconcileDark();
  } else {
    clearDarkTimer();
  }
}

// Decide whether to auto-start now. With "only when dark" on, defer to the dark
// loop (starts at dusk); otherwise start now.
function maybeAutoStart(reason) {
  if (controller) return;
  if (!autoOn() || !isPaired() || manualOff) return;
  if (darkOnly()) {
    ensureDarkLoop();
    if (isDarkNow() && powerActiveish()) { autoStarted = true; scheduleStart(reason); }
    return;
  }
  autoStarted = true;
  scheduleStart(reason);
}

// Start, retrying with backoff — Wi-Fi/bridge may not be ready right after wake.
function scheduleStart(reason) {
  if (controller) return;
  doStart({}, false).then(() => {
    startTries = 0; lastError = null;
    console.log('[hsg] sync started (' + reason + ')');
  }).catch((e) => {
    lastError = 'start: ' + (e.message || e);
    startTries++;
    if (!autoOn() || !isPaired() || startTries > 8) return;
    const delay = Math.min(30000, 2000 * Math.pow(2, startTries - 1));
    console.log('[hsg] start failed (' + reason + '), retry ' + startTries + ' in ' + delay + 'ms: ' + lastError);
    if (startTimer) clearTimeout(startTimer);
    startTimer = setTimeout(() => { startTimer = null; scheduleStart(reason + '/retry'); }, delay);
  });
}

// ---- power state subscription ----
const POWER_URI = 'luna://com.webos.service.tvpower/power/getPowerState';

function onPowerState(state) {
  powerEvents++;
  lastPowerState = state;
  const active = state === 'Active';
  if (active) {
    maybeAutoStart('power Active');
  } else {
    manualOff = false; // a power cycle clears a manual pause: next wake auto-starts
    if (controller || startTimer) { console.log('[hsg] power ' + state + ' -> stop'); stopController(); }
  }
}

// Handle any reply from getPowerState (subscription or one-shot poll). Crucially
// records an error reply (e.g. permission denied) to lastError — previously such
// replies were silently dropped, which is why the screen showed 0 power events
// with no reason.
function onPowerReply(payload, src) {
  if (!payload) return;
  if (payload.returnValue === false) {
    lastError = src + ': ' + (payload.errorText || ('code ' + payload.errorCode));
    return;
  }
  if (typeof payload.state === 'string') onPowerState(payload.state);
}

// getPowerState is only on the PRIVATE luna bus; the webos-service node module
// calls the PUBLIC bus, which answers 'Unknown method "getPowerState"'. So we
// poll it with luna-send instead (our elevated service runs it on the private
// bus, exactly as PicCap's own scripts do). Poll is frequent enough that standby
// is detected within a few seconds.
function pollPowerOnce() {
  exec('luna-send -n 1 ' + POWER_URI + " '{}'", { timeout: 4000 }, (err, stdout, stderr) => {
    if (err) {
      lastError = 'power poll: ' + String(stderr || err.message).trim().slice(0, 90);
      return;
    }
    let p = null;
    try { p = JSON.parse(stdout); } catch (e) { lastError = 'power parse: ' + String(stdout).trim().slice(0, 60); return; }
    onPowerReply(p, 'power');
  });
}
function startPowerPoll() {
  if (pollTimer) return;
  pollPowerOnce();
  pollTimer = setInterval(pollPowerOnce, 12000); // ~12s: standby/wake detected promptly
}
function clearPowerPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

// Bring up everything automation needs (idempotent). Call when auto is on.
function ensureAutomation() {
  if (!autoOn()) return;
  ensureResident();
  startPowerPoll();
  installAutostart();
  ensureDarkLoop();
}

function automationState() {
  var w = getWindowTimes();
  return {
    auto: autoOn(),
    elevated: isElevated(),
    bootInstalled: bootInstalled,
    powerEvents: powerEvents,
    lastPowerState: lastPowerState,
    lastError: lastError,
    darkOnly: darkOnly(),
    darkOutside: isDarkNow(),
    lat: getLat(),
    lon: getLon(),
    offsetMin: getOffsetMin(),
    onTime: w.on ? w.on.toISOString() : null,
    offTime: w.off ? w.off.toISOString() : null,
  };
}

// -----------------------------------------------------------------------------

service.register('config', (message) => {
  const saved = currentConfig || readConfig();
  if (saved) currentConfig = saved;
  // opening the app with automation on should start sync if it isn't running
  if (autoOn() && isPaired() && !controller) { ensureAutomation(); maybeAutoStart('app open'); }
  message.respond({
    returnValue: true,
    paired: isPaired(),
    host: saved && saved.host,
    appKey: saved && saved.appKey,
    configId: saved && saved.configId,
    bright: getBright(),
    speed: getAlpha(),
    automation: automationState(),
  });
});

service.register('discover', async (message) => {
  const manual = message.payload && message.payload.ip;
  const saved = currentConfig || readConfig();
  try {
    if (manual) {
      const v = await bridge.verifyHost(manual);
      if (!v) return message.respond({ returnValue: false, errorText: 'Pod ' + manual + ' nie znaleziono mostka Hue.' });
      return message.respond({ returnValue: true, bridges: [v] });
    }
    const bridges = await bridge.discover(saved && saved.host);
    message.respond({ returnValue: true, bridges: bridges });
  } catch (e) { message.respond({ returnValue: false, errorText: e.message }); }
});

service.register('pair', async (message) => {
  const host = message.payload.host;
  if (!host) return message.respond({ returnValue: false, errorText: 'host required' });
  try {
    const res = await bridge.pair(host);
    if (!res) return message.respond({ returnValue: true, paired: false });
    saveConfig({ host: host, appKey: res.appKey, clientKey: res.clientKey });
    message.respond({ returnValue: true, paired: true, appKey: res.appKey, clientKey: res.clientKey });
  } catch (e) { message.respond({ returnValue: false, errorText: e.message }); }
});

service.register('configs', async (message) => {
  const { host, appKey } = message.payload;
  try {
    const configs = await bridge.getEntertainmentConfigs(host, appKey);
    message.respond({
      returnValue: true,
      configs: configs.map((c) => ({ id: c.id, name: c.metadata && c.metadata.name, channels: (c.channels || []).length })),
    });
  } catch (e) { message.respond({ returnValue: false, errorText: e.message }); }
});

async function doStart(payload, test) {
  if (controller) { await controller.stop(); controller = null; }
  const saved = currentConfig || readConfig() || {};
  const cfg = {
    host: payload.host || saved.host,
    appKey: payload.appKey || saved.appKey,
    clientKey: payload.clientKey || saved.clientKey,
    configId: payload.configId || saved.configId,
    alpha: payload.speed != null ? payload.speed : getAlpha(),
    bright: payload.bright != null ? payload.bright : getBright(),
    fps: payload.fps,
    test: !!test,
  };
  if (!cfg.host || !cfg.appKey || !cfg.clientKey) throw new Error('brak sparowanego mostka');
  controller = await startSync(cfg);
  if (!test) saveConfig({ host: cfg.host, appKey: cfg.appKey, clientKey: cfg.clientKey, configId: cfg.configId });
  else currentConfig = Object.assign({}, currentConfig, { configId: cfg.configId });
  return controller;
}

service.register('start', async (message) => {
  try {
    cancelStartTimer();
    const ctrl = await doStart(message.payload, false);
    autoStarted = false;       // manual start — never auto-stopped at dawn
    manualOff = false;         // clear any prior manual pause
    ensureAutomation();        // make it follow the TV from now on
    ensureDarkLoop();          // keep dusk/dawn logic coherent if dark-mode is on
    message.respond({ returnValue: true, running: true, channels: ctrl.channels, automation: automationState() });
  } catch (e) { lastError = 'start: ' + e.message; message.respond({ returnValue: false, errorText: e.message }); }
});

service.register('test', async (message) => {
  try {
    cancelStartTimer();
    const ctrl = await doStart(message.payload, true);
    message.respond({ returnValue: true, running: true, test: true, channels: ctrl.channels });
  } catch (e) { message.respond({ returnValue: false, errorText: e.message }); }
});

// Manual stop. Leaves the automation switch as-is: if auto is on, sync returns
// on the next wake / app open. To keep it off, turn the auto switch off.
service.register('stop', async (message) => {
  try {
    manualOff = true;  // respect the manual stop until a power cycle / re-enable
    stopController();
    message.respond({ returnValue: true, running: false, automation: automationState() });
  } catch (e) { message.respond({ returnValue: false, errorText: e.message }); }
});

// Automation switch: "sync automatically with the TV".
service.register('setAuto', (message) => {
  const on = !!(message.payload && message.payload.on);
  saveConfig({ auto: on });
  if (on) {
    manualOff = false;
    ensureAutomation();
    maybeAutoStart('auto on');
  } else {
    stopController();
    removeAutostart();
    releaseResident();
    clearPowerPoll();
    clearDarkTimer();
  }
  message.respond({ returnValue: true, automation: automationState() });
});

// "Only auto-start when it's dark outside" + the location used to compute dusk.
// Manual start is never gated by this. If the TV is already on, arming the dark
// timer means sync starts by itself the moment it gets dark.
service.register('setDark', (message) => {
  const p = message.payload || {};
  const patch = {};
  if (typeof p.on === 'boolean') patch.darkOnly = p.on;
  if (p.lat != null && !isNaN(parseFloat(p.lat))) patch.lat = parseFloat(p.lat);
  if (p.lon != null && !isNaN(parseFloat(p.lon))) patch.lon = parseFloat(p.lon);
  if (p.offsetMin != null && !isNaN(parseInt(p.offsetMin, 10))) {
    patch.offsetMin = Math.max(-90, Math.min(90, parseInt(p.offsetMin, 10)));
  }
  if (Object.keys(patch).length) saveConfig(patch);
  invalidateWindowCache();
  manualOff = false; // toggling the dark switch is an explicit user action
  // re-evaluate: start/stop per the dusk/dawn loop, or drop the gate entirely
  ensureDarkLoop();
  if (autoOn() && isPaired() && !controller) maybeAutoStart('setDark');
  message.respond({ returnValue: true, automation: automationState() });
});

// Dusk/dawn time offset in minutes (-90..+90): + = on earlier / off later.
service.register('setOffset', (message) => {
  const p = message.payload || {};
  let m = parseInt(p.offsetMin, 10);
  if (isNaN(m)) return message.respond({ returnValue: false, errorText: 'offsetMin required' });
  m = Math.max(-90, Math.min(90, m));
  saveConfig({ offsetMin: m });
  invalidateWindowCache();
  // re-evaluate the dusk/dawn window immediately with the new offset
  if (autoOn() && isPaired() && darkOnly()) reconcileDark();
  message.respond({ returnValue: true, automation: automationState() });
});

// Live sliders: brightness + responsiveness (0..1), applied instantly, remembered.
service.register('control', (message) => {
  const p = message.payload || {};
  const patch = {};
  if (p.bright != null) patch.bright = Math.max(0, Math.min(1, parseFloat(p.bright)));
  if (p.speed != null) patch.alpha = Math.max(0.01, Math.min(1, parseFloat(p.speed)));
  if (Object.keys(patch).length) saveConfig(patch);
  writeControl(getBright(), getAlpha());
  message.respond({ returnValue: true, bright: getBright(), speed: getAlpha() });
});

service.register('status', (message) => {
  const native = controller ? readStatus() : null;
  message.respond({
    returnValue: true,
    running: !!controller,
    retrying: !!startTimer,
    native: native,
    paired: isPaired(),
    automation: automationState(),
  });
});

// Poked by the boot autostart script after a full reboot.
service.register('boot', (message) => {
  currentConfig = currentConfig || readConfig();
  if (autoOn() && isPaired()) { ensureAutomation(); maybeAutoStart('boot'); }
  message.respond({ returnValue: true, automation: automationState() });
});

// Exit the process (frontend calls this after elevation so luna restarts us as root).
service.register('quit', (message) => {
  message.respond({ returnValue: true });
  setTimeout(() => process.exit(0), 300);
});

// On load (any luna call wakes us): restore state and, if automation is on,
// bring it up. The power subscription then drives start/stop.
currentConfig = readConfig() || null;
if (autoOn() && isPaired()) {
  ensureAutomation();
  // fallback: if no power event arrives shortly (some stacks are quiet), assume
  // the TV is on and try to start — a later standby event will still stop it.
  setTimeout(() => {
    if (autoOn() && isPaired() && !controller && !startTimer && powerEvents === 0) maybeAutoStart('load fallback');
  }, 4000);
}
