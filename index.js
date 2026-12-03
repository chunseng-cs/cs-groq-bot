const TelegramBot = require('node-telegram-bot-api');
const Groq = require('groq-sdk');
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

// Keep Render alive
app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, () => console.log('Server on port ' + PORT));

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Remember chat history per user
const history = new Map();

// Prevent bot from dying on unhandled error
process.on('unhandledRejection', (err) => console.log('Unhandled:', err));
process.on('uncaughtException', (err) => console.log('Uncaught:', err));

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Hi! I am CS Groq Bot. I can chat and analyse coding.\n\nCommands:\n/new - clear memory\n/model - show model\nSend photo = MT4 chart / photo analyse');
});

bot.onText(/\/new/, (msg) => {
  history.delete(msg.chat.id);
  bot.sendMessage(msg.chat.id, 'Memory cleared. New chat started.');
});

bot.onText(/\/model/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Text/Code: openai/gpt-oss-120b\nPhoto/Chart: meta-llama/llama-4-scout-17b-16e-instruct\nRunning on Groq');
});

// ===== PHOTO / MT4 CHART =====
bot.on('photo', async (msg) => {
  const chatId = msg.chat.id;
  bot.sendChatAction(chatId, 'typing');

  try {
    // Take biggest size photo
    const photo = msg.photo[msg.photo.length - 1];
    const fileLink = await bot.getFileLink(photo.file_id);

    // Download photo and convert to base64
    const res = await fetch(fileLink);
    const buffer = Buffer.from(await res.arrayBuffer());
    const base64 = buffer.toString('base64');
    const imageUrl = `data:image/jpeg;base64,${base64}`;

    const userQuestion = msg.caption || 'Analyse this MT4 chart / photo in detail.';

    const reply = await groq.chat.completions.create({
      model: 'meta-llama/llama-4-scout-17b-16e-instruct',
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

    // Save to text history so 120b can continue the chat about this chart
    if (!history.has(chatId)) history.set(chatId, []);
    const msgs = history.get(chatId);
    msgs.push({ role: 'user', content: '[User sent a photo/chart]: ' + userQuestion });
    msgs.push({ role: 'assistant', content: answer });
    if (msgs.length > 20) msgs.splice(0, msgs.length - 20);

    for (let i = 0; i < answer.length; i += 4000) {
      await bot.sendMessage(chatId, answer.slice(i, i + 4000));
    }

  } catch (err) {
    console.log(err);
    bot.sendMessage(chatId, 'Photo error, try again. ' + err.message + '\n\nType /new to start fresh.');
  }
});

bot.on('message', async (msg) => {
  if (!msg.text) return;
  if (msg.text.startsWith('/')) return; // ignore commands
  if (msg.photo) return; // photo handled above

  const chatId = msg.chat.id;
  bot.sendChatAction(chatId, 'typing');

  if (!history.has(chatId)) history.set(chatId, []);
  const msgs = history.get(chatId);
  msgs.push({ role: 'user', content: msg.text });
  // Keep only last 10 messages to save tokens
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

    // Telegram max is 4096 chars, split long code answers
    for (let i = 0; i < answer.length; i += 4000) {
      await bot.sendMessage(chatId, answer.slice(i, i + 4000));
    }

  } catch (err) {
    console.log(err);
    // Remove the failed message so next message is not still too big
    msgs.pop();
    bot.sendMessage(chatId, 'Groq error, try again. ' + err.message + '\n\nYour last message was removed from memory. Type /new to start fresh.');
  }
});

console.log('Bot started...');const TelegramBot = require('node-telegram-bot-api');
const Groq = require('groq-sdk');
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

// Keep Render alive
app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, () => console.log('Server on port ' + PORT));

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Remember chat history per user
const history = new Map();

// Prevent bot from dying on unhandled error
process.on('unhandledRejection', (err) => console.log('Unhandled:', err));
process.on('uncaughtException', (err) => console.log('Uncaught:', err));

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Hi! I am CS Groq Bot. I can chat and analyse coding.\n\nCommands:\n/new - clear memory\n/model - show model');
});

bot.onText(/\/new/, (msg) => {
  history.delete(msg.chat.id);
  bot.sendMessage(msg.chat.id, 'Memory cleared. New chat started.');
});

bot.onText(/\/model/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Model: openai/gpt-oss-120b\nRunning on Groq');
});

bot.on('message', async (msg) => {
  if (!msg.text) return;
  if (msg.text.startsWith('/')) return; // ignore commands

  const chatId = msg.chat.id;
  bot.sendChatAction(chatId, 'typing');

  if (!history.has(chatId)) history.set(chatId, []);
  const msgs = history.get(chatId);
  msgs.push({ role: 'user', content: msg.text });
  // Keep only last 10 messages to save tokens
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

    // Telegram max is 4096 chars, split long code answers
    for (let i = 0; i < answer.length; i += 4000) {
      await bot.sendMessage(chatId, answer.slice(i, i + 4000));
    }

  } catch (err) {
    console.log(err);
    // Remove the failed message so next message is not still too big
    msgs.pop();
    bot.sendMessage(chatId, 'Groq error, try again. ' + err.message + '\n\nYour last message was removed from memory. Type /new to start fresh.');
  }
});

console.log('Bot started...');
