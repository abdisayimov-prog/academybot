const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const https = require('https');
const storage = require('./storage.js');
const aiAgent = require('./ai_agent.js');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = __dirname;
const TEACHERS_PATH = path.join(__dirname, 'teachers.json');
const GROUPS_PATH = path.join(__dirname, 'groups.json');
const LEADS_PATH = path.join(__dirname, 'leads.json');
const ATTENDANCE_PATH = path.join(__dirname, 'attendance.json');
const RECEIPTS_DIR = path.join(__dirname, 'receipts');
const MOCK_PATH = path.join(__dirname, 'mock_tests.json');
const COURSES_PATH = path.join(__dirname, 'courses.json');
const MOCK_CONFIG_PATH = path.join(__dirname, 'mock_config.json');

if (!fs.existsSync(RECEIPTS_DIR)) {
  fs.mkdirSync(RECEIPTS_DIR, { recursive: true });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const { getConfig, saveConfig, cleanPhone, loadJSON, saveJSON } = storage;

// Telegram Bot API orqali xabar yuborish yordamchisi
function sendTelegramMessage(chatId, text, replyMarkup = null) {
  const cfg = getConfig();
  if (!cfg.bot_token || !chatId) return Promise.resolve(null);

  const payload = JSON.stringify({
    chat_id: chatId,
    text: text,
    parse_mode: 'HTML',
    reply_markup: replyMarkup || undefined
  });

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${cfg.bot_token}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.write(payload);
    req.end();
  });
}

// Telegram Bot API orqali rasm yuborish (multipart/form-data)
function sendTelegramPhoto(chatId, imageBuffer, caption, replyMarkup = null) {
  const cfg = getConfig();
  if (!cfg.bot_token || !chatId) return Promise.resolve(null);

  const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
  const crlf = '\r\n';
  const parts = [];

  // chat_id
  parts.push(Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="chat_id"${crlf}${crlf}${chatId}${crlf}`));

  // caption
  if (caption) {
    parts.push(Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="caption"${crlf}${crlf}${caption}${crlf}`));
    parts.push(Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="parse_mode"${crlf}${crlf}HTML${crlf}`));
  }

  // reply_markup
  if (replyMarkup) {
    parts.push(Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="reply_markup"${crlf}${crlf}${JSON.stringify(replyMarkup)}${crlf}`));
  }

  // photo (binary file)
  parts.push(Buffer.from(`--${boundary}${crlf}Content-Disposition: form-data; name="photo"; filename="receipt.jpg"${crlf}Content-Type: image/jpeg${crlf}${crlf}`));
  parts.push(imageBuffer);
  parts.push(Buffer.from(`${crlf}--${boundary}--${crlf}`));

  const fullPayload = Buffer.concat(parts);

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${cfg.bot_token}/sendPhoto`,
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': fullPayload.length
      }
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.write(fullPayload);
    req.end();
  });
}

// Bosh adminga bildirishnoma yuborish
function notifyAdmin(text, replyMarkup = null) {
  const cfg = getConfig();
  let adminChatId = cfg.admin_chat_id || cfg.last_admin_chat_id;
  if (!adminChatId) {
    const users = loadJSON(path.join(__dirname, 'users.json'), {});
    for (const p in users) {
      if (storage.isAdminPhone(p) || (users[p].role && users[p].role.toLowerCase().includes('admin'))) {
        adminChatId = users[p].chatId;
        break;
      }
    }
  }
  if (adminChatId) {
    return sendTelegramMessage(adminChatId, text, replyMarkup);
  }
  return Promise.resolve(null);
}

// Bosh adminga rasmli bildirishnoma yuborish
function notifyAdminPhoto(imageBuffer, caption, replyMarkup = null) {
  const cfg = getConfig();
  let adminChatId = cfg.admin_chat_id || cfg.last_admin_chat_id;
  if (!adminChatId) {
    const users = loadJSON(path.join(__dirname, 'users.json'), {});
    for (const p in users) {
      if (storage.isAdminPhone(p) || (users[p].role && users[p].role.toLowerCase().includes('admin'))) {
        adminChatId = users[p].chatId;
        break;
      }
    }
  }
  if (adminChatId) {
    if (imageBuffer) {
      return sendTelegramPhoto(adminChatId, imageBuffer, caption, replyMarkup);
    }
    return sendTelegramMessage(adminChatId, caption, replyMarkup);
  }
  return Promise.resolve(null);
}

/**
 * Toshkent vaqti (UTC+5) bo'yicha joriy sana komponentlarini qaytaradi.
 */
function getTashkentNow() {
  const now = new Date(Date.now() + 5 * 60 * 60 * 1000);
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dayNum = now.getUTCDate();
  const day = String(dayNum).padStart(2, '0');
  return { year, month, dayNum, yearMonth: `${year}-${month}`, todayStr: `${year}-${month}-${day}` };
}

function getPreviousYearMonth(yearMonth) {
  const [y, m] = String(yearMonth || '').split('-').map(Number);
  if (!y || !m) return yearMonth;
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

function isInYearMonth(stamp, targetYm) {
  if (!stamp || !targetYm) return false;
  const s = String(stamp).trim();
  if (s.startsWith(targetYm)) return true;
  // DD.MM.YYYY yoki DD/MM/YYYY formatini ham qo'llab-quvvatlash
  const m = s.match(/^(\d{2})[.\/](\d{2})[.\/](\d{4})/);
  if (m) return `${m[3]}-${m[2]}` === targetYm;
  return false;
}

/**
 * O'quvchining telefon raqami bo'yicha users.json dan Telegram chatId ni topadi.
 */
function findStudentChatId(phone, usersMap = null) {
  const target = cleanPhone(phone);
  if (!target) return null;
  const users = usersMap || loadJSON(path.join(__dirname, 'users.json'), {});
  for (const p in users) {
    const up = cleanPhone(p);
    if (up && (up === target || up.endsWith(target) || target.endsWith(up))) {
      return users[p]?.chatId || null;
    }
  }
  return null;
}

/**
 * Direktor uchun haqiqiy oylik hisobot va tahlil obyektini yig'adi (0 token, 100% aniq hisob-kitob).
 */
function buildDirectorReportData(targetYearMonth = null) {
  const targetYm = targetYearMonth || getTashkentNow().yearMonth;
  const leads = loadJSON(LEADS_PATH) || [];
  const groups = loadJSON(GROUPS_PATH) || [];
  const mock = loadJSON(MOCK_PATH) || [];
  const receipts = loadJSON(path.join(__dirname, 'receipts.json')) || [];
  const attendanceRecords = loadJSON(ATTENDANCE_PATH) || [];

  const monthlyLeads = leads.filter(l => isInYearMonth(l.receivedAt || l.date, targetYm));
  const monthlyApprovedReceipts = receipts.filter(r =>
    r.status === 'Tasdiqlandi' && isInYearMonth(r.approvedAt || r.createdAt || r.submittedAt || r.date, targetYm)
  );
  const monthlyMock = mock.filter(m => isInYearMonth(m.registeredAt || m.date, targetYm));

  let totalRevenue = 0;
  monthlyApprovedReceipts.forEach(r => {
    const amt = parseInt(String(r.amount).replace(/\D/g, ''), 10);
    if (!isNaN(amt)) totalRevenue += amt;
  });

  // To'lov intizomi (to'lagan / to'lamagan o'quvchilar)
  const paymentOverview = getStudentsPaymentOverview(targetYm);
  const paymentRate = paymentOverview.totalStudents > 0
    ? Math.round((paymentOverview.paidCount / paymentOverview.totalStudents) * 100)
    : 0;

  // Davomat tahlili
  let presentTotal = 0;
  let absentTotal = 0;
  attendanceRecords.forEach(a => {
    if (!isInYearMonth(a.savedAt || a.date, targetYm)) return;
    presentTotal += Array.isArray(a.presentStudents) ? a.presentStudents.length : 0;
    absentTotal += Array.isArray(a.absentStudents) ? a.absentStudents.length : 0;
  });
  const totalChecks = presentTotal + absentTotal;
  const attendanceRate = totalChecks > 0 ? Math.round((presentTotal / totalChecks) * 100) : null;

  // Eng talabgir kurs
  const courseCounts = {};
  monthlyLeads.forEach(l => {
    const cn = String(l.course || '').trim();
    if (!cn || cn.toLowerCase().includes('mock')) return;
    courseCounts[cn] = (courseCounts[cn] || 0) + 1;
  });
  let topCourse = '';
  let topCourseCount = 0;
  for (const [cn, cnt] of Object.entries(courseCounts)) {
    if (cnt > topCourseCount) {
      topCourse = cn;
      topCourseCount = cnt;
    }
  }

  const hasData = (monthlyLeads.length > 0 || groups.length > 0 || monthlyApprovedReceipts.length > 0 || monthlyMock.length > 0);
  let summaryText = '';
  if (!hasData) {
    summaryText = `📊 <b>O'quv Markazi Boshqaruv Hisoboti (${targetYm}):</b>\nUshbu oyda hali faol o'zgarishlar qayd etilmagan. Yangi arizalar yoki to'lovlar tushishi bilan tahlil avtomatik shakllanadi.`;
  } else {
    const lines = [
      `📊 <b>O'quv Markazi Boshqaruv Hisoboti (${targetYm}):</b>`,
      `1. <b>Arizalar (Lidlar):</b> ${monthlyLeads.length} ta${topCourse ? ` (Eng ommabop: ${topCourse} — ${topCourseCount} ta)` : ''}`,
      `2. <b>Moliya:</b> ${monthlyApprovedReceipts.length} ta to'lov tasdiqlandi (Tushum: <b>${totalRevenue.toLocaleString('uz-UZ')} so'm</b>)`,
      `3. <b>To'lov intizomi:</b> ${paymentOverview.paidCount}/${paymentOverview.totalStudents} o'quvchi to'lagan (${paymentRate}%)`,
      `4. <b>Faol Guruhlar:</b> ${groups.length} ta guruh (Jami ${paymentOverview.totalStudents} ta o'quvchi)`,
      `5. <b>Davomat ko'rsatkichi:</b> ${attendanceRate !== null ? `${attendanceRate}% (${presentTotal}/${totalChecks} qatnashdi)` : 'Hali saqlanmagan'}`,
      `6. <b>Mock Imtihon:</b> ${monthlyMock.length} ta nomzod`
    ];

    const recommendations = [];
    if (paymentOverview.unpaidCount > 0) {
      recommendations.push(`• ${paymentOverview.unpaidCount} ta o'quvchi hali to'lov qilmagan — "To'lovlar" bo'limidan Telegram eslatma yuboring.`);
    }
    if (attendanceRate !== null && attendanceRate < 80) {
      recommendations.push(`• Oylik davomat ${attendanceRate}% (80% dan past) — dars qoldirganlarning ota-onalari bilan bog'lanish tavsiya etiladi.`);
    }
    if (topCourse) {
      recommendations.push(`• Eng yuqori talab «${topCourse}» kursida — shu yo'nalishda yangi guruh yoki Auto-SMM e'loni chiqarish foydali.`);
    }
    if (recommendations.length > 0) {
      lines.push(`\n💡 <b>Boshqaruv Tavsiyalari:</b>`);
      lines.push(...recommendations);
    }
    summaryText = lines.join('\n');
  }

  return {
    period: targetYm,
    totalLeads: monthlyLeads.length,
    allTimeLeads: leads.length,
    activeGroups: groups.length,
    mockAttendees: monthlyMock.length,
    paidStudents: monthlyApprovedReceipts.length,
    paymentRate,
    attendanceRate,
    topCourse: topCourse || null,
    estimatedRevenue: `${totalRevenue.toLocaleString('uz-UZ')} so'm`,
    aiSummary: summaryText
  };
}

