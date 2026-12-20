'use strict';
/**
 * 小九课堂 · 服务端（零依赖 Node.js）
 * 教师端 /teacher  学生端 /student  REST API + SSE 实时推送
 * 启动：node server.js     默认端口 8099（可用 PORT 环境变量覆盖）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data.json');
const PORT = Number(process.env.PORT || 8099);
const APP_VERSION = '5.0.0';
const DEFAULT_KEY = 'XJNB';

/* CORS：让 doubao.link 上的三端可以直接调用本服务 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Role,X-Token',
  'Access-Control-Max-Age': '86400'
};

/* ---------------- 工具 ---------------- */
const L = { name: 40, group: 24, key: 64, note: 80, label: 60, text: 120, content: 500, title: 200, msg: 300, icon: 8, time: 24 };

function nowTime() {
  try {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  } catch (e) {
    return new Date().toTimeString().slice(0, 8);
  }
}
function s(v, max) { return String(v == null ? '' : v).slice(0, max || 200); }
function clampInt(v, lo, hi) {
  const n = parseInt(v, 10);
  return Math.min(hi, Math.max(lo, isFinite(n) ? n : 0));
}
function pickLevel(v) { return v === 'low' || v === 'mid' || v === 'high' ? v : 'low'; }
function pickFeedType(v) { return v === 'ok' || v === 'warn' || v === 'danger' || v === 'cyan' ? v : ''; }
function toBool(v, d) {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true' || v === 'TRUE') return true;
  if (v === 0 || v === '0' || v === 'false' || v === 'FALSE' || v == null || v === '') return false;
  return !!d;
}
function hashKey(k) { return crypto.createHash('sha256').update(String(k)).digest('hex'); }
function maskKey(k) {
  const str = String(k || '');
  if (str.length <= 2) return '••••';
  return str.slice(0, 1) + '•'.repeat(Math.min(6, str.length - 2)) + str.slice(-1);
}

/* ---------------- 初始数据 ---------------- */
const DEFAULT_ALARM_POOL = [
  { text: '搜索游戏加速器', level: 'mid' },
  { text: '尝试访问短视频网站', level: 'low' },
  { text: '复制网课答案', level: 'low' },
  { text: '下载未知来源文件', level: 'mid' },
  { text: '打开聊天软件', level: 'low' },
  { text: '搜索如何绕过管控', level: 'high' },
  { text: '尝试关闭管控进程', level: 'high' },
  { text: '长时间切屏', level: 'mid' },
  { text: '打开浏览器多标签', level: 'low' }
];
const DEFAULT_CONTROLS = [
  { key: 'browser', label: '🌐 浏览器', on: false },
  { key: 'game', label: '🎮 游戏', on: false },
  { key: 'video', label: '📺 短视频', on: false },
  { key: 'chat', label: '💬 聊天软件', on: false }
];
const DEFAULT_TEMPLATES = [
  { title: '上课提醒', content: '同学们，马上上课了，请准备好课本和笔记本。' },
  { title: '作业提醒', content: '今日作业已下发，请在今晚 22:00 前提交。' },
  { title: '考试通知', content: '明天上午 9:00 进行随堂测试，请提前复习。' }
];
const NAME_A = ['陈', '刘', '杨', '黄', '周', '吴', '徐', '孙', '胡', '朱', '何', '郭'];
const NAME_B = ['浩然', '雨桐', '思琪', '梓轩', '一诺', '子涵', '雨泽', '俊宇', '若曦', '博文', '语桐', '泽宇'];

let state = null;
let revision = 1;
let seq = 1;

function nextId() { return ++seq; }

function emptyState() {
  return {
    version: APP_VERSION,
    settings: {
      theme: 'dark',
      accent: 'violet-cyan',
      cards: [{ id: 1, key: DEFAULT_KEY, note: '默认卡密' }]
    },
    students: [],
    groups: ['A', 'B', 'C'],
    alarms: [],
    alarmPool: DEFAULT_ALARM_POOL.map((a, i) => ({ id: i + 1, text: a.text, level: a.level })),
    controls: DEFAULT_CONTROLS.map((c, i) => ({ key: c.key, label: c.label, on: !!c.on, id: i + 1 })),
    templates: DEFAULT_TEMPLATES.map((t, i) => ({ id: i + 1, title: t.title, content: t.content })),
    notices: [],
    files: [],
    logs: [],
    feed: [],
    class: { on: false, startAt: null, code: genCode() },
    sign: { id: null, status: 'idle', startAt: null, total: 0, studentIds: [], checkedIn: [] },
    roll: { studentId: null, at: null },
    seq: 1
  };
}

