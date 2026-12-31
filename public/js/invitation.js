// Force start at top of page on reload (disables browser scroll restoration)
if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual';
}

// Clear any anchor hash on reload so browser never jumps down to a section
if (window.location.hash) {
  try {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch (e) {}
}

let userHasInteractedWithScroll = false;
const markUserScrollInteraction = () => { userHasInteractedWithScroll = true; };
window.addEventListener('wheel', markUserScrollInteraction, { passive: true, once: true });
window.addEventListener('touchmove', markUserScrollInteraction, { passive: true, once: true });
window.addEventListener('keydown', markUserScrollInteraction, { passive: true, once: true });

function resetScrollToTopInstant() {
  if (userHasInteractedWithScroll) return;
  try {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  } catch (e) {
    window.scrollTo(0, 0);
  }
  if (document.documentElement) document.documentElement.scrollTop = 0;
  if (document.body) document.body.scrollTop = 0;
}

resetScrollToTopInstant();
window.addEventListener('load', () => {
  resetScrollToTopInstant();
  requestAnimationFrame(resetScrollToTopInstant);
  setTimeout(resetScrollToTopInstant, 60);
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    userHasInteractedWithScroll = false;
  }
  resetScrollToTopInstant();
  requestAnimationFrame(resetScrollToTopInstant);
});
window.addEventListener('beforeunload', () => {
  userHasInteractedWithScroll = false;
  resetScrollToTopInstant();
});

// State management
let currentLang = 'kh';
let weddingData = null;
let currentGuest = null;
let isAudioPlaying = false;
let userPausedMusic = false;
const audioPlayer = new Audio();

// YouTube Background Music Player State (Lazy-mounted on user gesture to save ~130MB RAM on initial load)
let ytMusicPlayer = null;
let isYtMusicActive = false;
let pendingYtPlay = false;
let pendingYtId = null;
let ytPlayerMounting = false;

// Extract YouTube Video ID from any YouTube URL format (youtu.be, watch?v=, embed, shorts)
function extractYouTubeId(url) {
  if (!url) return null;
  const match = String(url).trim().match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/);
  return match ? match[1] : null;
}

// Convert any YouTube link into a clean Embed URL
function formatYouTubeEmbedUrl(url) {
  if (!url) return '';
  const videoId = extractYouTubeId(url);
  if (videoId) {
    return `https://www.youtube.com/embed/${videoId}?enablejsapi=1&rel=0&modestbranding=1`;
  }
  return String(url).trim();
}

// Convert any Google Drive share link into a right-sized high-speed CDN image URL
function resolveGoogleDriveUrl(url, maxWidth) {
  if (!url || typeof url !== 'string') return url;
  const trimmed = url.trim();
  const driveRegex = /(?:drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=view&)?id=|uc\?(?:export=download&)?id=|thumbnail\?id=)|lh3\.googleusercontent\.com\/d\/)([a-zA-Z0-9_-]+)/;
  const match = trimmed.match(driveRegex);
  if (match && match[1]) {
    const w = Number(maxWidth);
    const sizeSuffix = Number.isFinite(w) && w > 0 ? `=w${Math.round(w)}` : '';
    return `https://lh3.googleusercontent.com/d/${match[1]}${sizeSuffix}`;
  }
  return trimmed;
}

// Lazily load external script/stylesheet once on demand (e.g., Swiper, Chinese CJK font)
const _loadedExternalAssets = new Set();
function loadStylesheetOnce(href) {
  if (_loadedExternalAssets.has(href)) return;
  _loadedExternalAssets.add(href);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}
function loadScriptOnce(src) {
  if (_loadedExternalAssets.has(src)) return Promise.resolve();
  _loadedExternalAssets.add(src);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

// Preload the lightweight YouTube IFrame API script (~1KB) without mounting any iframe,
// so YT.Player can be constructed synchronously inside the user's click gesture.
function preloadYouTubeIframeAPI() {
  if (window.YT && window.YT.Player) return;
  if (document.getElementById('yt-iframe-api-script')) return;
  const tag = document.createElement('script');
  tag.id = 'yt-iframe-api-script';
  tag.src = 'https://www.youtube.com/iframe_api';
  const firstScript = document.getElementsByTagName('script')[0];
  if (firstScript && firstScript.parentNode) {
    firstScript.parentNode.insertBefore(tag, firstScript);
  } else {
    document.head.appendChild(tag);
  }
}

// Mount YouTube IFrame Player only when the user actually requests playback
function mountYouTubeMusicPlayer() {
  if (!pendingYtId) return;
  if (ytMusicPlayer && typeof ytMusicPlayer.loadVideoById === 'function') {
    if (pendingYtPlay && !userPausedMusic) {
      try {
        if (typeof ytMusicPlayer.unMute === 'function') ytMusicPlayer.unMute();
        ytMusicPlayer.playVideo();
      } catch (e) {}
    }
    return;
  }
  if (ytPlayerMounting) return;
  ytPlayerMounting = true;

  const ytId = pendingYtId;
  const setupYT = () => {
    if (ytMusicPlayer && typeof ytMusicPlayer.loadVideoById === 'function') {
      ytPlayerMounting = false;
      try {
        if (pendingYtPlay && !userPausedMusic) ytMusicPlayer.loadVideoById(ytId);
        else ytMusicPlayer.cueVideoById(ytId);
      } catch (e) {}
      return;
    }
    if (window.YT && window.YT.Player) {
      try {
        const playerVars = {
          autoplay: pendingYtPlay && !userPausedMusic ? 1 : 0,
          loop: 1,
          playlist: ytId,
          playsinline: 1,
          enablejsapi: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          rel: 0
        };
        if (window.location && /^https?:$/i.test(window.location.protocol)) {
          playerVars.origin = window.location.origin;
        }
        ytMusicPlayer = new YT.Player('yt-bg-audio-container', {
          height: '2',
          width: '2',
          videoId: ytId,
          playerVars,
          events: {
            onReady: (e) => {
              ytPlayerMounting = false;
              if (pendingYtPlay && !userPausedMusic) {
                try {
                  if (typeof e.target.unMute === 'function') e.target.unMute();
                  e.target.playVideo();
                } catch (err) {}
              }
            },
            onStateChange: (e) => {
              if (!window.YT) return;
              if (e.data === YT.PlayerState.PLAYING) {
                isAudioPlaying = true;
                pendingYtPlay = false;
                updateMusicBtn();
              } else if (e.data === YT.PlayerState.PAUSED) {
                isAudioPlaying = false;
                updateMusicBtn();
              } else if (e.data === YT.PlayerState.ENDED) {
                if (!userPausedMusic) {
                  try { e.target.playVideo(); } catch (err) {}
                } else {
                  isAudioPlaying = false;
                  updateMusicBtn();
                }
              }
            },
            onError: (e) => {
              ytPlayerMounting = false;
              isAudioPlaying = false;
              updateMusicBtn();
              console.warn('YouTube background music error:', e && e.data);
            }
          }
        });
      } catch (err) {
        ytPlayerMounting = false;
        console.error('Error creating YouTube audio player:', err);
      }
    }
  };

  if (window.YT && window.YT.Player) {
    setupYT();
  } else {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = function() {
      if (typeof prevCallback === 'function') prevCallback();
      setupYT();
    };
    preloadYouTubeIframeAPI();
  }
}

// Initialize Background Music (Supports standard MP3 audio file OR lazy YouTube video link)
function initMusic(musicUrl) {
  if (!musicUrl) musicUrl = '/audio/wedding-music.mp3';
  const ytId = extractYouTubeId(musicUrl);

  if (ytId) {
    isYtMusicActive = true;
    pendingYtId = ytId;
    try { audioPlayer.pause(); } catch (e) {}
    // Preload only the tiny YT API loader script on idle; iframe mounts on user gesture
    if ('requestIdleCallback' in window) {
      requestIdleCallback(preloadYouTubeIframeAPI, { timeout: 1200 });
    } else {
      setTimeout(preloadYouTubeIframeAPI, 300);
    }
  } else {
    isYtMusicActive = false;
    pendingYtId = null;
    audioPlayer.src = musicUrl;
    audioPlayer.loop = true;
    audioPlayer.preload = 'none';
  }
}

// Convert Arabic digits (0-9) to authentic Khmer numerals (០-៩)
function toKhmerNumber(val) {
  if (val === null || val === undefined) return '';
  const khmerDigits = ['០', '១', '២', '៣', '៤', '៥', '៦', '៧', '៨', '៩'];
  return String(val).replace(/[0-9]/g, digit => khmerDigits[parseInt(digit, 10)]);
}

const PRELOADER_MIN_DISPLAY_MS = 2200;
const PRELOADER_HOLD_AT_100_MS = 300;
let preloaderStartTime = performance.now();
const loaderAssetsReady = window.__loaderAssetsReady || Promise.resolve();
const coverAssetsReady = window.__coverAssetsReady || Promise.resolve();
let preloaderProgressRaf = null;
let preloaderCurrentPct = 0;
let preloaderExiting = false;

function setPreloaderProgressUI(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  preloaderCurrentPct = clamped;
  const pctEl = document.getElementById('preloader-percent');
  const fillEl = document.getElementById('preloader-fill');
  const stageEl = document.getElementById('preloader-bar-stage');
  const finialEl = document.getElementById('preloader-finial');
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (fillEl) fillEl.style.width = `${clamped}%`;
  if (stageEl) stageEl.style.setProperty('--progress-pct', `${clamped}%`);
  if (finialEl) finialEl.style.left = `${clamped}%`;
}

// Smoothly animate 0% -> 94% once the full loader (background & components) is visible
loaderAssetsReady.then(function startPreloaderProgressTick() {
  preloaderStartTime = performance.now();
  const step = () => {
    if (preloaderExiting) return;
    const elapsed = performance.now() - preloaderStartTime;
    const ratio = Math.min(1, elapsed / PRELOADER_MIN_DISPLAY_MS);
    const eased = 1 - Math.pow(1 - ratio, 3);
    const targetPct = Math.min(94, eased * 94);
    if (targetPct > preloaderCurrentPct) {
      setPreloaderProgressUI(targetPct);
    }
    if (ratio < 1 && document.getElementById('app-preloader')) {
      preloaderProgressRaf = requestAnimationFrame(step);
    }
  };
  preloaderProgressRaf = requestAnimationFrame(step);
});

// Wait for fonts + minimum duration, complete to 100%, hold 300ms, then smoothly reveal hero
function hidePreloader(immediate = false) {
  const preloader = document.getElementById('app-preloader');
  if (!preloader || preloaderExiting) return;

  const fontsReady = (document.fonts && document.fonts.ready)
    ? Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))])
    : Promise.resolve();

  // Wait for loader assets, fonts and cover images so Card 1 never appears half-loaded
  Promise.all([loaderAssetsReady, fontsReady, coverAssetsReady]).then(() => {
    if (!preloader || preloaderExiting) return;
    const elapsed = performance.now() - preloaderStartTime;
    const remaining = immediate ? 0 : Math.max(0, PRELOADER_MIN_DISPLAY_MS - elapsed);

    setTimeout(() => {
      if (!preloader || preloaderExiting) return;
      preloaderExiting = true;
      if (preloaderProgressRaf) {
        cancelAnimationFrame(preloaderProgressRaf);
        preloaderProgressRaf = null;
      }
      setPreloaderProgressUI(100);

      setTimeout(() => {
        if (!preloader || preloader.classList.contains('loaded')) return;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            let removed = false;
            const cleanup = () => {
              if (removed) return;
              removed = true;
              try { preloader.remove(); } catch (e) {}
            };
            preloader.addEventListener('transitionend', (e) => {
              if (e.target === preloader && (e.propertyName === 'transform' || e.propertyName === 'opacity')) {
                cleanup();
              }
            });
            preloader.classList.add('loaded');
            setTimeout(cleanup, 1200);
          });
        });
      }, immediate ? 0 : PRELOADER_HOLD_AT_100_MS);
    }, remaining);
  });
}

// DOM Content Loaded
document.addEventListener('DOMContentLoaded', async () => {
  resetScrollToTopInstant();

  const hasSSRData = Boolean(window.__INITIAL_WEDDING_DATA__);
  const hasSSRGuest = Boolean(window.__INITIAL_GUEST__);

  // Instant hydration from SSR (eliminates blocking API waterfall on guest visits)
  if (hasSSRData) {
    weddingData = window.__INITIAL_WEDDING_DATA__;
    if (hasSSRGuest) {
      currentGuest = window.__INITIAL_GUEST__;
    }
    const preloaderCouple = document.getElementById('preloader-couple');
    if (preloaderCouple && weddingData?.wedding) {
      const groomKh = weddingData.wedding.groom?.name_kh || 'ឡេង ចាន់ណារៈ';
      const brideKh = weddingData.wedding.bride?.name_kh || 'នាត ស្រីនិច';
      preloaderCouple.textContent = `${groomKh} & ${brideKh}`;
    }

    initPetals();
    initCountdown();
    initEventListeners();
    renderAll();
    initLucideIcons();
    initLenisSmoothScroll();
    initBottomNavScrollSpy();
    initScrollReveal();
    resetScrollToTopInstant();
    hidePreloader();

    // Initialize music metadata synchronously so first click / Open Invitation never races
    const musicUrl = (weddingData?.wedding && weddingData.wedding.music_url) || '/audio/wedding-music.mp3';
    initMusic(musicUrl);

    // Defer non-critical Fancybox 5 prefetch so first paint is never delayed
    if ('requestIdleCallback' in window) {
      requestIdleCallback(ensureFancyboxLoaded, { timeout: 1500 });
    } else {
      setTimeout(ensureFancyboxLoaded, 400);
    }

    // If URL had a guest param not hydrated by SSR, fetch silently without blocking UI
    if (!hasSSRGuest) {
      checkGuestParameter().then(() => {
        if (currentGuest) renderAll();
      }).catch(() => {});
    }
    return;
  }

  // Fallback for non-SSR static preview
  const preloaderTimer = setTimeout(() => {
    hidePreloader(true);
  }, 2500);

  try {
    await Promise.all([
      fetchWeddingData(),
      checkGuestParameter()
    ]);
  } catch (err) {
    console.error('Initialization fetch error:', err);
  } finally {
    clearTimeout(preloaderTimer);
    initPetals();
    initCountdown();
    initEventListeners();
    renderAll();
    initLucideIcons();
    initLenisSmoothScroll();
    initBottomNavScrollSpy();
    initScrollReveal();
    resetScrollToTopInstant();
    hidePreloader();
    setTimeout(ensureFancyboxLoaded, 600);
  }
});

// Fetch wedding data from API
async function fetchWeddingData() {
  try {
    const res = await fetch('/api/wedding?_t=' + Date.now(), { cache: 'no-store' });
    weddingData = await res.json();
    if (weddingData?.wedding) {
      const preloaderCouple = document.getElementById('preloader-couple');
      if (preloaderCouple) {
        const groomKh = weddingData.wedding.groom?.name_kh || 'ឡេង ចាន់ណារៈ';
        const brideKh = weddingData.wedding.bride?.name_kh || 'នាត ស្រីនិច';
        preloaderCouple.textContent = `${groomKh} & ${brideKh}`;
      }
    }
    const musicUrl = (weddingData.wedding && weddingData.wedding.music_url) || '/audio/wedding-music.mp3';
    initMusic(musicUrl);
  } catch (err) {
    console.error('Failed to load wedding data:', err);
  }
}

// Check guest parameter from URL (friendly routes: /to/:name, /invite/:name, /invitation/:slug, ?to=...)
async function checkGuestParameter() {
  const urlParams = new URLSearchParams(window.location.search);
  let guestSlug = urlParams.get('to') || urlParams.get('guest');

  // Check friendly pathnames: /to/:guest, /invite/:guest, /invitation/:slug
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  if (pathParts.length >= 2) {
    const prefix = pathParts[0].toLowerCase();
    if (prefix === 'to' || prefix === 'invite' || prefix === 'invitation') {
      guestSlug = decodeURIComponent(pathParts.slice(1).join('/'));
    }
  }

  if (guestSlug) {
    const rawClean = decodeURIComponent(guestSlug).replace(/\+/g, ' ').trim();
    const cleanWithSpaces = rawClean.replace(/-/g, ' ');
    const isGeneral = rawClean.toLowerCase() === 'guest' || rawClean.toLowerCase() === 'guests';

    if (isGeneral) {
      currentGuest = {
        id: null,
        slug: 'guest',
        isGeneralGuest: true,
        name: '',
        name_en: '',
        side: 'groom',
        pax_allowed: 2
      };
      return;
    }

    try {
      let res = await fetch(`/api/guest/${encodeURIComponent(rawClean)}`);
      if (!res.ok && rawClean !== cleanWithSpaces) {
        res = await fetch(`/api/guest/${encodeURIComponent(cleanWithSpaces)}`);
      }

      if (res.ok) {
        currentGuest = await res.json();
      } else {
        // Guest does not exist and is not 'guest' -> reload to SSR not-invited page
        window.location.href = `/to/${encodeURIComponent(rawClean)}`;
        return;
      }
    } catch (e) {
      console.warn('[Guest lookup error]:', e);
    }
  } else {
    // If no slug provided, default to general guest
    if (!currentGuest) {
      currentGuest = {
        id: null,
        slug: 'guest',
        isGeneralGuest: true,
        name: '',
        name_en: '',
        side: 'groom',
        pax_allowed: 2
      };
    }
  }
}