/**
 * Joriy oy bo'yicha barcha guruh o'quvchilarining to'lov holatini hisoblaydi.
 */
function getStudentsPaymentOverview(targetYearMonth = null) {
  const yearMonth = targetYearMonth || getTashkentNow().yearMonth;
  const groups = loadJSON(GROUPS_PATH) || [];
  const receipts = loadJSON(path.join(__dirname, 'receipts.json')) || [];
  const users = loadJSON(path.join(__dirname, 'users.json'), {});
  const courses = loadJSON(COURSES_PATH) || [];

  const receiptsThisMonth = receipts.filter(r => {
    const stamp = String(r.approvedAt || r.createdAt || r.submittedAt || r.date || '');
    return isInYearMonth(stamp, yearMonth);
  });

  const seen = new Set();
  const students = [];
  let paidCount = 0;
  let pendingCount = 0;
  let unpaidCount = 0;

  const addStudentEntry = (rawName, rawPhone, rawParentPhone, rawCourse, rawGroupName, rawChatId) => {
    const sp = cleanPhone(rawPhone);
    const key = sp || String(rawName || '').trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);

    const matchedReceipts = receiptsThisMonth.filter(r => {
      const rp = cleanPhone(r.studentPhone);
      if (sp && rp) return rp === sp || rp.endsWith(sp) || sp.endsWith(rp);
      return String(r.studentName || '').trim().toLowerCase() === String(rawName || '').trim().toLowerCase();
    });

    const approved = matchedReceipts.find(r => r.status === 'Tasdiqlandi');
    const latest = matchedReceipts[matchedReceipts.length - 1] || null;
    let paymentStatus = "To'lanmadi";
    if (approved) {
      paymentStatus = "To'landi";
      paidCount++;
    } else if (latest && latest.status === 'Kutilmoqda') {
      paymentStatus = 'Kutilmoqda';
      pendingCount++;
    } else if (latest && latest.status === 'Rad etildi') {
      paymentStatus = 'Rad etildi';
      unpaidCount++;
    } else {
      unpaidCount++;
    }

    const matchedCourse = courses.find(c => String(c.name || '').trim().toLowerCase() === String(rawCourse || '').trim().toLowerCase());
    const chatId = rawChatId || findStudentChatId(rawPhone, users);
    students.push({
      name: rawName || "O'quvchi",
      phone: rawPhone || '',
      parentPhone: rawParentPhone || '',
      groupName: rawGroupName || rawCourse || 'Guruh',
      course: rawCourse || rawGroupName || 'Kurs',
      amount: approved?.amount || latest?.amount || matchedCourse?.price || '',
      status: paymentStatus,
      receiptId: approved?.receiptId || latest?.receiptId || null,
      chatId
    });
  };

  groups.forEach(g => {
    (g.students || []).forEach(s => {
      addStudentEntry(s.name, s.phone, s.parentPhone, g.course || g.name, g.name || g.course, s.chatId);
    });
  });

  // Guruhga tushmay qolgan asosiy kurs lidlarini ham kiritish
  const leads = loadJSON(LEADS_PATH) || [];
  leads.forEach(l => {
    const lc = String(l.course || '').toLowerCase();
    if (lc.includes('mock exam')) return;
    addStudentEntry(l.name, l.phone, l.parentPhone, l.course, l.course, l.chatId);
  });

  return {
    yearMonth,
    totalStudents: students.length,
    paidCount,
    pendingCount,
    unpaidCount,
    students,
    unpaidStudents: students.filter(st => st.status !== "To'landi")
  };
}

/**
 * Barcha o'quvchilarni (To'landi / To'lanmadi holati bilan) Google Sheets 'O'quvchilar va to'lovlar' varag'iga sinxronlaydi.
 */
async function syncStudentsPaymentsToSheet() {
  const overview = getStudentsPaymentOverview();
  if (!overview.students || overview.students.length === 0) return { ok: true, count: 0 };
  const ok = await storage.pushToSheets({
    action: 'sync_all_student_payments',
    students: overview.students.map(s => ({
      name: s.name,
      phone: s.phone,
      course: s.course || s.groupName,
      groupName: s.groupName,
      amount: s.amount || '',
      status: s.status || "To'lanmadi"
    }))
  });
  return { ok, count: overview.students.length };
}

/**
 * Joriy oyda tasdiqlangan to'lov cheki yo'q guruh o'quvchilarini topadi.
 */
function findUnpaidStudentsThisMonth() {
  return getStudentsPaymentOverview();
}

/**
 * To'lov qilmagan o'quvchilarga Telegram orqali eslatma yuboradi.
 */
async function sendPaymentReminders(force = false) {
  const cfg = getConfig();
  const { todayStr, dayNum, yearMonth } = getTashkentNow();
  const reminderDays = [1, 5, 10];
  if (!force && (!reminderDays.includes(dayNum) || cfg.last_payment_reminder_date === todayStr)) {
    return { skipped: true, reason: 'not-scheduled-today', yearMonth };
  }

  const { totalStudents, unpaidStudents } = findUnpaidStudentsThisMonth();
  let sentCount = 0;
  let skippedNoChatId = 0;

  for (const st of unpaidStudents) {
    if (!st.chatId) {
      skippedNoChatId++;
      continue;
    }
    const msg = `
💳 <b>Oylik to'lov eslatmasi</b>

Assalomu alaykum, hurmatli <b>${st.name}</b>!
<b>${st.groupName}</b> guruhi bo'yicha <b>${yearMonth}</b> oyi uchun to'lov hali tasdiqlanmagan.

To'lovni amalga oshirgach, chek rasmini <b>${cfg.center_name}</b> ilovasi → <i>Kabinet</i> bo'limidan yuborishingizni so'raymiz.
📞 <b>Ma'muriyat:</b> ${cfg.center_phone}
<i>— ${cfg.center_name}</i>
    `.trim();

    const replyMarkup = cfg.web_app_url
      ? { inline_keyboard: [[{ text: `💳 Chekni Yuklash (${cfg.center_name})`, web_app: { url: `${cfg.web_app_url}?role=student&phone=${encodeURIComponent(st.phone)}&name=${encodeURIComponent(st.name)}` } }]] }
      : null;

    const tgRes = await sendTelegramMessage(st.chatId, msg, replyMarkup);
    if (tgRes && tgRes.ok) sentCount++;
  }

  saveConfig({ last_payment_reminder_date: todayStr });
  return { skipped: false, yearMonth, totalStudents, totalUnpaid: unpaidStudents.length, sentCount, skippedNoChatId };
}

/**
 * Direktor Telegramiga oylik hisobotni yuboradi (oyning 1-kuni yoki qo'lda bosilganda).
 */
async function sendDirectorMonthlyReport(force = false) {
  const cfg = getConfig();
  const { dayNum, yearMonth } = getTashkentNow();
  if (!force && (dayNum !== 1 || cfg.last_director_report_month === yearMonth)) {
    return { skipped: true, reason: 'not-scheduled-today', yearMonth };
  }

  const reportMonth = force ? yearMonth : getPreviousYearMonth(yearMonth);
  const report = buildDirectorReportData(reportMonth);
  const msg = `
🏛 <b>DIREKTOR UCHUN OYLIK HISOBOT (${reportMonth})</b>

${report.aiSummary}

<i>Hisobot avtomatik ravishda ${cfg.center_name} tizimi tomonidan shakllantirildi.</i>
  `.trim();

  const tgRes = await notifyAdmin(msg);
  if (tgRes && tgRes.ok) {
    saveConfig({ last_director_report_month: yearMonth });
    return { skipped: false, sent: true, yearMonth, report };
  }
  return { skipped: false, sent: false, yearMonth, error: tgRes?.description || 'Admin chatId biriktirilmagan (/setadmin)', report };
}

let scheduledJobRunning = false;
async function runScheduledJobs() {
  if (scheduledJobRunning) return;
  scheduledJobRunning = true;
  try {
    await storage.ensureSynced();
    await sendDirectorMonthlyReport(false);
    await sendPaymentReminders(false);
  } catch (e) {
    console.error('Cron job xatosi:', e.message);
  } finally {
    scheduledJobRunning = false;
  }
}

const pinAttempts = new Map();

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'local';
}

function getBearerToken(req) {
  const auth = String(req.headers.authorization || '').trim();
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  try {
    const q = url.parse(req.url, true).query;
    if (q && typeof q.token === 'string' && q.token.trim()) return q.token.trim();
  } catch (e) {}
  return '';
}

function requirePanelAuth(req, res, adminOnly = false) {
  const decoded = storage.verifyPanelToken(getBearerToken(req));
  if (!decoded) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, authRequired: true, message: 'Panelga kirish uchun himoya kodini kiriting' }));
    return null;
  }
  if (adminOnly && decoded.role !== 'admin') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, forbidden: true, message: 'Bu amal faqat Bosh Admin uchun ruxsat etilgan' }));
    return null;
  }
  return decoded;
}

