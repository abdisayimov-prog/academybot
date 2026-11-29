/**
 * White-label Academy Platform - 24/7 Cloud Runner (Render, Railway, Koyeb, VPS)
 * Bir vaqtning o'zida Web App serverini va Telegram Botni bitta jarayonda yurgizadi.
 */
const https = require('https');
const storage = require('./storage.js');

const envUpdates = {};
if (process.env.BOT_TOKEN) envUpdates.bot_token = process.env.BOT_TOKEN.trim();
if (process.env.BOT_USERNAME) envUpdates.bot_username = process.env.BOT_USERNAME.trim();
const publicUrl = process.env.WEB_APP_URL ||
                  (process.env.RENDER_EXTERNAL_URL ? process.env.RENDER_EXTERNAL_URL : null) ||
                  (process.env.RAILWAY_STATIC_URL ? `https://${process.env.RAILWAY_STATIC_URL}` : null);
if (publicUrl) envUpdates.web_app_url = publicUrl.replace(/\/$/, '');
if (process.env.ADMIN_CHAT_ID) envUpdates.admin_chat_id = Number(process.env.ADMIN_CHAT_ID);
if (process.env.GOOGLE_SHEET_URL) envUpdates.google_sheet_url = process.env.GOOGLE_SHEET_URL.trim();

if (Object.keys(envUpdates).length > 0) {
  storage.saveConfig(envUpdates);
}

const config = storage.getConfig();
const botToken = config.bot_token;
const resolvedUrl = config.web_app_url;

console.log(`🚀 ${config.center_name} (@${config.bot_username}) 24/7 Cloud Runner ishga tushmoqda...`);

// Telegram Bot Menu Button ni avtomatik yangilash
if (botToken && resolvedUrl) {
  const cleanUrl = resolvedUrl.replace(/\/$/, '');
  console.log(`🌐 Doimiy Web App URL aniqlandi: ${cleanUrl}`);
  const menuText = `📱 ${(config.center_name || 'Ilova').slice(0, 18)}`;
  const payload = JSON.stringify({
    menu_button: {
      type: 'web_app',
      text: menuText,
      web_app: { url: cleanUrl }
    }
  });
  const req = https.request({
    hostname: 'api.telegram.org',
    port: 443,
    path: `/bot${botToken}/setChatMenuButton`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  }, (res) => {
    console.log(`⚡ Telegram Bot Menu Button muvaffaqiyatli bog'landi! (Status: ${res.statusCode})`);
  });
  req.on('error', (err) => console.error('Telegram menu yangilashda xato:', err.message));
  req.write(payload);
  req.end();
}

// 1. Web App Serverini ishga tushirish (server.js)
require('./server.js');

// 2. Telegram Bot Controllerini ishga tushirish (bot.js)
require('./bot.js');

console.log(`✅ ${config.center_name} Web App va Telegram Bot 24/7 rejimda muvaffaqiyatli ishga tushdi!`);