const THEME_PRESETS = {
  'khmer-foil-embossed': {
    concept: 'khmer-foil-embossed',
    isDark: false,
    primaryColor: '#8B241A',
    accentColor: '#C8A57E',
    secondaryColor: '#6E1811',
    bgColor: '#F3ECE0',
    cardBgColor: '#F8F3EA',
    textColor: '#3B1712',
    borderRadius: 12,
    borderWidth: 2,
    borderStyle: 'double',
    cardOpacity: 96,
    cardBlur: 0,
    backgroundStyle: 'custom-image',
    backgroundImage: '/images/themes/khmer-foil-card.webp',
    bgAttachment: 'scroll',
    iconStyle: 'gold-outline',
    iconShape: 'diamond',
    animationLevel: 'subtle',
    fallingEffect: 'none'
  },
  'khmer-kbach': {
    concept: 'khmer-kbach',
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

const DEFAULT_THEME_CONFIG = {
  ...THEME_PRESETS['khmer-foil-embossed'],
  bgSize: 'cover',
  bgPosition: 'center',
  bgRepeat: 'no-repeat',
  bgOpacity: 100,
  bgBlur: 0
};

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#FFFFFF').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return `rgba(255, 255, 255, ${alpha})`;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getNormalizedThemeConfig() {
  // Always render the bespoke Printed Khmer Foil-Embossed stationery theme
  const preset = THEME_PRESETS['khmer-foil-embossed'];
  return {
    ...DEFAULT_THEME_CONFIG,
    ...preset,
    concept: 'khmer-foil-embossed'
  };
}

function applyThemeConfig() {
  const cfg = getNormalizedThemeConfig();
  const root = document.documentElement;

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', cfg.primaryColor);

  try {
    localStorage.setItem('wedding_last_theme', JSON.stringify({
      primaryColor: cfg.primaryColor,
      accentColor: cfg.accentColor,
      secondaryColor: cfg.secondaryColor,
      bgColor: cfg.bgColor,
      cardBgColor: cfg.cardBgColor,
      backgroundImage: cfg.backgroundImage || ''
    }));
  } catch (_) {}

  root.style.setProperty('--theme-primary', cfg.primaryColor);
  root.style.setProperty('--primary', cfg.primaryColor);
  root.style.setProperty('--theme-accent', cfg.accentColor);
  root.style.setProperty('--accent', cfg.accentColor);
  root.style.setProperty('--theme-secondary', cfg.secondaryColor);
  root.style.setProperty('--theme-bg', cfg.bgColor);
  root.style.setProperty('--bg-cream', cfg.bgColor);
  const cardAlphaNum = Math.max(0, Math.min(1, cfg.cardOpacity / 100));
  root.style.setProperty('--theme-card-bg', cfg.cardBgColor);
  root.style.setProperty('--theme-card-alpha', hexToRgba(cfg.cardBgColor, cardAlphaNum));
  root.style.setProperty('--theme-card-blur', `${cfg.cardBlur}px`);
  root.style.setProperty('--theme-text', cfg.textColor);
  root.style.setProperty('--theme-radius', `${cfg.borderRadius}px`);
  root.style.setProperty('--theme-radius-sm', `${Math.max(4, Math.round(cfg.borderRadius * 0.6))}px`);
  root.style.setProperty('--theme-border-width', `${cfg.borderWidth}px`);
  root.style.setProperty('--theme-border-style', cfg.borderStyle);
  root.style.setProperty('--theme-bg-opacity', String(cfg.bgOpacity / 100));
  root.style.setProperty('--theme-bg-blur', `${cfg.bgBlur}px`);
  root.style.setProperty('--theme-bg-position', cfg.bgPosition);
  root.style.setProperty('--theme-bg-attachment', cfg.bgAttachment);

  if (cfg.bgSize && cfg.bgSize !== 'auto') {
    root.style.setProperty('--theme-bg-size', cfg.bgSize.endsWith('px') ? `${cfg.bgSize} ${cfg.bgSize}` : cfg.bgSize);
  } else {
    root.style.removeProperty('--theme-bg-size');
  }
  if (cfg.bgRepeat && cfg.bgRepeat !== 'auto') {
    root.style.setProperty('--theme-bg-repeat', cfg.bgRepeat);
  } else {
    root.style.removeProperty('--theme-bg-repeat');
  }

  // Resolve background layer image URL for ::before pseudo-element (enables clean opacity + blur)
  const svgBgMap = {
    'khmer-kbach-gold': '/images/backgrounds/khmer-kbach-gold.svg',
    'angkor-lotus': '/images/backgrounds/angkor-lotus.svg',
    'botanical-leaves': '/images/backgrounds/botanical-leaves.svg',
    'sakura-blossom': '/images/backgrounds/sakura-blossom.svg',
    'art-deco-arch': '/images/backgrounds/art-deco-arch.svg',
    'champagne-bokeh': '/images/backgrounds/champagne-bokeh.svg',
    'starry-constellation': '/images/backgrounds/starry-constellation.svg',
    'damask-brocade': '/images/backgrounds/damask-brocade.svg',
    'watercolor-wash': '/images/backgrounds/watercolor-wash.svg',
    'minimal-marble': '/images/backgrounds/minimal-marble.svg'
  };
  if (cfg.backgroundStyle === 'custom-image' && cfg.backgroundImage) {
    const resolvedBg = resolveGoogleDriveUrl(cfg.backgroundImage, 720);
    root.style.setProperty('--theme-bg-image', `url('${resolvedBg.replace(/'/g, "\\'")}')`);
  } else if (svgBgMap[cfg.backgroundStyle]) {
    root.style.setProperty('--theme-bg-image', `url('${svgBgMap[cfg.backgroundStyle]}')`);
  } else if (cfg.backgroundStyle === 'khmer-silk') {
    root.style.setProperty('--theme-bg-image', `url('/images/components/khmer-silk-bg.jpg')`);
  } else if (cfg.backgroundStyle === 'chinese-silk') {
    root.style.setProperty('--theme-bg-image', `url('/images/components/chinese-silk-bg.svg')`);
  } else {
    root.style.removeProperty('--theme-bg-image');
  }

  // Load CJK font only when Chinese concept is actually selected (saves 61KB CSS + CJK font glyphs otherwise)
  if (cfg.concept === 'chinese') {
    loadStylesheetOnce('https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;700&display=swap');
  }

  const isInvClosed = document.documentElement.classList.contains('inv-closed') || !invitationOpened;
  document.body.className = [
    'wedding-bg-pattern',
    'has-bg-layer',
    'min-h-screen',
    'relative',
    'notranslate',
    isInvClosed ? 'inv-closed' : 'inv-opened',
    'theme-configured',
    `concept-${cfg.concept}`,
    `bg-style-${cfg.backgroundStyle}`,
    `bg-attach-${cfg.bgAttachment}`,
    `icon-style-${cfg.iconStyle}`,
    `icon-shape-${cfg.iconShape}`,
    `anim-${cfg.animationLevel}`,
    currentLang === 'en' ? 'lang-en' : 'lang-kh'
  ].join(' ');

  if (typeof initConceptSignatureEffects === 'function') {
    initConceptSignatureEffects(cfg.concept);
  }
  return cfg;
}

let conceptFxCleanup = null;
function initConceptSignatureEffects(concept) {
  if (typeof conceptFxCleanup === 'function') {
    conceptFxCleanup();
    conceptFxCleanup = null;
  }
  const root = document.documentElement;
  root.style.removeProperty('--parallax-bg-y');
  root.style.removeProperty('--parallax-card-y');

  // 1. 3D Spatial Concept: Interactive Pointer Tilt on Cards
  if (concept === '3d') {
    const cards = Array.from(document.querySelectorAll('.cute-pastel-card, #welcome-khmer.pinterest-opening-poster'));
    const handlers = [];
    cards.forEach(card => {
      const onMove = (e) => {
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = (e.clientX - rect.left) / rect.width - 0.5;
        const ny = (e.clientY - rect.top) / rect.height - 0.5;
        card.style.setProperty('--tilt-x', `${(-ny * 5.5).toFixed(2)}deg`);
        card.style.setProperty('--tilt-y', `${(nx * 5.5).toFixed(2)}deg`);
      };
      const onLeave = () => {
        card.style.setProperty('--tilt-x', '0deg');
        card.style.setProperty('--tilt-y', '0deg');
      };
      card.addEventListener('pointermove', onMove, { passive: true });
      card.addEventListener('pointerleave', onLeave, { passive: true });
      handlers.push({ card, onMove, onLeave });
    });
    conceptFxCleanup = () => {
      handlers.forEach(({ card, onMove, onLeave }) => {
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerleave', onLeave);
        card.style.removeProperty('--tilt-x');
        card.style.removeProperty('--tilt-y');
      });
    };
    return;
  }

  // 2. Parallax Depth Concept: Compositor-only transform on isolated #wedding-bg-layer (0 RecalcStyle on scroll)
  if (concept === 'parallax') {
    let rafId = null;
    let lastBgPx = null;
    const bgLayer = document.getElementById('wedding-bg-layer');
    const portraitCards = Array.from(document.querySelectorAll('.cover-portrait-card'));
    let cachedVh = window.innerHeight || 800;
    const onResize = () => { cachedVh = window.innerHeight || 800; };
    window.addEventListener('resize', onResize, { passive: true });

    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const y = window.scrollY || window.pageYOffset || 0;
        const bgOffset = Math.round(Math.max(-120, Math.min(120, -(y * 0.1))));
        if (bgLayer && bgOffset !== lastBgPx) {
          lastBgPx = bgOffset;
          bgLayer.style.transform = `translate3d(0, ${bgOffset}px, 0) scale(1.06)`;
        }
        if (y < cachedVh * 1.15 && portraitCards.length) {
          const cardOffset = (Math.max(-8, Math.min(8, (y * 0.02) % 8 - 4))).toFixed(1);
          for (let i = 0; i < portraitCards.length; i++) {
            portraitCards[i].style.transform = `translate3d(0, ${cardOffset}px, 0)`;
          }
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    conceptFxCleanup = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (rafId) cancelAnimationFrame(rafId);
      if (bgLayer) bgLayer.style.transform = '';
      portraitCards.forEach(c => { c.style.transform = ''; });
    };
  }
}

// Render dynamic content
function renderAll() {
  if (!weddingData) return;
  const w = weddingData.wedding;
  const cfg = applyThemeConfig();

  // Language based text rendering
  const isKh = currentLang === 'kh';

  // ------------------ RENDER WELCOME COVER ------------------
  renderThemeWelcome(cfg.concept, w, isKh);

  // Main Page Header Titles - Concept Tailored
  const mainTitleEl = document.getElementById('main-wedding-title');
  if (mainTitleEl) {
    if (cfg.concept === 'chinese') {
      mainTitleEl.innerHTML = isKh
        ? `<span class="kh-title-line">សិរីសួស្តី អាពាហ៍ពិពាហ៍</span><span class="cn-title-line">囍 喜结良缘 囍</span>`
        : `<span class="kh-title-line">WEDDING CELEBRATION</span><span class="cn-title-line">囍 DOUBLE HAPPINESS 囍</span>`;
    } else if (cfg.concept === 'modern') {
      mainTitleEl.textContent = isKh ? (w.title_kh || 'សិរីសួស្តី អាពាហ៍ពិពាហ៍') : (w.title_en || 'THE WEDDING CELEBRATION');
    } else {
      mainTitleEl.textContent = isKh ? (w.title_kh || 'សិរីសួស្តី អាពាហ៍ពិពាហ៍ប្រពៃណីខ្មែរ') : (w.title_en || 'Traditional Khmer Wedding');
    }
  }
  
  const mainCoupleKhEl = document.getElementById('main-couple-kh');
  if (mainCoupleKhEl) {
    let mainConnector = `<span class="inline-block mx-2 text-[#D4AF37] font-normal text-sm font-khmer-body">និង</span>`;
    if (cfg.concept === 'chinese') {
      mainConnector = `<span class="inline-block mx-2 text-[#FFD700] font-bold text-base">囍</span>`;
    } else if (cfg.concept === 'modern') {
      mainConnector = `<span class="inline-block mx-2 text-[#C5A059] font-serif italic text-lg">&</span>`;
    } else if (cfg.concept === 'luxury') {
      mainConnector = `<span class="inline-block mx-2 text-[#C5A059] font-serif text-base">✦</span>`;
    }

    mainCoupleKhEl.innerHTML = `
      <span class="couple-names-khmer text-xl sm:text-2xl font-bold">
        ${escapeHTML(w.groom.name_kh)}
      </span>
      ${mainConnector}
      <span class="couple-names-khmer text-xl sm:text-2xl font-bold">
        ${escapeHTML(w.bride.name_kh)}
      </span>
    `;
  }

  // Couple English Name - Concept Tailored
  const mainCoupleEnEl = document.getElementById('main-couple-en');
  if (mainCoupleEnEl) {
    if (cfg.concept === 'khmer' || cfg.concept === 'chinese') {
      mainCoupleEnEl.style.display = 'none';
      mainCoupleEnEl.textContent = '';
    } else if (cfg.concept === 'modern') {
      mainCoupleEnEl.style.display = '';
      mainCoupleEnEl.textContent = `${w.groom.name_en.toUpperCase()} & ${w.bride.name_en.toUpperCase()}`;
    } else {
      mainCoupleEnEl.style.display = '';
      mainCoupleEnEl.textContent = `${w.groom.name_en} & ${w.bride.name_en}`;
    }
  }

  // Quote - Concept Tailored
  const quoteEl = document.getElementById('couple-quote');
  if (quoteEl) {
    if (cfg.concept === 'chinese') {
      quoteEl.textContent = isKh ? '«两姓联姻，一堂缔约，良缘永结，匹配同称»' : '"Two families united, a blessed bond formed for eternity."';
    } else if (cfg.concept === 'modern') {
      quoteEl.textContent = isKh ? '"Two lives, two hearts, joined together in friendship, united forever in love."' : '"Two lives, two hearts, joined together in friendship, united forever in love."';
    } else {
      quoteEl.textContent = isKh ? (w.quote_kh || '«សេចក្ដីស្រឡាញ់ គឺការរួមរស់ ផ្ដល់ក្ដីសុខ និងដើរទៅមុខជាមួយគ្នាជារៀងរហូត»') : (w.quote_en || 'Love is patient, love is kind.');
    }
  }

  // Parents Headings - Concept Tailored
  const groomParentsH = document.getElementById('groom-parents-heading');
  const brideParentsH = document.getElementById('bride-parents-heading');
  if (groomParentsH) {
    groomParentsH.textContent = cfg.concept === 'chinese' ? '男方家长 (Groom\'s Parents)' : (isKh ? 'លោកឪពុក អ្នកម្តាយ ខាងកូនប្រុស' : "GROOM'S PARENTS");
  }
  if (brideParentsH) {
    brideParentsH.textContent = cfg.concept === 'chinese' ? '女方家长 (Bride\'s Parents)' : (isKh ? 'លោកឪពុក អ្នកម្តាយ ខាងកូនស្រី' : "BRIDE'S PARENTS");
  }

  const useKhmerNames = cfg.concept === 'khmer' || cfg.concept === 'chinese' || isKh;
  const setTextIf = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setTextIf('groom-father', useKhmerNames ? w.groom.father_kh : w.groom.father_en);
  setTextIf('groom-mother', useKhmerNames ? w.groom.mother_kh : w.groom.mother_en);
  setTextIf('groom-name-card', useKhmerNames ? w.groom.name_kh : w.groom.name_en);

  setTextIf('bride-father', useKhmerNames ? w.bride.father_kh : w.bride.father_en);
  setTextIf('bride-mother', useKhmerNames ? w.bride.mother_kh : w.bride.mother_en);
  setTextIf('bride-name-card', useKhmerNames ? w.bride.name_kh : w.bride.name_en);

  // Photos (Right-sized CDN dimensions to cut decoded bitmap RAM by ~75%+)
  if (w.couple_photo) {
    const coupleEl = document.getElementById('main-couple-img');
    if (coupleEl) {
      coupleEl.src = resolveGoogleDriveUrl(w.couple_photo, 720);
      coupleEl.dataset.fullSrc = resolveGoogleDriveUrl(w.couple_photo, 1400);
    }
  }
  if (w.groom && w.groom.photo) {
    const groomEl = document.getElementById('groom-img');
    if (groomEl) groomEl.src = resolveGoogleDriveUrl(w.groom.photo, 240);
    const coverGroomEl = document.getElementById('cover-groom-img');
    if (coverGroomEl) coverGroomEl.src = resolveGoogleDriveUrl(w.groom.photo, 480);
  }
  if (w.bride && w.bride.photo) {
    const brideEl = document.getElementById('bride-img');
    if (brideEl) brideEl.src = resolveGoogleDriveUrl(w.bride.photo, 240);
    const coverBrideEl = document.getElementById('cover-bride-img');
    if (coverBrideEl) coverBrideEl.src = resolveGoogleDriveUrl(w.bride.photo, 480);
  }

  // Date and Venue with Khmer Numerals
  const solarEl = document.getElementById('event-date-solar');
  if (solarEl) solarEl.textContent = isKh ? toKhmerNumber(w.date_solar_kh) : w.date_solar_en;
  const lunarEl = document.getElementById('event-date-lunar');
  if (lunarEl) lunarEl.textContent = isKh ? toKhmerNumber(w.date_lunar_kh) : w.date_lunar_en;
  document.getElementById('venue-name').textContent = isKh ? toKhmerNumber(w.venue_name_kh) : w.venue_name_en;
  document.getElementById('venue-address').textContent = isKh ? toKhmerNumber(w.venue_address_kh) : w.venue_address_en;
  const mapsBtn = document.getElementById('btn-google-maps');
  if (mapsBtn && w.map_url) mapsBtn.href = w.map_url;
  const mapIframe = document.getElementById('map-iframe');
  if (mapIframe && w.map_embed) {
    mapIframe.dataset.src = w.map_embed;
    mapIframe.style.display = 'block';
    if (mapIframe.src !== w.map_embed) {
      mapIframe.src = w.map_embed;
    }
    mapIframe.dataset.loaded = '1';
  }

  // Render Agenda / Schedule
  renderAgenda();

  // Render Gallery
  renderGallery();

  // Digital Gift info
  renderDigitalGift();

  // RSVP Form & Frontend Guest Prepopulation
  if (currentGuest) {
    const isGeneral = Boolean(currentGuest.isGeneralGuest || !currentGuest.name);
    const guestDisplayName = isGeneral ? '' : (isKh ? (currentGuest.name || currentGuest.name_en) : (currentGuest.name_en || currentGuest.name));
    
    // 1. RSVP Guest Name (Readonly for invited guest, editable for general guest)
    const rsvpNameEl = document.getElementById('rsvp-name');
    if (rsvpNameEl) {
      if (isGeneral) {
        rsvpNameEl.value = currentGuest.name || '';
        rsvpNameEl.readOnly = false;
        rsvpNameEl.classList.remove('cursor-default', 'bg-amber-50/40', 'bg-[#FAF8F5]');
        rsvpNameEl.classList.add('bg-white', 'cursor-text');
        rsvpNameEl.placeholder = isKh ? 'សូមបញ្ចូលឈ្មោះរបស់លោកអ្នក *' : 'Enter your name *';
      } else {
        rsvpNameEl.value = guestDisplayName || '';
        rsvpNameEl.readOnly = true;
        rsvpNameEl.classList.add('cursor-default', 'bg-amber-50/40', 'font-semibold', 'text-[#4E3227]');
        rsvpNameEl.classList.remove('bg-white', 'cursor-text');
      }
    }

    // 2. RSVP Side Selector (Groom / Bride)
    const rsvpSideEl = document.getElementById('rsvp-side');
    if (rsvpSideEl && currentGuest.side) {
      rsvpSideEl.value = currentGuest.side;
    }

    // 3. RSVP Phone
    const rsvpPhoneEl = document.getElementById('rsvp-phone');
    if (rsvpPhoneEl && currentGuest.phone) {
      rsvpPhoneEl.value = currentGuest.phone;
    }

    // 4. RSVP Attendance Status (hidden input + label badge)
    const rsvpStatusEl = document.getElementById('rsvp-status');
    if (rsvpStatusEl) {
      if (currentGuest.status === 'confirmed' || currentGuest.status === 'phnom_penh' || currentGuest.status === 'declined') {
        rsvpStatusEl.value = currentGuest.status;
        syncFloatingRSVPButtons(currentGuest.status);
        updateRSVPStatusLabel(currentGuest.status);
      } else {
        rsvpStatusEl.value = 'confirmed';
        syncFloatingRSVPButtons(null);
        updateRSVPStatusLabel('confirmed');
      }
    }

    // 5. RSVP Attendees count and dropdown options
    const rsvpAttendeesEl = document.getElementById('rsvp-attendees');
    if (rsvpAttendeesEl) {
      const allowed = parseInt(currentGuest.pax_allowed, 10) || 2;
      const targetVal = (currentGuest.attendees && currentGuest.attendees > 0) ? currentGuest.attendees : allowed;
      
      const maxOpt = Math.max(4, allowed);
      rsvpAttendeesEl.innerHTML = '';
      for (let i = 1; i <= maxOpt; i++) {
        const opt = document.createElement('option');
        opt.value = i;
        opt.textContent = isKh ? `${toKhmerNumber(i)} នាក់` : `${i} person${i > 1 ? 's' : ''}`;
        if (i === targetVal) opt.selected = true;
        rsvpAttendeesEl.appendChild(opt);
      }
      const optZero = document.createElement('option');
      optZero.value = 0;
      optZero.textContent = isKh ? '០ នាក់' : '0 (Unable to attend)';
      if (targetVal === 0 || currentGuest.status === 'declined') optZero.selected = true;
      rsvpAttendeesEl.appendChild(optZero);
    }

    // 6. RSVP Pax Hint
    const rsvpPaxHintEl = document.getElementById('rsvp-pax-hint');
    if (rsvpPaxHintEl) {
      if (!isGeneral && currentGuest.pax_allowed) {
        rsvpPaxHintEl.textContent = isKh 
          ? `(ចំនួនភ្ញៀវអញ្ជើញចូលរួម: ${toKhmerNumber(currentGuest.pax_allowed)} នាក់)`
          : `(Reserved for: ${currentGuest.pax_allowed} pax)`;
      } else {
        rsvpPaxHintEl.textContent = '';
      }
    }

    // 7. RSVP Wishes
    const rsvpWishesEl = document.getElementById('rsvp-wishes');
    if (rsvpWishesEl && currentGuest.wishes) {
      rsvpWishesEl.value = currentGuest.wishes;
    }

    // 8. Wishes Guestbook Form Auto-fill (Readonly for specific guest, editable for general)
    const wishSenderName = document.getElementById('wish-sender-name');
    if (wishSenderName) {
      if (isGeneral) {
        wishSenderName.value = '';
        wishSenderName.readOnly = false;
        wishSenderName.classList.remove('cursor-default', 'bg-amber-50/40');
        wishSenderName.placeholder = isKh ? 'ឈ្មោះរបស់អ្នក...' : 'Your name...';
      } else {
        wishSenderName.value = guestDisplayName || '';
        wishSenderName.readOnly = true;
        wishSenderName.classList.add('cursor-default', 'bg-amber-50/40', 'font-semibold', 'text-[#4E3227]');
      }
    }

    // 9. Main Invitation Presentation Greeting Banner
    const mainGuestBanner = document.getElementById('main-guest-invitation-banner');
    const mainGuestName = document.getElementById('main-guest-invitation-name');
    if (mainGuestBanner && mainGuestName) {
      if (!isGeneral && guestDisplayName) {
        mainGuestName.textContent = guestDisplayName;
        mainGuestBanner.classList.remove('hidden');
      } else {
        mainGuestBanner.classList.add('hidden');
      }
    }
  } else {
    // If no guest slug in URL, allow typing manually
    const rsvpNameEl = document.getElementById('rsvp-name');
    if (rsvpNameEl) {
      rsvpNameEl.readOnly = false;
      rsvpNameEl.classList.remove('cursor-default', 'bg-amber-50/40');
    }
    const wishSenderName = document.getElementById('wish-sender-name');
    if (wishSenderName) {
      wishSenderName.readOnly = false;
      wishSenderName.classList.remove('cursor-default', 'bg-amber-50/40');
    }
  }

  // Render Wishes Wall
  loadWishes();

  // Update static UI translations
  updateUITranslations();
}

// Render Agenda
function resolveKhmerAgendaIcon(item) {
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

  // Smart-match ceremony title so existing Google Sheets / legacy icon keys get the exact fitting Khmer SVG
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

  const legacyFallback = {
    'gift': 'gift-tray',
    'hands-praying': 'monk-blessing',
    'scissors': 'romduol',
    'ring': 'ring-crest',
    'camera': 'apsara',
    'utensils': 'dining-tray'
  };
  return legacyFallback[rawIcon] || 'romduol';
}

function renderAgenda() {
  const container = document.getElementById('agenda-container');
  container.innerHTML = '';
  const isKh = currentLang === 'kh';

  if (!weddingData.agenda) return;

  weddingData.agenda.forEach(item => {
    const iconSlug = resolveKhmerAgendaIcon(item);
    const iconUrl = `/images/khmer-icons/${iconSlug}.svg?v=20261228_v2`;
    const iconHtml = `<img src="${iconUrl}" alt="${escapeHTML(item.title_en || iconSlug)}" class="khmer-agenda-icon" loading="lazy" decoding="async">`;
    const el = document.createElement('div');
    el.className = 'relative flex items-start gap-3.5 mb-6 group';
    el.innerHTML = `
      <div class="agenda-icon-medallion relative z-10 w-13 h-13 shrink-0" style="width: 52px; height: 52px;">
        ${iconHtml}
      </div>
      <div class="bg-white/90 p-5 rounded-3xl border border-white/85 shadow-sm ring-1 ring-[#4E7D63]/15 flex-1 transition-all duration-300 hover:shadow-lg hover:bg-white/95">
        <div class="inline-flex items-center px-3 py-0.5 bg-gradient-to-r from-[#1E4833] to-[#2D5A43] text-amber-200 text-xs font-bold rounded-full mb-2 shadow-2xs">
          <span>${isKh ? toKhmerNumber(item.time) : item.time}</span>
        </div>
        <h4 class="text-base font-bold text-[#1E4833] mb-1 font-khmer-title">
          ${isKh ? item.title_kh : item.title_en}
        </h4>
        <p class="text-xs sm:text-sm text-[#5D4E46] font-khmer-body leading-relaxed">
          ${isKh ? item.desc_kh : item.desc_en}
        </p>
      </div>
    `;
    container.appendChild(el);
  });
}

// Interactive 3D Wedding Photobook State (StPageFlip / page-flip@2.0.7)
let photobookInstance = null;
let photobookCurrentPage = 0;
let photobookControlsBound = false;

function updatePhotobookIndicator(pageIndex, photoCount) {
  photobookCurrentPage = pageIndex;
  const ind = document.getElementById('photobook-page-indicator');
  const prevBtn = document.getElementById('photobook-prev-btn');
  const nextBtn = document.getElementById('photobook-next-btn');
  const totalPages = photoCount + 2; // Front cover + photos + back cover
  const isKh = currentLang === 'kh';

  if (ind) {
    if (pageIndex <= 0) {
      ind.textContent = isKh ? 'គម្របមុខ' : 'Cover';
    } else if (pageIndex >= totalPages - 1) {
      ind.textContent = isKh ? 'គម្របក្រោយ' : 'Back';
    } else {
      ind.textContent = `${pageIndex} / ${photoCount}`;
    }
  }
  if (prevBtn) prevBtn.disabled = pageIndex <= 0;
  if (nextBtn) nextBtn.disabled = pageIndex >= totalPages - 1;
}

function renderAlternateGallery(wrap, uniqueGallery, styleId, isKh) {
  const w = weddingData.wedding || {};
  const titleText = isKh ? 'កម្រងរូបភាពអនុស្សាវរីយ៍' : 'Wedding Gallery';
  const subText = isKh
    ? `${w.groom?.name_kh || 'ឡេង ចាន់ណារៈ'} & ${w.bride?.name_kh || 'នាត ស្រីនិច'} • ${uniqueGallery.length} រូបភាព`
    : `${w.groom?.name_en || 'Chan Narak'} & ${w.bride?.name_en || 'Neat Sreynich'} • ${uniqueGallery.length} photos`;

  const headerHtml = `
    <div class="gallery-showcase-header">
      <h3 class="font-khmer-title text-lg sm:text-xl khmer-foil-ink mb-1">${escapeHTML(titleText)}</h3>
      <p class="text-[11.5px] font-khmer-serif text-[#5C3A2E] mb-2">${escapeHTML(subText)}</p>
      <svg class="khmer-scroll-divider mx-auto" viewBox="0 0 260 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M12 11 H98 M162 11 H248" stroke="#8B241A" stroke-width="1.2"/>
        <path d="M130 4 L135 11 L130 18 L125 11 Z" fill="#8B241A"/>
      </svg>
    </div>
  `;

  // Carousel-based styles: classic-carousel, luxury-arch, coverflow-3d
  if (styleId === 'classic-carousel' || styleId === 'luxury-arch' || styleId === 'coverflow-3d') {
    const slidesHtml = uniqueGallery.map((img, i) => {
      const url = resolveGoogleDriveUrl(img.url, 900);
      const caption = isKh
        ? (img.caption_kh || img.caption_en || 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម')
        : (img.caption_en || img.caption_kh || 'Sweet Memories');
      return `
        <div class="gallery-alt-slide ${i === 0 ? 'is-active' : ''}" data-index="${i}" onclick="openLightboxByIndex(${i})">
          <img src="${url}" alt="${escapeHTML(caption)}" loading="${i < 2 ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg';">
          <div class="gallery-alt-caption">
            <span class="font-khmer-body">${escapeHTML(caption)}</span>
            <span class="gallery-alt-counter">${String(i + 1).padStart(2, '0')} / ${String(uniqueGallery.length).padStart(2, '0')}</span>
          </div>
        </div>
      `;
    }).join('');

    const dotsHtml = uniqueGallery.map((_, i) => `
      <button type="button" class="gallery-alt-dot ${i === 0 ? 'is-active' : ''}" data-dot="${i}" aria-label="Slide ${i + 1}"></button>
    `).join('');

    wrap.innerHTML = `
      <div class="khmer-stationery-card gallery-showcase-card gallery-showcase-${styleId} px-4 sm:px-6 py-7 text-center">
        ${headerHtml}
        <div class="gallery-alt-stage">
          <div class="gallery-alt-viewport">
            ${slidesHtml}
          </div>
          <button type="button" class="gallery-alt-nav gallery-alt-prev" aria-label="Previous photo">‹</button>
          <button type="button" class="gallery-alt-nav gallery-alt-next" aria-label="Next photo">›</button>
        </div>
        <div class="gallery-alt-dots">${dotsHtml}</div>
      </div>
    `;

    let activeIdx = 0;
    const slides = Array.from(wrap.querySelectorAll('.gallery-alt-slide'));
    const dots = Array.from(wrap.querySelectorAll('.gallery-alt-dot'));
    const total = slides.length;

    const goTo = (nextIdx) => {
      activeIdx = ((nextIdx % total) + total) % total;
      slides.forEach((el, i) => {
        el.classList.remove('is-active', 'is-prev', 'is-next');
        if (i === activeIdx) el.classList.add('is-active');
        else if (i === (activeIdx - 1 + total) % total) el.classList.add('is-prev');
        else if (i === (activeIdx + 1) % total) el.classList.add('is-next');
      });
      dots.forEach((d, i) => d.classList.toggle('is-active', i === activeIdx));
    };
    goTo(0);

    const prevBtn = wrap.querySelector('.gallery-alt-prev');
    const nextBtn = wrap.querySelector('.gallery-alt-next');
    if (prevBtn) prevBtn.addEventListener('click', (e) => { e.stopPropagation(); goTo(activeIdx - 1); });
    if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); goTo(activeIdx + 1); });
    dots.forEach((d, i) => d.addEventListener('click', () => goTo(i)));

    // Touch swipe support
    const vp = wrap.querySelector('.gallery-alt-viewport');
    let touchStartX = 0;
    if (vp) {
      vp.addEventListener('touchstart', (e) => { touchStartX = e.touches[0].clientX; }, { passive: true });
      vp.addEventListener('touchend', (e) => {
        const dx = e.changedTouches[0].clientX - touchStartX;
        if (Math.abs(dx) > 40) goTo(activeIdx + (dx < 0 ? 1 : -1));
      }, { passive: true });
    }
    return;
  }

  // Grid / Scroll Reel styles: masonry, bento-grid, polaroid-wall, filmstrip
  const itemsHtml = uniqueGallery.map((img, i) => {
    const url = resolveGoogleDriveUrl(img.url, 720);
    const caption = isKh
      ? (img.caption_kh || img.caption_en || 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម')
      : (img.caption_en || img.caption_kh || 'Sweet Memories');

    if (styleId === 'polaroid-wall') {
      return `
        <div class="gallery-grid-item" onclick="openLightboxByIndex(${i})">
          <img src="${url}" alt="${escapeHTML(caption)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg';">
          <div class="gallery-polaroid-label font-khmer-body">${escapeHTML(caption)}</div>
        </div>
      `;
    }

    return `
      <div class="gallery-grid-item" onclick="openLightboxByIndex(${i})">
        <img src="${url}" alt="${escapeHTML(caption)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg';">
        <div class="gallery-grid-caption font-khmer-body">${escapeHTML(caption)}</div>
      </div>
    `;
  }).join('');

  const gridClassMap = {
    'masonry': 'gallery-grid-masonry',
    'bento-grid': 'gallery-grid-bento',
    'polaroid-wall': 'gallery-grid-polaroid-wall',
    'filmstrip': 'gallery-filmstrip-reel'
  };
  const gridClass = gridClassMap[styleId] || 'gallery-grid-masonry';

  wrap.innerHTML = `
    <div class="khmer-stationery-card gallery-showcase-card gallery-showcase-${styleId} px-4 sm:px-6 py-7 text-center">
      ${headerHtml}
      <div class="${gridClass} mt-4 text-left">
        ${itemsHtml}
      </div>
      ${styleId === 'filmstrip' ? `<p class="text-[10.5px] text-[#7A6F68] mt-3 font-khmer-body">${isKh ? '← អូសឆ្វេង/ស្តាំ ដើម្បីមើលរូបភាពបន្ថែម →' : '← Swipe left/right to browse photos →'}</p>` : ''}
    </div>
  `;
}

