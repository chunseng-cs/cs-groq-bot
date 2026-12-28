const Groq = require('groq-sdk');
const express = require('express');

let pdfParse = null, mammoth = null, AdmZip = null;
try { pdfParse = require('pdf-parse'); } catch (e) { console.log('pdf-parse not installed'); }
try { mammoth = require('mammoth'); } catch (e) { console.log('mammoth not installed'); }
try { AdmZip = require('adm-zip'); } catch (e) { console.log('adm-zip not installed'); }

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY, timeout: 60000, maxRetries: 3 });
const history = new Map();
const lastAnalyse = new Map();
const ANALYSE_COOLDOWN_MS = 60 * 1000;
const hlCache = new Map(); // coin -> {time, summary}

function checkCooldown(chatId) {
  const now = Date.now();
  const last = lastAnalyse.get(chatId) || 0;
  const diff = now - last;
  if (diff < ANALYSE_COOLDOWN_MS) return Math.ceil((ANALYSE_COOLDOWN_MS - diff) / 1000);
  lastAnalyse.set(chatId, now);
  return 0;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SYSTEM_TEXT = 'You are CS Groq Bot, a senior coding assistant powered by Groq with model openai/gpt-oss-120b. You CAN provide general educational information about trading, scalping, indicators, risk management, coding, and general chat. Educational only, not personalized financial advice. Never refuse. When user sends code, analyse: 1. What it does 2. Bugs 3. Fix with corrected code 4. Improve. Answer in same language as user, code in English.';
const SYSTEM_FILE = 'You are CS Groq Bot, senior coding assistant powered by Groq openai/gpt-oss-120b. You CAN provide educational trading info. Never refuse. When user sends file: 1. What it is 2. Summary 3. If code: bugs and fix 4. If CSV: trend, levels, stats 5. If PDF/DOCX/PPTX: summarise section by section. Answer in same language as user.';
const SYSTEM_PHOTO = 'You are CS Groq Bot, expert MT4 chart analyst. Educational only. Never refuse. When user sends MT4 chart: 1. Pair, timeframe, price, trend 2. Support/resistance exact price 3. Indicators 4. Pattern 5. BUY/SELL/WAIT, entry, SL, TP, reason. If not chart, describe photo. Answer in same language as user.';
const SYSTEM_HL = 'You are a senior order-flow analyst. Analyse Hyperliquid perp data for MT4 trader. GOLD on Hyperliquid = XAUUSD on MT4, price may differ few dollars, use zones not exact price. Output: 1. Bias LONG/SHORT/WAIT 2. Why: funding, OI, DOM imbalance, walls 3. Key wall support/resistance 4. Risk/invalidation 5. What to watch next. Educational only. Be precise, short. Answer in same language as user.';

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}
async function tg(method, body, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }, 15000);
      const data = await res.json();
      if (!data.ok) console.log('Telegram API error:', method, data);
      return data;
    } catch (e) {
      lastErr = e; console.log(`tg ${method} try ${i} failed:`, e.message);
      if (i < tries) await sleep(2000 * i);
    }
  }
  throw lastErr;
}
async function sendMessage(chatId, text) {
  if (!text) text = '(empty reply)';
  for (let i = 0; i < text.length; i += 4000) {
    await tg('sendMessage', { chat_id: chatId, text: text.slice(i, i + 4000) });
  }
}
async function fetchWithRetry(url, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetchWithTimeout(url, {}, 30000);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    } catch (e) { lastErr = e; await sleep(2000 * i); }
  }
  throw lastErr;
}
async function getFileLink(file_id) {
  const res = await fetchWithRetry(`https://api.telegram.org/bot${TOKEN}/getFile?file_id=${file_id}`, 3);
  const data = await res.json();
  if (!data.ok) throw new Error('getFile failed');
  return `https://api.telegram.org/file/bot${TOKEN}/${data.result.file_path}`;
}
function extractTextFromXml(xml) {
  const matches = xml.match(/<(a:t|w:t)[^>]*>([^<]+)<\/(a:t|w:t)>/g) || [];
  return matches.map(m => m.replace(/<[^>]+>/g, '')).join(' ');
}
async function extractFileText(fileName, buffer) {
  const ext = (fileName || '').toLowerCase().split('.').pop();
  if (['txt','csv','json','md','log','js','ts','py','html','xml','mq5','mq4','mql5'].includes(ext)) return buffer.toString('utf-8');
  if (ext === 'pdf') {
    if (!pdfParse) return '(pdf-parse not installed)';
    const data = await pdfParse(buffer); return data.text || '(PDF no text)';
  }
  if (ext === 'docx' && mammoth) {
    try { const r = await mammoth.extractRawText({ buffer }); return r.value; } catch(e) {}
  }
  if ((ext === 'pptx' || ext === 'docx' || ext === 'doc' || ext === 'xlsx') && AdmZip) {
    try {
      const zip = new AdmZip(buffer); let allText = '';
      zip.getEntries().forEach(entry => {
        if (entry.entryName.endsWith('.xml')) {
          const t = extractTextFromXml(entry.getData().toString('utf-8'));
          if (t.trim()) allText += t + '\n';
        }
      });
      return allText || '(No text found)';
    } catch(e) { return '(Extract failed)'; }
  }
  return buffer.toString('utf-8');
}

