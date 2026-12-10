'use strict';
/* استخبى — two-phone hide and seek. Host is authoritative; guest sends intents. */

var PREFIX = 'hsk2-';
var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
var ROUND_SECONDS = (function () {
  var t = parseInt((location.search.match(/[?&]t=(\d+)/) || [])[1], 10);
  return t >= 6 && t <= 600 ? t : 90;
})();
var SNEAK_CD = 2200;   // hider move cooldown ms
var OPEN_MS = 900;     // seeker opening a spot ms
var MOVE_MS = 700;     // seeker walking to a room ms

var ROOMS = [
  { id: 'matbakh', name: 'المطبخ', spots: [
    { id: 'k1', n: 'تحت الطرابيزة', ic: '🪑' }, { id: 'k2', n: 'جوه التلاجة', ic: '🧊' }, { id: 'k3', n: 'في الدولاب', ic: '🚪' }] },
  { id: 'sala', name: 'الصالة', spots: [
    { id: 's1', n: 'تحت الكنبة', ic: '🛋️' }, { id: 's2', n: 'ورا الستارة', ic: '🪟' }, { id: 's3', n: 'ورا التليفزيون', ic: '📺' }] },
  { id: 'nom', name: 'أوضة النوم', spots: [
    { id: 'n1', n: 'تحت السرير', ic: '🛏️' }, { id: 'n2', n: 'جوه الدولاب', ic: '🚪' }, { id: 'n3', n: 'ورا الباب', ic: '🚪' }] },
  { id: 'hammam', name: 'الحمام', spots: [
    { id: 'h1', n: 'ورا الستارة', ic: '🚿' }, { id: 'h2', n: 'جوه البانيو', ic: '🛁' }] },
  { id: 'atfal', name: 'أوضة الأطفال', spots: [
    { id: 'a1', n: 'وسط اللعب', ic: '🧸' }, { id: 'a2', n: 'تحت السرير', ic: '🛏️' }] },
  { id: 'maktab', name: 'المكتب', spots: [
    { id: 'm1', n: 'تحت المكتب', ic: '🖥️' }, { id: 'm2', n: 'ورا الستارة', ic: '🪟' }] }
];
var CHARS = [
  { id: 'cat', n: 'القط', em: '🐱' }, { id: 'rabbit', n: 'الأرنب', em: '🐰' },
  { id: 'mouse', n: 'الفار', em: '🐭' }, { id: 'frog', n: 'الضفدع', em: '🐸' },
  { id: 'fox', n: 'الثعلب', em: '🦊' }, { id: 'penguin', n: 'البطريق', em: '🐧' }
];

function spotById(id) {
  for (var i = 0; i < ROOMS.length; i++) {
    for (var j = 0; j < ROOMS[i].spots.length; j++) if (ROOMS[i].spots[j].id === id) return ROOMS[i].spots[j];
  }
  return null;
}
function roomOfSpot(id) {
  for (var i = 0; i < ROOMS.length; i++) {
    for (var j = 0; j < ROOMS[i].spots.length; j++) if (ROOMS[i].spots[j].id === id) return ROOMS[i];
  }
  return null;
}
function roomById(id) { for (var i = 0; i < ROOMS.length; i++) if (ROOMS[i].id === id) return ROOMS[i]; return null; }
function roomIndex(id) { for (var i = 0; i < ROOMS.length; i++) if (ROOMS[i].id === id) return i; return -1; }
function roomsAdjacent(a, b) {
  var ia = roomIndex(a), ib = roomIndex(b);
  if (ia < 0 || ib < 0) return false;
  var dr = Math.abs(Math.floor(ia / 3) - Math.floor(ib / 3)), dc = Math.abs((ia % 3) - (ib % 3));
  return dr + dc === 1;
}
function charById(id) { for (var i = 0; i < CHARS.length; i++) if (CHARS[i].id === id) return CHARS[i]; return CHARS[0]; }
function randCode() {
  var s = '';
  for (var i = 0; i < 4; i++) s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return s;
}
function $(id) { return document.getElementById(id); }

/* ---------- app state (mirror of host state on guest) ---------- */
var S = null;              // game state
var ME = { host: false, code: '', token: '', key: '', joined: false, lastSeen: 0, retry: null };
var RENDER = { leftAt: 0, left: 0, hideSel: null, charSel: null, cdUntil: 0, busyUntil: 0, msg: '' };

function blankState() {
  return {
    phase: 'lobby', round: 1, dur: ROUND_SECONDS,
    roles: { host: 'hider', guest: 'seeker' },
    hider: { char: null, spot: null },
    seeker: { room: ROOMS[1].id },
    opened: [], winner: null, reason: '', reveal: false,
    score: { host: 0, guest: 0 }, left: 0, endsAt: 0, ts: Date.now()
  };
}
function myRole() { if (!S) return null; return ME.host ? S.roles.host : S.roles.guest; }

/* ---------- sound ---------- */
var actx = null;
function beep(freq, dur, type, vol) {
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    var o = actx.createOscillator(), g = actx.createGain();
    o.type = type || 'sine'; o.frequency.value = freq;
    g.gain.value = vol || 0.06;
    o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + (dur || 0.12));
  } catch (e) {}
}
function buzz(ms) { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} }

