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

const resetKeyboard = {
  reply_markup: {
    inline_keyboard: [
      [{ text: 'Reset /new', callback_data: 'reset' }]
    ]
  }
};

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Hi! I am CS Groq Bot. I can chat and analyse coding.\n\nCommands:\n/new - clear memory\n/model - show model', resetKeyboard);
});

bot.onText(/\/new/, (msg) => {
  history.delete(msg.chat.id);
  bot.sendMessage(msg.chat.id, 'Memory cleared. New chat started.', resetKeyboard);
});

bot.onText(/\/model/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Model: openai/gpt-oss-120b\nRunning on Groq', resetKeyboard);
});

// Handle Reset button press
bot.on('callback_query', async (query) => {
  if (query.data === 'reset') {
    history.delete(query.message.chat.id);
    await bot.answerCallbackQuery(query.id, { text: 'Memory cleared' });
    await bot.sendMessage(query.message.chat.id, 'Memory cleared. New chat started. Send your small code now.', resetKeyboard);
  }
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
      const isLast = (i + 4000 >= answer.length);
      await bot.sendMessage(chatId, answer.slice(i, i + 4000), isLast ? resetKeyboard : undefined);
    }

  } catch (err) {
    console.log(err);
    // Remove the failed message so next message is not still too big
    msgs.pop();
    bot.sendMessage(chatId, 'Groq error, try again. ' + err.message + '\n\nYour last message was removed from memory so it will not block you. Press Reset to start fresh.', resetKeyboard);
  }
});

console.log('Bot started...');
