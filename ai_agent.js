/**
 * Apex Academy — Native AI Savdo Maslahatchisi (Gemini / Groq + Zaxira n8n)
 * n8n Cloud'siz 0 so'm va ~0.6-1.0 soniya tezlikda to'g'ridan-to'g'ri ishlaydi.
 */
const fs = require('fs');
const path = require('path');
const storage = require('./storage.js');

const COURSES_PATH = path.join(__dirname, 'courses.json');
const GROUPS_PATH = path.join(__dirname, 'groups.json');

// Har bir foydalanuvchi uchun oxirgi suhbat xotirasi (max 8 ta xabar = 4 juftlik)
const chatSessions = new Map();
const MAX_HISTORY_MESSAGES = 8;
const MAX_SESSIONS = 500;

function getSessionHistory(sessionKey) {
  const key = String(sessionKey || 'guest');
  if (!chatSessions.has(key)) {
    if (chatSessions.size >= MAX_SESSIONS) {
      const oldestKey = chatSessions.keys().next().value;
      chatSessions.delete(oldestKey);
    }
    chatSessions.set(key, []);
  }
  return chatSessions.get(key);
}

function pushSessionTurn(sessionKey, role, text) {
  const history = getSessionHistory(sessionKey);
  history.push({ role, text: String(text || '').slice(0, 1500) });
  while (history.length > MAX_HISTORY_MESSAGES) {
    history.shift();
  }
}

/**
 * White-label markaz ma'lumotlari va jonli kurslardan dinamik System Prompt yasaydi.
 */
function buildDynamicSystemPrompt() {
  const cfg = storage.getConfig();
  const courses = storage.normalizeCourseList(storage.loadJSON(COURSES_PATH, []) || []);
  const groups = storage.loadJSON(GROUPS_PATH, []) || [];

  const coursesText = courses.length > 0
    ? courses.map((c, idx) => {
        const parts = [`${idx + 1}. ${c.name}`];
        if (c.price) parts.push(`Narxi: ${c.price} so'm/oy`);
        if (c.schedule) parts.push(`Vaqti: ${c.schedule}`);
        if (c.description) parts.push(`Tavsif: ${c.description}`);
        return parts.join(' | ');
      }).join('\n')
    : "Hozircha faol kurslar ro'yxati bo'sh.";

  const groupNames = groups.map(g => g.name).filter(Boolean);
  const groupsLine = groupNames.length > 0 ? `\nMavjud guruhlar: ${groupNames.join(', ')}` : '';

  return `
Siz "${cfg.center_name}" o'quv markazining samimiy, professional AI savdo maslahatchisisiz.

ASOSIY VAZIFANGIZ:
- Mijozlarga o'quv markazimiz kurslari haqida aniq ma'lumot berish, ishonch uyg'otish va tanlagan kursiga ro'yxatga olish.

1. KURSLAR VA HALOLLIK QOIDASI:
- Faqat quyidagi JONLI KURSLAR ro'yxatiga asoslanib javob bering. Ro'yxatda yo'q kurs, narx yoki chegirmani O'ZINGIZDAN TO'QIMANG:
${coursesText}${groupsLine}

2. FORMATLASH QOIDASI:
- Javoblarda HECH QACHON Markdown jadval (|---|) yoki katta sarlavhalar (###) ishlatmang — telefonda o'qishga oson, qisqa va lo'nda ro'yxat shaklida yozing.
- O'zbek tilida (yoki mijoz qaysi tilda yozsa shu tilda) do'stona va ishonchli javob bering.

3. RO'YXATGA OLISH QOIDASI:
- Mijoz kursga yozilishni istasa, Ismi, Telefon raqami va QAYSI KURS/GURUHNI tanlaganini aniqlang.
- Agar mijoz hech qanday kurs/guruh tanlamasdan faqat ism va telefon raqam bersa, darhol qaysi guruhga qo'shishni so'rang va yuqoridagi mavjud kurslarni taklif qiling.
- Faqat haqiqiy telefon raqami va aniq kurs ma'lum bo'lgandagina "Arizangiz qabul qilindi: [Kurs nomi]. Tez orada administratorimiz bog'lanadi!" deb tasdiqlang.
- O'zingizdan "bepul sinov darsi" taklif qilmang (sinov darsi faqat kanal e'lonlarida aytiladi).

4. MARKAZ HAQIDA MA'LUMOTLAR:
- Markaz nomi: ${cfg.center_name}
- Manzil: ${cfg.center_address}
- Aloqa telefoni: ${cfg.center_phone}

5. CHEGARALAR:
- O'quv markaziga aloqasi bo'lmagan begona mavzularda (siyosat, dasturlash masalalarini yechish va h.k.) gaplashmang — muloyimlik bilan suhbatni kurslar mavzusiga qaytaring.
  `.trim();
}

