// Universal Fetch Interceptor to ensure Authorization header is always sent
const _nativeFetch = window.fetch;
window.fetch = function(input, init) {
  const token = localStorage.getItem('admin_token');
  const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');

  if (token && typeof url === 'string' && url.startsWith('/api/')) {
    init = init || {};
    init.headers = init.headers || {};
    if (init.headers instanceof Headers) {
      if (!init.headers.has('Authorization')) {
        init.headers.set('Authorization', 'Bearer ' + token);
      }
    } else if (Array.isArray(init.headers)) {
      const hasAuth = init.headers.some(([k]) => k.toLowerCase() === 'authorization');
      if (!hasAuth) {
        init.headers.push(['Authorization', 'Bearer ' + token]);
      }
    } else if (typeof init.headers === 'object') {
      if (!init.headers['Authorization'] && !init.headers['authorization']) {
        init.headers['Authorization'] = 'Bearer ' + token;
      }
    }
  }
  return _nativeFetch.call(this, input, init);
};

function getAuthHeaders(extra = {}) {
  const token = localStorage.getItem('admin_token');
  const headers = { ...extra };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}
window.getAuthHeaders = getAuthHeaders;

// Admin State
let weddingData = null;
let guestList = [];
let wishesList = [];
let currentUser = null;
let usersList = [];
let isSlugManuallyEdited = false;

// Helper to convert English names into clean URL slugs with hyphens (-)
function slugify(text) {
  return (text || '')
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Reusable helper to show loading spinner on buttons and disable them during async action
function setButtonLoading(btn, isLoading, loadingText = 'កំពុងរក្សាទុក... (Saving...)') {
  if (!btn) return;
  if (isLoading) {
    if (!btn._origHtml) {
      btn._origHtml = btn.innerHTML;
    }
    btn.disabled = true;
    btn.setAttribute('disabled', 'disabled');
    btn.classList.add('opacity-70', 'cursor-not-allowed', 'pointer-events-none');
    btn.innerHTML = `
      <span class="inline-flex items-center justify-center gap-2">
        <svg class="animate-spin h-4 w-4 text-current shrink-0" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <span>${loadingText}</span>
      </span>
    `;
  } else {
    btn.disabled = false;
    btn.removeAttribute('disabled');
    btn.classList.remove('opacity-70', 'cursor-not-allowed', 'pointer-events-none', 'bg-emerald-600');
    if (btn._origHtml) {
      btn.innerHTML = btn._origHtml;
      btn._origHtml = null;
    }
  }
}
window.setButtonLoading = setButtonLoading;

document.addEventListener('DOMContentLoaded', async () => {
  const token = localStorage.getItem('admin_token');
  const authHeaders = token ? { 'Authorization': 'Bearer ' + token } : {};

  // Single auth + profile check (saves 1 full round-trip on every admin load)
  try {
    const meRes = await fetch('/api/auth/me', { headers: authHeaders });
    if (!meRes.ok) {
      localStorage.removeItem('admin_token');
      window.location.href = '/login';
      return;
    }
    currentUser = await meRes.json();
    renderCurrentUserInfo();
  } catch (err) {
    console.error('Auth check error:', err);
    window.location.href = '/login';
    return;
  }

  initSidebarEvents();
  initTabs();
  initModals();
  initFormListeners();
  await loadAllData();
});

// Load critical dashboard data first, then hydrate slow diagnostic/external panels in background
async function loadAllData() {
  await Promise.all([
    loadStats(),
    loadWeddingData(),
    loadGuests(),
    loadWishes(),
    loadUsers()
  ]);
  renderDashboard();

  // Non-blocking background hydration (DB diagnostics, Telegram, Google Sheets preview)
  Promise.allSettled([
    checkDBStatus(),
    loadDBDiagnostics(),
    loadTelegramSettings(),
    loadSheetsSettings(),
    loadSettingsSheetPreview()
  ]).catch(() => {});
}

// Check Database Connection Status (MongoDB Atlas vs Local Files)
async function checkDBStatus() {
  try {
    const res = await fetch('/api/db-status');
    if (res.ok) {
      const data = await res.json();
      const dot = document.getElementById('db-status-dot');
      const text = document.getElementById('db-status-text');
      const badge = document.getElementById('db-status-badge');
      if (dot && text && badge) {
        badge.classList.remove('hidden');
        if (data.connected) {
          dot.className = 'w-2 h-2 rounded-full bg-green-500 animate-pulse';
          text.textContent = '🟢 MongoDB: ' + (data.databaseName || 'Connected');
          badge.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-green-50 border border-green-200 rounded-xl text-[11px] font-semibold text-green-700';
          badge.title = 'ទិន្នន័យត្រូវបានភ្ជាប់ផ្ទាល់ជាមួយ MongoDB Atlas Database: ' + (data.databaseName || '');
          badge.onclick = null;
        } else if (data.hasEnv) {
          dot.className = 'w-2 h-2 rounded-full bg-red-500';
          text.textContent = '🔴 MongoDB Error';
          badge.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-red-50 border border-red-200 rounded-xl text-[11px] font-semibold text-red-700 cursor-pointer';
          badge.title = 'DB Error: ' + (data.error || 'Connection Failed') + ' (ចុចដើម្បីមើល)';
          badge.onclick = () => alert('MongoDB Connection Error:\n\n' + (data.error || 'Failed to connect') + '\n\nសូមពិនិត្យ IP Whitelist (0.0.0.0/0) លើ MongoDB Atlas Network Access និង Username/Password ក្នុង MONGODB_URI។');
        } else {
          dot.className = 'w-2 h-2 rounded-full bg-amber-500';
          text.textContent = '🟡 Local File Storage';
          badge.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] font-semibold text-amber-800 cursor-pointer';
          badge.title = 'មិនទាន់មាន MONGODB_URI! ចុចដើម្បីមើលការណែនាំ';
          badge.onclick = () => alert('ប្រព័ន្ធកំពុងដំណើរការលើ Local JSON Files ព្រោះពុំទាន់មាន MONGODB_URI។\n\nដើម្បីភ្ជាប់ Cloud Database:\n1. បង្កើត file .env រួចដាក់ MONGODB_URI="mongodb+srv://..."\n2. ឬប្រសិនបើបង្ហោះលើ Render សូមចូលទៅ Environment Variables រួចបន្ថែម MONGODB_URI។');
        }
      }
    }
  } catch (e) {
    console.error('Failed to check DB status:', e);
  }
}

// Switch to Database tab from anywhere (e.g. Header badge)
window.switchToDatabaseTab = function() {
  const dbTabBtn = document.querySelector('[data-target="tab-database"]');
  if (dbTabBtn) {
    dbTabBtn.click();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (typeof loadDBDiagnostics === 'function') loadDBDiagnostics();
  }
};

// Copy masked URI
window.copyMaskedUri = function() {
  const input = document.getElementById('diag-masked-uri');
  if (input) {
    input.select();
    navigator.clipboard.writeText(input.value).then(() => {
      showToast('បានចម្លង URI Connection String!');
    }).catch(() => {
      document.execCommand('copy');
      showToast('បានចម្លង URI Connection String!');
    });
  }
};