function genCode() {
  return String(100000 + crypto.randomInt(900000));
}

function seedStudents(st) {
  st.students = [];
  for (let i = 0; i < 12; i++) {
    st.students.push({
      id: nextId(),
      name: NAME_A[i % NAME_A.length] + NAME_B[(i * 3) % NAME_B.length],
      group: st.groups[i % st.groups.length],
      online: i % 3 === 0,
      banned: false,
      score: 60 + ((i * 7) % 40),
      joined: `${String(8 + (i % 3)).padStart(2, '0')}:${String((i * 11) % 60).padStart(2, '0')}`,
      lastSeen: 0
    });
  }
}

/* ---------------- 数据清洗 ---------------- */
function normalize(input, prev) {
  const base = prev || emptyState();
  const out = {
    version: APP_VERSION,
    settings: base.settings,
    students: [],
    groups: [],
    alarms: [],
    alarmPool: [],
    controls: [],
    templates: [],
    notices: [],
    files: [],
    logs: [],
    feed: [],
    class: { ...base.class },
    sign: { ...base.sign },
    roll: { ...base.roll },
    seq: base.seq || seq
  };

  const src = input && typeof input === 'object' ? input : {};

  /* 设置 */
  const set = src.settings && typeof src.settings === 'object' ? src.settings : {};
  const cardsSrc = Array.isArray(set.cards) ? set.cards : base.settings.cards;
  const seen = new Set();
  out.settings = {
    theme: set.theme === 'light' ? 'light' : 'dark',
    accent: ['violet-cyan', 'blue-pink', 'green-teal', 'orange-red', 'pink-yellow'].includes(set.accent) ? set.accent : 'violet-cyan',
    cards: cardsSrc.filter(c => c && typeof c === 'object').map(c => ({
      id: Number(c.id) || nextId(),
      key: s(c.key, L.key).trim(),
      note: s(c.note, L.note)
    })).filter(c => {
      if (!c.key || seen.has(c.key)) return false;
      seen.add(c.key);
      return true;
    })
  };
  if (!out.settings.cards.length) out.settings.cards = [{ id: nextId(), key: DEFAULT_KEY, note: '默认卡密' }];

  /* 分组 */
  const gs = Array.isArray(src.groups) ? src.groups : base.groups;
  const seenG = new Set();
  out.groups = gs.map(g => s(g, L.group).trim()).filter(g => {
    if (!g || g.includes(':') || seenG.has(g)) return false;
    seenG.add(g);
    return true;
  });
  if (!out.groups.length) out.groups = ['A', 'B', 'C'];

  /* 学生 */
  const ss = Array.isArray(src.students) ? src.students : base.students;
  const usedIds = new Set();
  out.students = ss.filter(x => x && typeof x === 'object').map(x => {
    let id = clampInt(x.id, 0, Number.MAX_SAFE_INTEGER);
    if (!id || usedIds.has(id)) id = nextId();
    usedIds.add(id);
    const g = s(x.group, L.group).trim();
    return {
      id,
      name: s(x.name, L.name).trim() || '未命名',
      group: out.groups.includes(g) ? g : out.groups[0],
      online: toBool(x.online, false),
      banned: toBool(x.banned, false),
      score: clampInt(x.score, 0, 100),
      joined: s(x.joined, 16) || '--:--',
      lastSeen: Number(x.lastSeen) || 0
    };
  });

  /* 告警 */
  const as = Array.isArray(src.alarms) ? src.alarms : base.alarms;
  out.alarms = as.filter(a => a && typeof a === 'object').slice(0, 50).map(a => {
    let id = clampInt(a.id, 0, Number.MAX_SAFE_INTEGER) || nextId();
    return {
      id,
      studentId: clampInt(a.studentId, 0, Number.MAX_SAFE_INTEGER),
      studentName: s(a.studentName, L.name) || '未知学生',
      text: s(a.text, L.text) || '未知行为',
      level: pickLevel(a.level),
      time: s(a.time, L.time) || nowTime(),
      read: !!a.read
    };
  });

  /* 告警类型库 */
  const ap = Array.isArray(src.alarmPool) ? src.alarmPool : base.alarmPool;
  out.alarmPool = ap.filter(a => a && typeof a === 'object').map(a => ({
    id: clampInt(a.id, 0, Number.MAX_SAFE_INTEGER) || nextId(),
    text: s(a.text, L.text) || '未知行为',
    level: pickLevel(a.level)
  }));

  /* 管控规则 */
  const ctl = Array.isArray(src.controls) ? src.controls : base.controls;
  const seenK = new Set();
  out.controls = ctl.filter(c => c && typeof c === 'object').map(c => {
    let key = s(c.key, 48).trim() || 'c_' + crypto.randomBytes(4).toString('hex');
    while (seenK.has(key)) key = 'c_' + crypto.randomBytes(4).toString('hex');
    seenK.add(key);
    return { id: clampInt(c.id, 0, Number.MAX_SAFE_INTEGER) || nextId(), key, label: s(c.label, L.label) || '未命名规则', on: !!c.on };
  });

  /* 模板 */
  const ts = Array.isArray(src.templates) ? src.templates : base.templates;
  out.templates = ts.filter(t => t && typeof t === 'object').map(t => ({
    id: clampInt(t.id, 0, Number.MAX_SAFE_INTEGER) || nextId(),
    title: s(t.title, 60) || '未命名模板',
    content: s(t.content, L.content)
  }));

  /* 通知 / 文件 */
  out.notices = (Array.isArray(src.notices) ? src.notices : base.notices).slice(0, 30).map(n => ({
    id: Number(n.id) || nextId(), text: s(n.text, L.content), at: s(n.at, L.time) || nowTime()
  }));
  out.files = (Array.isArray(src.files) ? src.files : base.files).slice(0, 30).map(f => ({
    id: Number(f.id) || nextId(), name: s(f.name, 160), at: s(f.at, L.time) || nowTime()
  }));

  /* 日志 / 动态 */
  out.logs = (Array.isArray(src.logs) ? src.logs : base.logs).slice(0, 60).map(l => ({
    t: s(l.t, L.time) || nowTime(), msg: s(l.msg, L.msg)
  }));
  out.feed = (Array.isArray(src.feed) ? src.feed : base.feed).slice(0, 25).map(f => ({
    title: s(f.title, L.title), icon: s(f.icon, L.icon) || '📌', type: pickFeedType(f.type), t: s(f.t, L.time) || nowTime()
  }));

  /* 课堂 / 签到 */
  const cls = src.class && typeof src.class === 'object' ? src.class : base.class;
  out.class = {
    on: !!cls.on,
    startAt: Number(cls.startAt) || null,
    code: /^\d{6}$/.test(String(cls.code)) ? String(cls.code) : (base.class.code || genCode())
  };
  const sg = src.sign && typeof src.sign === 'object' ? src.sign : base.sign;
  out.sign = {
    id: sg.id || null,
    status: sg.status === 'open' ? 'open' : 'idle',
    startAt: Number(sg.startAt) || null,
    total: Number(sg.total) || 0,
    studentIds: Array.isArray(sg.studentIds) ? sg.studentIds.map(Number).filter(Boolean) : [],
    checkedIn: Array.isArray(sg.checkedIn) ? sg.checkedIn.map(Number).filter(Boolean) : []
  };
  const rl = src.roll && typeof src.roll === 'object' ? src.roll : base.roll;
  out.roll = { studentId: Number(rl.studentId) || null, at: Number(rl.at) || null };

  /* 全局 id 去重：学生/告警/模板/规则/类型库共享空间 */
  return out;
}

