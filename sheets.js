/**
 * Google Sheets Universal Cloud Database Adapter for E-Invitation System
 * Stores, edits, deletes, and syncs ALL application data with Google Sheets:
 * 1. Guests (guest list, RSVP statuses, pax, attendee counts)
 * 2. Wishes (guestbook wishes, relationships, approval statuses)
 * 3. Wedding (complete couple info, dates, venue, agenda, theme, gallery, digital gift KHQR)
 * 4. Users (admin credentials & user roles)
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const WEDDING_FILE = path.join(DATA_DIR, 'wedding-data.json');
const GUESTS_FILE = path.join(DATA_DIR, 'guests.json');
const WISHES_FILE = path.join(DATA_DIR, 'wishes.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

// Resilient Serverless Storage: On Vercel, /tmp is writable
const TMP_DIR = fs.existsSync('/tmp') ? '/tmp' : DATA_DIR;
const TMP_CONFIG_FILE = path.join(TMP_DIR, 'sheets-config.json');

// Default Deployed Google Apps Script Web App URL
const DEFAULT_SHEET_URL = 'https://script.google.com/macros/s/AKfycbxEoOYzIWcxVhZdlVtNmA4LEX9HKp_D7YGsaGPJuURmNABRpfuGVOEHQ1IUP6cKIkkv/exec';

let inMemoryConfig = null;

// Read JSON Helper
function readLocalJSON(file, fallback = {}) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (err) {
    console.error(`[Sheets] Error reading ${file}:`, err.message);
  }
  return fallback;
}

// Write JSON Helper
function writeLocalJSON(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    // If local file is read-only (e.g. Vercel /var/task), write to /tmp as backup
    try {
      const baseName = path.basename(file);
      const tmpPath = path.join(TMP_DIR, baseName);
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    } catch (tmpErr) {
      console.warn(`[Sheets] Could not write ${file} or /tmp backup:`, tmpErr.message);
    }
  }
}

// Get Google Sheets Config
function getConfig() {
  if (inMemoryConfig && inMemoryConfig.sheetUrl) {
    return inMemoryConfig;
  }

  // 1. Check /tmp writable cache
  let tmpSaved = {};
  try {
    if (fs.existsSync(TMP_CONFIG_FILE)) {
      tmpSaved = JSON.parse(fs.readFileSync(TMP_CONFIG_FILE, 'utf8')) || {};
    }
  } catch (e) {}

  // 2. Check wedding-data.json
  const weddingData = readLocalJSON(WEDDING_FILE, {});
  const fileSaved = weddingData.googleSheets || {};

  const saved = { ...fileSaved, ...tmpSaved, ...(inMemoryConfig || {}) };

  const sheetUrl = (saved.sheetUrl || process.env.GOOGLE_SHEET_URL || DEFAULT_SHEET_URL).trim();
  const enabled = saved.enabled !== undefined ? Boolean(saved.enabled) : true;
  const spreadsheetUrl = (saved.spreadsheetUrl || process.env.SPREADSHEET_URL || '').trim();
  const lastSyncAt = saved.lastSyncAt || null;

  inMemoryConfig = {
    enabled,
    sheetUrl,
    spreadsheetUrl,
    lastSyncAt
  };

  return inMemoryConfig;
}

// Save Google Sheets Config
function saveConfig(updates = {}) {
  const current = getConfig();
  const merged = {
    ...current,
    ...updates
  };

  if (updates.sheetUrl !== undefined) {
    const trimmed = String(updates.sheetUrl || '').trim();
    merged.sheetUrl = trimmed || current.sheetUrl || DEFAULT_SHEET_URL;
  } else if (!merged.sheetUrl) {
    merged.sheetUrl = DEFAULT_SHEET_URL;
  }

  if (updates.spreadsheetUrl !== undefined) {
    merged.spreadsheetUrl = String(updates.spreadsheetUrl || '').trim();
  }

  if (updates.enabled !== undefined) {
    merged.enabled = Boolean(updates.enabled);
  } else {
    merged.enabled = true;
  }

  inMemoryConfig = merged;

  // 1. Write to /tmp cache (Always succeeds on Vercel & AWS Lambda)
  try {
    fs.writeFileSync(TMP_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Sheets] Could not write to /tmp:', err.message);
  }

  // 2. Write to local file if writable
  try {
    const weddingData = readLocalJSON(WEDDING_FILE, {});
    weddingData.googleSheets = merged;
    fs.writeFileSync(WEDDING_FILE, JSON.stringify(weddingData, null, 2), 'utf8');
  } catch (err) {
    // Read-only serverless environment, silent ignore
  }

  return merged;
}

function isConfigured() {
  const cfg = getConfig();
  return Boolean(cfg.enabled && cfg.sheetUrl && cfg.sheetUrl.startsWith('http'));
}

// Test Connection to Google Sheet Web App
async function testConnection(customUrl = null) {
  const url = (customUrl || getConfig().sheetUrl || '').trim();
  if (!url || !url.startsWith('http')) {
    return { success: false, error: 'Google Sheet Web App URL មិនត្រឹមត្រូវឡើយ (Must start with https://)' };
  }

  if (url.includes('docs.google.com/spreadsheets')) {
    return {
      success: false,
      error: 'អ្នកបានដាក់ Spreadsheet View URL (/edit)។ សូមដាក់ Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec) ជំនួសវិញ!'
    };
  }

  try {
    const sep = url.includes('?') ? '&' : '?';
    const testUrl = `${url}${sep}action=ping&_t=${Date.now()}`;
    const res = await fetch(testUrl, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Cache-Control': 'no-cache'
      },
      redirect: 'follow'
    });

    if (!res.ok) {
      return { success: false, error: `Google Sheet ឆ្លើយតបកំហុស HTTP ${res.status}` };
    }

    const data = await res.json();
    const counts = data.counts || {};
    const totalRows = counts.guests !== undefined
      ? counts.guests
      : (data.totalRows !== undefined ? data.totalRows : 0);

    return {
      success: true,
      testedUrl: url,
      message: data.message || 'បានភ្ជាប់ជាមួយ Google Sheet ដោយជោគជ័យ!',
      sheetTitle: data.sheetTitle || 'Wedding Database',
      tabs: data.tabs || ['Guests', 'Wishes', 'Settings', 'Users'],
      counts,
      totalRows
    };
  } catch (err) {
    console.error('[Sheets] Test connection error:', err.message);
    return { success: false, error: err.message };
  }
}

// Helper to POST to Google Sheet Web App
async function postToSheet(action, payload) {
  if (!isConfigured()) return { success: false, error: 'Google Sheets is not configured' };
  const cfg = getConfig();

  try {
    const res = await fetch(cfg.sheetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      redirect: 'follow',
      body: JSON.stringify({ action, ...payload })
    });

    if (!res.ok) {
      return { success: false, error: `HTTP ${res.status}` };
    }

    const data = await res.json();
    return data;
  } catch (err) {
    console.error(`[Sheets] Error executing action "${action}":`, err.message);
    return { success: false, error: err.message };
  }
}

// ================= 1. FETCH OPERATIONS =================

// Fetch ALL Data from Google Sheet (Guests, Wishes, Wedding, Users)
async function fetchAllFromSheet() {
  if (!isConfigured()) return null;
  const cfg = getConfig();

  try {
    const sep = cfg.sheetUrl.includes('?') ? '&' : '?';
    const fetchUrl = `${cfg.sheetUrl}${sep}action=getAll&_t=${Date.now()}`;
    const res = await fetch(fetchUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
      cache: 'no-store',
      redirect: 'follow'
    });

    if (!res.ok) return null;

    const data = await res.json();
    if (data && data.success) {
      // 1. Rehydrate Guests
      if (Array.isArray(data.guests)) {
        writeLocalJSON(GUESTS_FILE, data.guests);
      }
      // 2. Rehydrate Wishes
      if (Array.isArray(data.wishes)) {
        writeLocalJSON(WISHES_FILE, data.wishes);
      }
      // 3. Rehydrate Wedding Settings
      if (data.wedding && typeof data.wedding === 'object' && Object.keys(data.wedding).length > 0) {
        const currentWedding = readLocalJSON(WEDDING_FILE, {});
        const mergedWedding = {
          ...currentWedding,
          ...data.wedding,
          googleSheets: { ...currentWedding.googleSheets, ...cfg }
        };
        writeLocalJSON(WEDDING_FILE, mergedWedding);
      }
      // 4. Rehydrate Users
      if (Array.isArray(data.users) && data.users.length > 0) {
        writeLocalJSON(USERS_FILE, data.users);
      }

      saveConfig({ lastSyncAt: new Date().toISOString() });
      return data;
    }
  } catch (err) {
    console.warn('[Sheets] fetchAll error:', err.message);
  }
  return null;
}

// Fetch All Guests from Google Sheet
async function fetchGuestsFromSheet() {
  if (!isConfigured()) return null;
  const cfg = getConfig();

  try {
    const fetchUrl = cfg.sheetUrl.includes('?') ? `${cfg.sheetUrl}&action=getGuests` : `${cfg.sheetUrl}?action=getGuests`;
    const res = await fetch(fetchUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      redirect: 'follow'
    });

    if (!res.ok) return null;

    const data = await res.json();
    if (data && Array.isArray(data.guests)) {
      writeLocalJSON(GUESTS_FILE, data.guests);
      saveConfig({ lastSyncAt: new Date().toISOString() });
      return data.guests;
    }
  } catch (err) {
    console.warn('[Sheets] fetchGuests error:', err.message);
  }
  return null;
}

// Fetch All Wishes from Google Sheet
async function fetchWishesFromSheet() {
  if (!isConfigured()) return null;
  const cfg = getConfig();

  try {
    const fetchUrl = cfg.sheetUrl.includes('?') ? `${cfg.sheetUrl}&action=getWishes` : `${cfg.sheetUrl}?action=getWishes`;
    const res = await fetch(fetchUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      redirect: 'follow'
    });

    if (!res.ok) return null;

    const data = await res.json();
    if (data && Array.isArray(data.wishes)) {
      writeLocalJSON(WISHES_FILE, data.wishes);
      return data.wishes;
    }
  } catch (err) {
    console.warn('[Sheets] fetchWishes error:', err.message);
  }
  return null;
}

// Fetch Wedding Settings from Google Sheet
async function fetchWeddingFromSheet() {
  if (!isConfigured()) return null;
  const cfg = getConfig();

  try {
    const sep = cfg.sheetUrl.includes('?') ? '&' : '?';
    const fetchUrl = `${cfg.sheetUrl}${sep}action=getWedding&_t=${Date.now()}`;
    const res = await fetch(fetchUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
      cache: 'no-store',
      redirect: 'follow'
    });

    if (!res.ok) return null;

    const data = await res.json();
    if (data && data.wedding && typeof data.wedding === 'object') {
      const current = readLocalJSON(WEDDING_FILE, {});
      const merged = { ...current, ...data.wedding, googleSheets: { ...current.googleSheets, ...cfg } };
      writeLocalJSON(WEDDING_FILE, merged);
      return merged;
    }
  } catch (err) {
    console.warn('[Sheets] fetchWedding error:', err.message);
  }
  return null;
}

// ================= 2. MUTATION OPERATIONS =================

// Sync ALL Data to Google Sheet
async function syncAllToSheet(payload = null) {
  if (!isConfigured()) return { success: false, error: 'Google Sheets is not configured' };

  const guests = (payload && payload.guests) || readLocalJSON(GUESTS_FILE, []);
  const wishes = (payload && payload.wishes) || readLocalJSON(WISHES_FILE, []);
  const wedding = (payload && payload.wedding) || readLocalJSON(WEDDING_FILE, {});
  const users = (payload && payload.users) || readLocalJSON(USERS_FILE, []);

  // Filter out sensitive credentials from wedding object (stored cleanly in Users tab)
  const safeWedding = { ...wedding };
  delete safeWedding.admin;

  try {
    const res = await postToSheet('syncAll', { guests, wishes, wedding: safeWedding, users });
    saveConfig({ lastSyncAt: new Date().toISOString() });
    return res;
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Sync All Guests
async function saveGuestsToSheet(guests) {
  if (!isConfigured()) return;
  try {
    await postToSheet('syncGuests', { guests });
  } catch (e) {
    console.warn('[Sheets] saveGuestsToSheet error:', e.message);
  }
}

// Add Single Guest
async function addGuest(guest) {
  const guests = readLocalJSON(GUESTS_FILE, []);
  guests.push(guest);
  writeLocalJSON(GUESTS_FILE, guests);

  if (isConfigured()) {
    try {
      await postToSheet('addGuest', { guest });
    } catch (e) {
      console.warn('[Sheets] addGuest error:', e.message);
    }
  }
  return guest;
}

// Update Single Guest
async function updateGuest(guest) {
  const guests = readLocalJSON(GUESTS_FILE, []);
  const index = guests.findIndex(g => g.id === guest.id || (g.slug && g.slug === guest.slug));
  if (index !== -1) {
    guests[index] = { ...guests[index], ...guest };
    writeLocalJSON(GUESTS_FILE, guests);
  }

  if (isConfigured()) {
    try {
      await postToSheet('updateGuest', { guest });
    } catch (e) {
      console.warn('[Sheets] updateGuest error:', e.message);
    }
  }
  return guest;
}

// Delete Single Guest
async function deleteGuest(id) {
  const guests = readLocalJSON(GUESTS_FILE, []);
  const filtered = guests.filter(g => g.id !== id);
  writeLocalJSON(GUESTS_FILE, filtered);

  if (isConfigured()) {
    try {
      await postToSheet('deleteGuest', { id });
    } catch (e) {
      console.warn('[Sheets] deleteGuest error:', e.message);
    }
  }
  return true;
}

// Bulk Sync Guests
async function syncAllGuestsToSheet(allGuests = null) {
  const guests = allGuests !== null ? allGuests : readLocalJSON(GUESTS_FILE, []);
  return saveGuestsToSheet(guests);
}

// Sync All Wishes
async function saveWishesToSheet(wishes) {
  if (!isConfigured()) return;
  try {
    await postToSheet('syncWishes', { wishes });
  } catch (e) {
    console.warn('[Sheets] saveWishesToSheet error:', e.message);
  }
}

// Fetch Personal Telegram Accounts from dedicated TelegramAccounts tab
async function fetchTelegramAccountsFromSheet() {
  if (!isConfigured()) return null;
  const url = getConfig().sheetUrl;
  const sep = url.includes('?') ? '&' : '?';
  try {
    const res = await fetch(`${url}${sep}action=getTelegramAccounts&_t=${Date.now()}`, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
      redirect: 'follow'
    });
    const text = await res.text();
    const data = JSON.parse(text);
    if (data && data.success && Array.isArray(data.accounts)) {
      return {
        accounts: data.accounts,
        activeAccountId: data.activeAccountId || ''
      };
    }
  } catch (err) {
    console.warn('[Sheets] fetchTelegramAccountsFromSheet error:', err.message);
  }
  return null;
}

// Save Personal Telegram Accounts to dedicated TelegramAccounts tab
async function saveTelegramAccountsToSheet(store) {
  if (!isConfigured() || !store) return { success: true, skipped: true };
  try {
    return await postToSheet('saveTelegramAccounts', {
      accounts: Array.isArray(store.accounts) ? store.accounts : [],
      activeAccountId: store.activeAccountId || ''
    });
  } catch (e) {
    console.warn('[Sheets] saveTelegramAccountsToSheet error:', e.message);
    return { success: false, error: e.message };
  }
}

// Fetch ONLY Guest Responses from Google Sheet
async function fetchResponsesFromSheet() {
  if (!isConfigured()) return null;
  const url = getConfig().sheetUrl;
  const sep = url.includes('?') ? '&' : '?';

  try {
    const res = await fetch(`${url}${sep}action=getResponses&_t=${Date.now()}`, {
      method: 'GET',
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
      redirect: 'follow'
    });
    const text = await res.text();
    const data = JSON.parse(text);
    if (data && data.success && Array.isArray(data.responses)) {
      return data.responses;
    }
  } catch (err) {
    console.warn('[Sheets] fetchResponsesFromSheet error:', err.message);
  }
  return null;
}

// Upsert Single Guest Response into dedicated GuestResponses tab
async function upsertResponse(response) {
  if (!isConfigured() || !response) return { success: true, skipped: true };
  try {
    return await postToSheet('upsertResponse', { response });
  } catch (e) {
    console.warn('[Sheets] upsertResponse error:', e.message);
    return { success: false, error: e.message };
  }
}

// Delete Single Guest Response from dedicated GuestResponses tab
async function deleteResponse(id) {
  if (!isConfigured() || !id) return { success: true, skipped: true };
  try {
    return await postToSheet('deleteResponse', { id });
  } catch (e) {
    console.warn('[Sheets] deleteResponse error:', e.message);
    return { success: false, error: e.message };
  }
}

// Add Single Wish
async function addWish(wish) {
  const wishes = readLocalJSON(WISHES_FILE, []);
  wishes.unshift(wish);
  writeLocalJSON(WISHES_FILE, wishes);

  if (isConfigured()) {
    try {
      await postToSheet('addWish', { wish });
    } catch (e) {
      console.warn('[Sheets] addWish error:', e.message);
    }
  }
  return wish;
}

// Delete Single Wish
async function deleteWish(id) {
  const wishes = readLocalJSON(WISHES_FILE, []);
  const filtered = wishes.filter(w => w.id !== id);
  writeLocalJSON(WISHES_FILE, filtered);

  if (isConfigured()) {
    try {
      await postToSheet('deleteWish', { id });
    } catch (e) {
      console.warn('[Sheets] deleteWish error:', e.message);
    }
  }
  return true;
}

// Save Wedding Settings
async function saveWeddingToSheet(wedding) {
  if (!isConfigured()) return { success: true, skipped: true };
  const safeWedding = { ...wedding };
  delete safeWedding.admin;
  try {
    const result = await postToSheet('saveWedding', { wedding: safeWedding });
    return result || { success: false, error: 'Empty response from Google Sheets' };
  } catch (e) {
    console.warn('[Sheets] saveWeddingToSheet error:', e.message);
    return { success: false, error: e.message };
  }
}

// Save Users
async function saveUsersToSheet(users) {
  if (!isConfigured()) return;
  try {
    await postToSheet('saveUsers', { users });
  } catch (e) {
    console.warn('[Sheets] saveUsersToSheet error:', e.message);
  }
}

// ================= 3. READABLE SETTINGS FLATTEN / UNFLATTEN HELPERS =================
const SETTINGS_HEADERS = ['Section', 'Key', 'Label', 'Value', 'Type', 'Updated At'];
const SETTINGS_SECTION_ORDER = ['theme', 'wedding', 'agenda', 'gallery', 'dress_code', 'digital_gift', 'telegram', 'googleSheets'];

function makeSettingLabel(section, key) {
  const parts = String(key || '').split('.');
  const humanParts = parts.map((p) => {
    if (/^\d+$/.test(p)) return '#' + (parseInt(p, 10) + 1);
    return p
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\bkh\b/gi, '(KH)')
      .replace(/\ben\b/gi, '(EN)')
      .replace(/\burl\b/gi, 'URL')
      .replace(/\bid\b/gi, 'ID')
      .replace(/\bqr\b/gi, 'QR')
      .replace(/\brsvp\b/gi, 'RSVP')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  });
  const secLabel = section
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return `${secLabel} - ${humanParts.join(' ')}`.trim();
}

function detectSettingType(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'string') return 'string';
  return 'json';
}

function flattenSettings(wedding, updatedAt = new Date().toISOString()) {
  const safe = { ...(wedding || {}) };
  delete safe.admin;

  const rows = [];

  function walk(section, value, prefix) {
    if (value === null || value === undefined || typeof value !== 'object') {
      const type = detectSettingType(value);
      rows.push({
        section,
        key: prefix || 'value',
        label: makeSettingLabel(section, prefix || 'value'),
        value: value === null || value === undefined ? '' : String(value),
        type,
        updatedAt
      });
      return;
    }

    if (Array.isArray(value)) {
      if (value.length === 0) {
        rows.push({
          section,
          key: prefix || 'items',
          label: makeSettingLabel(section, prefix || 'items'),
          value: '[]',
          type: 'json',
          updatedAt
        });
        return;
      }
      value.forEach((item, idx) => {
        const nextPrefix = prefix ? `${prefix}.${idx}` : String(idx);
        walk(section, item, nextPrefix);
      });
      return;
    }

    const keys = Object.keys(value);
    if (keys.length === 0) {
      rows.push({
        section,
        key: prefix || 'value',
        label: makeSettingLabel(section, prefix || 'value'),
        value: '{}',
        type: 'json',
        updatedAt
      });
      return;
    }

    keys.forEach((k) => {
      const nextPrefix = prefix ? `${prefix}.${k}` : k;
      walk(section, value[k], nextPrefix);
    });
  }

  const allSections = Object.keys(safe);
  const orderedSections = [
    ...SETTINGS_SECTION_ORDER.filter((s) => allSections.includes(s)),
    ...allSections.filter((s) => !SETTINGS_SECTION_ORDER.includes(s))
  ];

  orderedSections.forEach((section) => {
    walk(section, safe[section], '');
  });

  return rows;
}

function parseSettingValue(rawVal, type) {
  const t = String(type || 'string').trim().toLowerCase();
  if (t === 'null') return null;
  if (t === 'boolean') {
    if (typeof rawVal === 'boolean') return rawVal;
    const s = String(rawVal || '').trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes';
  }
  if (t === 'number') {
    const n = Number(rawVal);
    return Number.isFinite(n) ? n : 0;
  }
  if (t === 'json') {
    if (typeof rawVal === 'object' && rawVal !== null) return rawVal;
    try {
      return JSON.parse(String(rawVal || '{}'));
    } catch (e) {
      return String(rawVal || '');
    }
  }
  return rawVal === null || rawVal === undefined ? '' : String(rawVal);
}

function setNestedSetting(target, section, keyPath, val) {
  if (!section) return;
  const parts = String(keyPath || '').split('.').filter(Boolean);
  if (parts.length === 0) {
    target[section] = val;
    return;
  }

  const firstIsIndex = /^\d+$/.test(parts[0]);
  if (target[section] === undefined) {
    target[section] = firstIsIndex ? [] : {};
  }

  let cur = target[section];
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    const next = parts[i + 1];
    const key = /^\d+$/.test(p) ? parseInt(p, 10) : p;
    const nextIsIndex = /^\d+$/.test(next);
    if (cur[key] === undefined || cur[key] === null || typeof cur[key] !== 'object') {
      cur[key] = nextIsIndex ? [] : {};
    }
    cur = cur[key];
  }

  const last = parts[parts.length - 1];
  const lastKey = /^\d+$/.test(last) ? parseInt(last, 10) : last;
  cur[lastKey] = val;
}

function unflattenSettings(rows) {
  const result = {};
  (rows || []).forEach((r) => {
    const section = String(r.section !== undefined ? r.section : (r[0] || '')).trim();
    const key = String(r.key !== undefined ? r.key : (r[1] || '')).trim();
    const rawVal = r.value !== undefined ? r.value : r[3];
    const type = r.type !== undefined ? r.type : (r[4] || 'string');
    if (!section) return;
    setNestedSetting(result, section, key, parseSettingValue(rawVal, type));
  });
  return result;
}

// Per-section sheet schemas (NO JSON blobs - every setting is human-readable & editable)
const KV_HEADERS = ['Key', 'Label', 'Value', 'Type', 'Updated At'];
const SETTING_SHEET_DEFS = {
  theme: { name: 'Theme', mode: 'kv', headers: KV_HEADERS, color: '#6B21A8' },
  wedding: { name: 'Wedding', mode: 'kv', headers: KV_HEADERS, color: '#92400E' },
  agenda: {
    name: 'Agenda',
    mode: 'table',
    headers: ['ID', 'Time', 'Period', 'Title (KH)', 'Title (EN)', 'Desc (KH)', 'Desc (EN)', 'Location (KH)', 'Location (EN)', 'Icon'],
    color: '#065F46'
  },
  gallery: {
    name: 'Gallery',
    mode: 'table',
    headers: ['ID', 'URL', 'Caption (KH)', 'Caption (EN)'],
    color: '#075985'
  },
  dress_code: { name: 'DressCode', mode: 'kv', headers: KV_HEADERS, color: '#9D174D' },
  dress_code_colors: {
    name: 'DressCodeColors',
    mode: 'table',
    headers: ['Name (KH)', 'Name (EN)', 'Hex'],
    color: '#BE185D'
  },
  digital_gift: { name: 'DigitalGift', mode: 'kv', headers: KV_HEADERS, color: '#9A3412' },
  telegram: { name: 'Telegram', mode: 'kv', headers: KV_HEADERS, color: '#0E7490' },
  googleSheets: { name: 'GoogleSheets', mode: 'kv', headers: KV_HEADERS, color: '#3F6212' }
};

function makeKvLabel(key) {
  return String(key || '')
    .split('.')
    .map((p) => p
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\bkh\b/gi, '(KH)')
      .replace(/\ben\b/gi, '(EN)')
      .replace(/\burl\b/gi, 'URL')
      .replace(/\bid\b/gi, 'ID')
      .replace(/\bqr\b/gi, 'QR')
      .replace(/\brsvp\b/gi, 'RSVP')
      .replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(' - ');
}

function flattenObjectToKvRows(obj, updatedAt) {
  const rows = [];
  function walk(value, prefix) {
    if (value === null || value === undefined || typeof value !== 'object') {
      rows.push([
        prefix || 'value',
        makeKvLabel(prefix || 'value'),
        value === null || value === undefined ? '' : String(value),
        detectSettingType(value),
        updatedAt
      ]);
      return;
    }
    Object.keys(value).forEach((k) => {
      walk(value[k], prefix ? `${prefix}.${k}` : k);
    });
  }
  walk(obj || {}, '');
  return rows;
}

function buildSettingSheets(wedding, updatedAt = new Date().toISOString()) {
  const safe = wedding || {};
  const sheets = [];

  // 1. Theme (KV)
  if (safe.theme && typeof safe.theme === 'object') {
    sheets.push({
      id: 'theme',
      ...SETTING_SHEET_DEFS.theme,
      rows: flattenObjectToKvRows(safe.theme, updatedAt)
    });
  }

  // 2. Wedding (KV)
  if (safe.wedding && typeof safe.wedding === 'object') {
    sheets.push({
      id: 'wedding',
      ...SETTING_SHEET_DEFS.wedding,
      rows: flattenObjectToKvRows(safe.wedding, updatedAt)
    });
  }

  // 3. Agenda (Table)
  const agendaList = Array.isArray(safe.agenda) ? safe.agenda : [];
  sheets.push({
    id: 'agenda',
    ...SETTING_SHEET_DEFS.agenda,
    rows: agendaList.map((a, idx) => [
      a.id !== undefined ? a.id : idx + 1,
      a.time || '',
      a.period || 'morning',
      a.title_kh || '',
      a.title_en || '',
      a.desc_kh || '',
      a.desc_en || '',
      a.location_kh || '',
      a.location_en || '',
      a.icon || ''
    ])
  });

  // 4. Gallery (Table)
  const galleryList = Array.isArray(safe.gallery) ? safe.gallery : [];
  sheets.push({
    id: 'gallery',
    ...SETTING_SHEET_DEFS.gallery,
    rows: galleryList.map((g, idx) => [
      g.id !== undefined ? g.id : idx + 1,
      g.url || '',
      g.caption_kh || '',
      g.caption_en || ''
    ])
  });

  // 5. DressCode (KV without colors array)
  if (safe.dress_code && typeof safe.dress_code === 'object') {
    const { colors, ...meta } = safe.dress_code;
    sheets.push({
      id: 'dress_code',
      ...SETTING_SHEET_DEFS.dress_code,
      rows: flattenObjectToKvRows(meta, updatedAt)
    });
    // 6. DressCodeColors (Table)
    sheets.push({
      id: 'dress_code_colors',
      ...SETTING_SHEET_DEFS.dress_code_colors,
      rows: (Array.isArray(colors) ? colors : []).map((c) => [
        c.name_kh || '',
        c.name_en || '',
        c.hex || ''
      ])
    });
  }

  // 7. DigitalGift (KV)
  if (safe.digital_gift && typeof safe.digital_gift === 'object') {
    sheets.push({
      id: 'digital_gift',
      ...SETTING_SHEET_DEFS.digital_gift,
      rows: flattenObjectToKvRows(safe.digital_gift, updatedAt)
    });
  }

  // 8. Telegram (KV)
  if (safe.telegram && typeof safe.telegram === 'object') {
    sheets.push({
      id: 'telegram',
      ...SETTING_SHEET_DEFS.telegram,
      rows: flattenObjectToKvRows(safe.telegram, updatedAt)
    });
  }

  // 9. GoogleSheets (KV)
  if (safe.googleSheets && typeof safe.googleSheets === 'object') {
    sheets.push({
      id: 'googleSheets',
      ...SETTING_SHEET_DEFS.googleSheets,
      rows: flattenObjectToKvRows(safe.googleSheets, updatedAt)
    });
  }

  return sheets;
}

function parseKvRowsToObject(rows) {
  const result = {};
  (rows || []).forEach((row) => {
    const key = String(row[0] || '').trim();
    const rawVal = row[2];
    const type = String(row[3] || 'string').trim();
    if (!key) return;
    setNestedSetting({ _root: result }, '_root', key, parseSettingValue(rawVal, type));
  });
  return result;
}

function parseSettingSheets(sheetsArray) {
  const out = {};
  const byName = {};
  (sheetsArray || []).forEach((s) => { byName[s.name] = s.rows || []; });

  if (byName.Theme && byName.Theme.length > 0) {
    out.theme = parseKvRowsToObject(byName.Theme);
  }
  if (byName.Wedding && byName.Wedding.length > 0) {
    out.wedding = parseKvRowsToObject(byName.Wedding);
  }
  if (byName.Agenda) {
    out.agenda = byName.Agenda.filter((r) => r.some((v) => String(v || '').trim() !== '')).map((r) => ({
      id: /^\d+$/.test(String(r[0])) ? parseInt(r[0], 10) : r[0],
      time: String(r[1] || ''),
      period: String(r[2] || 'morning'),
      title_kh: String(r[3] || ''),
      title_en: String(r[4] || ''),
      desc_kh: String(r[5] || ''),
      desc_en: String(r[6] || ''),
      location_kh: String(r[7] || ''),
      location_en: String(r[8] || ''),
      icon: String(r[9] || '')
    }));
  }
  if (byName.Gallery) {
    out.gallery = byName.Gallery.filter((r) => r.some((v) => String(v || '').trim() !== '')).map((r) => ({
      id: /^\d+$/.test(String(r[0])) ? parseInt(r[0], 10) : r[0],
      url: String(r[1] || ''),
      caption_kh: String(r[2] || ''),
      caption_en: String(r[3] || '')
    }));
  }
  if (byName.DressCode && byName.DressCode.length > 0) {
    out.dress_code = parseKvRowsToObject(byName.DressCode);
    out.dress_code.colors = (byName.DressCodeColors || [])
      .filter((r) => r.some((v) => String(v || '').trim() !== ''))
      .map((r) => ({
        name_kh: String(r[0] || ''),
        name_en: String(r[1] || ''),
        hex: String(r[2] || '')
      }));
  }
  if (byName.DigitalGift && byName.DigitalGift.length > 0) {
    out.digital_gift = parseKvRowsToObject(byName.DigitalGift);
  }
  if (byName.Telegram && byName.Telegram.length > 0) {
    out.telegram = parseKvRowsToObject(byName.Telegram);
  }
  if (byName.GoogleSheets && byName.GoogleSheets.length > 0) {
    out.googleSheets = parseKvRowsToObject(byName.GoogleSheets);
  }

  return out;
}

// ================= 4. COMPLETE GOOGLE APPS SCRIPT TEMPLATE =================
const APPS_SCRIPT_TEMPLATE = `/**
 * Google Apps Script for Rak & Nich Wedding Invitation System (Full Database)
 * Stores ALL application data in Google Sheets: Guests, Wishes, Wedding Settings, and Users.
 * 
 * Paste this into Google Sheets: Extensions > Apps Script
 * Then Deploy as Web App:
 *   - Execute as: Me
 *   - Who has access: Anyone
 */

