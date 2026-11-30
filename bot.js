/**
 * Apex Academy Telegram Bot Controller (Masterplan 2.0)
 * 1. /start bosilganda kontakt (telefon raqam) so'raydi
 * 2. Raqam bo'yicha O'qituvchi yoki O'quvchini avtomatik aniqlaydi (0 token, xavfsiz)
 * 3. O'qituvchini darhol Ustoz Paneliga, o'quvchini O'quvchi Ilovasiga yo'naltiradi
 * 4. To'lov cheklarini tasdiqlash / rad etish (Human-in-the-loop callback queries)
 * 5. Foydalanuvchi chatId xaritasini saqlash (Davomat xabarnomalari uchun)
 */
const https = require('https');
const fs = require('fs');
const path = require('path');
const storage = require('./storage.js');
const aiAgent = require('./ai_agent.js');

const TEACHERS_PATH = path.join(__dirname, 'teachers.json');
const RECEIPTS_PATH = path.join(__dirname, 'receipts.json');
const USERS_PATH = path.join(__dirname, 'users.json');
const COURSES_PATH = path.join(__dirname, 'courses.json');
const GROUPS_PATH = path.join(__dirname, 'groups.json');

const { cleanPhone, loadJSON, saveJSON } = storage;

// Ro'yxatdan o'tgan foydalanuvchilar chat_id lari (tezkor xotira sessiyasi)
const authorizedUsers = new Set();
// Kanal tugmalaridan (?start=mock / ?start=enroll) kelgan kutilayotgan harakatlar
const pendingActions = new Map();
// Suhbat davomida tilga olingan oxirgi kurs nomi (chatId -> courseName)
const lastCourseByChat = new Map();
// Kurs tanlamasdan ism/telefon berganlar (chatId -> { name, phone, courses })
const pendingCourseSelection = new Map();

function detectCourseFromText(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return null;
  const courses = loadJSON(COURSES_PATH, []);
  if (Array.isArray(courses)) {
    const exact = courses.find(c => {
      const cn = String(c?.name || '').trim().toLowerCase();
      return cn && (lower.includes(cn) || cn.split(/\s+/).some(w => w.length >= 3 && lower.includes(w)));
    });
    if (exact) return exact.name;
  }
  const groups = loadJSON(GROUPS_PATH, []);
  if (Array.isArray(groups)) {
    const grp = groups.find(g => {
      const gn = String(g?.name || '').trim().toLowerCase();
      const gc = String(g?.course || '').trim().toLowerCase();
      return (gc && lower.includes(gc)) || (gn && lower.includes(gn));
    });
    if (grp) return grp.course || grp.name;
  }
  return null;
}

async function enrollBotStudentIntoCourse(chatId, name, phone, course) {
  const localPort = process.env.PORT || 3000;
  const targets = [`http://127.0.0.1:${localPort}/api/enroll`];
  if (config.web_app_url) targets.push(`${config.web_app_url.replace(/\/$/, '')}/api/enroll`);

  for (const endpoint of targets) {
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name || "O'quvchi",
          phone,
          course,
          chatId,
          source: 'n8n',
          skipSheetSync: true
        })
      });
      if (r.ok) {
        const j = await r.json().catch(() => ({}));
        lastCourseByChat.delete(Number(chatId));
        pendingCourseSelection.delete(Number(chatId));
        return j;
      }
    } catch (e) {}
  }
  return null;
}

async function askBotUserToChooseCourse(chatId, name, phone) {
  const courses = (loadJSON(COURSES_PATH, []) || []).map(c => c?.name).filter(Boolean);
  pendingCourseSelection.set(Number(chatId), { name, phone, courses });

  if (courses.length === 0) {
    await sendMessage(chatId, "Siz hali kurs yoki guruh tanlamadingiz. Qaysi guruhga (kursga) qo'shib qo'yay? Iltimos, kurs nomini yozing:");
    return;
  }

  const inline_keyboard = courses.slice(0, 8).map((cName, idx) => ([
    { text: `📚 ${cName}`, callback_data: `pick_course_${idx}` }
  ]));
  await sendMessage(
    chatId,
    "Guruh tanlamadingiz! Qaysi guruhga (kursga) qo'shib qo'yay? 👇\n\nQuyidagilardan birini tanlang yoki nomini yozing:",
    { inline_keyboard }
  );
}