function renderGallery() {
  const wrap = document.getElementById('wedding-photobook-wrap');
  const controls = document.getElementById('photobook-controls');
  if (!wrap) return;

  if (photobookInstance) {
    try { photobookInstance.destroy(); } catch (_) {}
    photobookInstance = null;
  }

  // Deduplicate gallery photos
  const seenUrls = new Set();
  const uniqueGallery = [];
  (weddingData.gallery || []).forEach(item => {
    const u = resolveGoogleDriveUrl(item.url || '').trim();
    if (u && !seenUrls.has(u)) {
      seenUrls.add(u);
      uniqueGallery.push({ ...item, url: u });
    }
  });
  weddingData.gallery = uniqueGallery;

  const total = uniqueGallery.length;
  if (total === 0) {
    wrap.innerHTML = '<div class="py-10 text-xs text-[#7A6F68]">មិនទាន់មានរូបភាពអនុស្សាវរីយ៍</div>';
    if (controls) controls.classList.add('hidden');
    return;
  }

  const isKh = currentLang === 'kh';
  const galleryStyle = (weddingData.theme && weddingData.theme.galleryStyle) || 'photobook-3d';

  if (galleryStyle !== 'photobook-3d') {
    if (controls) controls.classList.add('hidden');
    renderAlternateGallery(wrap, uniqueGallery, galleryStyle, isKh);
    return;
  }

  if (controls) controls.classList.remove('hidden');

  const w = weddingData.wedding || {};
  const coupleKh = `${w.groom?.name_kh || 'ឡេង ចាន់ណារៈ'} & ${w.bride?.name_kh || 'នាត ស្រីនិច'}`;
  const coupleEn = `${w.groom?.name_en || 'Chan Narak'} & ${w.bride?.name_en || 'Neat Sreynich'}`;
  const dateStr = isKh ? toKhmerNumber(w.date_solar_kh || '') : (w.date_solar_en || '');
  const coverPhoto = resolveGoogleDriveUrl(w.couple_photo || uniqueGallery[0].url, 640);

  // Fresh book container element for StPageFlip
  wrap.innerHTML = '<div id="wedding-photobook" class="wedding-photobook"></div>';
  const bookEl = document.getElementById('wedding-photobook');

  // 1. Front Hard Cover
  const frontCover = document.createElement('div');
  frontCover.className = 'photobook-page photobook-cover photobook-cover-front';
  frontCover.setAttribute('data-density', 'hard');
  frontCover.innerHTML = `
    <div class="photobook-cover-inner">
      <div class="photobook-cover-frame">
        <div class="photobook-cover-photo-wrap">
          <img src="${coverPhoto}" alt="Wedding Album Cover" referrerpolicy="no-referrer" decoding="async">
        </div>
        <h4 class="photobook-cover-names font-khmer-title">${escapeHTML(coupleKh)}</h4>
        <p class="photobook-cover-en font-en-script">${escapeHTML(coupleEn)}</p>
        <p class="photobook-cover-date">${escapeHTML(dateStr)}</p>
        <div class="photobook-flip-hint">
          <span>${isKh ? 'បើកសៀវភៅ • Flip to Open' : 'Flip Corner to Open'}</span>
          <span class="photobook-flip-arrow">→</span>
        </div>
      </div>
    </div>
  `;
  bookEl.appendChild(frontCover);

  // 2. Photo Spread Pages
  uniqueGallery.forEach((img, index) => {
    const directUrl = resolveGoogleDriveUrl(img.url, 800);
    const caption = isKh ? (img.caption_kh || img.caption_en || '') : (img.caption_en || img.caption_kh || '');
    const pageNum = String(index + 1).padStart(2, '0');
    const page = document.createElement('div');
    page.className = 'photobook-page photobook-photo-page';
    page.setAttribute('data-density', 'soft');
    page.innerHTML = `
      <div class="photobook-page-inner">
        <div class="photobook-photo-frame">
          <img src="${directUrl}" alt="${escapeHTML(caption || 'Wedding Photo')}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null; this.src='/images/wedding-og-cover.jpg';">
          <button type="button" class="photobook-page-zoom" data-photo-index="${index}" aria-label="Zoom photo" title="ពង្រីករូបភាព (Zoom)">
            <i data-lucide="maximize-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
        <div class="photobook-page-footer">
          <span class="photobook-page-caption font-khmer-body">${escapeHTML(caption || (isKh ? 'អនុស្សាវរីយ៍ដ៏ផ្អែមល្ហែម' : 'Sweet Memories'))}</span>
          <span class="photobook-page-num">${pageNum}</span>
        </div>
      </div>
    `;
    const zoomBtn = page.querySelector('.photobook-page-zoom');
    if (zoomBtn) {
      const stopAndOpen = (e) => {
        e.stopPropagation();
        e.preventDefault();
        openLightboxByIndex(index);
      };
      zoomBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      zoomBtn.addEventListener('mousedown', (e) => e.stopPropagation());
      zoomBtn.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
      zoomBtn.addEventListener('click', stopAndOpen);
    }
    bookEl.appendChild(page);
  });

  // 3. Back Hard Cover
  const backCover = document.createElement('div');
  backCover.className = 'photobook-page photobook-cover photobook-cover-back';
  backCover.setAttribute('data-density', 'hard');
  backCover.innerHTML = `
    <div class="photobook-cover-inner">
      <div class="photobook-cover-frame photobook-back-frame">
        <img src="/images/opening/gold-rings-3d-sm.png" alt="" class="w-12 h-12 object-contain mx-auto mb-3 opacity-95">
        <h4 class="photobook-cover-names font-khmer-title">${isKh ? 'ស្រឡាញ់គ្នាជារៀងរហូត' : 'Forever & Always'}</h4>
        <p class="photobook-cover-en font-en-script mt-1">${escapeHTML(coupleEn)}</p>
        <p class="text-[11px] opacity-80 mt-3 font-khmer-body">${isKh ? 'សូមអរគុណដែលបានចូលរួមអបអរសាទរ' : 'Thank you for celebrating with us'}</p>
        <button type="button" class="photobook-restart-btn mt-5 px-4 py-1.5 rounded-full text-[11px] font-bold cursor-pointer">
          ↺ ${isKh ? 'ត្រឡប់ទៅគម្របមុខ' : 'Back to Cover'}
        </button>
      </div>
    </div>
  `;
  const restartBtn = backCover.querySelector('.photobook-restart-btn');
  if (restartBtn) {
    restartBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    restartBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (photobookInstance) photobookInstance.flip(0);
    });
  }
  bookEl.appendChild(backCover);

  // Initialize StPageFlip (exact full width matching sibling .cute-pastel-card boxes)
  const mountPageFlip = () => {
    if (!(window.St && typeof window.St.PageFlip === 'function')) return false;
    const refBox = document.querySelector('#venue-section, #digital-gift-section, .khmer-stationery-card');
    const containerW = Math.round(
      (refBox && refBox.getBoundingClientRect().width) ||
      wrap.getBoundingClientRect().width ||
      Math.min(window.innerWidth - 16, 468)
    );
    const stageWidth = Math.max(240, Math.min(containerW, window.innerWidth - 12));
    const stageHeight = Math.round(stageWidth * 1.24);

    photobookInstance = new window.St.PageFlip(bookEl, {
      width: stageWidth,
      height: stageHeight,
      size: 'stretch',
      minWidth: stageWidth,
      maxWidth: stageWidth,
      minHeight: stageHeight,
      maxHeight: stageHeight,
      maxShadowOpacity: 0.45,
      showCover: true,
      usePortrait: true,
      mobileScrollSupport: true,
      flippingTime: 760,
      drawShadow: true,
      autoSize: true
    });

    photobookInstance.loadFromHTML(bookEl.querySelectorAll('.photobook-page'));
    photobookInstance.on('flip', (e) => {
      updatePhotobookIndicator(e.data, total);
    });
    updatePhotobookIndicator(0, total);
    initLucideIcons();
    return true;
  };

  if (!mountPageFlip()) {
    loadScriptOnce('https://cdn.jsdelivr.net/npm/page-flip@2.0.7/dist/js/page-flip.browser.js')
      .then(() => mountPageFlip())
      .catch(() => {});
  }

  // Bind control bar buttons once
  if (!photobookControlsBound) {
    photobookControlsBound = true;
    const prevBtn = document.getElementById('photobook-prev-btn');
    const nextBtn = document.getElementById('photobook-next-btn');
    const zoomBtn = document.getElementById('photobook-zoom-btn');

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (photobookInstance) photobookInstance.flipPrev('top');
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (photobookInstance) photobookInstance.flipNext('top');
      });
    }
    if (zoomBtn) {
      zoomBtn.addEventListener('click', () => {
        const count = (weddingData.gallery || []).length;
        if (!count) return;
        const photoIdx = Math.max(0, Math.min(count - 1, photobookCurrentPage - 1));
        openLightboxByIndex(photoIdx);
      });
    }
  }
}

