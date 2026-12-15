import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'crm.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, login TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager','employee')), active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id), title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Другое',
  priority TEXT NOT NULL DEFAULT 'normal', due_date TEXT, status TEXT NOT NULL DEFAULT 'new',
  assignee_id INTEGER REFERENCES users(id), checklist TEXT NOT NULL DEFAULT '[]',
  missing_info TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT 'whatsapp',
  ai_used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  accepted_at TEXT, done_at TEXT);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, wa_id TEXT UNIQUE, client_id INTEGER NOT NULL REFERENCES clients(id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')), text TEXT NOT NULL DEFAULT '',
  task_id INTEGER REFERENCES tasks(id), user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, task_id INTEGER REFERENCES tasks(id), message_id INTEGER REFERENCES messages(id),
  filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, stored TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id), user_id INTEGER REFERENCES users(id),
  text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, task_id INTEGER, user_id INTEGER, action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id);
CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
`);

export const now = () => new Date().toISOString();
export const todayAlmaty = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());

export function logEvent(taskId, userId, action, detail = '') {
  db.prepare('INSERT INTO events (task_id, user_id, action, detail, created_at) VALUES (?,?,?,?,?)')
    .run(taskId ?? null, userId ?? null, action, detail, now());
}

// scrypt: стойкий к перебору хеш паролей из стандартной библиотеки Node
const SCRYPT = { N: 16384, r: 8, p: 1 };
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function checkPassword(pw, stored) {
  const [, salt, hash] = stored.split('$');
  const calc = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64, SCRYPT);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}

export function ensureAdmin() {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) return;
  const login = process.env.ADMIN_LOGIN || 'admin';
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users (name, login, pass, role, created_at) VALUES (?,?,?,?,?)')
    .run('Руководитель', login, hashPassword(password), 'manager', now());
  const file = path.join(DATA_DIR, 'FIRST_LOGIN.txt');
  fs.writeFileSync(file, `Логин: ${login}\nПароль: ${password}\nСмените пароль и удалите этот файл.\n`);
  console.log(`\nСоздан руководитель. Логин: ${login}  Пароль: ${password}\n(записано в ${file})\n`);
}

export function upsertClient(phone, name = '') {
  phone = String(phone).replace(/[^\d+]/g, '');
  let c = db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);
  if (!c) {
    db.prepare('INSERT INTO clients (phone, name, created_at) VALUES (?,?,?)').run(phone, name, now());
    c = db.prepare('SELECT * FROM clients WHERE phone = ?').get(phone);
  } else if (!c.name && name) {
    db.prepare('UPDATE clients SET name = ? WHERE id = ?').run(name, c.id);
    c.name = name;
  }
  return c;
}

const MAX_FILE = 20 * 1024 * 1024;
export function saveFile(buf, filename, mime, { messageId = null, taskId = null, userId = null } = {}) {
  if (buf.length > MAX_FILE) throw new Error('Файл больше 20 МБ');
  const stored = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
  const safeName = String(filename || 'file').replace(/[\\/\0\r\n"]/g, '_').slice(0, 150);
  const r = db.prepare(`INSERT INTO attachments (task_id, message_id, filename, mime, size, stored, user_id, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(taskId, messageId, safeName, mime || 'application/octet-stream', buf.length, stored, userId, now());
  return Number(r.lastInsertRowid);
}