async function autoEnrollFromBotChat(chatId, text, aiReply, authorizedUser) {
  const detectedFromUser = detectCourseFromText(text);
  const detectedFromReply = detectCourseFromText(aiReply);
  if (detectedFromUser) lastCourseByChat.set(Number(chatId), detectedFromUser);

  const phoneMatch = String(text || '').match(/(?:\+?998[\s-]?)?(?:90|91|93|94|95|97|98|99|88|33|77)[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|\b\d{9}\b/);
  const isConfirmed = /(ro['’`]?yxatga.*(olindi|qo['’`]?sh)|ro['’`]?yxatdan\s*o['’`]?t|arizangiz\s*qabul|qabul\s*qilindi|guruhga.*qo['’`]?sh|administrator.*bog['’`]?lan)/i.test(String(aiReply || ''));
  if (!isConfirmed && !phoneMatch) return;

  const phone = phoneMatch ? phoneMatch[0].replace(/[^\d+]/g, '') : (authorizedUser.rawPhone || authorizedUser.phone || '');
  if (!phone) return;

  const course = detectedFromUser || lastCourseByChat.get(Number(chatId)) || detectedFromReply;
  if (!course) {
    await askBotUserToChooseCourse(chatId, authorizedUser.name || "O'quvchi", phone);
    return;
  }

  await enrollBotStudentIntoCourse(chatId, authorizedUser.name || "O'quvchi", phone, course);
}

/**
 * Telegram chatId orqali users.json dan foydalanuvchini topadi.
 */
function findUserByChatId(chatId) {
  const users = loadJSON(USERS_PATH, {});
  for (const phone in users) {
    if (Number(users[phone]?.chatId) === Number(chatId)) {
      return { phone, ...users[phone] };
    }
  }
  return null;
}

/**
 * Role, telefon, ism va ixtiyoriy action bilan Mini App havolasini yasaydi.
 */
function buildAppUrl(role, phone, name, action = '') {
  const base = `${config.web_app_url}?role=${encodeURIComponent(role)}&phone=${encodeURIComponent(phone || '')}&name=${encodeURIComponent(name || '')}`;
  return action ? `${base}&action=${encodeURIComponent(action)}` : base;
}

let config = {};

function loadConfig() {
  config = storage.getConfig();
}
loadConfig();

function saveConfig() {
  storage.saveConfig({ admin_chat_id: config.admin_chat_id });
}

function loadTeachers() {
  return loadJSON(TEACHERS_PATH, []);
}

// Ro'yxatdan o'tgan foydalanuvchilarni xotiraga yuklash
function loadAuthorizedUsers() {
  if (config.admin_chat_id) {
    authorizedUsers.add(Number(config.admin_chat_id));
  }
  const users = loadJSON(USERS_PATH, {});
  for (const phone in users) {
    if (users[phone]?.chatId) {
      authorizedUsers.add(Number(users[phone].chatId));
    }
  }
}
loadAuthorizedUsers();

// Foydalanuvchi avval telefon berganmi yoki yo'qligini tekshirish
function getAuthorizedUser(chatId) {
  const numId = Number(chatId);
  const users = loadJSON(USERS_PATH, {});
  for (const phone in users) {
    if (Number(users[phone]?.chatId) === numId) {
      authorizedUsers.add(numId);
      return users[phone];
    }
  }
  if (config.admin_chat_id && numId === Number(config.admin_chat_id)) {
    authorizedUsers.add(numId);
    return { chatId: numId, name: 'Admin', rawPhone: '', role: 'teacher' };
  }
  if (authorizedUsers.has(numId)) {
    return { chatId: numId, name: 'Foydalanuvchi', rawPhone: '', role: 'student' };
  }
  return null;
}

// Savolni Native AI Agent (Gemini / Groq) yoki zaxira n8n ga uzatish
async function forwardToN8n(question, chatId, user = {}) {
  const result = await aiAgent.ask(question, chatId, user);
  const reply = result?.answer || '';
  return String(reply)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
}

function telegramRequest(method, data = {}) {
  loadConfig();
  return new Promise((resolve, reject) => {
    if (!config.bot_token) {
      return reject(new Error('Bot token kiritilmagan!'));
    }

    const payload = JSON.stringify(data);
    const options = {
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${config.bot_token}/${method}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          resolve({ ok: false, error: body });
        }
      });
    });

    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// Xabar yuborish (HTML xato bersa oddiy matn sifatida qayta yuboradi)