// Render Digital Gift KHQR
function renderDigitalGift() {
  if (!weddingData.digital_gift || !weddingData.digital_gift.enabled) {
    document.getElementById('digital-gift-section').classList.add('hidden');
    return;
  }
  const isKh = currentLang === 'kh';
  const dg = weddingData.digital_gift;

  const concept = getNormalizedThemeConfig().concept;
  if (concept === 'chinese') {
    document.getElementById('gift-title').textContent = isKh ? '🧧 ចំណងដៃមង្គលការ (红包 / Red Packet)' : '🧧 AUSPICIOUS RED PACKET & GIFT';
    document.getElementById('gift-description').textContent = isKh ? 'ពាក្យជូនពរ និងអំណោយចំណងដៃរបស់អ្នក គឺជាពរជ័យដ៏មានតម្លៃបំផុតសម្រាប់យើងខ្ញុំទាំងពីរ។' : 'Your blessings and warm gifts are the most cherished wishes for our new journey together.';
  } else if (concept === 'modern') {
    document.getElementById('gift-title').textContent = 'WEDDING REGISTRY & GIFT';
    document.getElementById('gift-description').textContent = isKh ? 'វត្តមានរបស់អ្នក គឺជាអំណោយដ៏ធំធេងបំផុត។ ប្រសិនបើលោកអ្នកមានបំណងជូនពរតាមរយៈចំណងដៃឌីជីថល៖' : 'Your presence is the greatest gift. If you wish to celebrate with a gift, digital details are below:';
  } else {
    document.getElementById('gift-title').textContent = isKh ? dg.title_kh : dg.title_en;
    document.getElementById('gift-description').textContent = isKh ? dg.description_kh : dg.description_en;
  }

  // Groom account
  document.getElementById('groom-bank-name').textContent = dg.groom_account.bank_name;
  document.getElementById('groom-acc-name').textContent = dg.groom_account.account_name;
  document.getElementById('groom-acc-num').textContent = isKh ? toKhmerNumber(dg.groom_account.account_number) : dg.groom_account.account_number;
  document.getElementById('groom-qr-img').src = resolveGoogleDriveUrl(dg.groom_account.qr_image, 400);

  // Bride account
  document.getElementById('bride-bank-name').textContent = dg.bride_account.bank_name;
  document.getElementById('bride-acc-name').textContent = dg.bride_account.account_name;
  document.getElementById('bride-acc-num').textContent = isKh ? toKhmerNumber(dg.bride_account.account_number) : dg.bride_account.account_number;
  document.getElementById('bride-qr-img').src = resolveGoogleDriveUrl(dg.bride_account.qr_image, 400);
}

// Click-to-load Google Maps IFrame facade (saves ~80-125MB RAM on initial load)
window.loadInteractiveMap = function() {
  const iframe = document.getElementById('map-iframe');
  const facade = document.getElementById('map-facade-btn');
  if (!iframe) return;
  const embedSrc = iframe.dataset.src || (weddingData?.wedding?.map_embed || '');
  if (!embedSrc) return;
  iframe.src = embedSrc;
  iframe.dataset.loaded = '1';
  iframe.style.display = 'block';
  if (facade) facade.style.display = 'none';
};

// Lightbox with Fancybox 5 (Pinch-to-Zoom, Swipe-to-Dismiss, Rotate, Slideshow, Thumbnails)
let currentLightboxIndex = -1;
let currentLightboxList = [];
let fancyboxLoadPromise = null;

function ensureFancyboxLoaded() {
  if (window.Fancybox && typeof window.Fancybox.show === 'function') {
    return Promise.resolve(window.Fancybox);
  }
  if (!fancyboxLoadPromise) {
    loadStylesheetOnce('https://cdn.jsdelivr.net/npm/@fancyapps/ui@5.0/dist/fancybox/fancybox.css');
    fancyboxLoadPromise = loadScriptOnce('https://cdn.jsdelivr.net/npm/@fancyapps/ui@5.0/dist/fancybox/fancybox.umd.js')
      .then(() => window.Fancybox || null)
      .catch(() => null);
  }
  return fancyboxLoadPromise;
}

function getFancyboxOptions(startIndex, itemCount) {
  return {
    startIndex,
    Thumbs: { type: 'classic', showOnStart: itemCount > 1 },
    Images: { zoom: true, Panzoom: { maxScale: 3 } },
    Toolbar: {
      display: {
        left: ['infobar'],
        middle: ['zoomIn', 'zoomOut', 'rotateCCW', 'rotateCW'],
        right: itemCount > 1 ? ['slideshow', 'thumbs', 'close'] : ['close']
      }
    }
  };
}

async function openLightboxByIndex(index) {
  if (!weddingData.gallery || !weddingData.gallery.length) return;
  const safeIndex = (index + weddingData.gallery.length) % weddingData.gallery.length;
  const isKh = currentLang === 'kh';

  // Ensure Fancybox 5 is loaded for pinch-to-zoom, swipe-to-dismiss, rotate & thumbnails
  const FB = (window.Fancybox && typeof window.Fancybox.show === 'function')
    ? window.Fancybox
    : await ensureFancyboxLoaded();

  if (FB && typeof FB.show === 'function') {
    const items = weddingData.gallery.map(item => ({
      src: resolveGoogleDriveUrl(item.url, 1400),
      thumb: resolveGoogleDriveUrl(item.url, 160),
      caption: isKh ? (item.caption_kh || item.caption_en || '') : (item.caption_en || item.caption_kh || '')
    }));
    FB.show(items, getFancyboxOptions(safeIndex, items.length));
    return;
  }

  currentLightboxList = weddingData.gallery;
  currentLightboxIndex = safeIndex;
  updateLightboxDisplay();
  const modal = document.getElementById('lightbox-modal');
  if (modal) modal.classList.add('active');
}

async function openLightbox(url, caption) {
  if (weddingData.gallery && weddingData.gallery.length) {
    const foundIdx = weddingData.gallery.findIndex(g => g.url === url);
    if (foundIdx !== -1) {
      openLightboxByIndex(foundIdx);
      return;
    }
  }
  const FB = (window.Fancybox && typeof window.Fancybox.show === 'function')
    ? window.Fancybox
    : await ensureFancyboxLoaded();
  if (FB && typeof FB.show === 'function') {
    FB.show([{ src: resolveGoogleDriveUrl(url, 1400), caption: caption || '' }], getFancyboxOptions(0, 1));
    return;
  }
  // Single image fallback
  currentLightboxList = [{ url, caption_kh: caption, caption_en: caption }];
  currentLightboxIndex = 0;
  updateLightboxDisplay();
  const modal = document.getElementById('lightbox-modal');
  if (modal) modal.classList.add('active');
}

window.openCoverGroomLightbox = function() {
  const w = weddingData?.wedding || {};
  const url = resolveGoogleDriveUrl(w.groom?.photo || '/uploads/groom-real-portrait.jpg', 1400);
  const caption = currentLang === 'kh' ? `កូនប្រុស • ${w.groom?.name_kh || ''} (Groom)` : `Groom • ${w.groom?.name_en || ''}`;
  openLightbox(url, caption);
};

window.openCoverBrideLightbox = function() {
  const w = weddingData?.wedding || {};
  const url = resolveGoogleDriveUrl(w.bride?.photo || '/uploads/bride-real-portrait.jpg', 1400);
  const caption = currentLang === 'kh' ? `កូនស្រី • ${w.bride?.name_kh || ''} (Bride)` : `Bride • ${w.bride?.name_en || ''}`;
  openLightbox(url, caption);
};

let lightboxTransitionId = 0;

function preloadLightboxNeighbors() {
  if (!currentLightboxList || currentLightboxList.length <= 1) return;
  const len = currentLightboxList.length;
  [
    (currentLightboxIndex + 1) % len,
    (currentLightboxIndex - 1 + len) % len
  ].forEach(idx => {
    const u = resolveGoogleDriveUrl(currentLightboxList[idx]?.url || '', 1400);
    if (u) {
      const pre = new Image();
      pre.src = u;
    }
  });
}

function updateLightboxDisplay(direction = null) {
  if (!currentLightboxList || currentLightboxList.length === 0 || currentLightboxIndex < 0) return;
  const item = currentLightboxList[currentLightboxIndex];
  const isKh = currentLang === 'kh';
  const caption = isKh ? (item.caption_kh || item.caption_en || '') : (item.caption_en || item.caption_kh || '');

  const frame = document.getElementById('lightbox-frame');
  const img = document.getElementById('lightbox-img');
  const cap = document.getElementById('lightbox-caption');
  const counter = document.getElementById('lightbox-counter');
  const prevBtn = document.getElementById('lightbox-prev');
  const nextBtn = document.getElementById('lightbox-next');

  const animClasses = ['lb-enter-zoom', 'lb-exit-left', 'lb-enter-right', 'lb-exit-right', 'lb-enter-left'];
  const token = ++lightboxTransitionId;
  const nextUrl = resolveGoogleDriveUrl(item.url, 1400);

  if (counter) {
    if (currentLightboxList.length > 1) {
      counter.textContent = `${currentLightboxIndex + 1} / ${currentLightboxList.length}`;
      counter.style.display = 'inline-block';
    } else {
      counter.style.display = 'none';
    }
  }
  if (prevBtn && nextBtn) {
    if (currentLightboxList.length <= 1) {
      prevBtn.style.display = 'none';
      nextBtn.style.display = 'none';
    } else {
      prevBtn.style.display = 'flex';
      nextBtn.style.display = 'flex';
    }
  }

  const applySwapAndEnter = (enterClass) => {
    if (token !== lightboxTransitionId) return;
    if (img) {
      img.src = nextUrl;
      img.alt = caption || 'Photo';
      img.onerror = () => {
        img.src = '/images/wedding-og-cover.jpg';
      };
    }
    if (frame) {
      frame.style.transform = '';
      frame.style.opacity = '';
      frame.classList.remove(...animClasses);
      void frame.offsetWidth;
      frame.classList.add(enterClass);
    }
    if (cap) {
      cap.textContent = caption;
      cap.style.display = caption ? 'block' : 'none';
      cap.classList.remove('lb-caption-enter');
      void cap.offsetWidth;
      if (caption) cap.classList.add('lb-caption-enter');
    }
    preloadLightboxNeighbors();
  };

  if (direction === 'next' || direction === 'prev') {
    const exitClass = direction === 'next' ? 'lb-exit-left' : 'lb-exit-right';
    const enterClass = direction === 'next' ? 'lb-enter-right' : 'lb-enter-left';

    if (frame) {
      frame.classList.remove(...animClasses);
      void frame.offsetWidth;
      frame.classList.add(exitClass);
    }

    // Preload next image in parallel with outgoing animation so slide-in is crisp
    let imgReady = false;
    let exitDone = false;
    const tryFinish = () => {
      if (imgReady && exitDone) applySwapAndEnter(enterClass);
    };

    const loader = new Image();
    loader.onload = () => { imgReady = true; tryFinish(); };
    loader.onerror = () => { imgReady = true; tryFinish(); };
    loader.src = nextUrl;

    setTimeout(() => {
      exitDone = true;
      tryFinish();
    }, 185);

    // Safety fallback so slow network never stalls transition
    setTimeout(() => {
      if (token === lightboxTransitionId && !imgReady) {
        imgReady = true;
        exitDone = true;
        applySwapAndEnter(enterClass);
      }
    }, 650);
  } else {
    applySwapAndEnter('lb-enter-zoom');
  }
}