/* ---------------- 持久化 ---------------- */
let saveTimer = null;
function persistNow() {
  try {
    const payload = JSON.stringify(state, null, 2);
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error('[persist] 写入失败：', e.message);
  }
}
function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 350);
}

function bootstrap() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8').replace(/^\uFEFF/, ''));
      state = normalize(raw, emptyState());
    } else {
      state = emptyState();
      seedStudents(state);
    }
  } catch (e) {
    console.error('[boot] 数据文件损坏，已备份并重置：', e.message);
    try { fs.renameSync(DATA_FILE, DATA_FILE + '.bad-' + Date.now()); } catch (_) {}
    state = emptyState();
    seedStudents(state);
  }
  seq = Math.max(seq, state.seq || 1);
  // 修正 seq：保证大于所有 id
  let max = 0;
  [state.students, state.alarms, state.templates, state.controls, state.alarmPool, state.settings.cards, state.notices, state.files].forEach(arr => {
    if (Array.isArray(arr)) arr.forEach(x => { if (x && Number(x.id) > max) max = Number(x.id); });
  });
  seq = Math.max(seq, max + 1);
  state.seq = seq;
  persistNow();
}

function touch() {
  revision++;
  state.seq = seq;
  persist();
  broadcast('state', { revision });
}

/* ---------------- 鉴权 ---------------- */
const tokens = new Map(); // token -> {role, studentId, expires}
const loginHits = new Map();

