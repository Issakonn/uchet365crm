// Учет-365 CRM: одностраничный интерфейс без сборки.
// Весь пользовательский текст выводится через textContent (функция h), поэтому HTML из заявок не исполняется.

const BOARD = ['new', 'accepted', 'in_progress', 'waiting', 'review', 'done'];
const PRIORITY = { low: 'Низкий', normal: 'Обычный', high: 'Высокий', urgent: 'Срочно' };
const ICON = {
  board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/></svg>',
  dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/></svg>',
  clients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.5.8 2.6 2.6 3 5.2"/></svg>',
  team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6a2 2 0 0 1 2-2zM9 9h6M9 13h4"/></svg>',
  clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4L15 7"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h16v11H9l-5 4z"/></svg>',
};

const state = { me: null, meta: null, tasks: [], users: [], view: 'board', filter: { q: '', mine: false }, openTask: null };

// ---------- утилиты ----------
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // через CSSOM: CSP запрещает inline-атрибут style
    else if (k === 'html') el.innerHTML = v; // только для своих констант-иконок
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const icon = name => h('span', { html: ICON[name], style: 'display:contents' });

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, {
    method,
    headers: { 'X-CRM': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (r.status === 401 && path !== '/api/login') { renderLogin(); throw new Error('Сессия закончилась'); }
  if (!r.ok) throw new Error(data?.error || `Ошибка ${r.status}`);
  return data;
}

let toastTimer;
function toast(text, err = false) {
  const t = $('#toast');
  t.textContent = text; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), 3200);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

const initials = n => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const AV_COLORS = ['#004a73', '#2c6e8f', '#4f63c9', '#23948b', '#8e5db8', '#a8662a', '#3b8f55'];
const avatar = (name, id, cls = '') => name
  ? h('span', { class: 'avatar ' + cls, style: `background:${AV_COLORS[(id ?? 0) % AV_COLORS.length]}`, title: name }, initials(name))
  : h('span', { class: 'avatar unassigned ' + cls, title: 'Без ответственного' }, '?');