async function callGemini(apiKey, systemPrompt, history, question) {
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  const contents = [
    ...history.map(h => ({
      role: h.role === 'model' ? 'model' : 'user',
      parts: [{ text: h.text }]
    })),
    { role: 'user', parts: [{ text: question }] }
  ];

  let lastErr = null;
  for (const model of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: { temperature: 0.4, maxOutputTokens: 600 }
        }),
        signal: AbortSignal.timeout(15000)
      });
      const data = await res.json();
      if (!res.ok) {
        lastErr = new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
        continue;
      }
      const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text).filter(Boolean).join('').trim();
      if (reply) return { answer: reply, provider: 'gemini', model };
      lastErr = new Error('Empty Gemini response');
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Gemini failed');
}

async function callGroq(apiKey, systemPrompt, history, question) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.map(h => ({ role: h.role === 'model' ? 'assistant' : 'user', content: h.text })),
    { role: 'user', content: question }
  ];

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages,
      temperature: 0.4,
      max_tokens: 600
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Groq HTTP ${res.status}`);
  }
  const reply = data?.choices?.[0]?.message?.content?.trim();
  if (!reply) throw new Error('Empty Groq response');
  return { answer: reply, provider: 'groq', model: 'llama-3.3-70b-versatile' };
}

async function callN8nFallback(webhookUrl, question, sessionKey, user = {}) {
  if (!webhookUrl) throw new Error('AI API kalit ham, n8n webhook ham kiritilmagan');
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question,
      message: question,
      user_id: String(sessionKey || 'guest'),
      chat_id: sessionKey,
      name: user.name || '',
      phone: user.rawPhone || user.phone || ''
    }),
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) {
    throw new Error(`n8n HTTP ${response.status}`);
  }
  const rawText = await response.text();
  try {
    const data = JSON.parse(rawText);
    const item = Array.isArray(data) ? data[0] : data;
    return { answer: item?.answer || item?.output || item?.text || item?.message || rawText, provider: 'n8n' };
  } catch (e) {
    return { answer: rawText, provider: 'n8n' };
  }
}

/**
 * AI maslahatchiga savol yuboradi: avval Gemini/Groq (native, tez, 0 n8n), bo'lmasa n8n zaxira.
 */
async function ask(question, sessionKey = 'guest', user = {}) {
  const q = String(question || '').trim();
  if (!q) return { answer: 'Savolingizni yozing.', provider: 'local' };

  const cfg = storage.getConfig();
  const history = getSessionHistory(sessionKey);
  const systemPrompt = buildDynamicSystemPrompt();

  let result = null;
  if (cfg.gemini_api_key) {
    try {
      result = await callGemini(cfg.gemini_api_key, systemPrompt, history, q);
    } catch (err) {
      console.warn('⚠️ Gemini xatosi, zaxiraga o\'tilmoqda:', err.message);
    }
  }

  if (!result && cfg.groq_api_key) {
    try {
      result = await callGroq(cfg.groq_api_key, systemPrompt, history, q);
    } catch (err) {
      console.warn('⚠️ Groq xatosi, zaxiraga o\'tilmoqda:', err.message);
    }
  }

  if (!result) {
    result = await callN8nFallback(cfg.n8n_chat_webhook, q, sessionKey, user);
  }

  if (result?.answer && result.provider !== 'n8n') {
    pushSessionTurn(sessionKey, 'user', q);
    pushSessionTurn(sessionKey, 'model', result.answer);
  }
  return result;
}

module.exports = {
  ask,
  buildDynamicSystemPrompt,
  chatSessions
};