const SHEET_NAMES = {
  GUESTS: 'Guests',
  GUEST_RESPONSES: 'GuestResponses',
  TELEGRAM_ACCOUNTS: 'TelegramAccounts',
  WISHES: 'Wishes',
  USERS: 'Users',
  THEME: 'Theme',
  WEDDING: 'Wedding',
  AGENDA: 'Agenda',
  GALLERY: 'Gallery',
  DRESS_CODE: 'DressCode',
  DRESS_CODE_COLORS: 'DressCodeColors',
  DIGITAL_GIFT: 'DigitalGift',
  TELEGRAM: 'Telegram',
  GOOGLE_SHEETS: 'GoogleSheets',
  LEGACY_SETTINGS: 'Settings'
};

const KV_HEADERS = ['Key', 'Label', 'Value', 'Type', 'Updated At'];

const HEADERS = {
  GUESTS: ['ID', 'Name (KH)', 'Name (EN)', 'Slug', 'Side', 'Category', 'Phone', 'Pax Allowed', 'Status', 'Attendees', 'Wishes', 'Updated At', 'Telegram Username'],
  GUEST_RESPONSES: ['ID', 'Guest ID', 'Guest Name (KH)', 'Guest Name (EN)', 'Side', 'Status', 'Status Label', 'Attendees', 'Responded At'],
  TELEGRAM_ACCOUNTS: ['ID', 'Label', 'API ID', 'API Hash', 'Phone', 'Username', 'First Name', 'Session', 'Active', 'Updated At', 'Owner User ID'],
  WISHES: ['ID', 'Guest Name', 'Relationship', 'Message', 'Status', 'Created At'],
  USERS: ['ID', 'Username', 'Display Name', 'Role', 'Password Hash', 'Salt', 'Created At', 'Last Login'],
  THEME: KV_HEADERS,
  WEDDING: KV_HEADERS,
  AGENDA: ['ID', 'Time', 'Period', 'Title (KH)', 'Title (EN)', 'Desc (KH)', 'Desc (EN)', 'Location (KH)', 'Location (EN)', 'Icon'],
  GALLERY: ['ID', 'URL', 'Caption (KH)', 'Caption (EN)'],
  DRESS_CODE: KV_HEADERS,
  DRESS_CODE_COLORS: ['Name (KH)', 'Name (EN)', 'Hex'],
  DIGITAL_GIFT: KV_HEADERS,
  TELEGRAM: KV_HEADERS,
  GOOGLE_SHEETS: KV_HEADERS
};