// Load detailed DB diagnostics
window.loadDBDiagnostics = async function() {
  try {
    const res = await fetch('/api/db/diagnostics');
    if (!res.ok) return;
    const d = await res.json();

    // 1. Screen Status Badge & Tab Indicator
    const badge = document.getElementById('db-screen-status-badge');
    const tabDot = document.getElementById('tab-db-indicator');
    if (d.connected) {
      if (badge) {
        badge.textContent = '🟢 Connected: MongoDB Atlas';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800';
      }
      if (tabDot) tabDot.className = 'w-2 h-2 rounded-full bg-green-500 animate-pulse';
    } else if (d.hasEnv) {
      if (badge) {
        badge.textContent = '🔴 Connection Error';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800';
      }
      if (tabDot) tabDot.className = 'w-2 h-2 rounded-full bg-red-500';
    } else {
      if (badge) {
        badge.textContent = '🟡 Local File Storage';
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
      }
      if (tabDot) tabDot.className = 'w-2 h-2 rounded-full bg-amber-400';
    }

    // 2. Banner Card
    const bannerCard = document.getElementById('db-banner-card');
    const bannerIconBg = document.getElementById('db-banner-icon-bg');
    const bannerIcon = document.getElementById('db-banner-icon');
    const bannerTitle = document.getElementById('db-banner-title');
    const bannerDesc = document.getElementById('db-banner-desc');
    const bannerPing = document.getElementById('db-banner-ping');
    const bannerLastSync = document.getElementById('db-banner-last-sync');

    if (bannerLastSync) {
      bannerLastSync.textContent = d.lastSyncTime ? new Date(d.lastSyncTime).toLocaleTimeString('km-KH', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'ឥឡូវនេះ (Just now)';
    }

    if (d.connected) {
      if (bannerCard) bannerCard.className = 'p-5 rounded-2xl border transition-all mb-6 bg-green-50/70 border-green-200';
      if (bannerIconBg) bannerIconBg.className = 'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 bg-green-500 text-white text-xl shadow-xs';
      if (bannerIcon) bannerIcon.textContent = '🟢';
      if (bannerTitle) bannerTitle.textContent = `ភ្ជាប់ជោគជ័យជាមួយ MongoDB Atlas (Database: "${d.databaseName || 'wedding'}")`;
      if (bannerDesc) bannerDesc.textContent = 'ទិន្នន័យទាំងអស់ (ភ្ញៀវ, ពាក្យជូនពរ, រូបថត) ត្រូវបាន Sync ផ្ទាល់លើ Cloud ឥតបាត់បង់ពេល Deploy ឡើងវិញឡើយ។';
      if (bannerPing) {
        bannerPing.classList.remove('hidden');
        bannerPing.textContent = (d.pingMs !== null ? `${d.pingMs} ms` : 'Active');
        bannerPing.className = 'text-[10px] font-mono px-2 py-0.5 rounded-md bg-green-100 border border-green-300 text-green-800 font-bold';
      }
    } else if (d.hasEnv) {
      if (bannerCard) bannerCard.className = 'p-5 rounded-2xl border transition-all mb-6 bg-red-50/70 border-red-200';
      if (bannerIconBg) bannerIconBg.className = 'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 bg-red-500 text-white text-xl shadow-xs';
      if (bannerIcon) bannerIcon.textContent = '🔴';
      if (bannerTitle) bannerTitle.textContent = 'មិនអាចភ្ជាប់ទៅកាន់ MongoDB Atlas (Connection Failed)';
      if (bannerDesc) bannerDesc.textContent = 'ប្រព័ន្ធកំពុងដំណើរការជាបណ្ដោះអាសន្នលើ Local File Storage (data/*.json) ដោយសារកំហុសខាងក្រោម៖';
      if (bannerPing) bannerPing.classList.add('hidden');
    } else {
      if (bannerCard) bannerCard.className = 'p-5 rounded-2xl border transition-all mb-6 bg-amber-50/70 border-amber-200';
      if (bannerIconBg) bannerIconBg.className = 'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 bg-amber-400 text-amber-900 text-xl shadow-xs';
      if (bannerIcon) bannerIcon.textContent = '🟡';
      if (bannerTitle) bannerTitle.textContent = 'ដំណើរការលើ Local File Storage (មិនទាន់ភ្ជាប់ Cloud Database)';
      if (bannerDesc) bannerDesc.textContent = 'ពុំទាន់មាន MONGODB_URI ក្នុង Environment។ ទិន្នន័យកំពុងរក្សាទុកក្នុង file JSON លើកុំព្យូទ័រមូលដ្ឋាន។';
      if (bannerPing) bannerPing.classList.add('hidden');
    }

    // Global Dashboard Banner (Always Visible on Main Dashboard)
    const gBanner = document.getElementById('global-db-banner');
    const gIconBg = document.getElementById('global-db-icon-bg');
    const gIcon = document.getElementById('global-db-icon');
    const gTitle = document.getElementById('global-db-title');
    const gDesc = document.getElementById('global-db-desc');
    const gPing = document.getElementById('global-db-ping');

    if (d.connected) {
      if (gBanner) gBanner.className = 'mb-6 p-4 rounded-2xl border transition-all bg-green-50/80 border-green-200 shadow-2xs';
      if (gIconBg) gIconBg.className = 'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-green-500 text-white text-base shadow-xs';
      if (gIcon) gIcon.textContent = '🟢';
      if (gTitle) gTitle.textContent = `MongoDB Atlas Connected: "${d.databaseName || 'wedding'}"`;
      if (gDesc) gDesc.textContent = `Cloud Database ដំណើរការរលូន | Host: ${d.host || 'Cluster'} | Collections In Sync`;
      if (gPing) {
        gPing.classList.remove('hidden');
        gPing.textContent = (d.pingMs !== null ? `${d.pingMs} ms` : 'Active');
        gPing.className = 'text-[10px] font-mono px-2 py-0.5 rounded-md bg-green-100 border border-green-300 text-green-800 font-bold';
      }
    } else if (d.hasEnv) {
      if (gBanner) gBanner.className = 'mb-6 p-4 rounded-2xl border transition-all bg-red-50/90 border-red-200 shadow-2xs';
      if (gIconBg) gIconBg.className = 'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-red-500 text-white text-base shadow-xs';
      if (gIcon) gIcon.textContent = '🔴';
      if (gTitle) gTitle.textContent = 'កំហុសតភ្ជាប់ MongoDB (Connection Error)';
      if (gDesc) gDesc.textContent = d.error ? (d.error.slice(0, 110) + '... [ចុច មើលលម្អិត ដើម្បីពិនិត្យវិធីដោះស្រាយ]') : 'មិនអាចភ្ជាប់ទៅកាន់ MongoDB Atlas បានឡើយ';
      if (gPing) gPing.classList.add('hidden');
    } else {
      if (gBanner) gBanner.className = 'mb-6 p-4 rounded-2xl border transition-all bg-emerald-50/80 border-emerald-200 shadow-2xs';
      if (gIconBg) gIconBg.className = 'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-emerald-600 text-white text-base shadow-xs';
      if (gIcon) gIcon.textContent = '📊';
      if (gTitle) gTitle.textContent = 'Google Sheets Cloud Database (Connected & Active)';
      if (gDesc) gDesc.textContent = 'ទិន្នន័យទាំងអស់ (ភ្ញៀវ, ពាក្យជូនពរ, ការកំណត់, Users) ត្រូវបានរក្សាទុកអចិន្ត្រៃយ៍លើ Google Sheets';
      if (gPing) {
        gPing.classList.remove('hidden');
        gPing.textContent = 'Active';
        gPing.className = 'text-[10px] font-mono px-2 py-0.5 rounded-md bg-emerald-100 border border-emerald-300 text-emerald-800 font-bold';
      }
      const tabIndicator = document.getElementById('tab-db-indicator');
      if (tabIndicator) {
        tabIndicator.className = 'w-2 h-2 rounded-full bg-emerald-500';
      }
    }

    // 3. Error Box
    const errorBox = document.getElementById('db-error-box');
    const errorMsg = document.getElementById('db-error-message');
    if (d.error && !d.connected) {
      if (errorBox) errorBox.classList.remove('hidden');
      if (errorMsg) errorMsg.textContent = d.error;
    } else {
      if (errorBox) errorBox.classList.add('hidden');
    }

    // 4. Metrics Cards
    const diagModeText = document.getElementById('diag-mode-text');
    const diagModeDot = document.getElementById('diag-mode-dot');
    const diagModeSub = document.getElementById('diag-mode-sub');
    if (diagModeText) diagModeText.textContent = d.connected ? 'MongoDB Atlas' : 'Local File Storage';
    if (diagModeDot) diagModeDot.className = `w-2.5 h-2.5 rounded-full ${d.connected ? 'bg-green-500' : 'bg-amber-400'}`;
    if (diagModeSub) diagModeSub.textContent = d.connected ? 'Cloud Distributed MongoDB' : 'data/*.json Files';

    const diagDbName = document.getElementById('diag-dbname');
    if (diagDbName) diagDbName.textContent = d.databaseName || (d.hasEnv ? 'Pending' : 'None');

    const diagHost = document.getElementById('diag-host');
    if (diagHost) {
      diagHost.textContent = d.host || 'None (Local)';
      diagHost.title = d.host || 'Local Storage';
    }

    const diagPing = document.getElementById('diag-ping');
    const diagPingSub = document.getElementById('diag-ping-sub');
    if (diagPing) diagPing.textContent = d.pingMs !== null ? `${d.pingMs} ms` : (d.connected ? 'Active' : '--');
    if (diagPingSub) diagPingSub.textContent = d.connected ? 'Direct Latency' : 'No Connection';

    // 5. Collections Table Numbers
    const c = d.collections || {};
    const setCol = (name, dbCount, localCount) => {
      const elDb = document.getElementById(`stat-col-${name}-db`);
      const elLocal = document.getElementById(`stat-col-${name}-local`);
      const elStatus = document.getElementById(`stat-col-${name}-status`);
      if (elDb) elDb.textContent = dbCount;
      if (elLocal) elLocal.textContent = localCount;
      if (elStatus) {
        if (d.connected) {
          elStatus.innerHTML = '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-green-100 text-green-700">🟢 In Sync</span>';
        } else {
          elStatus.innerHTML = '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">🟡 Local Fallback</span>';
        }
      }
    };

    setCol('guests', c.guests ? c.guests.count : 0, c.guests ? c.guests.localCount : 0);
    setCol('wishes', c.wishes ? c.wishes.count : 0, c.wishes ? c.wishes.localCount : 0);
    setCol('users', c.users ? c.users.count : 0, c.users ? c.users.localCount : 0);

    const elWeddingDb = document.getElementById('stat-col-wedding-db');
    const elWeddingLocal = document.getElementById('stat-col-wedding-local');
    if (elWeddingDb) elWeddingDb.textContent = (c.wedding && c.wedding.exists) ? 'Active' : 'Unset';
    if (elWeddingLocal) elWeddingLocal.textContent = (c.wedding && c.wedding.localCount > 0) ? 'Active' : 'Unset';

    const elUploadsDb = document.getElementById('stat-col-uploads-db');
    if (elUploadsDb) elUploadsDb.textContent = `${c.uploads ? c.uploads.count : 0} files`;

    // 6. Masked URI
    const inputUri = document.getElementById('diag-masked-uri');
    if (inputUri) inputUri.value = d.maskedUri || 'Not Configured';

    const uriSource = document.getElementById('diag-uri-source');
    if (uriSource) uriSource.textContent = d.hasEnv ? 'process.env.MONGODB_URI' : 'Not Found';

  } catch (err) {
    console.error('Failed to load DB diagnostics:', err);
  }
};

// Reconnect to DB button handler
window.reconnectDB = async function() {
  const spin = document.getElementById('icon-reconnect-spin');
  if (spin) spin.classList.add('animate-spin');
  showToast('កំពុងតេស្ត និងភ្ជាប់ទៅកាន់ MongoDB Atlas ឡើងវិញ...');

  try {
    const res = await fetch('/api/db/reconnect', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showToast('🟢 ភ្ជាប់ជោគជ័យជាមួយ MongoDB Atlas!');
    } else {
      showToast('🔴 មិនអាចភ្ជាប់បាន៖ ' + (data.diagnostics ? data.diagnostics.error : 'Failed'));
    }
    await checkDBStatus();
    await loadDBDiagnostics();
    await loadGuests();
    await loadStats();
  } catch (err) {
    showToast('កំហុសពេលភ្ជាប់ DB៖ ' + err.message);
  } finally {
    if (spin) spin.classList.remove('animate-spin');
  }
};

// Force Sync cache button handler
window.syncDB = async function() {
  const spin = document.getElementById('icon-sync-spin');
  if (spin) spin.classList.add('animate-spin');
  showToast('កំពុងទាញទិន្នន័យថ្មីពី Database...');

  try {
    const res = await fetch('/api/db/sync', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showToast('⚡ បានទាញទិន្នន័យពី DB ជោគជ័យ!');
    }
    await checkDBStatus();
    await loadDBDiagnostics();
    await loadGuests();
    await loadStats();
    await loadWishes();
  } catch (err) {
    showToast('កំហុសពេល Sync៖ ' + err.message);
  } finally {
    if (spin) spin.classList.remove('animate-spin');
  }
};


// Load stats
async function loadStats() {
  try {
    const res = await fetch('/api/stats');
    if (!res.ok) return;
    const stats = await res.json();
    document.getElementById('stat-total').textContent = stats.totalGuests;
    document.getElementById('stat-confirmed').textContent = stats.confirmed;
    document.getElementById('stat-declined').textContent = stats.declined;
    document.getElementById('stat-pax').textContent = stats.totalPaxAttending;
document.getElementById('stat-wishes').textContent = stats.wishesCount;
    renderDashboardStats(stats);
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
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

const DEFAULT_THEME_CONFIG = {
  concept: 'khmer-foil-embossed',
  colorTemplate: 'khmer-foil-embossed',
  primaryColor: '#8B241A',
  accentColor: '#C8A57E',
  secondaryColor: '#6E1811',
  bgColor: '#F3ECE0',
  cardBgColor: '#F8F3EA',
  textColor: '#3B1712',
  borderRadius: 14,
  borderWidth: 2,
  borderStyle: 'double',
  cardOpacity: 92,
  cardBlur: 6,
  backgroundStyle: 'custom-image',
  backgroundImage: '/images/themes/khmer-foil-card.webp',
  bgSize: 'cover',
  bgPosition: 'center',
  bgRepeat: 'no-repeat',
  bgAttachment: 'fixed',
  bgOpacity: 100,
  bgBlur: 0,
  iconStyle: 'gold-outline',
  iconShape: 'diamond',
  animationLevel: 'subtle',
  fallingEffect: 'none'
};

const CONCEPT_STARTERS = {
  'khmer-foil-embossed': {
    concept: 'khmer-foil-embossed',
    icon: '💌',
    label: '💌 Khmer Foil-Embossed',
    khName: '★ សំបុត្របោះពុម្ពប្រពៃណីខ្មែរ (Foil-Embossed)',
    desc: 'Woven Cream Cardstock • Burgundy-Copper Foil & Scrollwork',
    artwork: '/images/themes/khmer-foil-embossed.jpg',
    isDark: false,
    primaryColor: '#8B241A',
    accentColor: '#C8A57E',
    secondaryColor: '#6E1811',
    bgColor: '#F3ECE0',
    cardBgColor: '#F8F3EA',
    textColor: '#3B1712',
    borderRadius: 14,
    borderWidth: 2,
    borderStyle: 'double',
    cardOpacity: 92,
    cardBlur: 6,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/khmer-foil-card.webp',
    bgAttachment: 'fixed',
    iconStyle: 'gold-outline',
    iconShape: 'diamond',
    animationLevel: 'subtle',
    fallingEffect: 'none'
  },
  'khmer-kbach': {
    concept: 'khmer-kbach',
    icon: '🏛️',
    label: '🏛️ Khmer Kbach Relief',
    khName: 'ក្បាច់ខ្មែរ & ប្រាសាទ (Khmer Kbach)',
    desc: 'Royal Indigo Sandstone • Antique Gold Khmer Arch',
    artwork: '/images/themes/khmer-kbach.jpg',
    isDark: true,
    primaryColor: '#D4AF37',
    accentColor: '#E5C384',
    secondaryColor: '#9A7B2C',
    bgColor: '#141B34',
    cardBgColor: '#1A2342',
    textColor: '#F5EFE6',
    borderRadius: 20,
    borderWidth: 2,
    borderStyle: 'double',
    cardOpacity: 82,
    cardBlur: 10,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/khmer-kbach.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'gold-outline',
    iconShape: 'diamond',
    animationLevel: 'normal',
    fallingEffect: 'sparkles'
  },
  'botanical-herbarium': {
    concept: 'botanical-herbarium',
    icon: '🌿',
    label: '🌿 Botanical Herbarium',
    khName: 'សៀវភៅរុក្ខជាតិបុរាណ (Herbarium)',
    desc: '19th-Century Cotton Parchment • Pressed Ferns & Ink',
    artwork: '/images/themes/botanical-herbarium.jpg',
    isDark: false,
    primaryColor: '#3B5238',
    accentColor: '#8C6E4A',
    secondaryColor: '#566E4C',
    bgColor: '#F3EDE0',
    cardBgColor: '#FAF6ED',
    textColor: '#362F28',
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    cardOpacity: 86,
    cardBlur: 8,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/botanical-herbarium.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'animated-svg',
    iconShape: 'circle',
    animationLevel: 'subtle',
    fallingEffect: 'petals'
  },
  'art-deco-gatsby': {
    concept: 'art-deco-gatsby',
    icon: '✨',
    label: '✨ 1920s Art Deco Gatsby',
    khName: 'សិល្បៈ Art Deco 1920s (Gatsby)',
    desc: 'Matte Obsidian Black • Brass-Gold Sunburst Foil',
    artwork: '/images/themes/art-deco-gatsby.jpg',
    isDark: true,
    primaryColor: '#D4AF37',
    accentColor: '#F3D98B',
    secondaryColor: '#B58E2A',
    bgColor: '#0B0B0D',
    cardBgColor: '#131317',
    textColor: '#F3EFE6',
    borderRadius: 4,
    borderWidth: 2,
    borderStyle: 'double',
    cardOpacity: 84,
    cardBlur: 8,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/art-deco-gatsby.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'gold-outline',
    iconShape: 'diamond',
    animationLevel: 'normal',
    fallingEffect: 'sparkles'
  },
  'wabi-sabi-kintsugi': {
    concept: 'wabi-sabi-kintsugi',
    icon: '🏺',
    label: '🏺 Wabi-Sabi & Kintsugi',
    khName: 'ជប៉ុន Wabi-Sabi & Kintsugi',
    desc: 'Handmade Washi Paper • Liquid Gold Seam Minimalism',
    artwork: '/images/themes/wabi-sabi-kintsugi.jpg',
    isDark: false,
    primaryColor: '#4A433B',
    accentColor: '#C59B43',
    secondaryColor: '#6E6458',
    bgColor: '#F7F4EE',
    cardBgColor: '#FCFBF8',
    textColor: '#3A352F',
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    cardOpacity: 84,
    cardBlur: 6,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/wabi-sabi-kintsugi.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'minimal-mono',
    iconShape: 'rounded',
    animationLevel: 'subtle',
    fallingEffect: 'none'
  },
  'celestial-starmap': {
    concept: 'celestial-starmap',
    icon: '🌙',
    label: '🌙 Celestial Star Map',
    khName: 'ផែនទីផ្កាយបុរាណ (Celestial)',
    desc: 'Midnight Slate • Engraved Silver & Gold Astrolabe',
    artwork: '/images/themes/celestial-starmap.jpg',
    isDark: true,
    primaryColor: '#E5CE9A',
    accentColor: '#C8D3E6',
    secondaryColor: '#B89B5E',
    bgColor: '#111827',
    cardBgColor: '#182135',
    textColor: '#E9EEF7',
    borderRadius: 24,
    borderWidth: 1,
    borderStyle: 'dashed',
    cardOpacity: 82,
    cardBlur: 10,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/celestial-starmap.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'gold-outline',
    iconShape: 'circle',
    animationLevel: 'normal',
    fallingEffect: 'sparkles'
  },
  'mediterranean-majolica': {
    concept: 'mediterranean-majolica',
    icon: '🍋',
    label: '🍋 Mediterranean Majolica',
    khName: 'ក្បឿងសិល្បៈ Majolica',
    desc: 'Sicilian Cobalt Blue • Terracotta & Lemon Blossoms',
    artwork: '/images/themes/mediterranean-majolica.jpg',
    isDark: false,
    primaryColor: '#1B4B8A',
    accentColor: '#D97724',
    secondaryColor: '#2563EB',
    bgColor: '#FDFBF6',
    cardBgColor: '#FFFFFF',
    textColor: '#1E293B',
    borderRadius: 16,
    borderWidth: 2,
    borderStyle: 'solid',
    cardOpacity: 90,
    cardBlur: 8,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/mediterranean-majolica.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'animated-svg',
    iconShape: 'rounded',
    animationLevel: 'normal',
    fallingEffect: 'petals'
  },
  'bauhaus-editorial': {
    concept: 'bauhaus-editorial',
    icon: '📐',
    label: '📐 Bauhaus Art Gallery',
    khName: 'សិល្បៈ Bauhaus ទំនើប',
    desc: 'Swiss Gallery Poster • Sand Arch, Sage & Burnt Sienna',
    artwork: '/images/themes/bauhaus-editorial.jpg',
    isDark: false,
    primaryColor: '#B85028',
    accentColor: '#6C846E',
    secondaryColor: '#262422',
    bgColor: '#FAF8F4',
    cardBgColor: '#FFFFFF',
    textColor: '#23201E',
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    cardOpacity: 88,
    cardBlur: 6,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/bauhaus-editorial.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'minimal-mono',
    iconShape: 'rounded',
    animationLevel: 'subtle',
    fallingEffect: 'none'
  },
  'woodland-gouache': {
    concept: 'woodland-gouache',
    icon: '🧚',
    label: '🧚 Fairytale Woodland',
    khName: 'ព្រៃទេពនិទាន (Woodland Gouache)',
    desc: 'Hand-Painted Gouache • Willow Archway & Fireflies',
    artwork: '/images/themes/woodland-gouache.jpg',
    isDark: false,
    primaryColor: '#2F5238',
    accentColor: '#C59B43',
    secondaryColor: '#4A6E4E',
    bgColor: '#FAF6EC',
    cardBgColor: '#FFFDF7',
    textColor: '#2C3328',
    borderRadius: 28,
    borderWidth: 1,
    borderStyle: 'solid',
    cardOpacity: 84,
    cardBlur: 10,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/woodland-gouache.jpg',
    bgAttachment: 'fixed',
    iconStyle: 'pastel-pop',
    iconShape: 'pill',
    animationLevel: 'lively',
    fallingEffect: 'sparkles'
  }
};

function renderThemeSelectionGrid() {
  const grid = document.getElementById('theme-selection-grid');
  if (!grid) return;
  grid.innerHTML = Object.entries(CONCEPT_STARTERS).map(([key, t]) => `
    <button type="button" class="theme-select-card cursor-pointer rounded-2xl bg-white border-2 border-gray-200 text-left transition hover:shadow-lg overflow-hidden flex flex-col" data-concept="${key}">
      <div class="relative h-28 w-full overflow-hidden" style="background:${t.bgColor};">
        <img src="${t.artwork}" alt="${t.label}" loading="lazy" class="w-full h-full object-cover transition-transform duration-500 hover:scale-105">
        <div class="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent"></div>
        <span class="theme-active-pill hidden absolute top-2 right-2 px-2.5 py-0.5 rounded-full bg-[#1E4833] text-white text-[10px] font-bold shadow-sm">✓ កំពុងប្រើ</span>
        <span class="absolute bottom-2 left-2.5 text-white text-xs font-bold drop-shadow">${t.icon} ${t.label.replace(/^[^ ]+ /, '')}</span>
      </div>
      <div class="p-3 flex-1 flex flex-col justify-between gap-2">
        <div>
          <div class="font-bold text-xs text-[#2C2420] truncate">${t.khName}</div>
          <div class="text-[10px] text-[#7A6F68] line-clamp-1 mt-0.5">${t.desc}</div>
        </div>
        <div class="flex items-center justify-between pt-1.5 border-t border-gray-100">
          <div class="flex items-center gap-1.5">
            <span class="w-3.5 h-3.5 rounded-full border border-black/15" style="background:${t.primaryColor}"></span>
            <span class="w-3.5 h-3.5 rounded-full border border-black/15" style="background:${t.accentColor}"></span>
            <span class="w-3.5 h-3.5 rounded-full border border-black/15" style="background:${t.bgColor}"></span>
          </div>
          <span class="text-[9px] font-mono text-[#7A6F68] uppercase">${t.isDark ? 'DARK' : 'LIGHT'}</span>
        </div>
      </div>
    </button>
  `).join('');

  grid.querySelectorAll('.theme-select-card').forEach(btn => {
    btn.addEventListener('click', () => {
      const concept = btn.getAttribute('data-concept');
      const input = document.getElementById('cfg-concept');
      if (input) input.value = concept;
      updateThemeConfigPreview();
    });
  });
}

function readThemeConfigFromUI() {
  const conceptKey = document.getElementById('cfg-concept')?.value || 'khmer-foil-embossed';
  const preset = CONCEPT_STARTERS[conceptKey] || CONCEPT_STARTERS['khmer-foil-embossed'];
  return {
    ...DEFAULT_THEME_CONFIG,
    ...preset,
    concept: preset.concept
  };
}

function populateThemeConfigUI(rawTheme) {
  const conceptKey = (rawTheme && CONCEPT_STARTERS[rawTheme.concept]) ? rawTheme.concept : 'khmer-foil-embossed';
  const input = document.getElementById('cfg-concept');
  if (input) input.value = conceptKey;
  updateThemeConfigPreview();
}

function hexToRgbaAdmin(hex, alpha) {
  const h = String(hex || '#FFFFFF').replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const r = parseInt(full.slice(0, 2), 16) || 255;
  const g = parseInt(full.slice(2, 4), 16) || 255;
  const b = parseInt(full.slice(4, 6), 16) || 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function updateThemeConfigPreview() {
  const cfg = readThemeConfigFromUI();
  const setText = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  const starter = CONCEPT_STARTERS[cfg.concept] || CONCEPT_STARTERS['khmer-kbach'];
  const isDark = Boolean(starter.isDark);

  setText('current-theme-badge', starter.label);

  // Highlight active theme card
  document.querySelectorAll('.theme-select-card').forEach(btn => {
    const active = btn.getAttribute('data-concept') === cfg.concept;
    btn.classList.toggle('border-[#D4AF37]', active);
    btn.classList.toggle('ring-2', active);
    btn.classList.toggle('ring-[#D4AF37]/40', active);
    btn.classList.toggle('border-gray-200', !active);
    const pill = btn.querySelector('.theme-active-pill');
    if (pill) pill.classList.toggle('hidden', !active);
  });

  // Update Live Mini Preview with real artwork background
  const stage = document.getElementById('theme-config-preview-stage');
  const stageBg = document.getElementById('theme-config-preview-bg');
  const card = document.getElementById('theme-config-preview-card');
  const badge = document.getElementById('preview-icon-badge');
  const img = document.getElementById('preview-icon-img');
  const title = document.getElementById('preview-title');
  const sub = document.getElementById('preview-sub');
  const btn = document.getElementById('preview-btn');

  if (stage) stage.style.backgroundColor = cfg.bgColor;
  const bgLayer = stageBg || stage;
  if (bgLayer) {
    bgLayer.style.opacity = '1';
    bgLayer.style.filter = 'none';
    bgLayer.style.backgroundImage = `url('${starter.artwork}')`;
    bgLayer.style.backgroundSize = 'cover';
    bgLayer.style.backgroundPosition = 'center';
    bgLayer.style.backgroundRepeat = 'no-repeat';
  }
  if (card) {
    card.style.backgroundColor = hexToRgbaAdmin(cfg.cardBgColor, (cfg.cardOpacity ?? 84) / 100);
    card.style.backdropFilter = `blur(${cfg.cardBlur ?? 8}px)`;
    card.style.webkitBackdropFilter = `blur(${cfg.cardBlur ?? 8}px)`;
    card.style.borderRadius = `${cfg.borderRadius}px`;
    card.style.border = `${cfg.borderWidth}px ${cfg.borderStyle} ${cfg.accentColor}`;
    card.style.boxShadow = isDark ? '0 18px 40px rgba(0,0,0,0.55)' : '0 12px 28px rgba(0,0,0,0.1)';
    card.style.transform = 'none';
  }
  if (badge) {
    badge.style.borderRadius = cfg.iconShape === 'circle' ? '9999px' : '12px';
    badge.style.border = `1.5px solid ${cfg.accentColor}`;
    badge.style.background = isDark ? '#141926' : '#FFFFFF';
  }
  if (img) {
    img.style.filter = cfg.iconStyle === 'gold-outline' ? 'sepia(0.85) saturate(1.45)' : 'none';
  }
  if (title) title.style.color = isDark ? cfg.accentColor : cfg.primaryColor;
  if (sub) {
    sub.style.color = isDark ? '#E5E7EB' : cfg.accentColor;
    sub.textContent = starter.label;
  }
  if (btn) {
    btn.style.background = isDark
      ? `linear-gradient(135deg, ${cfg.primaryColor}, ${cfg.accentColor})`
      : `linear-gradient(135deg, ${cfg.primaryColor}, ${cfg.secondaryColor})`;
    btn.style.color = isDark ? '#141414' : '#FFFFFF';
    btn.style.borderRadius = `${Math.max(6, Math.round(cfg.borderRadius * 0.75))}px`;
  }
}

// Load wedding details & populate form
async function loadWeddingData() {
  try {
    const res = await fetch('/api/wedding?fresh=1&_t=' + Date.now(), { cache: 'no-store' });
    weddingData = await res.json();
    const w = weddingData.wedding;

    // Header couple
    const coupleText = `${w.groom.name_en} & ${w.bride.name_en}`;
    const headerCouple = document.getElementById('header-couple-sub');
    if (headerCouple) headerCouple.textContent = coupleText;
    const mobCouple = document.getElementById('mobile-header-couple-sub');
    if (mobCouple) mobCouple.textContent = coupleText;
    const dashBanner = document.getElementById('dash-banner-sub');
    if (dashBanner) dashBanner.textContent = `ពិធីមង្គលការ ${w.groom.name_kh || ''} & ${w.bride.name_kh || ''} (${coupleText})`;

    // Theme Config Studio
    populateThemeConfigUI(weddingData.theme);

    // Groom
    document.getElementById('groom-name-kh').value = w.groom.name_kh || '';
    document.getElementById('groom-name-en').value = w.groom.name_en || '';
    document.getElementById('groom-father-kh').value = w.groom.father_kh || '';
    document.getElementById('groom-mother-kh').value = w.groom.mother_kh || '';
    document.getElementById('groom-photo').value = w.groom.photo || '';

    // Bride
    document.getElementById('bride-name-kh').value = w.bride.name_kh || '';
    document.getElementById('bride-name-en').value = w.bride.name_en || '';
    document.getElementById('bride-father-kh').value = w.bride.father_kh || '';
    document.getElementById('bride-mother-kh').value = w.bride.mother_kh || '';
    document.getElementById('bride-photo').value = w.bride.photo || '';

    // Couple photo & quotes
    document.getElementById('couple-photo-url').value = w.couple_photo || '';
    document.getElementById('quote-kh').value = w.quote_kh || '';
    document.getElementById('quote-en').value = w.quote_en || '';

    // Date & Venue
    if (w.event_date) {
      const rawDate = String(w.event_date).trim();
      const normalized = rawDate.replace(' ', 'T');
      const m = normalized.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
      if (m) {
        document.getElementById('event-datetime').value = m[1];
      } else {
        const dt = new Date(rawDate);
        if (!isNaN(dt.getTime())) {
          const pad = (n) => String(n).padStart(2, '0');
          document.getElementById('event-datetime').value =
            `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
        }
      }
    }
    document.getElementById('date-solar-kh').value = w.date_solar_kh || '';
    document.getElementById('date-lunar-kh').value = w.date_lunar_kh || '';
    document.getElementById('venue-name-kh').value = w.venue_name_kh || '';
    document.getElementById('venue-address-kh').value = w.venue_address_kh || '';
    document.getElementById('map-url').value = w.map_url || '';
    document.getElementById('map-embed-url').value = w.map_embed || '';

    // Music & Video
    document.getElementById('music-url').value = w.music_url || '';

    // Digital Gift
    if (weddingData.digital_gift) {
      const dg = weddingData.digital_gift;
      document.getElementById('dg-groom-bank').value = dg.groom_account.bank_name || '';
      document.getElementById('dg-groom-name').value = dg.groom_account.account_name || '';
      document.getElementById('dg-groom-acc').value = dg.groom_account.account_number || '';
      document.getElementById('dg-groom-qr').value = dg.groom_account.qr_image || '';

      document.getElementById('dg-bride-bank').value = dg.bride_account.bank_name || '';
      document.getElementById('dg-bride-name').value = dg.bride_account.account_name || '';
      document.getElementById('dg-bride-acc').value = dg.bride_account.account_number || '';
      document.getElementById('dg-bride-qr').value = dg.bride_account.qr_image || '';
    }

    
    // Convert Google Drive share links into direct high-speed image URLs for admin previews
    const resolveAdminDriveImg = (url, maxWidth = 400) => {
      if (!url || typeof url !== 'string') return '';
      const trimmed = url.trim();
      const driveRegex = /(?:drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=view&)?id=|uc\?(?:export=download&)?id=|thumbnail\?id=)|lh3\.googleusercontent\.com\/d\/)([a-zA-Z0-9_-]+)/;
      const match = trimmed.match(driveRegex);
      if (match && match[1]) {
        return `https://lh3.googleusercontent.com/d/${match[1]}=w${maxWidth}`;
      }
      return trimmed;
    };

    window.previewQrUrlInput = function (inputId, previewId) {
      const inp = document.getElementById(inputId);
      const prev = document.getElementById(previewId);
      if (!inp || !prev) return;
      const resolved = resolveAdminDriveImg(inp.value, 400);
      if (resolved) {
        prev.referrerPolicy = 'no-referrer';
        prev.src = resolved;
        prev.classList.remove('hidden');
      } else {
        prev.src = '';
        prev.classList.add('hidden');
      }
    };

    // Populate Image Previews
    const setPrev = (id, url) => {
      const el = document.getElementById(id);
      if (el) {
        const resolved = resolveAdminDriveImg(url, 400);
        if (resolved) {
          el.referrerPolicy = 'no-referrer';
          el.src = resolved;
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
        }
      }
    };
    setPrev('groom-photo-preview', w.groom.photo);
    setPrev('bride-photo-preview', w.bride.photo);
    setPrev('couple-photo-preview', w.couple_photo);
    if (weddingData.digital_gift) {
      setPrev('dg-groom-qr-preview', weddingData.digital_gift.groom_account?.qr_image);
      setPrev('dg-bride-qr-preview', weddingData.digital_gift.bride_account?.qr_image);
    }

    renderAdminAgenda();
    renderAdminGallery();
  } catch (err) {
    console.error('Failed to load wedding data:', err);
  }
}

// Load guests
async function loadGuests() {
  const tbody = document.getElementById('guests-table-body');
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="p-8 text-center text-[#7A6F68]">
          <div class="inline-flex items-center justify-center gap-2.5">
            <svg class="animate-spin h-5 w-5 text-[#C5A059]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span class="text-xs font-medium">កំពុងផ្ទុកទិន្នន័យភ្ញៀវ... (Loading guests...)</span>
          </div>
        </td>
      </tr>
    `;
  }
  const dashGuests = document.getElementById('dash-recent-guests');
  if (dashGuests && (!guestList || guestList.length === 0)) {
    dashGuests.innerHTML = `
      <div class="p-6 text-center text-[#7A6F68] flex items-center justify-center gap-2">
        <svg class="animate-spin h-4 w-4 text-[#C5A059]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <span class="text-xs font-medium">កំពុងផ្ទុក... (Loading...)</span>
      </div>
    `;
  }
  try {
    const token = localStorage.getItem('admin_token');
    const headers = token ? { 'Authorization': 'Bearer ' + token } : {};
    const res = await fetch('/api/guests', { headers });
    if (!res.ok) {
      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" class="p-6 text-center text-rose-500 text-xs">
              <div class="flex flex-col items-center justify-center gap-2">
                <span>បរាជ័យក្នុងការទាញយកទិន្នន័យភ្ញៀវ (Failed to load guests)</span>
                <button type="button" onclick="loadGuests()" class="px-3 py-1 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50 transition cursor-pointer">
                  🔄 ព្យាយាមម្តងទៀត (Retry)
                </button>
              </div>
            </td>
          </tr>
        `;
      }
      return;
    }
    const data = await res.json();
    guestList = Array.isArray(data) ? data : [];
    renderGuestsTable();
    renderDashboardRecentGuests();
  } catch (err) {
    console.error('Failed to load guests:', err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="p-6 text-center text-rose-500 text-xs">
            <div class="flex flex-col items-center justify-center gap-2">
              <span>បរាជ័យក្នុងការទាញយកទិន្នន័យភ្ញៀវ (Failed to load guests)</span>
              <button type="button" onclick="loadGuests()" class="px-3 py-1 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50 transition cursor-pointer">
                🔄 ព្យាយាមម្តងទៀត (Retry)
              </button>
            </div>
          </td>
        </tr>
      `;
    }
  }
}
window.loadGuests = loadGuests;

// Render guests table
function renderGuestsTable() {
  const tbody = document.getElementById('guests-table-body');
  if (!tbody) return;

  try {
    if (!Array.isArray(guestList)) {
      guestList = [];
    }

    const searchEl = document.getElementById('guest-search');
    const search = searchEl ? searchEl.value.toLowerCase().trim() : '';
    const filterStatusEl = document.getElementById('guest-filter-status');
    const filterStatus = filterStatusEl ? filterStatusEl.value : '';
    const filterSideEl = document.getElementById('guest-filter-side');
    const filterSide = filterSideEl ? filterSideEl.value : '';

    const filtered = guestList.filter(g => {
      if (!g) return false;
      if (search && !((g.name && g.name.toLowerCase().includes(search)) || (g.name_en && g.name_en.toLowerCase().includes(search)))) return false;
      if (filterStatus && g.status !== filterStatus) return false;
      if (filterSide && g.side !== filterSide) return false;
      return true;
    });

    tbody.innerHTML = '';

    if (filtered.length === 0) {
      if (guestList.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" class="p-8 text-center text-[#7A6F68]">
              <div class="flex flex-col items-center justify-center gap-2">
                <span class="text-sm font-medium">មិនទាន់មានទិន្នន័យភ្ញៀវនៅឡើយទេ</span>
                <span class="text-xs text-[#7A6F68]/80">សូមចុចប៊ូតុង "+ បន្ថែមភ្ញៀវ" ឬ "📋 បញ្ចូលជាក្រុម" ដើម្បីបន្ថែម</span>
              </div>
            </td>
          </tr>
        `;
      } else {
        tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-[#7A6F68]">មិនមានទិន្នន័យភ្ញៀវត្រូវតាមការស្វែងរកឡើយ</td></tr>';
      }
      return;
    }

    filtered.forEach(g => {
      // Generate personalized friendly short invitation URL
      const shortKey = (g.slug && !g.slug.startsWith('guest-')) ? g.slug : (g.id || encodeURIComponent(g.name || 'guest'));
      const guestUrl = `${window.location.origin}/to/${shortKey}`;
      const statusBadges = {
        'confirmed': '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800">✓ ចូលរួម (Confirmed)</span>',
        'phnom_penh': '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900">🎁 កាត់ចំណងដៃនៅភ្នំពេញ</span>',
        'declined': '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800">✕ មិនចូលរួម (Declined)</span>',
        'pending': '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-gray-100 text-gray-700">⏳ រង់ចាំ (Pending)</span>'
      };

      const guestNameText = g.name || 'ភ្ញៀវកិត្តិយស';
      const tgText = encodeURIComponent(`សូមគោរពអញ្ជើញ ${guestNameText} ចូលរួមជាអធិបតី និងជាភ្ញៀវកិត្តិយស ក្នុងពិធីមង្គលការរបស់យើងខ្ញុំ ឡេង ចាន់ណារៈ & នាត ស្រីនិច។\n\n💌 សូមចុចតំណភ្ជាប់ខាងលើដើម្បីបើកសំបុត្រអញ្ជើញ`);
      const tgUrl = `https://t.me/share/url?url=${encodeURIComponent(guestUrl)}&text=${tgText}`;
      const waText = encodeURIComponent(`សូមគោរពអញ្ជើញ ${guestNameText} ចូលរួមជាអធិបតី និងជាភ្ញៀវកិត្តិយស ក្នុងពិធីមង្គលការរបស់យើងខ្ញុំ ឡេង ចាន់ណារៈ & នាត ស្រីនិច។\n\n💌 សូមចុចតំណភ្ជាប់ខាងក្រោមដើម្បីបើកសំបុត្រអញ្ជើញ៖\n${guestUrl}`);
      const waUrl = `https://api.whatsapp.com/send?text=${waText}`;

      const safeGuestName = escapeHTML(guestNameText).replace(/'/g, "\\'");
      const safeGuestUrl = guestUrl.replace(/'/g, "\\'");
      const safeId = String(g.id || '').replace(/'/g, "\\'");
      const safeTgUser = escapeHTML(g.telegram_username || '').replace(/'/g, "\\'");

      const tr = document.createElement('tr');
      tr.className = 'hover:bg-gray-50/80 transition';
      tr.innerHTML = `
        <td class="p-3">
          <span class="font-bold text-[#4E3227] text-xs block">${escapeHTML(guestNameText)}</span>
          <span class="text-[11px] text-[#7A6F68] block">${escapeHTML(g.name_en || '')}</span>
          <div class="flex items-center gap-2 flex-wrap mt-0.5">
            <a href="${guestUrl}" target="_blank" class="text-[10px] text-[#C5A059] hover:underline font-mono inline-flex items-center gap-1" title="ចុចដើម្បីបើកតំណភ្ជាប់">
              <span>🔗 /to/${escapeHTML(shortKey)}</span>
            </a>
            ${g.telegram_username ? `<span class="text-[10px] text-sky-600 font-semibold">${escapeHTML(g.telegram_username.startsWith('@') || g.telegram_username.startsWith('+') ? g.telegram_username : '@' + g.telegram_username)}</span>` : ''}
          </div>
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded-md text-[11px] ${g.side === 'groom' ? 'bg-blue-50 text-blue-700' : 'bg-pink-50 text-pink-700'} font-medium">
            ${g.side === 'groom' ? 'ខាងប្រុស' : 'ខាងស្រី'}
          </span>
        </td>
        <td class="p-3">
          <span class="text-xs text-[#7A6F68]">${escapeHTML(g.category || 'General')}</span>
        </td>
        <td class="p-3">
          <span class="text-xs font-bold text-[#4E3227]">${g.attendees || 0} / ${g.pax_allowed || 1}</span>
        </td>
        <td class="p-3">
          ${statusBadges[g.status] || statusBadges['pending']}
        </td>
        <td class="p-3 text-center">
          <div class="flex items-center justify-center gap-1.5">
            <!-- Copy link -->
            <button onclick="copyToClipboard('${safeGuestUrl}')" class="p-1.5 rounded-lg bg-gray-100 hover:bg-[#FAF7F2] text-[#4E3227] border border-[#E5D5BC] cursor-pointer" title="Copy Invitation Link">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
            </button>
            <!-- Telegram Link -->
            <a href="${tgUrl}" target="_blank" class="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-600 border border-sky-200 cursor-pointer" title="Share Link via Telegram">
              <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z"/></svg>
            </a>
            <!-- Telegram QR Card Share -->
            <button type="button" onclick="openTelegramCardModal('${safeGuestUrl}', '${safeGuestName}', '${safeId}', '${safeTgUser}')" class="px-2 py-1 rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-700 hover:to-indigo-700 text-white text-[10px] font-bold shadow-2xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap" title="បង្កើតកាត QR & សារផ្ញើទៅ Telegram (Telegram QR Card)">
              <span>📨</span>
              <span>TG Card</span>
            </button>
            <!-- WhatsApp -->
            <a href="${waUrl}" target="_blank" class="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-600 border border-emerald-200 cursor-pointer" title="Share via WhatsApp">
              <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981z"/></svg>
            </a>
            <!-- Print QR -->
            <button onclick="openGuestQR('${safeGuestUrl}', '${safeGuestName}')" class="p-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 cursor-pointer" title="Print QR Code">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z"/></svg>
            </button>
          </div>
        </td>
        <td class="p-3 text-right">
          <div class="flex items-center justify-end gap-1">
            <button onclick="editGuest('${safeId}')" class="p-1 text-gray-400 hover:text-[#4E3227] cursor-pointer" title="Edit">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
            </button>
            <button onclick="deleteGuest('${safeId}')" class="p-1 text-gray-400 hover:text-red-600 cursor-pointer" title="Delete">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error rendering guests table:', err);
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="p-6 text-center text-rose-500 text-xs">
          <div class="flex flex-col items-center justify-center gap-2">
            <span>មានបញ្ហាក្នុងការបង្ហាញទិន្នន័យភ្ញៀវ</span>
            <button type="button" onclick="loadGuests()" class="px-3 py-1 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50 transition cursor-pointer">
              🔄 ព្យាយាមផ្ទុកឡើងវិញ
            </button>
          </div>
        </td>
      </tr>
    `;
  }
}

// Open Add Agenda Modal
window.openAddAgendaModal = function() {
  document.getElementById('form-save-agenda').reset();
  document.getElementById('modal-agenda-id').value = '';
  document.getElementById('modal-agenda-index').value = '-1';
  document.getElementById('modal-agenda-title').textContent = 'បន្ថែមកម្មវិធីមង្គលការ (Add Agenda)';
  document.getElementById('modal-agenda-time').value = '07:00 AM';
  document.getElementById('modal-agenda-period').value = 'morning';
  document.getElementById('modal-agenda').classList.add('active');
};

// Resolve authentic Khmer SVG icon slug for an agenda item (supports new keys + smart fallback for legacy keys)
function resolveAdminKhmerAgendaIcon(item) {
  const validKhmerIcons = new Set([
    'krong-peali',
    'monk-blessing',
    'khan-sla',
    'dining-tray',
    'gift-tray',
    'procession',
    'chapei',
    'ring-crest',
    'romduol',
    'popil',
    'roneat',
    'apsara'
  ]);
  const rawIcon = String(item?.icon || '').trim().toLowerCase();
  if (validKhmerIcons.has(rawIcon)) return rawIcon;

  const text = `${item?.title_kh || ''} ${item?.title_en || ''}`.toLowerCase();
  if (/ក្រុងពាលី|krong\s*peali/.test(text)) return 'krong-peali';
  if (/សូត្រមន្ត|ព្រះបរិត្ត|monk|chant/.test(text)) return 'monk-blessing';
  if (/ខាន់ស្លា|khan\s*sla|dowry/.test(text)) return 'khan-sla';
  if (/រៀបចំហែជំនូន|ជួបជុំ|gather/.test(text)) return 'gift-tray';
  if (/ហែជំនូន|កំណត់|procession|chomnoun/.test(text)) return 'procession';
  if (/ចៅមហា|ជើងការ|រាប់ផ្លែឈើ|proposal|counting/.test(text)) return 'chapei';
  if (/ចិញ្ចៀន|ring\s*exchange/.test(text)) return 'ring-crest';
  if (/កាត់សក់|បង្កក់សិរី|hair\s*cut|gaat\s*sahk/.test(text)) return 'romduol';
  if (/ពពិល|សំពះផ្ទឹម|ចងដៃ|popil|wrist/.test(text)) return 'popil';
  if (/ថ្ងៃត្រង់|lunch/.test(text)) return 'roneat';
  if (/ភោជនាហារ|លៀងសាយភោជន៍|banquet/.test(text)) return 'apsara';
  if (/ពិសាអាហារ|dinner|meal|reception/.test(text)) return 'dining-tray';

  const legacyIconMap = {
    'gift': 'gift-tray',
    'hands-praying': 'monk-blessing',
    'scissors': 'romduol',
    'ring': 'ring-crest',
    'camera': 'apsara',
    'utensils': 'dining-tray'
  };
  return legacyIconMap[rawIcon] || 'romduol';
}

window.updateModalAgendaIconPreview = function(slug) {
  const preview = document.getElementById('modal-agenda-icon-preview');
  if (preview && slug) {
    preview.src = `/images/khmer-icons/${slug}.svg?v=20261228_v2`;
  }
};

// Open Edit Agenda Modal
window.openEditAgendaModal = function(idx) {
  const item = weddingData.agenda[idx];
  if (!item) return;
  document.getElementById('modal-agenda-id').value = item.id || '';
  document.getElementById('modal-agenda-index').value = idx;
  document.getElementById('modal-agenda-title').textContent = 'កែប្រែកម្មវិធីមង្គលការ (Edit Agenda)';
  document.getElementById('modal-agenda-time').value = item.time || '';
  document.getElementById('modal-agenda-period').value = item.period || 'morning';
  document.getElementById('modal-agenda-title-kh').value = item.title_kh || '';
  document.getElementById('modal-agenda-title-en').value = item.title_en || '';
  document.getElementById('modal-agenda-desc-kh').value = item.desc_kh || '';
  document.getElementById('modal-agenda-desc-en').value = item.desc_en || '';
  document.getElementById('modal-agenda-location-kh').value = item.location_kh || '';
  const iconSelect = document.getElementById('modal-agenda-icon');
  const resolvedIcon = resolveAdminKhmerAgendaIcon(item);
  iconSelect.value = resolvedIcon;
  if (!iconSelect.value) iconSelect.value = 'gift-tray';
  window.updateModalAgendaIconPreview(iconSelect.value);
  document.getElementById('modal-agenda').classList.add('active');
};

// Render Agenda in Admin
function renderAdminAgenda() {
  const container = document.getElementById('admin-agenda-list');
  container.innerHTML = '';
  if (!weddingData || !weddingData.agenda) return;

  weddingData.agenda.forEach((item, index) => {
    const iconSlug = resolveAdminKhmerAgendaIcon(item);
    const iconUrl = `/images/khmer-icons/${iconSlug}.svg?v=20261228_v2`;
    const el = document.createElement('div');
    el.className = 'p-4 rounded-2xl bg-[#FAF7F2] border border-[#E5D5BC] flex items-center justify-between gap-4 group';
    const periodLabel = item.period === 'evening' ? '🌙 ពេលល្ងាច' : '☀️ ពេលព្រឹក';
    el.innerHTML = `
      <div class="flex items-center gap-3.5 min-w-0 flex-1">
        <div class="agenda-icon-medallion w-12 h-12 shrink-0" title="${escapeHTML(iconSlug)}">
          <img src="${iconUrl}" alt="${escapeHTML(item.title_en || iconSlug)}" class="khmer-agenda-icon" style="width: 36px; height: 36px;" loading="lazy" decoding="async">
        </div>
        <div class="flex items-center gap-3 flex-wrap min-w-0 flex-1">
          <span class="px-3 py-1 bg-white font-mono text-xs font-bold text-[#4E3227] rounded-full border border-[#E5D5BC]">${escapeHTML(item.time || '')}</span>
          <span class="px-2.5 py-0.5 bg-amber-50 text-amber-800 text-[10px] font-bold rounded-full border border-amber-200">${periodLabel}</span>
          <div class="min-w-0">
            <h4 class="font-bold text-xs text-[#4E3227]">${escapeHTML(item.title_kh)} <span class="text-[#7A6F68] font-normal">(${escapeHTML(item.title_en || '')})</span></h4>
            <p class="text-[11px] text-[#7A6F68] mt-0.5">${escapeHTML(item.desc_kh || '')} ${item.location_kh ? `• 📍 ${escapeHTML(item.location_kh)}` : ''}</p>
          </div>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button onclick="openEditAgendaModal(${index})" class="p-1.5 rounded-lg bg-white hover:bg-[#FAF7F2] text-[#4E3227] border border-[#E5D5BC] transition cursor-pointer" title="កែប្រែ (Edit)">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>
        </button>
        <button onclick="deleteAgendaItem(${index})" class="p-1.5 rounded-lg bg-white hover:bg-red-50 text-red-600 border border-red-200 transition cursor-pointer" title="លុប (Delete)">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>
      </div>
    `;
    container.appendChild(el);
  });
}

// Drag and drop state for gallery reordering
let draggedGalleryIndex = null;

// Save gallery order to API
async function saveGalleryOrder(customMsg) {
  try {
    const res = await fetch('/api/wedding', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...weddingData, gallery: weddingData.gallery })
    });
    if (res.ok) {
      showToast(customMsg || 'បានប្តូរលំដាប់រូបថតជោគជ័យ! (Photo order updated!)');
    } else {
      showToast('មានបញ្ហាក្នុងការរក្សាទុក (Failed to save order)', 'error');
    }
  } catch (err) {
    console.error('Failed to save gallery order:', err);
    showToast('Error saving order', 'error');
  }
}

// Move gallery item by relative direction (-1 for left/up, +1 for right/down)
window.moveGalleryItem = async function(fromIndex, direction) {
  if (!weddingData || !weddingData.gallery) return;
  const toIndex = fromIndex + direction;
  if (toIndex < 0 || toIndex >= weddingData.gallery.length) return;

  const item = weddingData.gallery.splice(fromIndex, 1)[0];
  weddingData.gallery.splice(toIndex, 0, item);

  renderAdminGallery();
  await saveGalleryOrder(`បានរំកិលរូបថតទៅទីតាំង #${toIndex + 1} ជោគជ័យ!`);
};

// Move gallery item straight to the first position
window.moveGalleryItemToTop = async function(fromIndex) {
  if (!weddingData || !weddingData.gallery || fromIndex <= 0) return;

  const item = weddingData.gallery.splice(fromIndex, 1)[0];
  weddingData.gallery.unshift(item);

  renderAdminGallery();
  await saveGalleryOrder('បានដាក់រូបថតទៅដើមគេបង្អស់ (#1) ជោគជ័យ!');
};

// Handle Drag & Drop reorder
window.handleGalleryDrop = async function(fromIndex, toIndex) {
  if (fromIndex === undefined || fromIndex === null || fromIndex === toIndex) return;
  if (!weddingData || !weddingData.gallery) return;
  if (fromIndex < 0 || fromIndex >= weddingData.gallery.length) return;
  if (toIndex < 0 || toIndex >= weddingData.gallery.length) return;

  const item = weddingData.gallery.splice(fromIndex, 1)[0];
  weddingData.gallery.splice(toIndex, 0, item);

  renderAdminGallery();
  await saveGalleryOrder(`បានផ្លាស់ប្តូរទីតាំងរូបថតពី #${fromIndex + 1} ទៅ #${toIndex + 1} ជោគជ័យ!`);
};

// Reverse the entire gallery order
window.reverseGalleryOrder = async function() {
  if (!weddingData || !weddingData.gallery || weddingData.gallery.length <= 1) return;
  if (!confirm('តើអ្នកពិតជាចង់ត្រឡប់លំដាប់រូបថតទាំងអស់មែនទេ? (Reverse order of all photos?)')) return;

  weddingData.gallery.reverse();
  renderAdminGallery();
  await saveGalleryOrder('បានត្រឡប់លំដាប់រូបថតទាំងអស់ជោគជ័យ!');
};

// Randomize (shuffle) the entire gallery order using Fisher-Yates
window.shuffleGalleryOrder = async function() {
  if (!weddingData || !weddingData.gallery || weddingData.gallery.length <= 1) {
    showToast('ត្រូវមានរូបថតយ៉ាងតិច ២ សន្លឹកដើម្បីប្តូរលំដាប់ចៃដន្យ (Need at least 2 photos)');
    return;
  }
  if (!confirm('តើអ្នកពិតជាចង់ប្តូរទីតាំងលំដាប់រូបថតដោយចៃដន្យមែនទេ? (Randomize order of all photos?)')) return;

  const list = weddingData.gallery;
  const beforeIds = list.map((item, idx) => `${item.id || ''}|${item.url || ''}|${idx}`).join(',');

  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }

  // Ensure order visibly changes when length >= 2
  const afterIds = list.map((item, idx) => `${item.id || ''}|${item.url || ''}|${idx}`).join(',');
  if (beforeIds === afterIds && list.length >= 2) {
    [list[0], list[list.length - 1]] = [list[list.length - 1], list[0]];
  }

  renderAdminGallery();
  await saveGalleryOrder('បានប្តូរទីតាំងលំដាប់រូបថតដោយចៃដន្យជោគជ័យ! (Randomized photo order)');
};

// Assign varied romantic Khmer & English captions randomly to all gallery photos
const GALLERY_ROMANTIC_CAPTIONS = [
  { kh: 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម', en: 'Sweet Memories' },
  { kh: 'ក្តីស្រឡាញ់ដ៏ស្មោះស្ម័គ្រ', en: 'Pure & True Love' },
  { kh: 'ចាប់ដៃគ្នាដើរទៅមុខជារៀងរហូត', en: 'Hand in Hand Forever' },
  { kh: 'ស្នាមញញឹមនៃសុភមង្គល', en: 'Smiles of Happiness' },
  { kh: 'បេះដូងពីររួមជាមួយ', en: 'Two Hearts Become One' },
  { kh: 'គ្រាដ៏មានន័យបំផុតក្នុងជីវិត', en: 'Our Most Precious Moment' },
  { kh: 'សន្យាស្រឡាញ់គ្នាដល់ចាស់កោងខ្នង', en: 'Growing Old Together' },
  { kh: 'ស្នេហាដ៏កក់ក្តៅ និងរុងរឿង', en: 'Warm & Radiant Love' },
  { kh: 'ចាប់ផ្តើមជំពូកថ្មីនៃជីវិតគូ', en: 'Beginning Our New Chapter' },
  { kh: 'ពេលវេលាដ៏ស្រស់ស្អាតជាមួយគ្នា', en: 'Beautiful Moments Together' },
  { kh: 'សុភមង្គលពេញបេះដូង', en: 'A Heart Full of Joy' },
  { kh: 'គូព្រេងដ៏ស័ក្តិសម', en: 'Meant to Be Together' },
  { kh: 'ស្នេហ៍អមតៈក្រោមម្លប់ពរជ័យ', en: 'Timeless Blessed Love' },
  { kh: 'ក្តីស្រឡាញ់ឥតប្រែប្រួល', en: 'Unchanging Love' },
  { kh: 'ថ្ងៃដ៏ពិសេសនៃយើងទាំងពីរ', en: 'Our Special Day' },
  { kh: 'អនុស្សាវរីយ៍មុនថ្ងៃមង្គលការ', en: 'Pre-Wedding Cherished Keepsake' },
  { kh: 'រួមសុខរួមទុក្ខជារៀងរហូត', en: 'Through Every Season Together' },
  { kh: 'សុបិនក្លាយជាការពិត', en: 'A Dream Come True' },
  { kh: 'ក្តីសង្ឃឹម និងអនាគតដ៏ភ្លឺស្វាង', en: 'Bright Future Ahead' },
  { kh: 'ស្នេហ៍ពិតមិនសាបសូន្យ', en: 'Endless True Love' }
];

window.randomizeGalleryCaptions = async function() {
  if (!weddingData || !weddingData.gallery || weddingData.gallery.length === 0) {
    showToast('មិនទាន់មានរូបថតក្នុង Gallery នៅឡើយទេ');
    return;
  }
  if (!confirm('តើអ្នកពិតជាចង់ដាក់ចំណងជើងចៃដន្យសម្រាប់រូបថតទាំងអស់មែនទេ? (Assign random romantic captions to all photos?)')) return;

  const pool = [...GALLERY_ROMANTIC_CAPTIONS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  weddingData.gallery = weddingData.gallery.map((item, idx) => {
    const cap = pool[idx % pool.length];
    return { ...item, caption_kh: cap.kh, caption_en: cap.en };
  });

  renderAdminGallery();
  await saveGalleryOrder('បានដាក់ចំណងជើងចៃដន្យសម្រាប់រូបថតទាំងអស់ជោគជ័យ! (Random captions saved)');
};

// Remove duplicate photos from gallery (by URL)
window.removeDuplicateGalleryPhotos = async function() {
  if (!weddingData || !weddingData.gallery || weddingData.gallery.length <= 1) {
    showToast('ពុំមានរូបថតស្ទួនទេ (No photos to deduplicate)');
    return;
  }
  const initialCount = weddingData.gallery.length;
  const seen = new Set();
  const unique = [];

  weddingData.gallery.forEach(item => {
    const key = resolveGoogleDriveUrl(item.url || '').trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      unique.push({
        ...item,
        url: key
      });
    }
  });

  const removed = initialCount - unique.length;
  if (removed === 0) {
    showToast('ពុំមានរូបថតស្ទួនទេ! គ្រប់រូបសុទ្ធតែខុសៗគ្នា (No duplicates found)');
    return;
  }

  weddingData.gallery = unique;
  renderAdminGallery();
  await saveGalleryOrder(`បានសម្អាតរូបថតស្ទួនចំនួន ${removed} រូបដោយជោគជ័យ!`);
};

// Edit gallery caption (Khmer & English)
window.editGalleryCaption = async function(index) {
  if (!weddingData || !weddingData.gallery || !weddingData.gallery[index]) return;
  const img = weddingData.gallery[index];
  const newKh = prompt('ចំណងជើងរូបថតជាភាសាខ្មែរ (Caption KH):', img.caption_kh || 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម');
  if (newKh === null) return;
  const newEn = prompt('ចំណងជើងរូបថតជាភាសាអង់គ្លេស (Caption EN):', img.caption_en || 'Sweet Memories') || newKh;

  img.caption_kh = newKh.trim();
  img.caption_en = newEn.trim();

  renderAdminGallery();
  await saveGalleryOrder('បានកែប្រែចំណងជើងរូបថតជោគជ័យ!');
};

// Render Gallery in Admin
function renderAdminGallery() {
  const container = document.getElementById('admin-gallery-grid');
  if (!container) return;
  container.innerHTML = '';
  if (!weddingData || !weddingData.gallery || weddingData.gallery.length === 0) {
    container.innerHTML = `
      <div class="col-span-2 md:col-span-4 p-8 text-center bg-[#FAF6ED] rounded-2xl border-2 border-dashed border-[#E5D5BC]">
        <p class="text-sm font-semibold text-[#1E4833] mb-1">មិនទាន់មានរូបថតក្នុង Gallery នៅឡើយទេ</p>
        <p class="text-xs text-[#7A6F68]">សូមចុចប៊ូតុង "📷 ជ្រើសរើសរូបថត Upload" ខាងលើដើម្បីចាប់ផ្តើម</p>
      </div>
    `;
    return;
  }

  const total = weddingData.gallery.length;

  weddingData.gallery.forEach((img, index) => {
    const isFirst = index === 0;
    const isLast = index === total - 1;

    const el = document.createElement('div');
    el.className = 'gallery-admin-card relative rounded-2xl overflow-hidden border-2 border-[#E5D5BC] hover:border-[#1E4833] group aspect-4/5 shadow-xs transition-all duration-200 select-none cursor-grab active:cursor-grabbing bg-gray-100 flex flex-col justify-between';
    el.setAttribute('draggable', 'true');
    el.setAttribute('data-index', index);

    const displayUrl = resolveGoogleDriveUrl(img.url);

    el.innerHTML = `
      <!-- Thumbnail Image -->
      <img src="${escapeHTML(displayUrl)}" alt="${escapeHTML(img.caption_kh || 'Gallery')}" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg'; this.classList.add('opacity-60');" class="w-full h-full object-cover pointer-events-none absolute inset-0" loading="lazy">

      <!-- Top Bar: Order Badge and Drag Grip -->
      <div class="relative z-10 p-2 flex items-center justify-between pointer-events-none">
        <span class="px-2.5 py-1 bg-black/75 backdrop-blur-xs text-white text-[11px] font-bold rounded-lg shadow-md border border-white/20 flex items-center gap-1.5">
          <span class="text-amber-300 font-mono">⋮⋮ #${index + 1}</span>
        </span>
        <span class="text-[10px] text-white/90 bg-[#1E4833]/90 px-2 py-0.5 rounded-md font-khmer-body shadow-xs opacity-0 group-hover:opacity-100 transition-opacity">
          អូសប្តូរទីតាំង
        </span>
      </div>

      <!-- Bottom Controls Bar -->
      <div class="relative z-10 bg-gradient-to-t from-black/90 via-black/70 to-transparent pt-6 pb-2 px-2 flex flex-col gap-1.5">
        <!-- Caption Preview -->
        <p class="text-white text-[11px] font-medium truncate px-1 drop-shadow-xs" title="${escapeHTML(img.caption_kh || '')}">
          ${escapeHTML(img.caption_kh || '(គ្មានចំណងជើង)')}
        </p>

        <!-- Action Buttons Row -->
        <div class="flex items-center justify-between gap-1 pt-1 border-t border-white/20">
          <!-- Direction Buttons -->
          <div class="flex items-center gap-1">
            <button type="button" onclick="moveGalleryItem(${index}, -1)" ${isFirst ? 'disabled class="opacity-25 cursor-not-allowed text-gray-400 p-1.5 rounded-lg bg-black/40 text-xs"' : 'class="p-1.5 bg-white/95 hover:bg-white text-[#1E4833] rounded-lg text-xs font-bold shadow-xs transition hover:scale-110 active:scale-95 cursor-pointer" title="រំកិលទៅមុខ (Move Left)"'} aria-label="Move Left">
              ◀
            </button>
            <button type="button" onclick="moveGalleryItem(${index}, 1)" ${isLast ? 'disabled class="opacity-25 cursor-not-allowed text-gray-400 p-1.5 rounded-lg bg-black/40 text-xs"' : 'class="p-1.5 bg-white/95 hover:bg-white text-[#1E4833] rounded-lg text-xs font-bold shadow-xs transition hover:scale-110 active:scale-95 cursor-pointer" title="រំកិលទៅក្រោយ (Move Right)"'} aria-label="Move Right">
              ▶
            </button>
            ${!isFirst ? `
              <button type="button" onclick="moveGalleryItemToTop(${index})" class="px-2 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-[10px] font-bold shadow-xs transition hover:scale-105 active:scale-95 cursor-pointer" title="រំកិលទៅមុខគេបង្អស់ (Move to #1)">
                ⏮ ដើម
              </button>
            ` : ''}
          </div>

          <!-- Edit & Delete -->
          <div class="flex items-center gap-1">
            <button type="button" onclick="editGalleryCaption(${index})" class="p-1.5 bg-white/95 hover:bg-white text-[#1E4833] rounded-lg shadow-xs transition hover:scale-110 active:scale-95 cursor-pointer" title="កែប្រែចំណងជើង (Edit Caption)">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>
            </button>
            <button type="button" onclick="deleteGalleryItem(${index})" class="p-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg shadow-xs transition hover:scale-110 active:scale-95 cursor-pointer" title="លុបរូបថត (Delete Photo)">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;

    // Drag and Drop Events
    el.addEventListener('dragstart', (e) => {
      draggedGalleryIndex = index;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(index));
      setTimeout(() => el.classList.add('opacity-40', 'scale-95', 'ring-4', 'ring-[#1E4833]'), 0);
    });

    el.addEventListener('dragend', () => {
      el.classList.remove('opacity-40', 'scale-95', 'ring-4', 'ring-[#1E4833]');
      document.querySelectorAll('.gallery-admin-card').forEach(card => {
        card.classList.remove('border-[#1E4833]', 'scale-[1.03]', 'ring-4', 'ring-amber-400');
      });
      draggedGalleryIndex = null;
    });

    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (draggedGalleryIndex !== null && draggedGalleryIndex !== index) {
        el.classList.add('border-[#1E4833]', 'scale-[1.03]', 'ring-4', 'ring-amber-400');
      }
    });

    el.addEventListener('dragleave', () => {
      el.classList.remove('border-[#1E4833]', 'scale-[1.03]', 'ring-4', 'ring-amber-400');
    });

    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('border-[#1E4833]', 'scale-[1.03]', 'ring-4', 'ring-amber-400');
      const fromIdx = draggedGalleryIndex !== null ? draggedGalleryIndex : parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (!isNaN(fromIdx) && fromIdx !== index) {
        handleGalleryDrop(fromIdx, index);
      }
    });

    container.appendChild(el);
  });
}

// Load wishes in admin
async function loadWishes() {
  const container = document.getElementById('admin-wishes-list');
  if (container) {
    container.innerHTML = `
      <div class="p-8 text-center text-[#7A6F68] flex items-center justify-center gap-2.5">
        <svg class="animate-spin h-5 w-5 text-[#C5A059]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <span class="text-xs font-medium">កំពុងផ្ទុកពាក្យជូនពរ... (Loading wishes...)</span>
      </div>
    `;
  }
  const dashWishes = document.getElementById('dash-recent-wishes');
  if (dashWishes && (!wishesList || wishesList.length === 0)) {
    dashWishes.innerHTML = `
      <div class="p-6 text-center text-[#7A6F68] flex items-center justify-center gap-2">
        <svg class="animate-spin h-4 w-4 text-[#C5A059]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <span class="text-xs font-medium">កំពុងផ្ទុក... (Loading...)</span>
      </div>
    `;
  }
  try {
    const res = await fetch('/api/wishes');
    if (!res.ok) {
      if (container) {
        container.innerHTML = '<p class="p-6 text-center text-xs text-rose-500">បរាជ័យក្នុងការទាញយកពាក្យជូនពរ (Failed to load wishes)</p>';
      }
      return;
    }
    wishesList = await res.json();
    renderDashboardRecentWishes();
    if (!container) return;
    container.innerHTML = '';

    if (wishesList.length === 0) {
      container.innerHTML = `<p class="p-6 text-center text-xs text-[#7A6F68]">មិនទាន់មានសារជូនពរនៅឡើយទេ</p>`;
      return;
    }

    wishesList.forEach(w => {
      const el = document.createElement('div');
      el.className = 'p-4 rounded-2xl bg-[#FAF7F2] border border-[#E5D5BC] flex items-start justify-between gap-4';
      el.innerHTML = `
        <div>
          <div class="flex items-center gap-2 mb-1">
            <span class="font-bold text-xs text-[#4E3227]">${escapeHTML(w.guestName)}</span>
            <span class="text-[10px] text-[#C5A059] px-2 py-0.5 bg-white rounded-full border border-[#E5D5BC]">${escapeHTML(w.relationship || '')}</span>
          </div>
          <p class="text-xs text-[#2C2420]">${escapeHTML(w.message)}</p>
        </div>
        <button onclick="deleteWish('${w.id}')" class="text-gray-400 hover:text-red-600 p-1 cursor-pointer" title="Delete">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>
      `;
      container.appendChild(el);
    });
  } catch (err) {
    console.error('Failed to load wishes:', err);
    if (container) {
      container.innerHTML = '<p class="p-6 text-center text-xs text-rose-500">បរាជ័យក្នុងការទាញយកពាក្យជូនពរ</p>';
    }
  }
}

// User Profile & Management
function renderCurrentUserInfo() {
  if (!currentUser) return;
  const initialEl = document.getElementById('user-avatar-initial');
  const nameEl = document.getElementById('user-display-name');
  const roleEl = document.getElementById('user-role-badge');
  if (initialEl) initialEl.textContent = (currentUser.displayName || currentUser.username || 'A').charAt(0).toUpperCase();
  if (nameEl) nameEl.textContent = currentUser.displayName || currentUser.username;
  if (roleEl) roleEl.textContent = currentUser.role === 'superadmin' ? 'Super Admin' : 'Editor';
}

async function loadUsers() {
  const tbody = document.getElementById('users-table-body');
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="p-8 text-center text-[#7A6F68]">
          <div class="inline-flex items-center justify-center gap-2.5">
            <svg class="animate-spin h-5 w-5 text-[#C5A059]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span class="text-xs font-medium">កំពុងផ្ទុកបញ្ជីអ្នកប្រើប្រាស់... (Loading users...)</span>
          </div>
        </td>
      </tr>
    `;
  }
  try {
    const token = localStorage.getItem('admin_token');
    const headers = token ? { 'Authorization': 'Bearer ' + token } : {};
    const res = await fetch('/api/users', { headers });
    if (!res.ok) {
      if (res.status === 403) {
        renderUsers([], false);
      } else if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="5" class="p-6 text-center text-rose-500 text-xs">
              <div class="flex flex-col items-center justify-center gap-2">
                <span>បរាជ័យក្នុងការទាញយកអ្នកប្រើប្រាស់</span>
                <button type="button" onclick="loadUsers()" class="px-3 py-1 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50 transition cursor-pointer">
                  🔄 ព្យាយាមម្តងទៀត
                </button>
              </div>
            </td>
          </tr>
        `;
      }
      return;
    }
    const data = await res.json();
    usersList = Array.isArray(data) ? data : [];
    renderUsers(usersList, true);
  } catch (err) {
    console.error('Failed to load users:', err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="p-6 text-center text-rose-500 text-xs">
            <div class="flex flex-col items-center justify-center gap-2">
              <span>បរាជ័យក្នុងការទាញយកអ្នកប្រើប្រាស់</span>
              <button type="button" onclick="loadUsers()" class="px-3 py-1 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50 transition cursor-pointer">
                🔄 ព្យាយាមម្តងទៀត
              </button>
            </div>
          </td>
        </tr>
      `;
    }
  }
}
window.loadUsers = loadUsers;

function renderUsers(users, isSuperAdmin) {
  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';

  try {
    if (!isSuperAdmin) {
      if (currentUser) {
        const linkedAcc = (tgUserLoginFlow.accounts || []).find(a => a.connected && a.ownerUserId === currentUser.id);
        const tgBadge = linkedAcc
          ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">🟢 ${escapeHTML(linkedAcc.username ? '@' + linkedAcc.username : (linkedAcc.phone || linkedAcc.label))}</span>`
          : '<span class="text-[11px] text-gray-400">⚪ មិនទាន់ភ្ជាប់</span>';
        const safeSelfName = escapeHTML(currentUser.displayName || currentUser.username || '').replace(/'/g, "\\'");
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="p-3">
            <div class="flex items-center gap-2">
              <span class="w-8 h-8 rounded-full bg-[#4E3227] text-white flex items-center justify-center font-bold text-xs">${escapeHTML((currentUser.displayName || 'A').charAt(0).toUpperCase())}</span>
              <div>
                <span class="font-bold text-[#4E3227] block">${escapeHTML(currentUser.displayName || currentUser.username)}</span>
                <span class="text-[11px] text-[#7A6F68]">@${escapeHTML(currentUser.username)}</span>
              </div>
            </div>
          </td>
          <td class="p-3">
            <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-800 uppercase">${escapeHTML(currentUser.role)}</span>
          </td>
          <td class="p-3">${tgBadge}</td>
          <td class="p-3 text-[#7A6F68]">បច្ចុប្បន្ន (Active Now)</td>
          <td class="p-3 text-right">
            <div class="flex items-center justify-end gap-1.5">
              <button type="button" onclick="connectTelegramForUser('${currentUser.id}', '${safeSelfName}')" class="px-2.5 py-1 text-xs font-semibold text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-lg border border-sky-200 transition cursor-pointer">
                📱 ភ្ជាប់ Telegram
              </button>
              <button onclick="openChangePasswordModal('${currentUser.id}', true)" class="px-2.5 py-1 text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-lg border border-amber-200 transition cursor-pointer">
                🔑 ប្តូរពាក្យសម្ងាត់
              </button>
            </div>
          </td>
        `;
        tbody.appendChild(tr);
      }
      populateTelegramOwnerUserSelect([currentUser].filter(Boolean));
      return;
    }

    if (!Array.isArray(users) || users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-gray-400">មិនមានទិន្នន័យអ្នកប្រើប្រាស់</td></tr>';
      return;
    }

    populateTelegramOwnerUserSelect(users);

    users.forEach(u => {
      const isMe = currentUser && currentUser.id === u.id;
      const roleBadge = u.role === 'superadmin' 
        ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-purple-100 text-purple-800">👑 Super Admin</span>'
        : '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-800">✏️ Editor</span>';

      const linkedAcc = (tgUserLoginFlow.accounts || []).find(a => a.connected && a.ownerUserId === u.id);
      const tgBadge = linkedAcc
        ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">🟢 ${escapeHTML(linkedAcc.username ? '@' + linkedAcc.username : (linkedAcc.phone || linkedAcc.label))}</span>`
        : '<span class="text-[11px] text-gray-400">⚪ មិនទាន់ភ្ជាប់</span>';
      const safeUserName = escapeHTML(u.displayName || u.username || '').replace(/'/g, "\\'");

      const lastLoginStr = u.lastLogin ? new Date(u.lastLogin).toLocaleString('km-KH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'មិនទាន់ចូល (Never)';

      const tr = document.createElement('tr');
      tr.className = 'hover:bg-gray-50/80 transition';
      tr.innerHTML = `
        <td class="p-3">
          <div class="flex items-center gap-2">
            <div class="w-8 h-8 rounded-full bg-[#4E3227] text-white flex items-center justify-center font-bold text-xs shadow-xs">
              ${escapeHTML((u.displayName || u.username || 'A').charAt(0).toUpperCase())}
            </div>
            <div>
              <div class="flex items-center gap-1.5">
                <span class="font-bold text-[#4E3227]">${escapeHTML(u.displayName || u.username)}</span>
                ${isMe ? '<span class="px-1.5 py-0.2 rounded text-[10px] bg-green-100 text-green-700 font-bold">You</span>' : ''}
              </div>
              <span class="text-[11px] text-[#7A6F68]">@${escapeHTML(u.username)}</span>
            </div>
          </div>
        </td>
        <td class="p-3">${roleBadge}</td>
        <td class="p-3">${tgBadge}</td>
        <td class="p-3 text-[#7A6F68]">${lastLoginStr}</td>
        <td class="p-3 text-right">
          <div class="flex items-center justify-end gap-1.5">
            <button type="button" onclick="connectTelegramForUser('${u.id}', '${safeUserName}')" class="px-2.5 py-1 text-xs font-semibold text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-lg border border-sky-200 transition cursor-pointer" title="ភ្ជាប់គណនី Telegram ផ្ទាល់ខ្លួន">
              📱 ភ្ជាប់ Telegram
            </button>
            <button onclick="openChangePasswordModal('${u.id}', ${isMe})" class="px-2.5 py-1 text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 rounded-lg border border-amber-200 transition cursor-pointer" title="ប្តូរពាក្យសម្ងាត់">
              🔑 ប្តូរពាក្យសម្ងាត់
            </button>
            ${!isMe ? `
              <button onclick="deleteUser('${u.id}', '${escapeHTML(u.username)}')" class="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 transition cursor-pointer" title="លុបគណនី">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            ` : ''}
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error rendering users:', err);
    tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-rose-500">មានបញ្ហាក្នុងការបង្ហាញអ្នកប្រើប្រាស់</td></tr>';
  }
}

// Form listeners
function initFormListeners() {
  // Search & Filters
  document.getElementById('guest-search').addEventListener('input', renderGuestsTable);
  document.getElementById('guest-filter-status').addEventListener('change', renderGuestsTable);
  document.getElementById('guest-filter-side').addEventListener('change', renderGuestsTable);

  // Theme Selection Grid
  renderThemeSelectionGrid();



  const saveThemeBtn = document.getElementById('btn-save-theme-config');
  if (saveThemeBtn) {
    saveThemeBtn.addEventListener('click', async () => {
      setButtonLoading(saveThemeBtn, true, 'កំពុងរក្សាទុក...');
      try {
        if (!weddingData) {
          const initRes = await fetch('/api/wedding?_t=' + Date.now(), { cache: 'no-store' });
          if (initRes.ok) weddingData = await initRes.json();
        }
        if (!weddingData) {
          showToast('ទិន្នន័យកំពុងផ្ទុក សូមព្យាយាមម្តងទៀត!', 'error');
          return;
        }
        const nextTheme = readThemeConfigFromUI();
        const payload = { ...weddingData, theme: nextTheme };
        const res = await fetch('/api/wedding', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const result = await res.json().catch(() => ({}));
          weddingData = result.data || payload;
          populateThemeConfigUI(weddingData.theme);
          if (result.sheetsSynced === false) {
            showToast(`⚠️ រក្សាទុកក្នុង Server រួចរាល់ តែ Google Sheet មានបញ្ហា: ${result.sheetsError || 'Sync failed'} — សូម Update Google Apps Script`, 'error');
          } else {
            showToast('✓ បានរក្សាទុក Theme ជោគជ័យ!');
          }
        } else {
          const errData = await res.json().catch(() => ({}));
          showToast(errData.error || 'មិនអាចរក្សាទុក Theme បានទេ', 'error');
        }
      } catch (err) {
        console.error('Failed to save theme:', err);
        showToast('មានបញ្ហាក្នុងការរក្សាទុក Theme', 'error');
      } finally {
        setButtonLoading(saveThemeBtn, false);
      }
    });
  }

  // Wedding settings save
  document.getElementById('wedding-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');

    try {
      const themeObj = readThemeConfigFromUI();
      const updated = {
        ...weddingData,
        theme: {
          ...themeObj
        },
        wedding: {
          ...weddingData.wedding,
          groom: {
            ...weddingData.wedding.groom,
            name_kh: document.getElementById('groom-name-kh').value.trim(),
            name_en: document.getElementById('groom-name-en').value.trim(),
            father_kh: document.getElementById('groom-father-kh').value.trim(),
            mother_kh: document.getElementById('groom-mother-kh').value.trim(),
            photo: document.getElementById('groom-photo').value.trim()
          },
          bride: {
            ...weddingData.wedding.bride,
            name_kh: document.getElementById('bride-name-kh').value.trim(),
            name_en: document.getElementById('bride-name-en').value.trim(),
            father_kh: document.getElementById('bride-father-kh').value.trim(),
            mother_kh: document.getElementById('bride-mother-kh').value.trim(),
            photo: document.getElementById('bride-photo').value.trim()
          },
          couple_photo: document.getElementById('couple-photo-url').value.trim(),
          quote_kh: document.getElementById('quote-kh').value.trim(),
          quote_en: document.getElementById('quote-en').value.trim(),
          event_date: document.getElementById('event-datetime').value,
          date_solar_kh: document.getElementById('date-solar-kh').value.trim(),
          date_lunar_kh: document.getElementById('date-lunar-kh').value.trim(),
          venue_name_kh: document.getElementById('venue-name-kh').value.trim(),
          venue_address_kh: document.getElementById('venue-address-kh').value.trim(),
          map_url: document.getElementById('map-url').value.trim(),
          map_embed: document.getElementById('map-embed-url').value.trim(),
          music_url: document.getElementById('music-url').value.trim(),
          video_embed: ''
        }
      };

      const res = await fetch('/api/wedding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated)
      });
      if (res.ok) {
        showToast('✓ បានរក្សាទុកព័ត៌មានមង្គលការដោយជោគជ័យ!');
        await loadWeddingData();
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(`⚠️ បរាជ័យក្នុងការរក្សាទុក៖ ${err.error || res.statusText || 'Error saving'}`);
      }
    } catch (err) {
      console.error('Save error:', err);
      showToast(`⚠️ បញ្ហាបណ្តាញក្នុងការរក្សាទុក (Network Error): ${err.message}`);
    } finally {
      setButtonLoading(submitBtn, false);
    }
  });

  // Digital Gift settings save
  document.getElementById('digital-gift-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');

    try {
      const dg = {
        ...weddingData.digital_gift,
        groom_account: {
          bank_name: document.getElementById('dg-groom-bank').value.trim(),
          account_name: document.getElementById('dg-groom-name').value.trim(),
          account_number: document.getElementById('dg-groom-acc').value.trim(),
          qr_image: document.getElementById('dg-groom-qr').value.trim()
        },
        bride_account: {
          bank_name: document.getElementById('dg-bride-bank').value.trim(),
          account_name: document.getElementById('dg-bride-name').value.trim(),
          account_number: document.getElementById('dg-bride-acc').value.trim(),
          qr_image: document.getElementById('dg-bride-qr').value.trim()
        }
      };

      const res = await fetch('/api/wedding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...weddingData, digital_gift: dg })
      });
      if (res.ok) {
        showToast('បានរក្សាទុកព័ត៌មានចងដៃ KHQR ជោគជ័យ!');
        await loadWeddingData();
      } else {
        showToast('បរាជ័យក្នុងការរក្សាទុក');
      }
    } catch (err) {
      console.error('Save digital gift error:', err);
      showToast('មានបញ្ហាក្នុងការរក្សាទុក');
    } finally {
      setButtonLoading(submitBtn, false);
    }
  });

  // Save guest modal
  document.getElementById('form-save-guest').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('btn-modal-save-guest') || (e.target && e.target.querySelector('button[type="submit"]'));
    setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');
    const id = document.getElementById('modal-guest-id').value;
    const payload = {
      name: document.getElementById('modal-guest-name').value.trim(),
      name_en: document.getElementById('modal-guest-name-en').value.trim(),
      slug: document.getElementById('modal-guest-slug') ? document.getElementById('modal-guest-slug').value.trim() : '',
      side: document.getElementById('modal-guest-side').value,
      category: document.getElementById('modal-guest-category').value,
      phone: document.getElementById('modal-guest-phone').value.trim(),
      pax_allowed: document.getElementById('modal-guest-pax').value,
      telegram_username: (document.getElementById('modal-guest-tg-username')?.value || '').trim()
    };

    try {
      const token = localStorage.getItem('admin_token');
      const headers = {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': 'Bearer ' + token } : {})
      };

      const minLoadingWait = new Promise(r => setTimeout(r, 450));
      let resPromise;
      if (id) {
        resPromise = fetch(`/api/guests/${id}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify(payload)
        });
      } else {
        resPromise = fetch('/api/guests', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        });
      }
      const [res] = await Promise.all([resPromise, minLoadingWait]);

      if (res.ok) {
        const savedData = await res.json().catch(() => ({}));
        if (submitBtn) {
          submitBtn.innerHTML = `
            <span class="inline-flex items-center justify-center gap-2">
              <span>✓ បានរក្សាទុកជោគជ័យ!</span>
            </span>
          `;
          submitBtn.classList.remove('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          submitBtn.classList.add('bg-emerald-600', 'text-white');
        }
        showToast('បានរក្សាទុកភ្ញៀវជោគជ័យ!');
        
        // Immediately update in-memory guestList and re-render table
        if (savedData && savedData.guest) {
          if (!Array.isArray(guestList)) guestList = [];
          if (id) {
            const idx = guestList.findIndex(x => String(x.id) === String(id));
            if (idx !== -1) {
              guestList[idx] = savedData.guest;
            } else {
              guestList.push(savedData.guest);
            }
          } else {
            guestList.unshift(savedData.guest);
          }
          renderGuestsTable();
        }

        closeModals();
        setButtonLoading(submitBtn, false);
        if (submitBtn) {
          submitBtn.classList.remove('bg-emerald-600');
          submitBtn.classList.add('bg-[#4E3227]', 'hover:bg-[#6E4939]');
        }
        loadGuests().catch(console.warn);
        loadStats().catch(console.warn);
      } else {
        const errData = await res.json().catch(() => ({}));
        showToast('បរាជ័យ៖ ' + (errData.error || 'Failed to save guest'));
        alert('❌ មិនអាចរក្សាទុកភ្ញៀវបានឡើយ៖\n\n' + (errData.error || 'Server error'));
        setButtonLoading(submitBtn, false);
      }
    } catch (err) {
      console.error('Save guest error:', err);
      showToast('បរាជ័យក្នុងការតភ្ជាប់ទៅកាន់ម៉ាស៊ីនមេ');
      setButtonLoading(submitBtn, false);
    }
  });

  // Auto-fill Short Link Slug from English Name (spaces replaced with -)
  const guestNameEnInput = document.getElementById('modal-guest-name-en');
  const guestSlugInput = document.getElementById('modal-guest-slug');
  if (guestNameEnInput && guestSlugInput) {
    guestNameEnInput.addEventListener('input', () => {
      if (!isSlugManuallyEdited || !guestSlugInput.value.trim()) {
        guestSlugInput.value = slugify(guestNameEnInput.value);
      }
    });

    guestSlugInput.addEventListener('input', () => {
      isSlugManuallyEdited = Boolean(guestSlugInput.value.trim());
    });

    guestSlugInput.addEventListener('blur', () => {
      if (guestSlugInput.value.trim()) {
        guestSlugInput.value = slugify(guestSlugInput.value);
      }
    });
  }

  // Bulk import guests
  document.getElementById('form-bulk-import').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('btn-modal-save-bulk') || (e.target && e.target.querySelector('button[type="submit"]'));
    setButtonLoading(submitBtn, true, 'កំពុងបញ្ចូលភ្ញៀវ... (Importing...)');
    const names = document.getElementById('bulk-names').value;
    const side = document.getElementById('bulk-side').value;
    const category = document.getElementById('bulk-category').value;
    const pax_allowed = document.getElementById('bulk-pax').value;

    try {
      const minWait = new Promise(r => setTimeout(r, 450));
      const resPromise = fetch('/api/guests/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names, side, category, pax_allowed })
      });
      const [res] = await Promise.all([resPromise, minWait]);

      if (res.ok) {
        const d = await res.json();
        if (submitBtn) {
          submitBtn.innerHTML = `<span>✓ បានបញ្ចូល ${d.count} នាក់ជោគជ័យ!</span>`;
          submitBtn.classList.remove('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          submitBtn.classList.add('bg-emerald-600', 'text-white');
        }
        showToast(`បានបញ្ចូលភ្ញៀវចំនួន ${d.count} នាក់ជោគជ័យ!`);
        loadGuests().catch(console.warn);
        loadStats().catch(console.warn);
        setTimeout(() => {
          closeModals();
          setButtonLoading(submitBtn, false);
          if (submitBtn) {
            submitBtn.classList.remove('bg-emerald-600');
            submitBtn.classList.add('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          }
        }, 400);
      } else {
        const errData = await res.json().catch(() => ({}));
        showToast('បរាជ័យ៖ ' + (errData.error || 'Failed to import guests'));
        setButtonLoading(submitBtn, false);
      }
    } catch (err) {
      console.error('Error importing bulk guests:', err);
      showToast('មានបញ្ហាបណ្តាញក្នុងការបញ្ចូលភ្ញៀវ');
      setButtonLoading(submitBtn, false);
    }
  });

  // Logout
  document.getElementById('btn-logout').addEventListener('click', async () => {
    const token = localStorage.getItem('admin_token');
    await fetch('/api/auth/logout', { 
      method: 'POST',
      headers: token ? { 'Authorization': 'Bearer ' + token } : {}
    });
    localStorage.removeItem('admin_token');
    document.cookie = 'admin_token=; path=/; max-age=0; SameSite=Lax';
    window.location.href = '/login';
  });

  // Color preset selector (legacy fallback)
  document.querySelectorAll('input[name="preset-color"]').forEach(r => {
    r.addEventListener('change', (e) => {
      const el = document.getElementById('setting-primary-color');
      if (el) el.value = e.target.value;
    });
  });

  // Add agenda item button - opens modal
  const btnAddAgenda = document.getElementById('btn-add-agenda-item');
  if (btnAddAgenda) {
    btnAddAgenda.addEventListener('click', () => {
      openAddAgendaModal();
    });
  }

  // Save Agenda Form in Modal
  const formSaveAgenda = document.getElementById('form-save-agenda');
  if (formSaveAgenda) {
    formSaveAgenda.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById('btn-modal-save-agenda') || formSaveAgenda.querySelector('button[type="submit"]');
      setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');
      const idx = parseInt(document.getElementById('modal-agenda-index').value, 10);
      const existingId = document.getElementById('modal-agenda-id').value;

      const itemData = {
        id: existingId ? Number(existingId) : Date.now(),
        time: document.getElementById('modal-agenda-time').value.trim(),
        period: document.getElementById('modal-agenda-period').value,
        title_kh: document.getElementById('modal-agenda-title-kh').value.trim(),
        title_en: document.getElementById('modal-agenda-title-en').value.trim(),
        desc_kh: document.getElementById('modal-agenda-desc-kh').value.trim(),
        desc_en: document.getElementById('modal-agenda-desc-en').value.trim(),
        location_kh: document.getElementById('modal-agenda-location-kh').value.trim(),
        location_en: document.getElementById('modal-agenda-location-kh').value.trim(),
        icon: document.getElementById('modal-agenda-icon').value
      };

      const newAgenda = [...(weddingData.agenda || [])];
      if (idx >= 0 && idx < newAgenda.length) {
        newAgenda[idx] = itemData;
      } else {
        newAgenda.push(itemData);
      }

      weddingData.agenda = newAgenda;
      renderAdminAgenda();

      try {
        const minWait = new Promise(r => setTimeout(r, 450));
        const resPromise = fetch('/api/wedding', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...weddingData, agenda: newAgenda })
        });
        const [res] = await Promise.all([resPromise, minWait]);

        if (res.ok) {
          if (submitBtn) {
            submitBtn.innerHTML = `
              <span class="inline-flex items-center justify-center gap-2">
                <span>✓ បានរក្សាទុកជោគជ័យ!</span>
              </span>
            `;
            submitBtn.classList.remove('bg-[#4E3227]', 'hover:bg-[#6E4939]');
            submitBtn.classList.add('bg-emerald-600', 'text-white');
          }
          closeModals();
          setButtonLoading(submitBtn, false);
          if (submitBtn) {
            submitBtn.classList.remove('bg-emerald-600');
            submitBtn.classList.add('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          }
          showToast(idx >= 0 ? 'បានកែប្រែកម្មវិធីជោគជ័យ!' : 'បានបន្ថែមកម្មវិធីជោគជ័យ!');
          loadWeddingData().catch(console.warn);
        } else {
          showToast('បរាជ័យក្នុងការរក្សាទុក');
          setButtonLoading(submitBtn, false);
        }
      } catch (err) {
        console.error('Error saving agenda:', err);
        showToast('មានបញ្ហាក្នុងការរក្សាទុក');
        setButtonLoading(submitBtn, false);
      }
    });
  }

  // Add gallery item button
  document.getElementById('btn-add-gallery-item').addEventListener('click', async () => {
    const rawUrl = prompt('សូមបញ្ចូល Image URL ឬ Google Drive Link:', '');
    if (!rawUrl || !rawUrl.trim()) return;
    const url = resolveGoogleDriveUrl(rawUrl.trim());

    // Deduplication check
    const currentList = weddingData.gallery || [];
    if (currentList.some(item => resolveGoogleDriveUrl(item.url || '').trim() === url)) {
      showToast('រូបថតនេះមានក្នុង Gallery រួចហើយ (Photo already exists)', 'error');
      return;
    }

    const caption_kh = prompt('ចំណងជើងរូបថត (Caption KH):', 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម') || 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម';

    const newGallery = [...currentList, {
      id: Date.now(),
      url,
      caption_kh,
      caption_en: 'Sweet Memories'
    }];

    await fetch('/api/wedding', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...weddingData, gallery: newGallery })
    });
    showToast('បានបន្ថែមកម្រងរូបថតជោគជ័យ!');
    loadWeddingData();
  });

  // Add user submit listener
  const formAddUser = document.getElementById('form-add-user');
  if (formAddUser) {
    formAddUser.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById('btn-modal-save-user') || formAddUser.querySelector('button[type="submit"]');
      setButtonLoading(submitBtn, true, 'កំពុងបង្កើត... (Creating...)');
      const username = document.getElementById('modal-user-username').value.trim();
      const displayName = document.getElementById('modal-user-displayname').value.trim();
      const password = document.getElementById('modal-user-password').value;
      const role = document.getElementById('modal-user-role').value;

      try {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password, role })
        });
        const data = await res.json();
        if (res.ok) {
          if (submitBtn) {
            submitBtn.innerHTML = `<span>✓ បានបង្កើតជោគជ័យ!</span>`;
            submitBtn.classList.remove('bg-[#4E3227]', 'hover:bg-[#6E4939]');
            submitBtn.classList.add('bg-emerald-600', 'text-white');
          }
          closeModals();
          setButtonLoading(submitBtn, false);
          if (submitBtn) {
            submitBtn.classList.remove('bg-emerald-600');
            submitBtn.classList.add('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          }
          showToast('បានបង្កើតគណនី Admin ថ្មីជោគជ័យ!');
          loadUsers().catch(console.warn);
        } else {
          showToast(`⚠️ ${data.error || 'បរាជ័យក្នុងការបង្កើតគណនី'}`);
          setButtonLoading(submitBtn, false);
        }
      } catch (err) {
        showToast('⚠️ បញ្ហាបណ្តាញក្នុងការតភ្ជាប់');
        setButtonLoading(submitBtn, false);
      }
    });
  }

  // Change password submit listener
  const formChangePwd = document.getElementById('form-change-password');
  if (formChangePwd) {
    formChangePwd.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById('btn-modal-save-pwd') || formChangePwd.querySelector('button[type="submit"]');
      const userId = document.getElementById('modal-pwd-user-id').value;
      const currentPassword = document.getElementById('modal-pwd-current') ? document.getElementById('modal-pwd-current').value : '';
      const newPassword = document.getElementById('modal-pwd-new').value;
      const confirmPassword = document.getElementById('modal-pwd-confirm').value;

      if (newPassword !== confirmPassword) {
        showToast('⚠️ ពាក្យសម្ងាត់ផ្ទៀងផ្ទាត់មិនដូចគ្នាទេ!');
        return;
      }

      setButtonLoading(submitBtn, true, 'កំពុងប្តូរពាក្យសម្ងាត់... (Saving...)');
      try {
        const res = await fetch(`/api/users/${userId}/password`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await res.json();
        if (res.ok) {
          if (submitBtn) {
            submitBtn.innerHTML = `<span>✓ បានប្តូរពាក្យសម្ងាត់!</span>`;
            submitBtn.classList.remove('bg-[#4E3227]', 'hover:bg-[#6E4939]');
            submitBtn.classList.add('bg-emerald-600', 'text-white');
          }
          closeModals();
          setButtonLoading(submitBtn, false);
          if (submitBtn) {
            submitBtn.classList.remove('bg-emerald-600');
            submitBtn.classList.add('bg-[#4E3227]', 'hover:bg-[#6E4939]');
          }
          showToast('✓ បានប្តូរពាក្យសម្ងាត់ដោយជោគជ័យ!');
        } else {
          showToast(`⚠️ ${data.error || 'បរាជ័យក្នុងការប្តូរពាក្យសម្ងាត់'}`);
          setButtonLoading(submitBtn, false);
        }
      } catch (err) {
        showToast('⚠️ បញ្ហាបណ្តាញក្នុងការតភ្ជាប់');
        setButtonLoading(submitBtn, false);
      }
    });
  }
}