// ===== Hyperliquid with 429 retry =====
async function hlInfo(body, tries = 4) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetchWithTimeout('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'CS-Groq-Bot/1.0' },
        body: JSON.stringify(body)
      }, 15000);
      if (res.status === 429) {
        console.log(`Hyperliquid 429 try ${i}, wait ${i*3}s`);
        await sleep(i * 3000);
        continue;
      }
      if (!res.ok) throw new Error('Hyperliquid HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      lastErr = e; console.log('hlInfo error', e.message); await sleep(i * 2000);
    }
  }
  throw lastErr || new Error('Hyperliquid HTTP 429 - Render IP rate limited, wait 1-2 min and try again');
}

function summarizeBook(book, levels = 15) {
  const bids = (book.levels?.[0] || []).slice(0, levels);
  const asks = (book.levels?.[1] || []).slice(0, levels);
  const bidVol = bids.reduce((s,x)=>s+parseFloat(x.sz),0);
  const askVol = asks.reduce((s,x)=>s+parseFloat(x.sz),0);
  const mid = bids[0] && asks[0] ? (parseFloat(bids[0].px)+parseFloat(asks[0].px))/2 : null;
  const imbalance = (bidVol+askVol) ? ((bidVol-askVol)/(bidVol+askVol)*100).toFixed(1) : '0';
  const topBidWall = [...bids].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];
  const topAskWall = [...asks].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];
  return { bids, asks, bidVol, askVol, mid, imbalance, topBidWall, topAskWall };
}