const COLORS = {
  GUESTS: '#1E4833',             // Dark Emerald Green
  GUEST_RESPONSES: '#8B241A',    // Ceremonial Burgundy
  TELEGRAM_ACCOUNTS: '#0369A1',  // Deep Sky Blue
  WISHES: '#A63D40',             // Rose Crimson
  USERS: '#1F2937',              // Slate Dark
  THEME: '#6B21A8',              // Purple
  WEDDING: '#92400E',            // Bronze Amber
  AGENDA: '#065F46',             // Emerald
  GALLERY: '#075985',            // Ocean Blue
  DRESS_CODE: '#9D174D',         // Berry Pink
  DRESS_CODE_COLORS: '#BE185D',  // Rose Pink
  DIGITAL_GIFT: '#9A3412',       // Warm Orange
  TELEGRAM: '#0E7490',           // Cyan
  GOOGLE_SHEETS: '#3F6212'       // Olive Green
};

function getOrCreateSheet(name, headers, color) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setBackground(color || '#1E4833');
    headerRange.setFontColor('#FFFFFF');
    headerRange.setFontWeight('bold');
    headerRange.setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, headers.length);
  } else if (sheet.getLastColumn() < headers.length) {
    // Auto-append any newly added header columns (e.g. Telegram Username) without disturbing existing data
    const startCol = sheet.getLastColumn() + 1;
    const missing = headers.slice(startCol - 1);
    const addRange = sheet.getRange(1, startCol, 1, missing.length);
    addRange.setValues([missing]);
    addRange.setBackground(color || '#1E4833');
    addRange.setFontColor('#FFFFFF');
    addRange.setFontWeight('bold');
    addRange.setHorizontalAlignment('center');
  }
  return sheet;
}