function resolveRoleIdentity({ phone, chatId, initData }) {
  const cfg = getConfig();
  const teachers = loadJSON(TEACHERS_PATH, []);
  const users = loadJSON(path.join(__dirname, 'users.json'), {});
  const tgCheck = initData ? storage.verifyTelegramInitData(initData) : { valid: false, user: null };
  const verifiedChatId = tgCheck.valid && tgCheck.user?.id ? Number(tgCheck.user.id) : null;
  const effectiveChatId = verifiedChatId || (chatId ? Number(chatId) : null);
  const phoneClean = cleanPhone(phone);

  let found = phoneClean ? teachers.find(t => cleanPhone(t.phone) === phoneClean) : null;

  if (!found && effectiveChatId) {
    if (cfg.admin_chat_id && effectiveChatId === Number(cfg.admin_chat_id)) {
      found = teachers.find(t => (t.role || '').toLowerCase().includes('admin') || storage.isAdminPhone(t.phone)) || {
        id: 1,
        name: cfg.admin_name || 'Administrator',
        phone: cfg.admin_phone || '',
        role: 'Bosh Administrator & Ustoz',
        assignedCourse: 'Barcha kurslar',
        group: 'Barcha guruhlar'
      };
    } else {
      for (const p in users) {
        if (users[p].chatId === effectiveChatId && users[p].role === 'teacher') {
          found = teachers.find(t => cleanPhone(t.phone) === cleanPhone(p)) || null;
          break;
        }
      }
    }
  }

  const isAdmin = !!found && (
    (found.role || '').toLowerCase().includes('admin') ||
    storage.isAdminPhone(found.phone) ||
    (!phoneClean && !!effectiveChatId && !!cfg.admin_chat_id && effectiveChatId === Number(cfg.admin_chat_id))
  );
  return { found, isAdmin, tgValid: tgCheck.valid, effectiveChatId, cfg, teachers };
}

