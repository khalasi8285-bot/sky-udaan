// Sky Udaan - sikhne ke liye game. Sirf virtual coins, asli paisa bilkul nahi.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

/* ===== SETTINGS (yahan badal sakte ho) ===== */
const CFG = {
  START_BALANCE: 10000,
  WAIT_MS: 12000,        // 2 sec crash effect + 10 sec ginti
  RTP: 95,
  ONE_CHANCE: 5,         // har 100 me se kitne round 1.00x par crash               // har 100 coins me se average kitne wapas. Chance = RTP / x
  MAX_X: 10000000,
  SPEED: 0.15,           // multiplier badhne ki speed
  MIN_BET: 10           // upar ki limit nahi: jitna balance, utni bet
};

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SMS_KEY = process.env.SMS_API_KEY || '';   // khali = DEMO OTP (screen par dikhega)
const R_URL = process.env.UPSTASH_REDIS_REST_URL, R_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
let SECRET = process.env.SECRET || '';

/* ===== DATABASE ===== */
const FILE = path.join(__dirname, 'data.json');
const users = new Map();            // key = mobile number (primary key)
let history = [];
const dirty = new Set();
let historyDirty = false;

async function redis(cmd) {
  const r = await fetch(R_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + R_TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
async function loadDB() {
  if (R_URL) {
    const all = (await redis(['HGETALL', 'users'])) || [];
    for (let i = 0; i < all.length; i += 2) users.set(all[i], JSON.parse(all[i + 1]));
    history = JSON.parse((await redis(['GET', 'history'])) || '[]');
    if (!SECRET) {
      await redis(['SETNX', 'secret', crypto.randomBytes(32).toString('hex')]);
      SECRET = await redis(['GET', 'secret']);
    }
  } else {
    console.log('WARNING: database set nahi hai. data.json use ho raha hai (free hosting par data mit jayega).');
    if (fs.existsSync(FILE)) {
      const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      for (const [k, v] of Object.entries(d.users)) users.set(k, v);
      history = d.history; SECRET = SECRET || d.secret;
    }
    SECRET = SECRET || crypto.randomBytes(32).toString('hex');
  }
  // server band hote waqt jo bet lagi thi uske coins wapas
  for (const [phone, u] of users) {
    if (u.pending && Object.keys(u.pending).length) {
      for (const amt of Object.values(u.pending)) u.balance += amt;
      u.pending = {}; dirty.add(phone);
    }
  }
}
let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    if (!dirty.size && !historyDirty) return;
    const keys = [...dirty], hd = historyDirty;
    dirty.clear(); historyDirty = false;
    try {
      if (R_URL) {
        if (keys.length) await redis(['HSET', 'users', ...keys.flatMap(k => [k, JSON.stringify(users.get(k))])]);
        if (hd) await redis(['SET', 'history', JSON.stringify(history)]);
      } else {
        fs.writeFileSync(FILE, JSON.stringify({ users: Object.fromEntries(users), history, secret: SECRET }));
      }
    } catch (e) {
      keys.forEach(k => dirty.add(k)); historyDirty = historyDirty || hd;
      console.error('Save fail:', e.message);
    }
  });
  return saving;
}

/* ===== SECURITY ===== */
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => e ? no(e) : ok(k.toString('hex'))));
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken(sub, ver) {
  const body = Buffer.from(JSON.stringify({ sub, ver, exp: Date.now() + 7 * 864e5 })).toString('base64url');
  return body + '.' + sign(body);
}
function readToken(req) {
  const [body, sig] = String(req.headers.authorization || '').replace('Bearer ', '').split('.');
  if (!body || !sig || !same(sig, sign(body))) return null;
  const t = JSON.parse(Buffer.from(body, 'base64url'));
  return t.exp > Date.now() ? t : null;
}
const limits = new Map();
function limit(key, max, ms) {
  const now = Date.now(), e = limits.get(key);
  if (!e || e.until < now) { limits.set(key, { n: 1, until: now + ms }); return; }
  if (++e.n > max) fail('Bahut zyada koshish. Thodi der baad try karo.');
}
setInterval(() => { for (const [k, e] of limits) if (e.until < Date.now()) limits.delete(k); }, 60000);
function fail(msg, code = 400) { const e = new Error(msg); e.code = code; throw e; }

