/**
 * Personal Telegram Account (MTProto / GramJS) Multi-Account Client
 * Supports multiple personal Telegram accounts (e.g. Account 1 + Account 2 / Groom & Bride)
 * so Admin can switch sender account before sending personalized QR Card PNG + Khmer Caption
 * directly to any @username or phone number.
 */
const fs = require('fs');
const path = require('path');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');

const DATA_DIR = path.join(__dirname, 'data');
const LOCAL_SESSION_FILE = path.join(DATA_DIR, 'telegram-user-session.json');
const TMP_SESSION_FILE = fs.existsSync('/tmp')
  ? path.join('/tmp', 'telegram-user-session.json')
  : LOCAL_SESSION_FILE;

let memoryStore = null;
let dbAdapter = null;
let sheetsAdapter = null;

function attachDB(db, sheets = null) {
  dbAdapter = db;
  if (sheets) sheetsAdapter = sheets;
}

function readJsonSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
    }
  } catch (_) {}
  return {};
}

function writeJsonSafe(filePath, obj) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function normalizeStore(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let accounts = Array.isArray(src.accounts) ? src.accounts.filter(Boolean).map(a => ({ ...a })) : [];

  // Backward compatibility: migrate legacy single-account fields into accounts[0]
  if (accounts.length === 0 && (src.apiId || src.apiHash || src.stringSession || src.phone)) {
    accounts.push({
      id: 'acc-1',
      label: src.label || src.username || src.firstName || src.phone || 'Account 1',
      apiId: Number(src.apiId) || 0,
      apiHash: String(src.apiHash || '').trim(),
      phone: String(src.phone || '').trim(),
      username: String(src.username || '').trim(),
      firstName: String(src.firstName || '').trim(),
      stringSession: String(src.stringSession || '').trim()
    });
  }

  // Merge optional Vercel Environment Variables (Account 1 & Account 2)
  const envSlots = [
    {
      id: 'env-1',
      label: process.env.TELEGRAM_USER_LABEL || 'Account 1 (Env)',
      apiId: Number(process.env.TELEGRAM_USER_API_ID || 0) || 0,
      apiHash: String(process.env.TELEGRAM_USER_API_HASH || '').trim(),
      stringSession: String(process.env.TELEGRAM_USER_SESSION || '').trim()
    },
    {
      id: 'env-2',
      label: process.env.TELEGRAM_USER_2_LABEL || 'Account 2 (Env)',
      apiId: Number(process.env.TELEGRAM_USER_2_API_ID || 0) || 0,
      apiHash: String(process.env.TELEGRAM_USER_2_API_HASH || '').trim(),
      stringSession: String(process.env.TELEGRAM_USER_2_SESSION || '').trim()
    }
  ];

  envSlots.forEach(slot => {
    if (slot.apiId && slot.apiHash && slot.stringSession) {
      const exists = accounts.some(a => a.id === slot.id || (a.stringSession && a.stringSession === slot.stringSession));
      if (!exists) {
        accounts.push({
          id: slot.id,
          label: slot.label,
          apiId: slot.apiId,
          apiHash: slot.apiHash,
          phone: '',
          username: '',
          firstName: '',
          stringSession: slot.stringSession
        });
      }
    }
  });

  let activeAccountId = String(src.activeAccountId || '').trim();
  if (!activeAccountId || !accounts.some(a => a.id === activeAccountId)) {
    const firstConnected = accounts.find(a => a.apiId && a.apiHash && a.stringSession);
    activeAccountId = (firstConnected && firstConnected.id) || (accounts[0] && accounts[0].id) || '';
  }

  return { accounts, activeAccountId };
}

function parseSessionsFromWedding(weddingObj) {
  if (!weddingObj || typeof weddingObj !== 'object') return {};
  if (weddingObj.telegram && weddingObj.telegram.userSessionsJson) {
    try {
      const parsed = JSON.parse(weddingObj.telegram.userSessionsJson);
      if (parsed && Array.isArray(parsed.accounts)) return parsed;
    } catch (_) {}
  }
  if (weddingObj.telegramUser && typeof weddingObj.telegramUser === 'object') {
    return weddingObj.telegramUser;
  }
  return {};
}