function sanitizeTeacherPublic(t) {
  if (!t) return null;
  return {
    id: t.id,
    name: t.name,
    phone: t.phone,
    role: t.role,
    assignedCourse: t.assignedCourse || t.group || 'Umumiy kurs',
    group: t.group
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Telegram-Init-Data');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // 0. Healthcheck & UptimeRobot Ping (Server uxlab qolmasligi uchun)
  if (pathname === '/health' || pathname === '/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime(), sync: storage.getSyncStatus(), time: new Date().toISOString() }));
    return;
  }

  // Render sovuq startda barcha API so'rovlardan oldin Google Sheets holati (PIN va AI kalitlar) tiklanganini kutish
  if (pathname.startsWith('/api/')) {
    await storage.ensureSynced();
  }

  // 1. Rolni tekshirish: GET /api/check-role?phone=...&chatId=...
  if (req.method === 'GET' && pathname === '/api/check-role') {
    const rawPhone = parsedUrl.query.phone || '';
    const rawChatId = parsedUrl.query.chatId || '';
    const initData = req.headers['x-telegram-init-data'] || parsedUrl.query.initData || '';
    const { found, isAdmin, cfg } = resolveRoleIdentity({ phone: rawPhone, chatId: rawChatId, initData });
    const hasAdminPin = !!(cfg.admin_pin_hash || cfg.admin_pin_env);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (found) {
      res.end(JSON.stringify({
        success: true,
        isTeacher: true,
        isAdmin,
        hasAdminPin,
        needsPinSetup: isAdmin && !hasAdminPin,
        teacherHasPin: !!(found.pinHash || found.pinCode || cfg.teacher_default_pin_hash || cfg.teacher_pin_env),
        teacher: sanitizeTeacherPublic(found)
      }));
    } else {
      res.end(JSON.stringify({ success: true, isTeacher: false, hasAdminPin, role: 'student' }));
    }
    return;
  }

  // 1.1 Birinchi marta Admin himoya kodini (PIN) o'rnatish: POST /api/auth/set-pin
  if (req.method === 'POST' && pathname === '/api/auth/set-pin') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const pin = String(data.pin || '').trim();
        if (pin.length < 4 || pin.length > 12) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Himoya kodi 4 dan 12 tagacha belgidan iborat bo\'lishi kerak' }));
          return;
        }
        const cfg = getConfig();
        const hasAdminPin = !!(cfg.admin_pin_hash || cfg.admin_pin_env);
        if (hasAdminPin) {
          const adminAuth = requirePanelAuth(req, res, true);
          if (!adminAuth) return;
        } else {
          const { isAdmin } = resolveRoleIdentity({ phone: data.phone, chatId: data.chatId, initData: data.initData || req.headers['x-telegram-init-data'] });
          if (!isAdmin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Faqat Bosh Admin boshlang\'ich himoya kodini o\'rnata oladi' }));
            return;
          }
        }
        storage.saveConfig({ admin_pin_hash: storage.hashPin(pin) });
        const token = storage.signPanelToken({
          role: 'admin',
          phone: cfg.admin_phone || '',
          name: cfg.admin_name || 'Administrator',
          assignedCourse: 'Barcha kurslar'
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, token, isAdmin: true, role: 'admin', message: 'Admin himoya kodi o\'rnatildi' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: e.message }));
      }
    });
    return;
  }

  // 1.2 Admin/Ustoz himoya kodini tekshirish va sessiya tokeni olish: POST /api/auth/verify-pin
  if (req.method === 'POST' && pathname === '/api/auth/verify-pin') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const ip = getClientIp(req);
        const rec = pinAttempts.get(ip) || { count: 0, lockedUntil: 0 };
        if (rec.lockedUntil > Date.now()) {
          const secLeft = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: `Juda ko'p noto'g'ri urinish! ${secLeft} soniyadan keyin qayta urining.` }));
          return;
        }

        const data = JSON.parse(body || '{}');
        const pin = String(data.pin || '').trim();
        const cfg = getConfig();
        const { found, isAdmin, teachers } = resolveRoleIdentity({
          phone: data.phone,
          chatId: data.chatId,
          initData: data.initData || req.headers['x-telegram-init-data']
        });

        // 1) Admin PIN tekshiruvi
        if (storage.verifyPinHash(pin, cfg.admin_pin_hash, cfg.admin_pin_env)) {
          pinAttempts.delete(ip);
          const adminTeacher = (found && isAdmin) ? found : {
            id: 1,
            name: cfg.admin_name || 'Administrator',
            phone: cfg.admin_phone || '',
            role: 'Bosh Administrator & Ustoz',
            assignedCourse: 'Barcha kurslar',
            group: 'Barcha guruhlar'
          };
          const token = storage.signPanelToken({
            role: 'admin',
            phone: adminTeacher.phone || cfg.admin_phone || '',
            name: adminTeacher.name,
            assignedCourse: 'Barcha kurslar'
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, token, isAdmin: true, role: 'admin', teacher: sanitizeTeacherPublic(adminTeacher) }));
          return;
        }

        // 2) Ustoz yoki qo'shimcha Admin PIN tekshiruvi
        let matchedUser = null;
        if (found) {
          const okOwn = found.pinHash
            ? storage.verifyPinHash(pin, found.pinHash)
            : (found.pinCode && pin === String(found.pinCode));
          const okShared = !isAdmin && storage.verifyPinHash(pin, cfg.teacher_default_pin_hash, cfg.teacher_pin_env);
          if (okOwn || okShared) matchedUser = found;
        } else {
          matchedUser = teachers.find(t =>
            (t.pinHash && storage.verifyPinHash(pin, t.pinHash)) || (t.pinCode && pin === String(t.pinCode))
          ) || null;
        }

        if (matchedUser) {
          pinAttempts.delete(ip);
          const matchedIsAdmin = (matchedUser.role || '').toLowerCase().includes('admin') || storage.isAdminPhone(matchedUser.phone);
          const panelRole = matchedIsAdmin ? 'admin' : 'teacher';
          const token = storage.signPanelToken({
            role: panelRole,
            phone: matchedUser.phone || '',
            name: matchedUser.name || (matchedIsAdmin ? 'Administrator' : 'Ustoz'),
            assignedCourse: matchedIsAdmin ? 'Barcha kurslar' : (matchedUser.assignedCourse || matchedUser.group || 'Umumiy kurs')
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, token, isAdmin: matchedIsAdmin, role: panelRole, teacher: sanitizeTeacherPublic(matchedUser) }));
          return;
        }

        rec.count += 1;
        if (rec.count >= 6) {
          rec.lockedUntil = Date.now() + 60 * 1000;
          rec.count = 0;
        }
        pinAttempts.set(ip, rec);
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Himoya kodi noto\'g\'ri!' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: e.message }));
      }
    });
    return;
  }

  // 1.3 Admin/Ustoz himoya kodlarini Sozlamalardan yangilash (Admin): POST /api/auth/change-pin
  if (req.method === 'POST' && pathname === '/api/auth/change-pin') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const data = JSON.parse(body || '{}');
        const updates = {};
        if (typeof data.admin_pin === 'string' && data.admin_pin.trim()) {
          const ap = data.admin_pin.trim();
          if (ap.length < 4 || ap.length > 12) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Admin himoya kodi 4-12 ta belgi bo\'lishi kerak' }));
            return;
          }
          updates.admin_pin_hash = storage.hashPin(ap);
        }
        if (typeof data.teacher_default_pin === 'string') {
          const tp = data.teacher_default_pin.trim();
          if (tp && (tp.length < 4 || tp.length > 12)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'Ustoz umumiy kodi 4-12 ta belgi bo\'lishi kerak' }));
            return;
          }
          updates.teacher_default_pin_hash = tp ? storage.hashPin(tp) : '';
        }
        storage.saveConfig(updates);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Himoya kodlari yangilandi' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: e.message }));
      }
    });
    return;
  }

  // 2. Guruhlar ro'yxati: GET /api/groups
  if (req.method === 'GET' && pathname === '/api/groups') {
    const auth = requirePanelAuth(req, res, false);
    if (!auth) return;
    let allGroups = loadJSON(GROUPS_PATH);
    if (auth.role !== 'admin') {
      const phoneClean = cleanPhone(auth.phone);
      allGroups = allGroups.filter(g => cleanPhone(g.teacherPhone) === phoneClean);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, groups: allGroups }));
    return;
  }

  // 3. Yangi Guruh Ochish: POST /api/groups/add
  if (req.method === 'POST' && pathname === '/api/groups/add') {
    const auth = requirePanelAuth(req, res, false);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const { name, course, days, time, teacherPhone, teacherName } = JSON.parse(body);
        if (!name) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Guruh nomi talab qilinadi' }));
          return;
        }

        const groups = loadJSON(GROUPS_PATH);
        const newGroup = {
          id: Date.now(),
          name: name.trim(),
          course: course || name.trim(),
          teacherPhone: auth.role === 'admin' ? (teacherPhone || auth.phone || '') : (auth.phone || teacherPhone || ''),
          teacherName: auth.role === 'admin' ? (teacherName || auth.name || 'Ustoz') : (auth.name || teacherName || 'Ustoz'),
          days: days || 'Dush-Chor-Jum',
          time: time || '18:30 - 20:30',
          students: []
        };

        groups.push(newGroup);
        saveJSON(GROUPS_PATH, groups, 'groups');

        console.log('👥 Yangi guruh ochildi:', newGroup.name, `(${newGroup.teacherName})`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, group: newGroup }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 4. Guruhni o'chirish: DELETE /api/groups/:id
  if (req.method === 'DELETE' && pathname.startsWith('/api/groups/')) {
    const auth = requirePanelAuth(req, res, false);
    if (!auth) return;
    const id = parseInt(pathname.split('/').pop());
    let groups = loadJSON(GROUPS_PATH);
    if (auth.role !== 'admin') {
      const target = groups.find(g => g.id === id);
      if (target && target.teacherPhone && cleanPhone(target.teacherPhone) !== cleanPhone(auth.phone)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Faqat o\'zingizning guruhingizni o\'chira olasiz' }));
        return;
      }
    }
    groups = groups.filter(g => g.id !== id);
    saveJSON(GROUPS_PATH, groups, 'groups');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'Guruh o\'chirildi' }));
    return;
  }

  // 5. O'qituvchilar ro'yxati (Admin): GET /api/teachers
  if (req.method === 'GET' && pathname === '/api/teachers') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const teachers = loadJSON(TEACHERS_PATH).map(({ pinHash, ...rest }) => rest);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, teachers }));
    return;
  }

  // 6. Yangi o'qituvchi qo'shish (Admin): POST /api/teachers/add
  if (req.method === 'POST' && pathname === '/api/teachers/add') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const { name, phone, role, assignedCourse, group, pin } = JSON.parse(body);
        if (!name || !phone) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Ism va telefon raqam talab qilinadi' }));
          return;
        }

        const teachers = loadJSON(TEACHERS_PATH);
        const cleanNewPhone = cleanPhone(phone);
        const existing = teachers.find(t => cleanPhone(t.phone) === cleanNewPhone);

        if (existing) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Bu telefon raqamli o\'qituvchi allaqachon mavjud!' }));
          return;
        }

        let formattedPhone = phone.trim();
        if (!formattedPhone.startsWith('+')) {
          formattedPhone = '+' + formattedPhone;
        }
        const rawPin = String(pin || '').trim() || String(Math.floor(1000 + Math.random() * 9000));
        if (rawPin.length < 4 || rawPin.length > 12) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Ustoz himoya kodi 4-12 ta belgi bo\'lishi kerak' }));
          return;
        }

        const roleStr = role?.trim() || 'Ustoz';
        const isAddedAdmin = roleStr.toLowerCase().includes('admin');
        const groupStr = group?.trim() || (isAddedAdmin ? 'Barcha guruhlar' : 'Asosiy guruh');
        const courseStr = assignedCourse?.trim() || (isAddedAdmin ? 'Barcha kurslar' : groupStr);

        const newTeacher = {
          id: Date.now(),
          name: name.trim(),
          phone: formattedPhone,
          role: roleStr,
          assignedCourse: courseStr,
          group: groupStr,
          pinCode: rawPin,
          pinHash: storage.hashPin(rawPin)
        };

        teachers.push(newTeacher);
        saveJSON(TEACHERS_PATH, teachers, 'teachers');

        const { pinHash, ...safeTeacher } = newTeacher;
        console.log('👨‍🏫 Yangi o\'qituvchi qo\'shildi:', safeTeacher.name, safeTeacher.phone);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, teacher: safeTeacher }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 6.1 Ustoz himoya kodini yangilash (Admin): POST /api/teachers/pin
  if (req.method === 'POST' && pathname === '/api/teachers/pin') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const { id, pin } = JSON.parse(body || '{}');
        const rawPin = String(pin || '').trim();
        if (rawPin.length < 4 || rawPin.length > 12) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Himoya kodi 4-12 ta belgi bo\'lishi kerak' }));
          return;
        }
        const teachers = loadJSON(TEACHERS_PATH, []);
        const target = teachers.find(t => String(t.id) === String(id));
        if (!target) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Ustoz topilmadi' }));
          return;
        }
        target.pinCode = rawPin;
        target.pinHash = storage.hashPin(rawPin);
        saveJSON(TEACHERS_PATH, teachers, 'teachers');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, id: target.id, pinCode: rawPin }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: e.message }));
      }
    });
    return;
  }

  // 7. O'qituvchini o'chirish (Admin): DELETE /api/teachers/:id
  if (req.method === 'DELETE' && pathname.startsWith('/api/teachers/')) {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const id = parseInt(pathname.split('/').pop());
    let teachers = loadJSON(TEACHERS_PATH);
    teachers = teachers.filter(t => t.id !== id);
    saveJSON(TEACHERS_PATH, teachers, 'teachers');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'O\'qituvchi o\'chirildi' }));
    return;
  }

  // 8. Yangi Arizalarni olish: GET /api/leads
  if (req.method === 'GET' && pathname === '/api/leads') {
    const auth = requirePanelAuth(req, res, false);
    if (!auth) return;
    const teachers = loadJSON(TEACHERS_PATH);
    const currentTeacher = teachers.find(t => cleanPhone(t.phone) === cleanPhone(auth.phone));
    let leads = loadJSON(LEADS_PATH).reverse();

    if (auth.role !== 'admin') {
      const assigned = (currentTeacher?.assignedCourse || currentTeacher?.group || auth.assignedCourse || '').toLowerCase();
      leads = leads.filter(l => {
        const leadCourse = (l.course || '').toLowerCase();
        if (!assigned || assigned.includes('barcha') || assigned.includes('umumiy')) return true;
        if (assigned.includes('ielts') && (leadCourse.includes('ielts') || leadCourse.includes('sinov'))) return true;
        if (assigned.includes('english') && (leadCourse.includes('english') || leadCourse.includes('ingliz'))) return true;
        if (assigned.includes('front') && (leadCourse.includes('front') || leadCourse.includes('react') || leadCourse.includes('it'))) return true;
        if (assigned.includes('matem') && leadCourse.includes('matem')) return true;
        return leadCourse.includes(assigned) || assigned.includes(leadCourse);
      });
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, leads }));
    return;
  }

  // 9. Davomatni saqlash va Telegram orqali Ota-onaga Xabar Yuborish: POST /api/attendance
  if (req.method === 'POST' && pathname === '/api/attendance') {
    const auth = requirePanelAuth(req, res, false);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const record = JSON.parse(body);
        let records = loadJSON(ATTENDANCE_PATH);
        records.push({ ...record, savedAt: new Date().toISOString() });
        saveJSON(ATTENDANCE_PATH, records, 'attendance');

        // Darsga kelmagan (absent) o'quvchilar ota-onasiga (yoki o'quvchiga) Telegram xabarnoma (0 so'm, SMS siz!)
        if (record.absentStudents && Array.isArray(record.absentStudents)) {
          const cfgAtt = getConfig();
          const users = loadJSON(path.join(__dirname, 'users.json'), {});
          for (const s of record.absentStudents) {
            const parentChatId = s.parentChatId || findStudentChatId(s.parentPhone, users);
            const studentChatId = s.chatId || findStudentChatId(s.phone, users);
            const targetChatId = parentChatId || studentChatId;
            console.log(`⚠️ Davomat xabarnomasi: ${s.name} (${record.groupName}) darsga kelmadi.`);
            if (targetChatId) {
              const greeting = parentChatId
                ? `Hurmatli ota-ona!\nFarzandingiz <b>${s.name}</b>`
                : `Hurmatli <b>${s.name}</b>! Siz`;
              const alertMsg = `
⚠️ <b>Darsga qatnashmadi xabarnomasi</b>

${greeting} bugun <b>${record.groupName || 'dars'}</b> mashg'ulotiga kelmadi.

<i>Ma'lumot uchun markaz ma'muriyati bilan bog'lanishingiz mumkin: ${cfgAtt.center_phone}
— ${cfgAtt.center_name}</i>
              `.trim();
              await sendTelegramMessage(targetChatId, alertMsg);
            }
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Davomat saqlandi va xabarnomalar yuborildi' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 10. To'lov chekini yuklash va Adminga yuborish (Masterplan 4-band): POST /api/receipts/upload
  if (req.method === 'POST' && pathname === '/api/receipts/upload') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { studentName, studentPhone, course, amount, receiptImage, chatId } = JSON.parse(body);
        
        const receiptId = 'CHK-' + Date.now().toString().slice(-6);
        let imageBuffer = null;
        let imageUrl = null;

        // Base64 rasmni faylga va Bufferga aylantirish
        if (receiptImage && receiptImage.includes('base64,')) {
          try {
            const base64Data = receiptImage.split('base64,')[1];
            imageBuffer = Buffer.from(base64Data, 'base64');
            const fileName = `${receiptId}.jpg`;
            const filePath = path.join(RECEIPTS_DIR, fileName);
            fs.writeFileSync(filePath, imageBuffer);
            imageUrl = `/receipts/${fileName}`;
          } catch (imgErr) {
            console.error('Rasm saqlashda xato:', imgErr);
          }
        }

        const receiptData = {
          receiptId,
          studentName: studentName || 'Noma\'lum o\'quvchi',
          studentPhone: studentPhone || '',
          course: course || 'Umumiy kurs',
          amount: amount || '850 000 so\'m',
          imageUrl: imageUrl || null,
          chatId: chatId || null,
          status: 'Kutilmoqda',
          createdAt: new Date().toISOString()
        };

        const receiptsFile = path.join(__dirname, 'receipts.json');
        let receipts = loadJSON(receiptsFile);
        receipts.push(receiptData);
        saveJSON(receiptsFile, receipts, 'receipts');

        storage.pushToSheets({
          action: 'payment_pending',
          name: receiptData.studentName,
          phone: receiptData.studentPhone,
          course: receiptData.course,
          amount: receiptData.amount,
          status: 'Kutilmoqda'
        }).catch(() => {});

        console.log(`🧾 Yangi to'lov cheki keldi: ${receiptId} (${receiptData.studentName})`);

        // Bosh Adminga bildirishnoma va tasdiqlash tugmalarini yuborish
        const adminText = `
🧾 <b>Yangi To'lov Cheki Keldi!</b> (#${receiptId})

👤 <b>O'quvchi:</b> ${receiptData.studentName}
📞 <b>Telefon:</b> ${receiptData.studentPhone}
📚 <b>Kurs:</b> ${receiptData.course}
💰 <b>Summa:</b> ${receiptData.amount}
⏰ <b>Sana:</b> ${new Date().toLocaleDateString('uz-UZ')} ${new Date().toLocaleTimeString('uz-UZ')}

<i>Admin, iltimos chekni tekshirib tasdiqlang yoki rad eting:</i>
        `.trim();

        const cfg = getConfig();
        const inlineKeyboard = [];

        if (imageUrl && cfg.web_app_url) {
          inlineKeyboard.push([
            { text: '🔍 Chekni To\'liq Ko\'rish (Veb)', url: `${cfg.web_app_url}${imageUrl}` }
          ]);
        }

        inlineKeyboard.push([
          { text: 'Tasdiqlash ✅', callback_data: `approve_receipt_${receiptId}` },
          { text: 'Rad etish ❌', callback_data: `reject_receipt_${receiptId}` }
        ]);

        const replyMarkup = { inline_keyboard: inlineKeyboard };

        if (imageBuffer) {
          const tgPhotoRes = await notifyAdminPhoto(imageBuffer, adminText, replyMarkup);
          const photoSizes = tgPhotoRes?.result?.photo;
          const fileId = Array.isArray(photoSizes) && photoSizes.length > 0 ? photoSizes[photoSizes.length - 1].file_id : '';
          if (fileId) {
            receiptData.telegramFileId = fileId;
            saveJSON(receiptsFile, receipts, 'receipts');
          }
        } else {
          await notifyAdmin(adminText, replyMarkup);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, receiptId, message: 'Chek adminga tekshirish uchun yuborildi' }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 10.1 To'lov cheklari ro'yxati (Admin): GET /api/receipts
  if (req.method === 'GET' && pathname === '/api/receipts') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const receipts = loadJSON(path.join(__dirname, 'receipts.json'), []);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, receipts: [...receipts].reverse() }));
    return;
  }

  // 10.2 To'lov chekini Mini App orqali tasdiqlash / rad etish (Admin): POST /api/receipts/decision
  if (req.method === 'POST' && pathname === '/api/receipts/decision') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { receiptId, decision, adminName } = JSON.parse(body);
        const receiptsFile = path.join(__dirname, 'receipts.json');
        const receipts = loadJSON(receiptsFile, []);
        const receipt = receipts.find(r => r.receiptId === receiptId);
        if (!receipt) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Chek topilmadi' }));
          return;
        }

        const isApproved = decision === 'approve';
        receipt.status = isApproved ? 'Tasdiqlandi' : 'Rad etildi';
        if (isApproved) {
          receipt.approvedBy = adminName || 'Admin';
          receipt.approvedAt = new Date().toISOString();
        } else {
          receipt.rejectedBy = adminName || 'Admin';
          receipt.rejectedAt = new Date().toISOString();
        }
        saveJSON(receiptsFile, receipts, 'receipts');

        const targetChatId = receipt.chatId || findStudentChatId(receipt.studentPhone);
        const cfgRec = getConfig();
        if (targetChatId) {
          const msg = isApproved
            ? `✅ <b>To'lov chekingiz tasdiqlandi!</b>\n\nHurmatli <b>${receipt.studentName}</b>!\n<b>${receipt.amount}</b> (${receipt.course}) bo'yicha to'lovingiz tasdiqlandi.\n🏷 <b>Kvitansiya:</b> #${receipt.receiptId}\n\n<i>— ${cfgRec.center_name}</i>`
            : `❌ <b>To'lov cheki rad etildi</b>\n\nHurmatli <b>${receipt.studentName}</b>, #${receipt.receiptId} raqamli to'lov chekingiz tasdiqlanmadi. Iltimos, skrinshotni qaytadan yuklang yoki ma'muriyat bilan bog'laning (${cfgRec.center_phone}).`;
          await sendTelegramMessage(targetChatId, msg);
        }

        storage.pushToSheets({
          action: isApproved ? 'payment_verified' : 'payment_rejected',
          receiptId: receipt.receiptId,
          name: receipt.studentName,
          phone: receipt.studentPhone,
          course: receipt.course,
          amount: receipt.amount,
          status: isApproved ? 'To\'landi' : 'Rad etildi',
          date: new Date().toISOString()
        }).catch(() => {});

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, receipt }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 11. Mock Test Avtomatizatsiyasi (Masterplan 9-band): POST /api/mock/register
  if (req.method === 'POST' && pathname === '/api/mock/register') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { studentName, studentPhone, shift, date, chatId } = JSON.parse(body);
        if (!studentName || !studentPhone) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'Ism va telefon kerak' }));
          return;
        }

        const mockConfig = loadJSON(MOCK_CONFIG_PATH) || {};
        let mockRegistrations = loadJSON(MOCK_PATH) || [];
        const ticketNumber = '#MOCK-' + (mockRegistrations.length + 1).toString().padStart(3, '0');
        const resolvedChatId = chatId || findStudentChatId(studentPhone);
        const examTitle = mockConfig.title || 'Rasmiy IELTS Mock Imtihoni';
        const examDate = date || mockConfig.date || 'Har shanba';
        const chosenShift = shift || mockConfig.shift1Name || '1-smena (10:00 - 13:00)';

        const newReg = {
          ticketNumber,
          studentName,
          studentPhone,
          shift: chosenShift,
          examTitle,
          date: examDate,
          chatId: resolvedChatId || null,
          status: 'Tasdiqlandi',
          registeredAt: new Date().toISOString()
        };

        mockRegistrations.push(newReg);
        saveJSON(MOCK_PATH, mockRegistrations, 'mock_tests');

        // Google Sheets ga yuborish (Mock test varag'i)
        storage.pushToSheets({
          action: 'mock_register',
          ticketNumber,
          name: studentName,
          phone: studentPhone,
          course: examTitle,
          preferredTime: chosenShift
        }).catch(() => {});

        // O'quvchining Telegram chatiga shaxsiy kirish chiptasini (biletini) yuborish
        let ticketSentToTelegram = false;
        if (resolvedChatId) {
          const cfgMock = getConfig();
          const ticketMsg = `
🎟 <b>RASMIY MOCK TEST CHIPTASI</b>

🔖 <b>Bilet raqami:</b> <code>${ticketNumber}</code>
📚 <b>Imtihon:</b> ${examTitle}
📅 <b>Sana:</b> ${examDate}
⏰ <b>Smena:</b> ${chosenShift}
👤 <b>Talaba:</b> ${studentName}
📞 <b>Telefon:</b> ${studentPhone}

✅ <i>Imtihonga kelganingizda ushbu bilet raqamini (yoki xabarni) administratorga ko'rsating!</i>
<i>— ${cfgMock.center_name}</i>
          `.trim();
          const tgRes = await sendTelegramMessage(resolvedChatId, ticketMsg);
          ticketSentToTelegram = !!(tgRes && tgRes.ok);
        }

        // Adminga ham qisqa bildirishnoma yuborish
        notifyAdmin(`🎟 <b>Yangi Mock Test Chiptasi:</b> ${ticketNumber}\n👤 ${studentName} (${studentPhone})\n⏰ ${chosenShift}`).catch(() => {});

        console.log(`🎟 Mock Test chiptasi berildi: ${ticketNumber} (${studentName})`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          ticketNumber,
          ticketSentToTelegram,
          registration: newReg,
          message: 'Mock testga muvaffaqiyatli yozildingiz!'
        }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 12. Mock Test Bandlik ko'rsatkichlari, Holati va Talabalar ro'yxati: GET /api/mock/slots
  if (req.method === 'GET' && pathname === '/api/mock/slots') {
    const mockConfig = loadJSON(MOCK_CONFIG_PATH) || { isOpen: false, shift1Slots: 15, shift2Slots: 10 };
    const mockRegistrations = loadJSON(MOCK_PATH) || [];
    const shift1Name = mockConfig.shift1Name || '1-smena (10:00 - 13:00)';
    const shift2Name = mockConfig.shift2Name || '2-smena (14:00 - 17:00)';
    const shift1Slots = mockConfig.shift1Slots || 15;
    const shift2Slots = mockConfig.shift2Slots || 10;
    const shift1Count = mockRegistrations.filter(r => r.shift && (r.shift === shift1Name || r.shift.includes('1-smena'))).length;
    const shift2Count = mockRegistrations.filter(r => r.shift && (r.shift === shift2Name || r.shift.includes('2-smena'))).length;
    const panelAuth = storage.verifyPanelToken(getBearerToken(req));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      isOpen: !!mockConfig.isOpen,
      title: mockConfig.title || "Rasmiy IELTS Mock Imtihoni",
      date: mockConfig.date || "Har shanba",
      price: mockConfig.price || "50 000 so'm",
      description: mockConfig.description || "Har shanba xalqaro standartda 4 ta bo'lim (L, R, W, S) bo'yicha imtihon va tezkor baholash.",
      shift1: { name: shift1Name, total: shift1Slots, booked: shift1Count, remaining: Math.max(0, shift1Slots - shift1Count) },
      shift2: { name: shift2Name, total: shift2Slots, booked: shift2Count, remaining: Math.max(0, shift2Slots - shift2Count) },
      registrations: panelAuth?.role === 'admin' ? [...mockRegistrations].reverse() : []
    }));
    return;
  }

  // 12.0 Mock Test ro'yxatini tozalash (Admin): POST /api/mock/reset
  if (req.method === 'POST' && pathname === '/api/mock/reset') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    saveJSON(MOCK_PATH, [], 'mock_tests');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'Mock test ro\'yxati yangi imtihon uchun tozalandi' }));
    return;
  }

  // 12.1 Mock Test E'lon Berish & Ochish (Admin): POST /api/mock/publish
  if (req.method === 'POST' && pathname === '/api/mock/publish') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        let mockConfig = loadJSON(MOCK_CONFIG_PATH) || {};
        mockConfig.isOpen = true;
        mockConfig.title = data.title || "Rasmiy IELTS Mock Imtihoni";
        mockConfig.date = data.date || "Har shanba";
        mockConfig.price = data.price || "50 000 so'm";
        mockConfig.description = data.description || "Har shanba 4 ta bo'lim bo'yicha imtihon.";
        mockConfig.shift1Name = data.shift1Name || "1-smena (10:00 - 13:00)";
        mockConfig.shift1Slots = parseInt(data.shift1Slots, 10) || 15;
        mockConfig.shift2Name = data.shift2Name || "2-smena (14:00 - 17:00)";
        mockConfig.shift2Slots = parseInt(data.shift2Slots, 10) || 10;
        mockConfig.publishedAt = new Date().toISOString();
        saveJSON(MOCK_CONFIG_PATH, mockConfig, 'mock_config');

        console.log(`📢 Yangi Mock Test e'lon qilindi: ${mockConfig.title} (${mockConfig.date})`);

        // Telegram kanalga marketing e'lonini yuborish
        let channelWarn = '';
        if (data.sendTelegram) {
          if (typeof data.mockTemplate === 'string' && data.saveTemplate) {
            saveConfig({ mock_template: data.mockTemplate.trim() });
          }
          const cfg = getConfig();
          const targetChannel = storage.normalizeChannelTarget(data.channelUsername || cfg.channel_username);
          if (!targetChannel) {
            channelWarn = ' (Telegram kanal @username kiritilmagan — Auto-SMM bo\'limida kanalni saqlang)';
          } else {
            const tpl = (typeof data.mockTemplate === 'string' && data.mockTemplate.trim())
              ? data.mockTemplate.trim()
              : (cfg.mock_template || storage.DEFAULT_MOCK_TEMPLATE);
            const postText = (typeof data.customPostText === 'string' && data.customPostText.trim())
              ? data.customPostText.trim()
              : storage.renderMessageTemplate(tpl, {
                  center_name: cfg.center_name,
                  title: mockConfig.title,
                  date: mockConfig.date,
                  price: mockConfig.price,
                  description: mockConfig.description,
                  shift1: mockConfig.shift1Name,
                  shift1_slots: mockConfig.shift1Slots,
                  shift2: mockConfig.shift2Name,
                  shift2_slots: mockConfig.shift2Slots,
                  address: cfg.center_address,
                  phone: cfg.center_phone
                });

            const replyMarkup = {
              inline_keyboard: [
                [{ text: '🎟 Mock Testga Yozilish (Chipta Olish)', url: `https://t.me/${cfg.bot_username || 'eduwithn8n_bot'}?start=mock` }]
              ]
            };

            try {
              const tgRes = await sendTelegramMessage(targetChannel, postText, replyMarkup);
              if (!tgRes || !tgRes.ok) {
                channelWarn = ` (Kanalga yuborilmadi: ${tgRes?.description || 'Bot kanalda admin ekanini tekshiring'})`;
              }
            } catch (te) {
              channelWarn = ' (Kanalga ulanishda xatolik)';
            }
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Mock test muvaffaqiyatli e\'lon qilindi!' + channelWarn, mockConfig }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: e.message }));
      }
    });
    return;
  }

  // 12.2 Mock Test Holatini boshqarish (Admin): POST /api/mock/toggle
  if (req.method === 'POST' && pathname === '/api/mock/toggle') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        let mockConfig = loadJSON(MOCK_CONFIG_PATH) || {};
        mockConfig.isOpen = !!data.isOpen;
        if (data.title) mockConfig.title = data.title;
        if (data.description) mockConfig.description = data.description;
        if (data.date) mockConfig.date = data.date;
        if (data.shift1Slots) mockConfig.shift1Slots = parseInt(data.shift1Slots, 10);
        if (data.shift2Slots) mockConfig.shift2Slots = parseInt(data.shift2Slots, 10);
        saveJSON(MOCK_CONFIG_PATH, mockConfig, 'mock_config');
        console.log(`🎯 Mock Test holati o'zgartirildi: ${mockConfig.isOpen ? "OCHIQ (Faol)" : "YOPIQ (Yashirin)"}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, mockConfig }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Xatolik yuz berdi' }));
      }
    });
    return;
  }

  // 12.2 Kurslar ro'yxati (Google Sheets bilan sinxronlangan): GET /api/courses
  if (req.method === 'GET' && pathname === '/api/courses') {
    await storage.syncCoursesOnly(parsedUrl.query.refresh === '1');
    const courses = storage.normalizeCourseList(loadJSON(COURSES_PATH) || []);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, courses }));
    return;
  }

  // 12.3 Yangi kurs qo'shish (Admin): POST /api/courses/add
  if (req.method === 'POST' && pathname === '/api/courses/add') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const newCourse = JSON.parse(body);
        let courses = loadJSON(COURSES_PATH) || [];
        newCourse.id = Date.now();
        newCourse.createdAt = new Date().toISOString();
        courses.unshift(newCourse);
        const normalized = storage.normalizeCourseList(courses);
        saveJSON(COURSES_PATH, normalized);
        storage.markCoursesFresh();
        await storage.pushToSheets({ action: 'sync_course_add', course: newCourse });
        console.log(`📚 Yangi kurs qo'shildi: ${newCourse.name}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, course: newCourse }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Kurs qo\'shishda xatolik' }));
      }
    });
    return;
  }

  // 12.4 Kursni o'chirish (Admin): POST /api/courses/delete
  if (req.method === 'POST' && pathname === '/api/courses/delete') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { id } = JSON.parse(body);
        let courses = loadJSON(COURSES_PATH) || [];
        const removed = courses.find(c => c.id == id);
        courses = courses.filter(c => c.id != id);
        saveJSON(COURSES_PATH, courses);
        storage.markCoursesFresh();
        await storage.pushToSheets({ action: 'sync_course_delete', id, name: removed?.name || '' });
        console.log(`🗑 Kurs o'chirildi (ID: ${id})`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'O\'chirishda xatolik' }));
      }
    });
    return;
  }

  // 13. Auto-SMM: AI Marketing Posti Generator (Admin): POST /api/smm/generate
  if (req.method === 'POST' && pathname === '/api/smm/generate') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const { course, teacher, days, time, price, discount, description, template, saveTemplate } = JSON.parse(body);
        if (typeof template === 'string' && saveTemplate) {
          saveConfig({ smm_template: template.trim() });
        }
        const cfgSmm = getConfig();
        const activeTemplate = (typeof template === 'string' && template.trim())
          ? template.trim()
          : (cfgSmm.smm_template || storage.DEFAULT_SMM_TEMPLATE);

        const marketingPost = storage.renderMessageTemplate(activeTemplate, {
          center_name: cfgSmm.center_name,
          course: course || "O'quv kursi",
          description: description || '',
          teacher: teacher || 'Malakali ustoz',
          days: days || '',
          time: time || '',
          price: price || '',
          discount: discount || '',
          address: cfgSmm.center_address,
          phone: cfgSmm.center_phone
        });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, postText: marketingPost }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 14. Kanalga Post Chiqarish (Admin): POST /api/smm/post
  if (req.method === 'POST' && pathname === '/api/smm/post') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { postText, channelUsername } = JSON.parse(body);
        const cfg = getConfig();
        const targetChannel = storage.normalizeChannelTarget(channelUsername || cfg.channel_username);

        if (!targetChannel) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Telegram kanal @username ni kiriting!' }));
          return;
        }

        if (channelUsername) {
          saveConfig({ channel_username: targetChannel });
        }

        const replyMarkup = {
          inline_keyboard: [
            [{ text: '✍️ Kursga Yozilish', url: `https://t.me/${cfg.bot_username || 'eduwithn8n_bot'}?start=enroll` }]
          ]
        };

        const result = await sendTelegramMessage(targetChannel, postText, replyMarkup);
        if (!result || !result.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: false,
            error: result?.description || 'Kanalga yuborib bo\'lmadi (Bot kanalda Admin ekanini tekshiring)'
          }));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, result, channel: targetChannel, message: `Post ${targetChannel} kanaliga yuborildi!` }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 14.1 Markaz sozlamalari (White-Label + Telegram kanal): GET /api/settings, POST /api/settings/channel, POST /api/settings/center
  if (req.method === 'GET' && pathname === '/api/settings') {
    const cfg = getConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      channel_username: cfg.channel_username || '',
      center_name: cfg.center_name,
      center_tagline: cfg.center_tagline,
      center_address: cfg.center_address,
      center_phone: cfg.center_phone,
      center_logo: cfg.center_logo || '',
      center_card_number: cfg.center_card_number || '',
      center_card_holder: cfg.center_card_holder || '',
      admin_name: cfg.admin_name,
      bot_username: cfg.bot_username,
      has_gemini_key: !!cfg.gemini_api_key,
      has_groq_key: !!cfg.groq_api_key,
      has_admin_pin: !!(cfg.admin_pin_hash || cfg.admin_pin_env),
      has_teacher_default_pin: !!(cfg.teacher_default_pin_hash || cfg.teacher_pin_env),
      smm_template: cfg.smm_template || storage.DEFAULT_SMM_TEMPLATE,
      mock_template: cfg.mock_template || storage.DEFAULT_MOCK_TEMPLATE,
      default_smm_template: storage.DEFAULT_SMM_TEMPLATE,
      default_mock_template: storage.DEFAULT_MOCK_TEMPLATE,
      ai_provider: cfg.gemini_api_key ? 'gemini' : (cfg.groq_api_key ? 'groq' : 'n8n')
    }));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/settings/center') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const updates = {};
        if (typeof data.center_name === 'string' && data.center_name.trim()) updates.center_name = data.center_name.trim();
        if (typeof data.center_tagline === 'string' && data.center_tagline.trim()) updates.center_tagline = data.center_tagline.trim();
        if (typeof data.center_address === 'string' && data.center_address.trim()) updates.center_address = data.center_address.trim();
        if (typeof data.center_phone === 'string' && data.center_phone.trim()) updates.center_phone = data.center_phone.trim();
        if (typeof data.channel_username === 'string') updates.channel_username = storage.normalizeChannelTarget(data.channel_username);
        if (typeof data.center_card_number === 'string') updates.center_card_number = data.center_card_number.trim();
        if (typeof data.center_card_holder === 'string') updates.center_card_holder = data.center_card_holder.trim();
        if (typeof data.gemini_api_key === 'string') updates.gemini_api_key = data.gemini_api_key.trim();
        if (typeof data.groq_api_key === 'string') updates.groq_api_key = data.groq_api_key.trim();
        if (typeof data.smm_template === 'string') updates.smm_template = data.smm_template.trim();
        if (typeof data.mock_template === 'string') updates.mock_template = data.mock_template.trim();
        if (typeof data.center_logo === 'string') {
          const logoVal = data.center_logo.trim();
          if (logoVal.length > 42000) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Logo hajmi juda katta, kichikroq rasm tanlang' }));
            return;
          }
          updates.center_logo = logoVal;
        }
        saveConfig(updates);
        const cfg = getConfig();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          channel_username: cfg.channel_username,
          center_name: cfg.center_name,
          center_tagline: cfg.center_tagline,
          center_address: cfg.center_address,
          center_phone: cfg.center_phone,
          center_logo: cfg.center_logo || '',
          center_card_number: cfg.center_card_number || '',
          center_card_holder: cfg.center_card_holder || '',
          smm_template: cfg.smm_template || storage.DEFAULT_SMM_TEMPLATE,
          mock_template: cfg.mock_template || storage.DEFAULT_MOCK_TEMPLATE,
          default_smm_template: storage.DEFAULT_SMM_TEMPLATE,
          default_mock_template: storage.DEFAULT_MOCK_TEMPLATE,
          has_gemini_key: !!cfg.gemini_api_key,
          has_groq_key: !!cfg.groq_api_key,
          ai_provider: cfg.gemini_api_key ? 'gemini' : (cfg.groq_api_key ? 'groq' : 'n8n')
        }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 14.1.1 Native AI Chat (Gemini / Groq, bo'lmasa zaxira n8n): POST /api/ai-chat
  if (req.method === 'POST' && pathname === '/api/ai-chat') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');
        const q = data.question || data.message || '';
        const sessionKey = data.chat_id || data.user_id || 'guest';
        const result = await aiAgent.ask(q, sessionKey, { name: data.name || '', phone: data.phone || '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, answer: result.answer, provider: result.provider }));
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/settings/channel') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const { channelUsername } = JSON.parse(body);
        const ch = storage.normalizeChannelTarget(channelUsername);
        saveConfig({ channel_username: ch });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, channel_username: ch }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 14.2 O'quvchi shaxsiy kabineti (Haqiqiy Davomat va To'lov holati): GET /api/student/profile
  if (req.method === 'GET' && pathname === '/api/student/profile') {
    const rawPhone = parsedUrl.query.phone || '';
    const rawChatId = parsedUrl.query.chatId || '';
    const rawName = (parsedUrl.query.name || '').trim().toLowerCase();
    const users = loadJSON(path.join(__dirname, 'users.json'), {});

    let phoneClean = cleanPhone(rawPhone);
    let studentName = rawName;
    if (!phoneClean && rawChatId) {
      for (const p in users) {
        if (Number(users[p]?.chatId) === Number(rawChatId)) {
          phoneClean = cleanPhone(p);
          studentName = studentName || String(users[p]?.name || '').toLowerCase();
          break;
        }
      }
    }

    const records = loadJSON(ATTENDANCE_PATH) || [];
    const history = [];
    let presentCount = 0;
    let absentCount = 0;

    const matchesStudent = (s) => {
      const sp = cleanPhone(s?.phone);
      const sn = String(s?.name || '').trim().toLowerCase();
      if (phoneClean && sp && (sp === phoneClean || sp.endsWith(phoneClean) || phoneClean.endsWith(sp))) return true;
      if (studentName && sn && sn === studentName) return true;
      return false;
    };

    records.forEach(rec => {
      if (Array.isArray(rec.presentStudents) && rec.presentStudents.some(matchesStudent)) {
        presentCount++;
        history.push({ groupName: rec.groupName || 'Guruh', date: rec.date || '', status: 'Keldi', savedAt: rec.savedAt || '' });
      } else if (Array.isArray(rec.absentStudents) && rec.absentStudents.some(matchesStudent)) {
        absentCount++;
        history.push({ groupName: rec.groupName || 'Guruh', date: rec.date || '', status: 'Kelmadi', savedAt: rec.savedAt || '' });
      }
    });

    const total = presentCount + absentCount;
    const rate = total > 0 ? Math.round((presentCount / total) * 100) : 0;

    const { yearMonth } = getTashkentNow();
    const receipts = loadJSON(path.join(__dirname, 'receipts.json'), []);
    const myReceipts = receipts.filter(r => {
      const rp = cleanPhone(r.studentPhone);
      if (rawChatId && r.chatId && Number(r.chatId) === Number(rawChatId)) return true;
      if (phoneClean && rp && (rp === phoneClean || rp.endsWith(phoneClean) || phoneClean.endsWith(rp))) return true;
      return false;
    });
    // Oylik to'lov har oyda yangilanadi: faqat joriy oy (YYYY-MM) cheklarini tekshiramiz
    const thisMonthReceipts = myReceipts.filter(r => {
      const stamp = String(r.approvedAt || r.createdAt || r.submittedAt || r.date || '');
      return stamp.startsWith(yearMonth);
    });
    const approvedThisMonth = thisMonthReceipts.find(r => r.status === 'Tasdiqlandi');
    const latestReceipt = approvedThisMonth || (thisMonthReceipts.length > 0 ? thisMonthReceipts[thisMonthReceipts.length - 1] : null);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      yearMonth,
      attendance: {
        total,
        presentCount,
        absentCount,
        rate,
        history: history.reverse().slice(0, 6)
      },
      latestReceipt
    }));
    return;
  }

  // 15. Direktor uchun Haqiqiy Oylik Hisobot (Masterplan 7-band): GET /api/director/report
  if (req.method === 'GET' && pathname === '/api/director/report') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const report = buildDirectorReportData();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, report }));
    return;
  }

  // 15.1 Direktor oylik hisobotini Telegramga darhol yuborish: POST /api/director/send-telegram
  if (req.method === 'POST' && pathname === '/api/director/send-telegram') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    try {
      const result = await sendDirectorMonthlyReport(true);
      res.writeHead(result.sent ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: !!result.sent, ...result }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 15.2 To'lov qilmagan o'quvchilarga Telegram eslatma yuborish: POST /api/admin/send-payment-reminders
  if (req.method === 'POST' && pathname === '/api/admin/send-payment-reminders') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    try {
      const result = await sendPaymentReminders(true);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: e.message }));
    }
    return;
  }

  // 15.3 Barcha o'quvchilar va oylik to'lov holatlari (Admin Panel): GET /api/admin/students-payments
  if (req.method === 'GET' && pathname === '/api/admin/students-payments') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const overview = getStudentsPaymentOverview();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, ...overview }));
    return;
  }

  // 15.4 Barcha o'quvchilar to'lov holatini Google Sheets ga majburiy sinxronlash: POST /api/admin/sync-payments-sheet
  if (req.method === 'POST' && pathname === '/api/admin/sync-payments-sheet') {
    const auth = requirePanelAuth(req, res, true);
    if (!auth) return;
    const result = await syncStudentsPaymentsToSheet();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: !!result.ok, ...result }));
    return;
  }

  function extractScheduleProfile(text) {
    const raw = String(text || '').trim().toLowerCase();
    const hourMatch = raw.match(/(?:^|\D)(\d{1,2})[:.]\d{2}/);
    const startHour = hourMatch ? Number(hourMatch[1]) : null;
    let shift = null;
    if (raw.includes('ertalab') || raw.includes('tong')) shift = 'morning';
    else if (raw.includes('tush') || raw.includes('kunduz')) shift = 'afternoon';
    else if (raw.includes('kech')) shift = 'evening';
    else if (startHour !== null && !Number.isNaN(startHour)) {
      if (startHour >= 6 && startHour < 13) shift = 'morning';
      else if (startHour >= 13 && startHour < 18) shift = 'afternoon';
      else if (startHour >= 18 && startHour <= 23) shift = 'evening';
    }
    const dayMatches = raw.match(/(?:^|[^a-z])(dush|sesh|chor|pay|jum|shan|yak)/g) || [];
    const normalizedDays = [...new Set(dayMatches.map(m => m.replace(/^[^a-z]+/, '')))];
    const daysKey = raw.includes('har kuni') ? 'dush-sesh-chor-pay-jum-shan-yak' : normalizedDays.join('-');
    return { raw, startHour, shift, daysKey, timeToken: hourMatch ? hourMatch[0].replace(/^\D+/, '') : null };
  }

  function formatGroupLabel(rawSchedule) {
    const cleaned = String(rawSchedule || '').replace(/\)+$/g, (m) => {
      const openCount = (String(rawSchedule).match(/\(/g) || []).length;
      const closeCount = (String(rawSchedule).match(/\)/g) || []).length;
      return closeCount > openCount ? m.slice(0, Math.max(0, m.length - (closeCount - openCount))) : m;
    }).trim();
    const parenMatch = cleaned.match(/^(.+?)\s*\(([^()]+)\)$/);
    if (parenMatch) {
      const left = parenMatch[1].trim();
      const right = parenMatch[2].trim();
      if (/dush|sesh|chor|pay|jum|shan|yak|har kuni/i.test(left) && /\d{1,2}[:.]\d{2}/.test(right)) {
        return `${left} • ${right}`;
      }
      if (!/^\d/.test(left) && !/dush|sesh|chor|pay|jum|shan|yak/i.test(left)) {
        return left;
      }
      return `${left} • ${right}`;
    }
    return cleaned || 'Asosiy';
  }

  function scoreGroupTimeMatch(group, effectiveTime) {
    const groupText = `${group.name || ''} ${group.time || ''} ${group.days || ''}`.trim();
    const pref = extractScheduleProfile(effectiveTime);
    const grp = extractScheduleProfile(groupText);
    if (!pref.raw) return 2;
    if (pref.raw && grp.raw.includes(pref.raw)) return 3;
    if (pref.daysKey && grp.daysKey && pref.daysKey !== grp.daysKey) return 0;
    if (pref.timeToken && grp.timeToken) {
      if (pref.timeToken === grp.timeToken) return 3;
      if (pref.startHour !== grp.startHour) return 0;
    }
    if (pref.shift && grp.shift) {
      return pref.shift === grp.shift ? 2 : 0;
    }
    return (!pref.shift && !pref.timeToken) ? 1 : 0;
  }

  // Ariza yuborgan o'quvchini mos guruhga avtomatik qo'shish yordamchisi
  function autoAssignStudentToGroup({ name, phone, parentPhone, course, preferredTime, chatId: dataChatId }) {
    if (!name && !phone) return null;
    const groups = loadJSON(GROUPS_PATH) || [];
    const courses = loadJSON(COURSES_PATH) || [];
    const teachers = loadJSON(TEACHERS_PATH) || [];
    const courseTitle = String(course || 'Umumiy kurs').trim();
    const courseLower = courseTitle.toLowerCase();
    const matchedCourse = courses.find(c => String(c.name || '').trim().toLowerCase() === courseLower);
    const effectiveTime = String(preferredTime || '').trim() || String(matchedCourse?.schedule || '').trim();
    const phoneClean = cleanPhone(phone);

    // 1. Mos kursli guruhlarni qidirish va vaqt mosligini tekshirish
    const matchingGroups = groups.filter(g => {
      const gc = String(g.course || '').trim().toLowerCase();
      const gn = String(g.name || '').trim().toLowerCase();
      return (gc && (gc === courseLower || gc.includes(courseLower) || courseLower.includes(gc))) ||
             (gn && (gn.includes(courseLower) || courseLower.includes(gn)));
    });

    let targetGroup = null;
    if (matchingGroups.length > 0) {
      const scored = matchingGroups
        .map(g => ({ g, score: scoreGroupTimeMatch(g, effectiveTime) }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);
      if (scored.length > 0) {
        targetGroup = scored[0].g;
      }
    }

    // 2. Mos vaqtli guruh topilmasa -> kursning haqiqiy vaqti bilan yangi guruh ochamiz
    if (!targetGroup) {
      const matchedTeacher = teachers.find(t => {
        const ac = String(t.assignedCourse || '').toLowerCase();
        return ac && !ac.includes('barcha') && (courseLower.includes(ac) || ac.includes(courseLower));
      }) || teachers[0];

      const cfgGrp = getConfig();
      const scheduleStr = matchedCourse?.schedule || effectiveTime || 'Moslashuvchan';
      const labelSource = effectiveTime || scheduleStr || 'Asosiy';
      const groupLabel = formatGroupLabel(labelSource);
      targetGroup = {
        id: Date.now() + Math.floor(Math.random() * 100),
        name: `${courseTitle} (${groupLabel})`,
        course: courseTitle,
        teacherPhone: matchedTeacher?.phone || cfgGrp.admin_phone,
        teacherName: matchedTeacher?.name || cfgGrp.admin_name,
        days: scheduleStr,
        time: effectiveTime || scheduleStr,
        students: []
      };
      groups.unshift(targetGroup);
    }

    if (!Array.isArray(targetGroup.students)) targetGroup.students = [];
    const resolvedChatId = dataChatId || findStudentChatId(phone);
    const resolvedParentChatId = parentPhone ? findStudentChatId(parentPhone) : null;
    const existingStudent = targetGroup.students.find(s => {
      const sp = cleanPhone(s.phone);
      if (phoneClean && sp) return sp === phoneClean || sp.endsWith(phoneClean) || phoneClean.endsWith(sp);
      return String(s.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase();
    });

    if (!existingStudent) {
      targetGroup.students.push({
        name: name || "O'quvchi",
        phone: phone || '',
        parentPhone: parentPhone || '',
        chatId: resolvedChatId || undefined,
        parentChatId: resolvedParentChatId || undefined,
        addedAt: new Date().toISOString()
      });
    } else {
      if (resolvedChatId && !existingStudent.chatId) existingStudent.chatId = resolvedChatId;
      if (parentPhone && !existingStudent.parentPhone) existingStudent.parentPhone = parentPhone;
      if (resolvedParentChatId && !existingStudent.parentChatId) existingStudent.parentChatId = resolvedParentChatId;
    }

    saveJSON(GROUPS_PATH, groups, 'groups');
    return targetGroup;
  }

  // 16. Kursga yozilish: POST /api/enroll
  if (req.method === 'POST' && pathname === '/api/enroll') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const data = JSON.parse(body);
        const cfgNow = getConfig();
        const fromN8n = data.source === 'n8n' || data.skipN8nWebhook === true;
        const rawCourse = String(data.course || '').trim();
        const rawCourseLower = rawCourse.toLowerCase();
        if (!rawCourse || rawCourseLower === 'umumiy' || rawCourseLower === 'umumiy kurs' || rawCourseLower === 'kurs' || rawCourseLower === 'kurs tanlanmagan') {
          const availableCourses = (loadJSON(COURSES_PATH) || []).map(c => c.name).filter(Boolean);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: false,
            needsCourse: true,
            courses: availableCourses,
            message: "Guruh (kurs) tanlamadingiz! Qaysi guruhga qo'shib qo'yay?"
          }));
          return;
        }
        console.log('📌 Yangi ariza keldi:', data);

        let leads = loadJSON(LEADS_PATH);
        leads.push({ ...data, receivedAt: new Date().toISOString() });
        saveJSON(LEADS_PATH, leads, 'leads');

        // O'quvchini guruhga AVTOMATIK qo'shish (ustoz qo'lda qo'shib o'tirmaydi)
        const assignedGroup = autoAssignStudentToGroup(data);

        const coursesList = loadJSON(COURSES_PATH) || [];
        const matchedCourse = coursesList.find(c => String(c.name || '').trim().toLowerCase() === String(data.course || '').trim().toLowerCase());
        let syncedDirectToSheet = false;

        if (!data.skipSheetSync) {
          console.log('📊 Google Sheets ga yuborilmoqda...');
          syncedDirectToSheet = await storage.pushToSheets({
            action: data.action || 'enrollment',
            name: data.name,
            phone: data.phone,
            parentPhone: data.parentPhone || '',
            course: data.course,
            amount: matchedCourse?.price || '',
            preferredTime: data.preferredTime || matchedCourse?.schedule || assignedGroup?.time || 'Moslashuvchan',
            date: data.date || new Date().toISOString()
          });
          console.log(syncedDirectToSheet ? '✅ Google Sheets muvaffaqiyatli qabul qildi' : '⚠️ Google Sheets yozilmadi');
        } else {
          // n8n / bot chatidan yozilganda ham O'quvchilar va to'lovlar varag'iga "To'lanmadi" sifatida qo'shamiz
          storage.pushToSheets({
            action: 'student_payment_upsert',
            name: data.name,
            phone: data.phone,
            course: data.course || assignedGroup?.name || 'Kurs',
            amount: matchedCourse?.price || '',
            status: "To'lanmadi"
          }).catch(() => {});
        }

        // n8n apex-lead webhookiga faqat ruxsat etilganda yoki Sheets yozilmaganda yuborish (dublikat bo'lmasligi uchun)
        if (!fromN8n && (cfgNow.enable_n8n_lead_webhook || !syncedDirectToSheet) && cfgNow.n8n_lead_webhook) {
          try {
            fetch(cfgNow.n8n_lead_webhook, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                course: data.course || 'Kurs',
                name: data.name || '',
                phone: data.phone || '',
                date: new Date().toLocaleDateString('uz-UZ')
              })
            }).catch(e => console.error('n8n webhook err:', e.message));
          } catch (e) {}
        }

        // Bosh Adminga darhol Telegramdan bildirishnoma yuborish
        const groupInfoLine = assignedGroup ? `\n👥 <b>Guruh:</b> ${assignedGroup.name} (Avtomatik qo'shildi ✅)` : '';
        const adminText = `
🔔 <b>YANGI ARIZA KELDI! (Lid)</b> 🎓

👤 <b>O'quvchi:</b> ${data.name || 'Noma\'lum'}
📞 <b>Telefon:</b> ${data.phone || 'Ko\'rsatilmagan'}
📚 <b>Kurs:</b> ${data.course || 'Umumiy'}${groupInfoLine}
⏰ <b>Vaqti:</b> ${data.preferredTime || matchedCourse?.schedule || assignedGroup?.time || 'Moslashuvchan'}
📅 <b>Vaqt:</b> ${new Date().toLocaleDateString('uz-UZ')} ${new Date().toLocaleTimeString('uz-UZ')}

<i>Ma'lumotlar Google Sheets jadvaliga uzatildi ✅</i>
        `.trim();
        await notifyAdmin(adminText);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, assignedGroup: assignedGroup?.name || null, message: 'Ariza qabul qilindi va guruhga avtomatik qo\'shildi' }));
      } catch (err) {
        console.error('Enroll xatosi:', err);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 17. Statik fayllar (Faqat xavfsiz Mini App va chek rasmlari; JSON/JS/GS fayllarni yopish)
  let reqPath = pathname;
  if (reqPath === '/' || reqPath === '') {
    reqPath = '/index.html';
  }

  const isAllowedStatic = reqPath === '/index.html' || /^\/receipts\/[a-zA-Z0-9._-]+$/.test(reqPath);
  if (!isAllowedStatic) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Sahifa topilmadi');
    return;
  }

  const filePath = path.join(PUBLIC_DIR, reqPath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, async (err, content) => {
    if (err) {
      if (err.code === 'ENOENT' && reqPath.startsWith('/receipts/')) {
        // Render diski yangilanganda chek rasmini Telegram CDN (file_id) orqali tiklaymiz
        const receiptId = path.basename(reqPath, ext);
        const receipts = loadJSON(path.join(__dirname, 'receipts.json'), []);
        const rec = receipts.find(r => r.receiptId === receiptId);
        const cfgImg = getConfig();
        if (rec?.telegramFileId && cfgImg.bot_token) {
          try {
            const gf = await fetch(`https://api.telegram.org/bot${cfgImg.bot_token}/getFile?file_id=${encodeURIComponent(rec.telegramFileId)}`);
            const gfJson = await gf.json();
            if (gfJson?.ok && gfJson.result?.file_path) {
              const fileRes = await fetch(`https://api.telegram.org/file/bot${cfgImg.bot_token}/${gfJson.result.file_path}`);
              if (fileRes.ok) {
                const buf = Buffer.from(await fileRes.arrayBuffer());
                try { fs.writeFileSync(filePath, buf); } catch (wErr) {}
                res.writeHead(200, { 'Content-Type': 'image/jpeg' });
                res.end(buf);
                return;
              }
            }
          } catch (tgErr) {}
        }
      }
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Sahifa topilmadi');
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 Server xatosi');
      }
      return;
    }

    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const bootCfg = getConfig();
  console.log(`===============================================`);
  console.log(`🚀 ${bootCfg.center_name} (@${bootCfg.bot_username}) Serveri Ishga Tushdi!`);
  console.log(`👉 Lokal manzil: http://localhost:${PORT}`);
  if (!bootCfg.google_sheet_url) {
    console.warn(`⚠️ GOOGLE_SHEET_URL kiritilmagan — ma'lumotlar faqat lokal JSON da saqlanadi.`);
  }
  console.log(`===============================================`);
  storage.ensureSynced().then((synced) => {
    if (synced) syncStudentsPaymentsToSheet().catch(() => {});
  });
  setTimeout(runScheduledJobs, 15000);
  setInterval(runScheduledJobs, 60 * 60 * 1000);
});