/* ===== GAME (sirf server decide karta hai, isliye sabko same dikhta hai) ===== */
const rnd = () => crypto.randomInt(0, 1e9) / 1e9;
function newCrashPoint() {
  const v = 1 - rnd(), one = 1 - CFG.ONE_CHANCE / 100, two = CFG.RTP / 200;
  if (v > one) return 1;                       // seedha 1.00x par crash
  const x = v > two
    ? 1.01 * Math.pow(one / v, Math.log(2 / 1.01) / Math.log(one / two))   // 1.01x - 2x
    : CFG.RTP / 100 / v;                       // 2x se upar: chance = RTP / x
  return Math.floor(Math.min(x, CFG.MAX_X) * 100) / 100;
}
const game = { phase: 'waiting', round: 1, since: Date.now(), crash: 0 };
let bets = new Map();                 // "phone:panel" -> bet
const clients = new Set();

const multNow = () => Math.floor(Math.exp(CFG.SPEED * (Date.now() - game.since) / 1000) * 100) / 100;
const publicState = () => ({
  phase: game.phase, round: game.round, elapsed: Date.now() - game.since,
  waitMs: CFG.WAIT_MS, speed: CFG.SPEED, history,
  crash: game.phase === 'waiting' ? history[0] || null : null,   // udte waqt crash point secret
  players: clients.size
});
function meState(phone) {
  const u = users.get(phone), mine = {};
  for (let p = 0; p < 3; p++) { const b = bets.get(phone + ':' + p); if (b) mine[p] = { amount: b.amount, auto: b.auto, out: b.out, win: b.win }; }
  return { name: u.name, phone, balance: u.balance, bets: mine, round: game.round };
}
function send(res, type, data) { res.write(JSON.stringify({ type, data }) + '\n'); }
function broadcast() { const s = publicState(); for (const c of clients) send(c.res, 'state', s); }
function pushMe(phone) { for (const c of clients) if (c.phone === phone) send(c.res, 'me', meState(phone)); }

function cashOut(bet, x) {
  const u = users.get(bet.phone);
  bet.out = x; bet.win = Math.floor(bet.amount * x);
  u.balance += bet.win; delete u.pending[bet.panel];
  dirty.add(bet.phone); pushMe(bet.phone);
}
function runAutos(upTo) {
  for (const b of bets.values()) if (!b.out && b.auto && b.auto <= upTo) cashOut(b, b.auto);
}
function tick() {
  if (game.phase === 'waiting') {
    if (Date.now() - game.since >= CFG.WAIT_MS) {
      Object.assign(game, { phase: 'flying', since: Date.now(), crash: newCrashPoint() });
      broadcast();
    }
    return;
  }
  const m = multNow();
  runAutos(Math.min(m, game.crash));
  if (m < game.crash) return;
  for (const b of bets.values()) if (!b.out) { delete users.get(b.phone).pending[b.panel]; dirty.add(b.phone); }
  history.unshift(game.crash); history = history.slice(0, 30);
  if (bets.size) historyDirty = true;
  const players = new Set([...bets.values()].map(b => b.phone));
  Object.assign(game, { phase: 'waiting', since: Date.now(), round: game.round + 1, crash: 0 });
  bets = new Map();
  broadcast(); players.forEach(pushMe);
}

/* ===== API ===== */
const otps = new Map();
const cleanPhone = p => { p = String(p || '').trim(); if (!/^[6-9]\d{9}$/.test(p)) fail('Sahi 10 digit mobile number daalo'); return p; };
function needUser(req) {
  const t = readToken(req), u = t && users.get(t.sub);
  if (!u || u.blocked || u.ver !== t.ver) fail('Dobara login karo', 401);
  return { phone: t.sub, u };
}
function needAdmin(req) { const t = readToken(req); if (!t || t.sub !== 'admin') fail('Admin login karo', 401); }