function loadStore() {
  const fileCfg = readJsonSafe(LOCAL_SESSION_FILE);
  const tmpCfg = TMP_SESSION_FILE !== LOCAL_SESSION_FILE ? readJsonSafe(TMP_SESSION_FILE) : {};
  const dbWedding = dbAdapter && typeof dbAdapter.getWedding === 'function' ? (dbAdapter.getWedding() || {}) : {};
  const dbCfg = parseSessionsFromWedding(dbWedding);

  // Pick the richest source, preferring memoryStore > tmp > Google Sheets/DB > local file
  const hasAccounts = (o) => o && Array.isArray(o.accounts) && o.accounts.length > 0;
  let base = {};
  if (hasAccounts(memoryStore)) base = memoryStore;
  else if (hasAccounts(tmpCfg)) base = tmpCfg;
  else if (hasAccounts(dbCfg)) base = dbCfg;
  else if (hasAccounts(fileCfg)) base = fileCfg;
  else base = { ...fileCfg, ...dbCfg, ...tmpCfg, ...(memoryStore || {}) };
  return normalizeStore(base);
}

async function hydrateFromSheet() {
  if (!sheetsAdapter || typeof sheetsAdapter.isConfigured !== 'function' || !sheetsAdapter.isConfigured()) {
    return;
  }
  try {
    if (typeof sheetsAdapter.fetchTelegramAccountsFromSheet === 'function') {
      const sheetData = await sheetsAdapter.fetchTelegramAccountsFromSheet();
      if (sheetData && Array.isArray(sheetData.accounts) && sheetData.accounts.length > 0) {
        const normalized = normalizeStore(sheetData);
        memoryStore = normalized;
        writeJsonSafe(TMP_SESSION_FILE, normalized);
        writeJsonSafe(LOCAL_SESSION_FILE, normalized);
        return;
      }
    }
  } catch (_) {}
}

async function saveStore(store) {
  const next = {
    accounts: store.accounts || [],
    activeAccountId: store.activeAccountId || '',
    updatedAt: new Date().toISOString()
  };
  memoryStore = next;
  writeJsonSafe(TMP_SESSION_FILE, next);
  writeJsonSafe(LOCAL_SESSION_FILE, next);

  let weddingObj = null;
  if (dbAdapter && typeof dbAdapter.getWedding === 'function' && typeof dbAdapter.saveWedding === 'function') {
    try {
      weddingObj = dbAdapter.getWedding() || {};
      weddingObj.telegramUser = next;
      weddingObj.telegram = {
        ...(weddingObj.telegram || {}),
        userSessionsJson: JSON.stringify(next)
      };
      await dbAdapter.saveWedding(weddingObj);
    } catch (err) {
      console.warn('[TG-User] Could not persist session in DB:', err.message);
    }
  }

  if (sheetsAdapter && typeof sheetsAdapter.isConfigured === 'function' && sheetsAdapter.isConfigured()) {
    // 1. Save to dedicated TelegramAccounts tab (clean table rows: ID, Label, API ID, API Hash, Phone, Username, Session, Active)
    let dedicatedSaved = false;
    if (typeof sheetsAdapter.saveTelegramAccountsToSheet === 'function') {
      try {
        const r = await sheetsAdapter.saveTelegramAccountsToSheet(next);
        if (r && r.success) dedicatedSaved = true;
      } catch (_) {}
    }
    // 2. Fallback backup to Telegram tab if Apps Script hasn't been re-deployed with TelegramAccounts yet
    if (!dedicatedSaved) {
      try {
        const toSync = weddingObj || (await sheetsAdapter.fetchWeddingFromSheet()) || {};
        toSync.telegram = {
          ...(toSync.telegram || {}),
          userSessionsJson: JSON.stringify(next)
        };
        await sheetsAdapter.saveWeddingToSheet(toSync);
      } catch (err) {
        console.warn('[TG-User] Could not sync session to Google Sheets:', err.message);
      }
    }
  }
  return next;
}

function findAccount(store, accountId) {
  if (!store || !Array.isArray(store.accounts)) return null;
  if (accountId) {
    const hit = store.accounts.find(a => a.id === accountId);
    if (hit) return hit;
  }
  if (store.activeAccountId) {
    const act = store.accounts.find(a => a.id === store.activeAccountId);
    if (act) return act;
  }
  return store.accounts.find(a => a.apiId && a.apiHash && a.stringSession) || store.accounts[0] || null;
}