async function sendMessage(chatId, text, replyMarkup = null) {
  const data = {
    chat_id: chatId,
    text: text,
    parse_mode: 'HTML'
  };
  if (replyMarkup) {
    data.reply_markup = replyMarkup;
  }
  const res = await telegramRequest('sendMessage', data);
  if (!res.ok && res.description && res.description.includes('parse entities')) {
    delete data.parse_mode;
    return telegramRequest('sendMessage', data);
  }
  return res;
}

// Xabarni tahrirlash (Edit message)
async function editMessageText(chatId, messageId, text, replyMarkup = null) {
  const data = {
    chat_id: chatId,
    message_id: messageId,
    text: text,
    parse_mode: 'HTML'
  };
  if (replyMarkup) {
    data.reply_markup = replyMarkup;
  }
  return telegramRequest('editMessageText', data);
}

// Callback Query ga javob berish (Popup bildirishnoma)
async function answerCallbackQuery(callbackQueryId, text = '', showAlert = false) {
  return telegramRequest('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text: text,
    show_alert: showAlert
  });
}

// Long Polling orqali yangi xabarlarni qabul qilish
let offset = 0;
async function pollUpdates() {
  try {
    const res = await telegramRequest('getUpdates', {
      offset: offset,
      timeout: 25,
      allowed_updates: ['message', 'callback_query']
    });

    if (res.ok && res.result && res.result.length > 0) {
      for (const update of res.result) {
        offset = update.update_id + 1;
        await handleUpdate(update);
      }
    }
  } catch (err) {
    await new Promise(r => setTimeout(r, 3000));
  }
  setImmediate(pollUpdates);
}

