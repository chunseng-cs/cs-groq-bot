const Groq = require('groq-sdk');
const express = require('express');

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const history = new Map();

// ===== Telegram API via fetch only =====
async function tg(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) console.log('Telegram API error:', method, data);
  return data;
}

async function sendMessage(chatId, text) {
  for (let i = 0; i < text.length; i += 4000) {
    await tg('sendMessage', { chat_id: chatId, text: text.slice(i, i + 4000) });
  }
}

async function sendChatAction(chatId) {
  await tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
}

// Fetch with retry - Render -> Telegram is flaky
async function fetchWithRetry(url, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    } catch (e) {
      lastErr = e;
      console.log(`Fetch try ${i} failed:`, e.message);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}

async function getFileLink(file_id) {
  const res = await fetchWithRetry(`https://api.telegram.org/bot${TOKEN}/getFile?file_id=${file_id}`, 3);
  const data = await res.json();
  if (!data.ok) throw new Error('getFile failed: ' + JSON.stringify(data));
  return `https://api.telegram.org/file/bot${TOKEN}/${data.result.file_path}`;
}

// ===== Webhook =====
app.get('/', (req, res) => res.send('Bot is running!'));

app.post(`/bot${TOKEN}`, async (req, res) => {
  res.sendStatus(200);
  try { await handleUpdate(req.body); } catch (e) { console.log('handleUpdate error:', e); }
});

app.listen(PORT, async () => {
  console.log('Server on port ' + PORT);
  const base = process.env.RENDER_EXTERNAL_URL || process.env.WEBHOOK_URL;
  if (!base) {
    console.log('No RENDER_EXTERNAL_URL, webhook not set.');
    return;
  }
  const url = base.replace(/\/$/, '') + `/bot${TOKEN}`;
  for (let i = 1; i <= 5; i++) {
    try {
      console.log('Setting webhook try ' + i + ' to: ' + base + '/bot...[hidden]');
      const r = await tg('setWebhook', { url, drop_pending_updates: true });
      console.log('setWebhook result:', JSON.stringify(r));
      if (r.ok) break;
    } catch (e) {
      console.log('Webhook try ' + i + ' failed:', e.message);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
});

process.on('unhandledRejection', (err) => console.log('Unhandled:', err));
process.on('uncaughtException', (err) => console.log('Uncaught:', err));

// ===== Handle updates =====
async function handleUpdate(update) {
  const msg = update.message;
  if (!msg) return;
  const chatId = msg.chat.id;

  if (msg.text === '/start') {
    await sendMessage(chatId, 'Hi! I am CS Groq Bot. I can chat and analyse coding.\n\nCommands:\n/new - clear memory\n/model - show model\nSend photo = MT4 chart / photo analyse');
    return;
  }
  if (msg.text === '/new') {
    history.delete(chatId);
    await sendMessage(chatId, 'Memory cleared. New chat started.');
    return;
  }
  if (msg.text === '/model') {
    await sendMessage(chatId, 'Text/Code: openai/gpt-oss-120b\nPhoto/Chart: qwen/qwen3.8-27b\nRunning on Groq');
    return;
  }
  if (msg.text && msg.text.startsWith('/')) return;

  // ===== PHOTO / MT4 CHART - BASE64 =====
  if (msg.photo) {
    await sendChatAction(chatId);
    try {
      const photo = msg.photo[msg.photo.length - 1];
      const fileLink = await getFileLink(photo.file_id);
      console.log('Photo received, downloading...');

      // Download on Render, send as base64 to Groq (Groq cannot fetch Telegram link)
      const imgRes = await fetchWithRetry(fileLink, 3);
      const buffer = Buffer.from(await imgRes.arrayBuffer());
      console.log('Photo downloaded, size:', buffer.length, 'bytes');
      const base64 = buffer.toString('base64');
      const imageUrl = `data:image/jpeg;base64,${base64}`;

      const userQuestion = msg.caption || 'Analyse this MT4 chart / photo in detail.';

      const reply = await groq.chat.completions.create({
        model: 'qwen/qwen3.8-27b',
        messages: [
          {
            role: 'system',
            content: 'You are CS Groq Bot, expert MT4 chart analyst. When user sends MT4 chart: 1. Pair, timeframe, current price, trend (up/down/sideways) 2. Key support / resistance levels with exact price 3. Indicators you can see (MA, RSI, MACD, Bollinger, etc) and what they say 4. Candlestick pattern 5. Best trade idea: BUY/SELL/WAIT, entry, SL, TP, reason. Be precise with prices. If it is not a chart, describe what you see in photo in detail and answer user question. Answer in same language as user.'
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: userQuestion },
              { type: 'image_url', image_url: { url: imageUrl } }
            ]
          }
        ],
        temperature: 0.3,
        max_tokens: 2000,
      });

      const answer = reply.choices[0].message.content;

      if (!history.has(chatId)) history.set(chatId, []);
      const msgs = history.get(chatId);
      msgs.push({ role: 'user', content: '[User sent a photo/chart]: ' + userQuestion });
      msgs.push({ role: 'assistant', content: answer });
      if (msgs.length > 20) msgs.splice(0, msgs.length - 20);

      await sendMessage(chatId, answer);
    } catch (err) {
      console.log('PHOTO ERROR FULL:', err);
      await sendMessage(chatId, 'Photo error, try again. ' + (err.message || err) + '\n\nType /new to start fresh.');
    }
    return;
  }

  // ===== TEXT / CODE =====
  if (!msg.text) return;
  await sendChatAction(chatId);

  if (!history.has(chatId)) history.set(chatId, []);
  const msgs = history.get(chatId);
  msgs.push({ role: 'user', content: msg.text });
  if (msgs.length > 20) msgs.splice(0, msgs.length - 20);

  try {
    const reply = await groq.chat.completions.create({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'You are CS Groq Bot, a senior coding assistant powered by Groq with model openai/gpt-oss-120b. You are NOT ChatGPT, NOT GPT-4. When user sends code, analyse it: 1. What it does 2. Bugs / errors 3. How to fix, with corrected code 4. How to improve. Be precise, use code blocks. Answer in same language as user, but keep code in English.' },
        ...msgs
      ],
      temperature: 0.3,
      max_tokens: 4000,
    });

    const answer = reply.choices[0].message.content;
    msgs.push({ role: 'assistant', content: answer });
    await sendMessage(chatId, answer);
  } catch (err) {
    console.log(err);
    msgs.pop();
    await sendMessage(chatId, 'Groq error, try again. ' + err.message + '\n\nYour last message was removed from memory. Type /new to start fresh.');
  }
}

console.log('Bot started...');
