import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  db, now, todayAlmaty, logEvent, hashPassword, checkPassword, ensureAdmin, upsertClient, saveFile, UPLOAD_DIR,
} from './db.js';
import { bus, queueClient, processClient, notify, recoverPending } from './intake.js';
import { verifyMeta, parseMeta, verifyGreen, parseGreen, downloadMedia, waEnabled, waProvider, sendText } from './whatsapp.js';
import { aiEnabled, aiName, CATEGORIES } from './ai.js';

const PORT = Number(process.env.PORT || 3650);
const PUBLIC = path.resolve('public');
const SESSION_DAYS = 7;
const STATUSES = ['new', 'accepted', 'in_progress', 'waiting', 'review', 'done', 'cancelled'];
const STATUS_RU = { new: 'Новая', accepted: 'Принята', in_progress: 'В работе', waiting: 'Ждём клиента', review: 'На проверке', done: 'Готово', cancelled: 'Отменена' };
// Какие переходы может делать сотрудник по своей задаче. Руководитель может любые.
const EMPLOYEE_FLOW = {
  new: ['accepted'], accepted: ['in_progress', 'new'], in_progress: ['waiting', 'review', 'done'],
  waiting: ['in_progress'], review: [], done: [], cancelled: [],
};

ensureAdmin();
recoverPending();

// ---------- утилиты ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': typeof data === 'object' && !Buffer.isBuffer(data) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Слишком большой запрос')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 1e6) {
  const raw = await readBody(req, limit);
  try { return raw.length ? JSON.parse(raw) : {}; } catch { fail(400, 'Неверный JSON'); }
}
const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(p => p.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const isHttps = req => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';

function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha(token));
  if (!s || s.expires_at < Date.now()) return null;
  return db.prepare('SELECT id, name, login, role FROM users WHERE id = ? AND active = 1').get(s.user_id) ?? null;
}

// За прокси (Cloudflare, Railway) все запросы приходят с одного адреса, настоящий IP клиента в заголовке.
// Доверяем заголовку только при TRUST_PROXY=1, иначе его можно подделать.
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const fwd = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress;
}

// Ограничение попыток входа: защита от перебора паролей.
const attempts = new Map();
function loginAllowed(key) {
  const a = attempts.get(key);
  return !a || a.until < Date.now() || a.count < 5;
}
function loginFailed(key) {
  const a = attempts.get(key);
  if (!a || a.until < Date.now()) attempts.set(key, { count: 1, until: Date.now() + 15 * 60e3 });
  else a.count++;
}

// ---------- realtime (Server-Sent Events) ----------
const streams = new Set();
bus.on('change', () => { for (const s of streams) s.write('data: change\n\n'); });
const changed = taskId => bus.emit('change', { taskId });

// ---------- данные ----------
const TASK_SELECT = `SELECT t.*, c.name client_name, c.phone client_phone, c.company client_company, u.name assignee_name,
  (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) files,
  (SELECT COUNT(*) FROM comments m WHERE m.task_id = t.id) comments
  FROM tasks t LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN users u ON u.id = t.assignee_id`;

function taskRow(t) {
  return t && { ...t, checklist: JSON.parse(t.checklist), missing_info: JSON.parse(t.missing_info) };
}
function getTask(id) {
  const t = taskRow(db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id));
  if (!t) fail(404, 'Задача не найдена');
  return t;
}

function saveUploads(files, opts) {
  if (!Array.isArray(files)) return [];
  return files.slice(0, 10).map(f => saveFile(Buffer.from(String(f.data || ''), 'base64'), str(f.name, 150), str(f.mime, 100), opts));
}

