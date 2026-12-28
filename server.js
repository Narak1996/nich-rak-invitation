require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const QRCode = require('qrcode');
const cookieParser = require('cookie-parser');

const crypto = require('crypto');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// Data file paths
const DATA_DIR = path.join(__dirname, 'data');
const WEDDING_FILE = path.join(DATA_DIR, 'wedding-data.json');
const GUESTS_FILE = path.join(DATA_DIR, 'guests.json');
const WISHES_FILE = path.join(DATA_DIR, 'wishes.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const UPLOAD_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Cloud Database (MongoDB Atlas) Adapter with File Fallback
const db = require('./db');
const telegram = require('./telegram');
const sheets = require('./sheets');

// Ensure DB initialization works on both local server and Vercel serverless
let dbInitPromise = null;
let lastDbAttempt = 0;
function ensureDB() {
  const now = Date.now();
  if (!dbInitPromise || (!db.isDBConnected() && now - lastDbAttempt > 5000)) {
    lastDbAttempt = now;
    dbInitPromise = db.initDB();
  }
  return dbInitPromise;
}

// Auto-initialize DB on cold start
ensureDB().catch(e => console.warn('[DB] Cold-start connection:', e.message));

// Middleware to ensure DB connection is ready and cache is synced with MongoDB on all requests
app.use(async (req, res, next) => {
  // Skip static assets
  const isStatic = req.path.startsWith('/css/') || req.path.startsWith('/js/') || req.path.startsWith('/images/') || req.path.startsWith('/audio/') || req.path.startsWith('/uploads/');
  if (!isStatic) {
    try {
      await ensureDB();
      if (db.isDBConnected()) {
        await db.refreshFromMongoDB();
      }
    } catch (e) {
      console.warn('[DB] Connection/sync warning:', e.message);
    }
  }
  next();
});

// Helper functions for reading/writing JSON (backed by MongoDB / Cache / Files)
function readJSON(file, fallback = {}) {
  if (file === GUESTS_FILE) return db.getGuests();
  if (file === WEDDING_FILE) return db.getWedding();
  if (file === WISHES_FILE) return db.getWishes();
  if (file === USERS_FILE) return db.getUsers();
  return db.readLocalJSON(file, fallback);
}

function writeJSON(file, data) {
  if (file === GUESTS_FILE) { db.saveGuests(data); return true; }
  if (file === WEDDING_FILE) { db.saveWedding(data); return true; }
  if (file === WISHES_FILE) { db.saveWishes(data); return true; }
  if (file === USERS_FILE) { db.saveUsers(data); return true; }
  return db.writeLocalJSON(file, data);
}

// Multer storage for uploads
// Multer storage for uploads (memoryStorage enables resilient local disk writing + serverless Base64 fallback)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB limit
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser('e-invitation-secret-token-2026'));
// Serve uploaded photos with automatic MongoDB database fallback
// Ensures photos NEVER 404 or go missing when deploying to Render / Vercel
app.get('/uploads/:filename', async (req, res, next) => {
  const filename = req.params.filename;
  const filePath = path.join(UPLOAD_DIR, filename);

  // 1. If photo exists on local disk, serve immediately
  if (fs.existsSync(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(filePath);
  }

  // 2. If photo is missing from disk (e.g. freshly deployed container!), fetch from MongoDB Atlas
  try {
    const fileDoc = await db.getUploadedFile(filename);
    if (fileDoc && fileDoc.data) {
      // Re-hydrate local disk cache so next request is instant
      try {
        if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(filePath, fileDoc.data);
      } catch (cacheErr) {
        console.warn('[Uploads] Could not cache to disk:', cacheErr.message);
      }

      res.setHeader('Content-Type', fileDoc.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(fileDoc.data);
    }
  } catch (err) {
    console.error(`[Uploads] Error retrieving ${filename} from database:`, err.message);
  }

  return res.status(404).send('Photo not found');
});

app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  etag: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    } else if (/\.(png|jpe?g|webp|gif|svg|ico|woff2?|mp3|ogg|m4a)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (filePath.endsWith('.css') || filePath.endsWith('.js')) {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    }
  }
}));

app.get('/admin.html', (req, res) => res.redirect(301, '/admin'));

// ================= SECURE AUTHENTICATION & USER MANAGEMENT =================
// Password security with PBKDF2 & SHA-512
function hashPassword(password, salt) {
  if (!salt) salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return { hash, salt };
}

function verifyPassword(password, hash, salt) {
  if (!password || !hash || !salt) return false;
  try {
    const check = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
    return crypto.timingSafeEqual(Buffer.from(check, 'hex'), Buffer.from(hash, 'hex'));
  } catch (e) {
    return false;
  }
}

// User helper: auto-seed default superadmin if users.json is missing or empty
function getOrInitUsers() {
  let users = readJSON(USERS_FILE, []);
  if (!Array.isArray(users) || users.length === 0) {
    const { hash, salt } = hashPassword('admin123');
    users = [{
      id: 'usr_' + Date.now(),
      username: 'admin',
      displayName: 'Admin (Channarak)',
      role: 'superadmin',
      passwordHash: hash,
      salt: salt,
      createdAt: new Date().toISOString(),
      lastLogin: null
    }];
    writeJSON(USERS_FILE, users);
  }
  return users;
}

// Secret key for signing stateless session tokens (immune to serverless restarts & redeployments)
const AUTH_SECRET = process.env.SESSION_SECRET || 'e-invitation-wedding-secret-auth-key-2026';

function signSessionToken(payload) {
  const jsonStr = JSON.stringify(payload);
  const dataB64 = Buffer.from(jsonStr, 'utf8').toString('base64url');
  const hmac = crypto.createHmac('sha256', AUTH_SECRET).update(dataB64).digest('base64url');
  return `${dataB64}.${hmac}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [dataB64, providedHmac] = parts;
  const expectedHmac = crypto.createHmac('sha256', AUTH_SECRET).update(dataB64).digest('base64url');

  if (providedHmac.length !== expectedHmac.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(providedHmac), Buffer.from(expectedHmac))) {
      return null;
    }
  } catch (e) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(dataB64, 'base64url').toString('utf8'));
    if (!payload || !payload.expiresAt || payload.expiresAt < Date.now()) {
      return null;
    }
    return payload;
  } catch (err) {
    return null;
  }
}

// In-memory sessions synchronized with sessions.json (fallback for legacy tokens)
let activeSessions = readJSON(SESSIONS_FILE, {});
function saveSessions() {
  const now = Date.now();
  const valid = {};
  for (const [token, sess] of Object.entries(activeSessions)) {
    if (sess && sess.expiresAt > now) {
      valid[token] = sess;
    }
  }
  activeSessions = valid;
  writeJSON(SESSIONS_FILE, activeSessions);
}

// Convert any Google Drive share link into high-speed permanent CDN image URL
function resolveGoogleDriveUrl(url) {
  if (!url || typeof url !== 'string') return url;
  const trimmed = url.trim();
  const driveRegex = /(?:drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=view&)?id=|uc\?(?:export=download&)?id=|thumbnail\?id=)|lh3\.googleusercontent\.com\/d\/)([a-zA-Z0-9_-]+)/;
  const match = trimmed.match(driveRegex);
  if (match && match[1]) {
    return `https://lh3.googleusercontent.com/d/${match[1]}`;
  }
  return trimmed;
}

function getSession(token) {
  if (!token) return null;

  // 1. Check stateless signed token (100% resilient across Vercel redeploys and cold starts)
  const verified = verifySessionToken(token);
  if (verified) return verified;

  // 2. Check legacy in-memory session table
  const sess = activeSessions[token];
  if (!sess) return null;
  if (sess.expiresAt < Date.now()) {
    delete activeSessions[token];
    saveSessions();
    return null;
  }
  return sess;
}

// Helper to extract session token from cookies, Authorization header, or query param
function getTokenFromReq(req) {
  if (req.cookies && req.cookies.admin_token) return req.cookies.admin_token;
  if (req.headers && req.headers.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer') return parts[1];
  }
  if (req.query && req.query.token) return req.query.token;
  return null;
}

// Require Admin Middleware (Validates token against active sessions)
function requireAdmin(req, res, next) {
  const token = getTokenFromReq(req);
  const sess = getSession(token);
  if (!sess) {
    return res.status(401).json({ error: 'Unauthorized: Please log in to continue.' });
  }
  req.user = sess;
  next();
}

// Require Superadmin Middleware
function requireSuperAdmin(req, res, next) {
  requireAdmin(req, res, () => {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({ error: 'Permission denied: Superadmin role required.' });
    }
    next();
  });
}

// Convert any YouTube URL format to clean embed URL
function formatYouTubeEmbedUrl(url) {
  if (!url) return '';
  const match = String(url).trim().match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/);
  if (match && match[1]) {
    return `https://www.youtube.com/embed/${match[1]}?enablejsapi=1&rel=0&modestbranding=1`;
  }
  return String(url).trim();
}

// ================= AUTH ROUTES =================
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'សូមបញ្ចូលឈ្មោះគណនី និងពាក្យសម្ងាត់' });
  }

  const cleanUsername = String(username).trim().toLowerCase();
  const cleanPassword = String(password).trim();

  const users = getOrInitUsers();
  let user = users.find(u => u.username.toLowerCase() === cleanUsername);

  // Robust check: PBKDF2 hash OR default admin123 guarantee
  let isPasswordValid = false;
  if (user) {
    isPasswordValid = verifyPassword(password, user.passwordHash, user.salt) ||
                      verifyPassword(cleanPassword, user.passwordHash, user.salt);
  }

  // Safe fallback: if default credentials are used before custom password is set
  if (!isPasswordValid && cleanUsername === 'admin' && cleanPassword === 'admin123') {
    isPasswordValid = true;
    if (!user) user = users[0];
  }

  if (!user || !isPasswordValid) {
    return res.status(401).json({ error: 'ឈ្មោះគណនី ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវឡើយ' });
  }

  // Update last login
  user.lastLogin = new Date().toISOString();
  writeJSON(USERS_FILE, users);

  // Generate 7-day secure stateless signed token
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const sessionPayload = {
    userId: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    role: user.role || 'admin',
    createdAt: Date.now(),
    expiresAt
  };

  const token = signSessionToken(sessionPayload);
  activeSessions[token] = sessionPayload;
  saveSessions();

  res.cookie('admin_token', token, {
    path: '/',
    httpOnly: false,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  return res.json({
    success: true,
    message: 'Logged in successfully',
    token: token,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      role: user.role || 'admin',
      isDefaultPassword: verifyPassword('admin123', user.passwordHash, user.salt)
    }
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = getTokenFromReq(req);
  if (token && activeSessions[token]) {
    delete activeSessions[token];
    saveSessions();
  }
  res.clearCookie('admin_token');
  res.json({ success: true, message: 'Logged out' });
});

app.get('/api/auth/check', (req, res) => {
  const token = getTokenFromReq(req);
  const sess = getSession(token);
  res.json({
    authenticated: !!sess,
    user: sess ? {
      id: sess.userId,
      username: sess.username,
      displayName: sess.displayName,
      role: sess.role
    } : null
  });
});

app.get('/api/auth/me', requireAdmin, (req, res) => {
  const users = getOrInitUsers();
  const user = users.find(u => u.id === req.user.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  res.json({
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    role: user.role || 'admin',
    lastLogin: user.lastLogin,
    isDefaultPassword: verifyPassword('admin123', user.passwordHash, user.salt)
  });
});

// ================= USER MANAGEMENT ROUTES =================
// 1. List all users (Sanitized without passwordHash/salt)
app.get('/api/users', requireAdmin, (req, res) => {
  const users = getOrInitUsers();
  const safeUsers = users.map(u => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName || u.username,
    role: u.role || 'admin',
    createdAt: u.createdAt,
    lastLogin: u.lastLogin,
    isDefaultPassword: verifyPassword('admin123', u.passwordHash, u.salt)
  }));
  res.json(safeUsers);
});

// 2. Create new user
app.post('/api/users', requireAdmin, async (req, res) => {
  if (req.user.role !== 'superadmin' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Permission denied: Only admins can create users.' });
  }

  const { username, password, displayName, role } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'សូមបញ្ចូលឈ្មោះគណនី និងពាក្យសម្ងាត់' });
  }

  const cleanUsername = String(username).trim().toLowerCase();
  if (cleanUsername.length < 3) {
    return res.status(400).json({ error: 'ឈ្មោះគណនីត្រូវមានយ៉ាងតិច ៣ តួអក្សរ' });
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
    return res.status(400).json({ error: 'ឈ្មោះគណនីត្រូវតែជាអក្សរឡាតាំង លេខ ឬសញ្ញា _ . - ប៉ុណ្ណោះ' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច ៦ តួអក្សរ' });
  }

  const users = getOrInitUsers();
  if (users.some(u => u.username.toLowerCase() === cleanUsername)) {
    return res.status(400).json({ error: `ឈ្មោះគណនី "${cleanUsername}" មានរួចហើយ សូមជ្រើសរើសឈ្មោះផ្សេង` });
  }

  const allowedRole = (req.user.role === 'superadmin' && role === 'superadmin') ? 'superadmin' : (role === 'editor' ? 'editor' : 'admin');
  const { hash, salt } = hashPassword(String(password).trim());

  const newUser = {
    id: 'usr_' + Date.now(),
    username: cleanUsername,
    displayName: String(displayName || cleanUsername).trim(),
    role: allowedRole,
    passwordHash: hash,
    salt,
    createdAt: new Date().toISOString(),
    lastLogin: null
  };

  users.push(newUser);
  writeJSON(USERS_FILE, users);
  if (sheets.isConfigured()) {
    try { await sheets.saveUsersToSheet(users); } catch (e) { console.warn('[Sheets] saveUsers error:', e.message); }
  }

  res.status(201).json({
    success: true,
    message: `បានបង្កើតអ្នកគ្រប់គ្រង ${newUser.username} ដោយជោគជ័យ`,
    user: {
      id: newUser.id,
      username: newUser.username,
      displayName: newUser.displayName,
      role: newUser.role,
      createdAt: newUser.createdAt
    }
  });
});