async function getHyperliquidSummary(coin = 'GOLD') {
  coin = coin.toUpperCase();
  const cached = hlCache.get(coin);
  if (cached && Date.now() - cached.time < 55000) {
    console.log('Use cache for', coin);
    return cached.summary + '\n[Cache: data <55s old]';
  }
  // 1 by 1, NOT parallel, to avoid 429
  const book = await hlInfo({ type: 'l2Book', coin });
  await sleep(1000);
  let ctx = null;
  try {
    const metaCtx = await hlInfo({ type: 'metaAndAssetCtxs' });
    const idx = metaCtx[0].universe.findIndex(u => u.name === coin);
    if (idx !== -1) ctx = metaCtx[1][idx];
  } catch(e) {
    console.log('metaAndAssetCtxs failed, use DOM only:', e.message);
  }
  const s = summarizeBook(book, 15);
  if (!s.bids.length && !s.asks.length) throw new Error(`Coin ${coin} no DOM. Try BTC, ETH, SOL, HYPE. GOLD may be on HIP-3 dex.`);
  const summary = `Coin: ${coin} (Hyperliquid Perp)
Mark Price: ${ctx ? ctx.markPx : '-'}
Oracle Price: ${ctx ? ctx.oraclePx : '-'}
Mid DOM Price: ${s.mid ? s.mid.toFixed(2) : '-'}
Funding Rate (hourly): ${ctx ? ctx.funding : 'N/A (429, DOM only)'}
Open Interest: ${ctx ? ctx.openInterest : 'N/A'}
24h Volume USD: ${ctx ? ctx.dayNtlVlm : 'N/A'}

DOM Top 15:
Bid Vol: ${s.bidVol.toFixed(2)} | Ask Vol: ${s.askVol.toFixed(2)}
Imbalance: ${s.imbalance}% (+ = more bids, - = more asks)
Biggest Bid Wall: ${s.topBidWall?.px} size ${s.topBidWall?.sz}
Biggest Ask Wall: ${s.topAskWall?.px} size ${s.topAskWall?.sz}
Top Bids: ${s.bids.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}
Top Asks: ${s.asks.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}`;
  hlCache.set(coin, { time: Date.now(), summary });
  return summary;
}

app.get('/', (req, res) => res.send('Bot is running!'));
app.post(`/bot${TOKEN}`, async (req, res) => {
  res.sendStatus(200);
  try { await handleUpdate(req.body); } catch (e) { console.log('handleUpdate error:', e); }
});
app.listen(PORT, async () => {
  console.log('Server on port ' + PORT);
  const base = process.env.RENDER_EXTERNAL_URL || process.env.WEBHOOK_URL;
  if (!base) return;
  const url = base.replace(/\/$/, '') + `/bot${TOKEN}`;
  for (let i = 1; i <= 5; i++) {
    try {
      const r = await tg('setWebhook', { url, drop_pending_updates: true });
      console.log('setWebhook result:', JSON.stringify(r));
      if (r.ok) break;
    } catch (e) { await sleep(5000); }
  }
});
process.on('unhandledRejection', e => console.log('Unhandled:', e));
process.on('uncaughtException', e => console.log('Uncaught:', e));