function nextLightboxImage(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  if (!currentLightboxList || currentLightboxList.length <= 1) return;
  currentLightboxIndex = (currentLightboxIndex + 1) % currentLightboxList.length;
  updateLightboxDisplay('next');
}

function prevLightboxImage(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  if (!currentLightboxList || currentLightboxList.length <= 1) return;
  currentLightboxIndex = (currentLightboxIndex - 1 + currentLightboxList.length) % currentLightboxList.length;
  updateLightboxDisplay('prev');
}

function closeLightbox() {
  const modal = document.getElementById('lightbox-modal');
  if (modal) modal.classList.remove('active');
}

// Expose globally for inline DOM event listeners
window.openLightboxByIndex = openLightboxByIndex;
window.openLightbox = openLightbox;
window.nextLightboxImage = nextLightboxImage;
window.prevLightboxImage = prevLightboxImage;
window.closeLightbox = closeLightbox;

// Event Listeners
function initEventListeners() {
  // Theme-specific envelope openers
  ['btn-open-envelope', 'btn-open-khmer', 'btn-open-modern', 'chinese-gate-lock'].forEach(btnId => {
    const btn = document.getElementById(btnId);
    if (btn) {
      btn.addEventListener('click', () => {
        openEnvelope();
      });
    }
  });

  // Top Bar Theme Dropdown Toggle
  const themeBtn = document.getElementById('theme-menu-btn');
  const themeDropdown = document.getElementById('theme-menu-dropdown');
  if (themeBtn && themeDropdown) {
    themeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      themeDropdown.classList.toggle('hidden');
      themeDropdown.classList.toggle('flex');
    });

    // Close when clicking anywhere outside
    document.addEventListener('click', (e) => {
      if (!themeDropdown.contains(e.target) && !themeBtn.contains(e.target)) {
        themeDropdown.classList.add('hidden');
        themeDropdown.classList.remove('flex');
      }
    });

    // Close after clicking an option
    themeDropdown.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        themeDropdown.classList.add('hidden');
        themeDropdown.classList.remove('flex');
      });
    });
  }

  // Music toggle
  const musicBtn = document.getElementById('floating-music-btn');
  if (musicBtn) {
    musicBtn.addEventListener('click', () => {
      toggleMusic();
    });
  }

  // Cute Love Counter Badge initialization
  const loveBadge = document.getElementById('love-counter-badge');
  if (loveBadge) {
    const savedLoves = parseInt(localStorage.getItem('wedding_love_count') || '1280', 10);
    loveBadge.textContent = `❤️ ${savedLoves.toLocaleString()}`;
  }

  // Lightbox close & touch swipe
  const lbClose = document.getElementById('lightbox-close');
  if (lbClose) lbClose.addEventListener('click', closeLightbox);
  const lbModal = document.getElementById('lightbox-modal');
  if (lbModal) {
    lbModal.addEventListener('click', (e) => {
      if (e.target.id === 'lightbox-modal') closeLightbox();
    });

    // Mobile touch swipe gesture with live drag-follow (swipe left -> next, swipe right -> prev)
    let touchStartX = 0;
    let touchStartY = 0;
    let lbIsSwiping = false;
    lbModal.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        lbIsSwiping = false;
      }
    }, { passive: true });

    lbModal.addEventListener('touchmove', (e) => {
      if (!e.touches || e.touches.length !== 1 || currentLightboxList.length <= 1) return;
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        lbIsSwiping = true;
        const frame = document.getElementById('lightbox-frame');
        if (frame) {
          frame.style.transition = 'none';
          frame.style.transform = `translate3d(${dx * 0.65}px, 0, 0) scale(${Math.max(0.92, 1 - Math.abs(dx) / 1400)})`;
          frame.style.opacity = `${Math.max(0.55, 1 - Math.abs(dx) / 500)}`;
        }
      }
    }, { passive: true });

    lbModal.addEventListener('touchend', (e) => {
      if (e.changedTouches && e.changedTouches.length === 1) {
        const touchEndX = e.changedTouches[0].clientX;
        const touchEndY = e.changedTouches[0].clientY;
        const diffX = touchEndX - touchStartX;
        const diffY = touchEndY - touchStartY;
        const frame = document.getElementById('lightbox-frame');
        if (frame) frame.style.transition = '';

        if (Math.abs(diffX) > 40 && Math.abs(diffX) > Math.abs(diffY)) {
          if (diffX < 0) {
            nextLightboxImage(e);
          } else {
            prevLightboxImage(e);
          }
        } else if (lbIsSwiping && frame) {
          frame.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.3s ease';
          frame.style.transform = 'translate3d(0, 0, 0) scale(1)';
          frame.style.opacity = '1';
        }
      }
    }, { passive: true });
  }

  // Keyboard navigation for Lightbox (Left / Right / Escape)
  document.addEventListener('keydown', (e) => {
    const modal = document.getElementById('lightbox-modal');
    if (!modal || !modal.classList.contains('active')) return;
    if (e.key === 'ArrowRight') {
      nextLightboxImage(e);
    } else if (e.key === 'ArrowLeft') {
      prevLightboxImage(e);
    } else if (e.key === 'Escape') {
      closeLightbox();
    }
  });

  // Copy account buttons
  const groomCopyBtn = document.getElementById('btn-copy-groom-acc');
  if (groomCopyBtn) {
    groomCopyBtn.addEventListener('click', () => {
      const acc = weddingData?.digital_gift?.groom_account?.account_number || '';
      navigator.clipboard.writeText(acc);
      showToast(currentLang === 'kh' ? 'បានចម្លងលេខគណនីជោគជ័យ!' : 'Account number copied!');
    });
  }

  const brideCopyBtn = document.getElementById('btn-copy-bride-acc');
  if (brideCopyBtn) {
    brideCopyBtn.addEventListener('click', () => {
      const acc = weddingData?.digital_gift?.bride_account?.account_number || '';
      navigator.clipboard.writeText(acc);
      showToast(currentLang === 'kh' ? 'បានចម្លងលេខគណនីជោគជ័យ!' : 'Account number copied!');
    });
  }

  // Add to Calendar Button
  const calBtn = document.getElementById('btn-add-calendar');
  if (calBtn) calBtn.addEventListener('click', addToCalendar);

  // RSVP Form submission & status/attendees sync
  const rsvpForm = document.getElementById('rsvp-form');
  if (rsvpForm) rsvpForm.addEventListener('submit', handleRSVPSubmit);
  const rsvpStatusSelect = document.getElementById('rsvp-status');
  if (rsvpStatusSelect) {
    rsvpStatusSelect.addEventListener('change', () => {
      syncAttendeesWithStatus(rsvpStatusSelect.value);
      syncFloatingRSVPButtons(rsvpStatusSelect.value);
    });
  }
  const rsvpNameInput = document.getElementById('rsvp-name');
  if (rsvpNameInput) {
    let rsvpSearchTimer = null;
    rsvpNameInput.addEventListener('input', () => {
      clearFieldError('rsvp-name', 'rsvp-name-error');
      if (selectedAutocompleteGuest && selectedAutocompleteGuest.name !== rsvpNameInput.value.trim()) {
        selectedAutocompleteGuest = null;
      }
      clearTimeout(rsvpSearchTimer);
      const q = rsvpNameInput.value.trim();
      rsvpSearchTimer = setTimeout(() => fetchAndRenderGuestSuggestions(q), 130);
    });
    rsvpNameInput.addEventListener('focus', () => {
      const q = rsvpNameInput.value.trim();
      if (q.length > 0) {
        fetchAndRenderGuestSuggestions(q);
      }
    });
    rsvpNameInput.addEventListener('blur', () => {
      setTimeout(hideGuestSuggestions, 180);
    });
  }

  // Close floating RSVP drawer when clicking outside the floating shell
  document.addEventListener('click', (e) => {
    const shell = document.getElementById('floating-rsvp-shell');
    const drawer = document.getElementById('floating-rsvp-drawer');
    if (!shell || !drawer || !drawer.classList.contains('is-open')) return;
    if (!shell.contains(e.target) && !(e.target.closest && e.target.closest('.nav-rsvp-btn'))) {
      closeFloatingRSVP();
    }
  });

  // Wish Form submission
  const wishForm = document.getElementById('wish-form');
  if (wishForm) wishForm.addEventListener('submit', handleWishSubmit);
  const wishNameInput = document.getElementById('wish-sender-name');
  if (wishNameInput) {
    wishNameInput.addEventListener('input', () => clearFieldError('wish-sender-name', 'wish-name-error'));
  }
  const wishMsgInput = document.getElementById('wish-message');
  if (wishMsgInput) {
    wishMsgInput.addEventListener('input', () => clearFieldError('wish-message', 'wish-message-error'));
  }
}

// Lucide Crisp Vector Icons Helper
function initLucideIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch (_) {}
  }
}

// Lenis Smooth Momentum Scroll (Desktop/Trackpad smooth wheel, native mobile touch, respects reduced motion)
let lenisInstance = null;
let lenisRafId = null;
function initLenisSmoothScroll() {
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced || typeof window.Lenis !== 'function' || lenisInstance) return;
  try {
    lenisInstance = new window.Lenis({
      duration: 1.05,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      syncTouch: false,
      wheelMultiplier: 0.95
    });
    const raf = (time) => {
    if (lenisInstance && !document.hidden) {
      lenisInstance.raf(time);
    }
      lenisRafId = requestAnimationFrame(raf);
    };
    lenisRafId = requestAnimationFrame(raf);
    if (document.body.classList.contains('inv-closed')) {
      try { lenisInstance.stop(); } catch (e) {}
    }
  } catch (_) {
    lenisInstance = null;
  }
}

// Silky Eased Smooth Scroll Helper (uses Lenis when active, falls back to native smooth scroll)
let activeSmoothScrollRaf = null;
function smoothScrollToY(targetY, duration = 850) {
  userHasInteractedWithScroll = true;
  if (activeSmoothScrollRaf) {
    cancelAnimationFrame(activeSmoothScrollRaf);
    activeSmoothScrollRaf = null;
  }

  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const clampedTarget = Math.min(Math.max(0, targetY), maxScroll);
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (lenisInstance && !prefersReduced) {
    try {
      lenisInstance.scrollTo(clampedTarget, { duration: Math.max(0.45, duration / 1000) });
      return;
    } catch (_) {}
  }

  try {
    window.scrollTo({
      top: clampedTarget,
      left: 0,
      behavior: prefersReduced ? 'instant' : 'smooth'
    });
  } catch (e) {
    window.scrollTo(0, clampedTarget);
  }
}

// Open Envelope
// Scroll to Ticket Content (Merged 1-Page Layout)
function scrollToTicketContent() {
  playMusic();
  const hero = document.getElementById('countdown-section') || document.getElementById('hero-section');
  if (hero) {
    const targetTop = hero.getBoundingClientRect().top + (window.pageYOffset || document.documentElement.scrollTop) - 20;
    smoothScrollToY(targetTop, 920);
  }
}
window.scrollToTicketContent = scrollToTicketContent;
window.openEnvelope = scrollToTicketContent;
window.toggleMusic = toggleMusic;

// Audio Control (Supports both HTML5 Audio and lazy-mounted YouTube Audio)
function playMusic() {
  if (isYtMusicActive) {
    pendingYtPlay = true;
    if (ytMusicPlayer && typeof ytMusicPlayer.playVideo === 'function') {
      try {
        if (typeof ytMusicPlayer.unMute === 'function') ytMusicPlayer.unMute();
        ytMusicPlayer.playVideo();
      } catch (e) {
        console.log('YT play error:', e);
      }
    } else {
      mountYouTubeMusicPlayer();
    }
  } else {
    audioPlayer.play().then(() => {
      isAudioPlaying = true;
      updateMusicBtn();
    }).catch(e => {
      console.log('Audio autoplay prevented:', e);
    });
  }
}

function toggleMusic() {
  if (isYtMusicActive) {
    if (ytMusicPlayer && typeof ytMusicPlayer.playVideo === 'function') {
      if (isAudioPlaying) {
        try { ytMusicPlayer.pauseVideo(); } catch (e) {}
        isAudioPlaying = false;
        pendingYtPlay = false;
        userPausedMusic = true;
      } else {
        userPausedMusic = false;
        pendingYtPlay = true;
        try {
          if (typeof ytMusicPlayer.unMute === 'function') ytMusicPlayer.unMute();
          ytMusicPlayer.playVideo();
        } catch (e) {}
        isAudioPlaying = true;
      }
      updateMusicBtn();
      return;
    }
    // First tap on music button mounts and plays the YouTube player on demand
    pendingYtPlay = !pendingYtPlay;
    userPausedMusic = !pendingYtPlay;
    if (pendingYtPlay) {
      mountYouTubeMusicPlayer();
    }
    return;
  }

  if (isAudioPlaying) {
    audioPlayer.pause();
    isAudioPlaying = false;
    userPausedMusic = true;
  } else {
    userPausedMusic = false;
    audioPlayer.play().then(() => {
      isAudioPlaying = true;
      updateMusicBtn();
    }).catch(e => {
      isAudioPlaying = false;
      updateMusicBtn();
      console.log(e);
    });
    return;
  }
  updateMusicBtn();
}

function updateMusicBtn() {
  const iconPlay = document.getElementById('music-icon-play');
  const iconPause = document.getElementById('music-icon-pause');
  const btn = document.getElementById('floating-music-btn');
  const vinylBtn = document.getElementById('cute-vinyl-music-btn');

  if (isAudioPlaying) {
    if (iconPlay) { iconPlay.classList.add('hidden'); iconPlay.style.display = 'none'; }
    if (iconPause) { iconPause.classList.add('hidden'); iconPause.style.display = 'none'; }
    if (btn) btn.classList.add('spin-record');
    if (vinylBtn) vinylBtn.classList.add('playing');
  } else {
    if (iconPlay) { iconPlay.classList.add('hidden'); iconPlay.style.display = 'none'; }
    if (iconPause) { iconPause.classList.add('hidden'); iconPause.style.display = 'none'; }
    if (btn) btn.classList.remove('spin-record');
    if (vinylBtn) vinylBtn.classList.remove('playing');
  }
}

// Modern Botanical Love Burst Animation Effect
window.burstHearts = function(originX, originY) {
  const natureGems = ['🌿', '💚', '✨', '🌸', '💕', '🍃', '💍'];
  const count = 16;
  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    el.className = 'floating-heart-particle';
    el.textContent = natureGems[Math.floor(Math.random() * natureGems.length)];
    
    const x = (originX || (window.innerWidth / 2)) + (Math.random() - 0.5) * 80;
    const y = (originY || (window.innerHeight / 2)) + (Math.random() - 0.5) * 40;
    
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.fontSize = `${Math.floor(Math.random() * 14 + 18)}px`;
    el.style.animationDuration = `${(Math.random() * 0.8 + 1.2).toFixed(2)}s`;
    
    document.body.appendChild(el);
    setTimeout(() => {
      try { el.remove(); } catch (e) {}
    }, 2000);
  }
};

// Interactive Send Love Reaction
window.sendLoveReaction = function(e) {
  const rect = e ? e.currentTarget.getBoundingClientRect() : null;
  const x = rect ? (rect.left + rect.width / 2) : (window.innerWidth / 2);
  const y = rect ? (rect.top + rect.height / 2) : (window.innerHeight / 2);
  
  window.burstHearts(x, y);

  // Increment local love counter
  let loveCount = parseInt(localStorage.getItem('wedding_love_count') || '1280', 10);
  loveCount += 1;
  localStorage.setItem('wedding_love_count', String(loveCount));
  
  const badge = document.getElementById('love-counter-badge');
  if (badge) {
    badge.textContent = loveCount.toLocaleString();
    badge.classList.add('scale-125');
    setTimeout(() => badge.classList.remove('scale-125'), 300);
  }

  showToast('🌿 អរគុណសម្រាប់ក្តីស្រឡាញ់ដ៏កក់ក្តៅ! 💕');
};

// Video Aspect Ratio Toggle (Cinema Wide vs Portrait Tall)
let currentVideoAspect = 'cinema';

window.toggleVideoAspect = function() {
  const wrapper = document.getElementById('video-player-wrapper');
  const label = document.getElementById('video-aspect-label');
  if (!wrapper) return;

  if (currentVideoAspect === 'cinema') {
    currentVideoAspect = 'portrait';
    wrapper.className = 'w-full max-w-sm mx-auto rounded-2xl overflow-hidden shadow-2xl bg-black flex items-center justify-center relative min-h-[460px] sm:min-h-[520px] h-[480px] sm:h-[540px] transition-all duration-300';
    if (label) label.textContent = '🎬 ទំហំកុន (Wide)';
  } else {
    currentVideoAspect = 'cinema';
    wrapper.className = 'w-full rounded-2xl overflow-hidden shadow-xl bg-black flex items-center justify-center relative min-h-[280px] sm:min-h-[380px] md:min-h-[440px] h-[300px] sm:h-[400px] md:h-[460px] transition-all duration-300';
    if (label) label.textContent = '📱 ទំហំវែង (Tall)';
  }
};

