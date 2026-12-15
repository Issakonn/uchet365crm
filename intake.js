// Приём заявок: сообщения клиента копятся короткое окно (клиент часто шлёт текст и файлы
// несколькими сообщениями), потом ИИ оформляет из них одну задачу.
import { EventEmitter } from 'node:events';
import { db, now, todayAlmaty, logEvent } from './db.js';
import { analyzeRequest } from './ai.js';
import { sendText } from './whatsapp.js';

export const bus = new EventEmitter();
const WINDOW_MS = Number(process.env.INTAKE_WINDOW_SEC || 60) * 1000;
const timers = new Map();

export function queueClient(clientId) {
  clearTimeout(timers.get(clientId));
  timers.set(clientId, setTimeout(() => {
    timers.delete(clientId);
    processClient(clientId).catch(e => console.error('Ошибка разбора заявки:', e));
  }, WINDOW_MS));
}

// Разбирает все необработанные входящие сообщения клиента в одну задачу.
export async function processClient(clientId, { source = 'whatsapp', userId = null } = {}) {
  const msgs = db.prepare(`SELECT * FROM messages WHERE client_id = ? AND direction = 'in' AND task_id IS NULL ORDER BY id`).all(clientId);
  if (!msgs.length) return null;
  const ids = msgs.map(m => m.id);
  const marks = ids.map(() => '?').join(',');
  const files = db.prepare(`SELECT * FROM attachments WHERE message_id IN (${marks})`).all(...ids);
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  const openTasks = db.prepare(`SELECT id, title FROM tasks WHERE client_id = ? AND status NOT IN ('done','cancelled') ORDER BY id DESC LIMIT 10`).all(clientId);
  const texts = msgs.map(m => m.text).filter(Boolean);

  const ai = await analyzeRequest({ texts, files, clientInfo: client, openTasks, today: todayAlmaty() });

  if (ai?.client_name && !client.name) db.prepare('UPDATE clients SET name = ? WHERE id = ?').run(ai.client_name, clientId);
  if (ai?.company && !client.company) db.prepare('UPDATE clients SET company = ? WHERE id = ?').run(ai.company, clientId);

  let taskId;
  const followup = ai?.followup_task_id && openTasks.find(t => t.id === ai.followup_task_id);
  if (followup) {
    taskId = followup.id;
    db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now(), taskId);
    logEvent(taskId, null, 'followup', `Клиент дописал: ${ai.summary}`);
  } else {
    const firstText = texts[0] || 'Файлы от клиента';
    const r = db.prepare(`INSERT INTO tasks (client_id, title, summary, category, priority, due_date, checklist, missing_info, source, ai_used, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      clientId,
      ai?.title || firstText.slice(0, 70),
      ai?.summary || texts.join('\n'),
      ai?.category || 'Другое',
      ai?.priority || 'normal',
      ai?.due_date || null,
      JSON.stringify((ai?.checklist ?? []).map(text => ({ text, done: false }))),
      JSON.stringify(ai?.missing_info ?? []),
      source,
      ai ? 1 : 0,
      now(), now(),
    );
    taskId = Number(r.lastInsertRowid);
    logEvent(taskId, userId, 'created', ai ? 'Оформлено ИИ' : 'Создано без ИИ');
    if (process.env.NOTIFY_CLIENT === '1' && source === 'whatsapp') {
      notify(client.phone, taskId, `Здравствуйте! Заявка №${taskId} зарегистрирована. Бухгалтер скоро возьмёт её в работу.`);
    }
  }

  db.prepare(`UPDATE messages SET task_id = ? WHERE id IN (${marks})`).run(taskId, ...ids);
  db.prepare(`UPDATE attachments SET task_id = ? WHERE message_id IN (${marks})`).run(taskId, ...ids);
  bus.emit('change', { taskId });
  return taskId;
}

export function notify(phone, taskId, text) {
  sendText(phone, text).then(ok => {
    if (!ok) return;
    const c = db.prepare('SELECT id FROM clients WHERE phone = ?').get(phone);
    db.prepare(`INSERT INTO messages (client_id, direction, text, task_id, created_at) VALUES (?,?,?,?,?)`)
      .run(c.id, 'out', text, taskId, now());
  }).catch(e => console.error(e));
}

// После перезапуска сервера дособрать то, что не успели разобрать.
export function recoverPending() {
  for (const { client_id } of db.prepare(`SELECT DISTINCT client_id FROM messages WHERE direction='in' AND task_id IS NULL`).all()) {
    queueClient(client_id);
  }
}