function getStatus() {
  const store = loadStore();
  const safeAccounts = store.accounts.map((a, idx) => ({
    id: a.id,
    ownerUserId: a.ownerUserId || '',
    label: a.label || (a.username ? `@${a.username}` : (a.firstName || a.phone || `Account ${idx + 1}`)),
    apiId: a.apiId || '',
    hasApiHash: Boolean(a.apiHash),
    hasSession: Boolean(a.stringSession),
    connected: Boolean(a.apiId && a.apiHash && a.stringSession),
    phone: a.phone || '',
    username: a.username || '',
    firstName: a.firstName || ''
  }));
  const active = safeAccounts.find(a => a.id === store.activeAccountId) || safeAccounts.find(a => a.connected) || safeAccounts[0] || null;
  const anyConnected = safeAccounts.some(a => a.connected);

  return {
    connected: anyConnected,
    activeAccountId: active ? active.id : '',
    accounts: safeAccounts,
    apiId: active ? active.apiId : '',
    hasApiHash: active ? active.hasApiHash : false,
    hasSession: active ? active.hasSession : false,
    phone: active ? active.phone : '',
    username: active ? active.username : '',
    firstName: active ? active.firstName : ''
  };
}

async function setActiveAccount(accountId) {
  const store = loadStore();
  const found = store.accounts.find(a => a.id === accountId);
  if (!found) {
    return { success: false, error: 'Account not found' };
  }
  store.activeAccountId = found.id;
  await saveStore(store);
  return { success: true, status: getStatus() };
}

async function upsertAccount(updates) {
  const store = loadStore();
  const cleanPhone = updates.phone ? String(updates.phone).trim().replace(/\s+/g, '') : '';
  const cleanOwner = updates.ownerUserId ? String(updates.ownerUserId).trim() : '';
  let target = null;

  if (updates.accountId) {
    target = store.accounts.find(a => a.id === updates.accountId);
  }
  if (!target && cleanOwner) {
    target = store.accounts.find(a => a.ownerUserId && String(a.ownerUserId) === cleanOwner);
  }
  if (!target && cleanPhone) {
    target = store.accounts.find(a => a.phone && a.phone.replace(/^\+/, '') === cleanPhone.replace(/^\+/, ''));
  }

  if (!target) {
    target = {
      id: updates.accountId || ('acc-' + Date.now()),
      ownerUserId: cleanOwner,
      label: '',
      apiId: 0,
      apiHash: '',
      phone: '',
      username: '',
      firstName: '',
      stringSession: ''
    };
    store.accounts.push(target);
  }

  if (cleanOwner) {
    target.ownerUserId = cleanOwner;
  }

  if (updates.label !== undefined && String(updates.label).trim()) {
    target.label = String(updates.label).trim();
  }
  if (updates.apiId !== undefined && Number(updates.apiId)) {
    target.apiId = Number(updates.apiId);
  }
  if (updates.apiHash !== undefined && String(updates.apiHash).trim() && !String(updates.apiHash).includes('••')) {
    target.apiHash = String(updates.apiHash).trim();
  }
  if (cleanPhone) {
    target.phone = cleanPhone;
  }
  if (updates.username !== undefined) target.username = String(updates.username || '').trim();
  if (updates.firstName !== undefined) target.firstName = String(updates.firstName || '').trim();
  if (updates.stringSession !== undefined && String(updates.stringSession).trim()) {
    target.stringSession = String(updates.stringSession).trim();
  }

  if (!target.label) {
    target.label = target.username ? `@${target.username}` : (target.firstName || target.phone || `Account ${store.accounts.length}`);
  }

  store.activeAccountId = target.id;
  await saveStore(store);
  return target;
}

