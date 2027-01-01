'use strict';

/**
 * hue-sync-gx control-plane (Node, runs on webOS 5 / Node 8.12).
 *
 * The heavy lifting (receive capture frames -> zones -> DTLS stream to the
 * bridge) is done by the native `huestream` binary, because webOS 5 ships
 * Node 8.12 which cannot run modern pure-JS DTLS. This module:
 *   1. reads the entertainment configuration + channel positions from the bridge,
 *   2. auto-maps screen regions to channels,
 *   3. activates the Entertainment stream over CLIP v2 (HTTPS),
 *   4. writes the native binary's config file and spawns it,
 *   5. on stop, kills the binary and deactivates the stream.
 *
 * Capture itself is provided by webosbrew hyperion-webos / PicCap, pointed at
 * 127.0.0.1:19400 (the port the native binary listens on).
 */

const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');
const bridge = require('./hue/bridge');
const { regionsFromPositions } = require('./pipeline/zones');

const NATIVE_BIN = process.env.HSG_BIN || path.join(__dirname, '..', 'bin', 'huestream');
const CONFIG_TXT = process.env.HSG_CONFIG_TXT || path.join(__dirname, '..', 'huestream.cfg');
const STATUS_FILE = process.env.HSG_STATUS || '/tmp/huestream.status.json';
const PID_FILE = process.env.HSG_PID || '/tmp/huestream.pid';
const CTL_FILE = process.env.HSG_CTL || '/tmp/huestream.ctl';

const DEFAULT_BRIGHT = 1.0;   // full brightness
const DEFAULT_ALPHA = 0.3;    // today's smoothing (responsiveness)

function clampUnit(v, dflt) {
  v = parseFloat(v);
  if (isNaN(v)) return dflt;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

/* Write the live control file read by huestream: brightness + responsiveness.
 * Applies while streaming, without restarting the binary. */
function writeControl(bright, alpha) {
  const b = clampUnit(bright, DEFAULT_BRIGHT);
  const a = clampUnit(alpha, DEFAULT_ALPHA) || 0.01;
  try { fs.writeFileSync(CTL_FILE, b.toFixed(4) + ' ' + a.toFixed(4) + '\n'); return true; }
  catch (_) { return false; }
}

/**
 * Kill any previous huestream process so it releases the capture port (19400).
 * A leftover instance from an earlier run would keep accepting frames while the
 * new one fails to bind — the classic "lights on, no color" symptom. Belt and
 * suspenders: by pidfile, then by name.
 */
function killOldHuestream() {
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8'), 10);
    if (pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch (_) {} }
  } catch (_) {}
  for (const cmd of ['killall -q huestream', 'pkill -9 -f bin/huestream']) {
    try { execSync(cmd, { stdio: 'ignore', timeout: 2000 }); } catch (_) {}
  }
  try { fs.unlinkSync(PID_FILE); } catch (_) {}
}

function clearStatusFile() { try { fs.unlinkSync(STATUS_FILE); } catch (_) {} }

function writeNativeConfig(cfg, positions, regions) {
  const lines = [
    `HOST=${cfg.host}`,
    `IDENTITY=${cfg.appKey}`,
    `PSKHEX=${cfg.clientKey}`,
    `CONFIGID=${cfg.configId}`,
    `FPS=${cfg.fps || 50}`,
    `ALPHA=${cfg.alpha != null ? cfg.alpha : DEFAULT_ALPHA}`,
    `BRIGHT=${cfg.bright != null ? cfg.bright : DEFAULT_BRIGHT}`,
    `STEP=${cfg.captureStep || 2}`,
    `TEST=${cfg.test ? 1 : 0}`,
    `STATUSFILE=${STATUS_FILE}`,
    `CTLFILE=${CTL_FILE}`,
    `CHANNELS=${positions.length}`,
  ];
  for (let i = 0; i < positions.length; i++) {
    const r = regions[i];
    lines.push(`${positions[i].id} ${r.x0.toFixed(4)} ${r.y0.toFixed(4)} ${r.x1.toFixed(4)} ${r.y1.toFixed(4)}`);
  }
  fs.writeFileSync(CONFIG_TXT, lines.join('\n') + '\n');
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch (_) { return null; }
}

/**
 * Start the sync pipeline.
 * @param {object} cfg {host, appKey, clientKey, configId, alpha?, fps?, captureStep?}
 * @returns {Promise<{stop:Function, channels:number, configId:string}>}
 */
async function startSync(cfg) {
  const configs = await bridge.getEntertainmentConfigs(cfg.host, cfg.appKey);
  const chosen = configs.find((c) => c.id === cfg.configId) || configs[0];
  if (!chosen) throw new Error('no entertainment configuration found on bridge');

  const positions = bridge.channelPositions(chosen);
  const regions = regionsFromPositions(positions);
  const fullCfg = Object.assign({}, cfg, { configId: chosen.id });
  writeNativeConfig(fullCfg, positions, regions);

  await bridge.startStream(cfg.host, cfg.appKey, chosen.id);

  killOldHuestream();           // release :19400 from any leftover instance
  clearStatusFile();
  // seed the live control file so sliders start at the saved values
  writeControl(cfg.bright != null ? cfg.bright : DEFAULT_BRIGHT,
               cfg.alpha != null ? cfg.alpha : DEFAULT_ALPHA);

  try { fs.chmodSync(NATIVE_BIN, 0o755); } catch (_) {}
  const child = spawn(NATIVE_BIN, [CONFIG_TXT], { stdio: ['ignore', 'pipe', 'pipe'] });
  try { fs.writeFileSync(PID_FILE, String(child.pid)); } catch (_) {}
  child.stdout.on('data', (d) => console.log('[huestream] ' + d.toString().trim()));
  child.stderr.on('data', (d) => console.log('[huestream] ' + d.toString().trim()));

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    try { child.kill('SIGTERM'); } catch (_) {}
    killOldHuestream();         // make sure it is really gone, frees the port
    clearStatusFile();
    try { await bridge.stopStream(cfg.host, cfg.appKey, chosen.id); } catch (_) {}
  }
  child.on('exit', (code) => { console.log('[huestream] exited ' + code); try { fs.unlinkSync(PID_FILE); } catch (_) {} });

  console.log(`[hue-sync-gx] started: ${(chosen.channels || []).length} channels -> ${cfg.host}`);
  return { stop, channels: (chosen.channels || []).length, configId: chosen.id };
}

if (require.main === module) {
  const cfgPath = process.env.HSG_JSON || path.join(__dirname, '..', 'config.json');
  startSync(JSON.parse(fs.readFileSync(cfgPath, 'utf8')))
    .then((ctrl) => {
      process.on('SIGTERM', () => ctrl.stop().then(() => process.exit(0)));
      process.on('SIGINT', () => ctrl.stop().then(() => process.exit(0)));
    })
    .catch((e) => { console.error('[fatal]', e); process.exit(1); });
}

module.exports = {
  startSync, writeNativeConfig, readStatus, writeControl,
  STATUS_FILE, CTL_FILE, DEFAULT_BRIGHT, DEFAULT_ALPHA,
};
