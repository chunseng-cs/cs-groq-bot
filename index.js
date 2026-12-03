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

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Hi! I am Groq AI. Just chat with me.\n\nCommands:\n/new - clear memory\n/model - change model');
});

bot.onText(/\/new/, (msg) => {
  history.delete(msg.chat.id);
  bot.sendMessage(msg.chat.id, 'Memory cleared. New chat started.');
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
      model: 'llama-3.3-70b-versatile', // fast + smart, free
      messages: [
        { role: 'system', content: 'You are a helpful assistant in Telegram. Answer short, clear, in the same language as user.' },
        ...msgs
      ],
      temperature: 0.7,
      max_tokens: 1000,
    });

    const answer = reply.choices[0].message.content;
    msgs.push({ role: 'assistant', content: answer });
    bot.sendMessage(chatId, answer);

  } catch (err) {
    console.log(err);
    bot.sendMessage(chatId, 'Groq error, try again. ' + err.message);
  }
});

console.log('Bot started...');