// ---------- GUESTS HELPERS ----------
function rowToGuest(row) {
  return {
    id: String(row[0] || ''),
    name: String(row[1] || ''),
    name_en: String(row[2] || ''),
    slug: String(row[3] || ''),
    side: String(row[4] || 'groom'),
    category: String(row[5] || 'General'),
    phone: String(row[6] || ''),
    pax_allowed: parseInt(row[7], 10) || 1,
    status: String(row[8] || 'pending'),
    attendees: parseInt(row[9], 10) || 0,
    wishes: String(row[10] || ''),
    updatedAt: String(row[11] || ''),
    telegram_username: String(row[12] || '')
  };
}

function guestToRow(g) {
  return [
    g.id || ('g-' + Date.now()),
    g.name || '',
    g.name_en || '',
    g.slug || '',
    g.side || 'groom',
    g.category || 'General',
    g.phone || '',
    parseInt(g.pax_allowed, 10) || 1,
    g.status || 'pending',
    parseInt(g.attendees, 10) || 0,
    g.wishes || '',
    g.updatedAt || new Date().toISOString(),
    g.telegram_username || ''
  ];
}

function getAllGuests() {
  const sheet = getOrCreateSheet(SHEET_NAMES.GUESTS, HEADERS.GUESTS, COLORS.GUESTS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.GUESTS.length).getValues();
  return values.map(rowToGuest).filter(g => g.name || g.slug || g.id);
}