/* ---------- transport: MQTT over secure WebSocket + AES-GCM ----------
   The room link carries two independent random 128-bit values in the URL fragment:
   a topic token and an AES-GCM key. The fragment never leaves the browser, so the
   broker only ever sees ciphertext on a topic that cannot be guessed. Payloads hold
   game state only: no names, no numbers, no text the players type. */
var BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
var TOPIC_PREFIX = 'estakhba1/';

var TE = new TextEncoder(), TD = new TextDecoder();
function bytesToHex(b) { var s = ''; for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; }
function hexToBytes(h) { var out = new Uint8Array(h.length >> 1); for (var i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16); return out; }
function randHex(n) { var b = new Uint8Array(n); crypto.getRandomValues(b); return bytesToHex(b); }
function toB64(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); }
function fromB64(str) { var bin = atob(str); var out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
function cat(a, b) { var o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

var NET = {
  ws: null, topic: null, key: null, cid: '', role: '', ready: false, want: false,
  buf: new Uint8Array(0), pid: 1, retry: 0, q: Promise.resolve(), timer: null,
  onUp: null, tx: 0, rx: 0, lastTx: ''
};

/* minimal MQTT 3.1.1 client: CONNECT, SUBSCRIBE, PUBLISH qos0, PINGREQ */
function mqttStr(str) { var b = TE.encode(str); var o = new Uint8Array(b.length + 2); o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2); return o; }
function mqttFrame(type, body) {
  var head = [type], len = body.length;
  do { var d = len % 128; len = Math.floor(len / 128); if (len > 0) d |= 128; head.push(d); } while (len > 0);
  var out = new Uint8Array(head.length + body.length);
  out.set(head, 0); out.set(body, head.length);
  return out;
}
function mqttConnect(cid) {
  var head = mqttStr('MQTT'), id = mqttStr(cid);
  var body = new Uint8Array(head.length + 4 + id.length);
  body.set(head, 0);
  body[head.length] = 4;       // protocol level 3.1.1
  body[head.length + 1] = 2;   // clean session
  body[head.length + 2] = 0;   // keepalive 45s
  body[head.length + 3] = 45;
  body.set(id, head.length + 4);
  return mqttFrame(0x10, body);
}
function mqttSubscribe(topic, pid) {
  var t = mqttStr(topic);
  var body = new Uint8Array(2 + t.length + 1);
  body[0] = pid >> 8; body[1] = pid & 255;
  body.set(t, 2);
  body[2 + t.length] = 0;      // qos 0
  return mqttFrame(0x82, body);
}
function mqttPublish(topic, payload) {
  var t = mqttStr(topic);
  var body = new Uint8Array(t.length + payload.length);
  body.set(t, 0); body.set(payload, t.length);
  return mqttFrame(0x30, body);
}

function netOnBytes(u8) {
  NET.buf = cat(NET.buf, u8);
  for (;;) {
    if (NET.buf.length < 2) return;
    var i = 1, mult = 1, len = 0, done = false;
    while (i < NET.buf.length) { var d = NET.buf[i]; len += (d & 127) * mult; mult *= 128; i++; if (!(d & 128)) { done = true; break; } }
    if (!done) return;
    if (NET.buf.length < i + len) return;
    var type = NET.buf[0] >> 4, flags = NET.buf[0] & 15;
    var body = NET.buf.subarray(i, i + len);
    NET.buf = NET.buf.slice(i + len);
    netPacket(type, flags, body);
  }
}

function netPacket(type, flags, body) {
  if (type === 2) {                                   /* CONNACK */
    if (body[1] !== 0) { netDot(false, 'السيرفر رفض'); return; }
    if (NET.ws && NET.ws.readyState === 1) NET.ws.send(mqttSubscribe(NET.topic, NET.pid++));
    return;
  }
  if (type === 9) {                                   /* SUBACK */
    NET.ready = true; NET.retry = 0;
    if (NET.onUp) { try { NET.onUp(); } catch (e) {} }
    return;
  }
  if (type === 3) {                                   /* PUBLISH */
    var tl = (body[0] << 8) | body[1], p = 2 + tl;
    if (((flags >> 1) & 3) > 0) p += 2;
    netReceive(TD.decode(body.subarray(p)));
    return;
  }
}

function netSeal(msg) {
  var iv = crypto.getRandomValues(new Uint8Array(12));
  return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, NET.key, TE.encode(JSON.stringify(msg)))
    .then(function (ct) { return toB64(cat(iv, new Uint8Array(ct))); });
}
function netOpen(b64) {
  var all = fromB64(b64);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, NET.key, all.slice(12))
    .then(function (pt) { return JSON.parse(TD.decode(new Uint8Array(pt))); });
}

function netReceive(b64) {
  netOpen(b64).then(function (m) {
    if (!m || typeof m !== 'object') return;
    if (m.from === NET.role) return;                  /* our own message, echoed by the broker */
    NET.rx++; ME.lastSeen = Date.now();
    netHandle(m);
  }).catch(function () {});
}