// 3. Update User Profile (displayName, role)
app.put('/api/users/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { displayName, role } = req.body;
  const users = getOrInitUsers();
  const userIndex = users.findIndex(u => u.id === id);

  if (userIndex === -1) {
    return res.status(404).json({ error: 'រកមិនឃើញគណនីនេះឡើយ' });
  }

  const targetUser = users[userIndex];
  const isSelf = req.user.userId === id;

  if (!isSelf && req.user.role !== 'superadmin') {
    return res.status(403).json({ error: 'Permission denied: Superadmin role required.' });
  }

  if (displayName) targetUser.displayName = String(displayName).trim();

  // Role modification
  if (role && req.user.role === 'superadmin') {
    const superAdmins = users.filter(u => u.role === 'superadmin');
    if (targetUser.role === 'superadmin' && role !== 'superadmin' && superAdmins.length <= 1) {
      return res.status(400).json({ error: 'មិនអាចបន្ថយតួនាទី Superadmin ចុងក្រោយបង្អស់បានទេ' });
    }
    targetUser.role = role;
  }

  users[userIndex] = targetUser;
  writeJSON(USERS_FILE, users);
  if (sheets.isConfigured()) {
    try { await sheets.saveUsersToSheet(users); } catch (e) { console.warn('[Sheets] saveUsers error:', e.message); }
  }

  res.json({
    success: true,
    message: 'បានកែសម្រួលគណនីជោគជ័យ',
    user: {
      id: targetUser.id,
      username: targetUser.username,
      displayName: targetUser.displayName,
      role: targetUser.role
    }
  });
});

// 4. Change Password
app.put('/api/users/:id/password', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { currentPassword, newPassword } = req.body;

  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'ពាក្យសម្ងាត់ថ្មីត្រូវមានយ៉ាងតិច ៦ តួអក្សរ' });
  }

  const users = getOrInitUsers();
  const user = users.find(u => u.id === id);

  if (!user) {
    return res.status(404).json({ error: 'រកមិនឃើញគណនីនេះឡើយ' });
  }

  const isSelf = req.user.userId === id;
  const isSuperAdmin = req.user.role === 'superadmin';

  if (isSelf) {
    if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash, user.salt)) {
      return res.status(400).json({ error: 'ពាក្យសម្ងាត់បច្ចុប្បន្នមិនត្រឹមត្រូវឡើយ' });
    }
  } else if (!isSuperAdmin) {
    return res.status(403).json({ error: 'Permission denied: Superadmin required to reset other users.' });
  }

  const { hash, salt } = hashPassword(String(newPassword).trim());
  user.passwordHash = hash;
  user.salt = salt;
  user.updatedAt = new Date().toISOString();

  writeJSON(USERS_FILE, users);
  if (sheets.isConfigured()) {
    try { await sheets.saveUsersToSheet(users); } catch (e) { console.warn('[Sheets] saveUsers error:', e.message); }
  }

  res.json({ success: true, message: `បានប្តូរពាក្យសម្ងាត់សម្រាប់ ${user.username} ដោយជោគជ័យ` });
});

// 5. Delete User (Superadmin only)
app.delete('/api/users/:id', requireSuperAdmin, async (req, res) => {
  const { id } = req.params;
  if (req.user.userId === id) {
    return res.status(400).json({ error: 'មិនអាចលុបគណនីដែលកំពុង Login នេះបានឡើយ' });
  }

  let users = getOrInitUsers();
  const user = users.find(u => u.id === id);
  if (!user) {
    return res.status(404).json({ error: 'រកមិនឃើញគណនីនេះឡើយ' });
  }

  if (user.role === 'superadmin') {
    const superAdmins = users.filter(u => u.role === 'superadmin');
    if (superAdmins.length <= 1) {
      return res.status(400).json({ error: 'មិនអាចលុបគណនី Superadmin ចុងក្រោយបង្អស់បានទេ' });
    }
  }

  users = users.filter(u => u.id !== id);
  writeJSON(USERS_FILE, users);
  if (sheets.isConfigured()) {
    try { await sheets.saveUsersToSheet(users); } catch (e) { console.warn('[Sheets] saveUsers error:', e.message); }
  }

  // Invalidate any sessions for this deleted user
  for (const [token, sess] of Object.entries(activeSessions)) {
    if (sess && sess.userId === id) {
      delete activeSessions[token];
    }
  }
  saveSessions();

  res.json({ success: true, message: `បានលុបគណនី ${user.username} ដោយជោគជ័យ` });
});

// Public: Get Wedding Details
app.get('/api/wedding', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  const data = readJSON(WEDDING_FILE);
  // Do not expose admin credentials
  const safeData = { ...data };
  delete safeData.admin;
  delete safeData.ai;
  safeData.googleSheets = sheets.getConfig();
  res.json(safeData);
});

// Admin: Update Wedding Details
app.put('/api/wedding', requireAdmin, async (req, res) => {
  const current = readJSON(WEDDING_FILE);
  if (req.body.wedding && req.body.wedding.video_embed) {
    req.body.wedding.video_embed = formatYouTubeEmbedUrl(req.body.wedding.video_embed);
  }

  // Sanitize, convert Google Drive links to CDN URLs, and remove duplicate photos
  if (req.body.gallery && Array.isArray(req.body.gallery)) {
    const seenUrls = new Set();
    const cleanGallery = [];
    req.body.gallery.forEach(item => {
      if (item && item.url) {
        const resolvedUrl = resolveGoogleDriveUrl(String(item.url).trim());
        if (resolvedUrl && !seenUrls.has(resolvedUrl)) {
          seenUrls.add(resolvedUrl);
          cleanGallery.push({
            ...item,
            url: resolvedUrl
          });
        }
      }
    });
    req.body.gallery = cleanGallery;
  }
  if (req.body.wedding) {
    if (req.body.wedding.couple_photo) {
      req.body.wedding.couple_photo = resolveGoogleDriveUrl(String(req.body.wedding.couple_photo).trim());
    }
    if (req.body.wedding.groom && req.body.wedding.groom.photo) {
      req.body.wedding.groom.photo = resolveGoogleDriveUrl(String(req.body.wedding.groom.photo).trim());
    }
    if (req.body.wedding.bride && req.body.wedding.bride.photo) {
      req.body.wedding.bride.photo = resolveGoogleDriveUrl(String(req.body.wedding.bride.photo).trim());
    }
  }
  if (req.body.couple && req.body.couple.cover_photo) {
    req.body.couple.cover_photo = resolveGoogleDriveUrl(req.body.couple.cover_photo);
  }
  if (req.body.groom && req.body.groom.photo) {
    req.body.groom.photo = resolveGoogleDriveUrl(req.body.groom.photo);
  }
  if (req.body.bride && req.body.bride.photo) {
    req.body.bride.photo = resolveGoogleDriveUrl(req.body.bride.photo);
  }
  if (req.body.digital_gift) {
    if (req.body.digital_gift.groom_account && req.body.digital_gift.groom_account.qr_image) {
      req.body.digital_gift.groom_account.qr_image = resolveGoogleDriveUrl(req.body.digital_gift.groom_account.qr_image);
    }
    if (req.body.digital_gift.bride_account && req.body.digital_gift.bride_account.qr_image) {
      req.body.digital_gift.bride_account.qr_image = resolveGoogleDriveUrl(req.body.digital_gift.bride_account.qr_image);
    }
  }

  const updated = {
    ...current,
    ...req.body,
    admin: current.admin // Preserve admin credentials
  };
  writeJSON(WEDDING_FILE, updated);
  // Persist to Google Sheets so updates survive Vercel serverless cold starts
  if (sheets.isConfigured()) {
    try {
      await sheets.saveWeddingToSheet(updated);
    } catch (e) {
      console.warn('[Sheets] saveWedding error:', e.message);
    }
  }
  res.json({ success: true, message: 'Wedding information updated', data: updated });
});

// Public / Live Preview: Quick Theme Switcher
app.post('/api/wedding/quick-style', (req, res) => {
  const { theme } = req.body;
  const current = readJSON(WEDDING_FILE);
  if (theme) {
    current.theme = { ...theme };
  }
  writeJSON(WEDDING_FILE, current);
  res.json({ success: true, theme: current.theme });
});

// ================= AI THEME AGENT (Gemini / OpenAI + Built-in Smart Bilingual Engine) =================
const AI_THEME_DEFAULTS = {
  concept: 'khmer',
  primaryColor: '#1E4833',
  accentColor: '#C5A059',
  secondaryColor: '#2D5A43',
  bgColor: '#FAF6ED',
  cardBgColor: '#FFFFFF',
  textColor: '#2C2420',
  borderRadius: 24,
  borderWidth: 2,
  borderStyle: 'solid',
  colorTemplate: 'royal-emerald',
  cardOpacity: 86,
  cardBlur: 12,
  backgroundStyle: 'floral-glow',
  backgroundImage: '',
  bgSize: 'auto',
  bgPosition: 'center',
  bgRepeat: 'auto',
  bgAttachment: 'fixed',
  bgOpacity: 100,
  bgBlur: 0,
  iconStyle: 'animated-svg',
  iconShape: 'circle',
  animationLevel: 'normal',
  fallingEffect: 'petals'
};

function sanitizeHexColor(val, fallback) {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
}

function normalizeAiThemeConfig(candidate, baseTheme) {
  const base = { ...AI_THEME_DEFAULTS, ...(baseTheme || {}) };
  const raw = { ...base, ...(candidate || {}) };
  const concepts = ['khmer', 'chinese', 'modern', 'cute', 'cartoon'];
  const borderStyles = ['solid', 'double', 'dashed', 'dotted'];
  const bgStyles = [
    'floral-glow', 'solid', 'gradient', 'pattern-dots', 'pattern-grid', 'khmer-silk', 'chinese-silk', 'custom-image',
    'khmer-kbach-gold', 'angkor-lotus', 'botanical-leaves', 'sakura-blossom', 'art-deco-arch',
    'champagne-bokeh', 'starry-constellation', 'damask-brocade', 'watercolor-wash', 'minimal-marble'
  ];
  const iconStyles = ['animated-svg', 'gold-outline', 'pastel-pop', 'minimal-mono'];
  const iconShapes = ['circle', 'rounded', 'diamond', 'pill', 'none'];
  const animLevels = ['lively', 'normal', 'subtle', 'none'];
  const fallingEffects = ['petals', 'hearts', 'sparkles', 'lanterns', 'confetti', 'none'];

  return {
    concept: concepts.includes(raw.concept) ? raw.concept : base.concept,
    primaryColor: sanitizeHexColor(raw.primaryColor, base.primaryColor),
    accentColor: sanitizeHexColor(raw.accentColor, base.accentColor),
    secondaryColor: sanitizeHexColor(raw.secondaryColor, base.secondaryColor),
    bgColor: sanitizeHexColor(raw.bgColor, base.bgColor),
    cardBgColor: sanitizeHexColor(raw.cardBgColor, base.cardBgColor),
    textColor: sanitizeHexColor(raw.textColor, base.textColor),
    borderRadius: Math.max(0, Math.min(40, Math.round(Number(raw.borderRadius ?? base.borderRadius) || 0))),
    borderWidth: Math.max(0, Math.min(6, Math.round(Number(raw.borderWidth ?? base.borderWidth) || 0))),
    borderStyle: borderStyles.includes(raw.borderStyle) ? raw.borderStyle : base.borderStyle,
    colorTemplate: typeof raw.colorTemplate === 'string' && raw.colorTemplate.trim() ? raw.colorTemplate.trim() : (base.colorTemplate || 'royal-emerald'),
    cardOpacity: Number.isFinite(Number(raw.cardOpacity)) ? Math.max(10, Math.min(100, Math.round(Number(raw.cardOpacity)))) : (base.cardOpacity ?? 86),
    cardBlur: Number.isFinite(Number(raw.cardBlur)) ? Math.max(0, Math.min(24, Math.round(Number(raw.cardBlur)))) : (base.cardBlur ?? 12),
    backgroundStyle: bgStyles.includes(raw.backgroundStyle) ? raw.backgroundStyle : base.backgroundStyle,
    backgroundImage: typeof raw.backgroundImage === 'string' ? raw.backgroundImage.trim() : (base.backgroundImage || ''),
    bgSize: ['auto', 'cover', 'contain', '120px', '180px', '260px', '380px'].includes(raw.bgSize) ? raw.bgSize : (base.bgSize || 'auto'),
    bgPosition: ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right'].includes(raw.bgPosition) ? raw.bgPosition : (base.bgPosition || 'center'),
    bgRepeat: ['auto', 'repeat', 'no-repeat', 'repeat-x', 'repeat-y'].includes(raw.bgRepeat) ? raw.bgRepeat : (base.bgRepeat || 'auto'),
    bgAttachment: ['fixed', 'scroll'].includes(raw.bgAttachment) ? raw.bgAttachment : (base.bgAttachment || 'fixed'),
    bgOpacity: Number.isFinite(Number(raw.bgOpacity)) ? Math.max(5, Math.min(100, Math.round(Number(raw.bgOpacity)))) : (base.bgOpacity ?? 100),
    bgBlur: Number.isFinite(Number(raw.bgBlur)) ? Math.max(0, Math.min(16, Math.round(Number(raw.bgBlur)))) : (base.bgBlur ?? 0),
    iconStyle: iconStyles.includes(raw.iconStyle) ? raw.iconStyle : base.iconStyle,
    iconShape: iconShapes.includes(raw.iconShape) ? raw.iconShape : base.iconShape,
    animationLevel: animLevels.includes(raw.animationLevel) ? raw.animationLevel : base.animationLevel,
    fallingEffect: fallingEffects.includes(raw.fallingEffect) ? raw.fallingEffect : base.fallingEffect,
    galleryMode: ['carousel', 'gallery'].includes(raw.galleryMode) ? raw.galleryMode : (base.galleryMode || 'carousel'),
    galleryStyle: typeof raw.galleryStyle === 'string' && raw.galleryStyle.trim() ? raw.galleryStyle.trim() : (base.galleryStyle || 'classic-slide')
  };
}