// Safe Event Date parser (handles YYYY-MM-DD HH:mm, ISO, and Google Sheets JS Date strings)
function parseEventDate(raw) {
  if (!raw) return NaN;
  const s = String(raw).trim();
  // Only replace space with 'T' for numeric ISO-like dates (e.g. "2027-01-24 14:38")
  const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) ? s.replace(/\s+/, 'T') : s;
  const t = new Date(normalized).getTime();
  return Number.isFinite(t) ? t : NaN;
}

// Countdown Timer
function initCountdown() {
  const daysEl = document.getElementById('cd-days');
  const hoursEl = document.getElementById('cd-hours');
  const minsEl = document.getElementById('cd-minutes');
  const secsEl = document.getElementById('cd-seconds');
  if (!daysEl || !hoursEl || !minsEl || !secsEl) return;

  function update() {
    if (!weddingData || !weddingData.wedding || !weddingData.wedding.event_date) return;
    const target = parseEventDate(weddingData.wedding.event_date);
    const isKhNumerals = currentLang === 'kh' || (weddingData?.theme?.id === 'khmer-traditional');
    if (isNaN(target)) {
      const zeroStr = isKhNumerals ? '០០' : '00';
      daysEl.textContent = zeroStr;
      hoursEl.textContent = zeroStr;
      minsEl.textContent = zeroStr;
      secsEl.textContent = zeroStr;
      return;
    }
    const now = new Date().getTime();
    const diff = target - now;

    if (diff <= 0) {
      const zeroStr = isKhNumerals ? '០០' : '00';
      daysEl.textContent = zeroStr;
      hoursEl.textContent = zeroStr;
      minsEl.textContent = zeroStr;
      secsEl.textContent = zeroStr;
      return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((diff % (1000 * 60)) / 1000);

    const dStr = String(days).padStart(2, '0');
    const hStr = String(hours).padStart(2, '0');
    const mStr = String(minutes).padStart(2, '0');
    const sStr = String(seconds).padStart(2, '0');

    daysEl.textContent = isKhNumerals ? toKhmerNumber(dStr) : dStr;
    hoursEl.textContent = isKhNumerals ? toKhmerNumber(hStr) : hStr;
    minsEl.textContent = isKhNumerals ? toKhmerNumber(mStr) : mStr;
    secsEl.textContent = isKhNumerals ? toKhmerNumber(sStr) : sStr;
  }
  update();
  setInterval(update, 1000);
}

// Unique Traditional Falling Objects (Authentic Khmer Flowers, Western Rose & Olive, Chinese Double Happiness & Peonies)
const THEME_FALLING_GENERATORS = {
  'khmer-traditional': [
    // 1. Cambodia National Flower: ផ្ការំដួល (Authentic Romduol Flower Component)
    () => {
      const el = document.createElement('div');
      el.className = 'falling-object-wrap';
      const size = Math.floor(Math.random() * 10 + 24); // 24-34px
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.innerHTML = `<img src="/images/components/romduol-flower.svg" alt="ផ្ការំដួល" class="w-full h-full object-contain filter drop-shadow-md select-none">`;
      return el;
    },
    // 2. Khmer Sacred Golden Lotus (ផ្កាឈូកមាសអង្គរ)
    () => {
      const el = document.createElement('div');
      el.className = 'falling-object-wrap';
      const size = Math.floor(Math.random() * 8 + 22); // 22-30px
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.innerHTML = `<img src="/images/components/lotus-ornament.svg" alt="ផ្កាឈូក" class="w-full h-full object-contain filter drop-shadow-sm select-none">`;
      return el;
    },
    // 3. Khmer Sacred Wedding Pka Sla (ផ្កាស្លាពន្លកមង្គល)
    () => {
      const el = document.createElement('div');
      el.className = 'falling-object-wrap';
      const w = Math.floor(Math.random() * 5 + 16);
      const h = Math.floor(w * 1.6);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.innerHTML = `
        <svg viewBox="0 0 20 32" width="${w}" height="${h}" class="filter drop-shadow-xs">
          <path d="M10 2 Q11 16 10 30" stroke="#C29424" stroke-width="1.3" fill="none"/>
          <circle cx="10" cy="4" r="2.8" fill="#FFF2BF" stroke="#A67817" stroke-width="0.7"/>
          <circle cx="6" cy="10" r="2.5" fill="#FFE07A" stroke="#A67817" stroke-width="0.7"/>
          <circle cx="14" cy="10" r="2.5" fill="#FFE07A" stroke="#A67817" stroke-width="0.7"/>
          <circle cx="5" cy="17" r="2.3" fill="#DFB342" stroke="#A67817" stroke-width="0.7"/>
          <circle cx="15" cy="17" r="2.3" fill="#DFB342" stroke="#A67817" stroke-width="0.7"/>
        </svg>
      `;
      return el;
    },
    // 4. Golden Romduol Petal (ត្របកផ្ការំដួលមាស)
    () => {
      const el = document.createElement('div');
      el.className = 'falling-object-wrap';
      const w = Math.floor(Math.random() * 6 + 16);
      const h = Math.floor(w * 1.4);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.innerHTML = `
        <svg viewBox="0 0 24 34" width="${w}" height="${h}" class="filter drop-shadow-xs">
          <defs>
            <linearGradient id="romPetalG" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#FFF2BF"/>
              <stop offset="45%" stop-color="#E5BE53"/>
              <stop offset="90%" stop-color="#C29424"/>
            </linearGradient>
          </defs>
          <path d="M12 2 C3 10, 2 24, 12 32 C22 24, 21 10, 12 2 Z" fill="url(#romPetalG)" stroke="#A67817" stroke-width="0.8"/>
        </svg>
      `;
      return el;
    },
    // 5. Fragrant White Jasmine Blossom (ផ្កាម្លិះពន្លកសួស្តី)
    () => {
      const el = document.createElement('div');
      el.className = 'falling-object-wrap';
      const size = Math.floor(Math.random() * 6 + 16);
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.innerHTML = `
        <svg viewBox="0 0 24 24" width="${size}" height="${size}">
          <g filter="drop-shadow(0 1px 2px rgba(200, 170, 100, 0.3))">
            <circle cx="12" cy="5.5" r="4.2" fill="#FFFFFF" stroke="#EAE2D2" stroke-width="0.6"/>
            <circle cx="17.5" cy="10" r="4.2" fill="#FFFFF4" stroke="#EAE2D2" stroke-width="0.6"/>
            <circle cx="15.5" cy="16.5" r="4.2" fill="#FFFFFF" stroke="#EAE2D2" stroke-width="0.6"/>
            <circle cx="8.5" cy="16.5" r="4.2" fill="#FFFFF4" stroke="#EAE2D2" stroke-width="0.6"/>
            <circle cx="6.5" cy="10" r="4.2" fill="#FFFFFF" stroke="#EAE2D2" stroke-width="0.6"/>
            <circle cx="12" cy="12" r="2.5" fill="#FCE182"/>
          </g>
        </svg>
      `;
      return el;
    }
  ]
};

// Aliases for falling generators

function initPetals() {
  document.querySelectorAll('.falling-object-wrap').forEach(el => el.remove());
  const cfg = getNormalizedThemeConfig();
  if (cfg.fallingEffect === 'none' || cfg.animationLevel === 'none') return;

  // Respect CSS-disabled falling objects so we don't allocate hidden animated DOM nodes
  const probe = document.createElement('div');
  probe.className = 'falling-object-wrap';
  document.body.appendChild(probe);
  const isDisabledByCss = getComputedStyle(probe).display === 'none';
  probe.remove();
  if (isDisabledByCss) return;

  const symbolsMap = {
    petals: ['🌸', '❀', '✿'],
    hearts: ['💖', '💗', '💕'],
    sparkles: ['✦', '✧', '✨'],
    lanterns: ['🏮', '✨', '囍'],
    confetti: ['🎊', '⭐', '💛', '💚']
  };
  const symbols = symbolsMap[cfg.fallingEffect] || symbolsMap.petals;
  const count = cfg.animationLevel === 'lively' ? 8 : cfg.animationLevel === 'subtle' ? 4 : 6;

  for (let i = 0; i < count; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'falling-object-wrap';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.cssText = `
      position: fixed;
      top: -40px;
      left: ${Math.random() * 100}vw;
      z-index: 5;
      pointer-events: none;
      font-size: ${12 + Math.random() * 10}px;
      opacity: ${0.35 + Math.random() * 0.4};
      animation: fallPetal ${8 + Math.random() * 8}s linear ${Math.random() * 8}s infinite;
    `;
    wrap.textContent = symbols[i % symbols.length];
    document.body.appendChild(wrap);
  }
}

// Add to Calendar
function addToCalendar() {
  if (!weddingData) return;
  const w = weddingData.wedding;
  const startDate = new Date(parseEventDate(w.event_date));
  const endDate = new Date(startDate.getTime() + 15 * 60 * 60 * 1000); // 15 hours

  function formatTime(d) {
    return d.toISOString().replace(/-|:|\.\d\d\d/g, '');
  }

  const title = encodeURIComponent(`${w.groom.name_en} & ${w.bride.name_en} Wedding Celebration`);
  const details = encodeURIComponent(`We cordially invite you to celebrate our wedding. Venue: ${w.venue_name_en}, ${w.venue_address_en}`);
  const location = encodeURIComponent(`${w.venue_name_en}, ${w.venue_address_en}`);
  const dates = `${formatTime(startDate)}/${formatTime(endDate)}`;

  const googleUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${dates}&details=${details}&location=${location}`;
  window.open(googleUrl, '_blank');
}

// Sync floating quick-RSVP buttons visual state
function syncFloatingRSVPButtons(status) {
  const attendBtn = document.getElementById('btn-float-attend');
  const ppBtn = document.getElementById('btn-float-pp');
  const declineBtn = document.getElementById('btn-float-decline');
  if (attendBtn) attendBtn.classList.toggle('is-selected', status === 'confirmed');
  if (ppBtn) ppBtn.classList.toggle('is-selected', status === 'phnom_penh');
  if (declineBtn) declineBtn.classList.toggle('is-selected', status === 'declined');
}

// Keep attendees dropdown sensible when toggling between confirmed / phnom_penh / declined
function syncAttendeesWithStatus(status) {
  const attendeesEl = document.getElementById('rsvp-attendees');
  if (!attendeesEl) return;
  if (status === 'declined') {
    attendeesEl.value = '0';
  } else if ((status === 'confirmed' || status === 'phnom_penh') && attendeesEl.value === '0') {
    const allowed = (currentGuest && parseInt(currentGuest.pax_allowed, 10)) || 2;
    attendeesEl.value = String(allowed);
  }
}

// Inline input validation helpers (replaces toast for form validation)
function setFieldError(inputId, errorId, message) {
  const inputEl = document.getElementById(inputId);
  const errEl = document.getElementById(errorId);
  if (inputEl) {
    inputEl.classList.add('input-invalid');
    inputEl.setAttribute('aria-invalid', 'true');
  }
  if (errEl) {
    errEl.textContent = message;
    errEl.classList.remove('hidden');
  }
}

function clearFieldError(inputId, errorId) {
  const inputEl = document.getElementById(inputId);
  const errEl = document.getElementById(errorId);
  if (inputEl) {
    inputEl.classList.remove('input-invalid');
    inputEl.removeAttribute('aria-invalid');
  }
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
}

// Update visible status label pill inside floating RSVP form (replaces dropdown)
function updateRSVPStatusLabel(status) {
  const badge = document.getElementById('rsvp-status-label-badge');
  const attendeesGroup = document.getElementById('rsvp-attendees-group');
  const isKh = currentLang === 'kh';
  const labels = {
    confirmed: isKh ? '✓ ចូលរួមដោយរីករាយ' : '✓ Joyfully Attend',
    phnom_penh: isKh ? '🎁 ចូលរួមកាត់ចំណងដៃនៅភ្នំពេញ' : '🎁 Phnom Penh Blessing',
    declined: isKh ? '✕ មិនបានចូលរួម (ជូនពរពីចម្ងាយ)' : '✕ Unable to Attend'
  };
  if (badge) {
    badge.textContent = labels[status] || labels.confirmed;
    badge.className = `rsvp-status-pill rsvp-status-pill-${status === 'phnom_penh' || status === 'declined' ? status : 'confirmed'}`;
  }
  if (attendeesGroup) {
    attendeesGroup.classList.toggle('hidden', status === 'declined');
  }
}

let activeFloatingRsvpStatus = null;

let selectedAutocompleteGuest = null;

function hideGuestSuggestions() {
  const box = document.getElementById('rsvp-name-suggestions');
  if (box) {
    box.classList.add('hidden');
    box.innerHTML = '';
  }
}

async function fetchAndRenderGuestSuggestions(query) {
  const box = document.getElementById('rsvp-name-suggestions');
  if (!box) return;
  const q = String(query || '').trim();
  if (!q) {
    hideGuestSuggestions();
    return;
  }
  try {
    const res = await fetch(`/api/guests/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) {
      hideGuestSuggestions();
      return;
    }
    box.innerHTML = '';
    list.forEach(g => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rsvp-suggestion-item';
      btn.setAttribute('role', 'option');
      const sideText = g.side === 'bride' ? 'ខាងស្រី' : 'ខាងប្រុស';
      btn.innerHTML = `<span class="truncate">${escapeHTML(g.name)}</span><span class="rsvp-suggestion-side">${sideText}</span>`;
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        const nameEl = document.getElementById('rsvp-name');
        if (nameEl) nameEl.value = g.name;
        selectedAutocompleteGuest = g;
        clearFieldError('rsvp-name', 'rsvp-name-error');
        const statusVal = document.getElementById('rsvp-status')?.value || 'confirmed';
        const attEl = document.getElementById('rsvp-attendees');
        if (attEl && statusVal !== 'declined' && g.pax_allowed) {
          const paxStr = String(g.pax_allowed);
          if (Array.from(attEl.options).some(o => o.value === paxStr)) {
            attEl.value = paxStr;
          }
        }
        hideGuestSuggestions();
      });
      box.appendChild(btn);
    });
    box.classList.remove('hidden');
  } catch (_) {
    hideGuestSuggestions();
  }
}

window.closeFloatingRSVP = function closeFloatingRSVP() {
  hideGuestSuggestions();
  const drawer = document.getElementById('floating-rsvp-drawer');
  if (drawer) {
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
  }
};

// Clicking any top floating RSVP button (or bottom nav RSVP) expands the floating form box directly underneath
window.quickFloatingRSVP = function quickFloatingRSVP(status) {
  const shell = document.getElementById('floating-rsvp-shell');
  const drawer = document.getElementById('floating-rsvp-drawer');
  const statusEl = document.getElementById('rsvp-status');
  const nameEl = document.getElementById('rsvp-name');

  if (shell) shell.classList.remove('is-submitted');

  // Clicking the same active button while drawer is open collapses it
  if (drawer && drawer.classList.contains('is-open') && activeFloatingRsvpStatus === status) {
    window.closeFloatingRSVP();
    return;
  }

  activeFloatingRsvpStatus = status;
  if (statusEl) statusEl.value = status;
  syncAttendeesWithStatus(status);
  syncFloatingRSVPButtons(status);
  updateRSVPStatusLabel(status);
  clearFieldError('rsvp-name', 'rsvp-name-error');

  if (drawer) {
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
  }

  if (nameEl && !nameEl.value.trim()) {
    setTimeout(() => {
      try { nameEl.focus(); } catch (_) {}
    }, 220);
  }
};

// Handle RSVP Submit
async function handleRSVPSubmit(e) {
  e.preventDefault();
  const isKh = currentLang === 'kh';
  const nameEl = document.getElementById('rsvp-name');
  const name = nameEl ? nameEl.value.trim() : '';

  if (!name) {
    setFieldError(
      'rsvp-name',
      'rsvp-name-error',
      isKh ? 'សូមបញ្ចូលឈ្មោះរបស់លោកអ្នកជាមុនសិន!' : 'Please enter your guest name!'
    );
    if (nameEl) nameEl.focus();
    return;
  }
  clearFieldError('rsvp-name', 'rsvp-name-error');

  const submitBtn = e.target.querySelector('button[type="submit"]');
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add('opacity-70', 'cursor-not-allowed');
    submitBtn.innerHTML = `
      <svg class="animate-spin h-5 w-5 text-white" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
      </svg>
      <span>${isKh ? 'កំពុងផ្ញើការឆ្លើយតប...' : 'Submitting RSVP...'}</span>
    `;
  }

  const phoneEl = document.getElementById('rsvp-phone');
  const phone = phoneEl ? phoneEl.value.trim() : ((currentGuest && currentGuest.phone) || '');
  const status = document.getElementById('rsvp-status').value;
  const attendees = document.getElementById('rsvp-attendees').value;
  const sideEl = document.getElementById('rsvp-side');
  const side = sideEl ? sideEl.value : ((currentGuest && currentGuest.side) ? currentGuest.side : 'groom');
  const wishesEl = document.getElementById('rsvp-wishes');
  const wishes = wishesEl ? wishesEl.value.trim() : '';

  const matchedGuest = (selectedAutocompleteGuest && selectedAutocompleteGuest.name === name)
    ? selectedAutocompleteGuest
    : null;
  const isGeneral = !matchedGuest && (!currentGuest || currentGuest.isGeneralGuest);
  const resolvedGuestId = matchedGuest ? matchedGuest.id : (isGeneral ? null : currentGuest.id);
  const resolvedSlug = matchedGuest ? matchedGuest.slug : (isGeneral ? null : currentGuest.slug);
  const resolvedSide = matchedGuest ? matchedGuest.side : side;

  try {
    const payload = {
      guestId: resolvedGuestId,
      slug: resolvedSlug,
      name,
      phone,
      status,
      attendees,
      side: resolvedSide,
      wishes
    };

    const res = await fetch('/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.ok) {
      if (currentGuest) {
        currentGuest.status = status;
        currentGuest.attendees = parseInt(attendees, 10) || 0;
      }
      syncFloatingRSVPButtons(status);
      window.closeFloatingRSVP();
      const floatingShell = document.getElementById('floating-rsvp-shell');
      if (floatingShell) floatingShell.classList.add('is-submitted');
      if (typeof confetti === 'function' && status !== 'declined') {
        confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      }
      if (typeof window.burstHearts === 'function' && status !== 'declined') {
        window.burstHearts();
      }
      if (status === 'phnom_penh') {
        showToast(isKh ? '🎁 សូមអរគុណ! បានកត់ត្រា "ចូលរួមកាត់ចំណងដៃនៅភ្នំពេញ" របស់អ្នកហើយ។' : '🎁 Thank you! Recorded your Phnom Penh blessing.');
      } else if (status === 'declined') {
        showToast(isKh ? '🙏 សូមអរគុណសម្រាប់ការឆ្លើយតប និងការជូនពរពីចម្ងាយ។' : '🙏 Thank you for letting us know.');
      } else {
        showToast(isKh ? '🎉 សូមអរគុណ! ការឆ្លើយតបរបស់អ្នកត្រូវបានកត់ត្រា។' : '🎉 Thank you! Your RSVP has been submitted.');
      }
      if (wishesEl) wishesEl.value = '';
      loadWishes();
    } else {
      showToast(data.error || 'Submission error');
    }
  } catch (err) {
    showToast('Failed to submit RSVP');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove('opacity-70', 'cursor-not-allowed');
      submitBtn.innerHTML = origBtnHtml;
    }
  }
}