function issueToken(role, studentId, ttlMs) {
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, { role, studentId: studentId || null, expires: Date.now() + ttlMs });
  return token;
}
function tokenOf(req, urlObj) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  const q = urlObj && urlObj.searchParams.get('token');
  return q || '';
}
function authInfo(req, urlObj, role) {
  const t = tokenOf(req, urlObj);
  if (!t) return null;
  const info = tokens.get(t);
  if (!info || info.expires < Date.now()) { tokens.delete(t); return null; }
  if (role && info.role !== role) return null;
  return { token: t, ...info };
}

/* ---------------- SSE ---------------- */
const clients = new Set();

function sseSend(client, event, data) {
  try {
    client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (e) { /* 连接已断开 */ }
}
function broadcast(event, data, filter) {
  for (const c of clients) {
    if (filter && !filter(c)) continue;
    sseSend(c, event, data);
  }
}
function broadcastState() { broadcast('state', { revision }); }

/* ---------------- HTTP helpers ---------------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  }, CORS));
  res.end(body);
}
function fail(res, code, message) { json(res, code, { ok: false, error: message }); }

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 3 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
function rateLimited(ip) {
  const now = Date.now();
  const rec = loginHits.get(ip) || { n: 0, reset: now + 60_000 };
  if (now > rec.reset) { rec.n = 0; rec.reset = now + 60_000; }
  rec.n++;
  loginHits.set(ip, rec);
  return rec.n > 10;
}

/* ---------------- 业务工具 ---------------- */
function pushFeed(title, icon, type) {
  state.feed.unshift({ title: s(title, L.title), icon: s(icon, 8) || '📌', type: pickFeedType(type), t: nowTime() });
  if (state.feed.length > 25) state.feed.length = 25;
}
function pushLog(msg) {
  state.logs.unshift({ t: nowTime(), msg: s(msg, L.msg) });
  if (state.logs.length > 60) state.logs.length = 60;
}
function findStudent(id) { return state.students.find(x => x.id === Number(id)); }

function teacherState() {
  return {
    revision,
    version: APP_VERSION,
    serverTime: Date.now(),
    settings: {
      theme: state.settings.theme,
      accent: state.settings.accent,
      cards: state.settings.cards.map(c => ({ id: c.id, key: c.key, note: c.note, masked: maskKey(c.key), isDefault: c.key === DEFAULT_KEY }))
    },
    data: {
      students: state.students,
      groups: state.groups,
      alarms: state.alarms,
      alarmPool: state.alarmPool,
      controls: state.controls,
      templates: state.templates,
      notices: state.notices,
      files: state.files,
      logs: state.logs,
      feed: state.feed
    },
    class: state.class,
    sign: {
      id: state.sign.id,
      status: state.sign.status,
      total: state.sign.total,
      done: state.sign.checkedIn.length,
      checkedIn: state.sign.checkedIn
    },
    roll: state.roll
  };
}

/* ---------------- 路由 ---------------- */
async function handleApi(req, res, urlObj) {
  const p = urlObj.pathname.replace(/\/+$/, '') || '/api';
  const m = req.method;

  /* 健康检查 */
  if (p === '/api/health' && m === 'GET') {
    return json(res, 200, {
      ok: true, version: APP_VERSION, revision,
      uptime: Math.round(process.uptime()),
      students: state.students.length,
      online: state.students.filter(x => x.online && !x.banned).length,
      sseClients: clients.size
    });
  }

  /* 学生登录页需要的公开信息（不含课堂码） */
  if (p === '/api/meta' && m === 'GET') {
    return json(res, 200, {
      ok: true,
      groups: state.groups,
      classOn: state.class.on,
      signOpen: state.sign.status === 'open',
      version: APP_VERSION,
      studentsOnline: state.students.filter(x => x.online && !x.banned).length
    });
  }

  /* 登录 */
  if (p === '/api/auth/login' && m === 'POST') {
    if (rateLimited(clientIp(req))) return fail(res, 429, '尝试过于频繁，请稍后再试');
    const body = await readBody(req);
    const key = s(body.key, L.key).trim();
    if (!key) return fail(res, 400, '请输入卡密');
    const card = state.settings.cards.find(c => c.key === key);
    if (!card) {
      pushLog('卡密登录失败');
      return fail(res, 401, '卡密错误');
    }
    const token = issueToken('teacher', null, 12 * 60 * 60 * 1000);
    pushLog('教师登录成功');
    pushFeed('教师登录成功', '🛡️', 'ok');
    touch();
    return json(res, 200, { ok: true, token, role: 'teacher', expiresIn: 43200 });
  }

  if (p === '/api/auth/logout' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (info) tokens.delete(info.token);
    return json(res, 200, { ok: true });
  }

  /* SSE */
  if (p === '/api/events' && m === 'GET') {
    const info = authInfo(req, urlObj, null);
    if (!info) return fail(res, 401, '未登录或登录已过期');
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    }, CORS));
    res.write('retry: 3000\n\n');
    const client = { res, role: info.role, studentId: info.studentId };
    clients.add(client);
    sseSend(client, 'hello', { role: info.role, revision });
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(client); });
    return;
  }

  /* ===== 教师端 ===== */
  if (p === '/api/state' && m === 'GET') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    return json(res, 200, { ok: true, ...teacherState() });
  }

  if (p === '/api/state' && m === 'PUT') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const body = await readBody(req);
    const next = normalize({ ...body, class: body.class || state.class, sign: state.sign, roll: state.roll }, state);
    next.sign = state.sign;
    next.roll = state.roll;
    state = next;
    touch();
    return json(res, 200, { ok: true, revision });
  }

  if (p === '/api/state/reset' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    state = emptyState();
    state.class.code = genCode();
    persistNow();
    revision++;
    broadcast('state', { revision, reset: true });
    return json(res, 200, { ok: true, revision, code: state.class.code });
  }

  if (p === '/api/class/start' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    state.class.on = true;
    state.class.startAt = Date.now();
    if (!state.class.code) state.class.code = genCode();
    pushLog('开启网课');
    pushFeed('网课已开启', '🎓', 'ok');
    touch();
    return json(res, 200, { ok: true, class: state.class });
  }

  if (p === '/api/class/end' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    state.class.on = false;
    state.class.startAt = null;
    state.sign.status = 'idle';
    pushLog('结束网课');
    pushFeed('网课已结束', '🔕', 'warn');
    touch();
    return json(res, 200, { ok: true, class: state.class });
  }

  if (p === '/api/roll' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const body = await readBody(req);
    const scope = body.scope === 'all' || body.scope === 'group' ? body.scope : 'online';
    let pool = state.students.filter(x => !x.banned);
    if (scope === 'online') pool = pool.filter(x => x.online);
    else if (scope === 'group') pool = pool.filter(x => x.group === body.group);
    if (!pool.length) return fail(res, 400, '范围内没有可抽取的学生');
    const picked = pool[crypto.randomInt(pool.length)];
    state.roll = { studentId: picked.id, at: Date.now() };
    pushLog(`点名：${picked.name}`);
    pushFeed(`点名选中 ${picked.name}`, '🎲', 'ok');
    touch();
    broadcast('roll', { studentId: picked.id, name: picked.name, at: state.roll.at }, c => c.role === 'student' && c.studentId === picked.id);
    return json(res, 200, { ok: true, student: { id: picked.id, name: picked.name, group: picked.group } });
  }

  if (p === '/api/sign/start' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const pool = state.students.filter(x => !x.banned);
    if (!pool.length) return fail(res, 400, '没有可签到的学生');
    state.sign = {
      id: 'sg_' + Date.now().toString(36),
      status: 'open',
      startAt: Date.now(),
      total: pool.length,
      studentIds: pool.map(x => x.id),
      checkedIn: []
    };
    pushLog('发起签到');
    pushFeed('已发起课堂签到', '✅', 'ok');
    touch();
    broadcast('sign', { status: 'open', total: pool.length, done: 0 });
    return json(res, 200, { ok: true, sign: state.sign });
  }

  if (p === '/api/sign/end' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    state.sign.status = 'idle';
    pushLog(`签到结束 ${state.sign.checkedIn.length}/${state.sign.total}`);
    pushFeed(`签到完成 ${state.sign.checkedIn.length}/${state.sign.total}`, '✅', 'ok');
    touch();
    broadcast('sign', { status: 'idle', total: state.sign.total, done: state.sign.checkedIn.length });
    return json(res, 200, { ok: true, sign: state.sign });
  }

  if (p === '/api/notices' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const body = await readBody(req);
    const text = s(body.text, L.content).trim();
    if (!text) return fail(res, 400, '通知内容不能为空');
    const notice = { id: nextId(), text, at: nowTime() };
    state.notices.unshift(notice);
    if (state.notices.length > 30) state.notices.length = 30;
    pushLog(`发送通知：${text}`);
    pushFeed(`发送通知：${text}`, '📢', 'ok');
    touch();
    broadcast('notice', notice);
    return json(res, 200, { ok: true, notice });
  }

  if (p === '/api/files' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const body = await readBody(req);
    const name = s(body.name, 160).trim();
    if (!name) return fail(res, 400, '文件名不能为空');
    const file = { id: nextId(), name, at: nowTime() };
    state.files.unshift(file);
    if (state.files.length > 30) state.files.length = 30;
    pushLog(`下发文件：${name}`);
    pushFeed(`下发文件：${name}`, '📁', 'ok');
    touch();
    broadcast('file', file);
    return json(res, 200, { ok: true, file });
  }

  if (p === '/api/remind' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录或登录已过期');
    const body = await readBody(req);
    const type = body.type === '下课' ? '下课' : '上课';
    pushLog(`发送${type}提醒`);
    pushFeed(`全员${type}提醒已推送`, type === '上课' ? '🔔' : '🔕', 'ok');
    touch();
    broadcast('remind', { type });
    return json(res, 200, { ok: true });
  }

  /* ===== 学生端 ===== */
  if (p === '/api/student/join' && m === 'POST') {
    if (rateLimited(clientIp(req))) return fail(res, 429, '尝试过于频繁，请稍后再试');
    const body = await readBody(req);
    const name = s(body.name, L.name).trim();
    const code = s(body.code, 10).trim();
    if (!name) return fail(res, 400, '请输入姓名');
    if (!/^\d{6}$/.test(code)) return fail(res, 400, '课堂码为 6 位数字');
    if (code !== state.class.code) return fail(res, 403, '课堂码不正确');
    let group = s(body.group, L.group).trim();
    if (!state.groups.includes(group)) group = state.groups[0];

    let stu = state.students.find(x => x.name === name && x.group === group);
    if (stu && stu.banned) return fail(res, 403, '该账号已被封禁，请联系老师');
    if (!stu) {
      stu = {
        id: nextId(), name, group,
        online: true, banned: false,
        score: 60, joined: nowTime().slice(0, 5), lastSeen: Date.now()
      };
      state.students.push(stu);
      pushFeed(`学生加入：${name}`, '👤', 'ok');
    } else {
      stu.online = true;
      stu.lastSeen = Date.now();
    }
    pushLog(`${name} 进入课堂`);
    touch();
    const token = issueToken('student', stu.id, 24 * 60 * 60 * 1000);
    return json(res, 200, { ok: true, token, studentId: stu.id, name: stu.name, group: stu.group, code: state.class.code });
  }

  if (p === '/api/student/me' && m === 'GET') {
    const info = authInfo(req, urlObj, 'student');
    if (!info) return fail(res, 401, '登录已过期，请重新进入');
    const stu = findStudent(info.studentId);
    if (!stu) return fail(res, 404, '学生不存在');
    if (stu.banned) return fail(res, 403, '该账号已被封禁');
    stu.online = true;
    stu.lastSeen = Date.now();
    return json(res, 200, {
      ok: true,
      revision,
      student: { id: stu.id, name: stu.name, group: stu.group, score: stu.score, online: stu.online },
      class: state.class,
      controls: state.controls.map(c => ({ key: c.key, label: c.label, on: c.on })),
      notices: state.notices.slice(0, 10),
      files: state.files.slice(0, 10),
      sign: {
        id: state.sign.id, status: state.sign.status, total: state.sign.total,
        done: state.sign.checkedIn.length,
        mine: state.sign.checkedIn.includes(stu.id),
        open: state.sign.status === 'open' && state.sign.studentIds.includes(stu.id)
      },
      roll: state.roll.studentId === stu.id ? { at: state.roll.at } : null
    });
  }

  if (p === '/api/student/heartbeat' && m === 'POST') {
    const info = authInfo(req, urlObj, 'student');
    if (!info) return fail(res, 401, '登录已过期');
    const stu = findStudent(info.studentId);
    if (!stu) return fail(res, 404, '学生不存在');
    stu.online = true;
    stu.lastSeen = Date.now();
    return json(res, 200, { ok: true });
  }

  if (p === '/api/student/checkin' && m === 'POST') {
    const info = authInfo(req, urlObj, 'student');
    if (!info) return fail(res, 401, '登录已过期');
    const stu = findStudent(info.studentId);
    if (!stu) return fail(res, 404, '学生不存在');
    if (state.sign.status !== 'open') return fail(res, 400, '当前没有进行中的签到');
    if (!state.sign.studentIds.includes(stu.id)) return fail(res, 403, '你不在本次签到名单中');
    if (state.sign.checkedIn.includes(stu.id)) return json(res, 200, { ok: true, already: true, done: state.sign.checkedIn.length });
    state.sign.checkedIn.push(stu.id);
    pushFeed(`${stu.name} 完成签到`, '✅', 'ok');
    touch();
    broadcast('sign', { status: 'open', total: state.sign.total, done: state.sign.checkedIn.length, studentId: stu.id, name: stu.name });
    return json(res, 200, { ok: true, done: state.sign.checkedIn.length, total: state.sign.total });
  }

  if (p === '/api/student/report' && m === 'POST') {
    const info = authInfo(req, urlObj, 'student');
    if (!info) return fail(res, 401, '登录已过期');
    const stu = findStudent(info.studentId);
    if (!stu) return fail(res, 404, '学生不存在');
    if (stu.banned) return fail(res, 403, '该账号已被封禁');
    const body = await readBody(req);
    const type = s(body.type, 20) || 'custom';
    const levelMap = { game: 'mid', shortvideo: 'low', screen: 'mid', chat: 'low', bypass: 'high', custom: 'mid' };
    let text = '';
    let level = levelMap[type] || 'mid';
    if (type === 'custom') {
      text = s(body.text, L.text).trim();
      if (!text) return fail(res, 400, '请填写上报内容');
      const hit = state.alarmPool.find(a => a.text === text);
      if (hit) level = hit.level;
    } else {
      const labelMap = { game: '打开游戏', shortvideo: '观看短视频', screen: '长时间切屏', chat: '打开聊天软件', bypass: '尝试绕过管控' };
      text = labelMap[type] || '异常行为';
      const hit = state.alarmPool.find(a => a.text === text);
      if (hit) level = hit.level;
    }
    const alarm = {
      id: nextId(), studentId: stu.id, studentName: stu.name,
      text, level, time: nowTime(), read: false
    };
    state.alarms.unshift(alarm);
    if (state.alarms.length > 50) state.alarms.length = 50;
    pushFeed(`${stu.name}：${text}`, level === 'high' ? '🚨' : '⚠️', level === 'high' ? 'danger' : level === 'mid' ? 'warn' : 'cyan');
    pushLog(`收到告警：${stu.name} ${text}`);
    touch();
    broadcast('alarm', alarm);
    return json(res, 200, { ok: true, alarm });
  }

  if (p === '/api/student/leave' && m === 'POST') {
    const info = authInfo(req, urlObj, 'student');
    if (!info) return fail(res, 401, '未登录');
    const stu = findStudent(info.studentId);
    if (stu) {
      stu.online = false;
      stu.lastSeen = Date.now();
      pushLog(`${stu.name} 离开课堂`);
      touch();
    }
    tokens.delete(info.token);
    return json(res, 200, { ok: true });
  }

  /* ===== 教师端细粒度 REST（可选，方便外部调用） ===== */
  if (p === '/api/students' && m === 'POST') {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录');
    const body = await readBody(req);
    const name = s(body.name, L.name).trim();
    if (!name) return fail(res, 400, '姓名不能为空');
    const group = state.groups.includes(body.group) ? body.group : state.groups[0];
    const stu = {
      id: nextId(), name, group,
      online: toBool(body.online, true), banned: false,
      score: clampInt(body.score, 0, 100) || 60,
      joined: nowTime().slice(0, 5), lastSeen: 0
    };
    state.students.push(stu);
    pushLog(`添加学生：${name}`);
    pushFeed(`新增学生 ${name}`, '👤', 'ok');
    touch();
    return json(res, 200, { ok: true, student: stu });
  }

  if (p.startsWith('/api/students/') && (m === 'PATCH' || m === 'DELETE')) {
    const info = authInfo(req, urlObj, 'teacher');
    if (!info) return fail(res, 401, '未登录');
    const id = Number(p.split('/').pop());
    const idx = state.students.findIndex(x => x.id === id);
    if (idx < 0) return fail(res, 404, '学生不存在');
    if (m === 'DELETE') {
      state.students.splice(idx, 1);
      state.alarms = state.alarms.filter(a => a.studentId !== id);
      pushLog(`删除学生：${state.students[idx] ? state.students[idx].name : id}`);
      touch();
      return json(res, 200, { ok: true });
    }
    const body = await readBody(req);
    const stu = state.students[idx];
    if (body.name !== undefined) stu.name = s(body.name, L.name).trim() || stu.name;
    if (body.group !== undefined && state.groups.includes(body.group)) stu.group = body.group;
    if (body.online !== undefined) stu.online = !!body.online;
    if (body.banned !== undefined) { stu.banned = !!body.banned; if (stu.banned) stu.online = false; }
    touch();
    return json(res, 200, { ok: true, student: stu });
  }

  return fail(res, 404, '接口不存在');
}