function stats() {
  const today = todayAlmaty();
  const open = `status NOT IN ('done','cancelled')`;
  const one = sql => db.prepare(sql).get().n;
  const perDay = db.prepare(`SELECT date(created_at, '+5 hours') d, COUNT(*) n FROM tasks
    WHERE created_at >= datetime('now', '-14 days') GROUP BY d`).all();
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() + 5 * 3600e3 - i * 86400e3).toISOString().slice(0, 10);
    days.push({ date: d, count: perDay.find(p => p.d === d)?.n ?? 0 });
  }
  return {
    open: one(`SELECT COUNT(*) n FROM tasks WHERE ${open}`),
    overdue: one(`SELECT COUNT(*) n FROM tasks WHERE ${open} AND due_date IS NOT NULL AND due_date < '${today}'`),
    unassigned: one(`SELECT COUNT(*) n FROM tasks WHERE status = 'new'`),
    oldestNewMin: db.prepare(`SELECT CAST((julianday('now') - julianday(MIN(created_at))) * 1440 AS INTEGER) n FROM tasks WHERE status = 'new'`).get().n,
    done7: one(`SELECT COUNT(*) n FROM tasks WHERE status = 'done' AND done_at >= datetime('now', '-7 days')`),
    byStatus: db.prepare(`SELECT status, COUNT(*) n FROM tasks GROUP BY status`).all(),
    days,
    byCategory: db.prepare(`SELECT category, COUNT(*) n FROM tasks WHERE created_at >= datetime('now', '-30 days') GROUP BY category ORDER BY n DESC`).all(),
    team: db.prepare(`SELECT u.id, u.name, u.role,
        SUM(t.status = 'accepted') accepted, SUM(t.status = 'in_progress') in_progress,
        SUM(t.status = 'waiting') waiting, SUM(t.status = 'review') review,
        SUM(t.status = 'done' AND t.done_at >= datetime('now', '-7 days')) done7,
        SUM(t.status NOT IN ('done','cancelled') AND t.due_date < '${today}') overdue,
        AVG(CASE WHEN t.accepted_at >= datetime('now', '-30 days') THEN (julianday(t.accepted_at) - julianday(t.created_at)) * 1440 END) react_min,
        AVG(CASE WHEN t.done_at >= datetime('now', '-30 days') THEN (julianday(t.done_at) - julianday(t.created_at)) * 24 END) done_hours
      FROM users u LEFT JOIN tasks t ON t.assignee_id = u.id
      WHERE u.active = 1 GROUP BY u.id ORDER BY u.role DESC, u.name`).all(),
    overdueList: db.prepare(`${TASK_SELECT} WHERE t.${open} AND t.due_date < '${today}' ORDER BY t.due_date LIMIT 20`).all(),
  };
}

// ---------- маршруты ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) =>
  routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>\\d+)') + '$'), handler, ...opts });

route('POST', '/api/login', async (req, res) => {
  const { login, password } = await readJson(req);
  const ip = clientIp(req);
  const key = `${ip}|${str(login, 100)}`;
  if (!loginAllowed(key) || !loginAllowed(ip)) fail(429, 'Слишком много попыток. Подождите 15 минут.');
  const u = db.prepare('SELECT * FROM users WHERE login = ? AND active = 1').get(str(login, 100));
  // Проверяем хеш даже для несуществующего логина, чтобы по времени ответа нельзя было угадать логины.
  const ok = checkPassword(String(password ?? ''), u?.pass ?? 'scrypt$00$' + '00'.repeat(64)) && u;
  if (!ok) {
    loginFailed(key); loginFailed(ip);
    logEvent(null, u?.id, 'login_failed', `${str(login, 100)} с ${ip}`);
    fail(401, 'Неверный логин или пароль');
  }
  attempts.delete(key);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha(token), u.id, Date.now() + SESSION_DAYS * 86400e3);
  logEvent(null, u.id, 'login', ip);
  send(res, 200, { ok: true }, {
    'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`,
  });
}, { public: true });

route('POST', '/api/logout', (req, res) => {
  const token = parseCookies(req).sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
}, { public: true });