// Handle Direct Wish Submit
async function handleWishSubmit(e) {
  e.preventDefault();
  const name = document.getElementById('wish-sender-name').value.trim();
  let relationship = '';
  if (currentGuest && currentGuest.side === 'bride') {
    relationship = 'ភ្ញៀវខាងស្រី';
  } else if (currentGuest && currentGuest.side === 'groom') {
    relationship = 'ភ្ញៀវខាងប្រុស';
  } else {
    relationship = 'ភ្ញៀវកិត្តិយស (Honored Guest)';
  }
  const message = document.getElementById('wish-message').value.trim();

  const isKh = currentLang === 'kh';

  let hasWishError = false;
  if (!name) {
    setFieldError('wish-sender-name', 'wish-name-error', isKh ? 'សូមបញ្ចូលឈ្មោះរបស់អ្នក!' : 'Please enter your name!');
    hasWishError = true;
  } else {
    clearFieldError('wish-sender-name', 'wish-name-error');
  }
  if (!message) {
    setFieldError('wish-message', 'wish-message-error', isKh ? 'សូមសរសេរពាក្យជូនពររបស់អ្នក!' : 'Please enter your wish message!');
    hasWishError = true;
  } else {
    clearFieldError('wish-message', 'wish-message-error');
  }
  if (hasWishError) {
    const focusEl = !name ? document.getElementById('wish-sender-name') : document.getElementById('wish-message');
    if (focusEl) focusEl.focus();
    return;
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add('opacity-70', 'cursor-not-allowed');
    submitBtn.innerHTML = `
      <svg class="animate-spin h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
      </svg>
      <span>${isKh ? 'កំពុងផ្ញើ... (Sending...)' : 'Sending Wish...'}</span>
    `;
  }

  try {
    const res = await fetch('/api/wishes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestName: name, relationship, message })
    });
    if (res.ok) {
      if (typeof confetti === 'function') {
        confetti({ particleCount: 50, spread: 60, origin: { y: 0.7 } });
      }
      if (typeof window.burstHearts === 'function') {
        window.burstHearts();
      }
      showToast(isKh ? '💌 សូមអរគុណសម្រាប់ពាក្យជូនពរដ៏មានអត្ថន័យ!' : '💌 Thank you for your lovely wish!');
      document.getElementById('wish-message').value = '';
      loadWishes();
    }
  } catch (err) {
    showToast('Failed to send wish');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove('opacity-70', 'cursor-not-allowed');
      submitBtn.innerHTML = origBtnHtml;
    }
  }
}

// Server-Side Guest Wishes Pagination State
let wishesCurrentPage = 1;
let wishesTotalPages = 1;
const WISHES_PER_PAGE = 5;

function renderWishesPageData(pageData, scrollToList = false) {
  const container = document.getElementById('wishes-list');
  const pagEl = document.getElementById('wishes-pagination');
  if (!container) return;

  const items = Array.isArray(pageData?.items) ? pageData.items : [];
  const totalItems = Number.isFinite(pageData?.total) ? pageData.total : items.length;
  wishesTotalPages = Math.max(1, Number(pageData?.totalPages) || Math.ceil(totalItems / WISHES_PER_PAGE));
  wishesCurrentPage = Math.max(1, Math.min(Number(pageData?.page) || 1, wishesTotalPages));

  if (totalItems === 0 || items.length === 0) {
    container.innerHTML = `<p class="text-center text-sm text-[#7A6F68] py-4 font-khmer-body">សូមផ្ញើសារជូនពរដំបូងគេដល់គូស្វាមីភរិយាថ្មី!</p>`;
    if (pagEl) {
      pagEl.innerHTML = '';
      pagEl.classList.add('hidden');
    }
    return;
  }

  const startIdx = (wishesCurrentPage - 1) * WISHES_PER_PAGE;
  const noteThemes = ['note-pink', 'note-mint', 'note-yellow', 'note-purple'];

  container.innerHTML = '';
  items.forEach((w, idx) => {
    const themeClass = noteThemes[(startIdx + idx) % noteThemes.length];
    const guestName = escapeHTML(w.guestName || 'ភ្ញៀវកិត្តិយស');

    const el = document.createElement('div');
    el.className = `cute-wish-note ${themeClass} text-left`;
    el.innerHTML = `
      <div class="mb-1">
        <span class="font-bold text-[#8B241A] text-xs sm:text-sm font-khmer-title leading-relaxed">${guestName}</span>
      </div>
      <p class="text-xs sm:text-[13px] text-[#3B1712] leading-relaxed font-khmer-serif">${escapeHTML(w.message)}</p>
    `;
    container.appendChild(el);
  });

  if (pagEl) {
    if (wishesTotalPages <= 1) {
      pagEl.innerHTML = '';
      pagEl.classList.add('hidden');
    } else {
      pagEl.classList.remove('hidden');
      const isKh = currentLang === 'kh';
      const prevDisabled = wishesCurrentPage <= 1;
      const nextDisabled = wishesCurrentPage >= wishesTotalPages;

      const pages = [];
      for (let p = 1; p <= wishesTotalPages; p++) {
        if (p === 1 || p === wishesTotalPages || Math.abs(p - wishesCurrentPage) <= 1) {
          pages.push(p);
        } else if (pages[pages.length - 1] !== '...') {
          pages.push('...');
        }
      }

      const prevBtn = `<button type="button" class="khmer-page-btn khmer-page-nav" data-wish-page="${wishesCurrentPage - 1}" ${prevDisabled ? 'disabled' : ''}>‹ ${isKh ? 'មុន' : 'Prev'}</button>`;
      const nextBtn = `<button type="button" class="khmer-page-btn khmer-page-nav" data-wish-page="${wishesCurrentPage + 1}" ${nextDisabled ? 'disabled' : ''}>${isKh ? 'បន្ទាប់' : 'Next'} ›</button>`;
      const numBtns = pages.map((p) => {
        if (p === '...') return `<span class="khmer-page-dots" aria-hidden="true">…</span>`;
        const activeCls = p === wishesCurrentPage ? 'is-active' : '';
        const label = isKh ? toKhmerNumber(p) : String(p);
        return `<button type="button" class="khmer-page-btn ${activeCls}" data-wish-page="${p}" ${p === wishesCurrentPage ? 'aria-current="page"' : ''}>${label}</button>`;
      }).join('');

      pagEl.innerHTML = `${prevBtn}<div class="khmer-page-nums">${numBtns}</div>${nextBtn}`;
      pagEl.querySelectorAll('button[data-wish-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = parseInt(btn.getAttribute('data-wish-page'), 10);
          if (!isNaN(target) && target !== wishesCurrentPage) {
            loadWishes(target, true);
          }
        });
      });
    }
  }

  if (scrollToList) {
    const rect = container.getBoundingClientRect();
    const targetY = Math.max(0, Math.round(rect.top + (window.scrollY || window.pageYOffset || 0) - 80));
    if (typeof smoothScrollToY === 'function') {
      smoothScrollToY(targetY, 420);
    } else {
      window.scrollTo({ top: targetY, behavior: 'smooth' });
    }
  }

  if (lenisInstance && typeof lenisInstance.resize === 'function') {
    try { lenisInstance.resize(); } catch (e) {}
  }
  if (typeof window.__refreshNavScrollSpy === 'function') {
    try { window.__refreshNavScrollSpy(); } catch (e) {}
  }
}

// Load Wishes Page from Server-Side Pagination API (/api/wishes?page=&limit=)
async function loadWishes(page = 1, scrollToList = false) {
  const container = document.getElementById('wishes-list');
  const pagEl = document.getElementById('wishes-pagination');
  try {
    let pageData;
    if (page === 1 && window.__INITIAL_WISHES_PAGE__ && Array.isArray(window.__INITIAL_WISHES_PAGE__.items)) {
      pageData = window.__INITIAL_WISHES_PAGE__;
      window.__INITIAL_WISHES_PAGE__ = null; // Use SSR page 1 once; subsequent navigation fetches fresh from server
    } else {
      if (pagEl) pagEl.style.opacity = '0.55';
      if (container && !container.children.length) {
        const isKh = currentLang === 'kh';
        container.innerHTML = `
          <div class="py-8 text-center text-[#8B241A] flex items-center justify-center gap-2">
            <svg class="animate-spin h-5 w-5 text-[#8B241A]" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span class="text-xs font-khmer-serif font-medium" data-kh="កំពុងផ្ទុកពាក្យជូនពរ..." data-en="Loading wishes...">${isKh ? 'កំពុងផ្ទុកពាក្យជូនពរ...' : 'Loading wishes...'}</span>
          </div>
        `;
      }
      const res = await fetch(`/api/wishes?page=${encodeURIComponent(page)}&limit=${WISHES_PER_PAGE}`);
      const json = await res.json();
      if (Array.isArray(json)) {
        const total = json.length;
        const totalPages = Math.max(1, Math.ceil(total / WISHES_PER_PAGE));
        const safePage = Math.max(1, Math.min(page, totalPages));
        const start = (safePage - 1) * WISHES_PER_PAGE;
        pageData = { items: json.slice(start, start + WISHES_PER_PAGE), page: safePage, limit: WISHES_PER_PAGE, total, totalPages };
      } else {
        pageData = json;
      }
    }
    if (pagEl) pagEl.style.opacity = '';
    if (!container) return;
    renderWishesPageData(pageData, scrollToList);
  } catch (e) {
    if (pagEl) pagEl.style.opacity = '';
    console.error('Error loading wishes:', e);
  }
}

// Toast notification
function showToast(msg) {
  const toast = document.getElementById('toast-notice');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => {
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

// UI Translations
function updateUITranslations() {
  const isKh = currentLang === 'kh';
  document.querySelectorAll('[data-kh]').forEach(el => {
    el.textContent = isKh ? el.getAttribute('data-kh') : el.getAttribute('data-en');
  });
}

// Theme config is managed centrally via Admin Theme Config Studio (applyThemeConfig)

// ================= DRESS CODE / ATTIRE PALETTE RENDERER =================
function renderAttirePalette() {
  const container = document.getElementById('attire-palette');
  if (!container) return;

  const isKh = currentLang === 'kh';

  let colors = [
    { name_kh: 'មាសស្រាល', name_en: 'Champagne Gold', hex: '#D4AF37' },
    { name_kh: 'ក្រហមទុំ', name_en: 'Burgundy Silk', hex: '#8C1D2F' },
    { name_kh: 'ក្រែមសូត្រ', name_en: 'Warm Ivory', hex: '#FAF0D7' },
    { name_kh: 'ទង់ដែងសូត្រ', name_en: 'Copper Bronze', hex: '#B37D4E' }
  ];

  if (weddingData?.dress_code?.colors && weddingData.dress_code.colors.length > 0) {
    colors = weddingData.dress_code.colors;
  }

  container.innerHTML = colors.map(c => `
    <button type="button" onclick="copyAttireHex('${c.hex}')" class="attire-swatch-btn group" title="ចុចដើម្បីចម្លងកូដពណ៌ ${c.hex}">
      <div class="attire-color-circle" style="background-color: ${c.hex};">
        <span class="opacity-0 group-hover:opacity-100 text-white text-[10px] font-bold transition">Copy</span>
      </div>
      <span class="text-[11px] sm:text-xs font-semibold text-[#4E3227] font-khmer-body text-center">${isKh ? c.name_kh : c.name_en}</span>
      <span class="px-2 py-0.5 rounded-full text-[9px] font-mono bg-white/80 border border-[#C5A059]/40 text-[#4E3227] shadow-2xs">${c.hex}</span>
    </button>
  `).join('');
}

// ================= FLOATING BOTTOM NAVIGATION DOCK SCROLL SPY =================
function initBottomNavScrollSpy() {
  const dock = document.getElementById('bottom-nav-dock');
  if (!dock) return;

  const navLinks = dock.querySelectorAll('.bottom-nav-item');
  const sections = Array.from(navLinks)
    .map(nav => {
      const href = nav.getAttribute('href') || '';
      const id = href.startsWith('#') ? href.slice(1) : '';
      return id ? { id, nav } : null;
    })
    .filter(Boolean);

  // Smart smooth scroll click handler (centers compact cards to prevent cutting off next section)
  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      const targetId = link.getAttribute('href');
      if (targetId && targetId.startsWith('#')) {
        const targetEl = document.querySelector(targetId);
        if (targetEl) {
          e.preventDefault();
          userHasInteractedWithScroll = true;

          // Instant active state feedback on tap/click
          navLinks.forEach(n => {
            n.classList.remove('active', 'active-nav-tab');
          });
          link.classList.add('active-nav-tab');

          const dockHeight = dock ? dock.offsetHeight + 24 : 85;
          const viewportH = window.innerHeight;
          const rect = targetEl.getBoundingClientRect();
          const currentY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
          const targetTop = rect.top + currentY;
          const elH = targetEl.offsetHeight;

          let finalScroll;
          // If section easily fits in viewport, center it to prevent peeking next card
          if (elH < (viewportH - dockHeight - 30)) {
            const extra = (viewportH - dockHeight - elH) / 2;
            finalScroll = targetTop - Math.max(16, extra);
          } else {
            finalScroll = targetTop - 20;
          }

          smoothScrollToY(Math.max(0, finalScroll), 700);
          link.blur();

          // Ensure dock remains visible on user tap
          dock.classList.remove('dock-hidden');
          dock.classList.remove('nav-dock-hidden');
        }
      }
    });
  });

  // Reveal dock whenever user touches screen (only when scrolled into invitation content)
  document.addEventListener('touchstart', () => {
    if (dock && (window.pageYOffset || document.documentElement.scrollTop) >= 80) {
      dock.classList.remove('dock-hidden');
      dock.classList.remove('nav-dock-hidden');
    }
  }, { passive: true });

  let lastScrollY = window.pageYOffset || document.documentElement.scrollTop;
  let dockHideTimeout = null;
  let scrollTicking = false;
  const progressBar = document.getElementById('scroll-progress-bar');

  // Cache section top offsets & document height to avoid forced layout reflow on scroll
  let cachedSectionOffsets = [];
  let cachedDocHeight = 1;
  let cachedViewportW = window.innerWidth || 430;
  let lastActiveId = null;
  let lastProgressActive = false;
  let lastDockHidden = null;

  const updateSectionCache = () => {
    cachedViewportW = window.innerWidth || 430;
    cachedDocHeight = Math.max(1, document.documentElement.scrollHeight - (window.innerHeight || 800));
    const scrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
    cachedSectionOffsets = sections.map(s => {
      const el = document.getElementById(s.id);
      if (!el || el.offsetParent === null) {
        return { id: s.id, nav: s.nav, top: Infinity };
      }
      const rectTop = Math.round(el.getBoundingClientRect().top + scrollY);
      return { id: s.id, nav: s.nav, top: rectTop };
    });
  };
  window.__refreshNavScrollSpy = () => {
    updateSectionCache();
    handleScrollFrame();
  };
  updateSectionCache();
  window.addEventListener('resize', updateSectionCache, { passive: true });
  window.addEventListener('load', updateSectionCache, { passive: true });
  if ('ResizeObserver' in window) {
    let roTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(roTimer);
      roTimer = setTimeout(updateSectionCache, 180);
    });
    ro.observe(document.body);
  }

  // Initially hide dock if page starts at top full-screen cover view
  if (dock && (window.pageYOffset || document.documentElement.scrollTop) < 80) {
    dock.classList.add('dock-hidden');
    lastDockHidden = true;
  }

  const setDockHidden = (hidden) => {
    if (!dock || hidden === lastDockHidden) return;
    lastDockHidden = hidden;
    dock.classList.toggle('dock-hidden', hidden);
  };

  const handleScrollFrame = () => {
    scrollTicking = false;
    const currentScrollY = window.scrollY || window.pageYOffset || 0;

    // Update top scroll progress shimmer bar (compositor-only transform, zero layout reads)
    if (progressBar) {
      const pct = Math.min(1, Math.max(0, currentScrollY / cachedDocHeight));
      progressBar.style.transform = `scaleX(${pct.toFixed(4)})`;
      const wantActive = currentScrollY > 40;
      if (wantActive !== lastProgressActive) {
        lastProgressActive = wantActive;
        progressBar.classList.toggle('is-active', wantActive);
      }
    }

    // Full-screen cover clean view vs mobile scroll auto-hide
    if (dock) {
      if (currentScrollY < 80) {
        setDockHidden(true);
      } else if (cachedViewportW <= 640) {
        const scrollDiff = currentScrollY - lastScrollY;
        if (scrollDiff > 12 && currentScrollY > 250) {
          setDockHidden(true);
        } else if (scrollDiff < -6) {
          setDockHidden(false);
        }

        clearTimeout(dockHideTimeout);
        dockHideTimeout = setTimeout(() => {
          if ((window.scrollY || window.pageYOffset || 0) >= 80) {
            setDockHidden(false);
          }
        }, 1400);
      } else {
        setDockHidden(false);
      }
    }

    const scrollPos = currentScrollY + Math.min(280, Math.round((window.innerHeight || 800) * 0.35));
    let currentId = sections.length ? sections[0].id : 'opening-cover-section';
    for (let i = 0; i < cachedSectionOffsets.length; i++) {
      if (cachedSectionOffsets[i].top <= scrollPos) {
        currentId = cachedSectionOffsets[i].id;
      }
    }

    // Only touch nav DOM when active section actually changes
    if (currentId !== lastActiveId) {
      lastActiveId = currentId;
      for (let i = 0; i < cachedSectionOffsets.length; i++) {
        const s = cachedSectionOffsets[i];
        if (!s.nav) continue;
        s.nav.classList.toggle('active-nav-tab', s.id === currentId);
      }
    }

    lastScrollY = currentScrollY;
  };

  window.addEventListener('scroll', () => {
    if (!scrollTicking) {
      scrollTicking = true;
      requestAnimationFrame(handleScrollFrame);
    }
  }, { passive: true });
}

