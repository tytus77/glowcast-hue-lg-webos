'use strict';

/**
 * Hue Bridge v2 client: discovery, one-tap pairing, entertainment config
 * lookup, and stream activation via the local CLIP v2 REST API (HTTPS).
 *
 * The bridge uses a self-signed cert, so we disable cert verification for the
 * LAN connection (standard for all Hue local integrations). Pairing returns an
 * application key (username) and a clientkey; the clientkey (hex) is the DTLS
 * PSK used by the Entertainment stream.
 *
 * NOTE: network/TLS calls here need validation against the live bridge on the
 * TV; the shapes follow the documented CLIP v2 API.
 */

const https = require('https');

const agent = new https.Agent({ rejectUnauthorized: false });

function request(host, method, path, { appKey, body } = {}) {
  const payload = body ? JSON.stringify(body) : null;
  const headers = { 'Content-Type': 'application/json' };
  if (appKey) headers['hue-application-key'] = appKey;
  if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, method, path, headers, agent, timeout: 8000 },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: data ? JSON.parse(data) : null });
          } catch (e) {
            resolve({ status: res.statusCode, json: null, raw: data });
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('bridge request timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const dgram = require('dgram');

/** Verify a host is actually a Hue bridge (unauthenticated GET /api/config). */
function verifyHost(host) {
  return new Promise((resolve) => {
    const req = https.request(
      { host, method: 'GET', path: '/api/config', agent, timeout: 3000 },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          try {
            const j = JSON.parse(d);
            resolve(j && (j.bridgeid || j.modelid) ? { id: j.bridgeid, ip: host } : null);
          } catch (_) { resolve(null); }
        });
      }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Local SSDP (UPnP) scan for Hue bridges — works without cloud/internet. */
function discoverSSDP(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const found = {};
    let sock;
    try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); }
    catch (_) { return resolve([]); }
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n' +
      'MAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n'
    );
    sock.on('message', (buf) => {
      const s = buf.toString();
      if (/IpBridge|hue-bridgeid|FreeRTOS\/.*IpBridge/i.test(s)) {
        const m = s.match(/LOCATION:\s*http:\/\/([0-9.]+)/i);
        if (m) found[m[1]] = { id: null, ip: m[1] };
      }
    });
    sock.on('error', () => { try { sock.close(); } catch (_) {} resolve([]); });
    sock.bind(() => {
      try { sock.send(msg, 0, msg.length, 1900, '239.255.255.250'); } catch (_) {}
    });
    setTimeout(() => { try { sock.close(); } catch (_) {} resolve(Object.values(found)); }, timeoutMs);
  });
}

/**
 * Discover bridges. Tries, in order: the last-known IP (fast, offline),
 * the Hue cloud discovery endpoint, then a local SSDP scan. Returns a list and,
 * if everything fails, throws with a human-readable reason.
 * @param {string} [hintIp] last-known bridge IP to try first
 */
async function discover(hintIp) {
  const out = [];
  const seen = {};
  const add = (b) => { if (b && b.ip && !seen[b.ip]) { seen[b.ip] = 1; out.push(b); } };

  if (hintIp) { const v = await verifyHost(hintIp); if (v) add(v); }

  let cloudErr = null;
  try {
    const { status, json } = await request('discovery.meethue.com', 'GET', '/');
    if (status === 200 && Array.isArray(json)) json.forEach((b) => add({ id: b.id, ip: b.internalipaddress }));
    else cloudErr = 'cloud status ' + status;
  } catch (e) { cloudErr = 'cloud unreachable'; }

  if (out.length === 0) {
    try { (await discoverSSDP()).forEach(add); } catch (_) {}
  }
  if (out.length === 0) {
    const e = new Error('Nie znaleziono mostka (chmura: ' + (cloudErr || 'ok') + ', SSDP: brak). Podaj IP ręcznie.');
    e.code = 'NO_BRIDGE';
    throw e;
  }
  return out;
}

/**
 * One-tap pairing. Call repeatedly while prompting the user to press the bridge
 * link button; resolves once the button was pressed.
 * @returns {Promise<{appKey,clientKey}|null>} null = button not pressed yet
 */
async function pair(host, appName = 'hue-sync-gx', device = 'lg-gx') {
  const { json } = await request(host, 'POST', '/api', {
    body: { devicetype: `${appName}#${device}`, generateclientkey: true },
  });
  if (Array.isArray(json) && json[0]) {
    if (json[0].error && json[0].error.type === 101) return null; // link button not pressed
    if (json[0].success) {
      return { appKey: json[0].success.username, clientKey: json[0].success.clientkey };
    }
  }
  return null;
}

/** List entertainment configurations (the "areas" set up in the Hue app). */
async function getEntertainmentConfigs(host, appKey) {
  const { json } = await request(host, 'GET', '/clip/v2/resource/entertainment_configuration', { appKey });
  return (json && json.data) || [];
}

/**
 * Resolve channel positions for a configuration, ordered by channel_id.
 * @returns {Array<{x:number,y:number}>}
 */
function channelPositions(config) {
  const channels = (config.channels || []).slice().sort((a, b) => a.channel_id - b.channel_id);
  return channels.map((ch) => {
    const p = ch.position || { x: 0, y: 0, z: 0 };
    return { id: ch.channel_id, x: p.x, y: p.y };
  });
}

/** Start streaming on a configuration (must be done before sending UDP). */
async function startStream(host, appKey, configId) {
  return request(host, 'PUT', `/clip/v2/resource/entertainment_configuration/${configId}`, {
    appKey,
    body: { action: 'start' },
  });
}

/** Stop streaming (release the config). */
async function stopStream(host, appKey, configId) {
  return request(host, 'PUT', `/clip/v2/resource/entertainment_configuration/${configId}`, {
    appKey,
    body: { action: 'stop' },
  });
}

module.exports = {
  discover,
  discoverSSDP,
  verifyHost,
  pair,
  getEntertainmentConfigs,
  channelPositions,
  startStream,
  stopStream,
};