function syncGuests(guests) {
  const sheet = getOrCreateSheet(SHEET_NAMES.GUESTS, HEADERS.GUESTS, COLORS.GUESTS);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const colsToClear = Math.max(headers.length, sheet.getLastColumn(), 1);
    sheet.getRange(2, 1, lastRow - 1, colsToClear).clearContent().clearFormat();
  }
  if (Array.isArray(guests) && guests.length > 0) {
    const rows = guests.map(guestToRow);
    sheet.getRange(2, 1, rows.length, HEADERS.GUESTS.length).setValues(rows);
  }
}

// ---------- WISHES HELPERS ----------
function rowToWish(row) {
  return {
    id: String(row[0] || ''),
    guestName: String(row[1] || ''),
    relationship: String(row[2] || ''),
    message: String(row[3] || ''),
    status: String(row[4] || 'approved'),
    createdAt: String(row[5] || '')
  };
}

function wishToRow(w) {
  return [
    w.id || ('w-' + Date.now()),
    w.guestName || '',
    w.relationship || '',
    w.message || '',
    w.status || 'approved',
    w.createdAt || new Date().toISOString()
  ];
}

function getAllWishes() {
  const sheet = getOrCreateSheet(SHEET_NAMES.WISHES, HEADERS.WISHES, COLORS.WISHES);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.WISHES.length).getValues();
  return values.map(rowToWish).filter(w => w.message || w.guestName || w.id);
}

function syncWishes(wishes) {
  const sheet = getOrCreateSheet(SHEET_NAMES.WISHES, HEADERS.WISHES, COLORS.WISHES);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const colsToClear = Math.max(headers.length, sheet.getLastColumn(), 1);
    sheet.getRange(2, 1, lastRow - 1, colsToClear).clearContent().clearFormat();
  }
  if (Array.isArray(wishes) && wishes.length > 0) {
    const rows = wishes.map(wishToRow);
    sheet.getRange(2, 1, rows.length, HEADERS.WISHES.length).setValues(rows);
  }
}

// ---------- PER-SECTION SETTINGS HELPERS (NO JSON — EVERY SETTING HAS ITS OWN SHEET) ----------
function makeKvLabel(key) {
  return String(key || '')
    .split('.')
    .map(function(p) {
      return p
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\\bkh\\b/gi, '(KH)')
        .replace(/\\ben\\b/gi, '(EN)')
        .replace(/\\burl\\b/gi, 'URL')
        .replace(/\\bid\\b/gi, 'ID')
        .replace(/\\bqr\\b/gi, 'QR')
        .replace(/\\brsvp\\b/gi, 'RSVP')
        .replace(/\\b\\w/g, function(c) { return c.toUpperCase(); });
    })
    .join(' - ');
}

function detectSettingType(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'string') return 'string';
  return 'string';
}

function flattenObjectToKvRows(obj, updatedAt) {
  const rows = [];
  function walk(value, prefix) {
    if (value === null || value === undefined || typeof value !== 'object') {
      rows.push([
        prefix || 'value',
        makeKvLabel(prefix || 'value'),
        value === null || value === undefined ? '' : String(value),
        detectSettingType(value),
        updatedAt
      ]);
      return;
    }
    Object.keys(value).forEach(function(k) {
      walk(value[k], prefix ? (prefix + '.' + k) : k);
    });
  }
  walk(obj || {}, '');
  return rows;
}

function parseSettingValue(rawVal, type) {
  const t = String(type || 'string').trim().toLowerCase();
  if (t === 'null') return null;
  if (t === 'boolean') {
    if (typeof rawVal === 'boolean') return rawVal;
    const s = String(rawVal || '').trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes';
  }
  if (t === 'number') {
    const n = Number(rawVal);
    return isFinite(n) ? n : 0;
  }
  return rawVal === null || rawVal === undefined ? '' : String(rawVal);
}