// Xabarlar va Callback Query larni boshqarish
async function handleUpdate(update) {
  await storage.ensureSynced();
  loadConfig(); // Har safar eng so'nggi konfiguratsiyani o'qish

  // ========================================================
  // 1. INLINE TUGMALAR (CALLBACK QUERY) — TO'LOV CHEKLARINI TASDIQLASH
  // ========================================================
  if (update.callback_query) {
    const cq = update.callback_query;
    const data = cq.data || '';
    const adminUser = cq.from.first_name || 'Admin';
    const message = cq.message;

    // 0) Agar foydalanuvchi guruh/kurs tanlash tugmasini bosgan bo'lsa
    if (data.startsWith('pick_course_')) {
      const idx = parseInt(data.replace('pick_course_', ''), 10);
      const pending = pendingCourseSelection.get(Number(message.chat.id));
      const courses = pending?.courses || (loadJSON(COURSES_PATH, []) || []).map(c => c?.name).filter(Boolean);
      const chosenCourse = courses[idx];
      if (!pending || !chosenCourse) {
        await answerCallbackQuery(cq.id, 'Kurs tanlash muddati tugagan, iltimos kurs nomini yozing.', true);
        return;
      }
      const resEnroll = await enrollBotStudentIntoCourse(message.chat.id, pending.name, pending.phone, chosenCourse);
      await answerCallbackQuery(cq.id, `✅ ${chosenCourse} guruhiga qo'shildingiz!`, false);
      const groupName = resEnroll?.assignedGroup || chosenCourse;
      await editMessageText(
        message.chat.id,
        message.message_id,
        `✅ <b>Muvaffaqiyatli ro'yxatdan o'tdingiz!</b>\n\n📚 <b>Kurs:</b> ${chosenCourse}\n👥 <b>Guruh:</b> ${groupName}\n📞 <b>Telefon:</b> ${pending.phone}`
      );
      return;
    }

    // A) To'lov chekini TASDIQLASH
    if (data.startsWith('approve_receipt_')) {
      const receiptId = data.replace('approve_receipt_', '');
      let receipts = loadJSON(RECEIPTS_PATH, []);
      const receipt = receipts.find(r => r.receiptId === receiptId);

      if (receipt) {
        receipt.status = 'Tasdiqlandi';
        receipt.approvedBy = adminUser;
        receipt.approvedAt = new Date().toISOString();
        saveJSON(RECEIPTS_PATH, receipts, 'receipts');

        await answerCallbackQuery(cq.id, `✅ Chek #${receiptId} muvaffaqiyatli TASDIQLANDI!`, false);

        // Admindagi xabarni yangilash (Tugmalarni olib tashlash)
        const baseText = message.caption || message.text || '';
        const updatedAdminText = `
${baseText}

━━━━━━━━━━━━━━━━━━━━━━
✅ <b>TASDIQLANDI!</b>
👤 <b>Tasdiqladi:</b> ${adminUser}
⏰ <b>Vaqti:</b> ${new Date().toLocaleTimeString('uz-UZ')}
📊 <b>Holati:</b> To'landi (Jadval yangilandi)
        `.trim();

        if (message.caption !== undefined) {
          await telegramRequest('editMessageCaption', {
            chat_id: message.chat.id,
            message_id: message.message_id,
            caption: updatedAdminText,
            parse_mode: 'HTML'
          });
        } else {
          await editMessageText(message.chat.id, message.message_id, updatedAdminText);
        }

        // O'quvchiga xushxabar yuborish
        const studentChatId = receipt.chatId;
        if (studentChatId) {
          const studentAlert = `
🎉 <b>To'lovingiz Muvaffaqiyatli Tasdiqlandi!</b>

Hurmatli <b>${receipt.studentName}</b>!
Siz taqdim etgan <b>${receipt.amount}</b> miqdoridagi to'lov cheki ma'muriyat tomonidan tekshirildi va tasdiqlandi.

🏷 <b>Kvitansiya raqami:</b> #${receipt.receiptId}
📚 <b>Kurs:</b> ${receipt.course}
✅ <b>To'lov holati:</b> TO'LANDI

Darslaringizda omad tilaymiz! 🚀
<i>— ${(storage.getConfig().center_name || 'O\'quv Markazi')} Ma'muriyati</i>
          `;
          await sendMessage(studentChatId, studentAlert);
        }

        // Google Sheets ga "To'landi" statusini yuborish
        if (config.google_sheet_url) {
          try {
            fetch(config.google_sheet_url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'payment_verified',
                name: receipt.studentName,
                phone: receipt.studentPhone,
                course: receipt.course,
                amount: receipt.amount,
                status: "To'landi"
              })
            }).catch(() => {});
          } catch (e) {}
        }
      }
      return;
    }

    // B) To'lov chekini RAD ETISH
    if (data.startsWith('reject_receipt_')) {
      const receiptId = data.replace('reject_receipt_', '');
      let receipts = loadJSON(RECEIPTS_PATH, []);
      const receipt = receipts.find(r => r.receiptId === receiptId);

      if (receipt) {
        receipt.status = 'Rad etildi';
        receipt.rejectedBy = adminUser;
        receipt.rejectedAt = new Date().toISOString();
        saveJSON(RECEIPTS_PATH, receipts, 'receipts');

        await answerCallbackQuery(cq.id, `❌ Chek #${receiptId} RAD ETILDI!`, true);

        const baseText = message.caption || message.text || '';
        const updatedAdminText = `
${baseText}

━━━━━━━━━━━━━━━━━━━━━━
❌ <b>RAD ETILDI!</b>
👤 <b>Mas'ul:</b> ${adminUser}
⏰ <b>Vaqti:</b> ${new Date().toLocaleTimeString('uz-UZ')}
        `.trim();

        if (message.caption !== undefined) {
          await telegramRequest('editMessageCaption', {
            chat_id: message.chat.id,
            message_id: message.message_id,
            caption: updatedAdminText,
            parse_mode: 'HTML'
          });
        } else {
          await editMessageText(message.chat.id, message.message_id, updatedAdminText);
        }

        // O'quvchiga xabar yuborish
        const studentChatId = receipt.chatId;
        if (studentChatId) {
          const rejectAlert = `
⚠️ <b>To'lov Cheki Tasdiqlanmadi!</b>

Hurmatli <b>${receipt.studentName}</b>!
Siz yuklagan to'lov chekida noaniqlik aniqlandi va ma'muriyat tomonidan qabul qilinmadi.

Iltimos, haqiqiy to'lov skrinshotini (Click / Payme kvitansiyasini) ilovamiz orqali qaytadan yuklang yoki ma'muriyat bilan bog'laning:
📞 <b>Telefon:</b> ${storage.getConfig().center_phone || '+998 95 901 14 45'}

<i>— ${storage.getConfig().center_name || 'O\'quv Markazi'}</i>
          `;
          await sendMessage(studentChatId, rejectAlert);
        }

        storage.pushToSheets({
          action: 'payment_rejected',
          name: receipt.studentName,
          phone: receipt.studentPhone,
          course: receipt.course,
          amount: receipt.amount,
          status: 'Rad etildi'
        }).catch(() => {});
      }
      return;
    }

    return;
  }

  // ========================================================
  // 2. TEXT VA KONTAKT XABARLARI
  // ========================================================
  if (!update.message) return;
  const msg = update.message;
  const chatId = msg.chat.id;
  const text = msg.text || '';
  const firstName = msg.from.first_name || 'Hurmatli foydalanuvchi';

  // 1. Foydalanuvchi KONTAKT yuborganida (request_contact orqali)
  if (msg.contact) {
    const rawPhone = msg.contact.phone_number;
    const phone = cleanPhone(rawPhone);
    const teachers = loadTeachers();

    const teacher = teachers.find(t => cleanPhone(t.phone) === phone);
    const isAdmin = (teacher && teacher.role.toLowerCase().includes('admin')) || storage.isAdminPhone(phone);

    // Admin chatId ni saqlash
    if (isAdmin) {
      config.admin_chat_id = chatId;
      saveConfig();
      console.log(`👑 Bosh Admin aniqlandi: ${teacher?.name || firstName} (ChatID: ${chatId})`);
    }

    // Foydalanuvchilar xaritasini va tezkor sessiyani saqlash
    authorizedUsers.add(Number(chatId));
    let users = loadJSON(USERS_PATH, {});
    users[phone] = {
      chatId,
      name: teacher ? teacher.name : firstName,
      rawPhone,
      role: teacher ? 'teacher' : 'student',
      updatedAt: new Date().toISOString()
    };
    saveJSON(USERS_PATH, users, 'users');

    const action = pendingActions.get(Number(chatId)) || '';
    pendingActions.delete(Number(chatId));

    if (isAdmin || teacher) {
      const displayRole = isAdmin ? (teacher?.role || 'Bosh Administrator') : teacher.role;
      const displayName = teacher?.name || firstName;
      const displayPhone = teacher?.phone || rawPhone;
      const displayCourse = isAdmin ? 'Barcha kurslar' : (teacher.assignedCourse || teacher.group || 'Umumiy kurs');
      const panelMode = isAdmin ? 'admin' : 'teacher';
      console.log(`${isAdmin ? '👑 Admin' : '👨‍🏫 Ustoz'} kirdi: ${displayName} (${displayPhone})`);
      const panelAppUrl = buildAppUrl(panelMode, displayPhone, displayName, action);

      // Foydalanuvchining rolga mos shaxsiy Menu tugmasini ulaymiz
      try {
        await telegramRequest('setChatMenuButton', {
          chat_id: chatId,
          menu_button: {
            type: 'web_app',
            text: isAdmin ? '👑 Admin Paneli' : '👨‍🏫 Ustoz Paneli',
            web_app: { url: buildAppUrl(panelMode, displayPhone, displayName) }
          }
        });
      } catch (e) {}

      const panelMsg = isAdmin
        ? `
Assalomu alaykum, <b>${displayName}</b>! 👑

Siz tizimning <b>Admin Paneli</b>ga tasdiqlandingiz:
🏷 <b>Lavozim:</b> ${displayRole}

Barcha lidlar, kurslar, guruhlar, to'lov cheklari, Auto-SMM, hisobotlar va ustozlarni boshqarish uchun quyidagi tugmani bosing: 👇
        `
        : `
Assalomu alaykum, hurmatli ustoz <b>${displayName}</b>! 👨‍🏫

Siz muvaffaqiyatli tasdiqlandingiz:
🏷 <b>Lavozim:</b> ${displayRole}
👥 <b>Biriktirilgan yo'nalish:</b> ${displayCourse}

Siz uchun alohida <b>Ustoz Paneli</b> tayyor. Quyidagi tugmani bosib o'z guruhlaringizni boshqarishingiz, davomat qilishingiz va yo'nalishingiz lidlarini ko'rishingiz mumkin: 👇
        `;

      const panelBtnText = action === 'mock'
        ? '🎟 Mock Test Sahifasini Ochish'
        : action === 'enroll'
          ? '📚 Kurslar Sahifasini Ochish'
          : (isAdmin ? '👑 Admin Boshqaruv Panelini Ochish' : '👨‍🏫 Ustoz Panelini Ochish');

      await sendMessage(chatId, panelMsg, {
        inline_keyboard: [
          [{ text: panelBtnText, web_app: { url: panelAppUrl } }]
        ]
      });

      await sendMessage(chatId, '✅ Xavfsiz kirish tasdiqlandi.', {
        remove_keyboard: true
      });
      return;
    } else {
      // Bu O'QUVCHI yoki OTA-ONA!
      console.log(`🎓 O'quvchi kirdi: ${firstName} (${rawPhone})`);
      const cfgStudent = storage.getConfig();
      const studentAppUrl = buildAppUrl('student', rawPhone, firstName, action);

      try {
        await telegramRequest('setChatMenuButton', {
          chat_id: chatId,
          menu_button: {
            type: 'web_app',
            text: `📱 ${(cfgStudent.center_name || 'Ilova').slice(0, 18)}`,
            web_app: { url: buildAppUrl('student', rawPhone, firstName) }
          }
        });
      } catch (e) {}
      const studentBtnText = action === 'mock'
        ? '🎟 Mock Testga Yozilish (Chipta Olish)'
        : action === 'enroll'
          ? '📚 Kursga Yozilish (Ilovani Ochish)'
          : '🚀 Ilovani Ochish';

      const studentMsg = action === 'mock'
        ? `Xush kelibsiz, <b>${firstName}</b>! 🎟\n\nTelefon raqamingiz tasdiqlandi. Mock imtihon smenasini tanlash va chipta olish uchun pastdagi tugmani bosing: 👇`
        : action === 'enroll'
          ? `Xush kelibsiz, <b>${firstName}</b>! 📚\n\nTelefon raqamingiz tasdiqlandi. Kursni tanlab ro'yxatdan o'tish va guruhga qo'shilish uchun pastdagi tugmani bosing: 👇`
          : `
Xush kelibsiz, <b>${firstName}</b>! 🎓

Telefon raqamingiz muvaffaqiyatli saqlandi.
Endi siz <b>${cfgStudent.center_name}</b> ilovasi orqali barcha kurslar, narxlar, haftalik Mock imtihonlar va oylik to'lov chekini yuklash imkoniyatidan foydalanishingiz mumkin: 👇
      `;

      await sendMessage(chatId, studentMsg, {
        inline_keyboard: [
          [{ text: studentBtnText, web_app: { url: studentAppUrl } }]
        ]
      });

      await sendMessage(chatId, '✅ Profilingiz faollashtirildi.', {
        remove_keyboard: true
      });
      return;
    }
  }

  // 2. /start buyrug'i bosilganda
  if (text.startsWith('/start')) {
    const startParts = text.trim().split(/\s+/);
    const startParam = (startParts[1] || '').trim().toLowerCase();
    const action = startParam === 'mock' ? 'mock' : (startParam === 'enroll' ? 'enroll' : '');

    // Agar foydalanuvchi allaqachon ro'yxatdan o'tgan bo'lsa va kanal tugmasi (?start=mock / ?start=enroll) orqali kirsa
    const existingUser = findUserByChatId(chatId);
    if (existingUser) {
      authorizedUsers.add(Number(chatId));
      const teachers = loadTeachers();
      const teacher = teachers.find(t => cleanPhone(t.phone) === cleanPhone(existingUser.phone));
      const isExistingAdmin = (teacher && String(teacher.role || '').toLowerCase().includes('admin')) || storage.isAdminPhone(existingUser.phone);
      const role = isExistingAdmin ? 'admin' : (teacher ? 'teacher' : 'student');
      const displayName = teacher ? teacher.name : (existingUser.name || firstName);
      const displayPhone = teacher ? teacher.phone : (existingUser.rawPhone || existingUser.phone);
      const appUrl = buildAppUrl(role, displayPhone, displayName, action);

      if (action === 'mock') {
        await sendMessage(chatId, `🎯 <b>Rasmiy Mock Test</b>\n\nHurmatli <b>${displayName}</b>, bo'sh smenalarni ko'rish va chipta band qilish uchun tugmani bosing: 👇`, {
          inline_keyboard: [[{ text: '🎟 Mock Testga Yozilish', web_app: { url: appUrl } }]]
        });
        return;
      }
      if (action === 'enroll') {
        await sendMessage(chatId, `📚 <b>Kurslarga Qabul</b>\n\nHurmatli <b>${displayName}</b>, kerakli kursni tanlab guruhga avtomatik qo'shilish uchun tugmani bosing: 👇`, {
          inline_keyboard: [[{ text: '✍️ Kursga Yozilish', web_app: { url: appUrl } }]]
        });
        return;
      }
    }

    if (action) {
      pendingActions.set(Number(chatId), action);
    }

    const actionIntro = action === 'mock'
      ? '🎟 <b>Mock imtihoniga chipta olish</b> uchun avval telefon raqamingizni tasdiqlang:'
      : action === 'enroll'
        ? '📚 <b>Kursga yozilish</b> uchun avval telefon raqamingizni tasdiqlang:'
        : 'Xavfsizlik va tizim sizga mos bo\'limni (<b>O\'qituvchilar Paneli</b> yoki <b>O\'quvchi Kabineti</b>) ochib berishi uchun, iltimos pastdagi tugmani bosing: 👇';

    const welcomeText = `
Assalomu alaykum, <b>${firstName}</b>! 🎓

<b>${storage.getConfig().center_name}</b> rasmiy tizimiga xush kelibsiz!

${actionIntro}
    `;

    const contactKeyboard = {
      keyboard: [
        [
          {
            text: '📱 Telefon raqamni yuborish (Kirish)',
            request_contact: true
          }
        ]
      ],
      resize_keyboard: true,
      one_time_keyboard: true
    };

    await sendMessage(chatId, welcomeText, contactKeyboard);
    return;
  }

  // 3. /setadmin buyrug'i (Faqat ruxsat etilgan Admin raqami yoki amaldagi Admin uchun)
  if (text === '/setadmin') {
    const users = loadJSON(USERS_PATH, {});
    const teachers = loadTeachers();
    let callerPhone = '';
    for (const p in users) {
      if (Number(users[p].chatId) === Number(chatId)) {
        callerPhone = p;
        break;
      }
    }
    const callerTeacher = callerPhone ? teachers.find(t => cleanPhone(t.phone) === cleanPhone(callerPhone)) : null;
    const isAllowedAdmin =
      !config.admin_chat_id ||
      Number(config.admin_chat_id) === Number(chatId) ||
      (callerPhone && storage.isAdminPhone(callerPhone)) ||
      (callerTeacher && String(callerTeacher.role || '').toLowerCase().includes('admin'));

    if (!isAllowedAdmin) {
      await sendMessage(chatId, '⛔ Sizda Bosh Administrator huquqi yo\'q. Avval Admin raqamingiz bilan kontakt ulashing.');
      return;
    }
    config.admin_chat_id = chatId;
    saveConfig();
    await sendMessage(chatId, `✅ <b>Siz bosh administrator sifatida muvaffaqiyatli biriktirildingiz!</b>\nChat ID: <code>${chatId}</code>\n\nEndi barcha to'lov cheklari va muhim hisobotlar aynan shu profilingizga yuboriladi.`);
    return;
  }

  // 4. Boshqa har qanday matnli xabar uchun
  const authorizedUser = getAuthorizedUser(chatId);
  if (authorizedUser) {
    if (!text) return;

    // Agar avval ism/telefon tashlab, endi kurs nomini yozayotgan bo'lsa
    if (pendingCourseSelection.has(Number(chatId))) {
      const pending = pendingCourseSelection.get(Number(chatId));
      const picked = detectCourseFromText(text);
      if (picked) {
        const resEnroll = await enrollBotStudentIntoCourse(chatId, pending.name, pending.phone, picked);
        const groupName = resEnroll?.assignedGroup || picked;
        await sendMessage(chatId, `✅ <b>Ajoyib! Siz ro'yxatga qo'shildingiz!</b>\n\n📚 <b>Kurs:</b> ${picked}\n👥 <b>Guruh:</b> ${groupName}\n📞 <b>Telefon:</b> ${pending.phone}`);
        return;
      }
    }

    try {
      await telegramRequest('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
      const aiReply = await forwardToN8n(text, chatId, authorizedUser);
      await sendMessage(chatId, aiReply || 'Savolingiz qabul qilindi.');
      await autoEnrollFromBotChat(chatId, text, aiReply, authorizedUser);
    } catch (err) {
      console.error('❌ AI maslahatchi xatosi:', err.message);
      await sendMessage(chatId, '⚠️ AI maslahatchi hozircha band. Iltimos, birozdan so\'ng qayta yozing yoki pastdagi ilovadan foydalaning.');
    }
    return;
  }

  // Agar yangi foydalanuvchi bo'lsa -> birinchi marta telefon raqamini so'rash
  await sendMessage(chatId, `Iltimos, tizimga kirish uchun pastdagi <b>"📱 Telefon raqamni yuborish"</b> tugmasini bosing:`, {
    keyboard: [
      [{ text: '📱 Telefon raqamni yuborish (Kirish)', request_contact: true }]
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  });
}

async function start() {
  await storage.syncAllFromSheets(true);
  loadConfig();
  loadAuthorizedUsers();
  console.log('🤖 Apex Academy Xavfsiz Bot Controller ishga tushmoqda...');
  if (!config.bot_token) {
    console.error('❌ bot_config.json da bot_token topilmadi.');
    return;
  }

  try {
    await telegramRequest('deleteWebhook');
  } catch (e) {}

  const me = await telegramRequest('getMe');
  if (me.ok) {
    console.log(`✅ Bot faol: @${me.result.username} (${me.result.first_name})`);
    console.log('🚀 Xavfsiz kontakt va To\'lov cheklarini tasdiqlash tizimi ishlamoqda...');
    pollUpdates();
  } else {
    console.error('❌ Bot token noto\'g\'ri:', me.description);
  }
}

start();