async function handleUpdate(update) {
  const msg = update.message;
  if (!msg) return;
  const chatId = msg.chat.id;
  if (msg.text === '/start') {
    await sendMessage(chatId, 'Hi! I am CS Groq Bot.\n\nCommands:\n/gold - Hyperliquid GOLD analysis (1x per 60s)\n/hl BTC - Hyperliquid BTC analysis\n/hl ETH - Hyperliquid ETH analysis\n/new - clear memory\n/model - show model\nSend photo = MT4 chart analyse\nSend file = txt, csv, pdf, docx, pptx, xlsx analyse');
    return;
  }
  if (msg.text === '/new') { history.delete(chatId); await sendMessage(chatId, 'Memory cleared.'); return; }
  if (msg.text === '/model') { await sendMessage(chatId, 'Text/File/Hyperliquid: openai/gpt-oss-120b\nPhoto: qwen/qwen3.8-27b\nLimit: 1 analysis per 60s'); return; }

  if (msg.text && (msg.text.startsWith('/gold') || msg.text.startsWith('/hl'))) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) { await sendMessage(chatId, `Wait ${waitSec} seconds. Limit: 1 analysis per 60 seconds.`); return; }
    const coin = msg.text.startsWith('/gold') ? 'GOLD' : (msg.text.split(' ')[1] || 'BTC').toUpperCase();
    try {
      await sendMessage(chatId, `Fetching Hyperliquid ${coin}... if 429 will auto retry, wait up to 20s`);
      const summary = await getHyperliquidSummary(coin);
      const reply = await groq.chat.completions.create({
        model: 'openai/gpt-oss-120b',
        messages: [{ role: 'system', content: SYSTEM_HL }, { role: 'user', content: summary }],
        temperature: 0.2, max_tokens: 1500,
      });
      await sendMessage(chatId, `Hyperliquid ${coin}\n\n${summary}\n\n--- Groq Analysis ---\n${reply.choices[0].message.content}`);
    } catch (err) {
      console.log('HL ERROR:', err);
      lastAnalyse.delete(chatId);
      await sendMessage(chatId, 'Hyperliquid error: ' + err.message + '\n\nTry /hl BTC first to test. If BTC also 429, Render IP is blocked, wait 2 min.');
    }
    return;
  }
  if (msg.text && msg.text.startsWith('/')) return;

  if (msg.photo) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) { await sendMessage(chatId, `Wait ${waitSec} seconds.`); return; }
    try {
      const photo = msg.photo[msg.photo.length - 1];
      const fileLink = await getFileLink(photo.file_id);
      const imgRes = await fetchWithRetry(fileLink, 3);
      const buffer = Buffer.from(await imgRes.arrayBuffer());
      const imageUrl = `data:image/jpeg;base64,${buffer.toString('base64')}`;
      const q = msg.caption || 'Analyse this MT4 chart / photo in detail.';
      const reply = await groq.chat.completions.create({
        model: 'qwen/qwen3.8-27b',
        messages: [{ role: 'system', content: SYSTEM_PHOTO }, { role: 'user', content: [{ type: 'text', text: q }, { type: 'image_url', image_url: { url: imageUrl } }] }],
        temperature: 0.3, max_tokens: 2000,
      });
      await sendMessage(chatId, reply.choices[0].message.content);
    } catch (err) { lastAnalyse.delete(chatId); await sendMessage(chatId, 'Photo error: ' + err.message); }
    return;
  }

  if (msg.document) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) { await sendMessage(chatId, `Wait ${waitSec} seconds.`); return; }
    try {
      const doc = msg.document; const fileName = doc.file_name || 'file';
      if (doc.file_size > 5 * 1024 * 1024) { await sendMessage(chatId, 'File too big, max 5MB.'); return; }
      const fileLink = await getFileLink(doc.file_id);
      const fileRes = await fetchWithRetry(fileLink, 3);
      const buffer = Buffer.from(await fileRes.arrayBuffer());
      let fileText = (await extractFileText(fileName, buffer) || '').trim();
      if (!fileText) { await sendMessage(chatId, 'File empty / no text.'); return; }
      let contentToSend = fileText.slice(-7000);
      const q = msg.caption || 'Analyse this file in detail.';
      const reply = await groq.chat.completions.create({
        model: 'openai/gpt-oss-120b',
        messages: [{ role: 'system', content: SYSTEM_FILE }, { role: 'user', content: `File: ${fileName}\nQuestion: ${q}\n\n${contentToSend}` }],
        temperature: 0.3, max_tokens: 4000,
      });
      await sendMessage(chatId, reply.choices[0].message.content);
    } catch (err) { lastAnalyse.delete(chatId); await sendMessage(chatId, 'File error: ' + err.message); }
    return;
  }

  if (!msg.text) return;
  if (!history.has(chatId)) history.set(chatId, []);
  const msgs = history.get(chatId);
  msgs.push({ role: 'user', content: msg.text });
  if (msgs.length > 20) msgs.splice(0, msgs.length - 20);
  try {
    const reply = await groq.chat.completions.create({
      model: 'openai/gpt-oss-120b',
      messages: [{ role: 'system', content: SYSTEM_TEXT }, ...msgs],
      temperature: 0.3, max_tokens: 4000,
    });
    const answer = reply.choices[0].message.content;
    msgs.push({ role: 'assistant', content: answer });
    await sendMessage(chatId, answer);
  } catch (err) { msgs.pop(); await sendMessage(chatId, 'Groq error: ' + err.message); }
}
console.log('Bot started...');
