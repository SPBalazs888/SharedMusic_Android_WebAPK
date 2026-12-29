// Supabase JS UMD verzióját az index.html tölti be előzetesen; így az app nem áll le ESM/CDN betöltési hiba miatt.
const createClient = window.supabase?.createClient;
// The bundled player and IndexedDB remain usable if the CDN is unavailable.
const cloudAvailable = typeof createClient === 'function';
const localAuth = {
  onAuthStateChange() {},
  async getSession() { return { data: { session: null } }; }
};

// A mobilos kliens ugyanahhoz a Supabase-projekthez kapcsolódik, mint a PC-s verzió.
const SUPABASE_URL = 'https://qenyelfbfabzgqmziepg.supabase.co';
const SUPABASE_KEY = 'sb_publishable_RFBbc_ZeBFKcZ6wMzhUPsA_wN3O7G7s';
// Only retry a rejected REST request. Never retry auth requests or change accounts.
let refreshingSession;
async function cloudFetch(input, init) {
  const request = new Request(input, init);
  if (!request.url.startsWith(SUPABASE_URL + '/rest/v1/')) return fetch(request);
  const originalOwner = state.user?.id;
  const retry = request.clone();
  const response = await fetch(request);
  if (response.status !== 401 || !originalOwner || state.user?.id !== originalOwner || state.localOnly) return response;
  const error = await response.clone().json().catch(() => null);
  if (!/jwt expired|expired jwt|token (?:has )?expired/i.test(error?.message || '')) return response;
  const ownerId = originalOwner;
  const { data } = await supabase.auth.getSession();
  let session = data?.session;
  if (session?.user?.id !== ownerId) return response;
  if (retry.headers.get('authorization') === 'Bearer ' + session.access_token) {
    refreshingSession ??= supabase.auth.refreshSession().finally(() => { refreshingSession = null; });
    session = (await refreshingSession).data?.session;
  }
  if (!session?.access_token || session.user.id !== ownerId || state.user?.id !== ownerId) return response;
  retry.headers.set('authorization', 'Bearer ' + session.access_token);
  return fetch(retry);
}
const supabase = cloudAvailable ? createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: { fetch: cloudFetch },
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
}) : { auth: localAuth };

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const META_DB = 'SharedMusicMobile';
const META_DB_VERSION = 2;
const AUDIO_STORE = 'audio';
const TRACK_STORE = 'tracks';
const META_STORE = 'meta';
const DEFAULT_VISIBLE_FIELDS = ['title', 'artist', 'genre', 'album', 'duration', 'added'];
const state = {
  user: null, profile: null, friends: [], incomingRequests: [], outgoingRequests: [],
  incomingListening: [], outgoingListening: [], discoverProfiles: [], favoriteIds: new Set(),
  activeFriendsTab: 'friends', activeView: 'libraryView', libraryOwner: null,
  tracks: [], queue: [], currentIndex: -1, currentTrack: null, currentObjectUrl: null,
  editingTrackId: null, isPlaying: false, followingOwnerId: null, followRequestId: null,
  hostRequestId: null, hostSharing: false, lastSessionUpdated: '', lastSessionTrack: '',
  wantsPlayback: false, nextClient: 0, youtubeRecovery: null,
  toastTimer: null, presenceTimer: null, requestTimer: null, playerTimer: null, searchSequence: 0,
  lastNativeMediaPositionSecond: -1,
  sessionTimer: null, searchTimer: null, offlineMode: false, downloadedKeys: new Set(),
  downloadedOnly: false, sortKey: 'title', sortDescending: false,
  lyricsEntries: [], lyricsSongId: null, lyricsContent: '', lyricsFormat: 'txt', activeLyricIndex: -1,
  visibleFields: new Set(DEFAULT_VISIBLE_FIELDS), repeatCurrent: false,
  volume: 75, muted: false, avatarObjectUrl: null,
  avatarImage: null, avatarZoom: 1, avatarOffsetX: 0, avatarOffsetY: 0, cachedOwnTracks: false, playSequence: 0,
  sessionBusy: false, socialBusy: false, lastPlayerPositionPublish: 0,
  durationSaveInFlight: new Set(), knownIncomingListening: new Set(), knownIncomingFriends: new Set(), friendsRenderGeneration: 0,
  followAudioBlocked: false, audioPlaybackBlocked: false, followResumeAttempts: 0, audioAutoRetryCount: 0, nativeYoutubeSourceRetryUntil: 0, nativeYoutubeActive: false, youtubeIframeActive: false, nativeYoutubePosition: 0, nativeYoutubeDuration: 0,
  listeningPromptQueue: [], listeningPromptBusy: false
};
const audio = $('#audioPlayer');
let officialYoutubePlayer = null;
let officialYoutubeReadyPromise = null;
const nativeYtDlpRequests = new Map();
let nativeYtDlpSequence = 0;
const PRESENCE_FRESH_MS = 30_000;
const SESSION_FRESH_MS = 45_000;
// A mobilos hangerő ugyanazt a lineáris 0–100%-os skálát használja,
// mint a végleges PC-s változat. Nincs extra hangerőerősítés vagy görbe.
audio.volume = state.volume / 100;
function youtubeVolume(value) {
  return Math.round(Math.max(0, Math.min(100, Number(value) || 0)));
}
function applyVolume() {
  audio.volume = Math.max(0, Math.min(100, Number(state.volume) || 0)) / 100;
  audio.muted = !!state.muted;
  const volume = state.muted ? 0 : state.volume;
  if (state.nativeYoutubeActive) postNativeMediaMessage('nativeYoutubeControl', { action: 'volume', volume });
  if (state.youtubeIframeActive) officialYoutubePlayer?.setVolume?.(volume);
}

function postNativeMediaMessage(event, payload = {}) {
  const bridge = window.SharedMusicNative;
  if (!bridge || typeof bridge.postMessage !== 'function') return false;
  try {
    bridge.postMessage(JSON.stringify({ type: 'media', event, ...payload }));
    return true;
  } catch (error) {
    console.warn('[SharedMusic] Natív médiavezérlés nem érhető el:', error);
    return false;
  }
}
function resolveYoutubeWithAndroid(url, clientStart = 0, verifySelected = false, offlineCopy = false) {
  const bridge = window.SharedMusicNative;
  if (!bridge || typeof bridge.postMessage !== 'function') {
    return Promise.reject(new Error('A beépített yt-dlp híd nem érhető el. Ellenőrizd, hogy a legújabb SharedMusic APK fut-e.'));
  }
  const requestId = `yt-${Date.now()}-${++nativeYtDlpSequence}`;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      nativeYtDlpRequests.delete(requestId);
      reject(new Error('A YouTube hangfolyam feloldása túllépte az időkorlátot.'));
    }, 180000);
    nativeYtDlpRequests.set(requestId, { resolve, reject, timeout });
    try {
      bridge.postMessage(JSON.stringify({ type: 'youtubeResolve', requestId, url, clientStart, verifySelected, offlineCopy }));
    } catch (error) {
      clearTimeout(timeout);
      nativeYtDlpRequests.delete(requestId);
      reject(error);
    }
  });
}
window.addEventListener('sharedmusic-native-youtube-resolved', event => {
  const detail = event.detail || {};
  const pending = nativeYtDlpRequests.get(String(detail.requestId || ''));
  if (!pending) return;
  clearTimeout(pending.timeout);
  nativeYtDlpRequests.delete(String(detail.requestId));
  if (detail.error) pending.reject(new Error(String(detail.error)));
  else if (detail.url) pending.resolve({
    url: String(detail.url),
    proxyUrl: detail.proxyUrl ? String(detail.proxyUrl) : '',
    headers: detail.headers && typeof detail.headers === 'object' ? detail.headers : {},
    nextClient: Number(detail.nextClient || 0),
    candidates: Array.isArray(detail.candidates) ? detail.candidates.filter(item => item && typeof item.url === 'string' && item.url.startsWith('https://')).slice(0, 6) : []
  });
  else pending.reject(new Error('A yt-dlp nem adott vissza hangfolyamot.'));
});

function sendNativePresenceSession(session) {
  const bridge = window.SharedMusicNative;
  if (!bridge || typeof bridge.postMessage !== 'function' || !state.user || !session?.access_token || !session?.refresh_token) return;
  if (String(session.user?.id || state.user.id) !== String(state.user.id)) return;
  try {
    bridge.postMessage(JSON.stringify({
      type: 'presence', action: 'session', userId: state.user.id,
      accessToken: session.access_token, refreshToken: session.refresh_token,
      supabaseUrl: SUPABASE_URL, apiKey: SUPABASE_KEY
    }));
  } catch (error) { console.warn('[SharedMusic] Natív háttérjelenlét nem érhető el:', error); }
}
function stopNativePresence() {
  try { window.SharedMusicNative?.postMessage?.(JSON.stringify({ type: 'presence', action: 'stop' })); } catch (_) {}
}
window.addEventListener('sharedmusic-native-session-refreshed', async event => {
  const detail = event.detail || {};
  if (!detail.accessToken || !detail.refreshToken) return;
  try {
    const { data, error } = await supabase.auth.setSession({ access_token: detail.accessToken, refresh_token: detail.refreshToken });
    if (error) throw error;
    sendNativePresenceSession(data.session);
  } catch (error) { console.warn('[SharedMusic] A háttérben frissített bejelentkezést nem sikerült átvenni:', error); }
});

function updateMediaSessionMetadata(song) {
  const metadata = song ? {
    title: song.title || 'SharedMusic',
    artist: song.artist || 'SharedMusic',
    album: song.album || 'SharedMusic',
    durationSeconds: Number(song.duration_seconds || 0)
  } : { title: 'SharedMusic', artist: '', album: '', durationSeconds: 0 };
  postNativeMediaMessage('metadata', metadata);
  state.lastNativeMediaPositionSecond = -1;
  if (!('mediaSession' in navigator) || !('MediaMetadata' in window) || !song) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: metadata.title,
      artist: metadata.artist,
      album: metadata.album,
      artwork: [
        { src: './icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: './icons/icon-512.png', sizes: '512x512', type: 'image/png' }
      ]
    });
  } catch (_) {}
}
function updateMediaSessionState() {
  const playbackState = state.isPlaying ? 'playing' : state.currentTrack ? 'paused' : 'none';
  let positionSeconds = 0, durationSeconds = Number(state.currentTrack?.duration_seconds || 0);
  try { positionSeconds = typeof getCurrentTime === 'function' ? getCurrentTime() : 0; } catch (_) {}
  try { durationSeconds = typeof getDuration === 'function' ? getDuration() : durationSeconds; } catch (_) {}
  postNativeMediaMessage('state', { playbackState, positionSeconds, durationSeconds });
  if (!('mediaSession' in navigator)) return;
  try { navigator.mediaSession.playbackState = playbackState; } catch (_) {}
}
function setPlayerStatus(value) {
  const target = $('#playerStatus');
  if (target) target.textContent = value || '';
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function showToast(message, type = 'ok') {
  const el = $('#toast');
  const host = $('dialog[open]') || document.body;
  if (el && el.parentNode !== host) host.appendChild(el);
  if (!el) {
    console.error('[SharedMusic] Toast elem nem található:', message);
    return;
  }
  el.textContent = message;
  el.className = `toast show${type === 'error' ? ' error' : ''}`;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}
function setOnline(isOnline, label = '') {
  const el = $('#onlineState');
  if (!el) return;
  el.classList.toggle('online', !!isOnline);
  const text = isOnline ? ' Online' : ` ${label || 'Kapcsolat nélkül'}`;
  // Ne feltételezzük, hogy a span végén mindig létezik szöveges child node.
  // Cloud/offline nézetváltásnál a DOM tartalma eltérhet vagy kiürülhet.
  let textNode = Array.from(el.childNodes).find(node => node.nodeType === Node.TEXT_NODE);
  if (!textNode) {
    textNode = document.createTextNode(text);
    el.appendChild(textNode);
  } else {
    textNode.textContent = text;
  }
}
function formatTime(seconds) {
  if (!Number.isFinite(Number(seconds)) || Number(seconds) < 0) return '0:00';
  const n = Math.floor(Number(seconds));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
const addedDate = new Intl.DateTimeFormat('hu-HU', { year: 'numeric', month: 'short', day: '2-digit' });
function formatAdded(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return addedDate.format(date);
}
function youtubeId(url) {
  try {
    const u = new URL(url);
    if (['youtu.be', 'www.youtu.be'].includes(u.hostname)) return u.pathname.split('/').filter(Boolean)[0] || null;
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname)) {
      return u.searchParams.get('v') || u.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/)?.[1] || null;
    }
  } catch (_) {}
  return null;
}
function isOwnLibrary() { return !state.libraryOwner || String(state.libraryOwner.id) === String(state.user?.id); }
function selectedOwnerId() { return state.libraryOwner?.id || state.user?.id; }
function trackKey(userId, trackId) { return `${userId}:${trackId}`; }
function setView(viewId) {
  // A rejtett nézetben maradó fókuszált mező mobil böngészőkben megtarthatja
  // a korábbi nagyítási állapotot. Nézetváltáskor engedjük el a fókuszt.
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused.matches?.('input, textarea, select, [contenteditable="true"]')) focused.blur();
  const columnsMenu = $('.columns-menu');
  if (columnsMenu && viewId !== 'libraryView') columnsMenu.open = false;
  state.activeView = viewId;
  $$('.view').forEach(el => el.classList.toggle('active', el.id === viewId));
  $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === viewId));
  if (viewId === 'friendsView') {
    renderFriendsTab(state.activeFriendsTab);
    if (['friends', 'requests'].includes(state.activeFriendsTab)) refreshSocialData().catch(() => {});
  }
  if (viewId === 'profileView') renderProfile();
  window.scrollTo({ top: 0, behavior: 'auto' });
}
function setAuthVisible(visible) {
  $('#authScreen').classList.toggle('hidden', !visible);
  $('#appShell').classList.toggle('hidden', visible);
}