const api = {
  async 'send-otp'(b, req, ip) {
    const phone = cleanPhone(b.phone), name = String(b.name || '').trim().slice(0, 30);
    if (name.length < 2) fail('Apna naam likho');
    if (users.has(phone)) fail('Ye number pehle se register hai. Login karo.');
    limit('otp:' + phone, 3, 10 * 60000); limit('otpip:' + ip, 10, 60 * 60000);
    const code = String(crypto.randomInt(100000, 1000000));
    otps.set(phone, { code, name, exp: Date.now() + 5 * 60000, tries: 0, ok: false });
    if (!SMS_KEY) return { demoOtp: code };
    const q = new URLSearchParams({ route: 'q', message: 'Sky Udaan OTP: ' + code, numbers: phone });
    const r = await fetch('https://www.fast2sms.com/dev/bulkV2?' + q, { headers: { authorization: SMS_KEY } });
    const j = await r.json().catch(() => ({}));
    if (!j.return) { console.error('SMS fail:', j.message); fail('OTP SMS nahi gaya. Baad me try karo.'); }
    return {};
  },
  async 'verify-otp'(b) {
    const phone = cleanPhone(b.phone), o = otps.get(phone);
    if (!o || o.exp < Date.now()) fail('OTP expire ho gaya, dobara bhejo');
    if (++o.tries > 5) { otps.delete(phone); fail('Bahut galat koshish, naya OTP lo'); }
    if (!same(o.code, b.otp)) fail('OTP galat hai');
    o.ok = true; o.ticket = crypto.randomBytes(16).toString('hex');
    return { ticket: o.ticket };
  },
  async register(b) {
    const phone = cleanPhone(b.phone), o = otps.get(phone), pw = String(b.password || '');
    if (!o || !o.ok || o.exp < Date.now() || !same(o.ticket, b.ticket)) fail('Pehle OTP confirm karo');
    if (pw.length < 6 || pw.length > 64) fail('Password kam se kam 6 akshar ka rakho');
    if (pw !== b.confirm) fail('Dono password same nahi hain');
    const salt = crypto.randomBytes(16).toString('hex'), hash = await scrypt(pw, salt);
    if (users.has(phone)) fail('Ye number pehle se register hai');
    users.set(phone, { name: o.name, salt, hash, balance: CFG.START_BALANCE, pending: {}, ver: 1, blocked: false, created: Date.now() });
    otps.delete(phone); dirty.add(phone); await save();
    return { token: makeToken(phone, 1) };
  },
  async login(b, req, ip) {
    const phone = cleanPhone(b.phone);
    limit('login:' + phone, 8, 10 * 60000); limit('loginip:' + ip, 40, 10 * 60000);
    const u = users.get(phone);
    if (!u || !same(await scrypt(String(b.password || '').slice(0, 64), u.salt), u.hash)) fail('Number ya password galat hai');
    if (u.blocked) fail('Ye account band hai');
    return { token: makeToken(phone, u.ver) };
  },
  async bet(b, req) {
    const { phone, u } = needUser(req);
    const panel = Number(b.panel), amount = Number(b.amount), auto = b.auto ? Number(b.auto) : null;
    if (![0, 1, 2].includes(panel)) fail('Galat panel');
    if (game.phase !== 'waiting') fail('Agle round ka intezar karo');
    if (!Number.isSafeInteger(amount) || amount < CFG.MIN_BET) fail(`Kam se kam ${CFG.MIN_BET} coins ki poori bet lagao`);
    if (auto !== null && !(auto >= 1.01 && auto <= CFG.MAX_X)) fail(`Auto cashout 1.01 se ${CFG.MAX_X} ke beech rakho`);
    if (bets.has(phone + ':' + panel)) fail('Is panel me bet lag chuki hai');
    if (u.balance < amount) fail('Coins kam hain');
    u.balance -= amount; u.pending[panel] = amount; dirty.add(phone);
    bets.set(phone + ':' + panel, { phone, panel, amount, auto: auto && Math.floor(auto * 100) / 100, out: null, win: 0 });
    pushMe(phone); return {};
  },
  async cancel(b, req) {
    const { phone, u } = needUser(req), key = phone + ':' + Number(b.panel), bet = bets.get(key);
    if (game.phase !== 'waiting' || !bet) fail('Ab cancel nahi ho sakta');
    u.balance += bet.amount; delete u.pending[bet.panel]; bets.delete(key); dirty.add(phone);
    pushMe(phone); return {};
  },
  async cashout(b, req) {
    const { phone } = needUser(req), bet = bets.get(phone + ':' + Number(b.panel));
    if (game.phase !== 'flying' || !bet || bet.out) fail('Cashout nahi ho sakta');
    const m = multNow();
    runAutos(Math.min(m, game.crash));
    if (bet.out) return {};
    if (m >= game.crash) fail('Der ho gayi, plane crash ho gaya');
    cashOut(bet, m); return {};
  },
  async 'admin-login'(b, req, ip) {
    limit('admin:' + ip, 5, 15 * 60000);
    if (!ADMIN_PASSWORD) fail('Server par ADMIN_PASSWORD set nahi hai');
    if (b.username !== 'admin' || !same(b.password, ADMIN_PASSWORD)) fail('Galat admin ID ya password');
    return { token: makeToken('admin', 0) };
  },
  async 'admin-users'(b, req) {
    needAdmin(req);
    return { online: clients.size, users: [...users].map(([phone, u]) => ({ phone, name: u.name, balance: u.balance, blocked: u.blocked })) };
  },
  async 'admin-action'(b, req) {
    needAdmin(req);
    const u = users.get(String(b.phone));
    if (!u) fail('User nahi mila');
    if (b.action === 'reset') u.balance = CFG.START_BALANCE;
    else if (b.action === 'set') {
      const n = Number(b.amount);
      if (!Number.isInteger(n) || n < 0 || n > 1e9) fail('0 se 100 crore ke beech poora number daalo');
      u.balance = n;
    }
    else if (b.action === 'block') { u.blocked = !u.blocked; u.ver++; }
    else fail('Galat action');
    dirty.add(String(b.phone)); await save(); pushMe(String(b.phone)); return {};
  }
};

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  try {
    if (req.method === 'GET' && url === '/health') return res.end('ok');
    if (req.method === 'GET' && (url === '/' || url === '/admin')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    }
    if (req.method === 'GET' && url === '/api/stream') {
      const { phone } = needUser(req);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      const client = { res, phone };
      clients.add(client); req.on('close', () => clients.delete(client));
      send(res, 'state', publicState()); send(res, 'me', meState(phone));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/api/')) {
      const name = url.slice(5);
      if (!Object.hasOwn(api, name)) fail('Nahi mila', 404);
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 2000) fail('Bahut bada request', 413); }
      const out = await api[name](JSON.parse(raw || '{}') || {}, req, ip);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(out));
    }
    fail('Nahi mila', 404);
  } catch (e) {
    if (!e.code || typeof e.code !== 'number') console.error(e);
    res.writeHead(typeof e.code === 'number' ? e.code : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: typeof e.code === 'number' ? e.message : 'Server error' }));
  }
});

loadDB().then(() => {
  game.since = Date.now();
  setInterval(tick, 50);
  setInterval(broadcast, 2000);
  setInterval(save, 10000);
  server.listen(PORT, () => console.log('Chal raha hai: http://localhost:' + PORT));
}).catch(e => { console.error('Database connect nahi hua:', e.message); process.exit(1); });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { setTimeout(() => process.exit(0), 5000); save().then(() => process.exit(0)); });