function setNestedKey(target, keyPath, val) {
  const parts = String(keyPath || '').split('.').filter(Boolean);
  if (parts.length === 0) return;
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (cur[p] === undefined || cur[p] === null || typeof cur[p] !== 'object') {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = val;
}

function writeSheetTable(name, headers, color, rows, colWidths) {
  const sheet = getOrCreateSheet(name, headers, color);
  const headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setValues([headers]);
  headerRange.setBackground(color);
  headerRange.setFontColor('#FFFFFF');
  headerRange.setFontWeight('bold');
  headerRange.setHorizontalAlignment('center');
  sheet.setFrozenRows(1);

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const colsToClear = Math.max(headers.length, sheet.getLastColumn(), 1);
    sheet.getRange(2, 1, lastRow - 1, colsToClear).clearContent().clearFormat();
  }
  if (rows && rows.length > 0) {
    const range = sheet.getRange(2, 1, rows.length, headers.length);
    range.setValues(rows);
    range.setVerticalAlignment('middle');
    const bgs = rows.map(function(_, i) {
      const bg = i % 2 === 0 ? '#FFFFFF' : '#FAF6ED';
      return headers.map(function() { return bg; });
    });
    range.setBackgrounds(bgs);
    range.setWrap(true);
  }
  if (colWidths && colWidths.length === headers.length) {
    for (let c = 0; c < colWidths.length; c++) {
      sheet.setColumnWidth(c + 1, colWidths[c]);
    }
  }
}

function readKvSheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(name);
  if (!sheet) return null;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return null;
  const values = sheet.getRange(2, 1, lastRow - 1, KV_HEADERS.length).getValues();
  const obj = {};
  for (let i = 0; i < values.length; i++) {
    const key = String(values[i][0] || '').trim();
    if (!key) continue;
    setNestedKey(obj, key, parseSettingValue(values[i][2], values[i][3]));
  }
  return Object.keys(obj).length > 0 ? obj : null;
}

function readTableSheet(name, numCols) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(name);
  if (!sheet) return null;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  return sheet.getRange(2, 1, lastRow - 1, numCols).getValues().filter(function(r) {
    return r.some(function(cell) { return String(cell || '').trim() !== ''; });
  });
}

function readLegacySettingsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.LEGACY_SETTINGS);
  if (!sheet) return null;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return null;
  const values = sheet.getRange(2, 1, lastRow - 1, Math.min(sheet.getLastColumn(), 3)).getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]) === 'wedding_full') {
      try { return JSON.parse(values[i][1]); } catch (e) {}
    }
  }
  return null;
}

function getWeddingSettings() {
  const result = {};
  let hasAny = false;

  const theme = readKvSheet(SHEET_NAMES.THEME);
  if (theme) { result.theme = theme; hasAny = true; }

  const wedding = readKvSheet(SHEET_NAMES.WEDDING);
  if (wedding) { result.wedding = wedding; hasAny = true; }

  const agendaRows = readTableSheet(SHEET_NAMES.AGENDA, HEADERS.AGENDA.length);
  if (agendaRows !== null) {
    result.agenda = agendaRows.map(function(r) {
      return {
        id: /^\\d+$/.test(String(r[0])) ? parseInt(r[0], 10) : r[0],
        time: String(r[1] || ''),
        period: String(r[2] || 'morning'),
        title_kh: String(r[3] || ''),
        title_en: String(r[4] || ''),
        desc_kh: String(r[5] || ''),
        desc_en: String(r[6] || ''),
        location_kh: String(r[7] || ''),
        location_en: String(r[8] || ''),
        icon: String(r[9] || '')
      };
    });
    hasAny = true;
  }

  const galleryRows = readTableSheet(SHEET_NAMES.GALLERY, HEADERS.GALLERY.length);
  if (galleryRows !== null) {
    result.gallery = galleryRows.map(function(r) {
      return {
        id: /^\\d+$/.test(String(r[0])) ? parseInt(r[0], 10) : r[0],
        url: String(r[1] || ''),
        caption_kh: String(r[2] || ''),
        caption_en: String(r[3] || '')
      };
    });
    hasAny = true;
  }

  const dressCode = readKvSheet(SHEET_NAMES.DRESS_CODE);
  if (dressCode) {
    const colorRows = readTableSheet(SHEET_NAMES.DRESS_CODE_COLORS, HEADERS.DRESS_CODE_COLORS.length) || [];
    dressCode.colors = colorRows.map(function(r) {
      return {
        name_kh: String(r[0] || ''),
        name_en: String(r[1] || ''),
        hex: String(r[2] || '')
      };
    });
    result.dress_code = dressCode;
    hasAny = true;
  }

  const digitalGift = readKvSheet(SHEET_NAMES.DIGITAL_GIFT);
  if (digitalGift) { result.digital_gift = digitalGift; hasAny = true; }

  const telegram = readKvSheet(SHEET_NAMES.TELEGRAM);
  if (telegram) { result.telegram = telegram; hasAny = true; }

  const googleSheets = readKvSheet(SHEET_NAMES.GOOGLE_SHEETS);
  if (googleSheets) { result.googleSheets = googleSheets; hasAny = true; }

  if (hasAny) return result;
  return readLegacySettingsSheet();
}

function saveWeddingSettings(wedding) {
  const now = new Date().toISOString();
  const safe = wedding || {};
  const kvWidths = [220, 240, 380, 90, 175];

  if (safe.theme && typeof safe.theme === 'object') {
    writeSheetTable(SHEET_NAMES.THEME, HEADERS.THEME, COLORS.THEME, flattenObjectToKvRows(safe.theme, now), kvWidths);
  }
  if (safe.wedding && typeof safe.wedding === 'object') {
    writeSheetTable(SHEET_NAMES.WEDDING, HEADERS.WEDDING, COLORS.WEDDING, flattenObjectToKvRows(safe.wedding, now), kvWidths);
  }
  const agendaList = Array.isArray(safe.agenda) ? safe.agenda : [];
  writeSheetTable(
    SHEET_NAMES.AGENDA,
    HEADERS.AGENDA,
    COLORS.AGENDA,
    agendaList.map(function(a, i) {
      return [
        a.id !== undefined ? a.id : i + 1,
        a.time || '',
        a.period || 'morning',
        a.title_kh || '',
        a.title_en || '',
        a.desc_kh || '',
        a.desc_en || '',
        a.location_kh || '',
        a.location_en || '',
        a.icon || ''
      ];
    }),
    [65, 100, 95, 220, 220, 240, 240, 180, 180, 110]
  );
  const galleryList = Array.isArray(safe.gallery) ? safe.gallery : [];
  writeSheetTable(
    SHEET_NAMES.GALLERY,
    HEADERS.GALLERY,
    COLORS.GALLERY,
    galleryList.map(function(g, i) {
      return [
        g.id !== undefined ? g.id : i + 1,
        g.url || '',
        g.caption_kh || '',
        g.caption_en || ''
      ];
    }),
    [140, 420, 220, 220]
  );
  if (safe.dress_code && typeof safe.dress_code === 'object') {
    const dcMeta = {};
    Object.keys(safe.dress_code).forEach(function(k) {
      if (k !== 'colors') dcMeta[k] = safe.dress_code[k];
    });
    writeSheetTable(SHEET_NAMES.DRESS_CODE, HEADERS.DRESS_CODE, COLORS.DRESS_CODE, flattenObjectToKvRows(dcMeta, now), kvWidths);
    const colorsList = Array.isArray(safe.dress_code.colors) ? safe.dress_code.colors : [];
    writeSheetTable(
      SHEET_NAMES.DRESS_CODE_COLORS,
      HEADERS.DRESS_CODE_COLORS,
      COLORS.DRESS_CODE_COLORS,
      colorsList.map(function(c) { return [c.name_kh || '', c.name_en || '', c.hex || '']; }),
      [180, 180, 120]
    );
  }
  if (safe.digital_gift && typeof safe.digital_gift === 'object') {
    writeSheetTable(SHEET_NAMES.DIGITAL_GIFT, HEADERS.DIGITAL_GIFT, COLORS.DIGITAL_GIFT, flattenObjectToKvRows(safe.digital_gift, now), kvWidths);
  }
  if (safe.telegram && typeof safe.telegram === 'object') {
    writeSheetTable(SHEET_NAMES.TELEGRAM, HEADERS.TELEGRAM, COLORS.TELEGRAM, flattenObjectToKvRows(safe.telegram, now), kvWidths);
  }
  if (safe.googleSheets && typeof safe.googleSheets === 'object') {
    writeSheetTable(SHEET_NAMES.GOOGLE_SHEETS, HEADERS.GOOGLE_SHEETS, COLORS.GOOGLE_SHEETS, flattenObjectToKvRows(safe.googleSheets, now), kvWidths);
  }
}