function ago(iso) {
  const m = Math.max(0, (Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'сейчас';
  if (m < 60) return `${Math.floor(m)} мин`;
  if (m < 1440) return `${Math.floor(m / 60)} ч`;
  return `${Math.floor(m / 1440)} дн`;
}
const dt = iso => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const dateRu = d => new Date(d + 'T00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
const size = b => b > 1e6 ? (b / 1e6).toFixed(1) + ' МБ' : Math.ceil(b / 1e3) + ' КБ';

function dueChip(t) {
  if (!t.due_date) return null;
  const open = !['done', 'cancelled'].includes(t.status);
  const days = Math.round((new Date(t.due_date) - new Date(state.meta.today)) / 86400e3);
  const cls = open && days < 0 ? 'late' : open && days <= 1 ? 'soon' : '';
  const label = days === 0 ? 'сегодня' : days === 1 ? 'завтра' : dateRu(t.due_date);
  return h('span', { class: 'chip ' + cls, title: 'Срок' }, (cls === 'late' ? 'просрочено: ' : 'до ') + label);
}

function readFiles(fileList) {
  return Promise.all([...fileList].map(f => new Promise((res, rej) => {
    if (f.size > 20e6) return rej(new Error(`${f.name}: больше 20 МБ`));
    const r = new FileReader();
    r.onload = () => res({ name: f.name, mime: f.type || 'application/octet-stream', data: r.result.split(',')[1] });
    r.onerror = rej;
    r.readAsDataURL(f);
  })));
}

// ---------- вход ----------
function renderLogin() {
  state.me = null;
  const err = h('div', { class: 'error-text' });
  const form = h('form', {
    onsubmit: guard(async e => {
      e.preventDefault();
      err.textContent = '';
      const fd = new FormData(form);
      try {
        await api('/api/login', { method: 'POST', body: { login: fd.get('login'), password: fd.get('password') } });
        start();
      } catch (ex) { err.textContent = ex.message; }
    }),
  },
  h('img', { src: '/logo-full.png', alt: 'Учет-365' }),
  h('p', {}, 'Рабочее место бухгалтерии'),
  h('label', { class: 'field' }, h('span', {}, 'Логин'), h('input', { class: 'input', name: 'login', autocomplete: 'username', required: true, autofocus: true })),
  h('label', { class: 'field' }, h('span', {}, 'Пароль'), h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
  err,
  h('button', { class: 'btn primary', type: 'submit' }, 'Войти'));
  $('#app').replaceChildren(h('div', { class: 'login' }, form));
}

// ---------- запуск ----------
async function start() {
  state.meta = await api('/api/me');
  state.me = state.meta.user;
  await Promise.all([loadTasks(), loadUsers()]);
  route();
  connectStream();
}
async function loadTasks() { state.tasks = await api('/api/tasks'); }
async function loadUsers() { state.users = await api('/api/users'); }

let stream;
function connectStream() {
  stream?.close();
  stream = new EventSource('/api/stream');
  let t;
  stream.onmessage = () => { clearTimeout(t); t = setTimeout(refresh, 300); };
}
async function refresh() {
  if (!state.me) return;
  await loadTasks();
  if (state.view === 'board') renderBoardColumns();
  if (state.view === 'dashboard') renderView();
  if (state.openTask) openTask(state.openTask, { keepScroll: true });
  updateNavCount();
}

window.addEventListener('hashchange', route);
function route() {
  if (!state.me) return;
  const [, view = 'board', id] = location.hash.split('/');
  const managerOnly = ['dashboard', 'team', 'audit'];
  state.view = managerOnly.includes(view) && state.me.role !== 'manager' ? 'board' : view;
  if (view === 'task' && id) { state.view = 'board'; renderShell(); openTask(Number(id)); return; }
  closeDrawer(false);
  renderShell();
}

// ---------- каркас ----------
function renderShell() {
  const isMgr = state.me.role === 'manager';
  const links = [
    ['board', 'Доска', 'board'],
    isMgr && ['dashboard', 'Сводка', 'dash'],
    ['clients', 'Клиенты', 'clients'],
    isMgr && ['team', 'Команда', 'team'],
    isMgr && ['audit', 'Журнал', 'log'],
  ].filter(Boolean);
  const nav = h('nav', { class: 'nav', 'aria-label': 'Разделы' }, links.map(([v, label, ic]) =>
    h('a', { href: `#/${v}`, class: state.view === v ? 'active' : '', 'aria-current': state.view === v ? 'page' : null },
      icon(ic), label, v === 'board' ? h('span', { class: 'count', id: 'nav-count', hidden: true }) : null)));

  const integr = state.meta.integrations;
  const side = h('aside', { class: 'sidebar' },
    h('a', { class: 'brand', href: '#/board' }, h('img', { src: '/mark.png', alt: '' }), h('b', {}, 'Учет-365')),
    nav,
    h('div', { class: 'side-foot' },
      h('div', { class: 'integr' },
        h('div', {}, h('i', { class: integr.whatsapp ? 'on' : '' }), integr.whatsapp ? 'WhatsApp подключён' : 'WhatsApp не подключён'),
        h('div', {}, h('i', { class: integr.ai ? 'on' : '' }), integr.ai ? `ИИ-разбор: ${integr.ai}` : 'ИИ-разбор выключен')),
      h('div', { class: 'me' }, avatar(state.me.name, state.me.id, 'lg'),
        h('div', {}, h('b', {}, state.me.name), h('small', {}, state.me.role === 'manager' ? 'Руководитель' : 'Бухгалтер'))),
      h('div', { style: 'display:flex;gap:4px' },
        h('button', { class: 'btn ghost small', onclick: passwordModal }, 'Сменить пароль'),
        h('button', { class: 'btn ghost small', onclick: guard(async () => { await api('/api/logout', { method: 'POST' }); stream?.close(); renderLogin(); }) }, 'Выйти'))));

  const main = h('main', { class: 'main', id: 'main' });
  $('#app').replaceChildren(h('div', { class: 'shell' }, side, main));
  renderView();
  updateNavCount();
}

function updateNavCount() {
  const el = $('#nav-count');
  if (!el) return;
  const n = state.tasks.filter(t => t.status === 'new').length;
  el.hidden = !n; el.textContent = n;
}

function topbar(title, ...right) {
  return h('header', { class: 'topbar' }, h('h1', {}, title), ...right);
}

function renderView() {
  const main = $('#main');
  const views = { board: viewBoard, dashboard: viewDashboard, clients: viewClients, team: viewTeam, audit: viewAudit };
  main.replaceChildren(h('div', { class: 'empty' }, 'Загрузка…'));
  Promise.resolve((views[state.view] ?? viewBoard)()).then(nodes => { main.replaceChildren(...[nodes].flat()); renderBoardColumns(); })
    .catch(e => main.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Не удалось загрузить'), e.message)));
}

// ---------- доска ----------
function viewBoard() {
  const f = state.filter;
  const search = h('input', {
    class: 'input search', type: 'search', placeholder: 'Поиск: клиент, телефон, номер', value: f.q,
    oninput: e => { f.q = e.target.value; renderBoardColumns(); },
  });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Чьи задачи' },
    h('button', { class: f.mine ? '' : 'on', onclick: () => { f.mine = false; renderView(); } }, 'Все'),
    h('button', { class: f.mine ? 'on' : '', onclick: () => { f.mine = true; renderView(); } }, 'Мои'));
  return [
    topbar('Доска заявок', search, seg, h('button', { class: 'btn primary', onclick: intakeModal }, 'Новая заявка')),
    h('div', { class: 'board', id: 'board' }),
  ];
}

function filteredTasks() {
  const { q, mine } = state.filter;
  const needle = q.trim().toLowerCase();
  return state.tasks.filter(t =>
    (!mine || t.assignee_id === state.me.id || t.status === 'new') &&
    (!needle || [t.id, t.title, t.client_name, t.client_phone, t.client_company, t.category].join(' ').toLowerCase().includes(needle)));
}

function renderBoardColumns() {
  const board = $('#board');
  if (!board) return;
  const tasks = filteredTasks();
  const prioRank = { urgent: 0, high: 1, normal: 2, low: 3 };
  board.replaceChildren(...BOARD.map(status => {
    const list = tasks.filter(t => t.status === status)
      .sort((a, b) => status === 'done' ? b.done_at?.localeCompare(a.done_at) : prioRank[a.priority] - prioRank[b.priority] || a.id - b.id);
    const col = h('section', { class: 'col', 'data-status': status, 'aria-label': state.meta.statuses[status] },
      h('div', { class: 'col-head' }, h('span', { class: 'dot', style: `background:var(--s-${status})` }),
        state.meta.statuses[status], status === 'done' ? h('small', { class: 'muted', style: 'font-weight:400' }, 'за 7 дней') : null,
        h('span', { class: 'n' }, list.length)),
      h('div', { class: 'col-list' }, list.length ? list.map(card) : h('div', { class: 'col-empty' }, status === 'new' ? 'Новых заявок нет' : 'Пусто')));
    col.addEventListener('dragover', e => { e.preventDefault(); col.classList.add('drop'); });
    col.addEventListener('dragleave', () => col.classList.remove('drop'));
    col.addEventListener('drop', guard(async e => {
      e.preventDefault(); col.classList.remove('drop');
      const id = Number(e.dataTransfer.getData('text/plain'));
      const t = state.tasks.find(x => x.id === id);
      if (t && t.status !== status) await setStatus(t, status);
    }));
    return col;
  }));
}

function card(t) {
  const el = h('button', {
    class: `card ${t.priority}`, draggable: 'true', type: 'button',
    onclick: () => (location.hash = `#/task/${t.id}`),
    ondragstart: e => { e.dataTransfer.setData('text/plain', t.id); el.classList.add('dragging'); },
    ondragend: () => el.classList.remove('dragging'),
  },
  h('div', { class: 'card-top' }, h('span', { class: 'num' }, '№' + t.id), h('span', { class: 'cat' }, t.category),
    h('span', { class: 'age', title: 'Создана ' + dt(t.created_at) }, ago(t.created_at))),
  h('h3', {}, t.title),
  h('div', { class: 'client' }, [t.client_name || t.client_phone, t.client_company].filter(Boolean).join(', ')),
  h('div', { class: 'card-foot' },
    dueChip(t),
    t.priority === 'urgent' ? h('span', { class: 'chip late' }, 'Срочно') : null,
    t.files ? h('span', { class: 'meta-ic', title: 'Файлы' }, icon('clip'), t.files) : null,
    t.comments ? h('span', { class: 'meta-ic', title: 'Комментарии' }, icon('chat'), t.comments) : null,
    avatar(t.assignee_name, t.assignee_id)));
  return el;
}

async function setStatus(t, status) {
  if (state.me.role !== 'manager') {
    const allowed = state.meta.employeeFlow[t.status] ?? [];
    const own = t.assignee_id === state.me.id || (t.status === 'new' && status === 'accepted');
    if (!own || !allowed.includes(status)) throw new Error('Этот переход доступен только руководителю');
  }
  await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: { status } });
  toast(`№${t.id}: ${state.meta.statuses[status]}`);
  await refresh();
}

// ---------- карточка задачи ----------
function closeDrawer(updateHash = true) {
  state.openTask = null;
  document.querySelectorAll('.overlay, .drawer').forEach(e => e.remove());
  if (updateHash && location.hash.startsWith('#/task/')) history.replaceState(null, '', '#/board');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('.modal')) closeModal(); else if (state.openTask) closeDrawer(); } });