/* ---------------- 静态资源 ---------------- */
const PAGES = {
  '/': 'teacher.html',
  '/teacher': 'teacher.html',
  '/teacher.html': 'teacher.html',
  '/student': 'student.html',
  '/student.html': 'student.html'
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  let file = PAGES[pathname];
  if (!file) {
    if (!/^\/assets\/[A-Za-z0-9._-]+$/.test(pathname)) return false;
    file = pathname.slice(1);
  }
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) return false;
  const data = fs.readFileSync(full);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Length': data.length
  });
  res.end(data);
  return true;
}

/* ---------------- 启动 ---------------- */
bootstrap();

const server = http.createServer(async (req, res) => {
  let urlObj;
  try {
    urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (e) {
    return fail(res, 400, '非法请求');
  }
  const pathname = decodeURIComponent(urlObj.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }

  try {
    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (serveStatic(req, res, pathname)) return;
    }
    fail(res, 404, '页面不存在');
  } catch (e) {
    console.error('[req]', e);
    if (!res.headersSent) fail(res, 500, e.message || '服务器内部错误');
  }
});

/* 学生掉线检测：45 秒无心跳标记离线 */
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const stu of state.students) {
    if (stu.online && stu.lastSeen && now - stu.lastSeen > 45_000) {
      stu.online = false;
      changed = true;
    }
  }
  if (changed) touch();
}, 15_000);

/* 签到 5 分钟自动结束 */
setInterval(() => {
  if (state.sign.status === 'open' && state.sign.startAt && Date.now() - state.sign.startAt > 5 * 60_000) {
    state.sign.status = 'idle';
    pushLog(`签到超时结束 ${state.sign.checkedIn.length}/${state.sign.total}`);
    touch();
    broadcast('sign', { status: 'idle', total: state.sign.total, done: state.sign.checkedIn.length });
  }
}, 10_000);

/* 令牌过期清理 */
setInterval(() => {
  const now = Date.now();
  for (const [t, info] of tokens) if (info.expires < now) tokens.delete(t);
}, 60_000);

function shutdown() {
  try { persistNow(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`小九课堂服务已启动： http://localhost:${PORT}`);
  console.log(`  教师端  http://localhost:${PORT}/teacher`);
  console.log(`  学生端  http://localhost:${PORT}/student`);
  console.log(`  课堂码  ${state.class.code}`);
  console.log(`  数据文件 ${DATA_FILE}`);
});