async function saveCredentials({ accountId, ownerUserId, label, apiId, apiHash, phone, stringSession }) {
  const saved = await upsertAccount({ accountId, ownerUserId, label, apiId, apiHash, phone, stringSession });

  if (saved.apiId && saved.apiHash && saved.stringSession && stringSession) {
    const client = createClient(saved.stringSession, saved.apiId, saved.apiHash);
    try {
      await client.connect();
      const me = await client.getMe();
      if (me) {
        await upsertAccount({
          accountId: saved.id,
          username: me.username || '',
          firstName: me.firstName || '',
          phone: me.phone ? `+${me.phone}` : saved.phone
        });
      }
    } catch (err) {
      return { success: false, error: `Session មិនត្រឹមត្រូវ៖ ${err.errorMessage || err.message}` };
    } finally {
      try { await client.disconnect(); } catch (_) {}
    }
  }
  return { success: true, accountId: saved.id, status: getStatus() };
}

function getSessionExport(accountId) {
  const store = loadStore();
  const acc = findAccount(store, accountId);
  const idx = acc ? store.accounts.findIndex(a => a.id === acc.id) : 0;
  return {
    accountId: acc ? acc.id : '',
    index: idx + 1,
    label: acc ? acc.label : '',
    apiId: acc ? acc.apiId : '',
    apiHash: acc ? acc.apiHash : '',
    stringSession: acc ? acc.stringSession : ''
  };
}

function createClient(sessionStr, apiId, apiHash) {
  const client = new TelegramClient(
    new StringSession(sessionStr || ''),
    Number(apiId),
    String(apiHash).trim(),
    {
      connectionRetries: 3,
      retryDelay: 1000,
      useWSS: false
    }
  );
  try { client.setLogLevel('error'); } catch (_) {}
  return client;
}