async function openTask(id, { keepScroll = false } = {}) {
  let data;
  try { data = await api(`/api/tasks/${id}`); } catch (e) { toast(e.message, true); closeDrawer(); return; }
  if (keepScroll && state.openTask !== id) return;
  state.openTask = id;
  const scroll = [$('.client-side')?.scrollTop, $('.task-side')?.scrollTop];
  const active = document.activeElement;
  if (keepScroll && active && $('.drawer')?.contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) return; // не мешаем печатать
  document.querySelectorAll('.overlay, .drawer').forEach(e => e.remove());
  const overlay = h('div', { class: 'overlay' + (keepScroll ? '' : ' anim'), onclick: () => closeDrawer() });
  const drawer = renderDrawer(data);
  document.body.append(overlay, drawer);
  if (keepScroll) { $('.client-side').scrollTop = scroll[0] ?? 0; $('.task-side').scrollTop = scroll[1] ?? 0; }
  else { drawer.classList.add('anim'); drawer.querySelector('.close-x').focus(); }
}

function statusActions(t) {
  const isMgr = state.me.role === 'manager';
  const own = t.assignee_id === state.me.id;
  const flow = state.meta.employeeFlow[t.status] ?? [];
  const can = to => isMgr || ((own || (t.status === 'new' && to === 'accepted')) && flow.includes(to));
  const labels = {
    new: [['accepted', 'Взять себе', true]],
    accepted: [['in_progress', 'Начать работу', true], ['new', 'Вернуть в новые']],
    in_progress: [['done', 'Готово', true], ['review', 'На проверку'], ['waiting', 'Ждём клиента']],
    waiting: [['in_progress', 'Клиент ответил', true]],
    review: [['done', 'Принять работу', true], ['in_progress', 'Вернуть в работу']],
    done: [['in_progress', 'Открыть заново']],
    cancelled: [['new', 'Восстановить']],
  }[t.status];
  const btns = labels.filter(([to]) => can(to)).map(([to, label, primary]) =>
    h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: guard(() => setStatus(t, to)) }, label));
  if (isMgr && !['done', 'cancelled'].includes(t.status)) {
    btns.push(h('button', { class: 'btn ghost danger', onclick: guard(async () => { if (confirm(`Отменить заявку №${t.id}?`)) await setStatus(t, 'cancelled'); }) }, 'Отменить'));
  }
  return btns;
}

