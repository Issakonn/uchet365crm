// WhatsApp: два способа подключения, выбирается по .env.
// Green API (GREEN_ID + GREEN_TOKEN): номер подключается по QR, приложение на телефоне продолжает работать.
// Meta Cloud API (WA_TOKEN + WA_PHONE_NUMBER_ID): официальный API.
import crypto from 'node:crypto';

const env = process.env;
export const waProvider = () =>
  env.GREEN_ID && env.GREEN_TOKEN ? 'green' : env.WA_TOKEN && env.WA_PHONE_NUMBER_ID ? 'meta' : null;
export const waEnabled = () => Boolean(waProvider());

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const greenUrl = method => `${env.GREEN_API_URL || 'https://api.green-api.com'}/waInstance${env.GREEN_ID}/${method}/${env.GREEN_TOKEN}`;

// ---------- Green API ----------

// Green API присылает заголовок Authorization с токеном, который мы задали в настройках инстанса.
export function verifyGreen(header) {
  return Boolean(env.GREEN_WEBHOOK_TOKEN) && safeEqual(header ?? '', `Bearer ${env.GREEN_WEBHOOK_TOKEN}`);
}

export function parseGreen(body) {
  if (body?.typeWebhook !== 'incomingMessageReceived') return [];
  const chatId = body.senderData?.chatId ?? '';
  if (!chatId.endsWith('@c.us')) return []; // группы и рассылки не берём
  const md = body.messageData ?? {};
  const file = md.fileMessageData;
  const voice = md.typeMessage === 'audioMessage';
  return [{
    waId: 'green:' + body.idMessage,
    from: chatId.replace('@c.us', ''),
    name: body.senderData.senderContactName || body.senderData.senderName || '',
    text: md.textMessageData?.textMessage ?? md.extendedTextMessageData?.text ?? file?.caption ?? (voice ? '[голосовое сообщение]' : ''),
    media: file?.downloadUrl ? { url: file.downloadUrl, mime: file.mimeType, filename: file.fileName || `${md.typeMessage}-${body.idMessage.slice(-6)}` } : null,
  }];
}

// Прописывает в инстансе Green API адрес вебхука и токен (npm run green-setup).
export async function setupGreenWebhook(publicUrl) {
  const r = await fetch(greenUrl('setSettings'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      webhookUrl: publicUrl.replace(/\/$/, '') + '/webhook/green',
      webhookUrlToken: `Bearer ${env.GREEN_WEBHOOK_TOKEN}`,
      incomingWebhook: 'yes', outgoingWebhook: 'no', outgoingMessageWebhook: 'no', outgoingAPIMessageWebhook: 'no',
      stateWebhook: 'no', incomingCallWebhook: 'no', pollMessageWebhook: 'no',
    }),
  });
  return { ok: r.ok, body: await r.text() };
}

export async function greenState() {
  const r = await fetch(greenUrl('getStateInstance'));
  return r.ok ? (await r.json()).stateInstance : `HTTP ${r.status}`;
}

// ---------- Meta Cloud API ----------
const META = `https://graph.facebook.com/${env.WA_API_VERSION || 'v21.0'}`;
const metaAuth = () => ({ Authorization: `Bearer ${env.WA_TOKEN}` });

// Meta подписывает тело запроса секретом приложения.
export function verifyMeta(rawBody, header) {
  if (!env.WA_APP_SECRET || !header?.startsWith('sha256=')) return false;
  return safeEqual(header, 'sha256=' + crypto.createHmac('sha256', env.WA_APP_SECRET).update(rawBody).digest('hex'));
}

export function parseMeta(body) {
  const out = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const names = Object.fromEntries((v.contacts ?? []).map(c => [c.wa_id, c.profile?.name ?? '']));
      for (const m of v.messages ?? []) {
        const media = m.image || m.document || m.audio || m.video || m.voice || m.sticker;
        out.push({
          waId: m.id,
          from: m.from,
          name: names[m.from] ?? '',
          text: m.text?.body ?? media?.caption ?? (m.type === 'audio' || m.type === 'voice' ? '[голосовое сообщение]' : ''),
          media: media ? { id: media.id, mime: media.mime_type, filename: media.filename || `${m.type}-${m.id.slice(-6)}` } : null,
        });
      }
    }
  }
  return out;
}

// ---------- общее ----------
export async function downloadMedia(media) {
  let url = media.url, headers = {};
  if (media.id) { // Meta: сначала получаем ссылку по id
    headers = metaAuth();
    url = (await (await fetch(`${META}/${media.id}`, { headers })).json()).url;
    if (!url) throw new Error('Нет ссылки на медиа');
  }
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`Медиа ${r.status}`);
  return { buf: Buffer.from(await r.arrayBuffer()), mime: media.mime || r.headers.get('content-type') };
}

export async function sendText(to, text) {
  const phone = String(to).replace(/\D/g, '');
  let r;
  if (waProvider() === 'green') {
    r = await fetch(greenUrl('sendMessage'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: `${phone}@c.us`, message: text }),
    });
  } else if (waProvider() === 'meta') {
    r = await fetch(`${META}/${env.WA_PHONE_NUMBER_ID}/messages`, {
      method: 'POST', headers: { ...metaAuth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: text } }),
    });
  } else return false;
  if (!r.ok) console.error('WhatsApp не отправил сообщение:', r.status, await r.text());
  return r.ok;
}