function cleanTarget(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^https?:\/\/(www\.)?t\.me\//i, '');
  s = s.replace(/^t\.me\//i, '');
  s = s.split('?')[0].split('/')[0].trim();
  if (s.startsWith('@')) s = s.slice(1);
  return s.trim();
}

// Step 1 of Personal Telegram Login: Send OTP code to phone
async function startLogin({ accountId, ownerUserId, label, apiId, apiHash, phone }) {
  const store = loadStore();
  const existing = accountId ? findAccount(store, accountId) : null;
  const fallback = findAccount(store, null);
  const finalApiId = Number(apiId || (existing && existing.apiId) || (fallback && fallback.apiId) || 0);
  const finalApiHash = String(apiHash || (existing && existing.apiHash) || (fallback && fallback.apiHash) || '').trim();
  const finalPhone = String(phone || (existing && existing.phone) || '').trim().replace(/\s+/g, '');

  if (!finalApiId || !finalApiHash || !finalPhone) {
    return { success: false, error: 'សូមបញ្ចូល API ID, API Hash និងលេខទូរសព្ទ Telegram (ឧ. +855...)' };
  }

  const client = createClient('', finalApiId, finalApiHash);
  try {
    await client.connect();
    const res = await client.invoke(new Api.auth.SendCode({
      phoneNumber: finalPhone,
      apiId: finalApiId,
      apiHash: finalApiHash,
      settings: new Api.CodeSettings({})
    }));
    const tempSession = client.session.save();
    const acc = await upsertAccount({
      accountId: accountId || undefined,
      ownerUserId: ownerUserId || undefined,
      label: label || undefined,
      apiId: finalApiId,
      apiHash: finalApiHash,
      phone: finalPhone
    });
    return {
      success: true,
      accountId: acc.id,
      phoneCodeHash: res.phoneCodeHash,
      tempSession
    };
  } catch (err) {
    return { success: false, error: err.errorMessage || err.message || 'Failed to send OTP code' };
  } finally {
    try { await client.disconnect(); } catch (_) {}
  }
}

// Keep active 2FA-in-progress TelegramClient alive briefly so CheckPassword runs on the exact same connection
const pending2FAClients = new Map();

function storePendingClient(key, client) {
  if (!key || !client) return;
  const old = pending2FAClients.get(key);
  if (old) {
    clearTimeout(old.timer);
    try { old.client.disconnect(); } catch (_) {}
  }
  const timer = setTimeout(() => {
    const entry = pending2FAClients.get(key);
    if (entry) {
      pending2FAClients.delete(key);
      try { entry.client.disconnect(); } catch (_) {}
    }
  }, 5 * 60 * 1000);
  if (timer.unref) timer.unref();
  pending2FAClients.set(key, { client, timer });
}

function takePendingClient(key) {
  const entry = pending2FAClients.get(key);
  if (!entry) return null;
  clearTimeout(entry.timer);
  pending2FAClients.delete(key);
  return entry.client;
}

// Step 2 of Personal Telegram Login: Verify OTP (and optional 2FA password)
async function completeLogin({ accountId, ownerUserId, label, apiId, apiHash, phone, phoneCodeHash, code, password, tempSession }) {
  const store = loadStore();
  const existing = accountId ? findAccount(store, accountId) : findAccount(store, null);
  const finalApiId = Number(apiId || (existing && existing.apiId) || 0);
  const finalApiHash = String(apiHash || (existing && existing.apiHash) || '').trim();
  const finalPhone = String(phone || (existing && existing.phone) || '').trim().replace(/\s+/g, '');
  const cleanCode = String(code || '').trim().replace(/\s+/g, '');
  const cleanPwd = String(password || '');
  const hashKey = String(phoneCodeHash || finalPhone);

  if (!finalApiId || !finalApiHash || !finalPhone) {
    return { success: false, error: 'Missing API ID, API Hash, or phone' };
  }
  if (!cleanPwd && (!phoneCodeHash || !cleanCode)) {
    return { success: false, error: 'សូមបញ្ចូលលេខកូដ OTP ដែល Telegram បានផ្ញើជូន!' };
  }

  const existingClient = cleanPwd ? takePendingClient(hashKey) : null;
  const client = existingClient || createClient(tempSession || '', finalApiId, finalApiHash);
  let keepAliveFor2FA = false;

  try {
    if (!existingClient) {
      await client.connect();
    }

    const doCheckPassword = async () => {
      const pwdInfo = await client.invoke(new Api.account.GetPassword());
      const pwdCheck = await computeCheck(pwdInfo, cleanPwd);
      await client.invoke(new Api.auth.CheckPassword({ password: pwdCheck }));
    };

    if (existingClient && cleanPwd) {
      await doCheckPassword();
    } else {
      let needs2FA = false;
      try {
        if (phoneCodeHash && cleanCode) {
          await client.invoke(new Api.auth.SignIn({
            phoneNumber: finalPhone,
            phoneCodeHash: String(phoneCodeHash),
            phoneCode: cleanCode
          }));
        } else if (cleanPwd) {
          needs2FA = true;
        }
      } catch (signInErr) {
        const errCode = String(signInErr && (signInErr.errorMessage || signInErr.message || ''));
        if (errCode.includes('SESSION_PASSWORD_NEEDED')) {
          needs2FA = true;
        } else {
          throw signInErr;
        }
      }

      if (needs2FA) {
        if (!cleanPwd) {
          keepAliveFor2FA = true;
          storePendingClient(hashKey, client);
          return {
            success: false,
            needPassword: true,
            tempSession: client.session.save(),
            error: 'គណនីរបស់អ្នកមាន Two-Step Verification (2FA) — សូមបញ្ចូលពាក្យសម្ងាត់ 2FA!'
          };
        }
        await doCheckPassword();
      }
    }

    const me = await client.getMe();
    const finalSession = client.session.save();
    const acc = await upsertAccount({
      accountId: accountId || undefined,
      ownerUserId: ownerUserId || undefined,
      label: label || (me && me.firstName) || undefined,
      apiId: finalApiId,
      apiHash: finalApiHash,
      phone: finalPhone,
      username: (me && me.username) || '',
      firstName: (me && me.firstName) || '',
      stringSession: finalSession
    });

    return {
      success: true,
      accountId: acc.id,
      user: {
        phone: finalPhone,
        username: acc.username,
        firstName: acc.firstName,
        label: acc.label
      },
      sessionString: finalSession,
      status: getStatus()
    };
  } catch (err) {
    const rawErr = String(err && (err.errorMessage || err.message || 'Failed to verify OTP'));
    if (rawErr.includes('AUTH_KEY_UNREGISTERED') || rawErr.includes('PHONE_CODE_EXPIRED')) {
      return {
        success: false,
        error: 'Session OTP ផុតកំណត់ហើយ — សូមចុច "📩 ផ្ញើ OTP" ម្តងទៀត រួចបញ្ចូលទាំង OTP និង 2FA ព្រមគ្នា!'
      };
    }
    return { success: false, error: rawErr };
  } finally {
    if (!keepAliveFor2FA) {
      try { await client.disconnect(); } catch (_) {}
    }
  }
}

async function logout(accountId) {
  const store = loadStore();
  const targetId = accountId || store.activeAccountId;
  store.accounts = store.accounts.filter(a => a.id !== targetId);
  if (store.activeAccountId === targetId) {
    const nextConn = store.accounts.find(a => a.apiId && a.apiHash && a.stringSession);
    store.activeAccountId = (nextConn && nextConn.id) || (store.accounts[0] && store.accounts[0].id) || '';
  }
  await saveStore(store);
  return { success: true, status: getStatus() };
}

// Send QR Invitation Card PNG + Khmer Caption directly to @username or +phone from selected Personal Telegram Account
async function sendPhotoDirect({ target, imageBuffer, caption = '', filename = 'invitation-card.png', accountId = null }) {
  const store = loadStore();
  const cfg = findAccount(store, accountId);
  if (!cfg || !cfg.apiId || !cfg.apiHash || !cfg.stringSession) {
    return {
      success: false,
      notLoggedIn: true,
      error: 'មិនទាន់បានភ្ជាប់គណនី Telegram ផ្ទាល់ខ្លួនទេ! សូមភ្ជាប់ជាមុនសិន។'
    };
  }

  const cleaned = cleanTarget(target);
  if (!cleaned) {
    return { success: false, error: 'សូមបញ្ចូល Telegram @username ឬលេខទូរសព្ទ (+855...)' };
  }

  const client = createClient(cfg.stringSession, cfg.apiId, cfg.apiHash);
  try {
    await client.connect();
    const isAuth = await client.checkAuthorization();
    if (!isAuth) {
      return {
        success: false,
        notLoggedIn: true,
        error: 'Session Telegram ផុតកំណត់ហើយ សូមភ្ជាប់គណនីម្តងទៀត!'
      };
    }

    let entity = null;
    const isSelf = cleaned.toLowerCase() === 'me' || cleaned.toLowerCase() === 'saved';
    const isPhone = !isSelf && /^\+?[0-9]{8,15}$/.test(cleaned);
    if (isSelf) {
      entity = 'me';
    } else if (isPhone) {
      const normalizedPhone = cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
      const imported = await client.invoke(new Api.contacts.ImportContacts({
        contacts: [
          new Api.InputPhoneContact({
            clientId: BigInt(Date.now()),
            phone: normalizedPhone,
            firstName: 'Guest',
            lastName: ''
          })
        ]
      }));
      if (imported && imported.users && imported.users.length > 0) {
        entity = imported.users[0];
      } else {
        return { success: false, error: `រកមិនឃើញគណនី Telegram សម្រាប់លេខ ${normalizedPhone} ទេ` };
      }
    } else {
      entity = await client.getEntity(cleaned);
    }

    const safeCaption = String(caption || '').trim().slice(0, 1024);
    const customFile = new CustomFile(filename, imageBuffer.length, '', imageBuffer);

    await client.sendFile(entity, {
      file: customFile,
      caption: safeCaption,
      forceDocument: false
    });

    const senderLabel = cfg.username ? `@${cfg.username}` : (cfg.label || cfg.firstName || cfg.phone);
    return {
      success: true,
      target: isSelf ? 'Saved Messages' : (isPhone ? cleaned : `@${cleaned}`),
      sender: senderLabel
    };
  } catch (err) {
    const msg = err && (err.errorMessage || err.message || 'Failed to send via Telegram');
    if (String(msg).includes('USERNAME_NOT_OCCUPIED') || String(msg).includes('USERNAME_INVALID')) {
      return { success: false, error: `រកមិនឃើញ Telegram username "@${cleaned}" ទេ (Username not found)` };
    }
    if (String(msg).includes('FLOOD_WAIT')) {
      return { success: false, error: `Telegram កំណត់ល្បឿនផ្ញើ (${msg}) — សូមរង់ចាំបន្តិចមុនផ្ញើបន្ត!` };
    }
    return { success: false, error: msg };
  } finally {
    try { await client.disconnect(); } catch (_) {}
  }
}

module.exports = {
  attachDB,
  hydrateFromSheet,
  getStatus,
  setActiveAccount,
  saveCredentials,
  getSessionExport,
  startLogin,
  completeLogin,
  logout,
  sendPhotoDirect
};
