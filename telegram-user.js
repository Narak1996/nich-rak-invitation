/**
 * Personal Telegram Account (MTProto / GramJS) Client
 * Allows Admin to log in with their own Telegram account (API ID + API Hash + Phone + OTP)
 * and send personalized QR Invitation Card PNG + Khmer Caption directly to any @username or phone number.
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

let memoryConfig = null;
let dbAdapter = null;

function attachDB(db) {
  dbAdapter = db;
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

function loadConfig() {
  const fileCfg = readJsonSafe(LOCAL_SESSION_FILE);
  const tmpCfg = TMP_SESSION_FILE !== LOCAL_SESSION_FILE ? readJsonSafe(TMP_SESSION_FILE) : {};
  const dbWedding = dbAdapter && typeof dbAdapter.getWedding === 'function' ? (dbAdapter.getWedding() || {}) : {};
  const dbCfg = dbWedding.telegramUser || {};

  const merged = {
    ...fileCfg,
    ...dbCfg,
    ...tmpCfg,
    ...(memoryConfig || {})
  };

  const apiId = Number(merged.apiId || process.env.TELEGRAM_USER_API_ID || 0) || 0;
  const apiHash = String(merged.apiHash || process.env.TELEGRAM_USER_API_HASH || '').trim();
  const stringSession = String(merged.stringSession || process.env.TELEGRAM_USER_SESSION || '').trim();
  const phone = String(merged.phone || '').trim();
  const username = String(merged.username || '').trim();
  const firstName = String(merged.firstName || '').trim();

  return { apiId, apiHash, stringSession, phone, username, firstName };
}

async function saveConfig(updates) {
  const current = loadConfig();
  const next = {
    ...current,
    ...updates,
    updatedAt: new Date().toISOString()
  };
  memoryConfig = next;
  writeJsonSafe(TMP_SESSION_FILE, next);
  writeJsonSafe(LOCAL_SESSION_FILE, next);

  if (dbAdapter && typeof dbAdapter.getWedding === 'function' && typeof dbAdapter.saveWedding === 'function') {
    try {
      const w = dbAdapter.getWedding() || {};
      w.telegramUser = next;
      await dbAdapter.saveWedding(w);
    } catch (err) {
      console.warn('[TG-User] Could not persist session in DB:', err.message);
    }
  }
  return next;
}

function getStatus() {
  const cfg = loadConfig();
  return {
    connected: Boolean(cfg.apiId && cfg.apiHash && cfg.stringSession),
    apiId: cfg.apiId || '',
    hasApiHash: Boolean(cfg.apiHash),
    hasSession: Boolean(cfg.stringSession),
    phone: cfg.phone || '',
    username: cfg.username || '',
    firstName: cfg.firstName || ''
  };
}

async function saveCredentials({ apiId, apiHash, phone, stringSession }) {
  const saved = loadConfig();
  const updates = {};
  if (apiId !== undefined && String(apiId).trim()) updates.apiId = Number(apiId);
  if (apiHash !== undefined && String(apiHash).trim() && !String(apiHash).includes('••')) {
    updates.apiHash = String(apiHash).trim();
  }
  if (phone !== undefined && String(phone).trim()) updates.phone = String(phone).trim().replace(/\s+/g, '');
  if (stringSession !== undefined && String(stringSession).trim()) {
    updates.stringSession = String(stringSession).trim();
  }
  const merged = await saveConfig(updates);

  // If a session string was saved/provided, verify it quickly with Telegram
  if (merged.apiId && merged.apiHash && merged.stringSession && updates.stringSession) {
    const client = createClient(merged.stringSession, merged.apiId, merged.apiHash);
    try {
      await client.connect();
      const me = await client.getMe();
      if (me) {
        await saveConfig({
          username: me.username || '',
          firstName: me.firstName || '',
          phone: me.phone ? `+${me.phone}` : merged.phone
        });
      }
    } catch (err) {
      return { success: false, error: `Session មិនត្រឹមត្រូវ៖ ${err.errorMessage || err.message}` };
    } finally {
      try { await client.disconnect(); } catch (_) {}
    }
  }
  return { success: true, status: getStatus() };
}

function getSessionExport() {
  const cfg = loadConfig();
  return {
    apiId: cfg.apiId || '',
    apiHash: cfg.apiHash || '',
    stringSession: cfg.stringSession || ''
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
  // Silence verbose GramJS console spam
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
async function startLogin({ apiId, apiHash, phone }) {
  const saved = loadConfig();
  const finalApiId = Number(apiId || saved.apiId);
  const finalApiHash = String(apiHash || saved.apiHash || '').trim();
  const finalPhone = String(phone || saved.phone || '').trim().replace(/\s+/g, '');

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
    await saveConfig({ apiId: finalApiId, apiHash: finalApiHash, phone: finalPhone });
    return {
      success: true,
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
async function completeLogin({ apiId, apiHash, phone, phoneCodeHash, code, password, tempSession }) {
  const saved = loadConfig();
  const finalApiId = Number(apiId || saved.apiId);
  const finalApiHash = String(apiHash || saved.apiHash || '').trim();
  const finalPhone = String(phone || saved.phone || '').trim().replace(/\s+/g, '');
  const cleanCode = String(code || '').trim().replace(/\s+/g, '');
  const cleanPwd = String(password || '');
  const hashKey = String(phoneCodeHash || finalPhone);

  if (!finalApiId || !finalApiHash || !finalPhone) {
    return { success: false, error: 'Missing API ID, API Hash, or phone' };
  }
  if (!cleanPwd && (!phoneCodeHash || !cleanCode)) {
    return { success: false, error: 'សូមបញ្ចូលលេខកូដ OTP ដែល Telegram បានផ្ញើជូន!' };
  }

  // Reuse live 2FA-waiting client if available on this instance; otherwise connect using tempSession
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
      // Same live connection right after SESSION_PASSWORD_NEEDED
      await doCheckPassword();
    } else {
      // Run SignIn first; if SESSION_PASSWORD_NEEDED and password is already provided, complete 2FA on this SAME connection!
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
    await saveConfig({
      apiId: finalApiId,
      apiHash: finalApiHash,
      phone: finalPhone,
      username: (me && me.username) || '',
      firstName: (me && me.firstName) || '',
      stringSession: finalSession
    });

    return {
      success: true,
      user: {
        phone: finalPhone,
        username: (me && me.username) || '',
        firstName: (me && me.firstName) || ''
      },
      sessionString: finalSession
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

async function logout() {
  const saved = loadConfig();
  await saveConfig({
    apiId: saved.apiId || 0,
    apiHash: saved.apiHash || '',
    phone: saved.phone || '',
    username: '',
    firstName: '',
    stringSession: ''
  });
  return { success: true };
}

// Send QR Invitation Card PNG + Khmer Caption directly to @username or +phone from Personal Telegram Account
async function sendPhotoDirect({ target, imageBuffer, caption = '', filename = 'invitation-card.png' }) {
  const cfg = loadConfig();
  if (!cfg.apiId || !cfg.apiHash || !cfg.stringSession) {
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

    return { success: true, target: isSelf ? 'Saved Messages' : (isPhone ? cleaned : `@${cleaned}`) };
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
  getStatus,
  saveCredentials,
  getSessionExport,
  startLogin,
  completeLogin,
  logout,
  sendPhotoDirect
};