// Global actions
window.deleteAgendaItem = async function(idx) {
  if (!confirm('តើអ្នកពិតជាចង់លុបកម្មវិធីនេះមែនទេ?')) return;
  const newAgenda = [...weddingData.agenda];
  newAgenda.splice(idx, 1);
  weddingData.agenda = newAgenda;
  renderAdminAgenda();

  try {
    const res = await fetch('/api/wedding', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...weddingData, agenda: newAgenda })
    });
    if (res.ok) {
      showToast('បានលុបកម្មវិធីជោគជ័យ!');
      loadWeddingData();
    }
  } catch (err) {
    console.error('Error deleting agenda:', err);
  }
};

window.deleteGalleryItem = async function(idx) {
  if (!confirm('តើអ្នកពិតជាចង់លុបរូបថតនេះមែនទេ?')) return;
  const newGallery = [...weddingData.gallery];
  newGallery.splice(idx, 1);
  await fetch('/api/wedding', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...weddingData, gallery: newGallery })
  });
  showToast('បានលុបរូបថតជោគជ័យ!');
  loadWeddingData();
};

window.editGuest = async function(id) {
  if (!id) return;

  // Find guest in memory or fetch live from backend
  let g = Array.isArray(guestList) ? guestList.find(x => String(x.id || '').trim() === String(id).trim()) : null;

  if (!g) {
    try {
      const token = localStorage.getItem('admin_token');
      const headers = token ? { 'Authorization': 'Bearer ' + token } : {};
      const res = await fetch(`/api/guests/${id}`, { headers });
      if (res.ok) {
        g = await res.json();
      } else {
        const allRes = await fetch('/api/guests', { headers });
        if (allRes.ok) {
          guestList = await allRes.json();
          g = Array.isArray(guestList) ? guestList.find(x => String(x.id || '').trim() === String(id).trim()) : null;
        }
      }
    } catch (e) {
      console.warn('Failed to fetch guest for edit:', e);
    }
  }

  if (!g) {
    showToast('⚠️ រកមិនឃើញទិន្នន័យភ្ញៀវនេះឡើយ (Guest not found)');
    return;
  }

  const modal = document.getElementById('modal-add-guest');
  if (!modal) return;

  const saveBtn = document.getElementById('btn-modal-save-guest');
  if (saveBtn) setButtonLoading(saveBtn, false);

  const idEl = document.getElementById('modal-guest-id');
  if (idEl) idEl.value = g.id || '';

  const nameEl = document.getElementById('modal-guest-name');
  if (nameEl) nameEl.value = g.name || '';

  const nameEnEl = document.getElementById('modal-guest-name-en');
  if (nameEnEl) nameEnEl.value = g.name_en || '';

  const slugEl = document.getElementById('modal-guest-slug');
  if (slugEl) slugEl.value = g.slug || '';
  isSlugManuallyEdited = Boolean(g.slug);

  const sideEl = document.getElementById('modal-guest-side');
  if (sideEl) sideEl.value = g.side || 'groom';

  const catEl = document.getElementById('modal-guest-category');
  if (catEl) catEl.value = g.category || 'General';

  const phoneEl = document.getElementById('modal-guest-phone');
  if (phoneEl) phoneEl.value = g.phone || '';

  const paxEl = document.getElementById('modal-guest-pax');
  if (paxEl) paxEl.value = g.pax_allowed || 2;

  const tgUserEl = document.getElementById('modal-guest-tg-username');
  if (tgUserEl) tgUserEl.value = g.telegram_username || '';

  const titleEl = document.getElementById('modal-guest-title');
  if (titleEl) titleEl.textContent = 'កែសម្រួលព័ត៌មានភ្ញៀវ (Edit Guest)';

  modal.classList.add('active');
};