// --- Helyi, telefonos adattárolás ---
let offlineDbPromise;
function openOfflineDb() {
  if (offlineDbPromise) return offlineDbPromise;
  offlineDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(META_DB, META_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(TRACK_STORE)) db.createObjectStore(TRACK_STORE, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('A telefonos tárhely nem érhető el.'));
  });
  return offlineDbPromise;
}
async function idbRequest(storeName, mode, action) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let request;
    try { request = action(store); }
    catch (error) { reject(error); return; }
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('A mentés megszakadt.'));
    request.onerror = () => reject(request.error || new Error('Helyi tárhelyhiba.'));
  });
}
const idbGet = (store, key) => idbRequest(store, 'readonly', s => s.get(key));
const idbGetAll = store => idbRequest(store, 'readonly', s => s.getAll());
const idbPut = (store, value) => idbRequest(store, 'readwrite', s => s.put(value));
const idbDelete = (store, key) => idbRequest(store, 'readwrite', s => s.delete(key));
async function cacheOwnTracks(tracks) {
  if (!state.user) return;
  const userId = state.user.id, profile = state.profile;
  const db = await openOfflineDb();
  // One transaction keeps the previous snapshot intact on quota errors.
  await new Promise((resolve, reject) => {
    const tx = db.transaction([TRACK_STORE, META_STORE], 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore(TRACK_STORE);
    store.delete(IDBKeyRange.bound(userId + ':', userId + ';', false, true));
    for (const song of tracks) store.put({ key: trackKey(userId, song.id), userId, song });
    tx.objectStore(META_STORE).put({ key: 'profile:' + userId, profile });
  });
  localStorage.setItem('sharedmusic.lastLibrary', userId);
}
async function loadCachedOwnTracks() {
  if (!state.user) return [];
  const userId = state.user.id;
  const rows = await idbGetAll(TRACK_STORE).catch(() => []);
  if (state.user?.id !== userId) return [];
  return rows.filter(row => String(row.userId) === String(state.user.id)).map(row => row.song);
}
async function refreshDownloadedKeys() {
  if (!state.user) return;
  const userId = state.user.id;
  const rows = await idbGetAll(AUDIO_STORE).catch(() => []);
  if (state.user?.id !== userId) return;
  state.downloadedKeys = new Set(rows.filter(row => String(row.userId) === String(state.user.id)).map(row => String(row.trackId)));
  updateStorageSummary(rows);
}
async function updateStorageSummary(allRows = null) {
  const rows = allRows || await idbGetAll(AUDIO_STORE).catch(() => []);
  const own = rows.filter(row => String(row.userId) === String(state.user?.id));
  const bytes = own.reduce((sum, row) => sum + Number(row.size || row.blob?.size || 0), 0);
  const mib = (bytes / (1024 * 1024)).toFixed(1);
  const quota = await navigator.storage?.estimate?.().catch(() => null);
  const quotaText = quota?.quota ? ` · A böngésző tárhelykerete kb. ${(quota.quota / (1024 ** 3)).toFixed(1)} GB` : '';
  const target = $('#offlineStorageSummary');
  if (target) target.textContent = `${own.length} letöltött zeneszám · ${mib} MB telefonos tárhely${quotaText}`;
}
async function getOfflineAudio(song) {
  if (!state.user || !song?.id) return null;
  const record = await idbGet(AUDIO_STORE, trackKey(state.user.id, song.id)).catch(() => null);
  return record?.url && canonicalLink(record.url) !== canonicalLink(song.url) ? null : record;
}

function parseMobileLyrics(content, format = '') {
  const entries = [];
  if (/^(srt|vtt)$/i.test(format)) {
    const seconds = stamp => stamp.replace(',', '.').split(':').reduce((n, part) => n * 60 + Number(part), 0);
    for (const cue of content.replace(/\r/g, '').split(/\n[ \t]*\n/)) {
      const match = cue.match(/^(\d+(?::\d+){1,2}[.,]\d+)\s*-->[^\n]*\n([\s\S]+)/m);
      if (!match) continue;
      const text = match[2].replace(/<[^>]+>/g, '').trim();
      if (text) entries.push({ time: Math.round(seconds(match[1]) * 1000) / 1000, text });
    }
    return entries.sort((a, b) => a.time - b.time);
  }
  const lrcTag = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const lines = String(content || '').replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const tags = [...line.matchAll(lrcTag)];
    if (tags.length) {
      const text = line.replace(lrcTag, '').trim();
      if (!text) continue;
      for (const tag of tags) {
        const fractionRaw = tag[3] || '0';
        const fraction = fractionRaw.length <= 2
          ? Number(fractionRaw.padEnd(2, '0')) / 100
          : Number(fractionRaw.slice(0, 3).padEnd(3, '0')) / 1000;
        entries.push({ time: Number(tag[1]) * 60 + Number(tag[2]) + fraction, text });
      }
      continue;
    }
    if (/^\[[a-z]+:/i.test(line) || /^\[offset:/i.test(line)) continue;
    entries.push({ time: null, text: line.replace(/<[^>]+>/g, '').trim() });
  }
  if (entries.some(item => item.time !== null)) entries.sort((a, b) => {
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    return a.time - b.time;
  });
  return entries.filter(item => item.text);
}

function renderLyricsContent(song, content, format = 'txt', source = '') {
  state.lyricsSongId = String(song.id);
  state.lyricsContent = String(content || '');
  state.lyricsFormat = format;
  state.lyricsEntries = parseMobileLyrics(state.lyricsContent, state.lyricsFormat);
  state.activeLyricIndex = -1;
  $('#lyricsTitle').textContent = song.title || 'Dalszöveg';
  $('#lyricsArtist').textContent = song.artist || 'Ismeretlen előadó';
  $('#lyricsStatus').textContent = `${state.lyricsEntries.some(item => item.time !== null) ? 'Időzített dalszöveg · automatikus sorkiemelés' : 'Teljes dalszöveg'}${source ? ` · ${source}` : ''}`;
  $('#lyricsContent').innerHTML = state.lyricsEntries.length
    ? state.lyricsEntries.map((item, index) => `<p class="lyrics-line" data-lyrics-index="${index}">${escapeHtml(item.text)}</p>`).join('')
    : '<div class="empty-state">A dalszöveg nem tartalmaz megjeleníthető sorokat.</div>';
  $('#exportLyricsButton').disabled = !state.lyricsEntries.length;
}

function updateLyricsPosition(seconds) {
  if (!state.lyricsEntries.length || !$('#lyricsDialog')?.open) return;
  let active = -1;
  for (let i = 0; i < state.lyricsEntries.length; i++) {
    const stamp = state.lyricsEntries[i].time;
    if (stamp === null) continue;
    if (stamp <= seconds) active = i;
    else break;
  }
  if (active === state.activeLyricIndex) return;
  state.activeLyricIndex = active;
  $$('.lyrics-line.active').forEach(line => line.classList.remove('active'));
  if (active < 0) return;
  const line = $(`[data-lyrics-index="${active}"]`, $('#lyricsContent'));
  if (!line) return;
  line.classList.add('active');
  const container = $('#lyricsContent');
  if (Date.now() < followAfter) return;
  const top = line.offsetTop - container.offsetTop;
  container.scrollTo({ top: Math.max(0, top - container.clientHeight / 2 + line.offsetHeight / 2), behavior: 'smooth' });
}

let followAfter = 0, followTimer, lyricRequest = 0, retryLyricsAt = 0;
const lyricsPanel = $('#lyricsContent');
function deferLyricsFollow() {
  followAfter = Date.now() + 10000;
  clearTimeout(followTimer);
  followTimer = setTimeout(() => {
    state.activeLyricIndex = -1;
    updateLyricsPosition(getCurrentTime());
  }, 10010);
}
for (const event of ['touchmove', 'wheel', 'keydown']) {
  lyricsPanel.addEventListener(event, deferLyricsFollow, { passive: true });
}
function lyricsKey(song) {
  return JSON.stringify(['lyrics', state.user.id, song.id, song.url, song.artist, song.title]);
}
async function fetchLyricsForSong(song) {
  const key = lyricsKey(song);
  const cached = await idbGet(META_STORE, key).catch(() => null);
  if (cached?.lyrics) return cached.lyrics;
  if (state.offlineMode || !navigator.onLine || Date.now() < retryLyricsAt) return null;
  const lyrics = await queryLyrics(song);
  if (lyrics) await idbPut(META_STORE, { key, lyrics }).catch(() => {});
  return lyrics;
}
async function queryLyrics(song) {
  const title = String(song?.title || '').trim();
  const artist = String(song?.artist || '').trim();
  if (!title || !artist || !navigator.onLine) return null;
  const base = { track_name: title, artist_name: artist };
  if (song.album) base.album_name = String(song.album).trim();
  if (Number(song.duration_seconds) > 0) base.duration = String(Math.floor(Number(song.duration_seconds)));
  const request = async (endpoint, params) => {
    const query = new URLSearchParams(params);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`https://lrclib.net/api/${endpoint}?${query}`, {
        method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal
      });
      if (response.status === 404) return null;
      if (response.status === 429) {
        const delay = response.headers.get('Retry-After') || '60';
        retryLyricsAt = /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay) || Date.now() + 60000;
        throw new Error('Az LRCLIB átmenetileg korlátozza a kéréseket. Próbáld később.');
      }
      if (!response.ok) throw new Error(`Az LRCLIB HTTP ${response.status} hibát adott.`);
      return await response.json();
    } finally { clearTimeout(timeout); }
  };
  let result = await request('get', base);
  if (!result || typeof result !== 'object') {
    const candidates = await request('search', base);
    const normalize = value => String(value || '').normalize('NFKD').toLocaleLowerCase('en')
      .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
    const similarity = (a, b) => {
      if (!a || !b) return 0;
      const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i++) {
        let diagonal = previous[0]; previous[0] = i;
        for (let j = 1; j <= b.length; j++) {
          const above = previous[j];
          previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
          diagonal = above;
        }
      }
      return 1 - previous[b.length] / Math.max(a.length, b.length);
    };
    if (Array.isArray(candidates)) {
      const wantedTitle = normalize(title), wantedArtist = normalize(artist);
      const ranked = candidates.map(candidate => ({
        candidate,
        score: similarity(wantedTitle, normalize(candidate?.trackName)) * 0.65 + similarity(wantedArtist, normalize(candidate?.artistName)) * 0.35
      })).filter(item => item.score >= 0.88).sort((a, b) => b.score - a.score);
      if (ranked.length && (ranked.length === 1 || ranked[0].score - ranked[1].score >= 0.035)) result = ranked[0].candidate;
    }
  }
  if (!result || typeof result !== 'object') return null;
  if (typeof result.syncedLyrics === 'string' && result.syncedLyrics.trim()) {
    return { content: result.syncedLyrics.trim(), format: 'lrc', source: 'LRCLIB' };
  }
  if (typeof result.plainLyrics === 'string' && result.plainLyrics.trim()) {
    return { content: result.plainLyrics.trim(), format: 'txt', source: 'LRCLIB' };
  }
  return null;
}

async function openLyricsDialog() {
  const song = state.currentTrack;
  if (!song) { showToast('Előbb indíts el egy zeneszámot.', 'error'); return; }
  const request = ++lyricRequest;
  clearTimeout(followTimer);
  followAfter = 0;
  state.lyricsEntries = [];
  const dialog = $('#lyricsDialog');
  $('#lyricsTitle').textContent = song.title || 'Dalszöveg';
  $('#lyricsArtist').textContent = song.artist || 'Ismeretlen előadó';
  $('#lyricsStatus').textContent = 'Dalszöveg betöltése…';
  $('#lyricsContent').innerHTML = '<div class="empty-state">Keresés…</div>';
  $('#exportLyricsButton').disabled = true;
  if (!dialog.open) dialog.showModal();

  const local = await getOfflineAudio(song);
  if (request !== lyricRequest || state.currentTrack !== song) return;
  try {
    const saved = await idbGet(META_STORE, lyricsKey(song)).catch(() => null);
    const result = saved?.lyrics || (local?.lyricsContent
      ? { content: local.lyricsContent, format: local.lyricsFormat || 'txt', source: local.lyricsSource || 'Helyi mentés' }
      : await fetchLyricsForSong(song));
    if (request !== lyricRequest || state.currentTrack !== song) return;
    if (!result) {
      $('#lyricsStatus').textContent = 'Nincs mentett dalszöveg';
      $('#lyricsContent').innerHTML = '<div class="empty-state">Ehhez a zeneszámhoz még nincs korábban letöltött dalszöveg. A már lementett dalszövegek továbbra is offline is megjelennek.</div>';
      return;
    }
    renderLyricsContent(song, result.content, result.format, result.source);
    updateLyricsPosition(getCurrentTime());
  } catch (error) {
    if (request !== lyricRequest || state.currentTrack !== song) return;
    $('#lyricsStatus').textContent = 'A dalszöveg nem tölthető be';
    $('#lyricsContent').innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

$('#lyricsFile').addEventListener('change', async event => {
  const file = event.target.files[0], song = state.currentTrack;
  event.target.value = '';
  if (!file || !song) return;
  const format = file.name.split('.').pop().toLowerCase();
  try {
    if (!['lrc','txt','srt','vtt'].includes(format) || file.size > 1048576) throw new Error('Legfeljebb 1 MB-os LRC, TXT, SRT vagy VTT fájlt válassz.');
    const content = await file.text();
    if (state.currentTrack !== song) return;
    if (!parseMobileLyrics(content, format).length) throw new Error('Nincs olvasható sor a fájlban.');
    ++lyricRequest;
    await idbPut(META_STORE, { key: lyricsKey(song), lyrics: { content, format, source: 'Saját fájl' } });
    if (state.currentTrack === song) openLyricsDialog();
  } catch (error) { $('#lyricsStatus').textContent = error.message; }
});
$('#lyricsButton').addEventListener('click', openLyricsDialog);

// Android APK bridge: export large offline files in bounded chunks instead of
// creating a blob: download URL that Android WebView cannot reliably save.
async function saveBlobToAndroid(blob, filename, mimeType) {
  const bridge = window.SharedMusicNative;
  if (!bridge || typeof bridge.postMessage !== 'function') return false;
  const send = payload => bridge.postMessage(JSON.stringify(payload));
  try {
    send({ type: 'begin', filename, mimeType: mimeType || blob.type || 'application/octet-stream' });
    const chunkSize = 192 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      }
      send({ type: 'chunk', data: btoa(binary) });
    }
    send({ type: 'finish' });
    return true;
  } catch (error) {
    try { send({ type: 'cancel' }); } catch (_) {}
    console.warn('[SharedMusic] Android fájlmentés nem érhető el:', error);
    return false;
  }
}

$('#exportLyricsButton').addEventListener('click', async () => {
  if (!state.lyricsContent || !state.currentTrack || state.lyricsSongId !== String(state.currentTrack.id)) return;
  const safe = `${state.currentTrack.artist ? state.currentTrack.artist + ' - ' : ''}${state.currentTrack.title || 'SharedMusic'}`.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
  const extension = '.' + state.lyricsFormat;
  const file = new File([state.lyricsContent], `${safe}${extension}`, { type: 'text/plain;charset=utf-8' });
  if (await saveBlobToAndroid(file, file.name, file.type)) { showToast('Mentés folyamatban…'); return; }
  try {
    if (navigator.canShare?.({ files: [file] }) && navigator.share) {
      await navigator.share({ files: [file], title: `${state.currentTrack.title || 'SharedMusic'} – dalszöveg` });
      return;
    }
  } catch (error) { if (error?.name === 'AbortError') return; }
  const url = URL.createObjectURL(new Blob([state.lyricsContent], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = `${safe}${extension}`; link.rel = 'noopener';
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 15000);
  showToast('A dalszöveg exportálása elindult.');
});

// --- Hitelesítés ---
let signupMode = false;
$('#authModeToggle').addEventListener('click', () => {
  signupMode = !signupMode;
  $('#usernameField').classList.toggle('hidden', !signupMode);
  $('#authSubmit').textContent = signupMode ? 'Fiók létrehozása' : 'Bejelentkezés';
  $('#authModeToggle').textContent = signupMode ? 'Már van fiókod? Bejelentkezés' : 'Még nincs fiókod? Regisztráció';
  $('#authPassword').autocomplete = signupMode ? 'new-password' : 'current-password';
});
$('#authForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#authSubmit');
  button.disabled = true; button.textContent = 'Feldolgozás…';
  try {
    const email = $('#authEmail').value.trim();
    const password = $('#authPassword').value;
    if (signupMode) {
      const username = $('#authUsername').value.trim();
      if (!username) throw new Error('A felhasználónév megadása kötelező.');
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { username } } });
      if (error) throw error;
      if (!data.session) {
        showToast('A regisztráció elkészült. Erősítsd meg az e-mail-címedet, majd jelentkezz be.');
      } else {
        showToast('Sikeres regisztráció.');
        await startApp(data.session.user);
      }
    } else {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (!data.session?.user) throw new Error('A bejelentkezés sikerült, de nem érkezett felhasználói munkamenet.');
      await startApp(data.session.user);
    }
  } catch (error) { showToast(error.message || 'Nem sikerült a művelet.', 'error'); }
  finally { button.disabled = false; button.textContent = signupMode ? 'Fiók létrehozása' : 'Bejelentkezés'; }
});

$('#openOffline').addEventListener('click', async () => {
  const id = localStorage.getItem('sharedmusic.lastLibrary');
  if (state.user) return;
  if (!id) return showToast('Előbb jelentkezz be és tölts le zenéket erre a telefonra.');
  await startApp({ id }, true);
});
if (!cloudAvailable) {
  $('#authSubmit').textContent = 'Kapcsolódás újra';
  $('#authSubmit').type = 'button';
  $('#authSubmit').onclick = () => location.reload();
  $('#authModeToggle').classList.add('hidden');
}
if (window.SharedMusicNative?.postMessage) {
  $('#folderSettings').classList.remove('hidden');
  for (const type of ['chooseFolder','clearFolder']) {
    $('#' + type).addEventListener('click', () => window.SharedMusicNative.postMessage(JSON.stringify({ type })));
  }
}

async function startApp(user, localOnly = false) {
  if (state.user?.id === user.id && !$('#appShell').classList.contains('hidden')) return;
  state.localOnly = localOnly;
  state.offlineMode = localOnly || !navigator.onLine;
  state.user = user;
  state.downloadedKeys = new Set();
  $('#logoutButton').textContent = localOnly ? 'Vissza a bejelentkezéshez' : 'Kijelentkezés';
  for (const button of ['#changeAvatarButton','#autoAcceptToggle','#privateToggle','.nav-item[data-view="friendsView"]']) {
    $(button).disabled = localOnly;
  }
  if (!state.offlineMode) {
    const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
    sendNativePresenceSession(data?.session);
  }
  setAuthVisible(false);
  setOnline(!state.offlineMode, state.offlineMode ? 'Offline' : 'Online');
  const savedVolume = Number(localStorage.getItem('sharedmusic.volume') ?? 75);
  state.volume = Number.isFinite(savedVolume) ? Math.round(Math.max(0, Math.min(100, savedVolume))) : 75;
  state.repeatCurrent = localStorage.getItem('sharedmusic.repeat') === 'true';
  state.sortKey = localStorage.getItem('sharedmusic.sort') || 'title';
  state.sortDescending = localStorage.getItem('sharedmusic.sortDesc') === 'true';
  try {
    const savedFields = JSON.parse(localStorage.getItem('sharedmusic.fields') || JSON.stringify(DEFAULT_VISIBLE_FIELDS));
    const knownFields = ['title', 'artist', 'genre', 'album', 'duration', 'added'];
    // One-time migration: earlier mobile builds did not expose the title
    // checkbox. Keep the title visible after upgrading, without overriding a
    // later explicit choice made in this build.
    if (localStorage.getItem('sharedmusic.fieldsVersion') !== '2') {
      if (Array.isArray(savedFields) && !savedFields.includes('title')) savedFields.push('title');
      localStorage.setItem('sharedmusic.fieldsVersion', '2');
    }
    state.visibleFields = new Set((Array.isArray(savedFields) ? savedFields : DEFAULT_VISIBLE_FIELDS).filter(x => knownFields.includes(x)));
    if (!state.visibleFields.size) state.visibleFields = new Set(DEFAULT_VISIBLE_FIELDS);
  } catch (_) { state.visibleFields = new Set(DEFAULT_VISIBLE_FIELDS); }
  // Remove the obsolete per-device media-server setting from older APK versions.
  localStorage.removeItem('sharedmusic.mediaService');
  applyVolume();
  $('#volumeSlider').value = state.volume; $('#volumeValue').textContent = `${state.volume}%`;
  $('#sortSelect').value = state.sortKey; $('#sortDirection').textContent = state.sortDescending ? 'Z–A ↓' : 'A–Z ↑';
  $('#sortDirection').setAttribute('aria-label', state.sortDescending ? 'Csökkenő rendezés' : 'Növekvő rendezés');
  $('#repeatButton').classList.toggle('active', state.repeatCurrent); $('#repeatButton').setAttribute('aria-pressed', String(state.repeatCurrent));
  $$('[data-visible-field]').forEach(input => { input.checked = state.visibleFields.has(input.dataset.visibleField); });
  // A local-storage failure must not disable the online cloud app. It only
  // removes offline caching; the rest of the account remains usable.
  try { await openOfflineDb(); await navigator.storage?.persist?.().catch(() => false); }
  catch (error) { showToast(`A telefonos offline tárhely nem érhető el: ${error.message}`, 'error'); }
  if (state.offlineMode) {
    await showOfflineLibrary(user);
  } else try {
    await loadProfile();
    await loadOwnTracks();
    await refreshSocialData().catch(error => showToast('A közösségi adatok nem elérhetők: ' + error.message, 'error'));
    state.offlineMode = false;
    setOnline(true, 'Online');
  } catch (error) {
    state.offlineMode = true;
    await showOfflineLibrary(user);
    showToast(state.cachedOwnTracks ? 'Offline mód: a korábban gyorsítótárazott könyvtárad töltődött be.' : `Nem sikerült elérni a felhőt: ${error.message}`, 'error');
  }
  $('#offlineHint').classList.toggle('hidden', !state.offlineMode);
  await refreshDownloadedKeys();
  setView('libraryView');
  clearInterval(state.presenceTimer); clearInterval(state.requestTimer); clearInterval(state.sessionTimer);
  if (!state.offlineMode) {
    state.presenceTimer = setInterval(updatePresence, 4000);
    state.requestTimer = setInterval(refreshSocialDataQuietly, 2500);
    state.sessionTimer = setInterval(pollListening, 2500);
  }
  renderTracks();
}
async function showOfflineLibrary(user) {
  $('#friendLibraryActions').classList.add('hidden');
  $('#libraryTitle').textContent = 'Zenéim';
  $('#libraryEyebrow').textContent = 'OFFLINE ZENEKÖNYVTÁR';
  $('#libraryOwnerLabel').textContent = 'Saját könyvtár';
  const cached = state.localOnly ? null : await idbGet(META_STORE, 'profile:' + user.id).catch(() => null);
  state.profile = cached?.profile || { id: user.id, username: user.user_metadata?.username || user.email || 'Offline könyvtár' };
  renderProfile();
  setOnline(false, 'Offline');
  state.libraryOwner = null;
  state.tracks = await loadCachedOwnTracks();
  state.cachedOwnTracks = state.tracks.length > 0;
  $('#trackSearch').value = '';
  $('#librarySubtitle').textContent = 'A telefonra mentett zenéid.';
}
async function stopApp() {
  stopNativePresence();
  clearInterval(state.presenceTimer); clearInterval(state.requestTimer); clearInterval(state.sessionTimer); clearInterval(state.playerTimer);
  await stopPlayback(false);
  setFollowingLock(false);
  state.user = null; state.profile = null; state.libraryOwner = null; state.tracks = [];
  state.friends = []; state.incomingRequests = []; state.outgoingRequests = [];
  state.incomingListening = []; state.outgoingListening = []; state.discoverProfiles = [];
  state.listeningPromptQueue = []; state.favoriteIds.clear();
  $('#tracksList').replaceChildren(); $('#friendsPanel').replaceChildren();
  $('#authPassword').value = '';
  state.followRequestId = null; state.followingOwnerId = null; state.hostRequestId = null; state.knownIncomingFriends.clear(); state.knownIncomingListening.clear(); state.followAudioBlocked = false; state.audioPlaybackBlocked = false;
  state.hostSharing = false;
  setAuthVisible(true);
}
supabase.auth.onAuthStateChange((event, session) => {
  if (session?.user) setTimeout(() => sendNativePresenceSession(session), 0);
  if (session?.user && !state.user) setTimeout(() => startApp(session.user).catch(err => showToast(err.message, 'error')), 0);
  if (!session?.user && state.user && !state.localOnly) setTimeout(stopApp, 0);
});
// --- Profil és jelenlét ---
async function loadProfile() {
  const fallback = {
    id: state.user.id,
    username: state.user.user_metadata?.username || state.user.email || 'Felhasználó',
    avatar_url: state.user.user_metadata?.avatar_url || null,
    is_public: state.user.user_metadata?.is_public !== false,
    auto_accept_listening: !!state.user.user_metadata?.auto_accept_listening,
    last_seen_at: null
  };
  const { data, error } = await supabase.from('profiles')
    .select('id,username,avatar_url,is_public,auto_accept_listening,last_seen_at')
    .eq('id', state.user.id).maybeSingle();
  if (error) throw error;
  if (data) {
    // A PC-s kliens is ugyanebbe a profiles sorba menti a nevet,
    // a publikus/privát beállítást és az avatar_url-t.
    state.profile = { ...fallback, ...data };
  } else {
    // Ha régi accountnál még nincs profiles rekord, hozzuk létre
    // az auth metaadatokból; így a mobilon mentett beállítások is
    // ugyanahhoz az account sorhoz kerülnek.
    const { data: created, error: createError } = await supabase.from('profiles')
      .upsert(fallback, { onConflict: 'id' })
      .select('id,username,avatar_url,is_public,auto_accept_listening,last_seen_at')
      .maybeSingle();
    if (createError) throw createError;
    state.profile = { ...fallback, ...(created || {}) };
  }
  renderProfile();
  await idbPut(META_STORE, { key: `profile:${state.user.id}`, profile: state.profile }).catch(() => {});
}

