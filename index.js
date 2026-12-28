const Groq = require('groq-sdk');
const express = require('express');

let pdfParse = null, mammoth = null, AdmZip = null;
try { pdfParse = require('pdf-parse'); } catch (e) { console.log('pdf-parse not installed, PDF disabled:', e.message); }
try { mammoth = require('mammoth'); } catch (e) { console.log('mammoth not installed, DOCX disabled'); }
try { AdmZip = require('adm-zip'); } catch (e) { console.log('adm-zip not installed, PPTX/XLSX disabled'); }

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
  timeout: 60000,
  maxRetries: 3
});
const history = new Map();

// ===== 1 MIN LIMIT FOR ANALYSIS =====
const lastAnalyse = new Map(); // chatId -> timestamp
const ANALYSE_COOLDOWN_MS = 60 * 1000; // 60 seconds

function checkCooldown(chatId) {
  const now = Date.now();
  const last = lastAnalyse.get(chatId) || 0;
  const diff = now - last;
  if (diff < ANALYSE_COOLDOWN_MS) {
    return Math.ceil((ANALYSE_COOLDOWN_MS - diff) / 1000);
  }
  lastAnalyse.set(chatId, now);
  return 0;
}

const SYSTEM_TEXT = 'You are CS Groq Bot, a senior coding assistant powered by Groq with model openai/gpt-oss-120b. You are NOT ChatGPT, NOT GPT-4. You CAN provide general educational information about trading, scalping strategies, indicators, risk management, coding, and general chat like hello / how are you. This is educational only, not personalized financial advice. Never refuse with "I am sorry but I cant help". If user asks for guaranteed profit, explain risk and give an educational strategy instead of refusing. When user sends code, analyse it: 1. What it does 2. Bugs / errors 3. How to fix, with corrected code 4. How to improve. Be precise, use code blocks. Answer in same language as user, but keep code in English.';
const SYSTEM_FILE = 'You are CS Groq Bot, a senior coding assistant powered by Groq with model openai/gpt-oss-120b. You are NOT ChatGPT, NOT GPT-4. You CAN provide general educational information about trading, scalping, indicators, risk management. This is educational only, not personalized financial advice. Never refuse with "I am sorry but I cant help". When user sends a file: 1. What it is, file type and structure 2. Key findings / summary 3. If it is code: bugs, how to fix with corrected code 4. If it is CSV / tickdata: trend, key levels, pattern, summary stats 5. If it is PDF / DOCX / PPTX: summarise slide by slide / section by section, key points. Be precise, use code blocks for code. Answer in same language as user, but keep code in English.';
const SYSTEM_PHOTO = 'You are CS Groq Bot, expert MT4 chart analyst. You CAN provide general educational trading analysis. This is educational only, not personalized financial advice. Never refuse with "I am sorry but I cant help". When user sends MT4 chart: 1. Pair, timeframe, current price, trend (up/down/sideways) 2. Key support / resistance levels with exact price 3. Indicators you can see (MA, RSI, MACD, Bollinger, etc) and what they say 4. Candlestick pattern 5. Best trade idea: BUY/SELL/WAIT, entry, SL, TP, reason. Be precise with prices. If it is not a chart, describe what you see in photo in detail and answer user question. Answer in same language as user.';
const SYSTEM_HL = 'You are a senior order-flow analyst. Analyse Hyperliquid perp data for MT4 trader. Note: GOLD on Hyperliquid = XAUUSD on MT4, price may differ by a few dollars, use levels as zones not exact MT4 price. Output: 1. Bias LONG/SHORT/WAIT 2. Why: funding, OI, DOM imbalance, walls 3. Key wall support/resistance 4. Risk / invalidation 5. What to watch next. Educational only, not financial advice. Be precise, short. Answer in same language as user.';

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function tg(method, body, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetchWithTimeout(`https://api.telegram.org/bot${TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, 15000);
      const data = await res.json();
      if (!data.ok) console.log('Telegram API error:', method, data);
      return data;
    } catch (e) {
      lastErr = e;
      console.log(`tg ${method} try ${i} failed:`, e.message, e.cause?.code || '');
      if (i < tries) await new Promise(r => setTimeout(r, 2000 * i));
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
    } catch (e) {
      lastErr = e;
      console.log(`Fetch try ${i} failed:`, e.message, e.cause?.code || '');
      await new Promise(r => setTimeout(r, 2000 * i));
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

function extractTextFromXml(xml) {
  const matches = xml.match(/<(a:t|w:t)[^>]*>([^<]+)<\/(a:t|w:t)>/g) || [];
  return matches.map(m => m.replace(/<[^>]+>/g, '')).join(' ');
}

async function extractFileText(fileName, buffer) {
  const lower = (fileName || '').toLowerCase();
  const ext = lower.split('.').pop();
  if (['txt', 'csv', 'json', 'md', 'log', 'js', 'ts', 'py', 'html', 'xml', 'mq5', 'mq4', 'mql5'].includes(ext)) {
    return buffer.toString('utf-8');
  }
  if (ext === 'pdf') {
    if (!pdfParse) return '(PDF support not installed on server, admin needs to add pdf-parse to package.json)';
    const data = await pdfParse(buffer);
    return data.text || '(PDF has no extractable text, maybe it is scanned image)';
  }
  if (ext === 'docx') {
    if (!mammoth) return '(DOCX support not installed, admin needs to add mammoth)';
    try {
      const result = await mammoth.extractRawText({ buffer });
      return result.value;
    } catch (e) {
      console.log('mammoth failed, fallback to zip xml:', e.message);
    }
  }
  if (ext === 'pptx') {
    if (!AdmZip) return '(PPTX support not installed, admin needs to add adm-zip)';
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    let allText = '';
    const slides = entries.filter(e => e.entryName.match(/ppt\/slides\/slide\d+\.xml/));
    slides.sort((a, b) => {
      const na = parseInt(a.entryName.match(/slide(\d+)/)[1]);
      const nb = parseInt(b.entryName.match(/slide(\d+)/)[1]);
      return na - nb;
    });
    slides.forEach((entry, idx) => {
      const xml = entry.getData().toString('utf-8');
      const text = extractTextFromXml(xml);
      if (text.trim()) allText += `\n--- Slide ${idx + 1} ---\n${text}\n`;
    });
    const notes = entries.filter(e => e.entryName.match(/ppt\/notesSlides\/notesSlide\d+\.xml/));
    notes.forEach(entry => {
      const xml = entry.getData().toString('utf-8');
      const text = extractTextFromXml(xml);
      if (text.trim()) allText += `\n[Notes] ${text}\n`;
    });
    return allText || '(PPTX has no extractable text)';
  }
  if (ext === 'docx' || ext === 'doc') {
    if (!AdmZip) return '(DOC support not installed, admin needs to add adm-zip)';
    try {
      const zip = new AdmZip(buffer);
      const docXml = zip.getEntry('word/document.xml');
      if (docXml) return extractTextFromXml(docXml.getData().toString('utf-8'));
    } catch (e) {}
    return '(Could not extract DOC text, please convert to DOCX or PDF)';
  }
  if (ext === 'xlsx') {
    if (!AdmZip) return '(XLSX support not installed, admin needs to add adm-zip)';
    try {
      const zip = new AdmZip(buffer);
      let text = '';
      const shared = zip.getEntry('xl/sharedStrings.xml');
      if (shared) text += extractTextFromXml(shared.getData().toString('utf-8')) + '\n';
      const sheets = zip.getEntries().filter(e => e.entryName.match(/xl\/worksheets\/sheet\d+\.xml/));
      sheets.forEach((s, idx) => {
        text += `\n--- Sheet ${idx + 1} ---\n`;
        text += extractTextFromXml(s.getData().toString('utf-8'));
      });
      return text;
    } catch (e) {
      return '(Could not extract XLSX)';
    }
  }
  return buffer.toString('utf-8');
}

// ===== Hyperliquid =====
async function hlInfo(body) {
  const res = await fetchWithTimeout('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, 15000);
  if (!res.ok) throw new Error('Hyperliquid HTTP ' + res.status);
  return res.json();
}

function summarizeBook(book, levels = 15) {
  const bids = (book.levels?.[0] || []).slice(0, levels);
  const asks = (book.levels?.[1] || []).slice(0, levels);
  const bidVol = bids.reduce((s,x)=>s+parseFloat(x.sz),0);
  const askVol = asks.reduce((s,x)=>s+parseFloat(x.sz),0);
  const bestBid = bids[0], bestAsk = asks[0];
  const mid = bestBid && bestAsk ? (parseFloat(bestBid.px)+parseFloat(bestAsk.px))/2 : null;
  const imbalance = (bidVol+askVol) ? ((bidVol-askVol)/(bidVol+askVol)*100).toFixed(1) : '0';
  const topBidWall = [...bids].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];
  const topAskWall = [...asks].sort((a,b)=>parseFloat(b.sz)-parseFloat(a.sz))[0];
  return { bids, asks, bidVol, askVol, mid, imbalance, topBidWall, topAskWall };
}

async function getHyperliquidSummary(coin = 'GOLD') {
  coin = coin.toUpperCase();
  const [metaCtx, book] = await Promise.all([
    hlInfo({ type: 'metaAndAssetCtxs' }),
    hlInfo({ type: 'l2Book', coin })
  ]);
  const universe = metaCtx[0].universe;
  const ctxs = metaCtx[1];
  const idx = universe.findIndex(u => u.name === coin);
  if (idx === -1) throw new Error(`Coin ${coin} not found. Try GOLD, BTC, ETH, SOL, HYPE`);
  const ctx = ctxs[idx];
  const s = summarizeBook(book, 15);
  return `Coin: ${coin} (Hyperliquid Perp)
Mark Price: ${ctx.markPx}
Oracle Price: ${ctx.oraclePx}
Mid DOM Price: ${s.mid ? s.mid.toFixed(2) : '-'}
Funding Rate (hourly): ${ctx.funding}
Open Interest: ${ctx.openInterest}
24h Volume USD: ${ctx.dayNtlVlm}
Premium: ${ctx.premium}

DOM Top 15 Levels:
Bid Volume: ${s.bidVol.toFixed(2)} | Ask Volume: ${s.askVol.toFixed(2)}
Imbalance: ${s.imbalance}% (positive = more bids, negative = more asks)
Biggest Bid Wall: ${s.topBidWall?.px} size ${s.topBidWall?.sz}
Biggest Ask Wall: ${s.topAskWall?.px} size ${s.topAskWall?.sz}

Top Bids: ${s.bids.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}
Top Asks: ${s.asks.slice(0,5).map(x=>`${x.px} x ${x.sz}`).join(' | ')}`;
}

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
      console.log('Setting webhook try ' + i);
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

async function handleUpdate(update) {
  const msg = update.message;
  if (!msg) return;
  const chatId = msg.chat.id;

  if (msg.text === '/start') {
    await sendMessage(chatId, 'Hi! I am CS Groq Bot.\n\nCommands:\n/gold - Hyperliquid GOLD analysis (1x per 60s)\n/hl BTC - Hyperliquid BTC analysis\n/hl ETH - Hyperliquid ETH analysis\n/new - clear memory\n/model - show model\nSend photo = MT4 chart analyse\nSend file = txt, csv, pdf, docx, pptx, xlsx analyse');
    return;
  }
  if (msg.text === '/new') {
    history.delete(chatId);
    await sendMessage(chatId, 'Memory cleared. New chat started.');
    return;
  }
  if (msg.text === '/model') {
    await sendMessage(chatId, 'Text/Code/File/Hyperliquid: openai/gpt-oss-120b\nPhoto/Chart: qwen/qwen3.8-27b\nRunning on Groq\nAnalysis limit: 1x per 60 seconds');
    return;
  }

  // ===== HYPERLIQUID /gold /hl =====
  if (msg.text && (msg.text.startsWith('/gold') || msg.text.startsWith('/hl'))) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) {
      await sendMessage(chatId, `Wait ${waitSec} seconds. Groq limit: 1 analysis per 60 seconds.`);
      return;
    }
    const coin = msg.text.startsWith('/gold') ? 'GOLD' : (msg.text.split(' ')[1] || 'BTC').toUpperCase();
    try {
      await sendMessage(chatId, `Fetching Hyperliquid ${coin} DOM + Funding + OI...`);
      const summary = await getHyperliquidSummary(coin);
      console.log(summary);
      const reply = await groq.chat.completions.create({
        model: 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: SYSTEM_HL },
          { role: 'user', content: summary }
        ],
        temperature: 0.2,
        max_tokens: 1500,
      });
      await sendMessage(chatId, `Hyperliquid ${coin}\n\n${summary}\n\n--- Groq Analysis ---\n${reply.choices[0].message.content}`);
    } catch (err) {
      console.log('HL ERROR:', err);
      lastAnalyse.delete(chatId); // if fail, allow retry immediately
      await sendMessage(chatId, 'Hyperliquid error: ' + err.message);
    }
    return;
  }

  if (msg.text && msg.text.startsWith('/')) return;

  if (msg.photo) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) {
      await sendMessage(chatId, `Wait ${waitSec} seconds. Groq limit: 1 analysis per 60 seconds.`);
      return;
    }
    try {
      const photo = msg.photo[msg.photo.length - 1];
      const fileLink = await getFileLink(photo.file_id);
      const imgRes = await fetchWithRetry(fileLink, 3);
      const buffer = Buffer.from(await imgRes.arrayBuffer());
      const base64 = buffer.toString('base64');
      const imageUrl = `data:image/jpeg;base64,${base64}`;
      const userQuestion = msg.caption || 'Analyse this MT4 chart / photo in detail.';
      const reply = await groq.chat.completions.create({
        model: 'qwen/qwen3.8-27b',
        messages: [
          { role: 'system', content: SYSTEM_PHOTO },
          { role: 'user', content: [ { type: 'text', text: userQuestion }, { type: 'image_url', image_url: { url: imageUrl } } ] }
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
      lastAnalyse.delete(chatId);
      await sendMessage(chatId, 'Photo error, try again. ' + (err.message || err));
    }
    return;
  }

  if (msg.document) {
    const waitSec = checkCooldown(chatId);
    if (waitSec > 0) {
      await sendMessage(chatId, `Wait ${waitSec} seconds. Groq limit: 1 analysis per 60 seconds.`);
      return;
    }
    try {
      const doc = msg.document;
      const fileName = doc.file_name || 'file';
      if (doc.file_size > 5 * 1024 * 1024) {
        await sendMessage(chatId, 'File too big, max 5MB.');
        return;
      }
      const fileLink = await getFileLink(doc.file_id);
      const fileRes = await fetchWithRetry(fileLink, 3);
      const buffer = Buffer.from(await fileRes.arrayBuffer());
      let fileText = await extractFileText(fileName, buffer);
      fileText = (fileText || '').trim();
      if (!fileText) {
        await sendMessage(chatId, 'File is empty or no text found.');
        return;
      }
      const MAX_CHARS = 7000;
      let truncatedNote = '';
      let contentToSend = fileText;
      if (fileText.length > MAX_CHARS) {
        contentToSend = fileText.slice(-MAX_CHARS);
        truncatedNote = `\n\n[NOTE: File was ${fileText.length} chars, truncated to last ${MAX_CHARS} chars.]`;
      }
      const userQuestion = msg.caption || 'Analyse this file in detail.';
      const reply = await groq.chat.completions.create({
        model: 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: SYSTEM_FILE },
          { role: 'user', content: `File: ${fileName}\nQuestion: ${userQuestion}\n\n--- FILE CONTENT START ---\n${contentToSend}\n--- FILE CONTENT END ---${truncatedNote}` }
        ],
        temperature: 0.3,
        max_tokens: 4000,
      });
      const answer = reply.choices[0].message.content;
      if (!history.has(chatId)) history.set(chatId, []);
      const msgs = history.get(chatId);
      msgs.push({ role: 'user', content: `[User sent file ${fileName}]: ${userQuestion}` });
      msgs.push({ role: 'assistant', content: answer });
      if (msgs.length > 20) msgs.splice(0, msgs.length - 20);
      await sendMessage(chatId, answer);
    } catch (err) {
      console.log('DOCUMENT ERROR FULL:', err);
      lastAnalyse.delete(chatId);
      await sendMessage(chatId, 'File error, try again. ' + (err.message || err));
    }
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
      messages: [ { role: 'system', content: SYSTEM_TEXT }, ...msgs ],
      temperature: 0.3,
      max_tokens: 4000,
    });
    const answer = reply.choices[0].message.content;
    msgs.push({ role: 'assistant', content: answer });
    await sendMessage(chatId, answer);
  } catch (err) {
    console.log(err);
    msgs.pop();
    await sendMessage(chatId, 'Groq error, try again. ' + err.message);
  }
}

console.log('Bot started...');