// ---------- USERS HELPERS ----------
function rowToUser(row) {
  return {
    id: String(row[0] || ''),
    username: String(row[1] || ''),
    displayName: String(row[2] || ''),
    role: String(row[3] || 'admin'),
    passwordHash: String(row[4] || ''),
    salt: String(row[5] || ''),
    createdAt: String(row[6] || ''),
    lastLogin: String(row[7] || '')
  };
}

function userToRow(u) {
  return [
    u.id || ('usr_' + Date.now()),
    u.username || '',
    u.displayName || '',
    u.role || 'admin',
    u.passwordHash || '',
    u.salt || '',
    u.createdAt || new Date().toISOString(),
    u.lastLogin || ''
  ];
}

function getAllUsers() {
  const sheet = getOrCreateSheet(SHEET_NAMES.USERS, HEADERS.USERS, COLORS.USERS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.USERS.length).getValues();
  return values.map(rowToUser).filter(u => u.username || u.id);
}

function syncUsers(users) {
  const sheet = getOrCreateSheet(SHEET_NAMES.USERS, HEADERS.USERS, COLORS.USERS);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const colsToClear = Math.max(headers.length, sheet.getLastColumn(), 1);
    sheet.getRange(2, 1, lastRow - 1, colsToClear).clearContent().clearFormat();
  }
  if (Array.isArray(users) && users.length > 0) {
    const rows = users.map(userToRow);
    sheet.getRange(2, 1, rows.length, HEADERS.USERS.length).setValues(rows);
  }
}

// ---------- JSON HELPER ----------
function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ================= GET HANDLER =================
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'ping';
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. Ping / Test Connection
  if (action === 'ping') {
    return jsonOutput({
      success: true,
      message: 'Google Sheet connected successfully!',
      sheetTitle: ss.getName(),
      tabs: [
        SHEET_NAMES.GUESTS,
        SHEET_NAMES.WISHES,
        SHEET_NAMES.USERS,
        SHEET_NAMES.THEME,
        SHEET_NAMES.WEDDING,
        SHEET_NAMES.AGENDA,
        SHEET_NAMES.GALLERY,
        SHEET_NAMES.DRESS_CODE,
        SHEET_NAMES.DRESS_CODE_COLORS,
        SHEET_NAMES.DIGITAL_GIFT,
        SHEET_NAMES.TELEGRAM,
        SHEET_NAMES.GOOGLE_SHEETS
      ],
      counts: {
        guests: getAllGuests().length,
        wishes: getAllWishes().length,
        hasSettings: Boolean(getWeddingSettings()),
        users: getAllUsers().length
      }
    });
  }

  // 2. Get ALL Data
  if (action === 'getAll') {
    return jsonOutput({
      success: true,
      guests: getAllGuests(),
      wishes: getAllWishes(),
      wedding: getWeddingSettings(),
      users: getAllUsers()
    });
  }

  // 3. Get Guests
  if (action === 'getGuests') {
    const guests = getAllGuests();
    return jsonOutput({ success: true, total: guests.length, guests });
  }

  // 4. Get Wishes
  if (action === 'getWishes') {
    const wishes = getAllWishes();
    return jsonOutput({ success: true, total: wishes.length, wishes });
  }

  // 4B. Get Guest Responses
  if (action === 'getResponses') {
    const responses = getAllResponses();
    return jsonOutput({ success: true, total: responses.length, responses });
  }

  // 4C. Get Personal Telegram Accounts
  if (action === 'getTelegramAccounts') {
    const result = getAllTelegramAccounts();
    return jsonOutput({ success: true, total: result.accounts.length, accounts: result.accounts, activeAccountId: result.activeAccountId });
  }

  // 5. Get Wedding Settings
  if (action === 'getWedding') {
    return jsonOutput({ success: true, wedding: getWeddingSettings() });
  }

  // 6. Get Users
  if (action === 'getUsers') {
    const users = getAllUsers();
    return jsonOutput({ success: true, total: users.length, users });
  }

  // 7. PERSONAL TELEGRAM ACCOUNTS (Dedicated Tab)
  if (action === 'saveTelegramAccounts' && Array.isArray(data.accounts)) {
    saveAllTelegramAccounts(data.accounts, data.activeAccountId || '');
    return jsonOutput({ success: true, count: data.accounts.length });
  }

  return jsonOutput({ success: false, error: 'Unknown action: ' + action });
}

function getAllTelegramAccounts() {
  const sheet = getOrCreateSheet(SHEET_NAMES.TELEGRAM_ACCOUNTS, HEADERS.TELEGRAM_ACCOUNTS, COLORS.TELEGRAM_ACCOUNTS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { accounts: [], activeAccountId: '' };
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.TELEGRAM_ACCOUNTS.length).getValues();
  let activeAccountId = '';
  const accounts = values.filter(r => r[0] || r[4]).map(r => {
    const id = String(r[0] || '');
    const isActive = String(r[8] || '').toLowerCase() === 'true' || r[8] === true;
    if (isActive && !activeAccountId) activeAccountId = id;
    return {
      id,
      label: String(r[1] || ''),
      apiId: Number(r[2]) || 0,
      apiHash: String(r[3] || ''),
      phone: String(r[4] || ''),
      username: String(r[5] || ''),
      firstName: String(r[6] || ''),
      stringSession: String(r[7] || ''),
      ownerUserId: String(r[10] || '')
    };
  });
  return { accounts, activeAccountId };
}

function saveAllTelegramAccounts(accounts, activeAccountId) {
  const sheet = getOrCreateSheet(SHEET_NAMES.TELEGRAM_ACCOUNTS, HEADERS.TELEGRAM_ACCOUNTS, COLORS.TELEGRAM_ACCOUNTS);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, HEADERS.TELEGRAM_ACCOUNTS.length).clearContent();
  }
  const now = new Date().toISOString();
  if (Array.isArray(accounts) && accounts.length > 0) {
    const rows = accounts.map(a => [
      a.id || ('acc-' + Date.now()),
      a.label || '',
      Number(a.apiId) || '',
      a.apiHash || '',
      a.phone || '',
      a.username || '',
      a.firstName || '',
      a.stringSession || '',
      String(a.id === activeAccountId),
      now,
      a.ownerUserId || ''
    ]);
    sheet.getRange(2, 1, rows.length, HEADERS.TELEGRAM_ACCOUNTS.length).setValues(rows);
  }
}