route('GET', '/api/me', (req, res, { user }) => send(res, 200, {
  user, statuses: STATUS_RU, categories: CATEGORIES, employeeFlow: EMPLOYEE_FLOW,
  integrations: { ai: aiName(), whatsapp: waEnabled() }, today: todayAlmaty(),
}));

route('GET', '/api/stream', (req, res) => {
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  streams.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
  req.on('close', () => { clearInterval(ping); streams.delete(res); });
});

route('GET', '/api/tasks', (req, res) => {
  const all = new URL(req.url, 'http://x').searchParams.get('all') === '1';
  const where = all ? '' : `WHERE t.status NOT IN ('done','cancelled') OR t.done_at >= datetime('now', '-7 days')`;
  send(res, 200, db.prepare(`${TASK_SELECT} ${where} ORDER BY t.id DESC LIMIT 1000`).all().map(taskRow));
});

route('GET', '/api/tasks/:id', (req, res, { params }) => {
  const id = params.id;
  send(res, 200, {
    task: getTask(id),
    messages: db.prepare(`SELECT m.*, u.name user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.task_id = ? ORDER BY m.id`).all(id),
    attachments: db.prepare(`SELECT id, message_id, filename, mime, size, created_at FROM attachments WHERE task_id = ? ORDER BY id`).all(id),
    comments: db.prepare(`SELECT c.*, u.name user_name FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.id`).all(id),
    events: db.prepare(`SELECT e.*, u.name user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.task_id = ? ORDER BY e.id`).all(id),
  });
});