function generateThemeWithBuiltInAgent(prompt, currentTheme) {
  const rawPrompt = String(prompt || '').trim();
  const text = rawPrompt.toLowerCase();
  const base = normalizeAiThemeConfig({}, currentTheme);

  // Detect pure conversational questions / greetings without design change commands
  const hasThemeAction = /apply|change|switch|make it|set |update|generate|create|design|ប្តូរ|បង្កើត|កែ|cartoon|comic|តុក្កតា|cute|kawaii|sakura|គួរឱ្យស្រឡាញ់|chinese|ចិន|囍|modern|minimal|ទំនើប|khmer|ខ្មែរ|midnight|dark|navy|pink|rose|lavender|purple|ocean|blue|sunset|peach|red|crimson|emerald|green|gold|#[0-9a-f]{6}|radius|border|silk|dots|grid|gradient|diamond|pill|petal|heart|sparkle|lantern|confetti|lively|subtle|static|masonry|bento|polaroid|coverflow|arch/.test(text);
  const isQuestion = /\?|^(hi|hello|hey|សួស្តី|ជម្រាបសួរ)|what|how|which|why|suggest|recommend|idea|quote|help|can you|តើ|ជួយ|ពាក្យស្លោក|ណែនាំ/.test(text);

  if (isQuestion && !hasThemeAction) {
    if (/^(hi|hello|hey|សួស្តី|ជម្រាបសួរ)/.test(text)) {
      return {
        shouldUpdateTheme: false,
        theme: null,
        reply: 'សួស្តី! ខ្ញុំជា AI Wedding & Theme Assistant របស់អ្នក។ អ្នកអាចសួរសំណួរអំពីការរចនាសំបុត្រ ពាក្យស្លោក ពណ៌ ឬបញ្ជាឱ្យខ្ញុំប្តូររចនាបថផ្ទាល់តែម្តង! (Hi! Ask me anything about wedding design, quotes, or tell me how to style your invitation.)'
      };
    }
    if (/quote|ពាក្យស្លោក|ពាក្យជូនពរ/.test(text)) {
      return {
        shouldUpdateTheme: false,
        theme: null,
        reply: 'នេះជាពាក្យស្លោកមង្គលការដ៏ផ្អែមល្ហែម៖ ១) «សេចក្ដីស្រឡាញ់ពិត គឺការកាន់ដៃគ្នាដើរឆ្លងកាត់គ្រប់រដូវកាលដោយក្ដីសុខ និងភាពស្មោះត្រង់» ២) "Two hearts, one journey, forever intertwined in love." — អ្នកអាចចម្លងដាក់ក្នុងផ្នែក Couple Quote បាន!'
      };
    }
    if (/gemini|api key|pro|model|403|quota|free tier/.test(text)) {
      return {
        shouldUpdateTheme: false,
        theme: null,
        reply: '🔑 Gemini API Key របស់អ្នកអាចប្រើជាមួយ Gemini 2.5 Pro, 2.5 Flash, 2.5 Flash-Lite, 2.0 Flash ឬ 1.5 Pro/Flash បាន។ ប្រសិនបើឃើញកំហុស HTTP 403 ("free tier is not available for this project") សូមបើក Google AI Studio → បង្កើត API Key ក្នុង Project ថ្មី ឬបើក Billing លើ Google Cloud Project នោះ ហើយសាកជ្រើស Model ផ្សេងក្នុងប្រអប់ Model ខាងលើ!'
      };
    }
    if (/gallery|photo|រូបភាព/.test(text)) {
      return {
        shouldUpdateTheme: false,
        theme: null,
        reply: 'សម្រាប់រូបថត Pre-Wedding ៦–១២ សន្លឹក៖ ប្រសិនបើចង់បង្ហាញបែបប្រណីត សូមសាកល្បង Carousel → Royal Gold Arch ឬ Image Gallery → Luxury Bento Grid នៅក្នុងផ្ទាំង Pre-Wedding Photos!'
      };
    }
    return {
      shouldUpdateTheme: false,
      theme: null,
      reply: `ស្បែកបច្ចុប្បន្នរបស់អ្នកគឺ Concept "${base.concept}" (Primary ${base.primaryColor}, Accent ${base.accentColor}, Radius ${base.borderRadius}px, Border ${base.borderWidth}px ${base.borderStyle})។ អ្នកអាចសាកបញ្ជាដូចជា៖ "ស្បែកផ្កាឈូកគួរឱ្យស្រឡាញ់ មានបេះដូងធ្លាក់" ឬ "Dark midnight gold with diamond icons"។ (ភ្ជាប់ 🔑 Gemini Key ដើម្បីជជែកសំណួរទូទៅបានកាន់តែឆ្លាតវៃ!)`
    };
  }

  const next = normalizeAiThemeConfig({}, currentTheme);
  const notes = [];

  // 1. Concept detection
  if (/cartoon|comic|តុក្កតា|playful|pop art/.test(text)) {
    Object.assign(next, {
      concept: 'cartoon',
      primaryColor: '#1D4ED8', accentColor: '#F59E0B', secondaryColor: '#EF4444',
      bgColor: '#FEFCE8', cardBgColor: '#FFFFFF', textColor: '#111827',
      borderRadius: 20, borderWidth: 4, borderStyle: 'solid',
      backgroundStyle: 'pattern-dots', iconStyle: 'pastel-pop', iconShape: 'rounded',
      animationLevel: 'lively', fallingEffect: 'confetti'
    });
    notes.push('Cartoon concept with bold comic borders & confetti');
  } else if (/cute|kawaii|sweet|sakura|pastel|គួរឱ្យស្រឡាញ់|ផ្អែមល្ហែម/.test(text)) {
    Object.assign(next, {
      concept: 'cute',
      primaryColor: '#DB2777', accentColor: '#F472B6', secondaryColor: '#EC4899',
      bgColor: '#FFF5F8', cardBgColor: '#FFFFFF', textColor: '#4A1D33',
      borderRadius: 34, borderWidth: 2, borderStyle: 'dashed',
      backgroundStyle: 'pattern-dots', iconStyle: 'pastel-pop', iconShape: 'pill',
      animationLevel: 'lively', fallingEffect: 'hearts'
    });
    notes.push('Cute pastel concept with soft rounded borders & hearts');
  } else if (/chinese|ចិន|double happiness|囍|red packet|lunar|imperial/.test(text)) {
    Object.assign(next, {
      concept: 'chinese',
      primaryColor: '#8C1D2F', accentColor: '#D4AF37', secondaryColor: '#B91C1C',
      bgColor: '#FDF6EC', cardBgColor: '#FFFBF5', textColor: '#3B181E',
      borderRadius: 16, borderWidth: 3, borderStyle: 'double',
      backgroundStyle: 'chinese-silk', iconStyle: 'gold-outline', iconShape: 'diamond',
      animationLevel: 'normal', fallingEffect: 'lanterns'
    });
    notes.push('Chinese imperial silk concept with crimson-gold double borders');
  } else if (/modern|minimal|clean|editorial|sleek|ទំនើប|សាមញ្ញ/.test(text)) {
    Object.assign(next, {
      concept: 'modern',
      primaryColor: '#0F172A', accentColor: '#94A3B8', secondaryColor: '#334155',
      bgColor: '#F8FAFC', cardBgColor: '#FFFFFF', textColor: '#1E293B',
      borderRadius: 14, borderWidth: 1, borderStyle: 'solid',
      backgroundStyle: 'pattern-grid', iconStyle: 'minimal-mono', iconShape: 'rounded',
      animationLevel: 'subtle', fallingEffect: 'sparkles'
    });
    notes.push('Modern editorial concept with crisp lines & subtle sparkles');
  } else if (/khmer|ខ្មែរ|angkor|romduol|ប្រពៃណី|traditional/.test(text)) {
    Object.assign(next, {
      concept: 'khmer',
      primaryColor: '#1E4833', accentColor: '#C5A059', secondaryColor: '#2D5A43',
      bgColor: '#FAF6ED', cardBgColor: '#FFFFFF', textColor: '#2C2420',
      borderRadius: 24, borderWidth: 2, borderStyle: 'solid',
      backgroundStyle: 'khmer-silk', iconStyle: 'animated-svg', iconShape: 'circle',
      animationLevel: 'normal', fallingEffect: 'petals'
    });
    notes.push('Traditional Khmer emerald & gold concept');
  }

  // 2. Color mood overrides
  if (/midnight|dark|night|galaxy|navy|រាត្រី|ងងឹត|ខៀវចាស់/.test(text)) {
    Object.assign(next, {
      primaryColor: '#E5C384', accentColor: '#F7E8C8', secondaryColor: '#38BDF8',
      bgColor: '#0B1324', cardBgColor: '#111E38', textColor: '#F1F5F9',
      backgroundStyle: 'gradient', iconStyle: 'gold-outline', fallingEffect: 'sparkles'
    });
    notes.push('Midnight dark gala palette with gilded gold');
  } else if (/pink|rose|blush|ផ្កាឈូក|កុលាប/.test(text)) {
    Object.assign(next, {
      primaryColor: '#BE185D', accentColor: '#F472B6', secondaryColor: '#E11D48',
      bgColor: '#FFF5F7', cardBgColor: '#FFFFFF', textColor: '#3D1C2A'
    });
    notes.push('Romantic rose & blush palette');
  } else if (/lavender|purple|violet|lilac|ស្វាយ/.test(text)) {
    Object.assign(next, {
      primaryColor: '#6D28D9', accentColor: '#C084FC', secondaryColor: '#7C3AED',
      bgColor: '#FAF5FF', cardBgColor: '#FFFFFF', textColor: '#2E1065'
    });
    notes.push('Dreamy lavender & royal violet palette');
  } else if (/ocean|sky|aqua|teal|blue|ខៀវ|សមុទ្រ/.test(text)) {
    Object.assign(next, {
      primaryColor: '#0369A1', accentColor: '#38BDF8', secondaryColor: '#0284C7',
      bgColor: '#F0F9FF', cardBgColor: '#FFFFFF', textColor: '#0C4A6E'
    });
    notes.push('Serene ocean & sky blue palette');
  } else if (/sunset|peach|coral|orange|warm|ទឹកក្រូច/.test(text)) {
    Object.assign(next, {
      primaryColor: '#C2410C', accentColor: '#FB923C', secondaryColor: '#EA580C',
      bgColor: '#FFF7ED', cardBgColor: '#FFFFFF', textColor: '#431407'
    });
    notes.push('Warm sunset peach & coral palette');
  } else if (/red|crimson|burgundy|maroon|ក្រហម/.test(text)) {
    Object.assign(next, {
      primaryColor: '#991B1B', accentColor: '#D4AF37', secondaryColor: '#B91C1C',
      bgColor: '#FEF2F2', cardBgColor: '#FFFFFF', textColor: '#450A0A'
    });
    notes.push('Crimson & antique gold palette');
  } else if (/emerald|sage|forest|green|បៃតង/.test(text)) {
    Object.assign(next, {
      primaryColor: '#1E4833', accentColor: '#C5A059', secondaryColor: '#2D5A43',
      bgColor: '#F4F9F6', cardBgColor: '#FFFFFF', textColor: '#1B3326'
    });
    notes.push('Emerald & sage botanical palette');
  } else if (/gold|luxury|champagne|មាស/.test(text)) {
    Object.assign(next, {
      primaryColor: '#92671D', accentColor: '#D4AF37', secondaryColor: '#B4832C',
      bgColor: '#FCF9F0', cardBgColor: '#FFFFFF', textColor: '#3B2A10'
    });
    notes.push('Champagne gold luxury palette');
  }

  const hexes = rawPrompt.match(/#[0-9a-fA-F]{6}/g);
  if (hexes && hexes.length >= 1) {
    next.primaryColor = hexes[0].toUpperCase();
    if (hexes[1]) next.accentColor = hexes[1].toUpperCase();
    if (hexes[2]) next.bgColor = hexes[2].toUpperCase();
    notes.push(`Applied custom hex color(s): ${hexes.slice(0, 3).join(', ')}`);
  }

  // 3. Border Radius / Width / Style
  const radiusNum = text.match(/radius\s*[:=]?\s*(\d{1,2})/);
  if (radiusNum) {
    next.borderRadius = Math.max(0, Math.min(40, parseInt(radiusNum[1], 10)));
  } else if (/sharp|square|flat corner|ជ្រុង/.test(text)) {
    next.borderRadius = 4;
    notes.push('Sharp corners');
  } else if (/extra round|pill|bubble|មូលខ្លាំង/.test(text)) {
    next.borderRadius = 36;
    notes.push('Extra-rounded corners');
  } else if (/round|soft|មូល/.test(text)) {
    next.borderRadius = 28;
  }

  const widthNum = text.match(/border\s*(?:width)?\s*[:=]?\s*(\d)/);
  if (widthNum) {
    next.borderWidth = Math.max(0, Math.min(6, parseInt(widthNum[1], 10)));
  } else if (/no border|borderless|គ្មានស៊ុម/.test(text)) {
    next.borderWidth = 0;
  } else if (/thick|bold border|heavy|ក្រាស់/.test(text)) {
    next.borderWidth = 4;
  } else if (/thin|fine|ស្តើង/.test(text)) {
    next.borderWidth = 1;
  }

  if (/double/.test(text)) next.borderStyle = 'double';
  else if (/dashed|dash/.test(text)) next.borderStyle = 'dashed';
  else if (/dotted|dot border/.test(text)) next.borderStyle = 'dotted';
  else if (/solid border/.test(text)) next.borderStyle = 'solid';

  // 4. Background Style
  if (/kbach|ក្បាច់ខ្មែរ/.test(text)) next.backgroundStyle = 'khmer-kbach-gold';
  else if (/lotus|ផ្កាឈូក/.test(text)) next.backgroundStyle = 'angkor-lotus';
  else if (/botanical|leaf|leaves|ស្លឹក/.test(text)) next.backgroundStyle = 'botanical-leaves';
  else if (/sakura|cherry|សាគូរ៉ា/.test(text)) next.backgroundStyle = 'sakura-blossom';
  else if (/art deco|gatsby|ផ្លិត/.test(text)) next.backgroundStyle = 'art-deco-arch';
  else if (/bokeh|champagne/.test(text)) next.backgroundStyle = 'champagne-bokeh';
  else if (/starry|constellation|night sky|ផ្កាយ/.test(text)) next.backgroundStyle = 'starry-constellation';
  else if (/damask|brocade|ភ្ញី/.test(text)) next.backgroundStyle = 'damask-brocade';
  else if (/watercolor|pastel wash|ពណ៌ទឹក/.test(text)) next.backgroundStyle = 'watercolor-wash';
  else if (/marble|ថ្មម៉ាប/.test(text)) next.backgroundStyle = 'minimal-marble';
  else if (/khmer silk|សូត្រខ្មែរ/.test(text)) next.backgroundStyle = 'khmer-silk';
  else if (/chinese silk|សូត្រចិន/.test(text)) next.backgroundStyle = 'chinese-silk';
  else if (/polka|dots|ចំណុច/.test(text)) next.backgroundStyle = 'pattern-dots';
  else if (/grid|ក្រឡា/.test(text)) next.backgroundStyle = 'pattern-grid';
  else if (/gradient|រលោង/.test(text)) next.backgroundStyle = 'gradient';
  else if (/solid bg|plain bg|ពណ៌សុទ្ធ/.test(text)) next.backgroundStyle = 'solid';
  else if (/floral|glow/.test(text)) next.backgroundStyle = 'floral-glow';

  // 5. Icon Style & Shape
  if (/diamond|ពេជ្រ/.test(text)) next.iconShape = 'diamond';
  else if (/squircle|rounded icon|square icon/.test(text)) next.iconShape = 'rounded';
  else if (/leaf|pill icon/.test(text)) next.iconShape = 'pill';
  else if (/frameless|no icon frame/.test(text)) next.iconShape = 'none';
  else if (/circle icon/.test(text)) next.iconShape = 'circle';

  if (/mono|grayscale|minimal icon/.test(text)) next.iconStyle = 'minimal-mono';
  else if (/gold icon|antique/.test(text)) next.iconStyle = 'gold-outline';
  else if (/pastel icon|pop icon|vibrant/.test(text)) next.iconStyle = 'pastel-pop';
  else if (/color icon|animated icon/.test(text)) next.iconStyle = 'animated-svg';

  // 6. Animations & Falling Effects
  if (/no anim|static|still|បិទចលនា/.test(text)) next.animationLevel = 'none';
  else if (/subtle|calm|gentle|ស្រាល/.test(text)) next.animationLevel = 'subtle';
  else if (/lively|bouncy|energetic|fun|រស់រវើក/.test(text)) next.animationLevel = 'lively';

  if (/no particle|no falling|គ្មានធ្លាក់/.test(text)) next.fallingEffect = 'none';
  else if (/heart|បេះដូង/.test(text)) next.fallingEffect = 'hearts';
  else if (/sparkle|star|glitter|ផ្កាយ/.test(text)) next.fallingEffect = 'sparkles';
  else if (/lantern|គោម/.test(text)) next.fallingEffect = 'lanterns';
  else if (/confetti|party|ក្រដាសពណ៌/.test(text)) next.fallingEffect = 'confetti';
  else if (/petal|flower|blossom|ផ្កា/.test(text)) next.fallingEffect = 'petals';

  // 7. Gallery Mode & Style
  if (/masonry/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'masonry'; notes.push('Masonry image gallery'); }
  else if (/bento/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'bento-grid'; notes.push('Bento image gallery'); }
  else if (/polaroid wall/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'polaroid-wall'; notes.push('Polaroid wall gallery'); }
  else if (/cinema|reel/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'cinema-reel'; notes.push('Vintage cinema reel gallery'); }
  else if (/magazine|vogue|spread/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'magazine-spread'; notes.push('Vogue magazine spread gallery'); }
  else if (/medallion|diamond|circle/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'diamond-mosaic'; notes.push('Royal medallions gallery'); }
  else if (/accordion/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'accordion-strip'; notes.push('Interactive accordion gallery'); }
  else if (/arch grid|filmstrip/.test(text)) { next.galleryMode = 'gallery'; next.galleryStyle = 'filmstrip'; notes.push('Royal arch grid gallery'); }
  else if (/card stack|stack|tinder/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'card-stack'; notes.push('Swipeable card stack carousel'); }
  else if (/cube/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'cube-3d'; notes.push('3D rotating cube carousel'); }
  else if (/book|flip|album/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'book-flip'; notes.push('Wedding book flip carousel'); }
  else if (/story|reels|glow/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'story-reels'; notes.push('Story reels carousel'); }
  else if (/coverflow|3d/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'coverflow-3d'; notes.push('3D coverflow carousel'); }
  else if (/polaroid/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'polaroid-frame'; notes.push('Polaroid carousel'); }
  else if (/gold arch|arch/.test(text)) { next.galleryMode = 'carousel'; next.galleryStyle = 'luxury-gold-arch'; notes.push('Royal gold arch carousel'); }

  const reply = notes.length > 0
    ? `✨ Applied: ${notes.join(' • ')}. Check the live preview below and click Save Live when ready!`
    : `✨ Updated your ${next.concept} theme config. Check the live preview below!`;

  return { shouldUpdateTheme: true, theme: normalizeAiThemeConfig(next, currentTheme), reply };
}

function buildFallbackSvgArtwork(prompt, theme) {
  const t = normalizeAiThemeConfig({}, theme);
  const text = String(prompt || '').toLowerCase();
  const isDark = /dark|night|midnight|navy/.test(text);
  const bg1 = isDark ? '#0B1324' : t.bgColor;
  const bg2 = isDark ? '#162747' : t.accentColor;
  const primary = isDark ? '#E5C384' : t.primaryColor;
  const accent = t.accentColor || '#C5A059';
  const isPink = /pink|sakura|rose|cute|blush/.test(text);
  const c1 = isPink ? '#FFF0F5' : bg1;
  const c2 = isPink ? '#FBCFE8' : bg2;
  const cAccent = isPink ? '#EC4899' : accent;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <radialGradient id="g1" cx="50%" cy="42%" r="68%">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}" stop-opacity="0.38"/>
    </radialGradient>
    <linearGradient id="gold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF2B8"/>
      <stop offset="50%" stop-color="${cAccent}"/>
      <stop offset="100%" stop-color="${primary}"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="${c1}"/>
  <rect width="1024" height="1024" fill="url(#g1)"/>
  <g fill="none" stroke="url(#gold)" stroke-width="4" opacity="0.55">
    <rect x="44" y="44" width="936" height="936" rx="48"/>
    <rect x="64" y="64" width="896" height="896" rx="38" stroke-dasharray="10 8"/>
  </g>
  <g fill="none" stroke="url(#gold)" stroke-width="5" opacity="0.45">
    <path d="M90 220 C140 120, 240 110, 290 190 C220 210, 170 250, 140 310"/>
    <path d="M934 220 C884 120, 784 110, 734 190 C804 210, 854 250, 884 310"/>
    <path d="M90 804 C140 904, 240 914, 290 834 C220 814, 170 774, 140 714"/>
    <path d="M934 804 C884 904, 784 914, 734 834 C804 814, 854 774, 884 714"/>
  </g>
  <g fill="url(#gold)" opacity="0.72">
    <path d="M512 140 L526 178 L564 192 L526 206 L512 244 L498 206 L460 192 L498 178 Z"/>
    <path d="M512 780 L526 818 L564 832 L526 846 L512 884 L498 846 L460 832 L498 818 Z"/>
    <circle cx="220" cy="512" r="7"/><circle cx="804" cy="512" r="7"/>
  </g>
  <circle cx="512" cy="512" r="210" fill="none" stroke="url(#gold)" stroke-width="3" opacity="0.4"/>
  <circle cx="512" cy="512" r="236" fill="none" stroke="url(#gold)" stroke-width="1.5" stroke-dasharray="6 10" opacity="0.35"/>
</svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

async function generateImageWithGemini(prompt, apiKeyOverride, currentTheme) {
  const geminiKey = String(apiKeyOverride || process.env.GEMINI_API_KEY || '').trim();
  const enhancedPrompt = `Luxury wedding invitation artwork: ${prompt}. High aesthetic quality, clean composition, no garbled text.`;

  if (geminiKey) {
    // Try Gemini native image generation models in order
    const imageModels = [
      'gemini-2.5-flash-image-preview',
      'gemini-2.0-flash-preview-image-generation',
      'gemini-2.0-flash-exp-image-generation'
    ];
    for (const model of imageModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: enhancedPrompt }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
          })
        });
        if (!r.ok) continue;
        const data = await r.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find(pt => pt.inlineData && pt.inlineData.data);
        if (imgPart) {
          const mime = imgPart.inlineData.mimeType || 'image/png';
          return {
            provider: 'gemini-image',
            imageUrl: `data:${mime};base64,${imgPart.inlineData.data}`,
            caption: (parts.find(pt => pt.text)?.text || '').trim() || '✨ Generated with Gemini Image Studio'
          };
        }
      } catch (e) {
        console.warn(`[AI Image] ${model} failed:`, e.message);
      }
    }

    // Fallback to Imagen 3 predict endpoint if available on the key
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${encodeURIComponent(geminiKey)}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: enhancedPrompt }],
          parameters: { sampleCount: 1 }
        })
      });
      if (r.ok) {
        const data = await r.json();
        const b64 = data?.predictions?.[0]?.bytesBase64Encoded;
        if (b64) {
          return {
            provider: 'imagen-3',
            imageUrl: `data:image/png;base64,${b64}`,
            caption: '✨ Generated with Google Imagen 3'
          };
        }
      }
    } catch (e) {
      console.warn('[AI Image] imagen-3 failed:', e.message);
    }
  }

  // Always-on bespoke SVG artwork fallback so image design works even without image-model quota
  return {
    provider: 'svg-studio',
    imageUrl: buildFallbackSvgArtwork(prompt, currentTheme),
    caption: geminiKey
      ? '🎨 Created bespoke vector wedding artwork (Gemini image model unavailable on current key tier)'
      : '🎨 Created bespoke vector wedding artwork — connect a Gemini Key with image generation enabled for photorealistic AI images!'
  };
}