// ================= POST HANDLER =================
function doPost(e) {
  let data = {};
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return jsonOutput({ success: false, error: 'Invalid JSON' });
  }

  const action = data.action || '';

  // 1. SYNC ALL
  if (action === 'syncAll') {
    if (Array.isArray(data.guests)) syncGuests(data.guests);
    if (Array.isArray(data.wishes)) syncWishes(data.wishes);
    if (data.wedding) saveWeddingSettings(data.wedding);
    if (Array.isArray(data.users)) syncUsers(data.users);
    return jsonOutput({ success: true, message: 'All data synchronized successfully' });
  }

  // 2. GUESTS
  if (action === 'syncGuests' && Array.isArray(data.guests)) {
    syncGuests(data.guests);
    return jsonOutput({ success: true, count: data.guests.length });
  }
  if (action === 'addGuest' && data.guest) {
    const sheet = getOrCreateSheet(SHEET_NAMES.GUESTS, HEADERS.GUESTS, COLORS.GUESTS);
    sheet.appendRow(guestToRow(data.guest));
    return jsonOutput({ success: true, guest: data.guest });
  }
  if (action === 'updateGuest' && data.guest) {
    const target = data.guest;
    const sheet = getOrCreateSheet(SHEET_NAMES.GUESTS, HEADERS.GUESTS, COLORS.GUESTS);
    const lastRow = sheet.getLastRow();
    let foundRow = -1;
    if (lastRow > 1) {
      const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.GUESTS.length).getValues();
      for (let i = 0; i < values.length; i++) {
        const rowId = String(values[i][0]);
        const rowSlug = String(values[i][3]);
        if ((target.id && rowId === target.id) || (target.slug && rowSlug === target.slug)) {
          foundRow = i + 2;
          break;
        }
      }
    }
    if (foundRow !== -1) {
      sheet.getRange(foundRow, 1, 1, HEADERS.GUESTS.length).setValues([guestToRow(target)]);
    } else {
      sheet.appendRow(guestToRow(target));
    }
    return jsonOutput({ success: true, updated: true });
  }
  if (action === 'deleteGuest' && data.id) {
    const sheet = getOrCreateSheet(SHEET_NAMES.GUESTS, HEADERS.GUESTS, COLORS.GUESTS);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === String(data.id)) {
          sheet.deleteRow(i + 2);
          return jsonOutput({ success: true, deleted: true });
        }
      }
    }
    return jsonOutput({ success: false, error: 'Guest not found' });
  }

  // 3. WISHES
  if (action === 'syncWishes' && Array.isArray(data.wishes)) {
    syncWishes(data.wishes);
    return jsonOutput({ success: true, count: data.wishes.length });
  }
  if (action === 'addWish' && data.wish) {
    const sheet = getOrCreateSheet(SHEET_NAMES.WISHES, HEADERS.WISHES, COLORS.WISHES);
    sheet.appendRow(wishToRow(data.wish));
    return jsonOutput({ success: true, wish: data.wish });
  }
  if (action === 'deleteWish' && data.id) {
    const sheet = getOrCreateSheet(SHEET_NAMES.WISHES, HEADERS.WISHES, COLORS.WISHES);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === String(data.id)) {
          sheet.deleteRow(i + 2);
          return jsonOutput({ success: true, deleted: true });
        }
      }
    }
    return jsonOutput({ success: false, error: 'Wish not found' });
  }

  // 4. WEDDING SETTINGS
  if (action === 'saveWedding' && data.wedding) {
    saveWeddingSettings(data.wedding);
    return jsonOutput({ success: true, saved: true });
  }

  // 5. USERS
  if (action === 'saveUsers' && Array.isArray(data.users)) {
    syncUsers(data.users);
    return jsonOutput({ success: true, saved: true });
  }

  // 6. GUEST RESPONSES (Dedicated Tab)
  if (action === 'upsertResponse' && data.response) {
    const r = data.response;
    const sheet = getOrCreateSheet(SHEET_NAMES.GUEST_RESPONSES, HEADERS.GUEST_RESPONSES, COLORS.GUEST_RESPONSES);
    const lastRow = sheet.getLastRow();
    let foundRow = -1;
    if (lastRow > 1) {
      const vals = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
      for (let i = 0; i < vals.length; i++) {
        const rowId = String(vals[i][0] || '');
        const rowGuestId = String(vals[i][1] || '');
        const rowName = String(vals[i][2] || '').toLowerCase();
        if ((r.guestId && rowGuestId === String(r.guestId)) || (r.id && rowId === String(r.id)) || (r.name && rowName === String(r.name).toLowerCase())) {
          foundRow = i + 2;
          break;
        }
      }
    }
    const rowData = responseToRow(r);
    if (foundRow > 0) {
      sheet.getRange(foundRow, 1, 1, rowData.length).setValues([rowData]);
    } else {
      sheet.appendRow(rowData);
    }
    return jsonOutput({ success: true, response: r });
  }
  if (action === 'deleteResponse' && data.id) {
    const sheet = getOrCreateSheet(SHEET_NAMES.GUEST_RESPONSES, HEADERS.GUEST_RESPONSES, COLORS.GUEST_RESPONSES);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const vals = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
      for (let i = 0; i < vals.length; i++) {
        if (String(vals[i][0]) === String(data.id) || String(vals[i][1]) === String(data.id)) {
          sheet.deleteRow(i + 2);
          return jsonOutput({ success: true, deleted: true });
        }
      }
    }
    return jsonOutput({ success: true, deleted: false });
  }

  // 7. PERSONAL TELEGRAM ACCOUNTS (Dedicated Tab)
  if (action === 'saveTelegramAccounts' && Array.isArray(data.accounts)) {
    saveAllTelegramAccounts(data.accounts, data.activeAccountId || '');
    return jsonOutput({ success: true, count: data.accounts.length });
  }

  return jsonOutput({ success: false, error: 'Unknown action: ' + action });
}

function getAllTelegramAccounts() {
  const sheet = getOrCreateSheet(SHEET_NAMES.TELEGRAM_ACCOUNTS, HEADERS.TELEGRAM_ACCOUNTS, COLORS.TELEGRAM_ACCOUNTS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { accounts: [], activeAccountId: '' };
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.TELEGRAM_ACCOUNTS.length).getValues();
  let activeAccountId = '';
  const accounts = values.filter(r => r[0] || r[4]).map(r => {
    const id = String(r[0] || '');
    const isActive = String(r[8] || '').toLowerCase() === 'true' || r[8] === true;
    if (isActive && !activeAccountId) activeAccountId = id;
    return {
      id,
      label: String(r[1] || ''),
      apiId: Number(r[2]) || 0,
      apiHash: String(r[3] || ''),
      phone: String(r[4] || ''),
      username: String(r[5] || ''),
      firstName: String(r[6] || ''),
      stringSession: String(r[7] || ''),
      ownerUserId: String(r[10] || '')
    };
  });
  return { accounts, activeAccountId };
}

function saveAllTelegramAccounts(accounts, activeAccountId) {
  const sheet = getOrCreateSheet(SHEET_NAMES.TELEGRAM_ACCOUNTS, HEADERS.TELEGRAM_ACCOUNTS, COLORS.TELEGRAM_ACCOUNTS);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, HEADERS.TELEGRAM_ACCOUNTS.length).clearContent();
  }
  const now = new Date().toISOString();
  if (Array.isArray(accounts) && accounts.length > 0) {
    const rows = accounts.map(a => [
      a.id || ('acc-' + Date.now()),
      a.label || '',
      Number(a.apiId) || '',
      a.apiHash || '',
      a.phone || '',
      a.username || '',
      a.firstName || '',
      a.stringSession || '',
      String(a.id === activeAccountId),
      now,
      a.ownerUserId || ''
    ]);
    sheet.getRange(2, 1, rows.length, HEADERS.TELEGRAM_ACCOUNTS.length).setValues(rows);
  }
}

function responseToRow(r) {
  const statusLabels = {
    confirmed: 'ចូលរួម',
    phnom_penh: 'កាត់ចំណងដៃនៅភ្នំពេញ',
    declined: 'មិនបានចូលរួម'
  };
  return [
    r.id || ('r-' + Date.now()),
    r.guestId || '',
    r.name || '',
    r.name_en || '',
    r.side === 'bride' ? 'bride' : 'groom',
    r.status || 'confirmed',
    statusLabels[r.status] || r.status || '',
    r.status === 'declined' ? 0 : (Number(r.attendees) || 1),
    r.respondedAt || new Date().toISOString()
  ];
}

function getAllResponses() {
  const sheet = getOrCreateSheet(SHEET_NAMES.GUEST_RESPONSES, HEADERS.GUEST_RESPONSES, COLORS.GUEST_RESPONSES);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.GUEST_RESPONSES.length).getValues();
  return values.filter(r => r[2]).map(r => ({
    id: String(r[0] || ''),
    guestId: String(r[1] || ''),
    name: String(r[2] || ''),
    name_en: String(r[3] || ''),
    side: String(r[4] || 'groom'),
    status: String(r[5] || 'confirmed'),
    attendees: Number(r[7]) || 0,
    respondedAt: r[8] ? String(r[8]) : ''
  }));
}
`;

module.exports = {
  getConfig,
  saveConfig,
  isConfigured,
  testConnection,
  fetchAllFromSheet,
  fetchGuestsFromSheet,
  fetchResponsesFromSheet,
  fetchTelegramAccountsFromSheet,
  fetchWishesFromSheet,
  fetchWeddingFromSheet,
  syncAllToSheet,
  saveGuestsToSheet,
  addGuest,
  updateGuest,
  deleteGuest,
  upsertResponse,
  deleteResponse,
  saveTelegramAccountsToSheet,
  syncAllGuestsToSheet,
  saveWishesToSheet,
  addWish,
  deleteWish,
  saveWeddingToSheet,
  saveUsersToSheet,
  SETTINGS_HEADERS,
  flattenSettings,
  unflattenSettings,
  buildSettingSheets,
  parseSettingSheets,
  APPS_SCRIPT_TEMPLATE
};
