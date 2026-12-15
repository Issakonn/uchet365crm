// Демо-данные для показа CRM. Запуск: npm run demo (на пустой базе).
import './env.js';
import { db, hashPassword, ensureAdmin, upsertClient, logEvent } from './db.js';

ensureAdmin();
if (db.prepare('SELECT COUNT(*) n FROM tasks').get().n) { console.log('В базе уже есть задачи, демо не добавлено.'); process.exit(0); }

const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const day = (d) => new Date(Date.now() + 5 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
const staff = [['Айгерим Сагынбаева', 'aigerim'], ['Дана Ким', 'dana'], ['Ержан Ахметов', 'erzhan']].map(([name, login]) => {
  const r = db.prepare(`INSERT INTO users (name, login, pass, role, created_at) VALUES (?,?,?,?,?)`).run(name, login, hashPassword('demo12345'), 'employee', ago(500));
  return Number(r.lastInsertRowid);
});

const demo = [
  // [телефон, имя, компания, сообщение, title, category, priority, due, status, исполнитель, часов назад, чеклист, запросить]
  ['+77010000101', 'Асель', 'ИП «Асель Флауэрс»', 'Здравствуйте! Нужно сдать 910 за 2 полугодие, выписку из Каспи скину вечером', 'Форма 910 за 2 полугодие 2026', 'Налоги и отчётность', 'normal', day(30), 'new', null, 0.4,
    ['Получить выписку Kaspi за июль–декабрь', 'Сверить доход с ЭСФ', 'Заполнить и отправить 910.00'], ['Выписка Kaspi Business за 2 полугодие']],
  ['+77010000102', 'Марат', 'ТОО «Береке Строй»', 'Заблокировали счёт в Халыке!! пишут налоговая. срочно', 'Блокировка счёта в Halyk: выяснить причину', 'Банк и платежи', 'urgent', day(0), 'new', null, 0.2,
    ['Проверить уведомления в кабинете налогоплательщика', 'Найти недоимку или непредставленную отчётность', 'Подготовить оплату или отчёт для снятия ограничения'], ['Скрин уведомления из банка']],
  ['+77010000103', 'Гульнара', 'ТОО «Алтын Дән»', 'Пришлите пожалуйста расчёт зарплаты за ноябрь, у нас 2 новых сотрудника с 15 числа', 'Зарплата за ноябрь, 2 новых сотрудника', 'Зарплата и кадры', 'high', day(3), 'accepted', 0, 3,
    ['Оформить приказы о приёме', 'Рассчитать ЗП пропорционально дням', 'Посчитать ОПВ, СО, ВОСМС, ИПН'], ['ИИН и оклады новых сотрудников']],
  ['+77010000104', 'Ерлан', 'ИП Сейткали', 'выпишите ЭСФ на ТОО Мега, акт приложил', 'Выписать ЭСФ по акту для ТОО «Мега»', 'Первичка и ЭСФ', 'high', day(1), 'in_progress', 1, 6,
    ['Сверить реквизиты покупателя', 'Выписать ЭСФ в ИС ЭСФ', 'Отправить клиенту номер ЭСФ'], []],
  ['+77010000105', 'Сауле', 'ТОО «Нур Логистик»', 'Нужна справка об отсутствии задолженности для тендера', 'Справка об отсутствии налоговой задолженности', 'Налоги и отчётность', 'normal', day(5), 'waiting', 2, 26,
    ['Проверить лицевой счёт', 'Запросить справку через egov'], ['ЭЦП директора для подписи запроса']],
  ['+77010000106', 'Бауыржан', '', 'Хочу открыть ИП, что для этого нужно и какой режим лучше?', 'Консультация по открытию ИП и выбору режима', 'Консультация', 'low', '', 'in_progress', 0, 20,
    ['Уточнить вид деятельности и ожидаемый доход', 'Сравнить 910 и розничный налог', 'Зарегистрировать ИП через egov'], ['Вид деятельности, ожидаемый оборот в месяц']],
  ['+77010000107', 'Динара', 'ТОО «Сакура Дизайн»', 'Сдали 200 форму? подтвердите пожалуйста', 'Форма 200 за 3 квартал: подтвердить сдачу', 'Налоги и отчётность', 'normal', day(-2), 'review', 1, 50,
    ['Проверить статус в кабинете', 'Отправить клиенту талон о приёме'], []],
  ['+77010000108', 'Аслан', 'ИП Аслан Авто', 'Оплатил налоги, проверьте прошло или нет', 'Проверить поступление оплаты налогов', 'Банк и платежи', 'normal', '', 'done', 2, 70, ['Проверить лицевой счёт'], []],
  ['+77010000109', 'Жанна', 'ТОО «Тау Фуд»', 'Нужен акт сверки с поставщиком за год', 'Акт сверки с поставщиком за 2026 год', 'Первичка и ЭСФ', 'normal', day(-1), 'in_progress', 2, 96, ['Выгрузить обороты по контрагенту', 'Сформировать акт сверки'], ['Акт сверки со стороны поставщика']],
  ['+77010000110', 'Олжас', 'ТОО «Steppe IT»', 'Закрываем ТОО, помогите с ликвидационной отчётностью', 'Ликвидация ТОО: ликвидационная отчётность', 'Регистрация и ликвидация', 'normal', day(20), 'accepted', 1, 30, ['Составить план ликвидации', 'Подготовить ликвидационную 100.00 и 200.00'], ['Решение участника о ликвидации']],
];

for (const [phone, name, company, text, title, category, priority, due, status, who, h, check, miss] of demo) {
  const c = upsertClient(phone, name);
  if (company) db.prepare('UPDATE clients SET company = ? WHERE id = ?').run(company, c.id);
  const created = ago(h);
  const accepted = status !== 'new' ? ago(h - Math.min(h * 0.1, 1.5)) : null;
  const r = db.prepare(`INSERT INTO tasks (client_id, title, summary, category, priority, due_date, status, assignee_id, checklist, missing_info, source, ai_used, created_at, updated_at, accepted_at, done_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(c.id, title, text, category, priority, due || null, status, who == null ? null : staff[who],
    JSON.stringify(check.map((t, i) => ({ text: t, done: status === 'done' || (status !== 'new' && i === 0) }))), JSON.stringify(miss),
    'whatsapp', 1, created, created, accepted, status === 'done' ? ago(h - 5) : null);
  const id = Number(r.lastInsertRowid);
  db.prepare(`INSERT INTO messages (client_id, direction, text, task_id, created_at) VALUES (?,?,?,?,?)`).run(c.id, 'in', text, id, created);
  logEvent(id, null, 'created', 'Оформлено ИИ (демо)');
}
// Немного истории за 2 недели для графика
for (let d = 13; d >= 1; d--) {
  for (let k = 0; k < (d * 7) % 5 + 1; k++) {
    const c = upsertClient(`+7701000020${d % 10}`, 'Клиент (демо)');
    const t = ago(d * 24 + k);
    db.prepare(`INSERT INTO tasks (client_id, title, category, status, assignee_id, created_at, updated_at, accepted_at, done_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(c.id, 'Архивная демо-заявка', ['Налоги и отчётность', 'Зарплата и кадры', 'Первичка и ЭСФ', 'Консультация'][k % 4], 'done', staff[k % 3], t, t, ago(d * 24 + k - 0.5), ago(d * 24 + k - 20));
  }
}
console.log('Демо-данные добавлены. Сотрудники: aigerim / dana / erzhan, пароль demo12345');