// PC/browser bezárásakor a jelenlétet azonnal nullázzuk.
// A bezárási esemény alatt az async Supabase getSession() már gyakran
// megszakad, ezért az aktív session tokenjét előre eltároljuk a heartbeat során.
let exitPresenceSent = false;
let cachedPresenceToken = '';
supabase.auth.getSession().then(({ data }) => { cachedPresenceToken = data?.session?.access_token || ''; }).catch(() => {});
supabase.auth.onAuthStateChange((_event, session) => { cachedPresenceToken = session?.access_token || ''; });
function markPresenceOfflineOnExit() {
  if (exitPresenceSent || !state.user || !navigator.onLine || state.offlineMode || !cachedPresenceToken) return;
  exitPresenceSent = true;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(state.user.id)}`, {
      method: 'PATCH', keepalive: true,
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${cachedPresenceToken}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({ last_seen_at: null })
    }).catch(() => {});
  } catch (_) {}
}
window.addEventListener('pagehide', markPresenceOfflineOnExit);
window.addEventListener('beforeunload', markPresenceOfflineOnExit);

async function updatePresence() {
  if (!state.user || !navigator.onLine || state.offlineMode) return;
  try {
    const { data, error } = await supabase.from('profiles').update({ last_seen_at: new Date().toISOString() }).eq('id', state.user.id)
      .select('id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('A jelenléti állapot mentése nem sikerült.');
    setOnline(true, 'Online');
    if (state.hostRequestId) await heartbeatHostSession();
  } catch (_) {
    if (document.visibilityState === 'visible') setOnline(false, 'Nem elérhető');
  }
}
let lastForegroundPresenceRefresh = 0;
function refreshPresenceAfterForeground() {
  if (!state.user || !navigator.onLine || state.offlineMode) return;
  if (Date.now() - lastForegroundPresenceRefresh < 5000) return;
  lastForegroundPresenceRefresh = Date.now();
  updatePresence().then(() => refreshSocialDataQuietly()).catch(() => {});
}
window.addEventListener('sharedmusic-app-resumed', refreshPresenceAfterForeground);
window.addEventListener('focus', refreshPresenceAfterForeground);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshPresenceAfterForeground();
    promptNextListeningRequest();
  }
});

function renderProfile() {
  if (!state.profile) return;
  const name = state.profile.username || state.user?.email || 'Felhasználó';
  $('#profileName').textContent = name;
  $('#profileEmail').textContent = state.user?.email || '';
  $('#profileAvatar').innerHTML = state.profile.avatar_url ? `<img src="${escapeHtml(state.profile.avatar_url)}" alt="Profilkép">` : escapeHtml(name.charAt(0).toUpperCase());
  $('#profileShortcut').innerHTML = state.profile.avatar_url ? `<img src="${escapeHtml(state.profile.avatar_url)}" alt="${escapeHtml(name)} profilképe">` : `<span id="avatarInitial">${escapeHtml(name.charAt(0).toUpperCase())}</span>`;
  const avatarInitial = $('#avatarInitial');
  if (avatarInitial) avatarInitial.textContent = name.charAt(0).toUpperCase();
  $('#privateToggle').checked = state.profile.is_public === false;
  $('#autoAcceptToggle').checked = !!state.profile.auto_accept_listening;
  updateStorageSummary();
}
$('#privateToggle').addEventListener('change', async event => {
  if (state.offlineMode) { event.target.checked = !event.target.checked; showToast('Ehhez internetkapcsolat szükséges.', 'error'); return; }
  const nextIsPublic = !event.target.checked;
  try {
    const { data, error } = await supabase.from('profiles').update({ is_public: nextIsPublic }).eq('id', state.user.id)
      .select('id,is_public').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('A privát profil beállítása nem mentődött. Futtasd le a csomagban található Profile_beallitasok_migration.sql fájlt a Supabase SQL Editorban.');
    state.profile.is_public = data.is_public !== false;
    event.target.checked = state.profile.is_public === false;
    showToast('Privát profil beállítása mentve.');
    if (state.activeView === 'friendsView' && state.activeFriendsTab === 'discover') searchUsers($('#discoverInput')?.value.trim() || '');
    await refreshSocialData().catch(() => {});
  } catch (error) { event.target.checked = state.profile.is_public === false; showToast(error.message, 'error'); }
});
$('#autoAcceptToggle').addEventListener('change', async event => {
  if (state.offlineMode) { event.target.checked = !event.target.checked; showToast('Ehhez internetkapcsolat szükséges.', 'error'); return; }
  try {
    const { data, error } = await supabase.from('profiles').update({ auto_accept_listening: event.target.checked }).eq('id', state.user.id)
      .select('id,auto_accept_listening').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('A zenehallgatási beállítás nem mentődött. Futtasd le a csomagban található Profile_beallitasok_migration.sql fájlt a Supabase SQL Editorban.');
    state.profile.auto_accept_listening = !!data.auto_accept_listening;
    event.target.checked = state.profile.auto_accept_listening;
    showToast('Zenehallgatási beállítás mentve.');
  } catch (error) { event.target.checked = !!state.profile.auto_accept_listening; showToast(error.message, 'error'); }
});
$('#enableNotificationsButton')?.addEventListener('click', async () => {
  if (window.SharedMusicNative?.postMessage) { window.SharedMusicNative.postMessage(JSON.stringify({ type: 'notifications' })); return; }
  if (!('Notification' in window)) { showToast('Ez a böngésző nem támogatja az értesítéseket.', 'error'); return; }
  const permission = await Notification.requestPermission();
  showToast(permission === 'granted' ? 'Az értesítések engedélyezve.' : 'Az értesítések nem kaptak engedélyt.', permission === 'granted' ? 'ok' : 'error');
});
$('#logoutButton').addEventListener('click', async () => {
  if (state.localOnly) {
    await stopApp();
    state.localOnly = false;
    return;
  }
  try {
    if (state.followRequestId) await supabase.from('listening_requests').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('id', state.followRequestId).eq('requester_id', state.user.id);
    await supabase.from('listening_requests').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('owner_id', state.user.id).in('status', ['pending', 'accepted']);
    await supabase.from('listening_sessions').delete().eq('owner_id', state.user.id);
    await supabase.auth.signOut();
  } catch (error) { showToast(error.message, 'error'); }
});

// Profilkép: középre igazított négyzetes kivágás, nagyítással és telefonos érintéses mozgatással.
$('#changeAvatarButton').addEventListener('click', () => $('#avatarFile').click());
$('#avatarFile').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('Képformátumú fájlt válassz.', 'error'); return; }
  try {
    const image = await createImageBitmap(file);
    state.avatarImage = image; state.avatarZoom = 1; state.avatarOffsetX = 0; state.avatarOffsetY = 0;
    $('#avatarZoom').value = 1;
    if (state.avatarObjectUrl) URL.revokeObjectURL(state.avatarObjectUrl);
    state.avatarObjectUrl = URL.createObjectURL(file); $('#avatarCropImage').src = state.avatarObjectUrl;
    $('#avatarDialog').showModal();
    updateAvatarPreview();
  } catch (error) { showToast(`A képet nem sikerült megnyitni: ${error.message}`, 'error'); }
  event.target.value = '';
});
function avatarStoragePath(url, userId) {
  try {
    const parsed = new URL(url);
    const marker = '/storage/v1/object/public/avatars/';
    const index = parsed.pathname.indexOf(marker);
    if (index < 0) return null;
    const path = decodeURIComponent(parsed.pathname.slice(index + marker.length)).replace(/^\/+/, '');
    return path.startsWith(`${userId}/`) && !path.slice(String(userId).length + 1).includes('/') ? path : null;
  } catch (_) { return null; }
}
function updateAvatarPreview() {
  const img = $('#avatarCropImage');
  img.style.objectPosition = `${50 + state.avatarOffsetX * 50}% ${50 + state.avatarOffsetY * 50}%`;
  img.style.transform = `scale(${state.avatarZoom})`;
}
$('#avatarZoom').addEventListener('input', event => { state.avatarZoom = Number(event.target.value); updateAvatarPreview(); });
let avatarDrag = null;
$('#avatarCropImage').addEventListener('pointerdown', event => {
  avatarDrag = { x: event.clientX, y: event.clientY, ox: state.avatarOffsetX, oy: state.avatarOffsetY };
  $('#avatarCropImage').setPointerCapture?.(event.pointerId);
  event.preventDefault();
});
$('#avatarCropImage').addEventListener('pointermove', event => {
  if (!avatarDrag) return;
  const frame = $('#avatarCropImage').getBoundingClientRect();
  state.avatarOffsetX = Math.max(-1, Math.min(1, avatarDrag.ox + (event.clientX - avatarDrag.x) / Math.max(1, frame.width / 2)));
  state.avatarOffsetY = Math.max(-1, Math.min(1, avatarDrag.oy + (event.clientY - avatarDrag.y) / Math.max(1, frame.height / 2)));
  updateAvatarPreview();
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) $('#avatarCropImage').addEventListener(name, () => { avatarDrag = null; });
$('#avatarDialog').addEventListener('close', () => { if (state.avatarObjectUrl) URL.revokeObjectURL(state.avatarObjectUrl); state.avatarObjectUrl = null; if (state.avatarImage?.close) state.avatarImage.close(); state.avatarImage = null; });
$('#saveAvatarButton').addEventListener('click', async () => {
  if (!state.avatarImage || !state.user || state.offlineMode) { showToast('Profilkép feltöltéséhez internetkapcsolat szükséges.', 'error'); return; }
  const button = $('#saveAvatarButton'); button.disabled = true; button.textContent = 'Feltöltés…';
  try {
    const image = state.avatarImage;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
    const ctx = canvas.getContext('2d');
    const side = Math.min(image.width, image.height) / state.avatarZoom;
    const cx = image.width / 2 + state.avatarOffsetX * (image.width - side) / 2;
    const cy = image.height / 2 + state.avatarOffsetY * (image.height - side) / 2;
    const sx = Math.max(0, Math.min(image.width - side, cx - side / 2));
    const sy = Math.max(0, Math.min(image.height - side, cy - side / 2));
    ctx.drawImage(image, sx, sy, side, side, 0, 0, 512, 512);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) throw new Error('A képet nem sikerült előkészíteni.');
    const objectPath = `${state.user.id}/avatar.jpg`;
    const oldAvatarUrl = state.profile.avatar_url || '';
    const oldAvatarPath = avatarStoragePath(oldAvatarUrl, state.user.id);
    const { error: uploadError } = await supabase.storage.from('avatars').upload(objectPath, blob, { contentType: 'image/jpeg', upsert: true });
    if (uploadError) throw uploadError;
    const { data } = supabase.storage.from('avatars').getPublicUrl(objectPath);
    const url = `${data.publicUrl}?v=${Date.now()}`;
    const { error: updateError } = await supabase.from('profiles').update({ avatar_url: url }).eq('id', state.user.id);
    if (updateError) throw updateError;
    state.profile.avatar_url = url;
    if (oldAvatarPath && oldAvatarPath !== objectPath) {
      const { error: deleteOldError } = await supabase.storage.from('avatars').remove([oldAvatarPath]);
      if (deleteOldError) showToast('Az új profilkép mentve, de a régi fájl törlése nem sikerült.', 'error');
    }
    await idbPut(META_STORE, { key: `profile:${state.user.id}`, profile: state.profile }).catch(() => {});
    renderProfile(); $('#avatarDialog').close(); showToast('A profilképed frissült.');
  } catch (error) { showToast(`Profilkép-feltöltési hiba: ${error.message}`, 'error'); }
  finally { button.disabled = false; button.textContent = 'Profilkép mentése'; }
});

// --- Zenekönyvtár és keresés ---
async function loadOwnTracks() {
  state.libraryOwner = null;
  $('#libraryEyebrow').textContent = 'SAJÁT ZENEKÖNYVTÁR';
  $('#libraryTitle').textContent = 'Zenéim';
  $('#librarySubtitle').textContent = 'A felhőben tárolt zenéid egy helyen.';
  $('#libraryOwnerLabel').textContent = 'Saját könyvtár';
  $('#friendLibraryActions').classList.add('hidden');
  if (!navigator.onLine) {
    state.tracks = await loadCachedOwnTracks(); state.cachedOwnTracks = true;
    await refreshDownloadedKeys(); renderTracks(); return;
  }
  await loadTracks(state.user.id);
  state.cachedOwnTracks = false;
}
function canonicalLink(value) {
  const url = String(value || '').trim();
  const id = youtubeId(url);
  return id ? 'youtube:' + id : url.replace(/\/+$/, '');
}

async function readLibrary(ownerId, fields = 'id,user_id,url,title,artist,genre,album,duration_seconds,created_at') {
  const rows = [];
  const pageSize = 500;
  while (true) {
    const { data, error } = await supabase.from('tracks').select(fields)
      .eq('user_id', ownerId).order('created_at').order('id').range(rows.length, rows.length + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

function checkLink(rows, url, exceptId) {
  const key = canonicalLink(url);
  if (rows.some(row => row.id !== exceptId && canonicalLink(row.url) === key)) {
    throw new Error('Ez a link már szerepel a könyvtáradban.');
  }
}

async function loadTracks(ownerId) {
  $('#tracksList').innerHTML = '<div class="empty-state">Zenék betöltése…</div>';
  const rows = await readLibrary(ownerId);
  if (selectedOwnerId() !== ownerId) return;
  state.tracks = rows;
  if (String(ownerId) === String(state.user.id)) await cacheOwnTracks(state.tracks).catch(() => {});
  renderTracks();
}
const huOrder = new Intl.Collator('hu', { sensitivity: 'base' });
function sortedTracks() {
  const sortField = state.sortKey === 'added' ? 'created_at' : state.sortKey === 'duration' ? 'duration_seconds' : state.sortKey;
  return state.tracks.slice().sort((a, b) => {
    let av = a[sortField], bv = b[sortField];
    if (state.sortKey === 'duration') { av = Number(av || 0); bv = Number(bv || 0); return (av - bv) * (state.sortDescending ? -1 : 1); }
    if (state.sortKey === 'added') { av = Date.parse(av || 0) || 0; bv = Date.parse(bv || 0) || 0; return (av - bv) * (state.sortDescending ? -1 : 1); }
    return huOrder.compare(av || '', bv || '') * (state.sortDescending ? -1 : 1);
  });
}
function getVisibleTracks() {
  const term = $('#trackSearch').value.trim().toLocaleLowerCase('hu');
  const own = isOwnLibrary();
  return sortedTracks().filter(song => {
    if (state.offlineMode && own && !state.downloadedKeys.has(String(song.id))) return false;
    if (!term) return true;
    const searchable = [];
    if (state.visibleFields.has('title')) searchable.push(song.title);
    if (state.visibleFields.has('artist')) searchable.push(song.artist);
    if (state.visibleFields.has('genre')) searchable.push(song.genre);
    if (state.visibleFields.has('album')) searchable.push(song.album);
    if (state.visibleFields.has('duration')) searchable.push(formatTime(song.duration_seconds));
    if (state.visibleFields.has('added')) searchable.push(formatAdded(song.created_at));
    return searchable.some(field => String(field || '').toLocaleLowerCase('hu').includes(term));
  });
}
function renderTracks() {
  if (!state.user) return;
  const own = isOwnLibrary();
  const filtered = getVisibleTracks();
  $('#trackCount').textContent = `${filtered.length} zeneszám`;
  $('#addSongButton').classList.toggle('hidden', !own || state.offlineMode || !!state.followingOwnerId);
  if (!filtered.length) {
    const hasSearch = $('#trackSearch').value.trim().length > 0;
    const message = hasSearch ? 'Nincs találat a keresésre.' : state.offlineMode ? 'Offline módban csak a korábban letöltött zenék játszhatók le.' : 'Még nincs zeneszám ebben a könyvtárban.';
    $('#tracksList').innerHTML = `<div class="empty-state">${escapeHtml(message)}${own && !state.offlineMode ? '<br>Nyomd meg a Hozzáadás gombot egy zene felvételéhez.' : ''}</div>`;
    return;
  }
  $('#tracksList').innerHTML = filtered.map(song => {
    const meta = [];
    if (state.visibleFields.has('artist') && song.artist) meta.push(song.artist);
    if (state.visibleFields.has('album') && song.album) meta.push(song.album);
    if (state.visibleFields.has('genre') && song.genre) meta.push(song.genre);
    const extra = [];
    if (state.visibleFields.has('duration') && song.duration_seconds) extra.push(formatTime(song.duration_seconds));
    if (state.visibleFields.has('added') && song.created_at) extra.push(formatAdded(song.created_at));
    const downloaded = state.downloadedKeys.has(String(song.id));
    const canEditCloudTrack = own && !state.offlineMode && !state.followingOwnerId;
    const canManageLocalCopy = own && !state.followingOwnerId && (canEditCloudTrack || downloaded);
    const actionButtons = canManageLocalCopy ? `<div class="track-actions">${downloaded || !youtubeId(song.url) || window.SharedMusicNative?.postMessage ? `<button class="icon-button offline-action ${downloaded ? 'is-downloaded' : ''}" data-download-track="${escapeHtml(song.id)}" aria-label="${downloaded ? 'Offline fájl törlése' : 'Letöltés offline használatra'}" title="${downloaded ? 'Letöltve · törlés' : 'Letöltés'}">${downloaded ? '✓' : '⬇'}</button>` : ''}${downloaded ? `<button class="icon-button" data-export-track="${escapeHtml(song.id)}" aria-label="Letöltött fájl exportálása" title="Mentés a telefon fájljai közé">↧</button>` : ''}${canEditCloudTrack ? `<button class="icon-button" data-edit-track="${escapeHtml(song.id)}" aria-label="Szerkesztés">✎</button><button class="icon-button" data-delete-track="${escapeHtml(song.id)}" aria-label="Törlés">⋯</button>` : ''}</div>` : (!own && state.libraryOwner && !state.offlineMode) ? `<div class="track-actions"><button class="icon-button" data-copy-track="${escapeHtml(song.id)}" title="Másolás a saját könyvtáramba" aria-label="Másolás a saját könyvtáramba">＋</button></div>` : downloaded && own ? '<span class="downloaded-label">Offline ✓</span>' : '';
    return `<article class="track-card" data-track-card="${escapeHtml(song.id)}">
      <button class="track-play" data-play-track="${escapeHtml(song.id)}" aria-label="Lejátszás">▶</button>
      <div class="track-info" data-play-track="${escapeHtml(song.id)}"><strong>${escapeHtml(state.visibleFields.has('title') ? (song.title || 'Névtelen zeneszám') : 'Zeneszám')}</strong><span>${escapeHtml(meta.join(' · ') || (song.artist || 'Ismeretlen előadó'))}</span><div class="track-meta">${escapeHtml(extra.join(' · ') || (downloaded ? 'Offline elérhető' : 'SharedMusic'))}</div></div>
      ${actionButtons}
    </article>`;
  }).join('');
}
let searchFrame;
$('#trackSearch').addEventListener('input', () => {
  cancelAnimationFrame(searchFrame);
  searchFrame = requestAnimationFrame(renderTracks);
});
$('#sortSelect').addEventListener('change', event => { state.sortKey = event.target.value; localStorage.setItem('sharedmusic.sort', state.sortKey); renderTracks(); publishHostSession(); });
$('#sortDirection').addEventListener('click', () => { state.sortDescending = !state.sortDescending; localStorage.setItem('sharedmusic.sortDesc', String(state.sortDescending)); $('#sortDirection').textContent = state.sortDescending ? 'Z–A ↓' : 'A–Z ↑'; renderTracks(); publishHostSession(); });
$$('[data-visible-field]').forEach(input => input.addEventListener('change', () => {
  state.visibleFields = new Set($$('[data-visible-field]').filter(x => x.checked).map(x => x.dataset.visibleField));
  if (!state.visibleFields.size) { input.checked = true; state.visibleFields.add(input.dataset.visibleField); }
  localStorage.setItem('sharedmusic.fields', JSON.stringify([...state.visibleFields])); localStorage.setItem('sharedmusic.fieldsVersion', '2'); renderTracks();
}));
$('#tracksList').addEventListener('click', async event => {
  const playEl = event.target.closest('[data-play-track]');
  const editEl = event.target.closest('[data-edit-track]');
  const deleteEl = event.target.closest('[data-delete-track]');
  const downloadEl = event.target.closest('[data-download-track]');
  const exportEl = event.target.closest('[data-export-track]');
  const copyEl = event.target.closest('[data-copy-track]');
  if (copyEl) {
    const song = state.tracks.find(s => String(s.id) === String(copyEl.dataset.copyTrack));
    if (song) await copyFriendTrackToLibrary(song);
  } else if (exportEl) {
    const song = state.tracks.find(s => String(s.id) === String(exportEl.dataset.exportTrack));
    if (song) await exportOfflineTrack(song);
  } else if (downloadEl) {
    const song = state.tracks.find(s => String(s.id) === String(downloadEl.dataset.downloadTrack));
    if (song) state.downloadedKeys.has(String(song.id)) ? removeOfflineTrack(song) : downloadTrack(song);
  } else if (playEl) {
    const id = playEl.dataset.playTrack;
    const song = state.tracks.find(s => String(s.id) === String(id));
    if (song) await playTrack(song, state.tracks.findIndex(s => String(s.id) === String(id)));
  } else if (editEl) {
    const song = state.tracks.find(s => String(s.id) === String(editEl.dataset.editTrack));
    if (song) openSongDialog(song);
  } else if (deleteEl) {
    const song = state.tracks.find(s => String(s.id) === String(deleteEl.dataset.deleteTrack));
    if (song && await confirmAction('Zeneszám törlése', `Biztosan törlöd ezt a zenét: „${song.title}”?`)) deleteTrack(song);
  }
});
$('#addSongButton').addEventListener('click', () => openSongDialog());
$('#backToOwnLibrary').addEventListener('click', async () => {
  try { await loadOwnTracks(); $('#trackSearch').value = ''; state.downloadedOnly = false; renderTracks(); }
  catch (error) { showToast(error.message, 'error'); }
});
function openSongDialog(song = null) {
  if (!isOwnLibrary() || state.offlineMode) return;
  state.editingTrackId = song?.id || null;
  $('#songDialogTitle').textContent = song ? 'Zeneszám szerkesztése' : 'Új zeneszám';
  $('#saveSongButton').textContent = song ? 'Mentés' : 'Hozzáadás';
  $('#songUrl').value = song?.url || ''; $('#songTitle').value = song?.title || '';
  $('#songArtist').value = song?.artist || ''; $('#songGenre').value = song?.genre || ''; $('#songAlbum').value = song?.album || '';
  $('#songDialog').showModal();
}
$('#songForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#saveSongButton'); button.disabled = true;
  const payload = { url: $('#songUrl').value.trim(), title: $('#songTitle').value.trim(), artist: $('#songArtist').value.trim() || null, genre: $('#songGenre').value.trim() || null, album: $('#songAlbum').value.trim() || null };
  if (!/^https?:\/\//i.test(payload.url)) { showToast('Adj meg érvényes http vagy https linket.', 'error'); button.disabled = false; return; }
  try {
    const editingId = state.editingTrackId;
    checkLink(state.tracks, payload.url, editingId);
    let savedTrack = null;
    if (editingId) {
      const previous = state.tracks.find(s => String(s.id) === String(editingId));
      const changedUrl = previous?.url !== payload.url;
      const { data, error } = await supabase.from('tracks').update({ ...payload, ...(changedUrl ? { duration_seconds: null } : {}) })
        .eq('id', editingId).eq('user_id', state.user.id)
        .select('id,user_id,url,title,artist,genre,album,duration_seconds,created_at').maybeSingle();
      if (error) throw error;
      savedTrack = data;
      if (changedUrl) await removeOfflineById(editingId);
    } else {
      const { data, error } = await supabase.from('tracks').insert({ ...payload, user_id: state.user.id, duration_seconds: null })
        .select('id,user_id,url,title,artist,genre,album,duration_seconds,created_at').single();
      if (error) throw error;
      savedTrack = data;
    }
    $('#songDialog').close(); await loadTracks(state.user.id);
    const currentSaved = state.tracks.find(row => String(row.id) === String(savedTrack?.id)) || savedTrack;
    if (currentSaved?.id && !currentSaved.duration_seconds) detectTrackDuration(currentSaved);
    showToast(editingId ? 'Zeneszám frissítve.' : 'Zeneszám hozzáadva.');
  } catch (error) { showToast(error.message || 'A mentés nem sikerült.', 'error'); }
  finally { button.disabled = false; }
});
async function detectTrackDuration(song) {
  if (!song?.id || song.duration_seconds || String(song.user_id) !== String(state.user?.id) || !navigator.onLine) return;
  if (youtubeId(song.url || '')) return;
  try {
    const duration = await new Promise(resolve => {
      const probe = new Audio(); probe.preload = 'metadata';
      let settled = false;
      const finish = value => {
        if (settled) return; settled = true;
        clearTimeout(timer); probe.removeAttribute('src'); probe.load(); resolve(Number(value) || 0);
      };
      const timer = setTimeout(() => finish(0), 9000);
      probe.addEventListener('loadedmetadata', () => finish(probe.duration), { once: true });
      probe.addEventListener('error', () => finish(0), { once: true });
      probe.src = song.url; probe.load();
    });
    if (duration > 0) await saveDetectedDuration(song, duration);
  } catch (_) { /* A hiányzó hossz nem akadályozza a zeneszám mentését vagy lejátszását. */ }
}

async function copyFriendTrackToLibrary(song) {
  if (!state.user || !state.libraryOwner || isOwnLibrary() || state.offlineMode) return;
  if (!state.friends.some(p => String(p.id) === String(state.libraryOwner.id))) {
    showToast('Csak kölcsönös ismerős könyvtárából másolhatsz.', 'error'); return;
  }
  if (!await confirmAction('Zeneszám másolása', `Hozzáadod a saját könyvtáradhoz: „${song.title || 'Névtelen zeneszám'}”?`)) return;
  try {
    checkLink(await readLibrary(state.user.id, 'id,url'), song.url);
    const { error } = await supabase.from('tracks').insert({
      user_id: state.user.id, url: song.url, title: song.title || 'Névtelen zeneszám',
      artist: song.artist || null, genre: song.genre || null, album: song.album || null,
      duration_seconds: song.duration_seconds ?? null,
      ...(song.created_at ? { created_at: song.created_at } : {})
    });
    if (error) throw error;
    await loadOwnTracks();
    showToast('A zeneszám a saját könyvtáradba másolva.');
  } catch (error) { showToast(error.message || 'A másolás nem sikerült.', 'error'); }
}

async function deleteTrack(song) {
  try {
    const { error } = await supabase.from('tracks').delete().eq('id', song.id).eq('user_id', state.user.id);
    if (error) throw error;
    await removeOfflineById(song.id);
    if (String(state.currentTrack?.id) === String(song.id)) await stopPlayback();
    await loadTracks(state.user.id); await refreshDownloadedKeys(); showToast('Zeneszám törölve.');
  } catch (error) { showToast(error.message, 'error'); }
}

// --- Offline letöltések ---
const pendingDownloads = new Set();
async function downloadTrack(song) {
  if (!isOwnLibrary() || state.followingOwnerId || state.offlineMode) return;
  if (!navigator.onLine) { showToast('Letöltéshez internetkapcsolat szükséges.', 'error'); return; }
  const ownerId = state.user.id;
  const key = trackKey(ownerId, song.id);
  if (pendingDownloads.has(key) || state.downloadedKeys.has(String(song.id))) return;
  pendingDownloads.add(key);
  const button = $(`[data-download-track="${CSS.escape(String(song.id))}"]`);
  if (button) { button.disabled = true; button.textContent = '…'; }
  showToast('A zeneszám letöltése elindult.');
  try {
    let blob, filename = '';
    const isYoutube = !!youtubeId(song.url);
    const url = isYoutube ? (await resolveYoutubeWithAndroid(song.url, 0, true, true)).proxyUrl : song.url;
    if (!url) throw new Error('Nem érhető el menthető, különálló hangsáv.');
    const response = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-store' });
    if (response.status !== 200 || /^(text\/|application\/json)/i.test(response.headers.get('content-type') || '')) {
      throw new Error('A forrás nem adott teljes hangfájlt (HTTP ' + response.status + ').');
    }
    const length = Number(response.headers.get('content-length'));
    if (length && response.body && typeof TransformStream !== 'undefined') {
      let received = 0, last = -1;
      const progress = new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          const percent = Math.min(99, Math.floor(100 * received / length));
          if (button && last !== percent) button.textContent = percent + '%';
          last = percent;
          controller.enqueue(chunk);
        }
      });
      blob = await new Response(response.body.pipeThrough(progress), { headers: response.headers }).blob();
    } else blob = await response.blob();
    if (!blob.size || (length && !response.headers.get('content-encoding') && length !== blob.size)) throw new Error('Hiányos hangfájl.');
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    if (estimate?.quota && estimate.quota - (estimate.usage || 0) < blob.size + 20 * 1024 * 1024) {
      throw new Error('Kevés a szabad telefonos tárhely. Törölj néhány régi letöltést, majd próbáld újra.');
    }
    // PC-s megfelelője: a dalszöveget is lekérjük és ugyanahhoz a helyi letöltéshez mentjük.
    // Ha nincs LRCLIB-találat vagy a dalszöveg-szolgáltatás átmenetileg hibázik,
    // a hangfájl letöltése ettől még sikeres marad.
    if (state.user?.id !== ownerId) return;
    let lyrics = null;
    try { lyrics = await fetchLyricsForSong(song); }
    catch (lyricsError) { console.warn('[SharedMusic] Dalszöveg nem tölthető le:', lyricsError); }
    if (state.user?.id !== ownerId) return;
    const record = { key, userId: state.user.id, trackId: String(song.id), title: song.title, artist: song.artist || '', url: song.url, blob, size: blob.size, type: blob.type || 'audio/mpeg', filename, downloadedAt: new Date().toISOString(), lyricsContent: lyrics?.content || '', lyricsFormat: lyrics?.format || '', lyricsSource: lyrics?.source || (lyrics ? 'LRCLIB' : '') };
    await idbPut(AUDIO_STORE, record);
    if (state.user?.id !== ownerId) return;
    state.downloadedKeys.add(String(song.id)); await updateStorageSummary(); renderTracks();
    showToast('A zeneszám elérhető offline.');
  } catch (error) {
    const message = /failed to fetch|networkerror|cors/i.test(error.message) ? 'A zenei tárhely nem engedélyezi a böngészős letöltést (CORS). A közvetlen linket le tudja játszani a telefon, de offline tároláshoz olyan forrás kell, amely engedélyezi a fájl lekérését.' : error.message;
    showToast(message, 'error');
  } finally { pendingDownloads.delete(key); if (button) { button.disabled = false; button.textContent = state.downloadedKeys.has(String(song.id)) ? '✓' : '⬇'; } }
}

async function exportOfflineTrack(song) {
  const record = await getOfflineAudio(song);
  if (!record?.blob) { showToast('A helyi letöltött fájl nem található.', 'error'); return; }
  const safe = `${song.artist ? song.artist + ' - ' : ''}${song.title || 'SharedMusic'}`.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
  const fromHeader = record.filename?.match(/filename\*?=(?:UTF-8''|\")?([^\";]+)/i)?.[1];
  const decodedHeader = fromHeader ? decodeURIComponent(fromHeader.replace(/^\"|\"$/g, '')) : '';
  const extension = record.blob.type?.includes('ogg') ? '.ogg' : record.blob.type?.includes('mp4') ? '.m4a' : record.blob.type?.includes('webm') ? '.webm' : record.blob.type?.includes('wav') ? '.wav' : '.mp3';
  const filename = decodedHeader || `${safe || 'SharedMusic'}${extension}`;
  const file = new File([record.blob], filename, { type: record.blob.type || 'audio/mpeg' });
  if (await saveBlobToAndroid(file, filename, file.type)) { showToast('Mentés folyamatban…'); return; }
  try {
    if (navigator.canShare?.({ files: [file] }) && navigator.share) {
      await navigator.share({ files: [file], title: song.title || 'SharedMusic' });
      return;
    }
  } catch (error) {
    if (error?.name === 'AbortError') return;
  }
  const url = URL.createObjectURL(record.blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  showToast('A letöltött fájl exportálása elindult.');
}

async function removeOfflineById(trackId) {
  if (!state.user) return;
  await idbDelete(AUDIO_STORE, trackKey(state.user.id, trackId)).catch(() => {});
  state.downloadedKeys.delete(String(trackId));
}
async function removeOfflineTrack(song) {
  if (!await confirmAction('Offline fájl törlése', `Törlöd a letöltött példányt: „${song.title}”? A felhőkönyvtárban lévő zeneszám megmarad.`)) return;
  try {
    if (String(state.currentTrack?.id) === String(song.id) && state.currentObjectUrl) await stopPlayback();
    await removeOfflineById(song.id); await refreshDownloadedKeys(); renderTracks();
    showToast('A telefonos offline példány törölve.');
  } catch (error) { showToast(error.message, 'error'); }
}

// --- Ismerősök, kérelmek, profilok és kedvencek ---
async function refreshSocialData() {
  if (!state.user || !navigator.onLine || state.offlineMode || state.socialBusy) return;
  state.socialBusy = true;
  const account = state.user;
  try {
    const [friendRows, incoming, outgoing, listeningIn, listeningOut, favoriteRows] = await Promise.all([
      supabase.from('friendships').select('friend_id').eq('user_id', state.user.id),
      supabase.from('friend_requests').select('id,from_user,to_user,status,created_at').eq('to_user', state.user.id).eq('status', 'pending').order('created_at'),
      supabase.from('friend_requests').select('id,from_user,to_user,status,created_at').eq('from_user', state.user.id).eq('status', 'pending').order('created_at'),
      supabase.from('listening_requests').select('id,requester_id,owner_id,status,created_at,updated_at').eq('owner_id', state.user.id).in('status', ['pending', 'accepted']).order('created_at'),
      supabase.from('listening_requests').select('id,requester_id,owner_id,status,created_at,updated_at').eq('requester_id', state.user.id).in('status', ['pending', 'accepted']).order('created_at'),
      supabase.from('profile_favorites').select('favorite_user_id').eq('user_id', state.user.id)
    ]);
    for (const result of [friendRows, incoming, outgoing, listeningIn, listeningOut, favoriteRows]) if (result.error) throw result.error;
    const ids = (friendRows.data || []).map(row => row.friend_id);
    const friends = ids.length ? await supabase.from('profiles').select('id,username,avatar_url,last_seen_at,is_public,auto_accept_listening').in('id', ids) : { data: [], error: null };
    if (account !== state.user || state.offlineMode) return;
    if (friends.error) throw friends.error;
    state.friends = friends.data || [];
    state.incomingRequests = incoming.data || []; state.outgoingRequests = outgoing.data || [];
    state.incomingListening = listeningIn.data || []; state.outgoingListening = listeningOut.data || [];
    state.favoriteIds = new Set((favoriteRows.data || []).map(row => String(row.favorite_user_id)));
    notifyIncomingRequests(state.incomingRequests, state.incomingListening);
    const acceptedHost = state.incomingListening.find(request => request.status === 'accepted');
    const previousHostRequestId = state.hostRequestId;
    setHostRequest(acceptedHost?.id);
    if (acceptedHost) {
      const extraPending = state.incomingListening.filter(request => request.status === 'pending' && request.id !== acceptedHost.id);
      for (const request of extraPending) {
        const { error } = await supabase.from('listening_requests').update({ status: 'declined', updated_at: new Date().toISOString() }).eq('id', request.id).eq('owner_id', state.user.id);
        if (error) throw error;
        request.status = 'declined';
      }
    }
    updateRequestBadges();
    if (state.hostRequestId && state.hostRequestId !== previousHostRequestId && state.currentTrack) await publishHostSession();
    if (state.activeView === 'friendsView' && ['friends', 'requests'].includes(state.activeFriendsTab)) renderFriendsTab(state.activeFriendsTab);
  } finally { state.socialBusy = false; }
}

function notifyIncomingRequests(friendRequests, listeningRequests) {
  const friendNow = new Set(friendRequests.map(r => String(r.id)));
  const listenNow = new Set(listeningRequests.filter(r => r.status === 'pending').map(r => String(r.id)));
  const newFriend = [...friendNow].filter(id => !state.knownIncomingFriends.has(id));
  const newListen = [...listenNow].filter(id => !state.knownIncomingListening.has(id));
  // The initial load should still signal pending requests, matching the desktop prompt.
  state.knownIncomingFriends = friendNow; state.knownIncomingListening = listenNow;
  if (newFriend.length) showToast(newFriend.length === 1 ? 'Új ismerős-kérelmed érkezett.' : `${newFriend.length} új ismerős-kérelmed érkezett.`);
  if (newListen.length) {
    showToast(newListen.length === 1 ? 'Közös zenehallgatási kérelem érkezett.' : `${newListen.length} új zenehallgatási kérelem érkezett.`);
    for (const id of newListen) if (!state.listeningPromptQueue.includes(id)) state.listeningPromptQueue.push(id);
    promptNextListeningRequest();
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      if (newFriend.length) new Notification('SharedMusic', { body: 'Új ismerős-kérelmed érkezett.', icon: './icons/icon-192.png', tag: 'sharedmusic-friend-request' });
      if (newListen.length) new Notification('SharedMusic', { body: 'Közös zenehallgatási kérelem érkezett.', icon: './icons/icon-192.png', tag: 'sharedmusic-listening-request' });
    } catch (_) { /* Egyes iOS-verziók csak telepített PWA-ban engedik a rendszerértesítést. */ }
  }
}

async function promptNextListeningRequest() {
  if (state.listeningPromptBusy || document.visibilityState !== 'visible' || !state.user || $('#confirmDialog')?.open) return;
  const requestId = state.listeningPromptQueue.shift();
  if (!requestId) return;
  const request = state.incomingListening.find(item => String(item.id) === String(requestId) && item.status === 'pending');
  if (!request) {
    setTimeout(promptNextListeningRequest, 0);
    return;
  }
  state.listeningPromptBusy = true;
  try {
    if (state.profile?.auto_accept_listening) {
      await acceptListeningRequest(requestId);
    } else {
      const person = state.friends.find(item => String(item.id) === String(request.requester_id)) || await getProfile(request.requester_id);
      const username = person?.username || 'Egy ismerősöd';
      const allow = await confirmAction('Közös zenehallgatási kérelem', `${username} szeretne csatlakozni a zenehallgatásodhoz. Engedélyezed a csatlakozást?`, 'Engedélyezés', 'primary', 'Elutasítás');
      if (allow) await acceptListeningRequest(requestId);
      else await declineListeningRequest(requestId);
    }
  } catch (error) {
    showToast(error.message || 'A zenehallgatási kérelem feldolgozása nem sikerült.', 'error');
  } finally {
    state.listeningPromptBusy = false;
    if (state.listeningPromptQueue.length) setTimeout(promptNextListeningRequest, 150);
  }
}

async function refreshSocialDataQuietly() {
  // Check for new requests in every view, but never rebuild the Discover/Users search results.
  if (!state.user || !navigator.onLine || state.offlineMode) return;
  if (document.hidden && !state.hostRequestId && !state.followRequestId && Date.now() - (state.lastSocialCheck || 0) < 10000) return;
  state.lastSocialCheck = Date.now();
  try { await refreshSocialData(); }
  catch (_) { if (!navigator.onLine && document.visibilityState === 'visible') setOnline(false, 'Offline'); }
}
function updateRequestBadges() {
  const count = state.incomingRequests.length + state.incomingListening.filter(r => r.status === 'pending').length;
  $('#requestBadge').textContent = count; $('#requestBadge').classList.toggle('hidden', count === 0);
  $('#navRequestBadge').classList.toggle('hidden', count === 0);
}
function friendsTab(tab) {
  state.activeFriendsTab = tab;
  $$('.segment').forEach(el => el.classList.toggle('active', el.dataset.friendsTab === tab));
  renderFriendsTab(tab);
  if (['friends', 'requests'].includes(tab)) refreshSocialData().catch(() => {});
}
$$('.segment').forEach(button => button.addEventListener('click', () => friendsTab(button.dataset.friendsTab)));
async function renderFriendsTab(tab) {
  if (!state.user) return;
  const panel = $('#friendsPanel');
  const renderGeneration = (state.friendsRenderGeneration = (state.friendsRenderGeneration || 0) + 1);
  const replaceFriendsPanel = html => {
    if (renderGeneration !== state.friendsRenderGeneration) return;
    const scroller = $('.content-area');
    const keepScroll = state.activeView === 'friendsView' && ['friends', 'requests'].includes(tab);
    const scrollTop = keepScroll && scroller ? scroller.scrollTop : 0;
    const pageScrollTop = keepScroll ? window.scrollY : 0;
    panel.innerHTML = html;
    if (keepScroll) requestAnimationFrame(() => requestAnimationFrame(() => {
      if (renderGeneration !== state.friendsRenderGeneration || state.activeView !== 'friendsView') return;
      if (scroller) scroller.scrollTop = scrollTop;
      if (window.scrollY !== pageScrollTop) window.scrollTo({ top: pageScrollTop, behavior: 'auto' });
    }));
  };
  // Do not replace active search inputs during background refreshes. On mobile,
  // replacing a focused input can close the virtual keyboard and lose the caret.
  if (panel.contains(document.activeElement) && ['friendFilter', 'discoverInput'].includes(document.activeElement.id)) return;
  if (state.offlineMode) { replaceFriendsPanel('<div class="empty-state">Az ismerősök és kérelmek megtekintéséhez internetkapcsolat szükséges.</div>'); return; }
  if (tab === 'friends') {
    const filterValue = $('#friendFilter')?.value || '';
    // A privát profilú személy a kapcsolatok között nem jelenik meg; a Felhasználók fülön továbbra is látható, és ott az Ismerős jelzés mutatja a kapcsolatot.
    const sorted = state.friends.filter(friend => friend.is_public !== false).sort((a, b) => {
      const af = state.favoriteIds.has(String(a.id)), bf = state.favoriteIds.has(String(b.id));
      return Number(bf) - Number(af) || String(a.username || '').localeCompare(String(b.username || ''), 'hu');
    });
    const cards = sorted.map(friend => {
      const favorite = state.favoriteIds.has(String(friend.id));
      return personCard(friend, `<button class="mini-button favorite-button ${favorite ? 'selected' : ''}" data-favorite="${escapeHtml(friend.id)}" aria-label="${favorite ? 'Eltávolítás a kedvencekből' : 'Kedvencekhez adás'}">${favorite ? '★' : '☆'}</button><button class="mini-button" data-open-friend="${escapeHtml(friend.id)}">Könyvtár</button><button class="mini-button danger" data-remove-friend="${escapeHtml(friend.id)}">Eltávolítás</button>`, onlineStatus(friend));
    }).join('');
    replaceFriendsPanel(`<div class="search-wrap friend-search"><span>⌕</span><input id="friendFilter" type="search" value="${escapeHtml(filterValue)}" placeholder="Ismerős keresése"></div>` +
      (cards ? `<div id="friendsCards">${cards}</div><div id="friendFilterEmpty" class="empty-state hidden">Nincs találat az ismerősök között.</div>` : '<div class="empty-state">Még nincsenek ismerőseid.<br>A Felhasználók fülön kereshetsz új embereket.</div>'));
    const applyFriendFilter = () => {
      const term = ($('#friendFilter')?.value || '').trim().toLocaleLowerCase('hu');
      let visible = 0;
      $$('#friendsCards .person-card', panel).forEach(card => {
        const name = card.querySelector('.person-info strong')?.textContent || '';
        const match = name.toLocaleLowerCase('hu').includes(term);
        card.classList.toggle('hidden', !match);
        if (match) visible++;
      });
      $('#friendFilterEmpty')?.classList.toggle('hidden', visible > 0);
    };
    $('#friendFilter')?.addEventListener('input', applyFriendFilter);
    applyFriendFilter();
  } else if (tab === 'requests') {
    const incomingCards = await Promise.all(state.incomingRequests.map(async request => {
      const profile = await getProfile(request.from_user);
      return `<div class="request-card">${personAvatar(profile)}<div class="person-info"><strong>${escapeHtml(profile?.username || 'Ismeretlen felhasználó')}</strong><span>Ismerősnek jelölt téged</span></div><div class="person-actions"><button class="mini-button primary" data-accept-friend="${escapeHtml(request.id)}">Elfogadás</button><button class="mini-button" data-decline-friend="${escapeHtml(request.id)}">Elutasítás</button></div></div>`;
    }));
    const sentCards = await Promise.all(state.outgoingRequests.map(async request => {
      const profile = await getProfile(request.to_user);
      return `<div class="request-card">${personAvatar(profile)}<div class="person-info"><strong>${escapeHtml(profile?.username || 'Ismeretlen felhasználó')}</strong><span>Kérelem elküldve · Válaszra vár</span></div><span class="status-chip">Függőben</span></div>`;
    }));
    const listenCards = await Promise.all(state.incomingListening.map(async request => {
      const profile = await getProfile(request.requester_id);
      return `<div class="request-card">${personAvatar(profile)}<div class="person-info"><strong>${escapeHtml(profile?.username || 'Ismeretlen felhasználó')}</strong><span>Közös zenehallgatási kérelem</span></div><div class="person-actions">${request.status === 'pending' ? `<button class="mini-button primary" data-accept-listening="${escapeHtml(request.id)}">Elfogadás</button><button class="mini-button" data-decline-listening="${escapeHtml(request.id)}">Elutasítás</button>` : '<span class="status-chip online">Csatlakozva</span>'}</div></div>`;
    }));
    const sentListenCards = await Promise.all(state.outgoingListening.filter(r => r.status === 'pending').map(async request => {
      const profile = await getProfile(request.owner_id);
      return `<div class="request-card">${personAvatar(profile)}<div class="person-info"><strong>${escapeHtml(profile?.username || 'Ismeretlen felhasználó')}</strong><span>Közös zenehallgatási kérelem elküldve</span></div><span class="status-chip">Válaszra vár</span></div>`;
    }));
    replaceFriendsPanel([...incomingCards, ...listenCards, ...sentCards].join('') || '<div class="empty-state">Nincsenek függőben lévő kérelmeid.</div>');
  } else {
    const currentTerm = $('#discoverInput')?.value || '';
    replaceFriendsPanel(`<form id="discoverForm" class="discover-form"><input id="discoverInput" type="search" value="${escapeHtml(currentTerm)}" placeholder="Felhasználónév keresése" autocomplete="off"></form><div id="discoverResults"><div class="empty-state">Felhasználók betöltése…</div></div>`);
    $('#discoverForm').addEventListener('submit', event => { event.preventDefault(); searchUsers($('#discoverInput').value.trim()); });
    $('#discoverInput').addEventListener('input', () => {
      clearTimeout(state.searchTimer); const term = $('#discoverInput').value.trim();
      state.searchTimer = setTimeout(() => searchUsers(term), 300);
    });
    if (currentTerm) searchUsers(currentTerm); else searchUsers('');
  }
}

function personAvatar(profile) {
  if (profile?.avatar_url) return `<div class="person-avatar"><img src="${escapeHtml(profile.avatar_url)}" alt=""></div>`;
  return `<div class="person-avatar">${escapeHtml((profile?.username || '?').charAt(0).toUpperCase())}</div>`;
}
function personCard(profile, actions, status) {
  return `<div class="person-card">${personAvatar(profile)}<div class="person-info"><strong>${escapeHtml(profile.username || 'Felhasználó')}</strong><span>${status}</span></div><div class="person-actions">${actions}</div></div>`;
}
function onlineStatus(profile) {
  const seen = profile?.last_seen_at ? Date.parse(profile.last_seen_at) : 0;
  return seen && Date.now() - seen <= PRESENCE_FRESH_MS ? '<span class="status-chip online">● Online</span>' : '<span class="status-chip">Offline</span>';
}
async function getProfile(id) {
  if (!id) return null;
  const cached = state.friends.find(p => String(p.id) === String(id)) || state.discoverProfiles.find(p => String(p.id) === String(id));
  if (cached) return cached;
  const { data, error } = await supabase.from('profiles').select('id,username,avatar_url,last_seen_at,is_public,auto_accept_listening').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}
async function searchUsers(term) {
  const results = $('#discoverResults'); if (!results || state.offlineMode) return;
  const requestId = ++state.searchSequence;
  results.innerHTML = '<div class="empty-state">Felhasználók keresése…</div>';
  try {
    // A Felhasználók fülön minden profilt listázunk, a privát profilokat is.
    // A privát beállítás csak az Ismerősök listát, a könyvtár-hozzáférést és a jelenlét láthatóságát korlátozza.
    let query = supabase.from('profiles').select('id,username,avatar_url,last_seen_at,is_public,auto_accept_listening').neq('id', state.user.id).order('username').limit(1000);
    if (term.length > 0) query = query.ilike('username', `%${term}%`);
    const { data, error } = await query; if (error) throw error;
    if (requestId !== state.searchSequence) return;
    state.discoverProfiles = data || [];
    const friends = new Set(state.friends.map(p => String(p.id)));
    const incoming = new Set(state.incomingRequests.map(r => String(r.from_user)));
    const outgoing = new Set(state.outgoingRequests.map(r => String(r.to_user)));
    // A csillagozás csak az Ismerőseim listában befolyásolja a sorrendet.
    // A Felhasználók listája mindig név szerint rendezett marad.
    const items = state.discoverProfiles.slice().sort((a, b) =>
      String(a.username || '').localeCompare(String(b.username || ''), 'hu')
    );
    results.innerHTML = items.length ? items.map(person => {
      const id = String(person.id); let action = `<button class="mini-button primary" data-send-friend="${escapeHtml(id)}">Kérelem küldése</button>`; let label = 'Új felhasználó';
      if (friends.has(id)) { action = '<span class="status-chip online">Ismerős</span>'; label = 'Már ismerősöd'; }
      else if (incoming.has(id)) { action = `<button class="mini-button" data-goto-requests>Beérkezett kérelem</button>`; label = 'Már küldött kérelmet'; }
      else if (outgoing.has(id)) { action = '<span class="status-chip">Kérelem elküldve</span>'; label = 'Válaszra vár'; }
      return personCard(person, action, label);
    }).join('') : '<div class="empty-state">Nem található ilyen felhasználó.</div>';
  } catch (error) { if (requestId === state.searchSequence) results.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }
}
$('#friendsPanel').addEventListener('click', async event => {
  const open = event.target.closest('[data-open-friend]'), remove = event.target.closest('[data-remove-friend]');
  const send = event.target.closest('[data-send-friend]'), accept = event.target.closest('[data-accept-friend]');
  const decline = event.target.closest('[data-decline-friend]'), acceptListening = event.target.closest('[data-accept-listening]');
  const declineListening = event.target.closest('[data-decline-listening]'), favorite = event.target.closest('[data-favorite]');
  if (open) openFriendLibrary(open.dataset.openFriend);
  else if (remove) removeFriend(remove.dataset.removeFriend);
  else if (send) sendFriendRequest(send.dataset.sendFriend);
  else if (accept) acceptFriendRequest(accept.dataset.acceptFriend);
  else if (decline) declineFriendRequest(decline.dataset.declineFriend);
  else if (acceptListening) acceptListeningRequest(acceptListening.dataset.acceptListening);
  else if (declineListening) declineListeningRequest(declineListening.dataset.declineListening);
  else if (favorite) toggleFavorite(favorite.dataset.favorite);
  else if (event.target.closest('[data-goto-requests]')) friendsTab('requests');
});
async function sendFriendRequest(friendId) {
  try {
    const existing = state.incomingRequests.find(r => String(r.from_user) === String(friendId));
    if (existing) { await acceptFriendRequest(existing.id); return; }
    const { error } = await supabase.from('friend_requests').insert({ from_user: state.user.id, to_user: friendId, status: 'pending' });
    if (error) throw error;
    showToast('Az ismerős-kérelmet elküldtük.'); await refreshSocialData();
    const term = $('#discoverInput')?.value.trim(); if ($('#discoverInput')) await searchUsers(term || '');
  } catch (error) { showToast(error.message || 'A kérelem küldése nem sikerült.', 'error'); }
}
async function acceptFriendRequest(requestId) {
  try {
    const { error } = await supabase.rpc('accept_friend_request', { request_id: requestId });
    if (error) throw error;
    showToast('Ismerős-kérelem elfogadva.'); await refreshSocialData();
  } catch (error) { showToast(error.message, 'error'); }
}
async function declineFriendRequest(requestId) {
  try {
    const { error } = await supabase.from('friend_requests').update({ status: 'declined' }).eq('id', requestId).eq('to_user', state.user.id);
    if (error) throw error;
    showToast('Kérelem elutasítva.'); await refreshSocialData();
  } catch (error) { showToast(error.message, 'error'); }
}
async function removeFriend(friendId) {
  const person = await getProfile(friendId);
  if (!await confirmAction('Ismerős eltávolítása', `Biztosan eltávolítod ${person?.username || 'ezt a felhasználót'} az ismerőseid közül? A kapcsolat mindkét félnél megszűnik.`)) return;
  try {
    const { error } = await supabase.rpc('remove_friendship', { p_friend_id: friendId }); if (error) throw error;
    const { data: verify, error: verifyError } = await supabase.from('friendships').select('friend_id').eq('user_id', state.user.id).eq('friend_id', friendId);
    if (verifyError) throw verifyError;
    if (verify?.length) throw new Error('Az adatbázis nem törölte az ismerősi kapcsolatot. Futtasd újra az Ismerosok_migration.sql migrációt.');
    if (String(state.libraryOwner?.id) === String(friendId)) await loadOwnTracks();
    showToast('Az ismerősi kapcsolat mindkét félnél megszűnt.'); await refreshSocialData();
  } catch (error) { showToast(error.message, 'error'); }
}
async function toggleFavorite(friendId) {
  try {
    if (state.favoriteIds.has(String(friendId))) {
      const { error } = await supabase.from('profile_favorites').delete().eq('user_id', state.user.id).eq('favorite_user_id', friendId); if (error) throw error;
      state.favoriteIds.delete(String(friendId));
    } else {
      const { error } = await supabase.from('profile_favorites').upsert({ user_id: state.user.id, favorite_user_id: friendId }, { onConflict: 'user_id,favorite_user_id', ignoreDuplicates: true }); if (error) throw error;
      state.favoriteIds.add(String(friendId));
    }
    renderFriendsTab('friends');
  } catch (error) { showToast(error.message, 'error'); }
}
async function openFriendLibrary(friendId) {
  try {
    const profile = await getProfile(friendId);
    if (!profile) throw new Error('A felhasználói profil nem található.');
    if (profile.is_public === false) throw new Error('Ez a felhasználó privát profilt állított be, ezért a zenekönyvtára nem nyitható meg.');
    if (!state.friends.some(p => String(p.id) === String(friendId))) throw new Error('Csak kölcsönös ismerősök zenekönyvtára nyitható meg.');
    state.libraryOwner = profile;
    $('#libraryEyebrow').textContent = 'ISMERŐS ZENEKÖNYVTÁRA'; $('#libraryTitle').textContent = profile.username || 'Ismerős';
    $('#librarySubtitle').textContent = 'Kölcsönösen megosztott zenekönyvtár.'; $('#libraryOwnerLabel').textContent = profile.username || 'Ismerős';
    $('#friendLibraryActions').classList.remove('hidden'); $('#trackSearch').value = ''; state.downloadedOnly = false;
    await loadTracks(friendId); updateFollowUi(); setView('libraryView');
  } catch (error) { showToast(error.message, 'error'); }
}

// --- Közös, szinkronizált zenehallgatás ---
$('#requestListeningButton').addEventListener('click', requestListening);
async function requestListening() {
  const owner = state.libraryOwner;
  if (!owner || !state.friends.some(p => String(p.id) === String(owner.id))) return;
  if (state.followRequestId) { await leaveFollowing(); return; }
  try {
    const { data: liveProfile, error: profileError } = await supabase.from('profiles').select('id,username,avatar_url,last_seen_at,auto_accept_listening').eq('id', owner.id).maybeSingle();
    if (profileError) throw profileError;
    if (!liveProfile || Date.now() - Date.parse(liveProfile.last_seen_at || 0) > PRESENCE_FRESH_MS) throw new Error('Csatlakozni csak akkor lehet, ha a másik felhasználónál fut az alkalmazás.');
    const status = liveProfile.auto_accept_listening ? 'accepted' : 'pending';
    const { data, error } = await supabase.from('listening_requests').insert({ requester_id: state.user.id, owner_id: owner.id, status }).select('id,status').single();
    if (error) throw error;
    state.followRequestId = data.id; state.followingOwnerId = data.status === 'accepted' ? owner.id : null; state.lastSessionUpdated = ''; state.lastSessionTrack = '';
    updateFollowUi();
    if (data.status === 'accepted') { setFollowingLock(true); showToast('Csatlakoztál a közös zenehallgatáshoz.'); }
    else showToast('A csatlakozási kérelem elküldve – elfogadásra vár.');
    await refreshSocialData();
  } catch (error) { showToast(error.message || 'A csatlakozás nem sikerült.', 'error'); }
}
async function acceptListeningRequest(requestId) {
  try {
    if (state.hostRequestId && String(state.hostRequestId) !== String(requestId)) {
      const { error } = await supabase.from('listening_requests').update({ status: 'declined', updated_at: new Date().toISOString() }).eq('id', requestId).eq('owner_id', state.user.id);
      if (error) throw error;
      await refreshSocialData();
      showToast('Egyszerre csak egy hallgató csatlakozhat. A további kérelmet elutasítottuk.');
      return;
    }
    const { error } = await supabase.from('listening_requests').update({ status: 'accepted', updated_at: new Date().toISOString() }).eq('id', requestId).eq('owner_id', state.user.id);
    if (error) throw error;
    setHostRequest(requestId);
    await refreshSocialData(); await publishHostSession(); showToast('A közös zenehallgatási kérelmet elfogadtad.');
  } catch (error) { showToast(error.message, 'error'); }
}
async function declineListeningRequest(requestId) {
  try {
    const { error } = await supabase.from('listening_requests').update({ status: 'declined', updated_at: new Date().toISOString() }).eq('id', requestId).eq('owner_id', state.user.id);
    if (error) throw error;
    await refreshSocialData(); showToast('Kérelem elutasítva.');
  } catch (error) { showToast(error.message, 'error'); }
}
function setHostRequest(id) {
  if (state.hostRequestId === (id || null)) return;
  state.hostRequestId = id || null;
  state.hostSharing = !!id;
  window.SharedMusicNative?.postMessage?.(JSON.stringify({
    type: 'presence', action: 'hosting', userId: id ? state.user.id : ''
  }));
}
function updateFollowUi() {
  const showAudioHelp = !!(state.audioPlaybackBlocked || state.followAudioBlocked);
  $('#followNotice').classList.toggle('hidden', !state.followingOwnerId && !showAudioHelp);
  $('#followNoticeText').textContent = state.followingOwnerId ? 'Szinkronizált lejátszás aktív' : 'A telefon hangengedélye szükséges';
  $('#enableAudioButton').classList.toggle('hidden', !showAudioHelp);
  $('#leaveFollowButton').classList.toggle('hidden', !state.followingOwnerId);
  const button = $('#requestListeningButton');
  const pending = !!state.followRequestId && !state.followingOwnerId;
  button.textContent = state.followRequestId ? (pending ? 'Kérelem visszavonása' : 'Leválás a közös zenehallgatásról') : 'Közös zenehallgatás';
  button.disabled = !state.followRequestId && !state.libraryOwner;
}
function setFollowingLock(enabled) {
  if (enabled && !state.followLock) {
    state.followLock = true;
    renderTracks();
  }
  if (!enabled && state.followLock) {
    state.waitingForHost = false;
    state.lastSessionUpdated = state.lastSessionTrack = '';
    state.repeatCurrent = localStorage.getItem('sharedmusic.repeat') === 'true';
    state.sortKey = localStorage.getItem('sharedmusic.sort') || 'title';
    $('#sortSelect').value = state.sortKey;
    updatePlayerControls();
    renderTracks();
  }
  state.followLock = !!enabled;
  ['previousButton', 'playPauseButton', 'nextButton', 'stopButton', 'playerClose', 'repeatButton', 'seekSlider'].forEach(id => { const el = $('#' + id); if (el) el.disabled = !!enabled; });
}
$('#leaveFollowButton').addEventListener('click', leaveFollowing);
$('#enableAudioButton')?.addEventListener('click', async () => {
  try {
    if (!state.currentTrack) return;
    if (!audio.src && youtubeId(state.currentTrack.url || '')) { await playTrack(state.currentTrack, state.currentIndex, !!state.followingOwnerId); return; }
    await audio.play();
    state.isPlaying = true; state.followAudioBlocked = false; state.audioPlaybackBlocked = false;
    updatePlayerControls();
  } catch (error) { showToast(`A lejátszás nem indult el: ${error.message}`, 'error'); }
});
async function leaveFollowing() {
  const wasFollowing = !!state.followingOwnerId;
  if (state.followRequestId) await supabase.from('listening_requests').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('id', state.followRequestId).eq('requester_id', state.user.id);
  state.followingOwnerId = null; state.followRequestId = null; state.lastSessionUpdated = ''; state.lastSessionTrack = ''; state.followAudioBlocked = false; state.audioPlaybackBlocked = false; $('#enableAudioButton')?.classList.add('hidden');
  setFollowingLock(false); updateFollowUi();
  if (!wasFollowing) { showToast('A kérelem visszavonva.'); return; }
  await stopPlayback(false); showToast('Leválasztottad a közös zenehallgatást.');
}
async function pollListening() {
  if (!state.user || !navigator.onLine || state.offlineMode || state.sessionBusy) return;
  if (!state.hostRequestId && !state.followRequestId && !state.outgoingListening.some(r => r.status === 'accepted')) return;
  state.sessionBusy = true;
  try {
    // Követő: a függő és az elfogadott kérelem állapotát egyaránt figyeljük.
    if (state.followRequestId) {
      const polledId = state.followRequestId;
      const { data: request, error: requestError } = await supabase.from('listening_requests').select('id,requester_id,owner_id,status,updated_at').eq('id', state.followRequestId).maybeSingle();
      if (state.followRequestId !== polledId) return;
      if (requestError) throw requestError;
      if (!request || ['closed', 'declined'].includes(request.status)) {
        const wasFollowing = !!state.followingOwnerId;
        state.followRequestId = null; state.followingOwnerId = null; setFollowingLock(false); updateFollowUi();
        if (wasFollowing && state.currentTrack && String(state.currentTrack.user_id) !== String(state.user.id)) await stopPlayback(false);
        showToast('A közös zenehallgatási kapcsolat megszűnt.');
      } else if (request.status === 'accepted') {
        state.followingOwnerId = request.owner_id; setFollowingLock(true); updateFollowUi();
        const { data: session, error } = await supabase.from('listening_sessions').select('*').eq('owner_id', request.owner_id).maybeSingle();
        if (state.followRequestId !== polledId) return;
        if (!error && session) {
          await applyFollowSession(session);
          if (session.is_playing && state.currentTrack && !state.isPlaying && state.followAudioBlocked) $('#enableAudioButton')?.classList.remove('hidden');
        } else if (error) throw error;
      }
    } else {
      // Másik eszközön elfogadott kérelem visszaállítása.
      const { data: accepted } = await supabase.from('listening_requests').select('id,owner_id').eq('requester_id', state.user.id).eq('status', 'accepted').limit(1);
      if (!state.followRequestId && accepted?.length) { state.followRequestId = accepted[0].id; state.followingOwnerId = accepted[0].owner_id; setFollowingLock(true); updateFollowUi(); }
    }
    // Host: a desktop klienssel azonos egy-elfogadott-hallgató állapot.
    if (state.hostRequestId) {
      const { data: hostReq, error } = await supabase.from('listening_requests').select('id,status').eq('id', state.hostRequestId).eq('owner_id', state.user.id).maybeSingle();
      if (error) throw error;
      if (!hostReq || hostReq.status !== 'accepted') {
        setHostRequest(null);
        await supabase.from('listening_sessions').delete().eq('owner_id', state.user.id);
      } else await heartbeatHostSession();
    } else {
      const { data: acceptedHost } = await supabase.from('listening_requests').select('id').eq('owner_id', state.user.id).eq('status', 'accepted').limit(1);
      if (acceptedHost?.length) { setHostRequest(acceptedHost[0].id); await publishHostSession(); }
    }
  } catch (_) { /* A rövid hálózati kiesés nem állítja le a lejátszót. */ }
  finally { state.sessionBusy = false; }
}
async function heartbeatHostSession() {
  if (!state.hostRequestId) return;
  // The host session stays alive even before the host starts a track. The PC
  // client heartbeats the accepted connection independently of playback.
  const { error } = await supabase.from('listening_sessions').upsert({ owner_id: state.user.id, heartbeat_at: new Date().toISOString() }, { onConflict: 'owner_id' });
  if (error) throw error;
}
// Serialize snapshots so a slow "playing" write cannot overtake a later stop.
let hostWrite = Promise.resolve();
let lastHostUpdateMs = 0;
async function publishHostSession(stopped = false, explicitTrack = null) {
  if (!state.user || state.offlineMode || state.followingOwnerId || !state.hostRequestId) return;
  const song = explicitTrack || state.currentTrack;
  if (!song || !String(song.id || '').length) return;
  // Followers identify updates by timestamp. Preserve distinct transitions
  // even when the player reports several events within one millisecond.
  lastHostUpdateMs = Math.max(Date.now(), lastHostUpdateMs + 1);
  const updatedAt = new Date(lastHostUpdateMs).toISOString();
  const payload = {
    owner_id: state.user.id, track_id: String(song.id), track_url: song.url,
    title: song.title || '', artist: song.artist || null,
    position_ms: Math.max(0, Math.round(getCurrentTime() * 1000)), is_playing: stopped ? false : state.isPlaying,
    is_stopped: !!stopped, updated_at: updatedAt, heartbeat_at: updatedAt,
    repeat_current: !!state.repeatCurrent, sort_column: state.sortKey || 'title'
  };
  const hostId = state.hostRequestId;
  hostWrite = hostWrite.then(async () => {
    if (state.user?.id !== payload.owner_id || state.hostRequestId !== hostId || state.followingOwnerId) return;
    const { error } = await supabase.from('listening_sessions').upsert(payload, { onConflict: 'owner_id' });
    if (error) throw error;
  }).catch(error => {
    if (state.hostSharing && state.hostRequestId === hostId) showToast(`Szinkronhiba: ${error.message}`, 'error');
  });
  return hostWrite;
}
async function applyFollowSession(session) {
  const heartbeat = session.heartbeat_at || session.updated_at;
  if (heartbeat && Date.now() - Date.parse(heartbeat) > SESSION_FRESH_MS) {
    if (state.followRequestId) await supabase.from('listening_requests').update({ status: 'closed', updated_at: new Date().toISOString() }).eq('id', state.followRequestId).eq('requester_id', state.user.id);
    state.followRequestId = null; state.followingOwnerId = null; setFollowingLock(false); updateFollowUi();
    await stopPlayback(false); showToast('A másik felhasználó kapcsolata megszakadt.'); return;
  }
  const changed = session.updated_at && session.updated_at !== state.lastSessionUpdated;
  if (!changed) return;
  state.lastSessionUpdated = session.updated_at || '';
  state.repeatCurrent = !!session.repeat_current;
  $('#repeatButton').classList.toggle('active', state.repeatCurrent); $('#repeatButton').setAttribute('aria-pressed', String(state.repeatCurrent));
  const sortOptions = ['title', 'artist', 'genre', 'album', 'duration', 'added'];
  if (sortOptions.includes(session.sort_column) && session.sort_column !== state.sortKey) {
    state.sortKey = session.sort_column; $('#sortSelect').value = state.sortKey; renderTracks();
  }
  const trackId = String(session.track_id || '');
  if (!trackId || !session.track_url) { if (state.currentTrack) await pausePlayback(false); return; }
  const restart = state.waitingForHost && session.is_playing;
  if (restart || trackId !== state.lastSessionTrack || String(state.currentTrack?.id) !== trackId) {
    state.waitingForHost = false;
    state.lastSessionTrack = trackId;
    const song = { id: trackId, user_id: state.followingOwnerId, url: session.track_url, title: session.title || 'Közös zenehallgatás', artist: session.artist || '', genre: '', album: '', duration_seconds: null };
    const age = Math.max(0, Math.min(30000, Date.now() - Date.parse(session.updated_at || new Date().toISOString())));
    if (session.is_stopped) {
      await stopPlayback(false);
      state.lastSessionTrack = '';
      return;
    }
    await playTrack(song, 0, true, { position: Math.max(0, Number(session.position_ms || 0) / 1000 + (session.is_playing ? age / 1000 : 0)), playing: !!session.is_playing });
  } else {
    if (session.is_stopped) {
      return resetPlayback(false);
    }
    if (session.is_playing && !state.isPlaying && !state.wantsPlayback) await resumePlayback(false);
    if (!session.is_playing && (state.isPlaying || state.wantsPlayback)) await pausePlayback(false);
    if (Number.isFinite(Number(session.position_ms))) {
      const age = Math.max(0, Math.min(30000, Date.now() - Date.parse(session.updated_at || new Date().toISOString())));
      const target = Number(session.position_ms) / 1000 + (session.is_playing ? age / 1000 : 0);
      if (Math.abs(getCurrentTime() - target) > 3.2) setCurrentTime(target, false);
    }
  }
}

// --- Lejátszó, ismétlés, hangerő és automatikus helyi fájl-előny ---
async function seekAudioWhenReady(seconds, requestId) {
  if (!Number.isFinite(Number(seconds))) return;
  if (Number.isFinite(audio.duration) && audio.duration > 0) { setCurrentTime(seconds, false); return; }
  await new Promise(resolve => {
    let finished = false;
    const done = () => {
      if (finished) return; finished = true;
      audio.removeEventListener('loadedmetadata', apply); audio.removeEventListener('canplay', apply);
      clearTimeout(timer); resolve();
    };
    const apply = () => {
      if (requestId === state.playSequence && Number.isFinite(audio.duration) && audio.duration > 0) setCurrentTime(seconds, false);
      done();
    };
    const timer = setTimeout(done, 5000);
    audio.addEventListener('loadedmetadata', apply, { once: true });
    audio.addEventListener('canplay', apply, { once: true });
  });
}
function loadOfficialYoutubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (officialYoutubeReadyPromise) return officialYoutubeReadyPromise;
  officialYoutubeReadyPromise = new Promise((resolve, reject) => {
    const oldCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { try { oldCallback?.(); } catch (_) {} resolve(); };
    const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; script.async = true;
    script.onerror = () => reject(new Error('A YouTube hivatalos lejátszó API nem tölthető be.'));
    document.head.appendChild(script);
    setTimeout(() => { if (!window.YT?.Player) reject(new Error('A YouTube lejátszó túl sokáig töltődött.')); }, 15000);
  });
  return officialYoutubeReadyPromise.catch(error => { officialYoutubeReadyPromise = null; throw error; });
}
async function playOfficialYoutube(videoId, request, syncState) {
  await loadOfficialYoutubeApi();
  if (request !== state.playSequence) return;
  $('#youtubePlayerBox').classList.remove('hidden');
  state.youtubeIframeActive = true; state.nativeYoutubeActive = false;
  state.nativeYoutubePosition = 0; state.nativeYoutubeDuration = Number(state.currentTrack?.duration_seconds || 0);
  const events = {
    onReady: event => {
      if (request !== state.playSequence) return;
      event.target.setVolume(state.muted ? 0 : state.volume);
      if (syncState?.position) event.target.seekTo(syncState.position, true);
      if (state.wantsPlayback) event.target.playVideo();
      else event.target.pauseVideo();
      setPlayerStatus('YouTube hivatalos lejátszó');
      updatePlayerTimer();
      updatePlayerControls();
    },
    onStateChange: event => { if (request !== state.playSequence || !state.youtubeIframeActive) return; const Y = window.YT.PlayerState; if (event.data === Y.PLAYING) { confirmYoutubePlayback(true); setPlayerStatus('YouTube · online lejátszás'); updatePlayerControls(); } else if (event.data === Y.PAUSED) { confirmYoutubePlayback(false); } else if (event.data === Y.ENDED) { state.youtubeIframeActive = false; state.isPlaying = false; $('#youtubePlayerBox').classList.add('hidden'); onTrackEnded(); } else if (event.data === Y.BUFFERING) setPlayerStatus('YouTube · pufferelés…'); },
    onError: event => {
      if (request !== state.playSequence || !state.youtubeIframeActive) return;
      failYoutubePlayback('YouTube lejátszási hiba', 'A YouTube-lejátszó hibája: ' + event.data);
    }
  };
  officialYoutubePlayer = new window.YT.Player('youtubePlayerFrame', { videoId, playerVars: { autoplay: state.wantsPlayback ? 1 : 0, controls: 0, playsinline: 1, rel: 0, enablejsapi: 1 }, events });
}
// A play command only expresses intent. The player confirms actual playback.
function confirmYoutubePlayback(playing) {
  const active = !!playing && state.wantsPlayback;
  if (active === state.isPlaying) return;
  state.isPlaying = active;
  updatePlayerControls();
  publishHostSession();
}

function failYoutubePlayback(status, message) {
  clearInterval(state.playerTimer);
  state.wantsPlayback = state.isPlaying = false;
  releaseYoutube();
  setPlayerStatus(status);
  showToast(message, 'error');
  updatePlayerControls();
  return publishHostSession(true);
}

function releaseYoutube() {
  state.youtubeRecovery = null;
  if (state.nativeYoutubeActive) postNativeMediaMessage('nativeYoutubeControl', { action: 'stop' });
  state.nativeYoutubeActive = state.youtubeIframeActive = false;
  state.nativeYoutubePosition = state.nativeYoutubeDuration = 0;
  if (officialYoutubePlayer) {
    officialYoutubePlayer.destroy();
    officialYoutubePlayer = null;
    const frame = document.createElement('div');
    frame.id = 'youtubePlayerFrame';
    $('#youtubePlayerBox').replaceChildren(frame);
  }
  $('#youtubePlayerBox').classList.add('hidden');
}

// Stop keeps the selected track. Closing the player also clears the queue.
async function resetPlayback(publish = true) {
  ++state.playSequence;
  state.wantsPlayback = false;
  clearInterval(state.playerTimer);
  state.audioPlaybackBlocked = state.followAudioBlocked = false;
  releaseYoutube();
  audio.pause();
  try { audio.currentTime = 0; } catch (_) {}
  state.isPlaying = false;
  $('#currentTime').textContent = formatTime(0);
  $('#seekSlider').value = 0;
  updateLyricsPosition(0);
  setPlayerStatus('Leállítva');
  updatePlayerControls();
  if (publish) await publishHostSession(true);
}

async function startNativeStream(song, request, clientStart = 0, refresh = false) {
  const recovery = state.youtubeRecovery ??= { attempted: new Set(), forbidden: false, refreshed: false };
  const resolved = await resolveYoutubeWithAndroid(song.url, clientStart, refresh);
  if (request !== state.playSequence || state.youtubeRecovery !== recovery) return;
  const sources = resolved.candidates.length ? resolved.candidates : [{ url: resolved.url }];
  // The same URL with different request headers can still be valid.
  const signature = item => JSON.stringify([item.url, { ...resolved.headers, ...item.headers }]);
  const candidates = sources.filter(item => !recovery.attempted.has(signature(item)));
  const nextClient = Number.isInteger(resolved.nextClient) && resolved.nextClient > clientStart && resolved.nextClient < 4
    ? resolved.nextClient : 0;
  if (!candidates.length) {
    // Every request in a failed batch has already been tried by Media3.
    if (nextClient) {
      return startNativeStream(song, request, nextClient, refresh);
    }
    throw new Error('A YouTube nem adott új hangforrást.');
  }
  for (const item of candidates) recovery.attempted.add(signature(item));
  state.nativeYoutubeActive = true;
  // A successful probe does not guarantee Media3 can open the stream.
  state.nextClient = nextClient;
  if (!postNativeMediaMessage('nativeYoutubePlay', {
    sequence: request, url: candidates[0].url,
    headers: resolved.headers, candidates,
    seconds: state.nativeYoutubePosition, playing: state.wantsPlayback,
    volume: state.muted ? 0 : state.volume
  })) throw new Error('Az Android natív hanglejátszója nem érhető el.');
}

async function playTrack(song, index, fromSync = false, syncState = null, retry = 0) {
  if (state.followingOwnerId && !fromSync) { showToast('Közös zenehallgatás közben a lejátszást a megosztó vezérli.'); return; }
  // Must run in the initiating tap/click before the first await (important on iOS).
  const request = ++state.playSequence;
  scrubbing = false;
  releaseYoutube();
  clearInterval(state.playerTimer);
  state.wantsPlayback = syncState?.playing ?? true;
  state.isPlaying = false;
  state.audioAutoRetryCount = retry;
  state.audioPlaybackBlocked = false; state.followAudioBlocked = false;
  const previousObjectUrl = state.currentObjectUrl;
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (previousObjectUrl) { URL.revokeObjectURL(previousObjectUrl); state.currentObjectUrl = null; }
  state.currentTrack = song;
  if ($('#lyricsDialog').open) openLyricsDialog();
  if (index !== undefined) state.currentIndex = index;
  state.queue = fromSync ? [song] : getVisibleTracks();
  if (!fromSync) state.currentIndex = state.queue.findIndex(s => String(s.id) === String(song.id));
  $('#playerDock').classList.remove('hidden'); $('#appShell').classList.add('has-player');
  $('#playerTitle').textContent = song.title || 'Névtelen zeneszám';
  $('#playerTitle').scrollLeft = 0;
  $('#playerArtist').textContent = song.artist || (String(song.user_id) === String(state.user.id) ? 'Saját könyvtár' : 'Ismerős könyvtára');
  updateMediaSessionMetadata(song);
  $('#playPauseButton').textContent = 'Ⅱ';
  setPlayerStatus('Lejátszás előkészítése…');
  const local = await getOfflineAudio(song);
  if (request !== state.playSequence) return;
  if (local?.blob) {
    
    state.currentObjectUrl = URL.createObjectURL(local.blob);
    audio.src = state.currentObjectUrl; audio.load();
    try { if (state.wantsPlayback) await audio.play(); if (request !== state.playSequence) return; state.isPlaying = !audio.paused; state.followAudioBlocked = false; setPlayerStatus('Helyi fájl · nincs adatforgalom'); $('#enableAudioButton')?.classList.add('hidden'); }
    catch (error) { if (request !== state.playSequence) return; state.isPlaying = false; state.followAudioBlocked = !!state.followingOwnerId; state.audioPlaybackBlocked = error?.name === 'NotAllowedError'; setPlayerStatus('A helyi lejátszás nem indult el'); if (state.audioPlaybackBlocked) showToast('A telefon a hang indításához külön érintést kér. Nyomd meg a Hang engedélyezése gombot.', 'error'); else showToast(`A letöltött fájl lejátszása nem indult el: ${error.message}`, 'error'); }
    $('#playerArtist').textContent = `${song.artist || 'SharedMusic'} · Helyi letöltés`;
    updatePlayerTimer(); updatePlayerControls(); if (syncState?.position != null) await seekAudioWhenReady(syncState.position, request);
    if (request !== state.playSequence) return;
    if (syncState && !syncState.playing) await pausePlayback(false); else await publishHostSession();
    return;
  }
  if (state.offlineMode) { state.wantsPlayback = false; setPlayerStatus('Nincs helyi példány'); updatePlayerControls(); return; }
  const id = youtubeId(song.url);
  if (id) {
    // Silence the previous track on followers while the new URL resolves.
    if (!fromSync) publishHostSession(true);
    try {
      if (!window.SharedMusicNative?.postMessage) {
        await playOfficialYoutube(id, request, syncState);
        return;
      }
      setPlayerStatus('YouTube-hang előkészítése…');
      state.nativeYoutubePosition = Number(syncState?.position || 0);
      state.nativeYoutubeDuration = Number(song.duration_seconds || 0);
      await startNativeStream(song, request);
      if (request !== state.playSequence) return;
      state.followAudioBlocked = false;
      $('#enableAudioButton')?.classList.add('hidden');
      if (!state.wantsPlayback) setPlayerStatus('Szüneteltetve');
      updatePlayerControls();
      return;
    } catch (error) {
      if (request !== state.playSequence) return;
      return failYoutubePlayback('A YouTube-hang nem érhető el', error.message || 'A YouTube hangfolyam nem indult el.');
    }
  }else {
    setPlayerStatus('Online · közvetlen hangforrás');
    audio.removeAttribute('crossorigin'); audio.src = song.url; audio.load();
    try { if (state.wantsPlayback) await audio.play(); if (request !== state.playSequence) return; state.isPlaying = !audio.paused; state.followAudioBlocked = false; $('#enableAudioButton')?.classList.add('hidden'); }
    catch (error) { if (request !== state.playSequence) return; state.isPlaying = false; state.followAudioBlocked = !!state.followingOwnerId; state.audioPlaybackBlocked = error?.name === 'NotAllowedError'; if (state.audioPlaybackBlocked) showToast('A telefon a hang indításához külön érintést kér. Nyomd meg a Hang engedélyezése gombot.', 'error'); else showToast('A böngésző nem tudta elindítani ezt a hangforrást. Ellenőrizd a linket, majd próbáld újra.', 'error'); }
    updatePlayerTimer();
    if (syncState?.position != null) await seekAudioWhenReady(syncState.position, request);
    if (request !== state.playSequence) return;
    if (syncState && !syncState.playing) await pausePlayback(false); else await publishHostSession();
  }
  updatePlayerControls();
  if (song.duration_seconds && !fromSync) return;
}
async function saveDetectedDuration(song, value) {
  const duration = Math.max(1, Math.floor(Number(value) || 0));
  const key = String(song?.id || '');
  if (state.offlineMode || !duration || !key || song.duration_seconds || String(song.user_id) !== String(state.user?.id) || !navigator.onLine || state.durationSaveInFlight.has(key)) return;
  state.durationSaveInFlight.add(key);
  try {
    const { error } = await supabase.from('tracks').update({ duration_seconds: duration }).eq('id', song.id).eq('user_id', state.user.id);
    if (!error) { song.duration_seconds = duration; const cached = await idbGet(TRACK_STORE, trackKey(state.user.id, song.id)).catch(() => null); if (cached) await idbPut(TRACK_STORE, { ...cached, song }); renderTracks(); }
  } finally { state.durationSaveInFlight.delete(key); }
}
function updatePlayerControls() {
  updateMediaSessionState();
  $('#playPauseButton').textContent = state.isPlaying ? 'Ⅱ' : '▶';
  const title = state.currentTrack?.title || 'Nincs lejátszás';
  if ($('#playerTitle').textContent !== title) $('#playerTitle').textContent = title;
  if (!state.currentTrack) { $('#playerArtist').textContent = 'Válassz egy zenét'; setPlayerStatus('Készen áll'); }
  const showAudioHelp = !!(state.audioPlaybackBlocked || state.followAudioBlocked);
  $('#followNotice').classList.toggle('hidden', !state.followingOwnerId && !showAudioHelp);
  $('#followNoticeText').textContent = state.followingOwnerId ? 'Szinkronizált lejátszás aktív' : 'A telefon hangengedélye szükséges';
  $('#enableAudioButton').classList.toggle('hidden', !showAudioHelp);
  $('#leaveFollowButton').classList.toggle('hidden', !state.followingOwnerId);
  $('#lyricsButton').disabled = !state.currentTrack;
  $('#repeatButton').classList.toggle('active', state.repeatCurrent);
  $('#repeatButton').setAttribute('aria-pressed', String(state.repeatCurrent));
}
async function resumePlayback(publish = true) {
  if (!state.currentTrack) return;
  state.wantsPlayback = true;
  if (state.youtubeIframeActive && officialYoutubePlayer) {
    officialYoutubePlayer.playVideo?.();
    return;
  }
  if (state.nativeYoutubeActive) {
    if (!postNativeMediaMessage('nativeYoutubeControl', { action: 'play' })) {
      return failYoutubePlayback('Natív lejátszási hiba', 'Az Android-lejátszó nem érhető el.');
    }
    return;
  }
  setPlayerStatus(state.currentObjectUrl ? 'Helyi fájl · nincs adatforgalom' : 'Lejátszás');
  try {
    if (audio.src) updatePlayerTimer();
    if (!audio.src) {
      await playTrack(state.currentTrack, state.currentIndex, !!state.followingOwnerId);
      return;
    }
    await audio.play();
    state.audioPlaybackBlocked = false;
    state.isPlaying = true;
  } catch (error) {
    state.isPlaying = false;
    state.audioPlaybackBlocked = error?.name === 'NotAllowedError';
    setPlayerStatus('A lejátszás újabb érintést igényel');
    if (state.audioPlaybackBlocked) showToast('A telefon a hang indításához külön érintést kér. Nyomd meg a Hang engedélyezése gombot.', 'error');
    else showToast(`A lejátszás nem indult el: ${error.message || 'ismeretlen hiba'}`, 'error');
  }
  updatePlayerControls();
  if (publish && state.isPlaying) await publishHostSession();
}
async function pausePlayback(publish = true) {
  state.wantsPlayback = false;
  setPlayerStatus('Szüneteltetve');
  if (state.youtubeIframeActive && officialYoutubePlayer) officialYoutubePlayer.pauseVideo?.(); else if (state.nativeYoutubeActive) postNativeMediaMessage("nativeYoutubeControl", { action: "pause" }); else audio.pause();
  state.isPlaying = false; updatePlayerControls(); if (publish) await publishHostSession();
}
async function stopPlayback(publish = true) {
  setPlayerStatus('Leállítva');
  const previous = state.currentTrack;
  ++state.playSequence;
  clearInterval(state.playerTimer);
  state.wantsPlayback = false;
  releaseYoutube();
  audio.pause(); audio.removeAttribute('src'); audio.load();
  state.isPlaying = false; state.audioPlaybackBlocked = false; state.followAudioBlocked = false;
  const publication = publish && previous && !state.followingOwnerId ? publishHostSession(true, previous) : null;
  if (state.currentObjectUrl) { URL.revokeObjectURL(state.currentObjectUrl); state.currentObjectUrl = null; }
  if ($('#lyricsDialog').open) $('#lyricsDialog').close();
  state.currentTrack = null; state.currentIndex = -1; state.queue = [];
  $('#playerDock').classList.add('hidden'); $('#appShell').classList.remove('has-player');
  if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = null; } catch (_) {} }
  updatePlayerControls();
  await publication;
}
function togglePlayback() {
  if (!state.currentTrack || state.followingOwnerId) return;
  if (state.isPlaying) pausePlayback(); else resumePlayback();
}
function getCurrentTime() {
  return state.youtubeIframeActive && officialYoutubePlayer ? Number(officialYoutubePlayer.getCurrentTime?.() || 0) : state.nativeYoutubeActive ? Number(state.nativeYoutubePosition || 0) : (audio.currentTime || 0);
}
function getDuration() {
  return state.youtubeIframeActive && officialYoutubePlayer ? Number(officialYoutubePlayer.getDuration?.() || state.currentTrack?.duration_seconds || 0) : state.nativeYoutubeActive ? Number(state.nativeYoutubeDuration || state.currentTrack?.duration_seconds || 0) : (audio.duration || Number(state.currentTrack?.duration_seconds || 0));
}
function setCurrentTime(seconds, publish = true) {
  if (!Number.isFinite(Number(seconds))) return;
  if (state.youtubeIframeActive && officialYoutubePlayer) officialYoutubePlayer.seekTo?.(Math.max(0, Number(seconds)), true);
  else if (state.nativeYoutubeActive) { state.nativeYoutubePosition = Math.max(0, Math.min(Number(seconds), getDuration() || Number(seconds))); postNativeMediaMessage("nativeYoutubeControl", { action: "seek", seconds: state.nativeYoutubePosition }); }
  else if (Number.isFinite(audio.duration)) audio.currentTime = Math.max(0, Math.min(Number(seconds), audio.duration));
  if (publish) publishHostSession();
}
function updatePlayerTimer() {
  clearInterval(state.playerTimer);
  state.playerTimer = setInterval(() => {
    if (!state.currentTrack) return;
    const current = getCurrentTime(), total = getDuration();
    if (state.nativeYoutubeActive || state.youtubeIframeActive) updateLyricsPosition(current);
    if (!scrubbing && $('#currentTime').textContent !== formatTime(current)) $('#currentTime').textContent = formatTime(current);
    if ($('#totalTime').textContent !== formatTime(total)) $('#totalTime').textContent = formatTime(total);
    $('#seekSlider').max = Math.max(1, Math.floor(total * 10)); if (!scrubbing) $('#seekSlider').value = Math.floor(current * 10);
    if (total > 0 && state.currentTrack && !state.currentTrack.duration_seconds) saveDetectedDuration(state.currentTrack, total);
    if (state.nativeYoutubeActive && state.isPlaying && window.SharedMusicNative?.postMessage) {
      postNativeMediaMessage('nativeYoutubeControl', { action: 'position' });
    }
    if (window.SharedMusicNative?.postMessage && state.isPlaying && Number.isFinite(current)) {
      const wholeSecond = Math.floor(current);
      if (wholeSecond !== state.lastNativeMediaPositionSecond) {
        state.lastNativeMediaPositionSecond = wholeSecond;
        postNativeMediaMessage('position', { positionSeconds: current, durationSeconds: total });
      }
    }
    if ('mediaSession' in navigator && total > 0 && Number.isFinite(current) && state.isPlaying) {
      try { navigator.mediaSession.setPositionState({ duration: total, playbackRate: 1, position: Math.min(total, Math.max(0, current)) }); } catch (_) {}
    }
  }, 350);
}
function setVolume(value) {
  state.volume = Math.max(0, Math.min(100, Number(value) || 0));
  localStorage.setItem('sharedmusic.volume', String(state.volume));
  $('#volumeValue').textContent = `${state.volume}%`;
  applyVolume();
}
window.addEventListener('sharedmusic-native-media-action', event => {
  const action = event.detail?.action;
  const positionMs = Number(event.detail?.positionMs || 0);
  if (!window.SharedMusicNative?.postMessage) return;
  if (action === 'play') { if (!state.followingOwnerId) resumePlayback(); }
  else if (action === 'pause') { if (!state.followingOwnerId) pausePlayback(); }
  else if (action === 'stop') { if (!state.followingOwnerId) stopPlayback(); }
  else if (action === 'nexttrack') { if (!state.followingOwnerId) playNext(); }
  else if (action === 'previoustrack') { if (!state.followingOwnerId) playRelative(-1); }
  else if (action === 'seekto') { if (!state.followingOwnerId) setCurrentTime(positionMs / 1000, true); }
  else if (action === 'seekbackward') { if (!state.followingOwnerId) setCurrentTime(Math.max(0, getCurrentTime() - 10), true); }
  else if (action === 'seekforward') { if (!state.followingOwnerId) setCurrentTime(Math.min(getDuration() || Infinity, getCurrentTime() + 10), true); }
});
if ('mediaSession' in navigator) {
  const actions = {
    play: () => { if (!state.followingOwnerId) return resumePlayback(); },
    pause: () => { if (!state.followingOwnerId) return pausePlayback(); },
    stop: () => { if (!state.followingOwnerId) return stopPlayback(); },
    nexttrack: () => playNext(), previoustrack: () => playRelative(-1),
    seekto: details => { if (!state.followingOwnerId) setCurrentTime(details.seekTime, true); },
    seekbackward: details => { if (!state.followingOwnerId) setCurrentTime(Math.max(0, getCurrentTime() - (details.seekOffset || 10)), true); },
    seekforward: details => { if (!state.followingOwnerId) setCurrentTime(Math.min(getDuration() || Infinity, getCurrentTime() + (details.seekOffset || 10)), true); }
  };
  for (const [name, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(name, handler); } catch (_) {}
  }
}
$('#collapsePlayer').addEventListener('click', event => {
  const compact = $('#playerDock').classList.toggle('compact');
  event.currentTarget.textContent = compact ? '⌃' : '⌄';
  event.currentTarget.setAttribute('aria-expanded', String(!compact));
  event.currentTarget.setAttribute('aria-label', compact ? 'Lejátszó kibontása' : 'Lejátszó összecsukása');
});
if ('ResizeObserver' in window) {
  new ResizeObserver(([entry]) => {
    $('#appShell').style.setProperty('--dock-height', entry.target.offsetHeight + 'px');
  }).observe($('#playerDock'));
}
$('#playPauseButton').addEventListener('click', togglePlayback);
$('#previousButton').addEventListener('click', () => playRelative(-1));
$('#nextButton').addEventListener('click', () => playNext());
$('#playerClose').addEventListener('click', () => stopPlayback());
$('#stopButton').addEventListener('click', async () => {
  if (!state.currentTrack || state.followingOwnerId) return;
  await resetPlayback();
});
$('#repeatButton').addEventListener('click', async () => {
  if (state.followingOwnerId) return;
  state.repeatCurrent = !state.repeatCurrent; localStorage.setItem('sharedmusic.repeat', String(state.repeatCurrent));
  updatePlayerControls(); await publishHostSession();
});
$('#volumeSlider').addEventListener('input', event => setVolume(event.target.value));
$('#volumeButton').addEventListener('click', () => {
  state.muted = !state.muted; applyVolume();
  $('#volumeButton').textContent = state.muted ? '🔇' : '♫';
  showToast(state.muted ? 'Hang némítva.' : 'Hang visszakapcsolva.');
});
let scrubbing = false;
$('#seekSlider').addEventListener('input', event => {
  scrubbing = true;
  $('#currentTime').textContent = formatTime(event.target.value / 10);
});
$('#seekSlider').addEventListener('pointercancel', () => { scrubbing = false; });
$('#seekSlider').addEventListener('change', event => {
  scrubbing = false;
  setCurrentTime(Number(event.target.value) / 10);
});
window.addEventListener('sharedmusic-native-player', async event => {
  const detail = event.detail || {};
  if (!state.nativeYoutubeActive || detail.sequence !== state.playSequence) return;
  if (detail.event === 'fallback' || (detail.event === 'error' && detail.retryable)) {
    if (Number.isFinite(detail.position)) state.nativeYoutubePosition = detail.position;
    confirmYoutubePlayback(false);
  }
  if (detail.event === 'fallback') setPlayerStatus('YouTube · hangformátum váltása…');
  if (detail.event === 'ready') setPlayerStatus(state.wantsPlayback ? 'YouTube · csak hang' : 'Szüneteltetve');
  if (detail.event === 'ready' || detail.event === 'state' || detail.event === 'position') {
    state.nativeYoutubePosition = Number(detail.position || 0);
    if (Number(detail.duration) > 0) state.nativeYoutubeDuration = Number(detail.duration);
    if (detail.event !== 'position') {
      if (detail.event === 'state' && detail.playing && state.wantsPlayback) setPlayerStatus('YouTube · csak hang');
      confirmYoutubePlayback(detail.playing);
      updatePlayerTimer();
    }
  }
  if (detail.event === 'ended') { releaseYoutube(); state.isPlaying = false; onTrackEnded(); }
  if (detail.event === 'error') {
    const request = state.playSequence;
    const recovery = state.youtubeRecovery;
    if (detail.retryable && recovery) {
      // Older WebViews can receive the HTTP status only in the exception text.
      recovery.forbidden ||= detail.forbidden === true ||
        /InvalidResponseCodeException:\s*Response code:\s*403\b/i.test(detail.message || '');
      if (state.nextClient > 0) {
        setPlayerStatus('YouTube · hangforrás újrapróbálása…');
        try { await startNativeStream(state.currentTrack, request, state.nextClient, recovery.refreshed); return; }
        catch (error) {
          if (request !== state.playSequence || recovery !== state.youtubeRecovery) return;
          if (!detail.message) detail.message = error.message;
        }
      }
      // A signed URL can expire. Re-resolve once, without restarting the client loop.
      if (recovery.forbidden && !recovery.refreshed) {
        recovery.refreshed = true;
        setPlayerStatus('YouTube · hangforrás frissítése…');
        try { await startNativeStream(state.currentTrack, request, 0, true); return; }
        catch (error) {
          if (request !== state.playSequence || recovery !== state.youtubeRecovery) return;
        }
      }
      if (recovery.forbidden) detail.message = 'A YouTube megtagadta a hangfolyam elérését (HTTP 403).';
    }
    await failYoutubePlayback('Natív lejátszási hiba', detail.message || 'Lejátszási hiba');
  }
});
audio.addEventListener('loadedmetadata', async () => {
  if (!state.currentTrack || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const song = state.currentTrack;
  if (String(song.user_id) === String(state.user?.id) && song.id && !song.duration_seconds && navigator.onLine) {
    await saveDetectedDuration(song, audio.duration);
  }
});
audio.addEventListener('timeupdate', () => {
  if (!scrubbing && audio.src && !state.nativeYoutubeActive && !state.youtubeIframeActive) {
    $('#currentTime').textContent = formatTime(audio.currentTime); $('#totalTime').textContent = formatTime(audio.duration);
    if (Number.isFinite(audio.duration)) { $('#seekSlider').max = Math.max(1, Math.floor(audio.duration * 10)); $('#seekSlider').value = Math.floor(audio.currentTime * 10); }
  }
  updateLyricsPosition(getCurrentTime());
});
audio.addEventListener('play', () => { if (state.nativeYoutubeActive || state.youtubeIframeActive || !audio.src) return; state.isPlaying = true; updatePlayerControls(); });
audio.addEventListener('pause', () => { if (state.nativeYoutubeActive || state.youtubeIframeActive || !audio.src) return; state.isPlaying = false; updatePlayerControls(); });
function onTrackEnded() {
  if (!state.currentTrack) return;
  if (state.followingOwnerId) {
    clearInterval(state.playerTimer);
    state.waitingForHost = true;
    state.isPlaying = state.wantsPlayback = false;
    updatePlayerControls();
    setPlayerStatus('Várakozás a megosztóra…');
    pollListening();
    return;
  }
  if (state.repeatCurrent) return playTrack(state.currentTrack, state.currentIndex);
  const tracks = getVisibleTracks();
  if (!tracks.length) return resetPlayback();
  playNext(tracks);
}
audio.addEventListener('ended', onTrackEnded);
audio.addEventListener('error', () => {
  if (Number(state.nativeYoutubeSourceRetryUntil || 0) > Date.now()) return;
  if (!state.currentTrack || !navigator.onLine || !audio.src) return;
  if (state.audioAutoRetryCount < 2) {
    state.audioAutoRetryCount++;
    const song = state.currentTrack, index = state.currentIndex, following = !!state.followingOwnerId;
    setPlayerStatus(`Hangforrás-hiba · automatikus újrapróbálás (${state.audioAutoRetryCount}/2)`);
    const request = state.playSequence, retry = state.audioAutoRetryCount;
    const position = audio.currentTime || 0;
    setTimeout(() => {
      if (request === state.playSequence && state.wantsPlayback && state.currentTrack === song)
        playTrack(song, index, following, { position, playing: true }, retry);
    }, 400);
  } else showToast('A hangforrás nem érhető el vagy a böngésző nem támogatja a formátumát.', 'error');
});
function playRelative(delta, tracks = null) {
  if (state.followingOwnerId) return;
  state.queue = tracks || getVisibleTracks();
  if (!state.queue.length) return;
  const currentId = String(state.currentTrack?.id || '');
  const list = state.queue;
  let index = list.findIndex(song => String(song.id) === currentId);
  if (index < 0) index = state.currentIndex;
  let next = index + delta;
  if (next < 0) next = list.length - 1;
  if (next >= list.length) next = 0;
  state.currentIndex = next; playTrack(list[next], next);
}
function playNext(tracks) { playRelative(1, Array.isArray(tracks) ? tracks : null); }

// --- Navigáció és megerősítések ---
$$('.nav-item').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
$('#profileShortcut').addEventListener('click', () => setView('profileView'));

// A Megjelenítés menü mindig a kijelzőn belül marad. Fix pozícióval és a
// nyitó gomb tényleges helyzetéből számított bal/felső koordinátákkal dolgozunk.
const columnsMenu = $('.columns-menu');
if (columnsMenu) {
  const columnsSummary = $('summary', columnsMenu);
  const columnsPopover = $('.columns-popover', columnsMenu);
  const placeColumnsPopover = () => {
    if (!columnsMenu.open || !columnsSummary || !columnsPopover) return;
    const anchor = columnsSummary.getBoundingClientRect();
    const margin = 12;
    const width = Math.min(columnsPopover.getBoundingClientRect().width || 180, window.innerWidth - margin * 2);
    const height = columnsPopover.getBoundingClientRect().height;
    const left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin));
    let top = anchor.bottom + 8;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, anchor.top - height - 8);
    columnsPopover.style.left = `${Math.round(left)}px`;
    columnsPopover.style.top = `${Math.round(top)}px`;
  };
  columnsMenu.addEventListener('toggle', () => {
    if (columnsMenu.open) requestAnimationFrame(placeColumnsPopover);
  });
  window.addEventListener('resize', placeColumnsPopover, { passive: true });
  window.addEventListener('scroll', placeColumnsPopover, { passive: true, capture: true });
}
function confirmAction(title, message, confirmLabel = 'Megerősítés', confirmStyle = 'danger', cancelLabel = 'Mégse') {
  return new Promise(resolve => {
    $('#confirmTitle').textContent = title; $('#confirmMessage').textContent = message;
    const dialog = $('#confirmDialog');
    const confirmButton = $('#confirmOk');
    const cancelButton = $('#confirmDialog button[value="cancel"]');
    const oldConfirmText = confirmButton.textContent, oldConfirmClass = confirmButton.className;
    const oldCancelText = cancelButton.textContent;
    dialog.returnValue = '';
    confirmButton.textContent = confirmLabel; confirmButton.className = `button ${confirmStyle}`;
    cancelButton.textContent = cancelLabel;
    const done = () => {
      confirmButton.textContent = oldConfirmText; confirmButton.className = oldConfirmClass;
      cancelButton.textContent = oldCancelText;
      resolve(dialog.returnValue === 'ok');
    };
    dialog.addEventListener('close', done, { once: true }); dialog.showModal();
  });
}
$('#confirmDialog').addEventListener('close', () => { if (state.listeningPromptQueue.length) setTimeout(promptNextListeningRequest, 100); });
$$('[data-close-dialog]').forEach(button => button.addEventListener('click', () => $('#' + button.dataset.closeDialog).close()));
window.addEventListener('online', async () => {
  if (state.localOnly) return;
  if (!cloudAvailable) return location.reload();
  setOnline(true, 'Online');
  if (state.user) {
    state.offlineMode = false; $('#offlineHint').classList.add('hidden');
    try { await loadProfile(); await loadOwnTracks(); await refreshSocialData(); clearInterval(state.presenceTimer); clearInterval(state.requestTimer); clearInterval(state.sessionTimer); state.presenceTimer = setInterval(updatePresence, 4000); state.requestTimer = setInterval(refreshSocialDataQuietly, 2500); state.sessionTimer = setInterval(pollListening, 2500); }
    catch (error) { state.offlineMode = true; setOnline(false, 'Nem elérhető'); $('#offlineHint').classList.remove('hidden'); showToast(`A kapcsolat visszatért, de a felhő még nem elérhető: ${error.message}`, 'error'); }
  }
});
window.addEventListener('offline', async () => {
  setOnline(false, 'Offline'); state.offlineMode = true; $('#offlineHint').classList.remove('hidden');
  if (state.user) {
    if (!isOwnLibrary()) { state.libraryOwner = null; $('#libraryTitle').textContent = 'Zenéim'; $('#libraryOwnerLabel').textContent = 'Saját könyvtár'; $('#friendLibraryActions').classList.add('hidden'); }
    state.tracks = await loadCachedOwnTracks(); state.cachedOwnTracks = true; await refreshDownloadedKeys(); renderTracks();
  }
  clearInterval(state.presenceTimer); clearInterval(state.requestTimer); clearInterval(state.sessionTimer);
});

const { data: initialSession } = await supabase.auth.getSession();
if (initialSession.session?.user) {
  try { await startApp(initialSession.session.user); }
  catch (error) { showToast(`Betöltési hiba: ${error.message}`, 'error'); }
} else setAuthVisible(true);