function renderDrawer({ task: t, messages, attachments, comments, events }) {
  const isMgr = state.me.role === 'manager';
  const canEdit = isMgr || t.assignee_id === state.me.id;
  const patch = guard(async body => { await api(`/api/tasks/${t.id}`, { method: 'PATCH', body }); await refresh(); });

  // --- шапка
  const title = h('input', {
    class: 'drawer-title', value: t.title, disabled: !canEdit, 'aria-label': 'Название задачи',
    onchange: e => patch({ title: e.target.value }),
  });
  const head = h('div', { class: 'drawer-head' },
    h('div', { class: 'dh-row' },
      h('span', { class: 'num' }, '№' + t.id),
      h('span', { class: 'status-pill', style: `background:var(--s-${t.status})` }, state.meta.statuses[t.status]),
      t.ai_used ? h('span', { class: 'ai-tag', title: 'Заявку оформил ИИ по сообщению клиента' }, 'оформлено ИИ') : null,
      h('span', { class: 'muted', style: 'font-size:13px' }, 'создана ' + dt(t.created_at)),
      h('button', { class: 'btn ghost small close-x', onclick: () => closeDrawer(), 'aria-label': 'Закрыть' }, 'Закрыть')),
    title,
    h('div', { class: 'actions' }, statusActions(t)));

  // --- левая колонка: что прислал клиент
  const byMsg = id => attachments.filter(a => a.message_id === id);
  const fileLink = a => {
    const img = /^image\/(png|jpeg|gif|webp)$/.test(a.mime);
    const ext = (a.filename.split('.').pop() || '').slice(0, 4).toUpperCase();
    return h('a', { class: 'file', href: `/api/files/${a.id}${img || a.mime === 'application/pdf' ? '?view' : ''}`, target: '_blank', rel: 'noopener' },
      img ? h('img', { class: 'thumb', src: `/api/files/${a.id}?view`, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }, ext || 'FILE'),
      h('span', {}, a.filename), h('small', {}, size(a.size)));
  };
  const loose = attachments.filter(a => !a.message_id);
  const replyBox = h('textarea', { class: 'input', placeholder: 'Ответ клиенту в WhatsApp' });
  const clientSide = h('aside', { class: 'client-side', 'aria-label': 'Переписка с клиентом' },
    h('div', { class: 'who' },
      h('b', {}, t.client_name || 'Клиент без имени'),
      t.client_company ? h('span', {}, t.client_company) : null,
      h('a', { href: `https://wa.me/${(t.client_phone || '').replace(/\D/g, '')}`, target: '_blank', rel: 'noopener' }, t.client_phone)),
    h('h3', { class: 'side-h' }, 'Сообщения клиента'),
    h('div', { class: 'bubbles' }, messages.length ? messages.map(m => h('div', { class: 'bubble' + (m.direction === 'out' ? ' out' : '') },
      m.text || h('span', { class: 'muted' }, 'без текста'),
      byMsg(m.id).length ? h('div', { class: 'files', style: 'margin-top:8px' }, byMsg(m.id).map(fileLink)) : null,
      h('time', {}, (m.direction === 'out' ? (m.user_name || 'Учет-365') + ', ' : '') + dt(m.created_at)))) : h('p', { class: 'muted' }, 'Сообщений нет')),
    loose.length ? [h('h3', { class: 'side-h' }, 'Файлы бухгалтеров'), h('div', { class: 'files' }, loose.map(fileLink))] : null,
    state.meta.integrations.whatsapp ? h('div', { class: 'reply' }, replyBox,
      h('button', { class: 'btn', onclick: guard(async () => {
        if (!replyBox.value.trim()) return;
        await api(`/api/tasks/${t.id}/reply`, { method: 'POST', body: { text: replyBox.value } });
        replyBox.value = ''; toast('Отправлено в WhatsApp'); await refresh();
      }) }, 'Отправить клиенту')) : null);

  // --- правая колонка: задача
  const sel = (value, options, onchange, disabled, label) => h('label', { class: 'field' }, h('span', {}, label),
    h('select', { class: 'input', disabled, onchange: e => onchange(e.target.value) },
      options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l))));
  const people = state.users.filter(u => u.active || u.id === t.assignee_id);
  const props = h('div', { class: 'props' },
    sel(t.assignee_id ?? '', [['', 'Не назначен'], ...people.map(u => [u.id, u.name])], v => patch({ assignee_id: v ? Number(v) : null }), !isMgr, 'Ответственный'),
    h('label', { class: 'field' }, h('span', {}, 'Срок'), h('input', { class: 'input', type: 'date', value: t.due_date ?? '', disabled: !canEdit, onchange: e => patch({ due_date: e.target.value }) })),
    sel(t.priority, Object.entries(PRIORITY), v => patch({ priority: v }), !canEdit, 'Приоритет'),
    sel(t.category, state.meta.categories.map(c => [c, c]), v => patch({ category: v }), !canEdit, 'Категория'));

  const summary = h('textarea', { class: 'summary', disabled: !canEdit, rows: 3, 'aria-label': 'Описание', onchange: e => patch({ summary: e.target.value }) });
  summary.value = t.summary;

  const checklist = t.checklist;
  const newItem = h('input', { class: 'input', placeholder: 'Добавить шаг' });
  const addItem = () => { if (newItem.value.trim()) patch({ checklist: [...checklist, { text: newItem.value.trim(), done: false }] }); };
  newItem.addEventListener('keydown', e => { if (e.key === 'Enter') addItem(); });
  const doneCount = checklist.filter(i => i.done).length;

  const commentBox = h('textarea', { class: 'input', placeholder: 'Комментарий для коллег', style: 'min-height:64px' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: guard(async e => {
    const files = await readFiles(e.target.files);
    await api(`/api/tasks/${t.id}/files`, { method: 'POST', body: { files } });
    toast('Файлы загружены'); await refresh();
  }) });

  const EVENT_LABEL = { created: 'создана', status: 'статус', assign: 'назначение', due: 'срок', files: 'файлы', reply: 'ответ клиенту', followup: 'клиент дописал' };
  const taskSide = h('section', { class: 'task-side' },
    props,
    h('div', { class: 'block' }, h('h4', {}, 'Что нужно сделать'), summary),
    t.missing_info.length ? h('div', { class: 'block' }, h('h4', {}, 'Запросить у клиента'),
      h('ul', { class: 'missing' }, t.missing_info.map(m => h('li', {}, m)))) : null,
    h('div', { class: 'block' },
      h('h4', {}, 'Шаги', checklist.length ? h('span', { class: 'muted', style: 'font-weight:400;font-size:13px' }, `${doneCount} из ${checklist.length}`) : null),
      h('div', { class: 'checklist' }, checklist.map((item, i) => h('label', { class: 'check' + (item.done ? ' done' : '') },
        h('input', { type: 'checkbox', checked: item.done, disabled: !canEdit, onchange: e => patch({ checklist: checklist.map((x, j) => j === i ? { ...x, done: e.target.checked } : x) }) }),
        h('span', {}, item.text)))),
      canEdit ? h('div', { class: 'add-row' }, newItem, h('button', { class: 'btn small', onclick: addItem }, 'Добавить')) : null),
    h('div', { class: 'block' }, h('h4', {}, 'Обсуждение'),
      h('div', { class: 'thread' },
        comments.map(c => h('div', { class: 'comment' }, avatar(c.user_name, c.user_id),
          h('div', {}, h('b', {}, c.user_name), ' ', h('small', {}, dt(c.created_at)), h('p', {}, c.text)))),
        commentBox,
        h('div', { class: 'actions' },
          h('button', { class: 'btn', onclick: guard(async () => {
            if (!commentBox.value.trim()) return;
            await api(`/api/tasks/${t.id}/comments`, { method: 'POST', body: { text: commentBox.value } });
            commentBox.value = ''; await refresh();
          }) }, 'Написать'),
          h('button', { class: 'btn ghost', onclick: () => fileInput.click() }, icon('clip'), 'Прикрепить файл'), fileInput))),
    h('details', { class: 'block' }, h('summary', {}, 'История изменений'),
      h('div', { class: 'history', style: 'margin-top:10px' }, events.map(e => h('div', { class: 'event' },
        h('small', { style: 'flex:none;width:110px' }, dt(e.created_at)),
        h('div', {}, h('span', {}, e.user_name || 'Система'), ': ', EVENT_LABEL[e.action] ?? e.action, e.detail ? ` — ${e.detail}` : ''))))));

  return h('div', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Заявка №${t.id}` },
    head, h('div', { class: 'drawer-body' }, clientSide, taskSide));
}

// ---------- модальные окна ----------
function closeModal() { document.querySelectorAll('.modal, .modal-bg').forEach(e => e.remove()); }
function modal(...content) {
  closeModal();
  const bg = h('div', { class: 'overlay modal-bg', style: 'z-index:29', onclick: closeModal });
  const m = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, ...content);
  document.body.append(bg, m);
  m.querySelector('input, textarea, select')?.focus();
  return m;
}

function intakeModal() {
  let files = [];
  const picked = h('div', { class: 'picked' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: guard(async e => { files = [...files, ...(await readFiles(e.target.files))]; showPicked(); }) });
  const showPicked = () => picked.replaceChildren(...files.map(f => h('span', { class: 'chip' }, f.name)));
  const drop = h('div', { class: 'dropzone', tabindex: 0, role: 'button', onclick: () => fileInput.click(), onkeydown: e => e.key === 'Enter' && fileInput.click(),
    ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: guard(async e => { e.preventDefault(); drop.classList.remove('over'); files = [...files, ...(await readFiles(e.dataTransfer.files))]; showPicked(); }) },
  'Перетащите файлы или нажмите, чтобы выбрать');
  const err = h('div', { class: 'error-text' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, state.meta.integrations.ai ? 'Оформить через ИИ' : 'Создать заявку');
  const form = h('form', { style: 'display:contents', onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    const fd = new FormData(form);
    submit.disabled = true; submit.textContent = state.meta.integrations.ai ? 'ИИ оформляет…' : 'Создаю…';
    try {
      const { id } = await api('/api/intake', { method: 'POST', body: { phone: fd.get('phone'), name: fd.get('name'), text: fd.get('text'), files } });
      closeModal(); toast(`Заявка №${id} создана`); await refresh(); location.hash = `#/task/${id}`;
    } catch (ex) { err.textContent = ex.message; submit.disabled = false; submit.textContent = 'Повторить'; }
  } },
  h('h2', {}, 'Новая заявка'),
  h('p', { class: 'hint' }, 'Для заявок по телефону или лично. Заявки из WhatsApp появляются на доске сами.'),
  h('div', { class: 'grid2' },
    h('label', { class: 'field' }, h('span', {}, 'Телефон клиента'), h('input', { class: 'input', name: 'phone', type: 'tel', placeholder: '+7 701 123 45 67', required: true })),
    h('label', { class: 'field' }, h('span', {}, 'Имя или компания'), h('input', { class: 'input', name: 'name' }))),
  h('label', { class: 'field' }, h('span', {}, 'Что просит клиент'), h('textarea', { class: 'input', name: 'text', placeholder: 'Например: нужно сдать 910 за второе полугодие, документы пришлю завтра' })),
  drop, fileInput, picked, err,
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Отмена'), submit));
  modal(form);
}