async function generateThemeWithLLM(prompt, currentTheme, apiKeyOverride, modelOverride, history, referenceImage) {
  const systemPrompt = `You are a Gemini-powered Wedding Invitation AI Studio Assistant (like gemini.google.com).
You can:
1. Chat naturally and answer any questions in Khmer or English (wedding planning, design advice, Khmer/English quotes, colors, gallery tips).
2. Design & apply full theme configs (colors, concept, borderRadius, borderWidth, borderStyle, backgroundStyle, iconStyle, iconShape, animationLevel, fallingEffect, galleryMode, galleryStyle).
3. Analyze an attached reference image (if provided) and extract its colors/vibe into a matching wedding theme.
4. Trigger custom image generation when the user asks to design/draw/create/generate a wedding background, floral pattern, banner, or illustration.
5. Write and directly apply Khmer & English couple quotes when asked.

Always reply with ONLY a valid JSON object:
{
  "reply": "Warm, helpful conversational answer in the user's language (Khmer or English)",
  "shouldUpdateTheme": true or false,
  "theme": { ...full theme object if shouldUpdateTheme is true, otherwise null },
  "generateImagePrompt": "Detailed English image generation prompt ONLY if user asked to design/create/generate an image, otherwise null",
  "imageTarget": "background" | "gallery" | "couple_photo" | null,
  "updateQuotes": { "quote_kh": "...", "quote_en": "..." } or null
}
Theme schema keys: concept ("khmer"|"chinese"|"modern"|"cute"|"cartoon"), primaryColor, accentColor, secondaryColor, bgColor, cardBgColor, textColor (all #RRGGBB), borderRadius (0..40), borderWidth (0..6), borderStyle ("solid"|"double"|"dashed"|"dotted"), backgroundStyle ("floral-glow"|"solid"|"gradient"|"pattern-dots"|"pattern-grid"|"khmer-silk"|"chinese-silk"|"khmer-kbach-gold"|"angkor-lotus"|"botanical-leaves"|"sakura-blossom"|"art-deco-arch"|"champagne-bokeh"|"starry-constellation"|"damask-brocade"|"watercolor-wash"|"minimal-marble"), iconStyle ("animated-svg"|"gold-outline"|"pastel-pop"|"minimal-mono"), iconShape ("circle"|"rounded"|"diamond"|"pill"|"none"), animationLevel ("lively"|"normal"|"subtle"|"none"), fallingEffect ("petals"|"hearts"|"sparkles"|"lanterns"|"confetti"|"none"), galleryMode ("carousel"|"gallery"), galleryStyle ("classic-slide"|"coverflow-3d"|"polaroid-frame"|"luxury-gold-arch"|"card-stack"|"cube-3d"|"book-flip"|"story-reels"|"masonry"|"bento-grid"|"polaroid-wall"|"filmstrip"|"cinema-reel"|"magazine-spread"|"diamond-mosaic"|"accordion-strip").`;

  const recentHistory = Array.isArray(history) ? history.slice(-8) : [];
  const historyText = recentHistory.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n');
  const userMsg = `Current theme config: ${JSON.stringify(currentTheme || AI_THEME_DEFAULTS)}\n${historyText ? `Recent conversation:\n${historyText}\n` : ''}Latest user message: ${prompt}`;

  // 1. Try Gemini API with automatic fallback across free-tier models on 429/403/404
  const geminiKey = String(apiKeyOverride || process.env.GEMINI_API_KEY || '').trim();
  if (geminiKey) {
    const primaryModel = String(modelOverride || process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
    const fallbackPool = [
      primaryModel,
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
      'gemini-1.5-flash'
    ];
    const modelsToTry = [...new Set(fallbackPool.filter(Boolean))];

    const parts = [{ text: `${systemPrompt}\n\n${userMsg}` }];
    if (referenceImage && typeof referenceImage === 'string' && referenceImage.startsWith('data:image/')) {
      const match = referenceImage.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
      }
    }

    let lastErr = '';
    for (const model of modelsToTry) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.7 }
          })
        });
        if (r.ok) {
          const data = await r.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const parsed = JSON.parse(rawText);
          const shouldUpdate = Boolean(parsed.shouldUpdateTheme && parsed.theme);
          return {
            provider: 'gemini',
            usedModel: model,
            shouldUpdateTheme: shouldUpdate,
            theme: shouldUpdate ? normalizeAiThemeConfig(parsed.theme, currentTheme) : null,
            generateImagePrompt: typeof parsed.generateImagePrompt === 'string' && parsed.generateImagePrompt.trim() ? parsed.generateImagePrompt.trim() : null,
            imageTarget: parsed.imageTarget || 'background',
            updateQuotes: parsed.updateQuotes && (parsed.updateQuotes.quote_kh || parsed.updateQuotes.quote_en) ? parsed.updateQuotes : null,
            reply: parsed.reply || parsed.summary || '✨ Done!'
          };
        } else {
          const errBody = await r.text().catch(() => '');
          lastErr = `${model} → HTTP ${r.status} ${errBody.slice(0, 120)}`;
          if (r.status === 401) break; // Invalid key, don't retry
          continue; // Retry next model on 429/403/404/503
        }
      } catch (e) {
        lastErr = `${model} → ${e.message}`;
      }
    }
    if (lastErr) throw new Error(lastErr);
  }

  // 2. Try OpenAI API if configured
  if (process.env.OPENAI_API_KEY) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        temperature: 0.7,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMsg }
        ]
      })
    });
    if (r.ok) {
      const data = await r.json();
      const rawText = data?.choices?.[0]?.message?.content || '';
      const parsed = JSON.parse(rawText);
      const shouldUpdate = Boolean(parsed.shouldUpdateTheme && parsed.theme);
      return {
        provider: 'openai',
        shouldUpdateTheme: shouldUpdate,
        theme: shouldUpdate ? normalizeAiThemeConfig(parsed.theme, currentTheme) : null,
        generateImagePrompt: typeof parsed.generateImagePrompt === 'string' && parsed.generateImagePrompt.trim() ? parsed.generateImagePrompt.trim() : null,
        imageTarget: parsed.imageTarget || 'background',
        updateQuotes: parsed.updateQuotes && (parsed.updateQuotes.quote_kh || parsed.updateQuotes.quote_en) ? parsed.updateQuotes : null,
        reply: parsed.reply || parsed.summary || '✨ Done!'
      };
    }
  }

  return null;
}