function netOpenSocket() {
  NET.lastTry = Date.now();
  try { if (NET.ws) { NET.ws.onclose = null; NET.ws.close(); } } catch (e) {}
  NET.ready = false; NET.buf = new Uint8Array(0);
  var ws;
  try { ws = new WebSocket(BROKER_URL, ['mqtt']); } catch (e) { netRetryLater(); return; }
  ws.binaryType = 'arraybuffer';
  NET.ws = ws;
  ws.onopen = function () { try { ws.send(mqttConnect(NET.cid)); } catch (e) {} };
  ws.onmessage = function (ev) { netOnBytes(new Uint8Array(ev.data)); };
  ws.onerror = function () {};
  ws.onclose = function () { if (NET.ws !== ws) return; NET.ready = false; netRetryLater(); };
  if (!NET.timer) NET.timer = setInterval(function () {
    if (NET.ws && NET.ws.readyState === 1) { try { NET.ws.send(new Uint8Array([0xC0, 0])); } catch (e) {} }
  }, 20000);
}

function netRetryLater() {
  if (!NET.want) return;
  netDot(false, 'بنحاول نتصل');
  NET.retry = Math.min(NET.retry + 1, 7);
  setTimeout(function () { if (NET.want && !NET.ready) netOpenSocket(); }, Math.min(800 * Math.pow(1.6, NET.retry), 10000));
}

/* Phones drop the socket when the screen locks or the network switches: reopen it when it is gone. */
function netEnsure() {
  if (!NET.want || NET.ready) return;
  if (NET.ws && (NET.ws.readyState === 0 || NET.ws.readyState === 1)) return;
  if (Date.now() - (NET.lastTry || 0) < 4000) return;
  NET.lastTry = Date.now();
  netOpenSocket();
}
document.addEventListener('visibilitychange', function () { if (!document.hidden) netEnsure(); });