route('PATCH', '/api/tasks/:id', async (req, res, { user, params }) => {
  const t = getTask(params.id);
  const b = await readJson(req);
  const manager = user.role === 'manager';
  const set = {};

  if (b.status !== undefined && b.status !== t.status) {
    if (!STATUSES.includes(b.status)) fail(400, 'Неизвестный статус');
    if (!manager) {
      const own = t.assignee_id === user.id || (t.status === 'new' && b.status === 'accepted');
      if (!own || !EMPLOYEE_FLOW[t.status].includes(b.status)) fail(403, 'Этот переход доступен только руководителю');
    }
    set.status = b.status;
    if (b.status === 'accepted' && !t.assignee_id) set.assignee_id = user.id;
    if (b.status === 'new') set.assignee_id = null;
    if (b.status === 'accepted' && !t.accepted_at) set.accepted_at = now();
    if (b.status === 'done') set.done_at = now();
    if (t.status === 'done' && b.status !== 'done') set.done_at = null;
    logEvent(t.id, user.id, 'status', `${STATUS_RU[t.status]} → ${STATUS_RU[b.status]}`);
  }

  if (b.assignee_id !== undefined && b.assignee_id !== t.assignee_id) {
    if (!manager) fail(403, 'Назначать исполнителя может руководитель');
    const a = b.assignee_id === null ? null : db.prepare('SELECT id, name FROM users WHERE id = ? AND active = 1').get(b.assignee_id);
    if (b.assignee_id !== null && !a) fail(400, 'Сотрудник не найден');
    set.assignee_id = a?.id ?? null;
    if (a && t.status === 'new' && !set.status) { set.status = 'accepted'; set.accepted_at = now(); }
    logEvent(t.id, user.id, 'assign', a ? `Ответственный: ${a.name}` : 'Ответственный снят');
  }

  const canEdit = manager || t.assignee_id === user.id;
  for (const [field, max] of [['title', 200], ['summary', 5000], ['category', 100]]) {
    if (b[field] !== undefined) { if (!canEdit) fail(403, 'Нет доступа'); set[field] = str(b[field], max); }
  }
  if (b.priority !== undefined) {
    if (!canEdit || !['low', 'normal', 'high', 'urgent'].includes(b.priority)) fail(400, 'Неверный приоритет');
    set.priority = b.priority;
  }
  if (b.due_date !== undefined) {
    if (!canEdit) fail(403, 'Нет доступа');
    if (b.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(b.due_date)) fail(400, 'Неверная дата');
    set.due_date = b.due_date || null;
    logEvent(t.id, user.id, 'due', b.due_date ? `Срок: ${b.due_date}` : 'Срок снят');
  }
  if (b.checklist !== undefined) {
    if (!canEdit || !Array.isArray(b.checklist)) fail(400, 'Нет доступа');
    set.checklist = JSON.stringify(b.checklist.slice(0, 50).map(i => ({ text: str(i.text, 300), done: Boolean(i.done) })));
  }

  const keys = Object.keys(set);
  if (keys.length) {
    db.prepare(`UPDATE tasks SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map(k => set[k]), now(), t.id);
    changed(t.id);
    if (process.env.NOTIFY_CLIENT === '1' && t.client_phone && set.status === 'done') {
      notify(t.client_phone, t.id, `Заявка №${t.id} «${t.title}» выполнена. Спасибо, что работаете с Учет-365!`);
    }
  }
  send(res, 200, getTask(t.id));
});

route('POST', '/api/tasks/:id/comments', async (req, res, { user, params }) => {
  const t = getTask(params.id);
  const text = str((await readJson(req)).text, 5000);
  if (!text) fail(400, 'Пустой комментарий');
  db.prepare('INSERT INTO comments (task_id, user_id, text, created_at) VALUES (?,?,?,?)').run(t.id, user.id, text, now());
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now(), t.id);
  changed(t.id);
  send(res, 201, { ok: true });
});

route('POST', '/api/tasks/:id/files', async (req, res, { user, params }) => {
  const t = getTask(params.id);
  const ids = saveUploads((await readJson(req, 60e6)).files, { taskId: t.id, userId: user.id });
  logEvent(t.id, user.id, 'files', `Загружено файлов: ${ids.length}`);
  changed(t.id);
  send(res, 201, { ok: true });
});

route('POST', '/api/tasks/:id/reply', async (req, res, { user, params }) => {
  const t = getTask(params.id);
  if (!waEnabled()) fail(400, 'WhatsApp не подключён. Заполните GREEN_ID и GREEN_TOKEN в .env');
  const text = str((await readJson(req)).text, 4000);
  if (!text) fail(400, 'Пустое сообщение');
  if (!(await sendText(t.client_phone, text))) fail(502, 'WhatsApp не принял сообщение. Проверьте подключение номера.');
  db.prepare(`INSERT INTO messages (client_id, direction, text, task_id, user_id, created_at) VALUES (?,?,?,?,?,?)`).run(t.client_id, 'out', text, t.id, user.id, now());
  logEvent(t.id, user.id, 'reply', 'Сообщение клиенту');
  changed(t.id);
  send(res, 201, { ok: true });
});

// Заявка вручную (звонок, визит) или проверка без WhatsApp: идёт через тот же разбор ИИ.
route('POST', '/api/intake', async (req, res, { user }) => {
  const b = await readJson(req, 60e6);
  const phone = str(b.phone, 30).replace(/[^\d+]/g, '');
  if (phone.replace(/\D/g, '').length < 10) fail(400, 'Укажите телефон клиента');
  const text = str(b.text, 10000);
  if (!text && !b.files?.length) fail(400, 'Добавьте текст заявки или файл');
  const client = upsertClient(phone, str(b.name, 100));
  const m = db.prepare(`INSERT INTO messages (client_id, direction, text, user_id, created_at) VALUES (?,?,?,?,?)`).run(client.id, 'in', text, user.id, now());
  saveUploads(b.files, { messageId: Number(m.lastInsertRowid), userId: user.id });
  const taskId = await processClient(client.id, { source: 'manual', userId: user.id });
  send(res, 201, { id: taskId });
});

route('GET', '/api/files/:id', (req, res, { params }) => {
  const f = db.prepare('SELECT * FROM attachments WHERE id = ?').get(params.id);
  if (!f) fail(404, 'Файл не найден');
  const inline = /^image\/(png|jpeg|gif|webp)$|^application\/pdf$/.test(f.mime) && new URL(req.url, 'http://x').searchParams.has('view');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': f.mime,
    'Content-Length': f.size,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, max-age=3600',
  });
  fs.createReadStream(path.join(UPLOAD_DIR, f.stored)).pipe(res);
});

route('GET', '/api/clients', (req, res) => send(res, 200, db.prepare(`SELECT c.*,
  (SELECT COUNT(*) FROM tasks t WHERE t.client_id = c.id) tasks,
  (SELECT COUNT(*) FROM tasks t WHERE t.client_id = c.id AND t.status NOT IN ('done','cancelled')) open_tasks,
  (SELECT MAX(created_at) FROM messages m WHERE m.client_id = c.id) last_contact
  FROM clients c ORDER BY last_contact DESC`).all()));

route('PATCH', '/api/clients/:id', async (req, res, { user, params }) => {
  const b = await readJson(req);
  if (!db.prepare('SELECT id FROM clients WHERE id = ?').get(params.id)) fail(404, 'Клиент не найден');
  db.prepare('UPDATE clients SET name = ?, company = ?, notes = ? WHERE id = ?').run(str(b.name, 100), str(b.company, 200), str(b.notes, 2000), params.id);
  logEvent(null, user.id, 'client', `Изменён клиент #${params.id}`);
  send(res, 200, { ok: true });
});

route('GET', '/api/users', (req, res) => send(res, 200, db.prepare('SELECT id, name, login, role, active FROM users ORDER BY active DESC, name').all()));

route('POST', '/api/users', async (req, res, { user }) => {
  const b = await readJson(req);
  const login = str(b.login, 50).toLowerCase();
  if (!/^[a-z0-9._-]{3,50}$/.test(login)) fail(400, 'Логин: латиница, цифры, точка, дефис; от 3 символов');
  if (String(b.password ?? '').length < 8) fail(400, 'Пароль не короче 8 символов');
  if (!str(b.name, 100)) fail(400, 'Укажите имя');
  if (db.prepare('SELECT id FROM users WHERE login = ?').get(login)) fail(409, 'Такой логин уже есть');
  db.prepare('INSERT INTO users (name, login, pass, role, created_at) VALUES (?,?,?,?,?)')
    .run(str(b.name, 100), login, hashPassword(String(b.password)), b.role === 'manager' ? 'manager' : 'employee', now());
  logEvent(null, user.id, 'user_add', `Добавлен сотрудник ${login}`);
  send(res, 201, { ok: true });
}, { manager: true });

route('PATCH', '/api/users/:id', async (req, res, { user, params }) => {
  const b = await readJson(req);
  const id = Number(params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) fail(404, 'Сотрудник не найден');
  if (id === user.id && (b.active === false || b.role === 'employee')) fail(400, 'Нельзя отключить или понизить самого себя');
  if (b.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(b.name, 100) || target.name, id);
  if (b.role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role === 'manager' ? 'manager' : 'employee', id);
  if (b.active !== undefined) {
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
    if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  if (b.password !== undefined) {
    if (String(b.password).length < 8) fail(400, 'Пароль не короче 8 символов');
    db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(String(b.password)), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  logEvent(null, user.id, 'user_edit', `Изменён сотрудник ${target.login}`);
  send(res, 200, { ok: true });
}, { manager: true });

route('POST', '/api/me/password', async (req, res, { user }) => {
  const b = await readJson(req);
  const u = db.prepare('SELECT pass FROM users WHERE id = ?').get(user.id);
  if (!checkPassword(String(b.current ?? ''), u.pass)) fail(400, 'Текущий пароль неверный');
  if (String(b.password ?? '').length < 8) fail(400, 'Новый пароль не короче 8 символов');
  db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(String(b.password)), user.id);
  logEvent(null, user.id, 'password', 'Сменён свой пароль');
  send(res, 200, { ok: true });
});

route('GET', '/api/stats', (req, res) => send(res, 200, stats()), { manager: true });

route('GET', '/api/audit', (req, res) => send(res, 200, db.prepare(`SELECT e.*, u.name user_name, t.title task_title
  FROM events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN tasks t ON t.id = e.task_id
  ORDER BY e.id DESC LIMIT 300`).all()), { manager: true });

// ---------- вебхук WhatsApp ----------
route('GET', '/webhook/whatsapp', (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (q.get('hub.mode') === 'subscribe' && process.env.WA_VERIFY_TOKEN && q.get('hub.verify_token') === process.env.WA_VERIFY_TOKEN) {
    return send(res, 200, q.get('hub.challenge') ?? '');
  }
  send(res, 403, 'forbidden');
}, { public: true });

// Сохраняет входящие сообщения и ставит клиента в очередь на разбор ИИ.
async function acceptInbound(messages) {
  for (const m of messages) {
    if (db.prepare('SELECT 1 FROM messages WHERE wa_id = ?').get(m.waId)) continue; // повторная доставка
    const client = upsertClient('+' + m.from, m.name);
    const r = db.prepare(`INSERT INTO messages (wa_id, client_id, direction, text, created_at) VALUES (?,?,?,?,?)`).run(m.waId, client.id, 'in', m.text, now());
    if (m.media) {
      try {
        const { buf, mime } = await downloadMedia(m.media);
        saveFile(buf, m.media.filename, mime, { messageId: Number(r.lastInsertRowid) });
      } catch (e) { console.error('Не скачалось вложение:', e.message); }
    }
    queueClient(client.id);
  }
}

route('POST', '/webhook/whatsapp', async (req, res) => {
  const raw = await readBody(req, 2e6);
  if (!verifyMeta(raw, req.headers['x-hub-signature-256'])) return send(res, 401, 'bad signature');
  send(res, 200, 'ok'); // отвечаем сразу, разбираем после
  try { await acceptInbound(parseMeta(JSON.parse(raw))); } catch (e) { console.error('Вебхук Meta:', e.message); }
}, { public: true });

route('POST', '/webhook/green', async (req, res) => {
  if (!verifyGreen(req.headers.authorization)) return send(res, 401, 'unauthorized');
  const raw = await readBody(req, 2e6);
  send(res, 200, 'ok');
  try { await acceptInbound(parseGreen(JSON.parse(raw))); } catch (e) { console.error('Вебхук Green API:', e.message); }
}, { public: true });

// ---------- статика ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res) {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(PUBLIC, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, 'Не найдено');
  }
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------- сервер ----------
http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://x');
    const r = routes.find(r => r.method === req.method && r.re.test(pathname));
    if (!r) {
      if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveStatic(req, res);
      fail(404, 'Не найдено');
    }
    const user = r.public ? null : currentUser(req);
    if (!r.public && !user) fail(401, 'Войдите в систему');
    if (r.manager && user.role !== 'manager') fail(403, 'Только для руководителя');
    // Защита от CSRF: браузер не даст чужому сайту отправить этот заголовок без CORS.
    if (req.method !== 'GET' && pathname.startsWith('/api/') && req.headers['x-crm'] !== '1') fail(403, 'Запрос отклонён');
    await r.handler(req, res, { user, params: r.re.exec(pathname).groups ?? {} });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Ошибка сервера' });
  }
}).listen(PORT, () => {
  console.log(`Учет-365 CRM: http://localhost:${PORT}`);
  console.log(`ИИ: ${aiName() ?? 'нет ключа (задачи создаются без разбора)'}; WhatsApp: ${({ green: 'Green API', meta: 'Meta Cloud API' })[waProvider()] ?? 'не настроен'}`);
});