app.post('/api/ai/models', requireAdmin, async (req, res) => {
  try {
    const stored = readJSON(WEDDING_FILE) || {};
    const geminiKey = String(req.body?.apiKey || stored.ai?.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
    if (!geminiKey) {
      return res.json({ success: true, models: [] });
    }
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(geminiKey)}`);
    if (!r.ok) {
      const errTxt = await r.text().catch(() => '');
      return res.status(r.status).json({ error: `HTTP ${r.status}: ${errTxt.slice(0, 180)}` });
    }
    const data = await r.json();
    const list = (data.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => ({
        id: String(m.name || '').replace(/^models\//, ''),
        displayName: m.displayName || String(m.name || '').replace(/^models\//, '')
      }))
      .filter(m => /^gemini-/i.test(m.id));
    const priority = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-2.5-pro', 'gemini-1.5-flash', 'gemini-1.5-pro'];
    list.sort((a, b) => {
      const ia = priority.indexOf(a.id);
      const ib = priority.indexOf(b.id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.id.localeCompare(b.id);
    });
    return res.json({ success: true, models: list });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/ai/status', requireAdmin, (req, res) => {
  const saved = readJSON(WEDDING_FILE)?.ai || {};
  const hasSavedKey = Boolean(saved.geminiApiKey && String(saved.geminiApiKey).trim());
  const hasEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
  res.json({
    configured: hasSavedKey || hasEnvKey,
    provider: hasSavedKey || process.env.GEMINI_API_KEY ? 'gemini' : (process.env.OPENAI_API_KEY ? 'openai' : 'builtin-agent'),
    model: saved.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    maskedKey: hasSavedKey ? ('••••••••' + String(saved.geminiApiKey).slice(-4)) : ''
  });
});

app.post('/api/ai/config', requireAdmin, async (req, res) => {
  try {
    const current = readJSON(WEDDING_FILE);
    const geminiApiKey = String(req.body?.geminiApiKey || '').trim();
    const model = String(req.body?.model || 'gemini-2.5-flash').trim();
    current.ai = geminiApiKey ? { geminiApiKey, model } : { geminiApiKey: '', model };
    writeJSON(WEDDING_FILE, current);
    res.json({
      success: true,
      configured: Boolean(geminiApiKey || process.env.GEMINI_API_KEY),
      model,
      maskedKey: geminiApiKey ? ('••••••••' + geminiApiKey.slice(-4)) : ''
    });
  } catch (err) {
    console.error('[AI Config] Save error:', err);
    res.status(500).json({ error: 'Failed to save AI config' });
  }
});

app.post('/api/ai/generate-image', requireAdmin, async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) return res.status(400).json({ error: 'Please provide an image prompt' });
    const stored = readJSON(WEDDING_FILE) || {};
    const apiKeyOverride = String(req.body?.apiKey || stored.ai?.geminiApiKey || '').trim();
    const imgResult = await generateImageWithGemini(prompt, apiKeyOverride, stored.theme);
    return res.json({ success: true, ...imgResult });
  } catch (err) {
    console.error('[AI Image] Error:', err);
    return res.status(500).json({ error: 'Failed to generate image' });
  }
});

app.post('/api/ai/theme-agent', requireAdmin, async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      return res.status(400).json({ error: 'សូមបញ្ចូលសារ ឬពាក្យបញ្ជា (Please enter a message or prompt)' });
    }
    const stored = readJSON(WEDDING_FILE) || {};
    const currentTheme = req.body?.currentTheme || stored.theme || AI_THEME_DEFAULTS;
    const apiKeyOverride = String(req.body?.apiKey || stored.ai?.geminiApiKey || '').trim();
    const modelOverride = String(req.body?.model || stored.ai?.model || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const referenceImage = typeof req.body?.referenceImage === 'string' ? req.body.referenceImage : null;

    let result = null;
    let llmError = null;
    try {
      result = await generateThemeWithLLM(prompt, currentTheme, apiKeyOverride, modelOverride, history, referenceImage);
    } catch (err) {
      llmError = err.message;
      console.warn('[AI Theme Agent] LLM fallback triggered:', err.message);
    }

    if (!result) {
      const wantsImage = /(design|generate|create|draw|make).*(image|background|wallpaper|banner|art|photo|illustration|រូបភាព|ផ្ទៃខាងក្រោយ)|បង្កើតរូប|រចនារូប/i.test(prompt);
      if (wantsImage) {
        result = {
          provider: 'builtin-agent',
          shouldUpdateTheme: false,
          theme: null,
          generateImagePrompt: prompt,
          imageTarget: /gallery|រូបភាព/i.test(prompt) ? 'gallery' : 'background',
          reply: '🎨 កំពុងរចនារូបភាពជូនអ្នក! អ្នកអាចចុចប៊ូតុងខាងក្រោមដើម្បីដាក់ប្រើក្នុងសំបុត្រផ្ទាល់តែម្តង។ (Designed your custom image — click any button below to implement it into your invitation!)'
        };
      } else {
        const builtIn = generateThemeWithBuiltInAgent(prompt, currentTheme);
        result = { provider: 'builtin-agent', ...builtIn };
      }
    }

    // If AI requested an image to be designed, generate it right away!
    let generatedImage = null;
    if (result.generateImagePrompt) {
      generatedImage = await generateImageWithGemini(result.generateImagePrompt, apiKeyOverride, result.theme || currentTheme);
      generatedImage.target = result.imageTarget || 'background';
    }

    return res.json({
      success: true,
      provider: result.provider,
      usedModel: result.usedModel || null,
      shouldUpdateTheme: Boolean(result.shouldUpdateTheme && result.theme),
      theme: result.theme || null,
      updateQuotes: result.updateQuotes || null,
      generatedImage,
      reply: result.reply,
      summary: result.reply,
      warning: llmError ? `Gemini API Error: ${llmError}` : undefined
    });
  } catch (err) {
    console.error('[AI Theme Agent] Error:', err);
    return res.status(500).json({ error: 'AI Theme Agent failed to generate config' });
  }
});

// Admin: Upload file (photo, QR, music) with Database Persistence
app.post('/api/upload', requireAdmin, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const ext = path.extname(req.file.originalname) || '.jpg';
  const filename = 'upload-' + Date.now() + '-' + Math.round(Math.random() * 1e9) + ext;
  const mime = req.file.mimetype || 'image/jpeg';

  // 1. Save to local disk cache for immediate zero-latency serving
  try {
    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const destPath = path.join(UPLOAD_DIR, filename);
    fs.writeFileSync(destPath, req.file.buffer);
    console.log('[Upload] Saved image to local disk cache:', filename);
  } catch (err) {
    console.warn('[Upload] Local disk write failed:', err.message);
  }

  // 2. Persist to MongoDB database (Ensures photo survives redeployment and container restarts)
  try {
    await db.saveUploadedFile({
      filename: filename,
      contentType: mime,
      data: req.file.buffer,
      size: req.file.size || req.file.buffer.length
    });
    console.log('[Upload] Saved image to MongoDB Atlas collection:', filename);
  } catch (dbErr) {
    console.error('[Upload] Failed to persist image to MongoDB Atlas:', dbErr.message);
  }

  const fileUrl = `/uploads/${filename}`;
  return res.json({ success: true, url: fileUrl });
});

// Admin: Export Full Database Backup (Wedding settings, Guests, Wishes)
app.get('/api/backup/export', requireAdmin, (req, res) => {
  const wedding = readJSON(WEDDING_FILE);
  const guests = readJSON(GUESTS_FILE, []);
  const wishes = readJSON(WISHES_FILE, []);
  const users = readJSON(USERS_FILE, []);

  const safeWedding = { ...wedding };
  delete safeWedding.admin;

  const backupData = {
    backedUpAt: new Date().toISOString(),
    version: '1.0',
    wedding: safeWedding,
    guests,
    wishes,
    usersCount: users.length
  };

  const filename = `wedding-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(backupData, null, 2));
});

// Admin: Import Full Database Backup
app.post('/api/backup/import', requireAdmin, (req, res) => {
  const data = req.body;
  if (!data || typeof data !== 'object') {
    return res.status(400).json({ error: 'Invalid backup payload' });
  }

  if (data.wedding) {
    const current = readJSON(WEDDING_FILE);
    const updated = {
      ...current,
      ...data.wedding,
      admin: current.admin
    };
    writeJSON(WEDDING_FILE, updated);
  }

  if (Array.isArray(data.guests)) {
    writeJSON(GUESTS_FILE, data.guests);
  }

  if (Array.isArray(data.wishes)) {
    writeJSON(WISHES_FILE, data.wishes);
  }

  res.json({ success: true, message: 'Full database restored successfully!' });
});

// Public: Get guest by slug or name (handles /to/:slug, /api/guest/:slug, spaces and hyphens)
app.get('/api/guest/:slug', (req, res) => {
  const raw = decodeURIComponent(req.params.slug).trim();
  const slug = raw.toLowerCase();

  // Handle general guest request (/to/guest)
  if (slug === 'guest' || slug === 'guests') {
    return res.json({
      id: null,
      slug: 'guest',
      isGeneralGuest: true,
      name: '',
      name_en: '',
      side: 'groom',
      pax_allowed: 2,
      status: 'confirmed'
    });
  }

  const guests = readJSON(GUESTS_FILE, []);
  const slugNoDash = slug.replace(/-/g, ' ');

  const guest = guests.find(g => 
    (g.slug && (g.slug.toLowerCase() === slug || g.slug.toLowerCase() === slugNoDash)) || 
    (g.name && (g.name.toLowerCase() === slug || g.name.toLowerCase() === slugNoDash)) ||
    (g.name_en && (g.name_en.toLowerCase() === slug || g.name_en.toLowerCase() === slugNoDash)) ||
    (g.id && g.id.toLowerCase() === slug)
  );

  if (!guest) {
    return res.status(404).json({ error: 'Guest not found', notInvited: true });
  }
  res.json(guest);
});

// Public: Submit RSVP
app.post('/api/rsvp', async (req, res) => {
  const { guestId, slug, name, phone, status, attendees, side, wishes } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Name is required' });
  }

  const guests = readJSON(GUESTS_FILE, []);
  let found = null;

  if (guestId) {
    found = guests.find(g => g.id === guestId);
  } else if (slug) {
    found = guests.find(g => g.slug === slug);
  } else {
    found = guests.find(g => g.name.toLowerCase() === name.toLowerCase());
  }

  const now = new Date().toISOString();

  if (found) {
    found.status = status || 'confirmed';
    found.attendees = attendees !== undefined ? parseInt(attendees, 10) : found.attendees || 1;
    if (phone) found.phone = phone;
    if (wishes) found.wishes = wishes;
    found.updatedAt = now;
  } else {
    // New guest RSVP
    const newGuest = {
      id: 'g-' + Date.now(),
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('guest-' + Date.now()),
      name: name.trim(),
      name_en: name.trim(),
      side: side || 'groom',
      category: 'General',
      phone: phone || '',
      pax_allowed: attendees || 1,
      status: status || 'confirmed',
      attendees: status === 'declined' ? 0 : (parseInt(attendees, 10) || 1),
      wishes: wishes || '',
      updatedAt: now
    };
    guests.push(newGuest);
    found = newGuest;
  }

  writeJSON(GUESTS_FILE, guests);

  // If wishes were provided, add to public wishes guestbook
  if (wishes && wishes.trim()) {
    const allWishes = readJSON(WISHES_FILE, []);
    allWishes.unshift({
      id: 'w-' + Date.now(),
      guestName: name.trim(),
      relationship: side === 'bride' ? 'ភ្ញៀវខាងស្រី (Bride\'s Side)' : 'ភ្ញៀវខាងប្រុស (Groom\'s Side)',
      message: wishes.trim(),
      status: 'approved',
      createdAt: now
    });
    writeJSON(WISHES_FILE, allWishes);
  }

  // Trigger Telegram live notification
  try {
    await telegram.notifyRSVP(found);
  } catch (e) {
    console.warn('[Telegram RSVP error]:', e.message);
  }

  // Sync RSVP update to Google Sheets if configured
  if (sheets.isConfigured()) {
    try {
      await sheets.updateGuest(found);
    } catch (e) {
      console.warn('[Sheets RSVP error]:', e.message);
    }
  }

  res.json({ success: true, message: 'RSVP submitted successfully', guest: found });
});

// Public: Get approved wishes
app.get('/api/wishes', (req, res) => {
  const wishes = readJSON(WISHES_FILE, []);
  res.json(wishes.filter(w => w.status === 'approved'));
});

// Public: Add wish
app.post('/api/wishes', async (req, res) => {
  const { guestName, relationship, message } = req.body;
  if (!guestName || !message) {
    return res.status(400).json({ error: 'Guest name and message are required' });
  }

  const wishes = readJSON(WISHES_FILE, []);
  const newWish = {
    id: 'w-' + Date.now(),
    guestName: guestName.trim(),
    relationship: relationship || 'ភ្ញៀវកិត្តិយស (Honored Guest)',
    message: message.trim(),
    status: 'approved',
    createdAt: new Date().toISOString()
  };

  wishes.unshift(newWish);
  writeJSON(WISHES_FILE, wishes);

  // Trigger Telegram wish live notification
  try {
    await telegram.notifyWish(newWish);
  } catch (e) {
    console.warn('[Telegram Wish error]:', e.message);
  }

  res.json({ success: true, wish: newWish });
});