window.deleteGuest = async function(id) {
  if (!confirm('តើអ្នកពិតជាចង់លុបភ្ញៀវនេះមែនទេ?')) return;
  await fetch(`/api/guests/${id}`, { method: 'DELETE' });
  showToast('បានលុបភ្ញៀវជោគជ័យ!');
  loadGuests();
  loadStats();
};

window.clearAllGuests = async function() {
  if (!confirm('តើអ្នកពិតជាចង់លុបភ្ញៀវទាំងអស់មែនទេ? សកម្មភាពនេះមិនអាចត្រឡប់វិញបានឡើយ! (Are you sure you want to delete ALL guests?)')) return;
  const btn = document.getElementById('btn-clear-all-guests');
  setButtonLoading(btn, true, 'កំពុងលុប... (Deleting...)');
  try {
    const res = await fetch('/api/guests/all', { method: 'DELETE' });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast('បានលុបភ្ញៀវទាំងអស់ជោគជ័យ!');
      await loadGuests();
      await loadStats();
    } else {
      showToast('បរាជ័យក្នុងការលុបភ្ញៀវទាំងអស់');
    }
  } catch (err) {
    showToast('កំហុសប្រព័ន្ធក្នុងការលុបភ្ញៀវ');
  } finally {
    setButtonLoading(btn, false);
  }
};