// ================= ULTRA-SMOOTH SCROLL REVEAL OBSERVER =================
let scrollRevealObserver = null;

function prepareRevealStaggers() {
  const staggerGroups = [
    '#presentation-section .grid > div',
    '#agenda-container > div',
    '#gallery-section #gallery-carousel, #gallery-section #gallery-thumbs',
    '#digital-gift-section .grid > div',
    '#rsvp-form > div, #rsvp-form > button',
    '#wishes-list > div'
  ];
  staggerGroups.forEach(selector => {
    const nodes = document.querySelectorAll(selector);
    nodes.forEach((node, idx) => {
      if (!node.classList.contains('reveal-stagger')) {
        node.classList.add('reveal-stagger');
      }
      node.style.setProperty('--reveal-delay', `${Math.min(idx * 80, 400)}ms`);
    });
  });
}

function initScrollReveal() {
  const revealElements = document.querySelectorAll('.reveal-on-scroll');
  if (!revealElements.length) return;

  prepareRevealStaggers();

  if ('IntersectionObserver' in window) {
    if (scrollRevealObserver) {
      try { scrollRevealObserver.disconnect(); } catch (e) {}
    }

    scrollRevealObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, {
      root: null,
      rootMargin: '0px 0px -30px 0px',
      threshold: 0.06
    });

    revealElements.forEach(el => scrollRevealObserver.observe(el));
  } else {
    // Fallback if IntersectionObserver is not supported
    revealElements.forEach(el => el.classList.add('is-visible'));
  }

  initOffscreenPerfObserver();
}

// Pause off-screen CSS animations and gallery autoplay to reduce GPU/CPU & memory pressure
let offscreenPerfObserver = null;
function initOffscreenPerfObserver() {
  if (!('IntersectionObserver' in window)) return;
  if (offscreenPerfObserver) {
    try { offscreenPerfObserver.disconnect(); } catch (e) {}
  }
  const sections = document.querySelectorAll('main > section, #opening-cover-section');
  if (!sections.length) return;

  offscreenPerfObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const isVisible = entry.isIntersecting;
      entry.target.classList.toggle('perf-offscreen', !isVisible);
    });
  }, { rootMargin: '120px 0px 120px 0px', threshold: 0.01 });

  sections.forEach(sec => offscreenPerfObserver.observe(sec));
}

function triggerVisibleReveals() {
  const revealElements = document.querySelectorAll('.reveal-on-scroll:not(.is-visible)');
  revealElements.forEach(el => {
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight && rect.bottom > 0) {
      el.classList.add('is-visible');
      if (scrollRevealObserver) {
        try { scrollRevealObserver.unobserve(el); } catch (e) {}
      }
    }
  });
}



// ================= MODERN PLATFORM UTILITIES =================

window.addToCalendar = function(type) { if (type === "ics") window.downloadIcsCalendar(); else window.addToGoogleCalendar(); };

window.addToGoogleCalendar = function() {
  if (!weddingData?.wedding) return;
  const w = weddingData.wedding;
  const startDate = new Date(w.event_date || '2027-01-24T16:30:00+07:00');
  const endDate = new Date(startDate.getTime() + 5 * 60 * 60 * 1000);
  const formatTime = (d) => d.toISOString().replace(/-|:|.\d\d\d/g, '');
  const title = encodeURIComponent(`${w.groom?.name_en || 'Channarak'} & ${w.bride?.name_en || 'SreyNich'} Wedding Celebration`);
  const details = encodeURIComponent(`We cordially invite you to celebrate our wedding.\nVenue: ${w.venue_name_kh || ''}, ${w.venue_address_kh || ''}`);
  const location = encodeURIComponent(`${w.venue_name_kh || ''}, ${w.venue_address_kh || ''}`);
  const dates = `${formatTime(startDate)}/${formatTime(endDate)}`;
  const googleUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${dates}&details=${details}&location=${location}`;
  window.open(googleUrl, '_blank');
};

window.downloadIcsCalendar = function() {
  if (!weddingData?.wedding) return;
  const w = weddingData.wedding;
  const startDate = new Date(w.event_date || '2027-01-24T16:30:00+07:00');
  const endDate = new Date(startDate.getTime() + 5 * 60 * 60 * 1000);
  const formatIcsTime = (d) => d.toISOString().replace(/-|:|.\d\d\d/g, '');
  const title = `${w.groom?.name_en || 'Channarak'} & ${w.bride?.name_en || 'SreyNich'} Wedding Celebration`;
  const desc = `We cordially invite you to celebrate our wedding.\\nVenue: ${w.venue_name_kh || ''}, ${w.venue_address_kh || ''}`;
  const loc = `${w.venue_name_kh || ''}, ${w.venue_address_kh || ''}`;

  const icsContent = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//E-Invitation//KH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:wedding-${startDate.getTime()}@rak-nich.com`,
    `DTSTAMP:${formatIcsTime(new Date())}`,
    `DTSTART:${formatIcsTime(startDate)}`,
    `DTEND:${formatIcsTime(endDate)}`,
    `SUMMARY:${title}`,
    `DESCRIPTION:${desc}`,
    `LOCATION:${loc}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const link = document.createElement('a');
  link.href = window.URL.createObjectURL(blob);
  link.setAttribute('download', 'wedding-invitation.ics');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast(currentLang === 'kh' ? 'បានទាញយកឯកសារប្រតិទិន (.ics)!' : 'Calendar event (.ics) downloaded!');
};

window.copyVenueAddress = function() {
  const w = weddingData?.wedding || {};
  const addr = w.venue_address_kh || w.venue_address_en || w.venue_name_kh || 'មជ្ឈមណ្ឌលសន្និបាត និងពិព័រណ៍ ព្រីមៀរ សែនសុខ';
  navigator.clipboard.writeText(addr);
  showToast(currentLang === 'kh' ? 'បានចម្លងអាសយដ្ឋានទីតាំងជោគជ័យ!' : 'Venue address copied!');
};

window.copyAttireHex = function(hex) {
  navigator.clipboard.writeText(hex);
  showToast(currentLang === 'kh' ? `បានចម្លងកូដពណ៌ ${hex}!` : `Color ${hex} copied!`);
};

window.switchQrTab = function(side) {
  const groomCard = document.getElementById('qr-card-groom');
  const brideCard = document.getElementById('qr-card-bride');
  const groomBtn = document.getElementById('qr-tab-btn-groom');
  const brideBtn = document.getElementById('qr-tab-btn-bride');

  if (side === 'groom') {
    if (groomCard) groomCard.classList.remove('hidden-mobile');
    if (brideCard) brideCard.classList.add('hidden-mobile');
    if (groomBtn) {
      groomBtn.className = 'flex-1 py-1.5 px-3 rounded-full text-xs font-bold transition-all duration-300 bg-[#1E4833] text-white shadow-xs';
    }
    if (brideBtn) {
      brideBtn.className = 'flex-1 py-1.5 px-3 rounded-full text-xs font-bold transition-all duration-300 text-[#5D544E] hover:text-[#1E4833]';
    }
  } else {
    if (groomCard) groomCard.classList.add('hidden-mobile');
    if (brideCard) brideCard.classList.remove('hidden-mobile');
    if (groomBtn) {
      groomBtn.className = 'flex-1 py-1.5 px-3 rounded-full text-xs font-bold transition-all duration-300 text-[#5D544E] hover:text-[#1E4833]';
    }
    if (brideBtn) {
      brideBtn.className = 'flex-1 py-1.5 px-3 rounded-full text-xs font-bold transition-all duration-300 bg-[#2D5A43] text-white shadow-xs';
    }
  }
};

window.openQrModal = function(type) {
  const dg = weddingData?.digital_gift;
  if (!dg) return;
  const modal = document.getElementById('qr-lightbox-modal');
  const title = document.getElementById('qr-modal-title');
  const acc = document.getElementById('qr-modal-acc');
  const img = document.getElementById('qr-modal-img');
  if (!modal || !img) return;

  const isGroom = type === 'groom';
  const accData = isGroom ? dg.groom_account : dg.bride_account;
  if (title) title.textContent = `${accData.bank_name} (${isGroom ? 'ខាងកូនប្រុស' : 'ខាងកូនស្រី'})`;
  if (acc) acc.textContent = `${accData.account_name} — ${accData.account_number}`;
  img.referrerPolicy = 'no-referrer';
  img.src = resolveGoogleDriveUrl(accData.qr_image, 800);
  modal.classList.remove('hidden');
};

window.closeQrModal = function() {
  const modal = document.getElementById('qr-lightbox-modal');
  if (modal) modal.classList.add('hidden');
};


function renderThemeWelcome(themeId, w, isKh) {
  const isGeneral = !currentGuest || currentGuest.isGeneralGuest || !currentGuest.name;
  const guestDisplayName = isGeneral 
    ? (isKh ? 'ភ្ញៀវកិត្តិយស' : 'Honored Guest')
    : (isKh ? (currentGuest.name || currentGuest.name_en) : (currentGuest.name_en || currentGuest.name));

  const wKhmer = document.getElementById('welcome-khmer');
  if (wKhmer) {
    wKhmer.classList.remove('hidden');

    // 1. Couple Calligraphic Names (Preserve Hybrid Foil Calligraphy Lockup when present)
    const khmerCouple = document.getElementById('khmer-envelope-couple-names');
    if (khmerCouple && khmerCouple.dataset.hybridLockup !== 'true') {
      khmerCouple.innerHTML = `
        <div class="couple-names-khmer font-khmer-title text-2xl sm:text-3xl khmer-foil-ink leading-snug">
          ${escapeHTML(w.groom.name_kh)}
        </div>
        <div class="text-xs font-serif text-[#C8A57E] tracking-[0.35em]">✦</div>
        <div class="couple-names-khmer font-khmer-title text-2xl sm:text-3xl khmer-foil-ink leading-snug">
          ${escapeHTML(w.bride.name_kh)}
        </div>
      `;
    }

    // 2. Personalized Guest Pill (Always dynamic for URL ?to= / guest routes)
    const guestBox = document.getElementById('khmer-envelope-guest-box');
    const guestName = document.getElementById('khmer-envelope-guest-name');
    if (guestBox && guestName) {
      guestName.textContent = guestDisplayName;
      guestBox.classList.remove('hidden');
    }

    // 3. Opening Event Date & Venue snippet (Preserve exact printed cover copy when locked)
    const openDateEl = document.getElementById('opening-date-solar');
    if (openDateEl && openDateEl.dataset.lockCoverText !== 'true') {
      openDateEl.textContent = isKh ? toKhmerNumber(w.date_solar_kh) : w.date_solar_en;
    }
    const openVenueEl = document.getElementById('opening-venue-snippet');
    if (openVenueEl && openVenueEl.dataset.lockCoverText !== 'true') {
      const timeStr = isKh ? 'វេលាម៉ោង ០៧:០០ ព្រឹក' : 'Time: 7:00 AM';
      const venueStr = isKh ? (w.venue_name_kh || 'នៅគេហដ្ឋានខាងស្រី') : (w.venue_name_en || "Bride's Residence");
      openVenueEl.innerHTML = `<span>${timeStr}</span> • <span>${escapeHTML(venueStr)}</span>`;
    }

    // 4. Opening Scroll Indicator text
    const scrollTextEl = document.getElementById('cover-scroll-indicator-text');
    if (scrollTextEl) {
      scrollTextEl.textContent = isKh ? 'សូមអូសចុះក្រោម' : 'Scroll Down';
    }
  }
}


// =========================================================================
// 3-PHASE INTERACTIVE "OPEN INVITATION & CURVED FLY-OUT STACK" CONTROLLER
// =========================================================================
let invitationOpened = false;

function spawnCoverExplodeEffect() {
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) return;

  const stage = document.createElement('div');
  stage.className = 'khmer-explode-stage';
  stage.setAttribute('aria-hidden', 'true');
  document.body.appendChild(stage);

  const vw = window.innerWidth || 390;
  const vh = window.innerHeight || 844;
  const maxR = Math.max(vw, vh) * 0.68;
  const count = 38;

  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    const mod = i % 3;
    if (mod === 0) {
      piece.className = 'khmer-explode-piece khmer-explode-shard';
      piece.style.setProperty('--sw', `${14 + Math.round(Math.random() * 18)}px`);
      piece.style.setProperty('--sh', `${10 + Math.round(Math.random() * 14)}px`);
    } else if (mod === 1) {
      piece.className = 'khmer-explode-piece khmer-explode-gold';
    } else {
      piece.className = 'khmer-explode-piece khmer-explode-petal';
    }

    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.28;
    const dist = 110 + Math.random() * maxR;
    const tx = Math.round(Math.cos(angle) * dist);
    const ty = Math.round(Math.sin(angle) * dist);
    const rot = Math.round((Math.random() - 0.5) * 640);
    const delay = Math.round(Math.random() * 90);
    const dur = 760 + Math.round(Math.random() * 340);

    stage.appendChild(piece);
    piece.animate(
      [
        { offset: 0, opacity: 1, transform: 'translate3d(-50%, -50%, 0) scale(0.35) rotate(0deg)' },
        { offset: 0.22, opacity: 1, transform: `translate3d(${Math.round(tx * 0.42)}px, ${Math.round(ty * 0.42)}px, 0) scale(1.15) rotate(${Math.round(rot * 0.4)}deg)` },
        { offset: 1, opacity: 0, transform: `translate3d(${tx}px, ${ty + 50}px, 0) scale(0.55) rotate(${rot}deg)` }
      ],
      {
        duration: dur,
        delay,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards'
      }
    );
  }

  setTimeout(() => {
    try { stage.remove(); } catch (e) {}
  }, 1300);
}

window.openInvitationExperience = function openInvitationExperience() {
  if (invitationOpened) return;
  invitationOpened = true;

  const coverSection = document.getElementById('opening-cover-section');
  const contentStack = document.getElementById('invitation-content-stack');
  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Start background music gently on this explicit user gesture (supports both MP3 and YouTube)
  if (!isAudioPlaying && !userPausedMusic) {
    try { playMusic(); } catch (e) {}
  }

  // 1. Pop-out & Explode Cover Box
  if (coverSection) {
    coverSection.classList.add('cover-exploding');
  }
  spawnCoverExplodeEffect();

  const allCardIds = [
    'formal-invitation-section',
    'ceremony-section',
    'venue-section',
    'gallery-section',
    'digital-gift-section',
    'rsvp-section',
    'guestbook-section',
    'presentation-section'
  ];

  // 2. Hide Cover completely after explode pop (~540ms) and reveal content stack cleanly at top
  setTimeout(() => {
    if (coverSection) {
      coverSection.classList.add('cover-hidden');
      coverSection.classList.remove('cover-exploding');
    }

    document.documentElement.classList.remove('inv-closed');
    document.body.classList.remove('inv-closed');
    document.body.classList.add('inv-opened');

    if (contentStack) {
      contentStack.classList.add('is-open');
      allCardIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('revealed', 'visible', 'is-visible');
      });
    }

    // Start cleanly at the top (Main Bilingual Invitation Card)
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    } catch (e) {
      window.scrollTo(0, 0);
    }

    if (lenisInstance) {
      try {
        lenisInstance.start();
        if (typeof lenisInstance.resize === 'function') lenisInstance.resize();
      } catch (e) {}
    }

    if (typeof initScrollReveal === 'function') initScrollReveal();
    setTimeout(() => {
      if (typeof renderGallery === 'function' && weddingData) {
        try { renderGallery(weddingData.gallery || []); } catch (e) {}
      }
      if (lenisInstance && typeof lenisInstance.resize === 'function') {
        try { lenisInstance.resize(); } catch (e) {}
      }
      if (typeof window.__refreshNavScrollSpy === 'function') {
        try { window.__refreshNavScrollSpy(); } catch (e) {}
      }
    }, 140);
  }, prefersReduced ? 60 : 540);
};

// Start background music (MP3 or YouTube) on the user's first interaction, and retry on subsequent
// taps if a mobile browser blocked async YouTube onReady playback, unless the user explicitly paused.
function initMusicOnFirstInteraction(e) {
  if (userPausedMusic || isAudioPlaying) {
    if (isAudioPlaying) {
      document.removeEventListener('click', initMusicOnFirstInteraction);
      document.removeEventListener('touchstart', initMusicOnFirstInteraction);
    }
    return;
  }
  if (e && e.target && e.target.closest && e.target.closest('#cute-vinyl-music-btn, #floating-music-btn')) {
    return;
  }
  playMusic();
}
document.addEventListener('click', initMusicOnFirstInteraction);
document.addEventListener('touchstart', initMusicOnFirstInteraction, { passive: true });