function passwordModal() {
  const err = h('div', { class: 'error-text' });
  const form = h('form', { style: 'display:contents', onsubmit: async e => {
    e.preventDefault();
    const fd = new FormData(form);
    if (fd.get('password') !== fd.get('repeat')) { err.textContent = 'Пароли не совпадают'; return; }
    try { await api('/api/me/password', { method: 'POST', body: { current: fd.get('current'), password: fd.get('password') } }); closeModal(); toast('Пароль сменён'); }
    catch (ex) { err.textContent = ex.message; }
  } },
  h('h2', {}, 'Смена пароля'),
  h('label', { class: 'field' }, h('span', {}, 'Текущий пароль'), h('input', { class: 'input', type: 'password', name: 'current', autocomplete: 'current-password', required: true })),
  h('label', { class: 'field' }, h('span', {}, 'Новый пароль, от 8 символов'), h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'new-password', minlength: 8, required: true })),
  h('label', { class: 'field' }, h('span', {}, 'Повторите новый пароль'), h('input', { class: 'input', type: 'password', name: 'repeat', autocomplete: 'new-password', required: true })),
  err,
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Отмена'), h('button', { class: 'btn primary' }, 'Сменить пароль')));
  modal(form);
}

// ---------- сводка руководителя ----------
async function viewDashboard() {
  const s = await api('/api/stats');
  const fmtMin = m => m == null ? '—' : m < 60 ? `${Math.round(m)} мин` : `${(m / 60).toFixed(1).replace('.0', '')} ч`;
  const fmtH = hrs => hrs == null ? '—' : hrs < 24 ? `${hrs.toFixed(1).replace('.0', '')} ч` : `${(hrs / 24).toFixed(1).replace('.0', '')} дн`;

  const tiles = h('div', { class: 'tiles' },
    h('a', { class: 'tile', href: '#/board' }, h('b', {}, s.open), h('span', {}, 'Открытых заявок')),
    h('div', { class: 'tile' + (s.unassigned ? ' alert' : '') }, h('b', {}, s.unassigned), h('span', {}, 'Ждут бухгалтера'),
      s.unassigned ? h('small', {}, 'самая старая ' + fmtMin(s.oldestNewMin)) : null),
    h('div', { class: 'tile' + (s.overdue ? ' alert' : '') }, h('b', {}, s.overdue), h('span', {}, 'Просрочено')),
    h('div', { class: 'tile' }, h('b', {}, s.done7), h('span', {}, 'Выполнено за 7 дней')));

  // столбики по дням
  const W = 640, H = 200, padL = 28, padB = 22;
  const max = Math.max(4, ...s.days.map(d => d.count));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const bw = (W - padL) / s.days.length;
  const svgNS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs, text) => { const e = document.createElementNS(svgNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Новые заявки по дням за 14 дней' });
  for (let i = 0; i <= 4; i++) {
    const y = H - padB - (H - padB - 8) * (i / 4);
    svg.append(sv('line', { class: 'gridline', x1: padL, x2: W, y1: y, y2: y }), sv('text', { class: 'axis', x: padL - 8, y: y + 4, 'text-anchor': 'end' }, step * i));
  }
  const chartBox = h('div', { class: 'chart' });
  const tip = h('div', { class: 'tip', hidden: true });
  s.days.forEach((d, i) => {
    const bh = (H - padB - 8) * (d.count / top);
    const x = padL + i * bw;
    const g = sv('g', {});
    const hit = sv('rect', { class: 'hit', x, y: 0, width: bw, height: H - padB });
    const bar = sv('path', { class: 'bar', d: bh ? roundTopBar(x + bw * 0.22, H - padB - bh, bw * 0.56, bh, 4) : '' });
    g.append(hit, bar);
    if (i % 2 === 1 || i === s.days.length - 1) g.append(sv('text', { class: 'axis', x: x + bw / 2, y: H - 6, 'text-anchor': 'middle' }, dateRu(d.date)));
    hit.addEventListener('mouseenter', () => {
      g.classList.add('hov'); tip.hidden = false;
      tip.textContent = `${dateRu(d.date)}: ${d.count} ${plural(d.count, 'заявка', 'заявки', 'заявок')}`;
      const r = svg.getBoundingClientRect(), box = chartBox.getBoundingClientRect();
      tip.style.left = (r.left - box.left + (x + bw / 2) / W * r.width) + 'px';
      tip.style.top = (r.top - box.top + (H - padB - bh) / H * r.height) + 'px';
    });
    hit.addEventListener('mouseleave', () => { g.classList.remove('hov'); tip.hidden = true; });
    svg.append(g);
  });
  chartBox.append(svg, tip);
  const total14 = s.days.reduce((a, d) => a + d.count, 0);

  const catMax = Math.max(1, ...s.byCategory.map(c => c.n));
  const cats = h('div', { class: 'hbars' }, s.byCategory.length ? s.byCategory.map(c => h('div', { class: 'hbar' },
    h('span', {}, c.category), h('b', {}, c.n),
    h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${(c.n / catMax) * 100}%` })))) : h('p', { class: 'muted' }, 'Заявок пока нет'));

  const LOAD = ['accepted', 'in_progress', 'waiting', 'review'];
  const loadMax = Math.max(1, ...s.team.map(u => LOAD.reduce((a, k) => a + (u[k] ?? 0), 0)));
  const team = h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Сотрудник'), h('th', {}, 'Нагрузка'), h('th', { class: 'num' }, 'Принято'), h('th', { class: 'num' }, 'В работе'),
      h('th', { class: 'num' }, 'Ждут клиента'), h('th', { class: 'num' }, 'На проверке'), h('th', { class: 'num' }, 'Просрочено'),
      h('th', { class: 'num' }, 'Готово за 7 дн'), h('th', { class: 'num' }, 'Реакция'), h('th', { class: 'num' }, 'Выполнение'))),
    h('tbody', {}, s.team.map(u => h('tr', {},
      h('td', {}, h('div', { style: 'display:flex;align-items:center;gap:10px' }, avatar(u.name, u.id), u.name)),
      h('td', {}, h('span', { class: 'load', title: 'Принято / в работе / ждут клиента / на проверке' },
        LOAD.map(k => u[k] ? h('i', { style: `width:${(u[k] / loadMax) * 100}%;background:var(--s-${k})` }) : null))),
      ...LOAD.map(k => h('td', { class: 'num' }, u[k] ?? 0)),
      h('td', { class: 'num', style: u.overdue ? 'color:var(--danger);font-weight:600' : '' }, u.overdue ?? 0),
      h('td', { class: 'num' }, u.done7 ?? 0),
      h('td', { class: 'num' }, fmtMin(u.react_min)),
      h('td', { class: 'num' }, fmtH(u.done_hours))))));

  const overdue = s.overdueList.length ? h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, '№'), h('th', {}, 'Задача'), h('th', {}, 'Клиент'), h('th', {}, 'Ответственный'), h('th', {}, 'Срок'))),
    h('tbody', {}, s.overdueList.map(t => h('tr', { class: 'link', onclick: () => (location.hash = `#/task/${t.id}`) },
      h('td', {}, t.id), h('td', {}, t.title), h('td', {}, t.client_name || t.client_phone),
      h('td', {}, t.assignee_name || h('span', { class: 'muted' }, 'не назначен')),
      h('td', { style: 'color:var(--danger);font-weight:600' }, dateRu(t.due_date))))))
    : h('div', { class: 'empty', style: 'padding:24px' }, 'Просроченных задач нет');

  return [
    topbar('Сводка', h('button', { class: 'btn', onclick: () => renderView() }, 'Обновить')),
    h('div', { class: 'content dash' },
      tiles,
      h('div', { class: 'dash-row' },
        h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Новые заявки по дням'), h('p', {}, `${total14} за 14 дней`)), chartBox),
        h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Темы заявок'), h('p', {}, 'за 30 дней')), cats)),
      h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Команда'), h('p', {}, 'реакция и выполнение — среднее за 30 дней')),
        h('div', { class: 'status-legend' }, LOAD.map(k => h('span', {}, h('i', { style: `background:var(--s-${k})` }), state.meta.statuses[k]))),
        h('div', { class: 'table-wrap' }, team)),
      h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Просроченные')), h('div', { class: 'table-wrap' }, overdue))),
  ];
}
function roundTopBar(x, y, w, hgt, r) {
  r = Math.min(r, hgt, w / 2);
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}
const plural = (n, one, few, many) => n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;

// ---------- клиенты ----------
async function viewClients() {
  const clients = await api('/api/clients');
  const q = h('input', { class: 'input search', type: 'search', placeholder: 'Имя, компания, телефон', oninput: () => fill() });
  const tbody = h('tbody');
  const fill = () => {
    const n = q.value.trim().toLowerCase();
    const list = clients.filter(c => !n || [c.name, c.company, c.phone].join(' ').toLowerCase().includes(n));
    tbody.replaceChildren(...list.map(c => h('tr', { class: 'link', onclick: () => clientModal(c) },
      h('td', {}, c.name || h('span', { class: 'muted' }, 'без имени')), h('td', {}, c.company), h('td', {}, c.phone),
      h('td', { class: 'num' }, c.open_tasks), h('td', { class: 'num' }, c.tasks),
      h('td', { class: 'muted' }, c.last_contact ? ago(c.last_contact) + ' назад' : '—'))));
  };
  fill();
  return [
    topbar('Клиенты', q),
    h('div', { class: 'content' }, clients.length ? h('div', { class: 'panel table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Клиент'), h('th', {}, 'Компания'), h('th', {}, 'Телефон'), h('th', { class: 'num' }, 'Открыто'), h('th', { class: 'num' }, 'Всего заявок'), h('th', {}, 'Последнее сообщение'))),
      tbody)) : h('div', { class: 'empty' }, h('b', {}, 'Клиентов пока нет'), 'Они появятся с первой заявкой из WhatsApp.')),
  ];
}