window.deleteWish = async function(id) {
  if (!confirm('តើអ្នកពិតជាចង់លុបសារជូនពរនេះមែនទេ?')) return;
  await fetch(`/api/wishes/${id}`, { method: 'DELETE' });
  showToast('បានលុបសារជូនពរ!');
  loadWishes();
  loadStats();
};

window.copyToClipboard = function(text) {
  navigator.clipboard.writeText(text);
  showToast('បានចម្លងតំណភ្ជាប់ជោគជ័យ! (Link copied)');
};

window.openGuestQR = function(url, name) {
  const qrUrl = `/api/qr-code?text=${encodeURIComponent(url)}&width=400&dark=%234E3227`;
  document.getElementById('qr-img-preview').src = qrUrl;
  document.getElementById('qr-guest-title').textContent = name;
  document.getElementById('btn-download-qr').href = qrUrl;
  document.getElementById('modal-qr').classList.add('active');
};

// ================= TELEGRAM QR INVITATION CARD GENERATOR (KHMER FOIL COVER THEME) =================
let currentTgCardState = {
  url: '',
  guestName: '',
  style: 'formal',
  blob: null,
  dataUrl: ''
};

function buildTelegramCardCaption(guestName, guestUrl, style = 'formal') {
  const w = (weddingData && weddingData.wedding) || {};
  const groomKh = (w.groom && w.groom.name_kh) || 'ឡេង ចាន់ណារៈ';
  const brideKh = (w.bride && w.bride.name_kh) || 'នាត ស្រីនិច';
  const dateKh = w.date_solar_kh || 'ថ្ងៃ អាទិត្យ ទី២៥ ខែមករា ឆ្នាំ២០២៧';
  const venueName = w.venue_name_kh || 'គេហដ្ឋានខាងស្រី';

  if (style === 'warm') {
    return [
      `ជម្រាបសួរ ${guestName} 🙏`,
      '',
      `ប្អូនសូមគោរពអញ្ជើញ ${guestName} ចូលរួមពិធីមង្គលការរបស់ប្អូន (${groomKh} & ${brideKh})៖`,
      `📅 ${dateKh} • 🕓 ៤:០០ ល្ងាច`,
      `📍 នៅ${venueName}`,
      `សូមអធ្យាស្រ័យដែលមិនបានជូនធៀបផ្ទាល់។ សង្ឃឹមថានឹងបានជួបជុំគ្នា! 🥂❤️`,
      '',
      `💌 ${guestUrl}`
    ].join('\n');
  }

  if (style === 'friend') {
    return [
      `សួស្តី ${guestName}! ✨💍`,
      '',
      `សូមអញ្ជើញ ${guestName} មកចូលរួមពិធីមង្គលការរបស់ ${groomKh} & ${brideKh} ណា៖`,
      `📅 ${dateKh} • 🕓 ៤:០០ ល្ងាច`,
      `📍 នៅ${venueName}`,
      `សុំទោសដែលផ្ញើធៀបអនឡាញ! កុំភ្លេចមកជួបជុំសប្បាយជាមួយគ្នាណា! 🥳❤️`,
      '',
      `💌 ${guestUrl}`
    ].join('\n');
  }

  // Default: Formal & Respectful (compact enough for t.me/share/url without 400 Bad Request)
  return [
    `🙏 សូមគោរពអញ្ជើញ ${guestName}`,
    '',
    `យើងខ្ញុំ ${groomKh} & ${brideKh} សូមគោរពអញ្ជើញ ${guestName} ចូលរួមជាភ្ញៀវកិត្តិយសក្នុងពិធីមង្គលអាពាហ៍ពិពាហ៍៖`,
    `📅 ${dateKh} • 🕓 ៤:០០ ល្ងាច`,
    `📍 នៅ${venueName}`,
    `សូមអភ័យទោសដែលមិនបានជូនធៀបផ្ទាល់។ សូមអរគុណ! 💐❤️`,
    '',
    `💌 ${guestUrl}`
  ].join('\n');
}

// Build a Telegram t.me/share/url link guaranteed to stay under Telegram nginx's ~2000-char URL limit
function buildSafeTelegramShareUrl(shareUrl, text) {
  const base = `https://t.me/share/url?url=${encodeURIComponent(shareUrl || window.location.origin)}&text=`;
  const maxTotalLen = 2450;
  let candidate = String(text || '').trim();
  let encoded = encodeURIComponent(candidate);

  if (base.length + encoded.length <= maxTotalLen) {
    return base + encoded;
  }

  // Trim line-by-line or character-by-character until safely under limit
  while (candidate.length > 0 && base.length + encoded.length > maxTotalLen - 12) {
    candidate = candidate.slice(0, -5).trim();
    encoded = encodeURIComponent(candidate + '…');
  }
  return base + encoded;
}

window.applyTelegramCaptionStyle = function(style) {
  currentTgCardState.style = style;
  const captionEl = document.getElementById('tg-card-caption');
  if (captionEl && currentTgCardState.url) {
    captionEl.value = buildTelegramCardCaption(currentTgCardState.guestName, currentTgCardState.url, style);
  }
  document.querySelectorAll('#tg-caption-style-btns .tg-style-pill').forEach(btn => {
    const isActive = btn.dataset.style === style;
    btn.classList.toggle('bg-[#8B241A]', isActive);
    btn.classList.toggle('text-white', isActive);
    btn.classList.toggle('border-[#8B241A]', isActive);
    btn.classList.toggle('bg-[#FAF7F2]', !isActive);
    btn.classList.toggle('text-[#4E3227]', !isActive);
    btn.classList.toggle('border-[#E5D5BC]', !isActive);
  });
};

function loadCanvasImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawContainedImage(ctx, img, centerX, topY, maxW, maxH) {
  const scale = Math.min(maxW / img.width, maxH / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, centerX - w / 2, topY, w, h);
  return { w, h };
}

async function generateTelegramInviteCard(guestUrl, guestName) {
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch (_) {}
  }

  const W = 760;
  const H = 1140;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const w = (weddingData && weddingData.wedding) || {};
  const groomKh = (w.groom && w.groom.name_kh) || 'ឡេង ចាន់ណារៈ';
  const brideKh = (w.bride && w.bride.name_kh) || 'នាត ស្រីនិច';
  const dateKh = w.date_solar_kh || 'ថ្ងៃ អាទិត្យ ទី២៥ ខែមករា ឆ្នាំ២០២៧';
  const venueName = w.venue_name_kh || 'គេហដ្ឋានខាងស្រី';
  const venueAddr = w.venue_address_kh || 'ភូមិថ្នល់ ឃុំល្វែងឫស្សី ស្រុកជីក្រែង ខេត្តសៀមរាប';

  // Load our authentic Khmer Foil-Embossed Cover modular assets + burgundy QR code in parallel
  const qrSrc = `/api/qr-code?text=${encodeURIComponent(guestUrl)}&width=520&dark=%238B241A&light=%23FFFFFF`;
  const [bgFrameImg, headerLockupImg, coupleLockupImg, guestBoxImg, qrImg] = await Promise.all([
    loadCanvasImage('/assets/cover/bg-cover-frame.webp').catch(() => null),
    loadCanvasImage('/assets/cover/header-title-lockup.png').catch(() => null),
    loadCanvasImage('/assets/cover/couple-names-lockup.png').catch(() => null),
    loadCanvasImage('/assets/cover/guest-name-box.png').catch(() => null),
    loadCanvasImage(qrSrc)
  ]);

  // 1. Full-bleed Authentic Khmer Foil-Embossed Cover Frame
  if (bgFrameImg) {
    ctx.drawImage(bgFrameImg, 0, 0, W, H);
  } else {
    ctx.fillStyle = '#F3ECE0';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#8B241A';
    ctx.lineWidth = 4;
    ctx.strokeRect(36, 36, W - 72, H - 72);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 2. Ceremonial Header Lockup (Flanking Doves + សិរីមង្គល អាពាហ៍ពិពាហ៍)
  let cursorY = 112;
  if (headerLockupImg) {
    const res = drawContainedImage(ctx, headerLockupImg, W / 2, cursorY, 445, 138);
    cursorY += res.h + 10;
  } else {
    ctx.fillStyle = '#8B241A';
    ctx.font = '700 32px "Moul", serif';
    ctx.fillText('សិរីមង្គល អាពាហ៍ពិពាហ៍', W / 2, cursorY + 46);
    cursorY += 100;
  }

  // 3. Ornate Foil Calligraphy Couple Names Lockup (ចាន់ណារៈ & ស្រីនិច)
  if (coupleLockupImg) {
    const res = drawContainedImage(ctx, coupleLockupImg, W / 2, cursorY, 465, 146);
    cursorY += res.h + 16;
  } else {
    ctx.fillStyle = '#8B241A';
    ctx.font = '700 30px "Moul", serif';
    ctx.fillText(`${groomKh} & ${brideKh}`, W / 2, cursorY + 42);
    cursorY += 96;
  }

  // 4. Formal Invitation Line
  ctx.fillStyle = '#8B241A';
  ctx.font = '700 20px "Moul", "Kantumruy Pro", serif';
  ctx.fillText('សូមគោរពអញ្ជើញ', W / 2, cursorY + 8);
  cursorY += 32;

  // 5. Authentic Hollow Foil Guest Name Cartouche + Live Guest Name
  const boxMaxW = 470;
  const boxMaxH = 74;
  let boxH = 66;
  if (guestBoxImg) {
    const res = drawContainedImage(ctx, guestBoxImg, W / 2, cursorY, boxMaxW, boxMaxH);
    boxH = res.h;
  } else {
    ctx.strokeStyle = '#8B241A';
    ctx.lineWidth = 2;
    drawRoundedRectPath(ctx, (W - 430) / 2, cursorY, 430, boxH, 12);
    ctx.stroke();
  }

  // Auto-fit guest name cleanly inside cartouche
  let nameFontSize = 23;
  ctx.fillStyle = '#8B241A';
  ctx.font = `700 ${nameFontSize}px "Moul", "Kantumruy Pro", serif`;
  while (ctx.measureText(guestName).width > 345 && nameFontSize > 14) {
    nameFontSize -= 1;
    ctx.font = `700 ${nameFontSize}px "Moul", "Kantumruy Pro", serif`;
  }
  ctx.fillText(guestName, W / 2, cursorY + boxH / 2 + 1);
  cursorY += boxH + 24;

  // 6. Centered Burgundy-Gold Framed QR Code Card
  const qrCardSize = 286;
  const qrCardX = (W - qrCardSize) / 2;
  const qrCardY = cursorY;

  // Gold & Burgundy corner brackets around QR card
  const brPad = 12;
  const brLen = 30;
  ctx.strokeStyle = '#8B241A';
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'square';
  ctx.beginPath();
  // Top-left
  ctx.moveTo(qrCardX - brPad, qrCardY - brPad + brLen);
  ctx.lineTo(qrCardX - brPad, qrCardY - brPad);
  ctx.lineTo(qrCardX - brPad + brLen, qrCardY - brPad);
  // Top-right
  ctx.moveTo(qrCardX + qrCardSize + brPad - brLen, qrCardY - brPad);
  ctx.lineTo(qrCardX + qrCardSize + brPad, qrCardY - brPad);
  ctx.lineTo(qrCardX + qrCardSize + brPad, qrCardY - brPad + brLen);
  // Bottom-left
  ctx.moveTo(qrCardX - brPad, qrCardY + qrCardSize + brPad - brLen);
  ctx.lineTo(qrCardX - brPad, qrCardY + qrCardSize + brPad);
  ctx.lineTo(qrCardX - brPad + brLen, qrCardY + qrCardSize + brPad);
  // Bottom-right
  ctx.moveTo(qrCardX + qrCardSize + brPad - brLen, qrCardY + qrCardSize + brPad);
  ctx.lineTo(qrCardX + qrCardSize + brPad, qrCardY + qrCardSize + brPad);
  ctx.lineTo(qrCardX + qrCardSize + brPad, qrCardY + qrCardSize + brPad - brLen);
  ctx.stroke();

  // Soft elevated cream-white QR card
  ctx.save();
  ctx.shadowColor = 'rgba(59, 23, 18, 0.16)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRectPath(ctx, qrCardX, qrCardY, qrCardSize, qrCardSize, 14);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(200, 165, 126, 0.85)';
  ctx.lineWidth = 1.5;
  drawRoundedRectPath(ctx, qrCardX, qrCardY, qrCardSize, qrCardSize, 14);
  ctx.stroke();

  const qrPad = 18;
  ctx.drawImage(qrImg, qrCardX + qrPad, qrCardY + qrPad, qrCardSize - qrPad * 2, qrCardSize - qrPad * 2);

  cursorY = qrCardY + qrCardSize + 36;

  // 7. Wedding Date & Venue Lines (matching Cover Footer)
  ctx.fillStyle = '#3B1712';
  ctx.font = '700 18px "Kantumruy Pro", sans-serif';
  ctx.fillText(`${dateKh} • ម៉ោង ៤:០០ ល្ងាច`, W / 2, cursorY);

  ctx.fillStyle = '#5A2B1D';
  ctx.font = '500 14.5px "Kantumruy Pro", sans-serif';
  const venueLine = venueAddr ? `នៅ${venueName} • ${venueAddr}` : `នៅ${venueName}`;
  ctx.fillText(venueLine, W / 2, cursorY + 30, 510);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const dataUrl = canvas.toDataURL('image/png');
  return { blob, dataUrl };
}

window.openTelegramCardModal = async function(guestUrl, guestName, guestId = '', telegramUsername = '') {
  const modal = document.getElementById('modal-tg-card');
  const subtitle = document.getElementById('tg-card-guest-subtitle');
  const previewImg = document.getElementById('tg-card-preview-img');
  const loadingEl = document.getElementById('tg-card-loading');

  currentTgCardState = { url: guestUrl, guestName, guestId, style: 'formal', blob: null, dataUrl: '', copyStep: 1 };
  updateSmartCopyButtonUI(1);

  if (subtitle) subtitle.textContent = guestName;
  window.applyTelegramCaptionStyle('formal');
  loadTelegramUserStatus();
  const targetInput = document.getElementById('tg-direct-target');
  if (targetInput) targetInput.value = telegramUsername || '';
  if (previewImg) { previewImg.src = ''; previewImg.classList.add('hidden'); }
  if (loadingEl) {
    loadingEl.textContent = 'កំពុងបង្កើតកាត QR... (Generating...)';
    loadingEl.classList.remove('hidden');
  }
  if (modal) modal.classList.add('active');

  try {
    const { blob, dataUrl } = await generateTelegramInviteCard(guestUrl, guestName);
    currentTgCardState.blob = blob;
    currentTgCardState.dataUrl = dataUrl;
    if (previewImg) {
      previewImg.src = dataUrl;
      previewImg.classList.remove('hidden');
    }
    if (loadingEl) loadingEl.classList.add('hidden');
  } catch (err) {
    console.error('Failed to generate Telegram QR Card:', err);
    if (loadingEl) loadingEl.textContent = 'មានបញ្ហាក្នុងការបង្កើតកាត QR (Failed to generate card)';
    showToast('⚠️ មានបញ្ហាក្នុងការបង្កើតកាត QR');
  }
};

async function writeTextToClipboardSafe(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

function updateSmartCopyButtonUI(step) {
  const btn = document.getElementById('btn-tg-card-smart-copy');
  if (!btn) return;
  if (step === 2) {
    btn.classList.remove('bg-[#8B241A]', 'hover:bg-[#6E1912]');
    btn.classList.add('bg-emerald-700', 'hover:bg-emerald-800');
    btn.innerHTML = '<span>2️⃣📋</span><span>ជំហានទី២៖ ចម្លងសារដាក់ Caption (Copy Text)</span>';
  } else {
    btn.classList.remove('bg-emerald-700', 'hover:bg-emerald-800');
    btn.classList.add('bg-[#8B241A]', 'hover:bg-[#6E1912]');
    btn.innerHTML = '<span>1️⃣🖼️</span><span>ជំហានទី១៖ ចម្លងរូបកាត (Copy Image)</span>';
  }
}

window.smartCopyTelegramStep = async function() {
  const step = currentTgCardState.copyStep || 1;
  if (step === 1) {
    const ok = await window.copyTelegramCardImage(true);
    if (ok) {
      currentTgCardState.copyStep = 2;
      updateSmartCopyButtonUI(2);
      showToast('✓ ជំហានទី១៖ បានចម្លងរូបកាត! ចុច Ctrl+V ក្នុង Telegram រួចចុចជំហានទី២ ដើម្បីចម្លងសារ។');
    }
  } else {
    const ok = await window.copyTelegramCardCaption(true);
    if (ok) {
      currentTgCardState.copyStep = 1;
      updateSmartCopyButtonUI(1);
      showToast('✓ ជំហានទី២៖ បានចម្លងសារ! ចុច Ctrl+V ក្នុងប្រអប់ Caption របស់ Telegram រួចផ្ញើ!');
    }
  }
};

window.copyTelegramCardCaption = async function(silent = false) {
  const captionEl = document.getElementById('tg-card-caption');
  const text = captionEl ? captionEl.value.trim() : '';
  if (!text) return false;
  const ok = await writeTextToClipboardSafe(text);
  if (!silent) {
    showToast(ok ? '✓ បានចម្លងសារអញ្ជើញជោគជ័យ! (Text copied)' : '⚠️ មិនអាចចម្លងសារបានទេ');
  }
  return ok;
};

window.copyTelegramCardImage = async function(silent = false) {
  if (!currentTgCardState.blob) {
    showToast('⏳ កំពុងបង្កើតរូបភាព សូមរង់ចាំបន្តិច...');
    return false;
  }
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': currentTgCardState.blob })]);
      if (!silent) {
        showToast('✓ បានចម្លងរូបកាត QR! អាច Paste (Ctrl+V) ផ្ទាល់ក្នុង Telegram បាន។');
      }
      return true;
    }
  } catch (err) {
    console.warn('Image clipboard write failed, falling back to download:', err);
  }
  window.downloadTelegramCard();
  return false;
};

