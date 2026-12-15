// Прописывает адрес вебхука в инстансе Green API.
// Запуск: npm run green-setup -- https://ваш-публичный-адрес
import './env.js';
import { setupGreenWebhook, greenState } from './whatsapp.js';

const url = process.argv[2];
if (!process.env.GREEN_ID || !process.env.GREEN_TOKEN || !process.env.GREEN_WEBHOOK_TOKEN) {
  console.error('Заполните GREEN_ID, GREEN_TOKEN и GREEN_WEBHOOK_TOKEN в .env'); process.exit(1);
}
if (!/^https:\/\//.test(url ?? '')) { console.error('Укажите публичный https-адрес CRM, например https://crm.example.kz'); process.exit(1); }
console.log('Состояние номера:', await greenState(), '(нужно authorized)');
const r = await setupGreenWebhook(url);
console.log(r.ok ? `Готово: сообщения пойдут на ${url.replace(/\/$/, '')}/webhook/green` : `Ошибка Green API: ${r.body}`);