function netStart(role, tokenHex, keyHex) {
  NET.role = role;
  NET.want = true;
  NET.ready = false;
  NET.cid = 'estk' + randHex(7);
  NET.buf = new Uint8Array(0);
  netDot(null, 'بنوصل...');
  return crypto.subtle.importKey('raw', hexToBytes(keyHex), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
    .then(function (k) {
      NET.key = k;
      return crypto.subtle.digest('SHA-256', TE.encode('estakhba:' + tokenHex));
    })
    .then(function (d) {
      NET.topic = TOPIC_PREFIX + bytesToHex(new Uint8Array(d)).slice(0, 32);
      netOpenSocket();
    });
}

function netStop() {
  NET.want = false; NET.ready = false;
  try { if (NET.ws) { NET.ws.onclose = null; NET.ws.close(); } } catch (e) {}
  NET.ws = null;
  if (NET.timer) { clearInterval(NET.timer); NET.timer = null; }
}
window.__estk = NET;   /* diagnostics: counters only, never plaintext */

function netDot(ok, label) {
  var d = $('netdot'), l = $('netlbl');
  d.className = 'dot' + (ok === true ? ' ok' : ok === false ? ' bad' : '');
  l.textContent = label;
}
function overlay(title, sub, btnLabel, onBtn) {
  $('ov-title').textContent = title;
  $('ov-sub').textContent = sub || '';
  var b = $('ov-btn');
  if (btnLabel) { b.style.display = 'block'; b.textContent = btnLabel; b.onclick = onBtn; } else b.style.display = 'none';
  $('overlay').classList.add('on');
}
function hideOverlay() { $('overlay').classList.remove('on'); }

function send(msg) {
  if (!NET.ready || !NET.ws || NET.ws.readyState !== 1) return false;
  msg.from = NET.role;
  NET.q = NET.q.then(function () {
    return netSeal(msg).then(function (b64) {
      NET.tx++; NET.lastTx = b64;
      if (NET.ws && NET.ws.readyState === 1) NET.ws.send(mqttPublish(NET.topic, TE.encode(b64)));
    });
  }).catch(function () {});
  return true;
}

function netHandle(m) {
  if (ME.host) {
    if (m.t === 'hi') {
      if (!ME.joined) { ME.joined = true; netDot(true, 'متصل'); hideOverlay(); broadcast(); renderAll(); }
      return;
    }
    if (m.t && m.t !== 'hb') hostHandle(m, false);
    return;
  }
  if (m.t) guestHandle(m);
}

/* ---------- host ---------- */
function hostCreate(code, token, key) {
  ME.host = true; ME.code = code; ME.token = token; ME.key = key;
  ME.joined = false; ME.lastSeen = 0;
  S = blankState();
  show('lobby'); renderLobby();
  NET.onUp = function () {
    hideOverlay();
    netDot(ME.joined ? true : null, ME.joined ? 'متصل' : 'مستني صاحبك');
    if (ME.joined) broadcast();
    renderAll();
  };
  netStart('host', token, key);
}

function broadcast() {
  if (!ME.host || !S) return;
  S.ts = Date.now();
  send({ t: 'state', s: S });
}

function hostHandle(m, fromHost) {
  if (!S) return;
  var requester = fromHost ? 'host' : 'guest';
  var otherSlot = fromHost ? 'guest' : 'host';
  if (m.t === 'role') {
    var want = m.r === 'hider' ? 'hider' : 'seeker';
    S.roles[requester] = want;
    S.roles[otherSlot] = want === 'hider' ? 'seeker' : 'hider';
    broadcast(); renderLobby(); return;
  }
  if (m.t === 'toss' && S.phase === 'lobby') {
    var hh = Math.random() < 0.5;
    S.roles.host = hh ? 'hider' : 'seeker';
    S.roles.guest = hh ? 'seeker' : 'hider';
    broadcast(); renderLobby(); beep(660, 0.1, 'triangle', 0.05);
    return;
  }
  if (m.t === 'dur' && S.phase === 'lobby') {
    var d = parseInt(m.d, 10); if (d >= 30 && d <= 300) S.dur = d;
    broadcast(); renderLobby(); return;
  }
  if (m.t === 'start' && S.phase === 'lobby' && ME.joined) {
    S.phase = 'hide'; S.hider = { char: null, spot: null }; S.opened = []; S.winner = null; S.reason = '';
    S.reveal = false; S.seeker = { room: ROOMS[1].id }; S.left = 0;
    broadcast(); renderAll(); return;
  }
  if (m.t === 'char' && S.phase === 'hide') {
    if (S.roles[requester] !== 'hider') return;
    for (var i = 0; i < CHARS.length; i++) if (CHARS[i].id === m.c) { S.hider.char = m.c; break; }
    broadcast(); renderAll(); return;
  }
  if (m.t === 'hide' && S.phase === 'hide') {
    if (S.roles[requester] !== 'hider') return;
    if (spotById(m.s)) { S.hider.spot = m.s; broadcast(); renderAll(); }
    return;
  }
  if (m.t === 'confirm' && S.phase === 'hide' && S.hider.spot && S.hider.char) {
    if (S.roles[requester] !== 'hider') return;
    S.phase = 'play'; S.left = S.dur * 1000; S.endsAt = Date.now() + S.left;
    RENDER.left = S.left; RENDER.leftAt = Date.now();
    S.opened = [];
    broadcast(); renderAll(); return;
  }
  if (m.t === 'move' && S.phase === 'play') {
    if (S.roles[requester] === 'seeker') {
      if (m.room && roomById(m.room) && roomsAdjacent(S.seeker.room, m.room)) { S.seeker.room = m.room; broadcast(); renderAll(); }
      return;
    }
    hostSneak(m.s);
    return;
  }
  if (m.t === 'open' && S.phase === 'play') {
    if (S.roles[requester] !== 'seeker') return;
    hostOpen(m.s);
    return;
  }
  if (m.t === 'next' && S.phase === 'over') { hostNext(); return; }
}

function hostSneak(target) {
  if (!target || target === S.hider.spot) return;
  var fromRoom = roomOfSpot(S.hider.spot);
  var toRoom = roomOfSpot(target);
  if (!fromRoom || !toRoom) return;
  if (fromRoom.id !== toRoom.id && !roomsAdjacent(fromRoom.id, toRoom.id)) return;
  if (S.seeker.room === fromRoom.id || S.seeker.room === toRoom.id) return;
  S.hider.spot = target; S.sneakAt = Date.now();
  broadcast(); renderAll();
}

function hostOpen(spotId) {
  if (!spotId) return;
  var sp = spotById(spotId); if (!sp) return;
  var r = roomOfSpot(spotId);
  if (r.id !== S.seeker.room) return;
  if (S.opened.indexOf(spotId) >= 0) return;
  if (spotId === S.hider.spot) {
    S.opened.push(spotId);
    S.phase = 'over'; S.winner = 'seeker'; S.reason = 'found'; S.reveal = true;
    S.score.host += (S.roles.host === 'seeker' ? 1 : 0);
    S.score.guest += (S.roles.guest === 'seeker' ? 1 : 0);
    S.left = Math.max(0, S.endsAt - Date.now());
    broadcast(); renderAll();
    return;
  }
  S.opened.push(spotId);
  broadcast(); renderAll();
}

function hostNext() {
  var r = S.roles;
  S.roles = { host: r.guest, guest: r.host };   // roles alternate every round
  S.round++; S.phase = 'lobby'; S.hider = { char: null, spot: null };
  S.opened = []; S.winner = null; S.reason = ''; S.reveal = false; S.left = 0;
  broadcast(); renderAll();
}

/* host heartbeat: presence, plus a periodic full-state resync so a dropped packet heals */
setInterval(function () {
  if (!ME.host) return;
  netEnsure();
  send({ t: 'hb' });
  if (ME.joined && ME.lastSeen && Date.now() - ME.lastSeen > 12000) {
    ME.joined = false;
    netDot(false, 'صاحبك فصل');
    if (S && S.phase !== 'over') overlay('صاحبك فصل', 'النت عنده قطع أو قفل الصفحة. الغرفة واللعبة محفوظة — أول ما يرجع هيكمل من نفس المكان.', null);
  }
}, 2500);

setInterval(function () { if (ME.host && ME.joined) broadcast(); }, 8000);

/* host tick: authoritative clock */
var lastTickAt = 0;
setInterval(function () {
  if (!ME.host || !S || S.phase !== 'play') return;
  var left = Math.max(0, S.endsAt - Date.now());
  S.left = left;
  if (left <= 0) {
    S.phase = 'over'; S.winner = 'hider'; S.reason = 'timeout'; S.left = 0; S.reveal = true;
    S.score.host += (S.roles.host === 'hider' ? 1 : 0);
    S.score.guest += (S.roles.guest === 'hider' ? 1 : 0);
    broadcast(); renderAll(); return;
  }
  RENDER.left = left; RENDER.leftAt = Date.now(); paintTimer();
  if (Date.now() - lastTickAt > 900) { lastTickAt = Date.now(); send({ t: 'tick', left: left }); }
}, 500);

/* ---------- guest ---------- */
function guestJoin(code, token, key) {
  ME.host = false; ME.code = code; ME.token = token; ME.key = key;
  ME.joined = false; ME.lastSeen = 0; S = null;
  netDot(null, 'بندخل...');
  overlay('بندخل الغرفة ' + code, 'بنستنى صاحبك يرد...', null);
  function ask() { send({ t: 'hello' }); }
  ME.retry = function () {
    overlay('بندخل الغرفة ' + ME.code, 'بنستنى صاحبك يرد...', null);
    netDot(null, 'بندور على الغرفة');
    ask();
  };
  NET.onUp = function () {
    ask();
    netDot(null, 'بندور على الغرفة');
    setTimeout(function () {
      if (ME.joined) return;
      netDot(false, 'مفيش رد');
      overlay('مفيش رد من الغرفة', 'اتأكد إن صاحبك فاتح اللعبة دلوقتي. لو اللينك قديم، خليه يفتح غرفة جديدة ويبعتلك لينك جديد.', 'حاول تاني', ask);
    }, 8000);
  };
  netStart('guest', token, key);
}

setInterval(function () {
  if (ME.host) return;
  if (!ME.code) return;
  netEnsure();
  send({ t: 'hi' });
  if (ME.joined && ME.lastSeen && Date.now() - ME.lastSeen > 12000) {
    ME.joined = false; netDot(false, 'الاتصال قطع');
    overlay('الاتصال قطع', 'بنحاول نرجع الغرفة... لو صاحبك لسه فاتحها هنكمل من نفس المكان.', 'حاول تاني', function () { if (ME.retry) ME.retry(); });
  }
}, 2500);

function guestHandle(m) {
  if (m.t === 'state') {
    var wasPhase = S && S.phase;
    S = m.s; ME.joined = true;
    netDot(true, 'متصل'); hideOverlay();
    RENDER.left = S.left; RENDER.leftAt = Date.now();
    if (S.phase === 'over' && wasPhase !== 'over') {
      var mine = S.winner === myRole();
      beep(mine ? 880 : 220, 0.25, 'triangle', 0.07); buzz(mine ? [40, 60, 40] : 120);
    }
    renderAll();
    return;
  }
  if (m.t === 'tick') { RENDER.left = m.left; RENDER.leftAt = Date.now(); paintTimer(); return; }
}
/* ---------- intents ---------- */
function iRole(r) { if (ME.host) { hostHandle({ t: 'role', r: r }, true); } else send({ t: 'role', r: r }); }
function iToss() { if (ME.host) hostHandle({ t: 'toss' }, true); else send({ t: 'toss' }); }
function iDur(d) { if (ME.host) hostHandle({ t: 'dur', d: d }, true); else send({ t: 'dur', d: d }); }
function iStart() { if (ME.host) hostHandle({ t: 'start' }, true); else send({ t: 'start' }); }
function iChar(c) { if (ME.host) hostHandle({ t: 'char', c: c }, true); else send({ t: 'char', c: c }); }
function iHide(s) { if (ME.host) hostHandle({ t: 'hide', s: s }, true); else send({ t: 'hide', s: s }); }
function iConfirm() { if (ME.host) hostHandle({ t: 'confirm' }, true); else send({ t: 'confirm' }); }
function iMoveRoom(r) { if (Date.now() < RENDER.busyUntil) return; RENDER.busyUntil = Date.now() + MOVE_MS; if (ME.host) hostHandle({ t: 'move', room: r }, true); else send({ t: 'move', room: r }); }
function iSneak(s) { if (Date.now() < RENDER.cdUntil) { flash('استنى شوية قبل ما تتحرك تاني'); return; } RENDER.cdUntil = Date.now() + SNEAK_CD; if (ME.host) hostHandle({ t: 'move', s: s }, true); else send({ t: 'move', s: s }); }
function iOpen(s) {
  if (Date.now() < RENDER.busyUntil) return;
  RENDER.busyUntil = Date.now() + OPEN_MS; beep(300, 0.06, 'square', 0.04);
  if (ME.host) hostHandle({ t: 'open', s: s }, true); else send({ t: 'open', s: s });
}
function iNext() { if (ME.host) hostHandle({ t: 'next' }, true); else send({ t: 'next' }); }

/* ---------- rendering ---------- */
var SCREENS = ['home', 'lobby', 'hide', 'wait', 'play', 'over'];
function show(name) {
  SCREENS.forEach(function (n) { var el = $('s-' + n); if (el) el.classList.toggle('on', n === name); });
  document.body.setAttribute('data-screen', name);
}
function flash(msg) {
  RENDER.msg = msg;
  var el = $('play-hint'); if (el) el.textContent = msg;
  setTimeout(function () { if (RENDER.msg === msg) { RENDER.msg = ''; var e2 = $('play-hint'); if (e2 && e2.textContent === msg) e2.textContent = ''; } }, 2600);
}
function renderAll() {
  if (!S) { show('home'); return; }
  if (S.phase === 'lobby') { show('lobby'); renderLobby(); return; }
  if (S.phase === 'hide') {
    if (myRole() === 'hider') { show('hide'); renderHide(); } else { show('wait'); renderWait(); }
    return;
  }
  if (S.phase === 'play') { show('play'); renderPlay(); return; }
  if (S.phase === 'over') { show('over'); renderOver(); return; }
}
function renderLobby() {
  $('lobby-code').textContent = ME.code;
  var mine = myRole();
  var hb = $('hider-badge'), sb = $('seeker-badge');
  hb.innerHTML = mine === 'hider' ? '<span class="badge">انت</span>' : '';
  sb.innerHTML = mine === 'seeker' ? '<span class="badge">انت</span>' : '';
  $('role-hider').className = 'role' + (mine === 'hider' ? ' mine' : ' theirs');
  $('role-seeker').className = 'role' + (mine === 'seeker' ? ' mine' : ' theirs');
  Array.prototype.forEach.call(document.querySelectorAll('.dur'), function (b) {
    var on = parseInt(b.getAttribute('data-dur'), 10) === S.dur;
    b.style.borderColor = on ? '#ff6e26' : '';
    b.style.color = on ? '#ff6e26' : '';
    b.textContent = on ? '✓ ' + b.textContent.replace('✓ ', '') : b.textContent.replace('✓ ', '');
  });
  var btn = $('btn-start');
  btn.disabled = !ME.joined;
  $('lobby-hint').textContent = ME.joined ? '' : 'مستني صاحبك يدخل بالكود...';
  var ll = $('lobby-link'); if (ll) ll.textContent = roomLink();
  $('netlbl').textContent = ME.joined ? 'متصل' : 'مستني';
  netDot(ME.joined ? true : null, ME.joined ? 'متصل' : 'مستني صاحبك');
}

function renderChars() {
  var box = $('chars'); box.innerHTML = '';
  CHARS.forEach(function (c) {
    var d = document.createElement('div');
    d.className = 'ch' + ((S.hider.char === c.id) ? ' sel' : '');
    d.innerHTML = '<span class="em">' + c.em + '</span><span class="nm">' + c.n + '</span>';
    d.onclick = function () { iChar(c.id); beep(520, 0.06, 'sine', 0.04); };
    box.appendChild(d);
  });
}

function validSneaks() {
  if (!S || !S.hider.spot) return [];
  var from = roomOfSpot(S.hider.spot); if (!from) return [];
  if (S.seeker.room === from.id) return [];
  var out = [];
  ROOMS.forEach(function (r) {
    if (r.id !== from.id && !roomsAdjacent(from.id, r.id)) return;
    if (r.id !== from.id && S.seeker.room === r.id) return;
    r.spots.forEach(function (sp) { if (sp.id !== S.hider.spot) out.push(sp.id); });
  });
  return out;
}

function houseHTML(mode) {
  var mineRole = myRole();
  var meRoom = mineRole === 'hider' ? (S.hider.spot ? roomOfSpot(S.hider.spot).id : null) : S.seeker.room;
  var targets = mode === 'sneak' ? validSneaks() : [];
  var canSneak = Date.now() >= RENDER.cdUntil;
  var html = '';
  ROOMS.forEach(function (r) {
    var cls = 'room';
    if (mode === 'seeker' && r.id === S.seeker.room) cls += ' mine';
    if (mode === 'hider' && meRoom === r.id) cls += ' mine';
    if (mode === 'sneak' && r.id === S.seeker.room) cls += ' seeker-here';
    if (mode === 'seeker' && r.id !== S.seeker.room && roomsAdjacent(S.seeker.room, r.id)) cls += ' can-move';
    html += '<div class="' + cls + '" data-room="' + r.id + '">';
    html += '<div class="rn">' + r.name + '</div>';
    if (mode === 'seeker' && r.id === S.seeker.room) html += '<div class="mk">👮</div>';
    else if (mode === 'seeker' && roomsAdjacent(S.seeker.room, r.id)) html += '<div class="mk">↔</div>';
    r.spots.forEach(function (sp) {
      var c = 'spot';
      var opened = S.opened.indexOf(sp.id) >= 0;
      if ((mode === 'hider' || mode === 'sneak') && S.hider.spot === sp.id) c += ' hider';
      else if (opened) c += ' opened';
      else if (mode === 'pick') c += ' tappable';
      else if (mode === 'sneak' && targets.indexOf(sp.id) >= 0 && canSneak) c += ' tappable';
      else if (mode === 'seeker' && r.id === S.seeker.room && !opened) c += ' tappable';
      var label = '<span class="ic">' + sp.ic + '</span>' + sp.n;
      if ((mode === 'hider' || mode === 'sneak') && S.hider.spot === sp.id) label = '<span class="ic">' + charById(S.hider.char).em + '</span>' + charById(S.hider.char).n;
      if (mode === 'seeker' && opened) label = '✗ ' + sp.n;
      html += '<div class="' + c + '" data-spot="' + sp.id + '">' + label + '</div>';
    });
    html += '</div>';
  });
  return html;
}

function bindHouse(el, mode) {
  el.querySelectorAll('.spot').forEach(function (n) {
    n.onclick = function (ev) {
      ev.stopPropagation();
      var id = n.getAttribute('data-spot');
      if (mode === 'pick') { RENDER.hideSel = id; iHide(id); renderHide(); beep(600, 0.06, 'sine', 0.04); }
      else if (mode === 'sneak') { if (n.classList.contains('tappable')) iSneak(id); else flash('المكان ده مش جنبك أو الظابط واقف هنا'); }
      else if (mode === 'seeker') { if (n.classList.contains('tappable')) iOpen(id); }
    };
  });
  el.querySelectorAll('.room').forEach(function (n) {
    n.onclick = function () {
      if (mode !== 'seeker') return;
      var rid = n.getAttribute('data-room');
      if (rid === S.seeker.room) return;
      if (!roomsAdjacent(S.seeker.room, rid)) { flash('الأوض اللي جنبك بس'); return; }
      iMoveRoom(rid);
    };
  });
}

function renderHide() {
  renderChars();
  var sel = RENDER.hideSel || S.hider.spot;
  if (sel) RENDER.hideSel = sel;
  $('house-hide').innerHTML = houseHTML('pick');
  bindHouse($('house-hide'), 'pick');
  $('hide-status').textContent = RENDER.hideSel ? ('هتستخبى في: ' + spotById(RENDER.hideSel).n + ' — ' + roomOfSpot(RENDER.hideSel).name) : 'دوس على مكان في البيت تستخبى فيه';
  $('btn-confirm-hide').disabled = !RENDER.hideSel;
  $('hide-hint').textContent = S.hider.char ? '' : 'اختار شخصيتك الأول';
}
function renderWait() {
  var ch = S.hider.char ? charById(S.hider.char) : null;
  $('wait-sub').textContent = ch ? 'الشخصية: ' + ch.em + ' ' + ch.n : 'صاحبك بيدور على مكان';
}
function paintTimer() {
  var el = $('timer'); if (!el || !S) return;
  var left = RENDER.left - (S.phase === 'play' ? (Date.now() - RENDER.leftAt) : 0);
  if (S.phase !== 'play') left = S.left || 0;
  left = Math.max(0, left);
  var secs = Math.ceil(left / 1000);
  var m = Math.floor(secs / 60), ss = secs % 60;
  el.textContent = m > 0 ? (m + ':' + (ss < 10 ? '0' + ss : ss)) : (secs + ' ث');
  el.className = 'timer' + (secs <= 10 ? ' low' : '');
}
function renderPlay() {
  var role = myRole();
  $('me-role').textContent = role === 'hider' ? '🥷 الحرامي' : '👮 الظابط';
  $('round-n').textContent = S.round;
  paintTimer();
  if (role === 'hider') {
    $('house-play').innerHTML = houseHTML('sneak');
    bindHouse($('house-play'), 'sneak');
    var sr = roomById(S.seeker.room);
    $('play-status').textContent = 'الظابط في: ' + sr.name;
    var cd = Math.max(0, RENDER.cdUntil - Date.now());
    $('play-panel').innerHTML = '<div class="muted">انت مستخبي في <b style="color:#ff6e26">' + spotById(S.hider.spot).n + '</b>. لما الظابط يبعد عن أوضتك، دوس على مكان جنبه وتنقل بسرعة. لو فتح المكان اللي انت فيه، يبقى لقيَك.</div>' +
      '<div class="muted" style="margin-top:8px">' + (cd > 0 ? ('استنى ' + Math.ceil(cd / 1000) + ' ث عشان تتحرك') : (validSneaks().length ? 'تقدر تنقل دلوقتي' : 'متقدرش تنقل دلوقتي — الظابط قريب')) + '</div>';
  } else {
    $('house-play').innerHTML = houseHTML('seeker');
    bindHouse($('house-play'), 'seeker');
    var rm = roomById(S.seeker.room);
    $('play-status').textContent = 'انت في: ' + rm.name + ' — افتح مكان أو اتحرك لأوضة جنبك';
    $('play-panel').innerHTML = '<div class="muted">دوس على أي مكان في الأوضة اللي انت فيها عشان تفتحه. علامة ✗ معناها المكان اتفضى. الحرامي سايب أثر... لو دخلت أوضته هتلاقي مكان واحد فيه وشخصية.</div>';
  }
}
function renderOver() {
  var role = myRole();
  var iWon = S.winner === role;
  var winnerIsHider = S.winner === 'hider';
  $('over-em').textContent = iWon ? '🎉' : (winnerIsHider ? '🌙' : '🔦');
  $('over-title').textContent = iWon ? (role === 'hider' ? 'كسبت! الوقت خلص وانت مستخبي' : 'كسبت! لقيت الحرامي') : (role === 'hider' ? 'الظابط لقاك' : 'الوقت خلص وملقتوش');
  var ch = charById(S.hider.char);
  $('over-sub').textContent = 'الحرامي كان ' + ch.em + ' ' + ch.n + ' في ' + spotById(S.hider.spot).n + ' (' + roomOfSpot(S.hider.spot).name + ')';
  var mineScore = ME.host ? S.score.host : S.score.guest;
  var theirScore = ME.host ? S.score.guest : S.score.host;
  $('score').textContent = mineScore + ' - ' + theirScore;
  var nextRole = role === 'hider' ? 'الظابط' : 'الحرامي';
  $('next-note').textContent = 'الجولة الجاية بتتبدل الأدوار: هتبقى ' + nextRole;
}

/* ---------- timer loop ---------- */
setInterval(function () { if (S && S.phase === 'play') paintTimer(); }, 250);

/* ---------- input wiring ---------- */
function linkHash(code, token, key) { return 'r=' + code + '&t=' + token + '&k=' + key; }
function roomLink() { return location.origin + location.pathname + '#' + linkHash(ME.code, ME.token, ME.key); }
/* A room can only be joined from the link: the code alone is a label, the link carries the topic and the key. */
function parseLink(str) {
  if (!str) return null;
  var t = String(str).match(/[#?&]t=([0-9a-fA-F]{32})/);
  var k = String(str).match(/[#?&]k=([0-9a-fA-F]{32})/);
  var r = String(str).match(/[#?&]r=([A-Za-z0-9]{4})/);
  if (!t || !k) return null;
  return { code: r ? r[1].toUpperCase() : '????', token: t[1].toLowerCase(), key: k[1].toLowerCase() };
}
function joinWith(p) {
  history.replaceState(null, '', '#' + linkHash(p.code, p.token, p.key));
  show('lobby'); $('lobby-code').textContent = p.code;
  $('lobby-hint').textContent = 'بندخل...';
  guestJoin(p.code, p.token, p.key);
}
function resetHome() {
  hideOverlay(); S = null; ME.joined = false; ME.code = '';
  netStop();
  netDot(null, 'لسه');
  history.replaceState(null, '', location.pathname);
  show('home');
  $('join-code').value = '';
  $('home-hint').textContent = '';
}

$('btn-create').onclick = function () {
  $('home-hint').textContent = '';
  var code = randCode(), token = randHex(16), key = randHex(16);
  show('lobby'); $('lobby-code').textContent = code;
  history.replaceState(null, '', location.pathname);
  hostCreate(code, token, key);
};
$('btn-join').onclick = function () {
  var p = parseLink($('join-code').value || '');
  if (!p) { $('home-hint').textContent = 'الصق اللينك الكامل اللي صاحبك بعته'; return; }
  joinWith(p);
};
$('join-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btn-join').click(); });
$('btn-copy').onclick = function () {
  var url = roomLink();
  var txt = 'تعالى نلعب استخبى: ' + url;
  if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { $('lobby-hint').textContent = 'اللينك اتنسخ — ابعته لصاحبك'; }, function () {});
  if (navigator.share) { navigator.share({ text: txt }).catch(function () {}); }
};
$('role-hider').onclick = function () { iRole('hider'); };
$('role-seeker').onclick = function () { iRole('seeker'); };
$('btn-toss').onclick = function () { iToss(); };
Array.prototype.forEach.call(document.querySelectorAll('.dur'), function (b) {
  b.onclick = function () { iDur(parseInt(b.getAttribute('data-dur'), 10)); };
});
$('btn-start').onclick = function () { iStart(); };
$('btn-confirm-hide').onclick = function () { iConfirm(); };
$('btn-next').onclick = function () { iNext(); };
$('ov-btn').onclick = function () { hideOverlay(); };

/* auto-resume from ?r= link */
window.addEventListener('hashchange', function () {
  var hp = parseLink(location.hash);
  if (hp && hp.code !== ME.code) joinWith(hp);
});
(function boot() {
  netDot(null, 'لسه');
  show('home');
  var p = parseLink(location.hash) || parseLink(location.search);
  if (p) { joinWith(p); return; }
  if (/[#?&]r=/.test(location.search + location.hash)) $('home-hint').textContent = 'اللينك ده قديم — خلي صاحبك يفتح غرفة جديدة ويبعتلك لينك جديد';
})();