window.downloadTelegramCard = function() {
  if (!currentTgCardState.dataUrl) {
    showToast('⏳ កំពុងបង្កើតរូបភាព សូមរង់ចាំបន្តិច...');
    return;
  }
  const safeFile = (currentTgCardState.guestName || 'guest').replace(/[\\/:*?"<>|]+/g, '_');
  const a = document.createElement('a');
  a.href = currentTgCardState.dataUrl;
  a.download = `invitation-card-${safeFile}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('✓ បានទាញយករូបកាត QR ជោគជ័យ!');
};

// ================= PERSONAL TELEGRAM ACCOUNT (MTPROTO) MULTI-ACCOUNT SWITCHER & DIRECT SEND =================
let tgUserLoginFlow = {
  accountId: '',
  phoneCodeHash: '',
  tempSession: '',
  connected: false,
  activeAccountId: '',
  accounts: []
};

function setTgUserInlineMsg(text, type = 'info') {
  const el = document.getElementById('tg-user-inline-msg');
  if (!el) return;
  if (!text) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.classList.remove('hidden', 'bg-emerald-50', 'text-emerald-800', 'bg-rose-50', 'text-rose-700', 'bg-sky-50', 'text-sky-800', 'bg-amber-50', 'text-amber-800');
  if (type === 'success') el.classList.add('bg-emerald-50', 'text-emerald-800');
  else if (type === 'error') el.classList.add('bg-rose-50', 'text-rose-700');
  else if (type === 'warn') el.classList.add('bg-amber-50', 'text-amber-800');
  else el.classList.add('bg-sky-50', 'text-sky-800');
}

function getSelectedTelegramAccountId() {
  const sel = document.getElementById('tg-sender-account-select');
  return (sel && sel.value) || tgUserLoginFlow.activeAccountId || '';
}

window.openTelegramAccountsSettings = function() {
  const modal = document.getElementById('modal-tg-card');
  if (modal) modal.classList.remove('active');
  const usersTab = document.querySelector('[data-target="tab-users"]');
  if (usersTab) usersTab.click();
  setTimeout(() => {
    const card = document.getElementById('tg-personal-accounts-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 180);
};

function populateTelegramOwnerUserSelect(users) {
  const sel = document.getElementById('tg-user-owner-select');
  if (!sel || !Array.isArray(users)) return;
  const prev = sel.value;
  sel.innerHTML = '<option value="">-- ជ្រើសរើស User (ឬទុកទទេ) --</option>';
  users.forEach(u => {
    if (!u || !u.id) return;
    const opt = document.createElement('option');
    opt.value = u.id;
    opt.textContent = `${u.displayName || u.username} (@${u.username})`;
    if (prev && prev === u.id) opt.selected = true;
    sel.appendChild(opt);
  });
}

window.connectTelegramForUser = function(userId, displayName) {
  const ownerSel = document.getElementById('tg-user-owner-select');
  const labelEl = document.getElementById('tg-user-label');
  const phoneEl = document.getElementById('tg-user-phone');
  if (ownerSel) ownerSel.value = userId || '';
  if (labelEl) labelEl.value = displayName || '';
  const existing = (tgUserLoginFlow.accounts || []).find(a => a.ownerUserId === userId);
  tgUserLoginFlow.accountId = existing ? existing.id : '';
  if (phoneEl) phoneEl.value = existing ? (existing.phone || '') : '';
  setTgUserInlineMsg(`📱 កំពុងរៀបចំភ្ជាប់ Telegram ជាមួយ User៖ ${displayName || userId}`, 'info');
  const card = document.getElementById('tg-personal-accounts-card');
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (phoneEl) setTimeout(() => phoneEl.focus(), 250);
};

window.loadTelegramUserStatus = async function() {
  const badge = document.getElementById('tg-user-status-badge');
  const switcherRow = document.getElementById('tg-sender-switcher-row');
  const noAccHint = document.getElementById('tg-modal-no-account-hint');
  const selectEl = document.getElementById('tg-sender-account-select');
  const manageListEl = document.getElementById('tg-accounts-manage-list');
  const apiIdEl = document.getElementById('tg-user-api-id');
  const apiHashEl = document.getElementById('tg-user-api-hash');
  try {
    const res = await fetch('/api/telegram-user/status');
    const st = await res.json();
    const accounts = Array.isArray(st.accounts) ? st.accounts : [];
    const connectedAccounts = accounts.filter(a => a.connected);

    tgUserLoginFlow.accounts = accounts;
    tgUserLoginFlow.connected = connectedAccounts.length > 0;
    tgUserLoginFlow.activeAccountId = st.activeAccountId || (connectedAccounts[0] && connectedAccounts[0].id) || '';

    if (st.apiId && apiIdEl && !apiIdEl.value) apiIdEl.value = st.apiId;
    if (st.hasApiHash && apiHashEl && !apiHashEl.value) apiHashEl.placeholder = '•••••••• (បានរក្សាទុកហើយ)';

    // Render connected accounts management list in "Google Sheets & Telegram" tab
    if (manageListEl) {
      if (connectedAccounts.length === 0) {
        manageListEl.innerHTML = '<p class="text-xs text-[#7A6F68] italic">មិនទាន់មានគណនី Telegram ផ្ទាល់ខ្លួនភ្ជាប់នៅឡើយទេ។ សូមភ្ជាប់ខាងក្រោម៖</p>';
      } else {
        manageListEl.innerHTML = connectedAccounts.map((acc, i) => {
          const isActive = acc.id === tgUserLoginFlow.activeAccountId;
          const safeAccId = String(acc.id || '').replace(/'/g, "\\'");
          const handle = acc.username ? `@${acc.username}` : (acc.phone || '');
          const namePart = acc.label || acc.firstName || `Account ${i + 1}`;
          return `
            <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-white border ${isActive ? 'border-emerald-400 ring-1 ring-emerald-200' : 'border-[#E5D5BC]'}">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-8 h-8 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center text-sm font-bold shrink-0">👤</span>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs font-bold text-[#4E3227]">${escapeHTML(namePart)}</span>
                    ${isActive ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">✓ Default</span>' : ''}
                  </div>
                  <span class="text-[11px] text-[#7A6F68] block">${escapeHTML(handle)}</span>
                </div>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap">
                ${!isActive ? `<button type="button" onclick="selectTelegramAccountById('${safeAccId}')" class="px-2.5 py-1 rounded-lg bg-[#FAF7F2] hover:bg-emerald-50 text-[#4E3227] border border-[#E5D5BC] text-[11px] font-bold cursor-pointer">✓ ជ្រើសរើស</button>` : ''}
                <button type="button" onclick="copyTelegramUserSession('${safeAccId}')" class="px-2.5 py-1 rounded-lg bg-white hover:bg-sky-50 text-sky-700 border border-sky-200 text-[11px] font-bold cursor-pointer">📋 Session</button>
                <button type="button" onclick="logoutTelegramUser('${safeAccId}')" class="px-2.5 py-1 rounded-lg bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 text-[11px] font-bold cursor-pointer">ផ្តាច់</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    if (connectedAccounts.length > 0) {
      // If currently logged-in Admin User has their own linked Telegram account, default to it in TG Card modal!
      const myLinkedAcc = currentUser ? connectedAccounts.find(a => a.ownerUserId === currentUser.id) : null;
      const defaultSelectedId = (myLinkedAcc && myLinkedAcc.id) || tgUserLoginFlow.activeAccountId;

      if (selectEl) {
        selectEl.innerHTML = '';
        connectedAccounts.forEach((acc, i) => {
          const opt = document.createElement('option');
          opt.value = acc.id;
          const handle = acc.username ? `@${acc.username}` : (acc.phone || '');
          const namePart = acc.label || acc.firstName || `Account ${i + 1}`;
          opt.textContent = handle && !namePart.includes(handle) ? `👤 ${namePart} (${handle})` : `👤 ${namePart}`;
          if (acc.id === defaultSelectedId) opt.selected = true;
          selectEl.appendChild(opt);
        });
      }
      if (switcherRow) switcherRow.classList.remove('hidden');
      if (noAccHint) noAccHint.classList.add('hidden');
      if (badge) {
        badge.textContent = `🟢 ភ្ជាប់គណនី (${connectedAccounts.length})`;
        badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap';
      }
    } else {
      if (switcherRow) switcherRow.classList.add('hidden');
      if (noAccHint) noAccHint.classList.remove('hidden');
      if (badge) {
        badge.textContent = '⚪ មិនទាន់ភ្ជាប់គណនី';
        badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 whitespace-nowrap';
      }
    }
  } catch (_) {
    if (badge) badge.textContent = '⚪ មិនទាន់ភ្ជាប់គណនី';
  }
};

window.selectTelegramAccountById = async function(accountId) {
  if (!accountId) return;
  tgUserLoginFlow.activeAccountId = accountId;
  try {
    await fetch('/api/telegram-user/select-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId })
    });
    showToast('✓ បានប្តូរគណនី Telegram អ្នកផ្ញើជោគជ័យ!');
    await window.loadTelegramUserStatus();
  } catch (_) {}
};

window.onChangeTelegramSenderAccount = async function() {
  const accountId = getSelectedTelegramAccountId();
  if (!accountId) return;
  tgUserLoginFlow.activeAccountId = accountId;
  try {
    await fetch('/api/telegram-user/select-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId })
    });
  } catch (_) {}
};

window.openAddTelegramAccount = function() {
  const panel = document.getElementById('tg-user-login-panel');
  if (!panel) return;
  const isOpening = panel.classList.contains('hidden');
  panel.classList.toggle('hidden');
  if (isOpening) {
    tgUserLoginFlow.accountId = '';
    tgUserLoginFlow.phoneCodeHash = '';
    tgUserLoginFlow.tempSession = '';
    const labelEl = document.getElementById('tg-user-label');
    const phoneEl = document.getElementById('tg-user-phone');
    const otpEl = document.getElementById('tg-user-otp-code');
    const pwdEl = document.getElementById('tg-user-2fa-pwd');
    const otpStep = document.getElementById('tg-user-otp-step');
    if (labelEl) labelEl.value = '';
    if (phoneEl) phoneEl.value = '';
    if (otpEl) otpEl.value = '';
    if (pwdEl) pwdEl.value = '';
    if (otpStep) otpStep.classList.add('hidden');
    setTgUserInlineMsg('');
  }
};

window.toggleTelegramUserLoginPanel = function(forceShow = null) {
  const panel = document.getElementById('tg-user-login-panel');
  if (!panel) return;
  if (forceShow === true) panel.classList.remove('hidden');
  else if (forceShow === false) panel.classList.add('hidden');
  else panel.classList.toggle('hidden');
};

window.saveTelegramUserConfig = async function() {
  const ownerUserId = (document.getElementById('tg-user-owner-select')?.value || '').trim();
  const label = (document.getElementById('tg-user-label')?.value || '').trim();
  const apiId = (document.getElementById('tg-user-api-id')?.value || '').trim();
  const apiHash = (document.getElementById('tg-user-api-hash')?.value || '').trim();
  const phone = (document.getElementById('tg-user-phone')?.value || '').trim();
  const btn = document.getElementById('btn-tg-save-cfg');

  if (!apiId && !apiHash && !phone) {
    setTgUserInlineMsg('⚠️ សូមបញ្ចូល API ID, API Hash ឬលេខទូរសព្ទជាមុនសិន!', 'warn');
    return;
  }

  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳...'; }
  try {
    const res = await fetch('/api/telegram-user/save-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: tgUserLoginFlow.accountId || undefined, ownerUserId: ownerUserId || undefined, label, apiId, apiHash, phone })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      if (data.accountId) tgUserLoginFlow.accountId = data.accountId;
      setTgUserInlineMsg('✓ បានរក្សាទុកការកំណត់ជោគជ័យ! ឥឡូវចុច "📩 ផ្ញើ OTP" ដើម្បីភ្ជាប់គណនី។', 'success');
      showToast('✓ បានរក្សាទុកការកំណត់ Telegram ជោគជ័យ!');
    } else {
      setTgUserInlineMsg(`⚠️ ${data.error || 'មិនអាចរក្សាទុកបានទេ'}`, 'error');
    }
  } catch (_) {
    setTgUserInlineMsg('⚠️ មានបញ្ហាក្នុងការរក្សាទុកការកំណត់', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
};

window.copyTelegramUserSession = async function(explicitAccountId = null) {
  const accountId = explicitAccountId || getSelectedTelegramAccountId();
  try {
    const res = await fetch(`/api/telegram-user/session-export?accountId=${encodeURIComponent(accountId)}`);
    const data = await res.json();
    if (!data.stringSession) {
      showToast('⚠️ មិនទាន់មាន Session ទេ');
      return;
    }
    const suffix = data.index > 1 ? `_${data.index}` : '';
    const envBlock = `TELEGRAM_USER${suffix}_API_ID=${data.apiId}\nTELEGRAM_USER${suffix}_API_HASH=${data.apiHash}\nTELEGRAM_USER${suffix}_SESSION=${data.stringSession}`;
    await writeTextToClipboardSafe(envBlock);
    showToast(`✓ បានចម្លង Vercel Env Vars (${data.label || 'Account ' + data.index}) ជោគជ័យ!`);
  } catch (_) {
    showToast('⚠️ មិនអាចចម្លង Session បានទេ', 'error');
  }
};

window.testSendTelegramSelf = async function() {
  const captionEl = document.getElementById('tg-card-caption');
  const caption = captionEl ? captionEl.value.trim() : '';
  const { dataUrl, guestName } = currentTgCardState;
  const accountId = getSelectedTelegramAccountId();
  const btn = document.getElementById('btn-tg-user-test');

  if (!dataUrl) {
    showToast('⏳ កំពុងបង្កើតរូបកាត QR សូមរង់ចាំបន្តិច...');
    return;
  }

  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳...'; }
  try {
    const res = await fetch('/api/telegram-user/send-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'me', imageDataUrl: dataUrl, caption, guestName, accountId })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(`🎉 សាកល្បងជោគជ័យ (${data.sender || ''})! សូមពិនិត្យ "Saved Messages" ក្នុង Telegram!`);
    } else {
      showToast(`⚠️ សាកល្បងបរាជ័យ៖ ${data.error || 'Error'}`, 'error');
    }
  } catch (_) {
    showToast('⚠️ មានបញ្ហាក្នុងការសាកល្បងផ្ញើ', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
};

window.startTelegramUserLogin = async function() {
  const ownerUserId = (document.getElementById('tg-user-owner-select')?.value || '').trim();
  const label = (document.getElementById('tg-user-label')?.value || '').trim();
  const apiId = (document.getElementById('tg-user-api-id')?.value || '').trim();
  const apiHash = (document.getElementById('tg-user-api-hash')?.value || '').trim();
  const phone = (document.getElementById('tg-user-phone')?.value || '').trim();
  const btn = document.getElementById('btn-tg-send-otp');

  if (!phone) {
    setTgUserInlineMsg('⚠️ សូមបញ្ចូលលេខទូរសព្ទ Telegram (+855...) ជាមុនសិន!', 'warn');
    return;
  }

  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳...'; }
  try {
    const res = await fetch('/api/telegram-user/start-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: tgUserLoginFlow.accountId || undefined, ownerUserId: ownerUserId || undefined, label, apiId, apiHash, phone })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      tgUserLoginFlow.accountId = data.accountId || tgUserLoginFlow.accountId;
      tgUserLoginFlow.phoneCodeHash = data.phoneCodeHash;
      tgUserLoginFlow.tempSession = data.tempSession;
      const otpStep = document.getElementById('tg-user-otp-step');
      if (otpStep) otpStep.classList.remove('hidden');
      const codeInput = document.getElementById('tg-user-otp-code');
      if (codeInput) codeInput.focus();
      setTgUserInlineMsg('✓ Telegram បានផ្ញើកូដ OTP ហើយ! សូមបញ្ចូល OTP (និង 2FA បើមាន) រួចចុចបញ្ជាក់។', 'info');
      showToast('✓ Telegram បានផ្ញើលេខកូដ OTP ទៅគណនីរបស់អ្នកហើយ!');
    } else {
      setTgUserInlineMsg(`⚠️ ${data.error || 'មិនអាចផ្ញើ OTP បានទេ'}`, 'error');
      showToast(`⚠️ ${data.error || 'មិនអាចផ្ញើ OTP បានទេ'}`, 'error');
    }
  } catch (err) {
    showToast('⚠️ មានបញ្ហាក្នុងការផ្ញើ OTP', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
};

window.completeTelegramUserLogin = async function() {
  const ownerUserId = (document.getElementById('tg-user-owner-select')?.value || '').trim();
  const label = (document.getElementById('tg-user-label')?.value || '').trim();
  const apiId = (document.getElementById('tg-user-api-id')?.value || '').trim();
  const apiHash = (document.getElementById('tg-user-api-hash')?.value || '').trim();
  const phone = (document.getElementById('tg-user-phone')?.value || '').trim();
  const code = (document.getElementById('tg-user-otp-code')?.value || '').trim();
  const password = (document.getElementById('tg-user-2fa-pwd')?.value || '').trim();
  const btn = document.getElementById('btn-tg-verify-otp');
  const btn2fa = document.getElementById('btn-tg-verify-2fa');

  const orig = btn ? btn.textContent : '';
  const orig2fa = btn2fa ? btn2fa.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳...'; }
  if (btn2fa) { btn2fa.disabled = true; btn2fa.textContent = '⏳...'; }
  try {
    const res = await fetch('/api/telegram-user/complete-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: tgUserLoginFlow.accountId || undefined,
        ownerUserId: ownerUserId || undefined,
        label,
        apiId,
        apiHash,
        phone,
        phoneCodeHash: tgUserLoginFlow.phoneCodeHash,
        tempSession: tgUserLoginFlow.tempSession,
        code,
        password
      })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      setTgUserInlineMsg('🎉 ភ្ជាប់គណនី Telegram ជោគជ័យ! អ្នកអាចភ្ជាប់គណនីទី២ ឬទៅបញ្ជីភ្ញៀវដើម្បីផ្ញើធៀបបានហើយ។', 'success');
      showToast(`🎉 ភ្ជាប់គណនី Telegram (${data.user?.username ? '@' + data.user.username : phone}) ជោគជ័យ!`);
      tgUserLoginFlow.accountId = '';
      tgUserLoginFlow.phoneCodeHash = '';
      tgUserLoginFlow.tempSession = '';
      ['tg-user-label', 'tg-user-phone', 'tg-user-otp-code', 'tg-user-2fa-pwd'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      const otpStep = document.getElementById('tg-user-otp-step');
      if (otpStep) otpStep.classList.add('hidden');
      await window.loadTelegramUserStatus();
      if (typeof loadUsers === 'function') loadUsers();
    } else if (data.needPassword) {
      if (data.tempSession) tgUserLoginFlow.tempSession = data.tempSession;
      const pwdEl = document.getElementById('tg-user-2fa-pwd');
      if (pwdEl) pwdEl.focus();
      setTgUserInlineMsg('🔐 គណនីមាន 2FA — សូមបញ្ចូលពាក្យសម្ងាត់ 2FA រួចចុច "🔐 បញ្ជាក់ 2FA"!', 'warn');
    } else {
      setTgUserInlineMsg(`⚠️ ${data.error || 'កូដ OTP ឬ 2FA មិនត្រឹមត្រូវទេ'}`, 'error');
    }
  } catch (err) {
    setTgUserInlineMsg('⚠️ មានបញ្ហាក្នុងការបញ្ជាក់ OTP', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
    if (btn2fa) { btn2fa.disabled = false; btn2fa.textContent = orig2fa; }
  }
};

window.logoutTelegramUser = async function(explicitAccountId = null) {
  const accountId = explicitAccountId || getSelectedTelegramAccountId();
  if (!confirm('តើអ្នកចង់ផ្តាច់គណនី Telegram ដែលបានជ្រើសរើសនេះមែនទេ?')) return;
  try {
    await fetch('/api/telegram-user/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId })
    });
    showToast('✓ បានផ្តាច់គណនី Telegram ហើយ');
    await window.loadTelegramUserStatus();
  } catch (_) {}
};

// 1-Click Send BOTH QR Card Image + Khmer Caption together in ONE Telegram message
window.sendTelegramCardBoth = async function() {
  const captionEl = document.getElementById('tg-card-caption');
  const caption = captionEl ? captionEl.value.trim() : '';
  const targetEl = document.getElementById('tg-direct-target');
  const target = targetEl ? targetEl.value.trim() : '';
  const { blob, dataUrl, guestName, guestId } = currentTgCardState;
  const accountId = getSelectedTelegramAccountId();
  const btn = document.getElementById('btn-tg-send-both');

  if (!dataUrl || !blob) {
    showToast('⏳ កំពុងបង្កើតរូបកាត QR សូមរង់ចាំបន្តិច...');
    return;
  }

  const usePersonalDirect = Boolean(target);
  if (usePersonalDirect && !tgUserLoginFlow.connected) {
    showToast('🔐 សូមភ្ជាប់គណនី Telegram ក្នុងម៉ឺនុយ Google Sheets & Telegram ជាមុនសិន!');
    window.openTelegramAccountsSettings();
    return;
  }

  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.classList.add('opacity-70', 'cursor-wait');
    btn.innerHTML = usePersonalDirect
      ? `<span>⏳ កំពុងផ្ញើរូបកាត + សារផ្ទាល់ទៅ ${escapeHTML(target)}...</span>`
      : '<span>⏳ កំពុងផ្ញើរូបកាត + សារទៅ Telegram...</span>';
  }

  try {
    const endpoint = usePersonalDirect ? '/api/telegram-user/send-card' : '/api/telegram/send-card';
    const payload = usePersonalDirect
      ? { target, imageDataUrl: dataUrl, caption, guestName, accountId }
      : { imageDataUrl: dataUrl, caption, guestName };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await res.json().catch(() => ({}));
    if (res.ok && result.success) {
      if (usePersonalDirect) {
        showToast(`🎉 បានផ្ញើផ្ទាល់ទៅ ${result.target || target} ពី ${result.sender || 'Telegram'} ជោគជ័យ!`);
        // Auto-save telegram_username on this guest record (syncs to Google Sheet!)
        if (guestId && target.toLowerCase() !== 'me' && target.toLowerCase() !== 'saved') {
          fetch(`/api/guests/${encodeURIComponent(guestId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telegram_username: target })
          }).then(() => {
            const g = Array.isArray(guestList) ? guestList.find(x => x.id === guestId) : null;
            if (g) { g.telegram_username = target; renderGuestsTable(); }
          }).catch(() => {});
        }
      } else {
        showToast('✓ បានផ្ញើទាំងរូបកាត QR + សារទៅ Telegram Group ជោគជ័យ! អាច Forward ជូនភ្ញៀវភ្លាមៗបាន។');
      }
    } else {
      if (result.notLoggedIn) {
        window.loadTelegramUserStatus();
        window.toggleTelegramUserLoginPanel(true);
      }
      showToast(`⚠️ មិនអាចផ្ញើទៅ Telegram បានទេ៖ ${result.error || 'Error'}`, 'error');
    }
  } catch (err) {
    showToast('⚠️ មានបញ្ហាក្នុងការផ្ញើទៅ Telegram', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('opacity-70', 'cursor-wait');
      btn.innerHTML = origHtml;
    }
  }
};

window.shareTelegramCard = window.sendTelegramCardBoth;

// ================= GUEST RESPONSES TAB & REPORT =================
let guestResponsesList = [];

window.loadGuestResponses = async function(sync = false) {
  const tbody = document.getElementById('responses-table-body');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-[#7A6F68]">កំពុងផ្ទុករបាយការណ៍ការឆ្លើយតប...</td></tr>';
  }
  try {
    const url = sync ? `/api/responses?sync=true&_t=${Date.now()}` : `/api/responses?_t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();
    guestResponsesList = Array.isArray(data.responses) ? data.responses : [];
    const s = data.summary || {};

    const setEl = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    setEl('resp-stat-total', s.total || 0);
    setEl('resp-stat-sides', `ខាងប្រុស ${s.groomCount || 0} • ខាងស្រី ${s.brideCount || 0}`);
    setEl('resp-stat-confirmed', s.confirmed || 0);
    setEl('resp-stat-confirmed-pax', `${s.confirmedPax || 0} នាក់`);
    setEl('resp-stat-pp', s.phnomPenh || 0);
    setEl('resp-stat-pp-pax', `${s.phnomPenhPax || 0} នាក់`);
    setEl('resp-stat-declined', s.declined || 0);
    setEl('resp-stat-total-pax', `ភ្ញៀវចូលរួមសរុប៖ ${s.totalPax || 0} នាក់`);

    window.renderGuestResponses();
  } catch (err) {
    console.error('Failed to load guest responses:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-rose-600">មិនអាចផ្ទុករបាយការណ៍បានទេ</td></tr>';
    }
  }
};

function getFilteredGuestResponses() {
  const q = (document.getElementById('resp-filter-search')?.value || '').trim().toLowerCase();
  const st = document.getElementById('resp-filter-status')?.value || 'all';
  const side = document.getElementById('resp-filter-side')?.value || 'all';

  return guestResponsesList.filter(r => {
    if (st !== 'all' && r.status !== st) return false;
    if (side !== 'all' && (r.side || 'groom') !== side) return false;
    if (q) {
      const hay = `${r.name || ''} ${r.name_en || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

window.renderGuestResponses = function() {
  const tbody = document.getElementById('responses-table-body');
  if (!tbody) return;
  const rows = getFilteredGuestResponses();
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-[#7A6F68]">មិនទាន់មានការឆ្លើយតបពីភ្ញៀវនៅឡើយទេ</td></tr>';
    return;
  }

  const badges = {
    confirmed: '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-800">✓ ចូលរួម</span>',
    phnom_penh: '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900">🎁 កាត់ចំណងដៃនៅភ្នំពេញ</span>',
    declined: '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800">✕ មិនបានចូលរួម</span>'
  };

  tbody.innerHTML = '';
  rows.forEach((r, idx) => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-gray-50/80 transition';
    const timeStr = r.respondedAt ? new Date(r.respondedAt).toLocaleString('km-KH') : '—';
    const safeId = String(r.guestId || r.id || '').replace(/'/g, "\\'");
    tr.innerHTML = `
      <td class="p-3 text-center text-[#7A6F68] font-mono">${idx + 1}</td>
      <td class="p-3 font-bold text-[#4E3227]">${escapeHTML(r.name || '')}</td>
      <td class="p-3">
        <span class="px-2 py-0.5 rounded-md text-[11px] ${r.side === 'bride' ? 'bg-pink-50 text-pink-700' : 'bg-blue-50 text-blue-700'} font-medium">
          ${r.side === 'bride' ? 'ខាងស្រី' : 'ខាងប្រុស'}
        </span>
      </td>
      <td class="p-3">${badges[r.status] || escapeHTML(r.status || '')}</td>
      <td class="p-3 text-center font-bold text-[#4E3227]">${r.status === 'declined' ? 0 : (r.attendees || 1)}</td>
      <td class="p-3 text-[#7A6F68]">${escapeHTML(timeStr)}</td>
      <td class="p-3 text-right">
        <button type="button" onclick="deleteGuestResponse('${safeId}')" class="p-1 text-gray-400 hover:text-red-600 cursor-pointer" title="លុបការឆ្លើយតប">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
};

window.deleteGuestResponse = async function(id) {
  if (!id || !confirm('តើអ្នកចង់លុបការឆ្លើយតបនេះមែនទេ?')) return;
  try {
    const res = await fetch(`/api/responses/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('✓ បានលុបការឆ្លើយតបជោគជ័យ!');
      await window.loadGuestResponses();
      if (typeof loadGuests === 'function') loadGuests();
    }
  } catch (_) {
    showToast('⚠️ មានបញ្ហាក្នុងការលុប', 'error');
  }
};

window.exportGuestResponsesCSV = function() {
  const rows = getFilteredGuestResponses();
  if (rows.length === 0) {
    showToast('មិនមានទិន្នន័យសម្រាប់ទាញយកទេ');
    return;
  }
  const statusMap = {
    confirmed: 'ចូលរួម',
    phnom_penh: 'កាត់ចំណងដៃនៅភ្នំពេញ',
    declined: 'មិនបានចូលរួម'
  };
  const header = ['No', 'Guest Name', 'Side', 'Response', 'Pax', 'Responded At'];
  const csvLines = [header.join(',')];
  rows.forEach((r, i) => {
    const vals = [
      i + 1,
      r.name || '',
      r.side === 'bride' ? 'ខាងស្រី' : 'ខាងប្រុស',
      statusMap[r.status] || r.status || '',
      r.status === 'declined' ? 0 : (r.attendees || 1),
      r.respondedAt ? new Date(r.respondedAt).toLocaleString('km-KH') : ''
    ].map(v => `"${String(v).replace(/"/g, '""')}"`);
    csvLines.push(vals.join(','));
  });
  const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `guest-response-report-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('✓ បានទាញយករបាយការណ៍ CSV ជោគជ័យ!');
};

window.printGuestResponsesReport = function() {
  const rows = getFilteredGuestResponses();
  const statusMap = {
    confirmed: '✓ ចូលរួម',
    phnom_penh: '🎁 កាត់ចំណងដៃនៅភ្នំពេញ',
    declined: '✕ មិនបានចូលរួម'
  };
  const confCount = rows.filter(r => r.status === 'confirmed').length;
  const confPax = rows.filter(r => r.status === 'confirmed').reduce((s, r) => s + (parseInt(r.attendees, 10) || 0), 0);
  const ppCount = rows.filter(r => r.status === 'phnom_penh').length;
  const ppPax = rows.filter(r => r.status === 'phnom_penh').reduce((s, r) => s + (parseInt(r.attendees, 10) || 0), 0);
  const decCount = rows.filter(r => r.status === 'declined').length;

  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return;
  const tableRows = rows.map((r, i) => `
    <tr>
      <td style="text-align:center">${i + 1}</td>
      <td><strong>${escapeHTML(r.name || '')}</strong></td>
      <td>${r.side === 'bride' ? 'ខាងស្រី' : 'ខាងប្រុស'}</td>
      <td>${statusMap[r.status] || escapeHTML(r.status || '')}</td>
      <td style="text-align:center">${r.status === 'declined' ? 0 : (r.attendees || 1)}</td>
      <td>${r.respondedAt ? escapeHTML(new Date(r.respondedAt).toLocaleString('km-KH')) : '—'}</td>
    </tr>
  `).join('');
  w.document.write(`<!DOCTYPE html>
    <html lang="km"><head><meta charset="UTF-8"><title>របាយការណ៍ការឆ្លើយតបភ្ញៀវ (Guest Response Report)</title>
    <style>
      body { font-family: 'Kantumruy Pro', Arial, sans-serif; padding: 24px; color: #2b1a14; }
      h1 { margin: 0 0 6px; font-size: 20px; color: #8B241A; }
      .meta { font-size: 12px; color: #666; margin-bottom: 16px; }
      .summary { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
      .box { padding: 10px 14px; border: 1px solid #d6c5ae; border-radius: 10px; background: #faf7f2; font-size: 12px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #d6c5ae; padding: 7px 10px; text-align: left; }
      th { background: #f3ece0; }
    </style></head><body>
      <h1>របាយការណ៍ការឆ្លើយតបភ្ញៀវ (Guest Response Report)</h1>
      <div class="meta">ថ្ងៃបោះពុម្ព៖ ${new Date().toLocaleString('km-KH')} • សរុប៖ ${rows.length} ការឆ្លើយតប</div>
      <div class="summary">
        <div class="box"><strong>✓ ចូលរួម៖</strong> ${confCount} (${confPax} នាក់)</div>
        <div class="box"><strong>🎁 កាត់ចំណងដៃនៅភ្នំពេញ៖</strong> ${ppCount} (${ppPax} នាក់)</div>
        <div class="box"><strong>✕ មិនបានចូលរួម៖</strong> ${decCount}</div>
        <div class="box"><strong>សរុបអ្នកចូលរួម៖</strong> ${confPax + ppPax} នាក់</div>
      </div>
      <table>
        <thead><tr><th>#</th><th>ឈ្មោះភ្ញៀវ</th><th>ខាង</th><th>ការឆ្លើយតប</th><th>ចំនួន</th><th>ពេលវេលា</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
      <script>window.onload = function(){ window.print(); };<\/script>
    </body></html>`);
  w.document.close();
};

window.openChangePasswordModal = function(userId, isSelf) {
  const form = document.getElementById('form-change-password');
  if (form) form.reset();
  document.getElementById('modal-pwd-user-id').value = userId;

  const currentField = document.getElementById('pwd-field-current');
  const currentInput = document.getElementById('modal-pwd-current');
  const desc = document.getElementById('modal-pwd-user-desc');

  if (isSelf) {
    if (currentField) currentField.classList.remove('hidden');
    if (currentInput) currentInput.required = true;
    if (desc) desc.textContent = 'ប្តូរពាក្យសម្ងាត់សម្រាប់គណនីផ្ទាល់ខ្លួនរបស់អ្នក';
  } else {
    if (currentField) currentField.classList.add('hidden');
    if (currentInput) currentInput.required = false;
    const targetUser = usersList.find(u => u.id === userId);
    if (desc) desc.textContent = `កំណត់ពាក្យសម្ងាត់ថ្មីជូនអ្នកប្រើប្រាស់: ${targetUser ? targetUser.displayName : ''}`;
  }

  document.getElementById('modal-change-password').classList.add('active');
};

window.deleteUser = async function(userId, username) {
  if (!confirm(`តើអ្នកពិតជាចង់លុបគណនី "${username}" នេះមែនទេ?`)) return;
  try {
    const res = await fetch(`/api/users/${userId}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok) {
      showToast('✓ បានលុបគណនីជោគជ័យ!');
      loadUsers();
    } else {
      showToast(`⚠️ ${data.error || 'បរាជ័យក្នុងការលុបគណនី'}`);
    }
  } catch (err) {
    console.error('Failed to delete user:', err);
    showToast('⚠️ បញ្ហាបណ្តាញក្នុងការតភ្ជាប់');
  }
};

// Mobile Sidebar & Navigation Controls
function closeMobileSidebar() {
  const sidebar = document.getElementById('admin-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (sidebar) sidebar.classList.add('-translate-x-full');
  if (backdrop) backdrop.classList.add('hidden');
}

function openMobileSidebar() {
  const sidebar = document.getElementById('admin-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (sidebar) sidebar.classList.remove('-translate-x-full');
  if (backdrop) backdrop.classList.remove('hidden');
}

function initSidebarEvents() {
  const btnToggle = document.getElementById('btn-toggle-mobile-sidebar');
  const btnClose = document.getElementById('btn-close-mobile-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');

  if (btnToggle) btnToggle.addEventListener('click', openMobileSidebar);
  if (btnClose) btnClose.addEventListener('click', closeMobileSidebar);
  if (backdrop) backdrop.addEventListener('click', closeMobileSidebar);
}

// Dashboard rendering functions
function renderDashboardStats(stats) {
  if (!stats) return;
  const total = stats.totalGuests || 0;
  const confirmed = stats.confirmed || 0;
  const declined = stats.declined || 0;
  const pending = Math.max(0, total - confirmed - declined);
  const pax = stats.totalPaxAttending || 0;
  const wishes = stats.wishesCount || 0;

  const rate = total > 0 ? Math.round((confirmed / total) * 100) : 0;
  const declinedRate = total > 0 ? Math.round((declined / total) * 100) : 0;
  const pendingRate = total > 0 ? Math.max(0, 100 - rate - declinedRate) : 0;

  const elRate = document.getElementById('stat-confirmed-rate');
  if (elRate) elRate.textContent = `${rate}% បានឆ្លើយតប`;

  const elBarConf = document.getElementById('dash-bar-confirmed');
  const elBarPend = document.getElementById('dash-bar-pending');
  const elBarDecl = document.getElementById('dash-bar-declined');
  if (elBarConf) elBarConf.style.width = `${rate}%`;
  if (elBarPend) elBarPend.style.width = `${pendingRate}%`;
  if (elBarDecl) elBarDecl.style.width = `${declinedRate}%`;

  const elTxt = document.getElementById('dash-rsvp-percent-text');
  if (elTxt) elTxt.textContent = `${rate}% បានឆ្លើយតបចូលរួម`;

  const bConf = document.getElementById('dash-breakdown-confirmed');
  const bPend = document.getElementById('dash-breakdown-pending');
  const bDecl = document.getElementById('dash-breakdown-declined');
  if (bConf) bConf.textContent = `${confirmed} នាក់ (${pax} Pax)`;
  if (bPend) bPend.textContent = `${pending} នាក់`;
  if (bDecl) bDecl.textContent = `${declined} នាក់`;
}

function renderDashboardRecentGuests() {
  const container = document.getElementById('dash-recent-guests');
  if (!container) return;

  if (!guestList || guestList.length === 0) {
    container.innerHTML = '<p class="text-xs text-[#7A6F68] text-center py-6">មិនទាន់មានភ្ញៀវក្នុងប្រព័ន្ធនៅឡើយទេ</p>';
    return;
  }

  const recent = [...guestList].slice(0, 5);
  container.innerHTML = recent.map(g => {
    const shortKey = (g.slug && !g.slug.startsWith('guest-')) ? g.slug : (g.id || encodeURIComponent(g.name));
    const guestUrl = `${window.location.origin}/to/${shortKey}`;
    
    let statusPill = '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">⏳ រង់ចាំ</span>';
    if (g.status === 'confirmed') {
      statusPill = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">✓ ចូលរួម (${g.attendees || g.pax_allowed || 1} Pax)</span>`;
    } else if (g.status === 'declined') {
      statusPill = '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800">✕ មិនចូលរួម</span>';
    }

    return `
      <div class="p-2.5 rounded-2xl bg-[#FAF7F2] border border-[#E5D5BC]/60 flex items-center justify-between gap-3 hover:bg-white transition shadow-2xs">
        <div class="min-w-0 flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-full bg-[#4E3227]/10 text-[#4E3227] font-bold text-xs flex items-center justify-center shrink-0">
            ${(g.name || 'G').charAt(0)}
          </div>
          <div class="min-w-0">
            <span class="font-bold text-xs text-[#4E3227] block truncate">${escapeHTML(g.name)}</span>
            <div class="flex items-center gap-1.5 text-[10px] text-[#7A6F68]">
              <span>${g.side === 'groom' ? 'ខាងប្រុស' : 'ខាងស្រី'}</span>
              <span>•</span>
              <span class="truncate">${escapeHTML(g.category || 'General')}</span>
            </div>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${statusPill}
          <button onclick="copyToClipboard('${guestUrl}')" class="p-1 rounded-lg text-gray-400 hover:text-[#4E3227] hover:bg-gray-100 cursor-pointer" title="ចម្លងតំណភ្ជាប់">
            📋
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function renderDashboardRecentWishes() {
  const container = document.getElementById('dash-recent-wishes');
  if (!container) return;

  if (!wishesList || wishesList.length === 0) {
    container.innerHTML = '<p class="text-xs text-[#7A6F68] text-center py-6">មិនទាន់មានពាក្យជូនពរនៅឡើយទេ</p>';
    return;
  }

  const recent = [...wishesList].slice(0, 4);
  container.innerHTML = recent.map(w => {
    return `
      <div class="p-3 rounded-2xl bg-[#FAF7F2] border border-[#E5D5BC]/60 hover:bg-white transition shadow-2xs space-y-1">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="font-bold text-xs text-[#4E3227] truncate">${escapeHTML(w.guestName || 'ភ្ញៀវ')}</span>
            ${w.relationship ? `<span class="text-[9px] text-[#C5A059] px-1.5 py-0.5 bg-white rounded-md border border-[#E5D5BC] shrink-0">${escapeHTML(w.relationship)}</span>` : ''}
          </div>
          <span class="text-[10px] text-gray-400 shrink-0">${w.createdAt ? new Date(w.createdAt).toLocaleDateString() : ''}</span>
        </div>
        <p class="text-xs text-[#2C2420] line-clamp-2 leading-relaxed">"${escapeHTML(w.message)}"</p>
      </div>
    `;
  }).join('');
}

function renderDashboard() {
  const total = Number(document.getElementById('stat-total')?.textContent) || 0;
  const confirmed = Number(document.getElementById('stat-confirmed')?.textContent) || 0;
  const declined = Number(document.getElementById('stat-declined')?.textContent) || 0;
  const pax = Number(document.getElementById('stat-pax')?.textContent) || 0;
  const wishes = Number(document.getElementById('stat-wishes')?.textContent) || 0;

  renderDashboardStats({
    totalGuests: total,
    confirmed: confirmed,
    declined: declined,
    totalPaxAttending: pax,
    wishesCount: wishes
  });
  renderDashboardRecentGuests();
  renderDashboardRecentWishes();
}

// Navigation Tabs
function initTabs() {
  const tabs = document.querySelectorAll('.admin-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => {
        t.classList.remove('active', 'bg-[#4E3227]', 'text-white');
        t.classList.add('text-[#7A6F68]');
      });
      tab.classList.add('active', 'bg-[#4E3227]', 'text-white');
      tab.classList.remove('text-[#7A6F68]');

      const target = tab.getAttribute('data-target');
      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      const targetEl = document.getElementById(target);
      if (targetEl) targetEl.classList.remove('hidden');

      if (target === 'tab-database') {
        if (typeof loadDBDiagnostics === 'function') loadDBDiagnostics();
        if (typeof loadTelegramSettings === 'function') loadTelegramSettings();
        if (typeof loadTelegramUserStatus === 'function') loadTelegramUserStatus();
        if (typeof loadSheetsSettings === 'function') loadSheetsSettings();
        if (typeof loadSettingsSheetPreview === 'function') loadSettingsSheetPreview();
      }
      if (target === 'tab-dashboard') {
        renderDashboard();
      }
      if (target === 'tab-guests') {
        if (guestList && guestList.length > 0) {
          renderGuestsTable();
        } else {
          loadGuests();
        }
      }
      if (target === 'tab-responses') {
        loadGuestResponses();
      }
      if (target === 'tab-users') {
        loadTelegramUserStatus().then(() => loadUsers());
      }
      if (target === 'tab-wishes') {
        loadWishes();
      }

      // Close mobile sidebar if open
      closeMobileSidebar();
    });
  });

  // Set first tab active styling
  const first = document.querySelector('.admin-tab.active');
  if (first) {
    first.classList.add('bg-[#4E3227]', 'text-white');
    first.classList.remove('text-[#7A6F68]');
  }
}

// Modals
function initModals() {
  document.getElementById('btn-open-add-guest').addEventListener('click', () => {
    document.getElementById('form-save-guest').reset();
    document.getElementById('modal-guest-id').value = '';
    isSlugManuallyEdited = false;
    document.getElementById('modal-guest-title').textContent = 'បន្ថែមភ្ញៀវកិត្តិយស';
    const saveBtn = document.getElementById('btn-modal-save-guest');
    if (saveBtn) setButtonLoading(saveBtn, false);
    document.getElementById('modal-add-guest').classList.add('active');
  });

  document.getElementById('btn-open-bulk-import').addEventListener('click', () => {
    document.getElementById('form-bulk-import').reset();
    document.getElementById('modal-bulk-import').classList.add('active');
  });

  const btnOpenAddUser = document.getElementById('btn-open-add-user');
  if (btnOpenAddUser) {
    btnOpenAddUser.addEventListener('click', () => {
      const form = document.getElementById('form-add-user');
      if (form) form.reset();
      document.getElementById('modal-add-user').classList.add('active');
    });
  }

  document.querySelectorAll('.modal-close').forEach(btn => {
    btn.addEventListener('click', closeModals);
  });

  document.querySelectorAll('.lightbox-modal').forEach(m => {
    m.addEventListener('click', (e) => {
      // Never close form/edit modals when clicking outside to prevent losing unsaved edits
      if (m.querySelector('form')) return;
      if (e.target.classList.contains('lightbox-modal')) closeModals();
    });
  });

  document.getElementById('btn-print-qr').addEventListener('click', () => {
    const w = window.open('');
    w.document.write(`<img src="${document.getElementById('qr-img-preview').src}" style="width:300px; display:block; margin:40px auto;"/>`);
    w.print();
    w.close();
  });
}

function closeModals() {
  document.querySelectorAll('.lightbox-modal').forEach(m => {
    m.classList.remove('active');
    // Ensure modal submit buttons are not stuck in loading if closed
    const submitBtn = m.querySelector('button[type="submit"], #btn-modal-save-gdrive');
    if (submitBtn) setButtonLoading(submitBtn, false);
  });
}

function showToast(msg) {
  let toast = document.getElementById('toast-notice');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast-notice';
    toast.className = 'toast-notice';
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<span class="text-base">🔔</span> <span>${escapeHTML(msg)}</span>`;
  toast.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.classList.remove('show');
  }, 3500);
}

function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/[&<>'"]/g, tag => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}

// File Upload Handlers
window.uploadImage = async function(fileInput, targetInputId, previewImgId) {
  if (!fileInput.files || !fileInput.files[0]) return;
  const file = fileInput.files[0];
  const formData = new FormData();
  formData.append('file', file);

  const parentLabel = fileInput.closest('label');
  if (parentLabel) parentLabel.classList.add('opacity-50', 'pointer-events-none');
  fileInput.disabled = true;

  showToast('កំពុង Upload... (Uploading...)');

  try {
    const res = await fetch('/api/upload', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (res.ok && data.url) {
      document.getElementById(targetInputId).value = data.url;
      if (previewImgId) {
        const prev = document.getElementById(previewImgId);
        if (prev) {
          prev.src = data.url;
          prev.classList.remove('hidden');
        }
      }

      // AUTO-SAVE IMMEDIATELY SO FRONTEND UPDATES INSTANTLY!
      if (['groom-photo', 'bride-photo', 'couple-photo-url'].includes(targetInputId)) {
        showToast('✓ កំពុងរក្សាទុកដោយស្វ័យប្រវត្តិ... (Auto-saving...)');
        const weddingForm = document.getElementById('wedding-settings-form');
        if (weddingForm) {
          weddingForm.requestSubmit();
        }
      } else if (['dg-groom-qr', 'dg-bride-qr'].includes(targetInputId)) {
        showToast('✓ កំពុងរក្សាទុក QR ដោយស្វ័យប្រវត្តិ... (Auto-saving QR...)');
        const dgForm = document.getElementById('digital-gift-form');
        if (dgForm) {
          dgForm.requestSubmit();
        }
      } else {
        showToast('✓ Upload ជោគជ័យ! (Upload complete)');
      }
    } else {
      showToast(data.error || 'Upload failed');
    }
  } catch (err) {
    console.error('Upload error:', err);
    showToast('Failed to upload image');
  } finally {
    if (parentLabel) parentLabel.classList.remove('opacity-50', 'pointer-events-none');
    fileInput.disabled = false;
  }
};

let isUploadingGallery = false;
window.uploadGalleryFiles = async function(fileInput) {
  if (isUploadingGallery) return;
  if (!fileInput.files || fileInput.files.length === 0) return;

  isUploadingGallery = true;
  fileInput.disabled = true;
  showToast(`កំពុង Upload ${fileInput.files.length} រូបថត... (Uploading photos...)`);

  let addedCount = 0;
  weddingData.gallery = weddingData.gallery || [];

  try {
    for (let file of fileInput.files) {
      const formData = new FormData();
      formData.append('file', file);

      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          body: formData
        });
        const data = await res.json();
        if (res.ok && data.url) {
          // Avoid duplicate photo
          const alreadyExists = weddingData.gallery.some(p => (p.url || '').trim() === data.url.trim());
          if (!alreadyExists) {
            weddingData.gallery.push({
              id: Date.now() + Math.round(Math.random() * 1000),
              url: data.url,
              caption_kh: 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម',
              caption_en: 'Sweet Memories'
            });
            addedCount++;
          }
        }
      } catch (e) {
        console.error('File upload error:', e);
      }
    }

    if (addedCount > 0) {
      // Save gallery update
      await fetch('/api/wedding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...weddingData })
      });
      showToast(`✓ បាន Upload ${addedCount} រូបថតចូលកម្រងរូបភាពជោគជ័យ!`);
      await loadWeddingData();
    } else {
      showToast('ពុំមានរូបថតថ្មីត្រូវបានបញ្ចូលទេ (ប្រហែលជារូបថតស្ទួន)', 'info');
    }
  } catch (err) {
    console.error('Upload gallery error:', err);
    showToast('មានបញ្ហាក្នុងការ Upload រូបថត', 'error');
  } finally {
    try { fileInput.value = ''; } catch (e) {}
    fileInput.disabled = false;
    isUploadingGallery = false;
  }
};

// updateThemeSelectionUI replaced by updateThemeConfigPreview

window.uploadAudio = async function(fileInput, targetInputId) {
  if (!fileInput.files || !fileInput.files[0]) return;
  const file = fileInput.files[0];
  const formData = new FormData();
  formData.append('file', file);

  const parentLabel = fileInput.closest('label');
  if (parentLabel) parentLabel.classList.add('opacity-50', 'pointer-events-none');
  fileInput.disabled = true;

  showToast('កំពុង Upload បទចម្រៀង MP3... (Uploading audio...)');

  try {
    const res = await fetch('/api/upload', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (res.ok && data.url) {
      document.getElementById(targetInputId).value = data.url;
      showToast('Upload បទចម្រៀង MP3 ជោគជ័យ! (Audio uploaded)');
    } else {
      showToast(data.error || 'Audio upload failed');
    }
  } catch (e) {
    showToast('Failed to upload audio');
  } finally {
    if (parentLabel) parentLabel.classList.remove('opacity-50', 'pointer-events-none');
    fileInput.disabled = false;
  }
};

// ==========================================================================
// GOOGLE DRIVE CLOUD STORAGE & BACKUP RESTORE HANDLERS
// ==========================================================================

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

window.resolveGoogleDriveUrl = resolveGoogleDriveUrl;

// Open Google Drive Import Modal
window.openGoogleDriveModal = function() {
  const modal = document.getElementById('modal-google-drive');
  if (modal) {
    modal.classList.add('active');
    modal.classList.remove('hidden');
    const input = document.getElementById('gdrive-input-links');
    if (input) setTimeout(() => input.focus(), 100);
  }
};

// Close Google Drive Import Modal
window.closeGoogleDriveModal = function() {
  const modal = document.getElementById('modal-google-drive');
  if (modal) {
    modal.classList.remove('active');
    modal.classList.add('hidden');
  }
};

// Submit Google Drive photos
window.submitGoogleDrivePhotos = async function(e) {
  const btn = (e && e.nodeType === 1 ? e : null) || (e && e.currentTarget) || document.getElementById('btn-modal-save-gdrive') || document.querySelector('#modal-google-drive button[onclick*="submitGoogleDrivePhotos"]');
  const input = document.getElementById('gdrive-input-links');
  if (!input || !input.value.trim()) {
    showToast('សូមបញ្ចូល Google Drive Link យ៉ាងហោចណាស់មួយ');
    return;
  }
  const lines = input.value.split('\n').map(l => l.trim()).filter(Boolean);
  const captionKh = document.getElementById('gdrive-caption-kh')?.value.trim() || 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម';
  const captionEn = document.getElementById('gdrive-caption-en')?.value.trim() || 'Sweet Memories';

  let addedCount = 0;
  weddingData.gallery = weddingData.gallery || [];
  const existingUrls = new Set(weddingData.gallery.map(p => resolveGoogleDriveUrl(p.url || '').trim()));

  for (let rawUrl of lines) {
    const resolved = resolveGoogleDriveUrl(rawUrl);
    if (resolved && !existingUrls.has(resolved)) {
      existingUrls.add(resolved);
      weddingData.gallery.push({
        id: Date.now() + Math.round(Math.random() * 10000) + addedCount,
        url: resolved,
        caption_kh: captionKh,
        caption_en: captionEn
      });
      addedCount++;
    }
  }

  if (addedCount === 0) {
    showToast('ពុំមានរូបថតថ្មីទេ (រូបថតទាំងនេះមានក្នុង Gallery រួចហើយ ឬ Link មិនត្រឹមត្រូវ)', 'info');
    return;
  }

  setButtonLoading(btn, true, 'កំពុងរក្សាទុក... (Saving...)');
  showToast(`កំពុងរក្សាទុក ${addedCount} រូបភាពពី Google Drive...`);

  try {
    const res = await fetch('/api/wedding', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...weddingData })
    });
    if (res.ok) {
      input.value = '';
      if (btn) {
        btn.innerHTML = `<span>✓ បានបញ្ចូលជោគជ័យ!</span>`;
        btn.classList.add('bg-emerald-600', 'text-white');
      }
      showToast(`✓ បានបញ្ចូល ${addedCount} រូបភាពពី Google Drive ជោគជ័យ!`);
      await loadWeddingData();
      setTimeout(() => {
        closeGoogleDriveModal();
        setButtonLoading(btn, false);
        if (btn) {
          btn.classList.remove('bg-emerald-600');
          btn.classList.add('bg-[#1E4833]', 'hover:bg-[#163626]');
        }
      }, 400);
    } else {
      showToast('បរាជ័យក្នុងការរក្សាទុក');
      setButtonLoading(btn, false);
    }
  } catch (err) {
    console.error('Save Google Drive photos error:', err);
    showToast('មានបញ្ហាក្នុងការរក្សាទុក');
    setButtonLoading(btn, false);
  }
};

// Export Full System Backup (Wedding, Guests, Wishes)
window.exportBackupData = async function(btn) {
  const elBtn = btn || document.querySelector('button[onclick*="exportBackupData"]');
  setButtonLoading(elBtn, true, 'កំពុងទាញយក... (Exporting...)');
  showToast('កំពុងបង្កើតឯកសារ Backup ពេញលេញ...');
  try {
    const res = await fetch('/api/backup/export');
    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `wedding-full-backup-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('✓ បានទាញយកទិន្នន័យ Backup ពេញលេញជោគជ័យ!');
      return;
    }
  } catch (e) {
  } finally {
    setButtonLoading(elBtn, false);
  }

  // Fallback to client-side weddingData export
  const jsonStr = JSON.stringify(weddingData, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wedding-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  showToast('✓ បានទាញយកឯកសារ Backup ដោយជោគជ័យ!');
};

// Import Full System Backup (Wedding, Guests, Wishes)
window.importBackupData = function(fileInput) {
  if (!fileInput.files || !fileInput.files[0]) return;
  const file = fileInput.files[0];
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!parsed || typeof parsed !== 'object') {
        showToast('ឯកសារ Backup មិនត្រឹមត្រូវ');
        return;
      }
      if (!confirm('តើអ្នកពិតជាចង់ស្តារទិន្នន័យពីឯកសារ Backup នេះមែនទេ? (Restore wedding data?)')) {
        return;
      }
      showToast('កំពុងស្តារទិន្នន័យឡើងវិញ...');
      
      if (parsed.guests || parsed.wishes) {
        await fetch('/api/backup/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
      } else {
        await fetch('/api/wedding', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
      }

      showToast('✓ បានស្តារទិន្នន័យ Backup ជោគជ័យ!');
      loadWeddingData();
      if (typeof loadGuests === 'function') loadGuests();
    } catch (err) {
      console.error('Import backup error:', err);
      showToast('ឯកសារមិនមែនជា JSON ត្រឹមត្រូវទេ');
    } finally {
      fileInput.value = '';
    }
  };
  reader.readAsText(file);
};

// Auto-convert Google Drive links on input fields
document.addEventListener('DOMContentLoaded', () => {
  const photoInputIds = ['groom-photo', 'bride-photo', 'couple-photo-url', 'dg-groom-qr', 'dg-bride-qr'];
  photoInputIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('change', () => {
        const original = el.value.trim();
        const converted = resolveGoogleDriveUrl(original);
        if (converted !== original) {
          el.value = converted;
          showToast('✓ បានបម្លែង Google Drive Link ជោគជ័យ!');
          // Trigger preview
          const prevId = id === 'couple-photo-url' ? 'couple-photo-preview' : `${id}-preview`;
          const prevEl = document.getElementById(prevId);
          if (prevEl) {
            prevEl.src = converted;
            prevEl.classList.remove('hidden');
          }
        }
      });
    }
  });
});


// ================= TELEGRAM NOTIFICATIONS CLIENT =================
window.loadTelegramSettings = async function() {
  try {
    const res = await fetch('/api/telegram/config');
    if (!res.ok) return;
    const cfg = await res.json();

    const elToken = document.getElementById('tg-bot-token');
    const elChatId = document.getElementById('tg-chat-id');
    const elEnabled = document.getElementById('tg-enabled');
    const elRsvp = document.getElementById('tg-notify-rsvp');
    const elWish = document.getElementById('tg-notify-wish');
    const elPill = document.getElementById('tg-status-pill');

    if (elToken && !elToken.matches(':focus')) {
      elToken.value = cfg.maskedToken || cfg.botToken || '';
      elToken.dataset.hasRealToken = cfg.hasToken ? 'true' : 'false';
    }
    if (elChatId && !elChatId.matches(':focus')) {
      elChatId.value = cfg.chatId || '';
    }
    if (elEnabled) elEnabled.checked = Boolean(cfg.enabled);
    if (elRsvp) elRsvp.checked = Boolean(cfg.notifyOnRSVP);
    if (elWish) elWish.checked = Boolean(cfg.notifyOnWish);

    if (elPill) {
      if (cfg.enabled && cfg.hasToken && cfg.chatId) {
        elPill.textContent = '🟢 សកម្ម (Notifications On)';
        elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-green-100 text-green-800';
      } else if (cfg.hasToken || cfg.chatId) {
        elPill.textContent = '🟡 បានបិទ (Disabled)';
        elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800';
      } else {
        elPill.textContent = '⚪ មិនទាន់កំណត់ (Not Configured)';
        elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-gray-100 text-gray-700';
      }
    }
  } catch (err) {
    console.error('Failed to load telegram settings:', err);
  }
};

window.saveTelegramSettings = async function(e) {
  if (e && e.preventDefault) e.preventDefault();
  const submitBtn = (e && e.target && e.target.querySelector('button[type="submit"]')) || document.querySelector('#form-telegram-settings button[type="submit"]');
  setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');

  const elToken = document.getElementById('tg-bot-token');
  const elChatId = document.getElementById('tg-chat-id');
  const elEnabled = document.getElementById('tg-enabled');
  const elRsvp = document.getElementById('tg-notify-rsvp');
  const elWish = document.getElementById('tg-notify-wish');

  const botToken = elToken ? elToken.value.trim().replace(/^bot:?/i, '').replace(/[\s"']/g, '') : '';
  const chatId = elChatId ? elChatId.value.trim().replace(/[\s"']/g, '') : '';
  if (elToken) elToken.value = botToken;
  if (elChatId) elChatId.value = chatId;

  const payload = {
    enabled: elEnabled ? elEnabled.checked : true,
    botToken,
    chatId,
    notifyOnRSVP: elRsvp ? elRsvp.checked : true,
    notifyOnWish: elWish ? elWish.checked : true
  };

  showToast('កំពុងរក្សាទុកការកំណត់ Telegram...');

  try {
    const res = await fetch('/api/telegram/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast('💾 បានរក្សាទុកការកំណត់ Telegram ជោគជ័យ!');
      await loadTelegramSettings();
    } else {
      showToast('បរាជ័យ៖ ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    showToast('កំហុសពេល Save៖ ' + err.message);
  } finally {
    setButtonLoading(submitBtn, false);
  }
};

window.testTelegramBot = async function() {
  const btn = document.getElementById('btn-tg-test');
  setButtonLoading(btn, true, 'កំពុងតេស្ត... (Testing...)');
  const elToken = document.getElementById('tg-bot-token');
  const elChatId = document.getElementById('tg-chat-id');
  const botToken = elToken ? elToken.value.trim().replace(/^bot:?/i, '').replace(/[\s"']/g, '') : '';
  const chatId = elChatId ? elChatId.value.trim().replace(/[\s"']/g, '') : '';

  showToast('កំពុងផ្ញើសារសាកល្បងទៅ Telegram...');
  try {
    const res = await fetch('/api/telegram/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botToken, chatId })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      if (data.chatId && elChatId) {
        elChatId.value = data.chatId;
      }
      showToast('🔔 សារតេស្តត្រូវបានផ្ញើចូល Telegram ជោគជ័យ!');
      alert('✅ ជោគជ័យ! សារសាកល្បងត្រូវបានផ្ញើចូល Telegram Chat របស់អ្នករួចរាល់។ សូមចូលទៅពិនិត្យមើលក្នុង Telegram!');
    } else {
      showToast('បរាជ័យក្នុងការផ្ញើសារតេស្ត');
      alert('❌ មិនអាចផ្ញើសារបានឡើយ៖\n\n' + (data.error || 'Error') + '\n\nសូមពិនិត្យមើល៖\n1. តើអ្នកបានចម្លង Token ត្រឹមត្រូវពី @BotFather ដែរឬទេ?\n2. តើ Bot ត្រូវបានទាញចូលក្នុង Group ឬនៅ?');
    }
  } catch (err) {
    showToast('កំហុសពេល Test៖ ' + err.message);
  } finally {
    setButtonLoading(btn, false);
  }
};

// ================= GOOGLE SHEETS CLOUD DATABASE =================
const DEFAULT_SHEETS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbxEoOYzIWcxVhZdlVtNmA4LEX9HKp_D7YGsaGPJuURmNABRpfuGVOEHQ1IUP6cKIkkv/exec';

window.loadSheetsSettings = async function() {
  const elUrl = document.getElementById('sheets-webapp-url');
  const elDoc = document.getElementById('sheets-doc-url');
  const elEnabled = document.getElementById('sheets-enabled');
  const elPill = document.getElementById('sheets-status-pill');
  const elInfo = document.getElementById('sheets-sync-info');
  const elLink = document.getElementById('sheets-open-link');

  let localSaved = {};
  try {
    localSaved = JSON.parse(localStorage.getItem('wedding_sheets_config') || '{}');
  } catch (e) {}

  let cfg = {};
  try {
    const res = await fetch('/api/sheets/config');
    if (res.ok) {
      cfg = await res.json();
    }
  } catch (err) {
    console.error('Failed to load Google Sheets config:', err);
  }

  // Combine server config with local storage backup and permanent default
  const sheetUrl = (cfg.sheetUrl || localSaved.sheetUrl || DEFAULT_SHEETS_WEBAPP_URL).trim();
  const spreadsheetUrl = (cfg.spreadsheetUrl || localSaved.spreadsheetUrl || '').trim();
  const enabled = cfg.enabled !== undefined ? cfg.enabled : true;

  // Persist to localStorage
  try {
    localStorage.setItem('wedding_sheets_config', JSON.stringify({ sheetUrl, spreadsheetUrl, enabled }));
  } catch (e) {}

  // Update input values
  if (elUrl) {
    elUrl.value = sheetUrl;
  }
  if (elDoc && (spreadsheetUrl || !elDoc.value)) {
    elDoc.value = spreadsheetUrl;
  }
  if (elEnabled) {
    elEnabled.checked = enabled;
  }

  if (elLink) {
    const docUrl = spreadsheetUrl || (elDoc && elDoc.value.trim());
    if (docUrl) {
      elLink.href = docUrl;
      elLink.classList.remove('hidden');
    } else {
      elLink.classList.add('hidden');
    }
  }

  if (elPill) {
    const isConfigured = Boolean(sheetUrl && sheetUrl.startsWith('http'));
    if (isConfigured) {
      elPill.textContent = '● Connected';
      elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
    } else {
      elPill.textContent = '○ Not Configured';
      elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200';
    }
  }

  if (elInfo && (cfg.lastSyncAt || localSaved.lastSyncAt)) {
    const dt = new Date(cfg.lastSyncAt || localSaved.lastSyncAt);
    elInfo.textContent = `⚡ ធ្វើសមកាលកម្មចុងក្រោយ (Last Synced): ${dt.toLocaleDateString('km-KH')} ${dt.toLocaleTimeString('km-KH', { hour: '2-digit', minute: '2-digit' })}`;
  }
};

window.saveSheetsSettings = async function(e) {
  if (e) e.preventDefault();
  const submitBtn = document.getElementById('btn-sheets-save') || (e && e.target && e.target.querySelector('button[type="submit"]'));
  setButtonLoading(submitBtn, true, 'កំពុងរក្សាទុក... (Saving...)');
  const elUrl = document.getElementById('sheets-webapp-url');
  const elDoc = document.getElementById('sheets-doc-url');
  const elEnabled = document.getElementById('sheets-enabled');

  let sheetUrl = elUrl ? elUrl.value.trim() : '';
  if (!sheetUrl) {
    sheetUrl = DEFAULT_SHEETS_WEBAPP_URL;
    if (elUrl) elUrl.value = sheetUrl;
  }
  const spreadsheetUrl = elDoc ? elDoc.value.trim() : '';
  const enabled = elEnabled ? elEnabled.checked : true;

  // 1. Immediately write to browser localStorage so it can NEVER be cleared
  try {
    localStorage.setItem('wedding_sheets_config', JSON.stringify({
      sheetUrl,
      spreadsheetUrl,
      enabled,
      savedAt: new Date().toISOString()
    }));
  } catch (err) {}

  showToast('💾 កំពុងរក្សាទុកការកំណត់ Google Sheets...');
  try {
    const res = await fetch('/api/sheets/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheetUrl, spreadsheetUrl, enabled })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast('✅ បានរក្សាទុកការកំណត់ Google Sheets ជោគជ័យ!');

      // Update UI without resetting input fields
      const elPill = document.getElementById('sheets-status-pill');
      if (elPill) {
        elPill.textContent = '● Connected';
        elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
      }
      const elLink = document.getElementById('sheets-open-link');
      if (elLink) {
        if (spreadsheetUrl) {
          elLink.href = spreadsheetUrl;
          elLink.classList.remove('hidden');
        } else {
          elLink.classList.add('hidden');
        }
      }
    } else {
      showToast('បរាជ័យ៖ ' + (data.error || 'Failed to save'));
    }
  } catch (err) {
    showToast('កំហុសពេល Save៖ ' + err.message);
  } finally {
    setButtonLoading(submitBtn, false);
  }
};

window.testSheetsConnection = async function() {
  const btn = document.getElementById('btn-sheets-test');
  setButtonLoading(btn, true, 'កំពុងតេស្ត... (Testing...)');
  const elUrl = document.getElementById('sheets-webapp-url');
  const elDoc = document.getElementById('sheets-doc-url');
  const elEnabled = document.getElementById('sheets-enabled');
  let sheetUrl = elUrl ? elUrl.value.trim() : '';
  if (!sheetUrl) sheetUrl = DEFAULT_SHEETS_WEBAPP_URL;
  if (elUrl && !elUrl.value) elUrl.value = sheetUrl;

  showToast('🔍 កំពុងតេស្តការតភ្ជាប់ទៅ Google Sheet...');
  try {
    const res = await fetch('/api/sheets/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheetUrl })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      // Auto-persist valid URL
      const spreadsheetUrl = elDoc ? elDoc.value.trim() : '';
      const enabled = elEnabled ? elEnabled.checked : true;
      try {
        localStorage.setItem('wedding_sheets_config', JSON.stringify({ sheetUrl, spreadsheetUrl, enabled }));
      } catch (e) {}

      showToast('🎉 បានភ្ជាប់ជាមួយ Google Sheet ជោគជ័យ!');
      const guestsCount = (data.counts && data.counts.guests !== undefined) ? data.counts.guests : (data.totalRows !== undefined ? data.totalRows : 0);
      const wishesCount = (data.counts && data.counts.wishes !== undefined) ? data.counts.wishes : '-';
      const testedUrl = data.testedUrl || sheetUrl;
      const shortUrl = testedUrl.length > 68 ? (testedUrl.slice(0, 46) + '...' + testedUrl.slice(-18)) : testedUrl;
      const usingDefaultWarning = (spreadsheetUrl && sheetUrl === DEFAULT_SHEETS_WEBAPP_URL)
        ? '\n\n⚠️ ចំណាំ៖ អ្នកកំពុងប្រើ Web App URL ចាស់ (Default)។ បើអ្នកប្ដូរ Google Sheet ថ្មី សូម Deploy Apps Script ក្នុង Sheet ថ្មី រួចយក /exec URL ថ្មីមកដាក់ក្នុងប្រអប់ទី ១ (Web App URL)!'
        : '';
      alert(`✅ ជោគជ័យ! ការតភ្ជាប់ដំណើរការល្អឥតខ្ចោះ។\n\nSheet Title: "${data.sheetTitle}"\nWeb App URL: ${shortUrl}\nភ្ញៀវ (Guests): ${guestsCount} នាក់ | ពាក្យជូនពរ (Wishes): ${wishesCount}${usingDefaultWarning}`);

      const elPill = document.getElementById('sheets-status-pill');
      if (elPill) {
        elPill.textContent = '● Connected';
        elPill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
      }
    } else {
      showToast('បរាជ័យក្នុងការតភ្ជាប់ Google Sheet');
      alert(`❌ មិនអាចភ្ជាប់បានឡើយ៖\n\n${data.error || 'Error'}\n\nសូមពិនិត្យមើល៖\n1. តើអ្នកបានចុច Deploy ជា "Web app" ហើយឬនៅ?\n2. តើបានកំណត់ "Who has access" ជា "Anyone" ដែរឬទេ?\n3. តើ Web App URL បញ្ចប់ដោយ "/exec" ដែរឬទេ?`);
    }
  } catch (err) {
    showToast('កំហុសពេល Test៖ ' + err.message);
  } finally {
    setButtonLoading(btn, false);
  }
};

window.pullFromSheets = async function() {
  const btn = document.getElementById('btn-sheets-pull');
  const spin = document.getElementById('icon-sheets-pull-spin');
  if (spin) spin.classList.add('animate-spin');
  setButtonLoading(btn, true, 'កំពុងទាញយក... (Pulling...)');
  const elUrl = document.getElementById('sheets-webapp-url');
  let sheetUrl = elUrl ? elUrl.value.trim() : '';
  if (!sheetUrl) sheetUrl = DEFAULT_SHEETS_WEBAPP_URL;
  if (elUrl && !elUrl.value) elUrl.value = sheetUrl;
  showToast('🔄 កំពុងទាញទិន្នន័យទាំងអស់ពី Google Sheets...');

  try {
    const res = await fetch('/api/sheets/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheetUrl, target: 'all' })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(`✅ ${data.message}`);
      alert(`🎉 ជោគជ័យ!\n\n${data.message}`);
      await Promise.all([
        loadGuests(),
        loadWishes(),
        loadWeddingData(),
        loadUsers(),
        loadStats(),
        loadSheetsSettings()
      ]);
    } else {
      showToast('បរាជ័យ៖ ' + (data.error || 'Error pulling data'));
      alert(`❌ មិនអាចទាញទិន្នន័យបានឡើយ៖\n\n${data.error || 'Error'}`);
    }
  } catch (err) {
    showToast('កំហុសពេល Pull៖ ' + err.message);
  } finally {
    if (spin) spin.classList.remove('animate-spin');
    setButtonLoading(btn, false);
  }
};

window.pushToSheets = async function() {
  if (!confirm('តើអ្នកពិតជាចង់បញ្ជូនទិន្នន័យទាំងអស់ (ភ្ញៀវ, ពាក្យជូនពរ, ការកំណត់មង្គលការ, Users) ទៅកាន់ Google Sheet មែនទេ? (វានឹងធ្វើបច្ចុប្បន្នភាពលើគ្រប់ Sheets ទាំងអស់)')) return;

  const btn = document.getElementById('btn-sheets-push');
  setButtonLoading(btn, true, 'កំពុងបញ្ជូន... (Syncing...)');
  const elUrl = document.getElementById('sheets-webapp-url');
  let sheetUrl = elUrl ? elUrl.value.trim() : '';
  if (!sheetUrl) sheetUrl = DEFAULT_SHEETS_WEBAPP_URL;
  if (elUrl && !elUrl.value) elUrl.value = sheetUrl;

  showToast('⬆️ កំពុងបញ្ជូនទិន្នន័យទាំងអស់ទៅ Google Sheets...');
  try {
    const res = await fetch('/api/sheets/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheetUrl, target: 'all' })
    });
    const data = await res.json();
    if (res.ok && data.success) {
      showToast(`🎉 ${data.message}`);
      alert(`✅ ${data.message}`);
      await loadSheetsSettings();
    } else {
      showToast('បរាជ័យ៖ ' + (data.error || 'Error'));
      alert(`❌ មិនអាចបញ្ជូនបានឡើយ៖\n\n${data.error || 'Error'}`);
    }
  } catch (err) {
    showToast('កំហុសពេល Push៖ ' + err.message);
  } finally {
    setButtonLoading(btn, false);
  }
};

window.openAppsScriptModal = async function() {
  const modal = document.getElementById('modal-apps-script');
  const box = document.getElementById('apps-script-code-box');
  if (modal) modal.classList.add('active');

  if (box && !box.value) {
    try {
      const res = await fetch('/api/sheets/script-code');
      const data = await res.json();
      if (data.success && data.code) {
        box.value = data.code;
      }
    } catch (e) {
      console.warn('Failed to load apps script code:', e);
    }
  }
};

window.closeAppsScriptModal = function() {
  const modal = document.getElementById('modal-apps-script');
  if (modal) modal.classList.remove('active');
};

window.copyAppsScriptCode = function() {
  const box = document.getElementById('apps-script-code-box');
  const btn = document.getElementById('btn-copy-script');
  if (!box || !box.value) return;

  navigator.clipboard.writeText(box.value).then(() => {
    showToast('📋 បានចម្លងកូដ Google Apps Script រួចរាល់!');
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = '<span>✅ Copied!</span>';
      setTimeout(() => { btn.innerHTML = orig; }, 2000);
    }
  }).catch(() => {
    box.select();
    document.execCommand('copy');
    showToast('📋 បានចម្លងកូដរួចរាល់!');
  });
};


// ================= PER-SECTION SETTINGS SHEETS (NO JSON) =================
let _settingSheets = [];
let _activeSettingSheetName = 'Theme';

function escapeSettingsHtml(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getActiveSettingSheet() {
  if (!_settingSheets.length) return null;
  return _settingSheets.find((sh) => sh.name === _activeSettingSheetName) || _settingSheets[0];
}

function getFilteredSheetRows(sheet) {
  if (!sheet) return [];
  const q = ((document.getElementById('settings-sheet-search') || {}).value || '').trim().toLowerCase();
  if (!q) return sheet.rows || [];
  return (sheet.rows || []).filter((row) =>
    row.some((cell) => String(cell === null || cell === undefined ? '' : cell).toLowerCase().includes(q))
  );
}

window.selectSettingSheetTab = function(name) {
  _activeSettingSheetName = name;
  renderSettingsSheetTabs();
  renderSettingsSheetTable();
};

function renderSettingsSheetTabs() {
  const tabsEl = document.getElementById('settings-sheet-tabs');
  if (!tabsEl) return;
  tabsEl.innerHTML = _settingSheets.map((sh) => {
    const active = sh.name === _activeSettingSheetName;
    const cls = active
      ? 'bg-[#4E3227] text-white border-[#4E3227] shadow-2xs'
      : 'bg-[#FAF7F2] text-[#4E3227] border-[#E5D5BC] hover:bg-[#F1E8D9]';
    const count = (sh.rows || []).length;
    return `<button type="button" onclick="selectSettingSheetTab('${escapeSettingsHtml(sh.name)}')" class="px-3 py-1.5 rounded-xl border text-[11px] font-bold transition cursor-pointer flex items-center gap-1.5 ${cls}">
      <span class="w-2 h-2 rounded-full shrink-0" style="background:${escapeSettingsHtml(sh.color || '#4E3227')}"></span>
      <span>${escapeSettingsHtml(sh.name)}</span>
      <span class="opacity-75 text-[10px]">(${count})</span>
    </button>`;
  }).join('');
}

window.loadSettingsSheetPreview = async function() {
  const tbody = document.getElementById('settings-sheet-tbody');
  const countEl = document.getElementById('settings-sheet-count');
  if (!tbody) return;

  try {
    const res = await fetch('/api/sheets/settings-rows');
    const data = await res.json();
    if (!data || !data.success) throw new Error((data && data.error) || 'Failed to load');

    _settingSheets = Array.isArray(data.sheets) ? data.sheets : [];
    if (!_settingSheets.some((sh) => sh.name === _activeSettingSheetName) && _settingSheets.length > 0) {
      _activeSettingSheetName = _settingSheets[0].name;
    }

    const totalSheets = _settingSheets.length;
    if (countEl) countEl.textContent = `${totalSheets} sheets`;

    renderSettingsSheetTabs();
    renderSettingsSheetTable();
  } catch (err) {
    console.warn('Failed to load settings sheets preview:', err);
    tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-red-500">មិនអាចផ្ទុកតារាងការកំណត់បានឡើយ៖ ${escapeSettingsHtml(err.message)}</td></tr>`;
  }
};

window.renderSettingsSheetTable = function() {
  const thead = document.getElementById('settings-sheet-thead');
  const tbody = document.getElementById('settings-sheet-tbody');
  const activeNameEl = document.getElementById('settings-sheet-active-name');
  const countEl = document.getElementById('settings-sheet-count');
  if (!thead || !tbody) return;

  const sheet = getActiveSettingSheet();
  if (!sheet) {
    tbody.innerHTML = '<tr><td colspan="5" class="px-4 py-8 text-center text-gray-400">មិនមានទិន្នន័យ</td></tr>';
    return;
  }

  if (activeNameEl) activeNameEl.textContent = sheet.name;
  const rows = getFilteredSheetRows(sheet);
  if (countEl) {
    countEl.textContent = `${_settingSheets.length} sheets • ${rows.length} rows in ${sheet.name}`;
  }

  const headers = sheet.headers || [];
  thead.style.backgroundColor = sheet.color || '#4E3227';
  thead.innerHTML = `<tr>
    ${headers.map((h) => `<th class="px-3 py-2.5 font-bold whitespace-nowrap">${escapeSettingsHtml(h)}</th>`).join('')}
    <th class="px-2 py-2.5 font-bold whitespace-nowrap w-14 text-center">Copy</th>
  </tr>`;

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${headers.length + 1}" class="px-4 py-8 text-center text-gray-400">រកមិនឃើញទិន្នន័យក្នុង Tab "${escapeSettingsHtml(sheet.name)}" ឡើយ</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((row) => {
    const origIdx = (sheet.rows || []).indexOf(row);
    const rowBg = origIdx % 2 === 0 ? 'bg-white' : 'bg-[#FAF6ED]/50';
    const cells = row.map((cell, cIdx) => {
      const val = cell === null || cell === undefined ? '' : String(cell);
      const isHex = /^#[0-9a-fA-F]{6}$/.test(val.trim());
      if (isHex) {
        return `<td class="px-3 py-2 text-[11px] font-mono align-top whitespace-nowrap">
          <span class="inline-flex items-center gap-1.5">
            <span class="w-3.5 h-3.5 rounded border border-gray-300 shrink-0" style="background:${escapeSettingsHtml(val.trim())}"></span>
            <span>${escapeSettingsHtml(val)}</span>
          </span>
        </td>`;
      }
      const cls = (sheet.mode === 'kv' && cIdx === 0)
        ? 'font-mono text-[#4E3227] whitespace-nowrap'
        : (sheet.mode === 'kv' && cIdx === 3)
          ? 'font-mono text-center'
          : 'text-gray-900 break-all max-w-[340px]';
      return `<td class="px-3 py-2 text-[11px] align-top ${cls}">${escapeSettingsHtml(val)}</td>`;
    }).join('');
    return `<tr class="${rowBg} hover:bg-[#F5EBDC]/60 transition">
      ${cells}
      <td class="px-2 py-2 align-top text-center">
        <button type="button" onclick="copySingleSettingRow(${origIdx})" title="Copy ជួរនេះសម្រាប់ Paste ចូល Sheet" class="px-2 py-1 rounded-lg bg-[#FAF7F2] hover:bg-emerald-100 text-[#4E3227] hover:text-emerald-800 border border-[#E5D5BC] text-[10px] font-bold transition cursor-pointer">📋</button>
      </td>
    </tr>`;
  }).join('');
};

function sanitizeTsvCell(val) {
  return String(val === null || val === undefined ? '' : val)
    .replace(/\r?\n/g, ' ')
    .replace(/\t/g, ' ');
}

function buildSheetTSV(sheet, rows, includeHeader = true) {
  const lines = [];
  if (includeHeader) {
    lines.push((sheet.headers || []).map(sanitizeTsvCell).join('\t'));
  }
  rows.forEach((row) => {
    lines.push(row.map(sanitizeTsvCell).join('\t'));
  });
  return lines.join('\n');
}

function copyTextFallback(text, successMsg) {
  const done = () => showToast(successMsg);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    });
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    done();
  }
}

window.copySingleSettingRow = function(index) {
  const sheet = getActiveSettingSheet();
  if (!sheet || !sheet.rows || !sheet.rows[index]) return;
  const tsv = buildSheetTSV(sheet, [sheet.rows[index]], false);
  copyTextFallback(tsv, `📋 បាន Copy ជួរ #${index + 1} ពី Tab "${sheet.name}"!`);
};

window.copySettingsForSheet = function(includeHeader = true) {
  const sheet = getActiveSettingSheet();
  if (!sheet) return;
  const rows = getFilteredSheetRows(sheet);
  if (rows.length === 0) {
    showToast('⚠️ មិនមានទិន្នន័យសម្រាប់ Copy ឡើយ');
    return;
  }
  const tsv = buildSheetTSV(sheet, rows, includeHeader);
  const label = includeHeader ? 'រួមទាំង Header' : 'គ្មាន Header';
  copyTextFallback(tsv, `📋 បាន Copy Tab "${sheet.name}" (${rows.length} ជួរ, ${label}) — ចុច Ctrl+V ក្នុង Google Sheet!`);
  if (includeHeader) {
    const btn = document.getElementById('btn-copy-settings-tsv');
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = '<span>✅ Copied!</span>';
      setTimeout(() => { btn.innerHTML = orig; }, 2000);
    }
  }
};

window.downloadSettingsCSV = function() {
  const sheet = getActiveSettingSheet();
  if (!sheet) return;
  const rows = getFilteredSheetRows(sheet);
  if (rows.length === 0) {
    showToast('⚠️ មិនមានទិន្នន័យសម្រាប់ Download ឡើយ');
    return;
  }
  const csvCell = (val) => {
    const s = String(val === null || val === undefined ? '' : val);
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [(sheet.headers || []).map(csvCell).join(',')];
  rows.forEach((row) => lines.push(row.map(csvCell).join(',')));
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sheet.name}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`⬇️ បាន Download ${sheet.name}.csv (${rows.length} rows)`);
};