function clientModal(c) {
  const tasks = state.tasks.filter(t => t.client_id === c.id);
  const form = h('form', { style: 'display:contents', onsubmit: guard(async e => {
    e.preventDefault();
    const fd = new FormData(form);
    await api(`/api/clients/${c.id}`, { method: 'PATCH', body: { name: fd.get('name'), company: fd.get('company'), notes: fd.get('notes') } });
    closeModal(); toast('Клиент сохранён'); await loadTasks(); renderView();
  }) },
  h('h2', {}, c.name || c.phone),
  h('p', { class: 'hint' }, c.phone),
  h('div', { class: 'grid2' },
    h('label', { class: 'field' }, h('span', {}, 'Имя'), h('input', { class: 'input', name: 'name', value: c.name })),
    h('label', { class: 'field' }, h('span', {}, 'Компания, БИН'), h('input', { class: 'input', name: 'company', value: c.company }))),
  h('label', { class: 'field' }, h('span', {}, 'Заметки'), Object.assign(h('textarea', { class: 'input', name: 'notes', placeholder: 'Режим налогообложения, особенности, договорённости' }), { value: c.notes })),
  tasks.length ? h('div', { class: 'files' }, tasks.map(t => h('a', { class: 'file', href: `#/task/${t.id}`, onclick: closeModal },
    h('span', {}, `№${t.id} ${t.title}`), h('small', {}, state.meta.statuses[t.status])))) : null,
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Закрыть'), h('button', { class: 'btn primary' }, 'Сохранить')));
  modal(form);
}

// ---------- команда ----------
async function viewTeam() {
  await loadUsers();
  const rows = state.users.map(u => h('tr', { class: u.active ? '' : 'inactive' },
    h('td', {}, h('div', { style: 'display:flex;align-items:center;gap:10px' }, avatar(u.name, u.id), u.name)),
    h('td', {}, u.login),
    h('td', {}, u.role === 'manager' ? 'Руководитель' : 'Бухгалтер'),
    h('td', {}, u.active ? 'Активен' : 'Отключён'),
    h('td', { class: 'num' }, h('div', { class: 'actions', style: 'justify-content:flex-end' },
      h('button', { class: 'btn small', onclick: () => resetPassword(u) }, 'Новый пароль'),
      u.id !== state.me.id ? h('button', { class: 'btn small' + (u.active ? ' danger' : ''), onclick: guard(async () => {
        await api(`/api/users/${u.id}`, { method: 'PATCH', body: { active: !u.active } }); renderView();
      }) }, u.active ? 'Отключить' : 'Включить') : null))));
  return [
    topbar('Команда', h('button', { class: 'btn primary', onclick: userModal }, 'Добавить сотрудника')),
    h('div', { class: 'content' }, h('div', { class: 'panel table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Имя'), h('th', {}, 'Логин'), h('th', {}, 'Роль'), h('th', {}, 'Доступ'), h('th', {}))),
      h('tbody', {}, rows)))),
  ];
}