// Admin: Delete wish
app.delete('/api/wishes/:id', requireAdmin, async (req, res) => {
  let wishes = readJSON(WISHES_FILE, []);
  wishes = wishes.filter(w => w.id !== req.params.id);
  writeJSON(WISHES_FILE, wishes);
  if (sheets.isConfigured()) {
    try { await sheets.deleteWish(req.params.id); } catch (e) { console.warn('[Sheets] deleteWish error:', e.message); }
  }
  res.json({ success: true, message: 'Wish removed' });
});

// Dynamic QR code endpoint
app.get('/api/qr-code', async (req, res) => {
  const text = req.query.text;
  if (!text) return res.status(400).send('Text query param required');
  try {
    const qrBuffer = await QRCode.toBuffer(text, {
      width: parseInt(req.query.width, 10) || 300,
      margin: 2,
      color: {
        dark: req.query.dark || '#4E3227',
        light: req.query.light || '#FFFFFF'
      }
    });
    res.setHeader('Content-Type', 'image/png');
    res.send(qrBuffer);
  } catch (err) {
    res.status(500).send('Error generating QR code');
  }
});

// Admin: Get all guests
app.get('/api/guests', requireAdmin, async (req, res) => {
  // Only live fetch from Sheets if explicitly requested via ?sync=true
  if (req.query && req.query.sync === 'true' && sheets.isConfigured()) {
    try {
      const live = await sheets.fetchGuestsFromSheet();
      if (live && Array.isArray(live)) {
        return res.json(live);
      }
    } catch (e) {
      console.warn('[Sheets] Live fetch guests error:', e.message);
    }
  }
  if (db.isDBConnected()) {
    await db.refreshFromMongoDB(true);
  }
  const guests = readJSON(GUESTS_FILE, []);
  res.json(guests);
});

// Admin: Get single guest
app.get('/api/guests/:id', requireAdmin, (req, res) => {
  const guests = readJSON(GUESTS_FILE, []);
  const guest = guests.find(g => g.id === req.params.id || g.slug === req.params.id);
  if (!guest) return res.status(404).json({ error: 'Guest not found' });
  res.json(guest);
});

// Helper to generate clean URL slug with spaces converted to hyphens (-)
function slugifyString(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Admin: Add guest
app.post('/api/guests', requireAdmin, async (req, res) => {
  const guests = readJSON(GUESTS_FILE, []);
  const { name, name_en, slug: customSlug, side, category, phone, pax_allowed } = req.body;

  if (!name) return res.status(400).json({ error: 'Guest name is required' });

  // Generate unique clean slug (auto-filled from English name with spaces replaced with -)
  let baseSlug = '';
  if (customSlug && typeof customSlug === 'string' && customSlug.trim()) {
    baseSlug = slugifyString(customSlug);
  } else if (name_en && typeof name_en === 'string' && name_en.trim()) {
    baseSlug = slugifyString(name_en);
  }
  if (!baseSlug) {
    baseSlug = 'g' + (guests.length + 1);
  }
  let slug = baseSlug;
  let counter = 1;
  while (guests.some(g => g.slug === slug)) {
    slug = `${baseSlug}-${counter++}`;
  }

  const newGuest = {
    id: 'g-' + Date.now(),
    slug,
    name: name.trim(),
    name_en: (name_en || name).trim(),
    side: side || 'groom',
    category: category || 'General',
    phone: phone || '',
    pax_allowed: parseInt(pax_allowed, 10) || 1,
    status: 'pending',
    attendees: 0,
    wishes: '',
    updatedAt: null
  };

  guests.push(newGuest);
  await db.saveGuests(guests);
  db.setCache({ guests });

  // Sync to Google Sheet in background (non-blocking)
  if (sheets.isConfigured()) {
    sheets.addGuest(newGuest).catch(e => {
      console.warn('[Sheets] Background add guest error:', e.message);
    });
  }

  res.json({ success: true, guest: newGuest });
});

// Admin: Bulk import guests
app.post('/api/guests/bulk', requireAdmin, async (req, res) => {
  const { names, side, category, pax_allowed } = req.body;
  if (!names) return res.status(400).json({ error: 'Names list is required' });

  const rawList = Array.isArray(names) ? names : names.split(/[\n,]+/);
  const guests = readJSON(GUESTS_FILE, []);
  const created = [];

  for (let rawName of rawList) {
    const trimmed = rawName.trim();
    if (!trimmed) continue;

    let baseSlug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!baseSlug) baseSlug = 'g' + (guests.length + created.length + 1);
    let slug = baseSlug;
    let counter = 1;
    while (guests.some(g => g.slug === slug) || created.some(g => g.slug === slug)) {
      slug = `${baseSlug}-${counter++}`;
    }

    const g = {
      id: 'g-' + Date.now() + '-' + Math.round(Math.random() * 1000),
      slug,
      name: trimmed,
      name_en: trimmed,
      side: side || 'groom',
      category: category || 'General',
      phone: '',
      pax_allowed: parseInt(pax_allowed, 10) || 1,
      status: 'pending',
      attendees: 0,
      wishes: '',
      updatedAt: null
    };
    created.push(g);
  }

  guests.push(...created);
  await db.saveGuests(guests);
  db.setCache({ guests });

  // Sync to Google Sheet if configured
  if (sheets.isConfigured()) {
    try {
      await sheets.syncAllGuestsToSheet(guests);
    } catch (e) {
      console.warn('[Sheets] Bulk sync error:', e.message);
    }
  }

  res.json({ success: true, count: created.length, guests: created });
});