function userModal() {
  const err = h('div', { class: 'error-text' });
  const form = h('form', { style: 'display:contents', onsubmit: async e => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      await api('/api/users', { method: 'POST', body: Object.fromEntries(fd) });
      closeModal(); toast('Сотрудник добавлен'); renderView();
    } catch (ex) { err.textContent = ex.message; }
  } },
  h('h2', {}, 'Новый сотрудник'),
  h('label', { class: 'field' }, h('span', {}, 'Имя и фамилия'), h('input', { class: 'input', name: 'name', required: true })),
  h('div', { class: 'grid2' },
    h('label', { class: 'field' }, h('span', {}, 'Логин (латиницей)'), h('input', { class: 'input', name: 'login', required: true, pattern: '[a-zA-Z0-9._-]{3,50}', autocomplete: 'off' })),
    h('label', { class: 'field' }, h('span', {}, 'Пароль, от 8 символов'), h('input', { class: 'input', name: 'password', type: 'text', minlength: 8, required: true, autocomplete: 'off' }))),
  h('label', { class: 'field' }, h('span', {}, 'Роль'), h('select', { class: 'input', name: 'role' },
    h('option', { value: 'employee' }, 'Бухгалтер: берёт и ведёт задачи'), h('option', { value: 'manager' }, 'Руководитель: видит всё, назначает, проверяет'))),
  err,
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Отмена'), h('button', { class: 'btn primary' }, 'Добавить')));
  modal(form);
}