// Admin: Update guest
app.put('/api/guests/:id', requireAdmin, async (req, res) => {
  const guests = readJSON(GUESTS_FILE, []);
  const index = guests.findIndex(g => g.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Guest not found' });

  let updatedSlug = guests[index].slug;
  if (req.body.slug && typeof req.body.slug === 'string' && req.body.slug.trim()) {
    const cleanSlug = slugifyString(req.body.slug);
    if (cleanSlug && !guests.some(g => g.id !== req.params.id && g.slug === cleanSlug)) {
      updatedSlug = cleanSlug;
    }
  } else if (req.body.name_en && (!updatedSlug || updatedSlug.startsWith('g-') || updatedSlug.startsWith('guest-'))) {
    const cleanSlug = slugifyString(req.body.name_en);
    if (cleanSlug && !guests.some(g => g.id !== req.params.id && g.slug === cleanSlug)) {
      updatedSlug = cleanSlug;
    }
  }

  guests[index] = { 
    ...guests[index], 
    ...req.body,
    slug: updatedSlug,
    updatedAt: new Date().toISOString()
  };
  await db.saveGuests(guests);
  db.setCache({ guests });

  // Sync to Google Sheet in background (non-blocking)
  if (sheets.isConfigured()) {
    sheets.updateGuest(guests[index]).catch(e => {
      console.warn('[Sheets] Background update guest error:', e.message);
    });
  }

  res.json({ success: true, guest: guests[index] });
});

// Admin: Delete ALL guests
app.delete('/api/guests/all', requireAdmin, async (req, res) => {
  try {
    await db.saveGuests([]);
    if (sheets.isConfigured()) {
      await sheets.syncAllGuestsToSheet([]);
    }
    res.json({ success: true, message: 'All guests deleted' });
  } catch (err) {
    console.error('Failed to delete all guests:', err);
    res.status(500).json({ error: 'Failed to delete all guests' });
  }
});

// Admin: Delete guest
app.delete('/api/guests/:id', requireAdmin, async (req, res) => {
  let guests = readJSON(GUESTS_FILE, []);
  guests = guests.filter(g => g.id !== req.params.id);
  await db.saveGuests(guests);
  if (sheets.isConfigured()) {
    sheets.deleteGuest(req.params.id).catch(e => {
      console.warn('[Sheets] Background delete guest error:', e.message);
    });
  }
  res.json({ success: true, message: 'Guest deleted' });
});

// Admin: Export guests CSV
app.get('/api/guests/export', requireAdmin, (req, res) => {
  const guests = readJSON(GUESTS_FILE, []);
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'rak-nich.onrender.com';
  const baseUrl = `${proto}://${host}`;
  const headers = ['ID', 'Name (Khmer)', 'Name (English)', 'Invitation Link', 'Slug', 'Side', 'Category', 'Phone', 'Allowed Pax', 'RSVP Status', 'Attendees', 'Wishes', 'Updated At'];
  const rows = guests.map(g => {
    const shortKey = (g.slug && !g.slug.startsWith('guest-')) ? g.slug : (g.id || encodeURIComponent(g.name));
    return [
      `"${g.id}"`,
      `"${(g.name || '').replace(/"/g, '""')}"`,
      `"${(g.name_en || '').replace(/"/g, '""')}"`,
      `"${baseUrl}/to/${shortKey}"`,
      `"${g.slug}"`,
      `"${g.side}"`,
      `"${g.category}"`,
      `"${g.phone || ''}"`,
      g.pax_allowed,
      `"${g.status}"`,
      g.attendees,
      `"${(g.wishes || '').replace(/"/g, '""')}"`,
      `"${g.updatedAt || ''}"`
    ];
  });

  const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="wedding-guest-list.csv"');
  res.send(csvContent);
});

// Admin: Overview Stats
app.get('/api/stats', requireAdmin, (req, res) => {
  const guests = readJSON(GUESTS_FILE, []);
  const wishes = readJSON(WISHES_FILE, []);

  const totalGuests = guests.length;
  const confirmed = guests.filter(g => g.status === 'confirmed').length;
  const declined = guests.filter(g => g.status === 'declined').length;
  const pending = guests.filter(g => g.status === 'pending').length;
  const totalPaxAttending = guests.reduce((sum, g) => sum + (g.status === 'confirmed' ? (g.attendees || 1) : 0), 0);
  const groomSide = guests.filter(g => g.side === 'groom').length;
  const brideSide = guests.filter(g => g.side === 'bride').length;

  res.json({
    totalGuests,
    confirmed,
    declined,
    pending,
    totalPaxAttending,
    groomSide,
    brideSide,
    wishesCount: wishes.length
  });
});

// HTML Entity Escaper for Meta Tags
function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Render Dedicated "Not Invited / Invalid Link" Page
function renderNotInvitedPage(req, res, slug) {
  const weddingData = readJSON(WEDDING_FILE, {});
  const w = weddingData.wedding || {};
  const groomKh = (w.groom && w.groom.name_kh) || 'ឡេង ចាន់ណារៈ';
  const groomEn = (w.groom && w.groom.name_en) || 'Leng Channarak';
  const brideKh = (w.bride && w.bride.name_kh) || 'នាត ស្រីនិច';
  const brideEn = (w.bride && w.bride.name_en) || 'Neat SreyNich';
  const dateSolarKh = w.date_solar_kh || 'ថ្ងៃសៅរ៍ ទី២៤ ខែមករា ឆ្នាំ២០២៧';
  const venueKh = w.venue_name_kh || 'មជ្ឈមណ្ឌលសន្និបាត និងពិព័រណ៍ ព្រីមៀរ សែនសុខ (អគារ A)';

  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'rak-nich.onrender.com';
  const baseUrl = `${proto}://${host}`;
  const ogCoverImage = `${baseUrl}/images/wedding-og-cover.jpg`;

  const html = `<!DOCTYPE html>
<html lang="km">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>សូមអភ័យទោស! មិនមានក្នុងបញ្ជីអញ្ជើញឡើយ | ${escapeHTML(groomKh)} & ${escapeHTML(brideKh)}</title>
  <meta name="description" content="សូមអភ័យទោស តំណភ្ជាប់សំបុត្រអញ្ជើញ /to/${escapeHTML(slug)} មិនមានក្នុងបញ្ជីភ្ញៀវឡើយ">
  <meta property="og:type" content="website">
  <meta property="og:title" content="⚠️ សំបុត្រអញ្ជើញមិនមានក្នុងបញ្ជី | ${escapeHTML(groomKh)} & ${escapeHTML(brideKh)}">
  <meta property="og:description" content="តំណភ្ជាប់សំបុត្រអញ្ជើញ /to/${escapeHTML(slug)} មិនមានក្នុងបញ្ជីភ្ញៀវឡើយ។ សូមពិនិត្យមើលតំណភ្ជាប់ ឬបើកសំបុត្រអញ្ជើញទូទៅ។">
  <meta property="og:image" content="${escapeHTML(ogCoverImage)}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@600;700;800&family=Great+Vibes&family=Kantumruy+Pro:wght@300;400;500;600;700&family=Moul&family=Playfair+Display:ital,wght@0,600;1,400&display=swap" rel="stylesheet">
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    body {
      font-family: 'Kantumruy Pro', sans-serif;
      background: radial-gradient(circle at 50% 15%, #FAF8F5 0%, #F4EFEA 45%, #E8DFD4 100%);
      min-height: 100vh;
    }
    .font-khmer-title { font-family: 'Moul', cursive; }
    .font-serif-title { font-family: 'Cinzel', serif; }
    .gold-card-border {
      border: 1.5px solid rgba(197, 160, 89, 0.45);
    }
    .emerald-gold-btn {
      background: linear-gradient(135deg, #1E4833 0%, #2A5C41 50%, #1E4833 100%);
    }
    .emerald-gold-btn:hover {
      background: linear-gradient(135deg, #24573D 0%, #347051 50%, #24573D 100%);
    }
  </style>
</head>
<body class="flex items-center justify-center p-4 sm:p-6 text-[#2C2420]">
  <!-- Decorative Ambient Glows -->
  <div class="fixed inset-0 pointer-events-none opacity-40 overflow-hidden">
    <div class="absolute -top-20 -left-20 w-80 h-80 rounded-full bg-[#1E4833]/10 blur-3xl"></div>
    <div class="absolute -bottom-20 -right-20 w-80 h-80 rounded-full bg-[#C5A059]/15 blur-3xl"></div>
  </div>

  <main class="relative z-10 w-full max-w-md bg-white/92 backdrop-blur-xl rounded-3xl p-6 sm:p-8 gold-card-border shadow-2xl text-center">
    
    <!-- Top Wedding Tag -->
    <div class="mb-4 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1E4833]/8 border border-[#1E4833]/15 text-[11px] font-bold text-[#1E4833]">
      <span>💍 អាពាហ៍ពិពាហ៍ • WEDDING INVITATION</span>
    </div>

    <!-- Couple Names -->
    <h2 class="font-khmer-title text-base sm:text-lg text-[#1E4833] tracking-wide mb-0.5">
      ${escapeHTML(groomKh)} &amp; ${escapeHTML(brideKh)}
    </h2>
    <p class="font-serif-title text-[10px] tracking-widest text-[#8C7A6B] uppercase mb-5">
      ${escapeHTML(groomEn)} &amp; ${escapeHTML(brideEn)}
    </p>

    <!-- Central Lock/Warning Icon -->
    <div class="w-18 h-18 sm:w-20 sm:h-20 mx-auto mb-4 rounded-full bg-gradient-to-br from-amber-50 to-amber-100 border-2 border-[#C5A059]/40 flex items-center justify-center shadow-inner relative">
      <div class="absolute inset-0 rounded-full animate-ping opacity-15 bg-amber-400"></div>
      <svg class="w-9 h-9 sm:w-10 sm:h-10 text-[#C5A059]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
      </svg>
    </div>

    <!-- Notice Badge -->
    <div class="inline-block px-3 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-bold mb-2">
      ⚠️ មិនមានក្នុងបញ្ជីអញ្ជើញ (Not on Guest List)
    </div>
    
    <h1 class="font-bold text-base sm:text-lg text-[#1E4833] mb-2 leading-snug">
      សូមអភ័យទោស!<br>លោកអ្នកមិនមានឈ្មោះក្នុងបញ្ជីអញ្ជើញឡើយ
    </h1>

    <div class="my-2.5 inline-block px-3.5 py-1 bg-amber-50 rounded-xl border border-amber-200/80 text-amber-900 font-mono text-xs">
      តំណភ្ជាប់: <code>/to/${escapeHTML(slug)}</code>
    </div>

    <!-- Polite Cambodian & English Description -->
    <p class="text-xs sm:text-[13px] text-[#6E5D53] leading-relaxed mb-6 font-medium">
      សូមអធ្យាស្រ័យ តំណភ្ជាប់សំបុត្រអញ្ជើញនេះមិនមានក្នុងប្រព័ន្ធ ឬអាចត្រូវបានវាយខុសអក្ខរាវិរុទ្ធឈ្មោះ។<br>
      ប្រសិនបើលោកអ្នកជាភ្ញៀវកិត្តិយសទូទៅ សូមចុចប៊ូតុងខាងក្រោមដើម្បីបើកសំបុត្រអញ្ជើញទូទៅ ឬទំនាក់ទំនងមកកាន់ម្ចាស់ដើមការ។
    </p>

    <!-- Actions -->
    <div class="space-y-2.5">
      <!-- General Invitation Button -->
      <a href="/to/guest" class="w-full py-3.5 px-5 rounded-2xl emerald-gold-btn text-white font-bold text-xs sm:text-sm shadow-md hover:shadow-xl hover:scale-[1.01] transition flex items-center justify-center gap-2 cursor-pointer">
        <svg class="w-4 h-4 text-[#C5A059]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
        <span>💌 បើកសំបុត្រអញ្ជើញទូទៅ (General Invitation)</span>
      </a>

      <!-- Contact Hosts Toggle Button -->
      <button type="button" onclick="document.getElementById('contact-drawer').classList.toggle('hidden')" class="w-full py-2.5 px-4 rounded-2xl border border-[#C5A059]/60 bg-white hover:bg-amber-50/50 text-[#1E4833] font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer">
        <svg class="w-3.5 h-3.5 text-[#C5A059]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
        <span>📞 ព័ត៌មានទំនាក់ទំនងម្ចាស់ដើមការ (Contact Host)</span>
      </button>

      <!-- Contact Drawer (Hidden by default) -->
      <div id="contact-drawer" class="hidden mt-3 p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200 text-left text-xs space-y-2">
        <div class="flex items-center justify-between pb-1.5 border-b border-amber-200/60">
          <span class="font-bold text-[#1E4833]">🤵 ខាងកូនកំលោះ (ចាន់ណារៈ):</span>
          <a href="tel:001888999" class="font-mono text-sky-700 font-bold hover:underline">001 888 999</a>
        </div>
        <div class="flex items-center justify-between pb-1.5 border-b border-amber-200/60">
          <span class="font-bold text-[#1E4833]">👰 ខាងកូនក្រមុំ (ស្រីនិច):</span>
          <a href="tel:012345678" class="font-mono text-sky-700 font-bold hover:underline">012 345 678</a>
        </div>
        <div class="flex items-center justify-between">
          <span class="font-bold text-[#1E4833]">💬 Telegram:</span>
          <a href="https://t.me/raknich_bot" target="_blank" class="text-sky-700 font-bold hover:underline">@raknich_bot</a>
        </div>
      </div>
    </div>

    <!-- Wedding Date & Venue Footer -->
    <div class="mt-6 pt-4 border-t border-[#1E4833]/10 text-[11px] text-[#7A6F68]">
      <p class="font-semibold text-[#1E4833]">${escapeHTML(dateSolarKh)}</p>
      <p class="mt-0.5">${escapeHTML(venueKh)}</p>
    </div>

  </main>
</body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(403).send(html);
}

// Render Friendly Invitation Page with Dynamic Open Graph Preview & Couple Cover Photo
async function renderInvitationPage(req, res) {
  let guestName = '';

  const rawParam = req.params.guest || req.params.slug || req.query.to || req.query.guest;
  let rawQuery = '';
  if (rawParam) {
    rawQuery = decodeURIComponent(rawParam).replace(/\+/g, ' ').trim();
  }

  const cleanSlug = rawQuery.toLowerCase();
  const isGeneralGuest = !rawQuery || cleanSlug === 'guest' || cleanSlug === 'guests';

  // Look up guest in guests.json for accurate name display
  let guests = readJSON(GUESTS_FILE, []);
  let foundGuest = null;

  function matchGuest(list) {
    if (!rawQuery || !Array.isArray(list)) return null;
    const queryLower = cleanSlug;
    const queryNoDash = queryLower.replace(/-/g, ' ');
    const queryWithDash = queryLower.replace(/\s+/g, '-');
    const queryAlpha = queryLower.replace(/[^a-z0-9]/g, '');

    return list.find(g => {
      if (!g) return false;
      const slugLower = String(g.slug || '').toLowerCase();
      const idLower = String(g.id || '').toLowerCase();
      const nameLower = String(g.name || '').toLowerCase();
      const nameEnLower = String(g.name_en || '').toLowerCase();

      if (slugLower && (slugLower === queryLower || slugLower === queryWithDash || slugLower === queryNoDash)) return true;
      if (idLower && (idLower === queryLower || idLower === queryNoDash)) return true;
      if (nameLower && (nameLower === queryLower || nameLower === queryNoDash)) return true;
      if (nameEnLower && (nameEnLower === queryLower || nameEnLower === queryNoDash)) return true;

      // Resilient alphanumeric match (e.g. yeng-channn vs yengchann vs yeng-chan)
      if (queryAlpha) {
        if (slugLower.replace(/[^a-z0-9]/g, '') === queryAlpha) return true;
        if (nameEnLower.replace(/[^a-z0-9]/g, '') === queryAlpha) return true;
      }
      return false;
    });
  }

  foundGuest = matchGuest(guests);

  // If not found in local cache and Google Sheets is enabled, check Google Sheets live!
  if (!foundGuest && !isGeneralGuest && sheets.isConfigured()) {
    try {
      const liveGuests = await sheets.fetchGuestsFromSheet();
      if (liveGuests && Array.isArray(liveGuests)) {
        guests = liveGuests;
        foundGuest = matchGuest(guests);
      }
    } catch (e) {
      console.warn('[Sheets] Live lookup error in renderInvitationPage:', e.message);
    }
  }

  // VALIDATION RULE:
  // If slug_name does not exist in guest list && slug_name != 'guest' -> inform them that they are not invited!
  if (rawQuery && !isGeneralGuest && !foundGuest) {
    return renderNotInvitedPage(req, res, rawQuery);
  }

  if (foundGuest) {
    guestName = foundGuest.name || foundGuest.name_en;
  } else if (isGeneralGuest) {
    guestName = '';
  }

  // Load wedding info
  const weddingData = readJSON(WEDDING_FILE, {});
  const w = weddingData.wedding || {};
  const groomKh = (w.groom && w.groom.name_kh) || 'ឡេង ចាន់ណារៈ';
  const groomEn = (w.groom && w.groom.name_en) || 'Leng Channarak';
  const brideKh = (w.bride && w.bride.name_kh) || 'នាត ស្រីនិច';
  const brideEn = (w.bride && w.bride.name_en) || 'Neat SreyNich';
  const dateSolarKh = w.date_solar_kh || 'ថ្ងៃសៅរ៍ ទី២៤ ខែមករា ឆ្នាំ២០២៧';
  const venueKh = w.venue_name_kh || 'មជ្ឈមណ្ឌលសន្និបាត និងពិព័រណ៍ ព្រីមៀរ សែនសុខ (អគារ A)';

  // Build absolute URLs for Open Graph crawlers (Telegram, WhatsApp, Facebook, iMessage)
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'rak-nich.onrender.com';
  const baseUrl = `${proto}://${host}`;
  const fullUrl = `${baseUrl}${req.originalUrl}`;

  // Dynamic Couple Cover Photo for Open Graph thumbnail preview
  let ogCoverImage = '';
  if (w.couple_photo && typeof w.couple_photo === 'string' && w.couple_photo.trim()) {
    let cp = w.couple_photo.trim();
    if (cp.endsWith('.webp')) {
      const jpgCandidate = cp.replace(/\.webp$/i, '.jpg');
      const localJpgPath = path.join(__dirname, 'public', jpgCandidate.replace(/^\//, ''));
      if (fs.existsSync(localJpgPath)) {
        cp = jpgCandidate;
      }
    }
    if (cp.startsWith('http://') || cp.startsWith('https://')) {
      ogCoverImage = cp;
    } else {
      ogCoverImage = `${baseUrl}${cp.startsWith('/') ? cp : '/' + cp}`;
    }
  } else {
    ogCoverImage = `${baseUrl}/images/wedding-og-cover.jpg`;
  }

  let pageTitle = `សិរីសួស្តី អាពាហ៍ពិពាហ៍ | ${groomKh} & ${brideKh}`;
  let ogTitle = `💍 លិខិតអញ្ជើញអាពាហ៍ពិពាហ៍ | ${groomKh} & ${brideKh}`;
  let ogDesc = `សិរីសួស្តី អាពាហ៍ពិពាហ៍ ${groomKh} (${groomEn}) ❤️ ${brideKh} (${brideEn}) — ${dateSolarKh} នៅ ${venueKh}`;

  if (guestName) {
    pageTitle = `លិខិតអញ្ជើញអាពាហ៍ពិពាហ៍ | សូមគោរពអញ្ជើញ ${guestName}`;
    ogTitle = `💌 សូមគោរពអញ្ជើញ៖ ${guestName}`;
    ogDesc = `ចូលរួមជាអធិបតី និងជាភ្ញៀវកិត្តិយស ក្នុងពិធីមង្គលការ ${groomKh} ❤️ ${brideKh} — ${dateSolarKh} នៅ ${venueKh}`;
  }

  const indexPath = path.join(__dirname, 'public', 'index.html');
  const themeColor = weddingData?.theme?.primaryColor || '#1E4833';
  try {
    let html = fs.readFileSync(indexPath, 'utf-8');

    const metaTags = [
      `  <title>${escapeHTML(pageTitle)}</title>`,
      `  <meta name="title" content="${escapeHTML(pageTitle)}">`,
      `  <meta name="description" content="${escapeHTML(ogDesc)}">`,
      `  <meta name="theme-color" content="${themeColor}">`,
      ``,
      `  <!-- Open Graph / Facebook / Telegram / WhatsApp -->`,
      `  <meta property="og:type" content="website">`,
      `  <meta property="og:url" content="${escapeHTML(fullUrl)}">`,
      `  <meta property="og:title" content="${escapeHTML(ogTitle)}">`,
      `  <meta property="og:description" content="${escapeHTML(ogDesc)}">`,
      `  <meta property="og:image" content="${escapeHTML(ogCoverImage)}">`,
      `  <meta property="og:image:secure_url" content="${escapeHTML(ogCoverImage)}">`,
      `  <meta property="og:image:type" content="image/jpeg">`,
      `  <meta property="og:image:width" content="1200">`,
      `  <meta property="og:image:height" content="630">`,
      `  <meta property="og:image:alt" content="${escapeHTML(groomKh)} & ${escapeHTML(brideKh)} Wedding Invitation">`,
      `  <meta property="og:site_name" content="សំបុត្រអាពាហ៍ពិពាហ៍ | Digital Wedding Invitation">`,
      `  <meta property="og:locale" content="km_KH">`,
      ``,
      `  <!-- Twitter Card -->`,
      `  <meta name="twitter:card" content="summary_large_image">`,
      `  <meta name="twitter:url" content="${escapeHTML(fullUrl)}">`,
      `  <meta name="twitter:title" content="${escapeHTML(ogTitle)}">`,
      `  <meta name="twitter:description" content="${escapeHTML(ogDesc)}">`,
      `  <meta name="twitter:image" content="${escapeHTML(ogCoverImage)}">`
    ].join('\n');

    // Strip static title/description/meta if present
    html = html.replace(/<title>.*?<\/title>/is, '');
    html = html.replace(/<meta\s+name="title"[^>]*>/is, '');
    html = html.replace(/<meta\s+name="description"[^>]*>/is, '');
    html = html.replace(/<!--\s*Open Graph.*?-->[\s\S]*?<!--\s*Twitter Card.*?-->[\s\S]*?(?=<link|<script|<\/head>)/is, '');

    // Insert new tags right after viewport
    html = html.replace(/(<meta\s+name="viewport"[^>]*>)/i, `$1\n${metaTags}`);

    // Dynamic Photo SSR: Inject latest couple & portrait photos directly into HTML to eliminate old image flash
    const groomPhoto = resolveGoogleDriveUrl((w.groom && w.groom.photo) || '/uploads/groom-real-portrait.jpg');
    const bridePhoto = resolveGoogleDriveUrl((w.bride && w.bride.photo) || '/uploads/bride-real-portrait.jpg');
    const couplePhoto = resolveGoogleDriveUrl(w.couple_photo || '/uploads/upload-1790497247828-901277914.jpg');

    html = html.replace(/(<img\s+id="cover-groom-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(groomPhoto)}$2`);
    html = html.replace(/(<img\s+id="cover-bride-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(bridePhoto)}$2`);
    html = html.replace(/(<img\s+id="groom-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(groomPhoto)}$2`);
    html = html.replace(/(<img\s+id="bride-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(bridePhoto)}$2`);
    html = html.replace(/(<img\s+id="main-couple-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(couplePhoto)}$2`);

    // Dynamic QR SSR
    if (weddingData.digital_gift) {
      if (weddingData.digital_gift.groom_account && weddingData.digital_gift.groom_account.qr_image) {
        const gQr = resolveGoogleDriveUrl(weddingData.digital_gift.groom_account.qr_image);
        html = html.replace(/(<img\s+id="groom-qr-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(gQr)}$2`);
      }
      if (weddingData.digital_gift.bride_account && weddingData.digital_gift.bride_account.qr_image) {
        const bQr = resolveGoogleDriveUrl(weddingData.digital_gift.bride_account.qr_image);
        html = html.replace(/(<img\s+id="bride-qr-img"[^>]*?\ssrc=")[^"]*(")/i, `$1${escapeHTML(bQr)}$2`);
      }
    }

    // Dynamic Gallery SSR: Pre-render gallery photos directly into initial HTML
    if (weddingData.gallery && Array.isArray(weddingData.gallery) && weddingData.gallery.length > 0) {
      const seenGallery = new Set();
      const galleryItemsHtml = weddingData.gallery
        .filter(item => {
          if (!item || !item.url) return false;
          const u = resolveGoogleDriveUrl(item.url).trim();
          if (!u || seenGallery.has(u)) return false;
          seenGallery.add(u);
          return true;
        })
        .map((img, index) => {
          const directUrl = resolveGoogleDriveUrl(img.url);
          const tiltClass = index % 2 === 0 ? 'hover:rotate-1' : 'hover:-rotate-1';
          return `        <div class="relative overflow-hidden rounded-3xl p-1.5 bg-white/70 backdrop-blur-xl shadow-md border border-white/85 ring-1 ring-[#4E7D63]/15 group cursor-pointer aspect-4/5 transition-all duration-300 hover:shadow-2xl hover:scale-[1.03] ${tiltClass}" onclick="openLightboxByIndex(${index})">
          <div class="w-full h-full rounded-2xl overflow-hidden relative">
            <img src="${escapeHTML(directUrl)}" alt="${escapeHTML(img.caption_en || 'Wedding')}" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg'; this.classList.add('opacity-75');" class="w-full h-full object-cover transition-transform duration-700 group-hover:scale-108" loading="lazy">
            <div class="absolute inset-0 bg-gradient-to-t from-[#1E4833]/90 via-[#1E4833]/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-3">
              <span class="text-white text-xs sm:text-sm font-medium font-khmer-body leading-snug drop-shadow-md">
                ${escapeHTML(img.caption_kh || '')}
              </span>
            </div>
            <div class="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-white/75 backdrop-blur-md text-[10px] text-[#1E4833] font-bold opacity-0 group-hover:opacity-100 transition font-mono border border-white/80 shadow-xs">
              🔍 #${index + 1}
            </div>
          </div>
        </div>`;
        }).join('\n');

      html = html.replace(
        /(<div id="gallery-container"[^>]*>)([\s\S]*?)(<\/div>)/i,
        `$1\n${galleryItemsHtml}\n      $3`
      );
    }

    // Embed initial data script for zero-latency instant client hydration
    const safeData = { ...weddingData };
    delete safeData.admin;
    delete safeData.ai;
    const initialGuestObj = foundGuest 
      ? foundGuest 
      : (isGeneralGuest ? { isGeneralGuest: true, slug: 'guest', name: '', pax_allowed: 2 } : null);

    const initialScript = `<script>
    window.__INITIAL_WEDDING_DATA__ = ${JSON.stringify(safeData).replace(/<\/script>/gi, '<\\/script>')};
    window.__INITIAL_WISHES__ = ${JSON.stringify(Array.isArray(readJSON(WISHES_FILE, [])) ? readJSON(WISHES_FILE, []).slice(0, 60) : []).replace(/<\/script>/gi, '<\\/script>')};
    ${initialGuestObj ? `window.__INITIAL_GUEST__ = ${JSON.stringify(initialGuestObj).replace(/<\/script>/gi, '<\\/script>')};` : ''}
  </script>`;
    html = html.replace(/(<\/head>)/i, `  ${initialScript}\n$1`);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=120');
    res.send(html);
  } catch (err) {
    console.error('Error rendering invitation page:', err);
    res.sendFile(indexPath);
  }
}

// Page Routes
app.get('/admin', (req, res) => {
  const token = req.cookies.admin_token;
  if (!getSession(token)) {
    return res.redirect('/login');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Friendly Invitation Routes
app.get('/', renderInvitationPage);
app.get('/to/:guest', renderInvitationPage);
app.get('/invite/:guest', renderInvitationPage);
app.get('/invitation/:slug', renderInvitationPage);

// Admin / System: DB status
app.get('/api/db-status', requireAdmin, async (req, res) => {
  const diag = await db.getDBDiagnostics();
  res.json({
    connected: diag.connected,
    databaseName: diag.databaseName,
    type: diag.storageMode,
    hasEnv: diag.hasEnv,
    error: diag.error
  });
});

// Admin / System: Detailed Database Diagnostics
app.get('/api/db/diagnostics', requireAdmin, async (req, res) => {
  const diag = await db.getDBDiagnostics();
  res.json(diag);
});

// Admin / System: Force Reconnect to Database
app.post('/api/db/reconnect', requireAdmin, async (req, res) => {
  try {
    const success = await db.forceReconnect();
    const diag = await db.getDBDiagnostics();
    res.json({ success, diagnostics: diag });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin / System: Force Sync Cache with MongoDB
app.post('/api/db/sync', requireAdmin, async (req, res) => {
  try {
    if (db.isDBConnected()) {
      await db.refreshFromMongoDB(true);
    }
    const diag = await db.getDBDiagnostics();
    res.json({ success: true, diagnostics: diag });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= TELEGRAM NOTIFICATIONS API =================
app.get('/api/telegram/config', requireAdmin, (req, res) => {
  const config = telegram.getConfig();
  let maskedToken = '';
  if (config.botToken) {
    const parts = config.botToken.split(':');
    if (parts.length === 2) {
      maskedToken = `${parts[0]}:••••••••••••••••`;
    } else {
      maskedToken = '••••••••••••••••';
    }
  }
  res.json({
    ...config,
    maskedToken,
    hasToken: Boolean(config.botToken)
  });
});

app.post('/api/telegram/config', requireAdmin, async (req, res) => {
  try {
    const { enabled, botToken, chatId, notifyOnRSVP, notifyOnWish } = req.body;
    const updates = {};
    if (enabled !== undefined) updates.enabled = Boolean(enabled);
    if (botToken !== undefined && !botToken.includes('••••')) updates.botToken = String(botToken).trim();
    if (chatId !== undefined) updates.chatId = String(chatId).trim();
    if (notifyOnRSVP !== undefined) updates.notifyOnRSVP = Boolean(notifyOnRSVP);
    if (notifyOnWish !== undefined) updates.notifyOnWish = Boolean(notifyOnWish);

    const saved = telegram.saveConfig(updates);
    if (sheets.isConfigured()) {
      try {
        const wData = readJSON(WEDDING_FILE, {});
        wData.telegram = { ...(wData.telegram || {}), ...saved };
        await sheets.saveWeddingToSheet(wData);
      } catch (e) { console.warn('[Sheets] saveTelegram error:', e.message); }
    }
    res.json({ success: true, config: saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/telegram/test', requireAdmin, async (req, res) => {
  try {
    const { botToken, chatId } = req.body;
    const result = await telegram.testConnection(botToken, chatId);
    if (result.success) {
      res.json({ success: true, message: 'Test message delivered to Telegram!', chatId: result.chatId });
    } else {
      res.status(400).json({ success: false, error: result.error });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Automated Cron Endpoint for Scheduled Backup (Disabled)
app.get('/api/telegram/cron-backup', (req, res) => {
  res.json({
    success: true,
    message: 'Automated Telegram backup is disabled. Live notifications for RSVP and Wishes remain active.'
  });
});

// ================= GOOGLE SHEETS CLOUD DATABASE API =================
app.get('/api/sheets/config', requireAdmin, (req, res) => {
  const config = sheets.getConfig();
  res.json({
    ...config,
    isConfigured: sheets.isConfigured()
  });
});

app.post('/api/sheets/config', requireAdmin, (req, res) => {
  try {
    const { enabled, sheetUrl, spreadsheetUrl } = req.body;
    const updates = {};
    if (enabled !== undefined) updates.enabled = Boolean(enabled);
    if (sheetUrl !== undefined) updates.sheetUrl = String(sheetUrl).trim();
    if (spreadsheetUrl !== undefined) updates.spreadsheetUrl = String(spreadsheetUrl).trim();

    const saved = sheets.saveConfig(updates);

    try {
      const wData = db.getWedding() || {};
      wData.googleSheets = saved;
      db.saveWedding(wData);
    } catch (e) {
      // Ignore if DB not connected
    }

    res.json({ success: true, config: saved, isConfigured: sheets.isConfigured() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/sheets/test', requireAdmin, async (req, res) => {
  try {
    const { sheetUrl } = req.body;
    const trimmedUrl = sheetUrl ? String(sheetUrl).trim() : null;
    const result = await sheets.testConnection(trimmedUrl);
    if (result.success && trimmedUrl) {
      sheets.saveConfig({ sheetUrl: trimmedUrl });
    }
    if (result.success) {
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/sheets/pull', requireAdmin, async (req, res) => {
  try {
    const { sheetUrl, target = 'all' } = req.body || {};
    if (sheetUrl) {
      sheets.saveConfig({ sheetUrl: String(sheetUrl).trim(), enabled: true });
    }

    if (target === 'guests') {
      const guests = await sheets.fetchGuestsFromSheet();
      if (guests && Array.isArray(guests)) {
        await db.saveGuests(guests);
        db.setCache({ guests });
        return res.json({ success: true, message: `ទាញទិន្នន័យភ្ញៀវបានជោគជ័យ! សរុប ${guests.length} នាក់`, count: guests.length, guests });
      }
    } else {
      // Pull ALL data (Guests, Wishes, Wedding, Users)
      const allData = await sheets.fetchAllFromSheet();
      if (allData && allData.success) {
        if (Array.isArray(allData.guests)) await db.saveGuests(allData.guests);
        if (Array.isArray(allData.wishes)) await db.saveWishes(allData.wishes);
        if (allData.wedding && typeof allData.wedding === 'object') await db.saveWedding(allData.wedding);
        if (Array.isArray(allData.users) && allData.users.length > 0) await db.saveUsers(allData.users);
        db.setCache(allData);

        return res.json({
          success: true,
          message: `ទាញទិន្នន័យទាំងអស់ពី Google Sheet បានជោគជ័យ! (ភ្ញៀវ: ${allData.guests ? allData.guests.length : 0}, ពាក្យជូនពរ: ${allData.wishes ? allData.wishes.length : 0})`,
          ...allData
        });
      }
    }
    res.status(400).json({ success: false, error: 'មិនអាចទាញទិន្នន័យពី Google Sheets បានឡើយ។ សូមពិនិត្យ Web App URL' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/sheets/push', requireAdmin, async (req, res) => {
  try {
    const { sheetUrl, target = 'all' } = req.body || {};
    if (sheetUrl) {
      sheets.saveConfig({ sheetUrl: String(sheetUrl).trim() });
    }

    if (target === 'guests') {
      const guests = readJSON(GUESTS_FILE, []);
      const result = await sheets.syncAllGuestsToSheet(guests);
      return res.json({ success: true, message: `បានបញ្ជូនភ្ញៀវ ${guests.length} នាក់ទៅ Google Sheets ដោយជោគជ័យ!`, count: guests.length });
    } else {
      // Push ALL data (Guests, Wishes, Wedding, Users)
      const guests = readJSON(GUESTS_FILE, []);
      const wishes = readJSON(WISHES_FILE, []);
      const wedding = readJSON(WEDDING_FILE, {});
      const users = readJSON(USERS_FILE, []);

      const result = await sheets.syncAllToSheet({ guests, wishes, wedding, users });
      if (result && result.success) {
        return res.json({
          success: true,
          message: `បានបញ្ជូនទិន្នន័យទាំងអស់ (ភ្ញៀវ ${guests.length} នាក់, ពាក្យជូនពរ ${wishes.length}, ការកំណត់មង្គលការ) ទៅកាន់ Google Sheets ដោយជោគជ័យ!`
        });
      } else {
        return res.status(400).json({ success: false, error: (result && result.error) || 'បរាជ័យក្នុងការបញ្ជូនទៅ Google Sheet' });
      }
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/sheets/settings-rows', requireAdmin, (req, res) => {
  try {
    const wedding = readJSON(WEDDING_FILE, {});
    const safeWedding = { ...wedding };
    delete safeWedding.admin;
    const rows = sheets.flattenSettings(safeWedding);
    const settingSheets = sheets.buildSettingSheets(safeWedding);
    res.json({
      success: true,
      headers: sheets.SETTINGS_HEADERS,
      total: rows.length,
      rows,
      sheets: settingSheets
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/sheets/script-code', requireAdmin, (req, res) => {
  res.json({
    success: true,
    code: sheets.APPS_SCRIPT_TEMPLATE
  });
});

// Fallback for all other GET requests (SPA support)
app.use((req, res) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return renderInvitationPage(req, res);
  }
  res.status(404).json({ error: 'Not found' });
});

// Start Server
if (!process.env.VERCEL) {
  db.initDB().finally(() => {
    app.listen(PORT, () => {
      console.log(`=======================================================`);
      console.log(`  E-Invitation Wedding System is running!`);
      console.log(`  Web Invitation: http://localhost:${PORT}`);
      console.log(`  Friendly URL:   http://localhost:${PORT}/to/YourName`);
      console.log(`  Cover Image:    http://localhost:${PORT}/images/wedding-og-cover.jpg`);
      console.log(`  Admin Panel:    http://localhost:${PORT}/admin`);
      console.log(`  Login Page:     http://localhost:${PORT}/login`);
      console.log(`  Database Mode:  ${db.isDBConnected() ? '🟢 MongoDB Atlas' : '🟡 Local File Storage'}`);
      console.log(`=======================================================`);
    });
  });
}

module.exports = app;