function resetPassword(u) {
  const err = h('div', { class: 'error-text' });
  const form = h('form', { style: 'display:contents', onsubmit: async e => {
    e.preventDefault();
    try {
      await api(`/api/users/${u.id}`, { method: 'PATCH', body: { password: new FormData(form).get('password') } });
      closeModal(); toast(`Пароль для ${u.name} изменён`);
    } catch (ex) { err.textContent = ex.message; }
  } },
  h('h2', {}, `Новый пароль: ${u.name}`),
  h('p', { class: 'hint' }, 'Сотрудника выкинет из системы на всех устройствах, войти можно будет только с новым паролем.'),
  h('label', { class: 'field' }, h('span', {}, 'Пароль, от 8 символов'), h('input', { class: 'input', name: 'password', minlength: 8, required: true, autocomplete: 'off' })),
  err,
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Отмена'), h('button', { class: 'btn primary' }, 'Сохранить пароль')));
  modal(form);
}

// ---------- журнал ----------
async function viewAudit() {
  const rows = await api('/api/audit');
  const LABEL = { login: 'Вход', login_failed: 'Неудачный вход', created: 'Создана заявка', status: 'Статус', assign: 'Назначение', due: 'Срок', files: 'Файлы',
    reply: 'Ответ клиенту', followup: 'Клиент дописал', user_add: 'Сотрудник добавлен', user_edit: 'Сотрудник изменён', password: 'Смена пароля', client: 'Клиент изменён' };
  return [
    topbar('Журнал действий'),
    h('div', { class: 'content' }, h('div', { class: 'panel table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Когда'), h('th', {}, 'Кто'), h('th', {}, 'Действие'), h('th', {}, 'Заявка'), h('th', {}, 'Детали'))),
      h('tbody', {}, rows.map(e => h('tr', { class: e.task_id ? 'link' : '', onclick: e.task_id ? () => (location.hash = `#/task/${e.task_id}`) : null },
        h('td', { class: 'muted', style: 'white-space:nowrap' }, dt(e.created_at)),
        h('td', {}, e.user_name || 'Система'),
        h('td', { style: e.action === 'login_failed' ? 'color:var(--danger)' : '' }, LABEL[e.action] ?? e.action),
        h('td', {}, e.task_id ? `№${e.task_id} ${e.task_title ?? ''}` : ''),
        h('td', { class: 'muted' }, e.detail))))))),
  ];
}

// ---------- старт ----------
api('/api/me').then(() => start()).catch(() => renderLogin());
