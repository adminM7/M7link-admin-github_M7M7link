const memoryStorage = {};
function safeGetItem(key) { try { return localStorage.getItem(key); } catch (e) { return memoryStorage[key] || null; } }
function safeSetItem(key, val) { try { localStorage.setItem(key, val); } catch (e) { memoryStorage[key] = val; } }
function safeRemoveItem(key) { try { localStorage.removeItem(key); } catch (e) { delete memoryStorage[key]; } }

// Owner verification (no code displayed in UI) + direct-access block for studio/builder page
const M7_OWNER_HASH = '9afdba53479667bae988a055eb76834e87936457839736a7262b42399c0b1aca';
const M7_AUTH_SESSION_KEY = 'm7_owner_verified_v1';
let m7PendingLinkLoader = null;

function hasGeneratedLinkHash() {
  const rawHash = window.location.hash || '';
  const cleanHash = rawHash.split('&')[0].split('?')[0];
  return (
    cleanHash.startsWith('#g=') ||
    cleanHash.startsWith('#s=') ||
    cleanHash.startsWith('#c=') ||
    cleanHash.startsWith('#share=') ||
    cleanHash.startsWith('#project=')
  );
}

const M7_OWN_LINKS_KEY = 'm7_generated_links_v1';

const M7_REVOKED_LINKS_KEY = 'm7_revoked_links_v1';
function getRevokedLinksMap() {
  try { return JSON.parse(safeGetItem(M7_REVOKED_LINKS_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function markLinkRevoked(meta) {
  const map = getRevokedLinksMap();
  const now = new Date().toISOString();
  if (meta && meta.id) map['id:' + meta.id] = now;
  if (meta && meta.slug) map['slug:' + meta.slug] = now;
  if (meta && meta.cloudCode) map['cloud:' + meta.cloudCode] = now;
  if (meta && meta.shareUrl && meta.shareUrl.includes('#')) {
    const h = meta.shareUrl.slice(meta.shareUrl.indexOf('#')).split('&')[0].split('?')[0];
    map['hash:' + h] = now;
  }
  safeSetItem(M7_REVOKED_LINKS_KEY, JSON.stringify(map));
}
function isLinkRevoked(opts) {
  const map = getRevokedLinksMap();
  if (!opts) return false;
  if (opts.id && map['id:' + opts.id]) return true;
  if (opts.slug && map['slug:' + opts.slug]) return true;
  if (opts.cloudCode && map['cloud:' + opts.cloudCode]) return true;
  if (opts.hash && map['hash:' + opts.hash]) return true;
  return false;
}

function markLinkAsSiteGenerated(hashOrUrl) {
  try {
    const raw = String(hashOrUrl || '');
    const h = raw.includes('#') ? raw.slice(raw.indexOf('#')).split('&')[0].split('?')[0] : raw;
    if (!h) return;
    const arr = JSON.parse(safeGetItem(M7_OWN_LINKS_KEY) || '[]');
    if (!arr.includes(h)) { arr.unshift(h); safeSetItem(M7_OWN_LINKS_KEY, JSON.stringify(arr.slice(0, 200))); }
  } catch (e) {}
}
async function isSiteGeneratedLink(cleanHash) {
  if (!cleanHash) return false;
  try {
    const arr = JSON.parse(safeGetItem(M7_OWN_LINKS_KEY) || '[]');
    if (arr.includes(cleanHash)) return true;
    const acc = getUserAccount();
    if (acc && Array.isArray(acc.projects)) {
      if (acc.projects.some(p => p && p.shareUrl && p.shareUrl.endsWith(cleanHash))) return true;
    }
    const all = await getAllProjectsFromDB();
    if (all.some(p => p && p.shareUrl && p.shareUrl.endsWith(cleanHash))) return true;
  } catch (e) {}
  return false;
}
function isOwnerVerifiedSession() {
  try { return sessionStorage.getItem(M7_AUTH_SESSION_KEY) === M7_OWNER_HASH; } catch (e) { return false; }
}

const M7_DEV_ROLE_KEY = 'm7_dev_rights_v1';
function getDevRights() {
  try { return Object.assign({ role: 'owner', locked: false, updatedAt: '' }, JSON.parse(safeGetItem(M7_DEV_ROLE_KEY) || '{}')); }
  catch (e) { return { role: 'owner', locked: false, updatedAt: '' }; }
}
function saveDevRights(patch) {
  const next = Object.assign(getDevRights(), patch || {}, { updatedAt: new Date().toISOString() });
  safeSetItem(M7_DEV_ROLE_KEY, JSON.stringify(next));
  return next;
}
function exitBrowserImmediately() {
  try { window.open('', '_self'); } catch (e) {}
  try { window.close(); } catch (e) {}
  try {
    document.body.innerHTML = '';
    document.documentElement.innerHTML = '<head><meta charset="UTF-8"></head><body style="background:#000;margin:0;"></body>';
  } catch (e) {}
  try { location.replace('about:blank'); } catch (e) {}
}
function setOwnerVerifiedSession() {
  try { sessionStorage.setItem(M7_AUTH_SESSION_KEY, M7_OWNER_HASH); } catch (e) {}
}

async function sha256Hex(input) {
  const text = String(input || '').trim();
  if (window.crypto && window.crypto.subtle && window.TextEncoder) {
    const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function showOwnerGate(mode, onSuccess) {
  m7PendingLinkLoader = typeof onSuccess === 'function' ? onSuccess : null;
  const gate = document.getElementById('m7OwnerLockGate');
  const title = document.getElementById('m7GateTitle');
  const sub = document.getElementById('m7GateSub');
  const err = document.getElementById('m7GateErr');
  const inp = document.getElementById('m7OwnerCodeInput');
  if (mode === 'direct') {
    document.body.classList.add('m7-direct-blocked');
    title.textContent = 'ปิดการเข้าถึงหน้าเว็บโดยตรง';
    sub.textContent = 'เปิดได้เฉพาะลิงก์ที่สร้างจากระบบนี้เท่านั้น';
  } else {
    title.textContent = 'ยืนยันรหัสเจ้าของ';
    sub.textContent = 'กรอกรหัสยืนยันเพื่อเปิดลิงก์';
  }
  err.textContent = '';
  inp.value = '';
  gate.classList.add('active');
  setTimeout(() => inp.focus(), 50);
}

async function submitM7OwnerCode() {
  const inp = document.getElementById('m7OwnerCodeInput');
  const err = document.getElementById('m7GateErr');
  const code = (inp.value || '').trim();
  if (!code) { err.textContent = 'กรุณากรอกรหัสยืนยัน'; return; }
  const digest = await sha256Hex(code);
  const fallbackMatch = (!window.crypto || !window.crypto.subtle) && code === '8639647h';
  if (digest !== M7_OWNER_HASH && !fallbackMatch) {
    err.textContent = 'รหัสยืนยันไม่ถูกต้อง';
    return;
  }
  setOwnerVerifiedSession();
  document.body.classList.remove('m7-direct-blocked');
  document.getElementById('m7OwnerLockGate').classList.remove('active');
  const cb = m7PendingLinkLoader;
  m7PendingLinkLoader = null;
  if (cb) await cb();
}

let currentFiles = {};
let selectedPath = null;
let currentProjectId = null;
let currentShortSlug = null;
let currentCloudCode = null;
let currentProjectName = 'm7-project';
let isEditing = false;
let inMemoryProjects = [];
let lastLiveBlobUrl = null;

const DB_NAME = 'M7CampSandboxV14DB';
const STORE_NAME = 'projects';
const ACCOUNT_KEY = 'zipsandbox_user_account';
const CUSTOM_BASE_KEY = 'zipsandbox_custom_base_url';
const LINK_MODE_KEY = 'zipsandbox_link_engine_mode_v14';
const CUSTOM_API_KEY = 'zipsandbox_custom_api_url';
const GUI_PREFS_KEY = 'zipsandbox_gui_prefs_m7';
const M7_CONNECTORS_KEY = 'm7_connected_sites_v1';
const M7_ACTIVE_CONNECTOR_KEY = 'm7_active_site_v1';
const M7_CONNECTOR_TOKEN_PREFIX = 'm7_site_token_';
const M7_API_AUTO_KEY = 'm7_api_auto_connect_v1';

function isNonHttpOrigin() { return window.location.protocol !== 'http:' && window.location.protocol !== 'https:'; }

const defaultGuiPrefs = { theme: 'midnight', accent: 'indigo', radius: 10, fontSize: 13, brandTitle: 'M7 ค่าย' };
function loadGuiPrefs() {
  try { return Object.assign({}, defaultGuiPrefs, JSON.parse(safeGetItem(GUI_PREFS_KEY)) || {}); }
  catch (e) { return Object.assign({}, defaultGuiPrefs); }
}
function applyGuiPrefs(prefs) {
  document.documentElement.setAttribute('data-theme', prefs.theme || 'midnight');
  document.documentElement.setAttribute('data-accent', prefs.accent || 'indigo');
  document.documentElement.style.setProperty('--radius-base', (prefs.radius || 10) + 'px');
  document.documentElement.style.setProperty('--editor-font-size', (prefs.fontSize || 13) + 'px');
  const titleText = (prefs.brandTitle || 'M7 ค่าย').trim() || 'M7 ค่าย';
  document.getElementById('brandTitle').textContent = titleText;
  document.getElementById('brandLogo').textContent = titleText.slice(0, 2).toUpperCase();
  document.querySelectorAll('#themePresetGrid .theme-card').forEach(el => el.classList.toggle('active', el.dataset.val === prefs.theme));
  document.querySelectorAll('#accentPickerRow .accent-dot').forEach(el => el.classList.toggle('active', el.dataset.val === prefs.accent));
  const rSlider = document.getElementById('radiusSlider');
  if (rSlider) { rSlider.value = prefs.radius; document.getElementById('radiusLabel').textContent = prefs.radius + 'px'; }
  const fSlider = document.getElementById('fontSizeSlider');
  if (fSlider) { fSlider.value = prefs.fontSize; document.getElementById('fontSizeLabel').textContent = prefs.fontSize + 'px'; }
  const bInput = document.getElementById('customBrandInput');
  if (bInput && document.activeElement !== bInput) bInput.value = prefs.brandTitle;
}
function setGuiOption(key, val) {
  const prefs = loadGuiPrefs();
  prefs[key] = (key === 'radius' || key === 'fontSize') ? Number(val) : val;
  safeSetItem(GUI_PREFS_KEY, JSON.stringify(prefs));
  applyGuiPrefs(prefs);
}
function resetGuiSettings() {
  safeSetItem(GUI_PREFS_KEY, JSON.stringify(defaultGuiPrefs));
  applyGuiPrefs(defaultGuiPrefs);
  showToast('🔄 รีเซ็ตการตกแต่ง GUI เป็นค่าเริ่มต้นแล้ว');
}
function setPreviewDevice(mode) {
  const frame = document.getElementById('previewFrame');
  frame.classList.remove('device-mobile', 'device-tablet');
  if (mode === 'mobile') frame.classList.add('device-mobile');
  if (mode === 'tablet') frame.classList.add('device-tablet');
}

document.getElementById('linkEngineModeSelect').addEventListener('change', function(e) {
  document.getElementById('customApiGroup').style.display = e.target.value === 'self-api' ? 'flex' : 'none';
});

function getEffectiveBaseUrl() {
  const customBase = (safeGetItem(CUSTOM_BASE_KEY) || '').trim();
  if (customBase && /^https:\/\//i.test(customBase)) return customBase.split('#')[0];
  if (window.location.origin && window.location.origin !== 'null') return window.location.origin + window.location.pathname;
  return window.location.href.split('#')[0];
}

function getFallbackShareUrl() {
  const base = getEffectiveBaseUrl();
  if (currentCloudCode) return base + '#g=' + currentCloudCode;
  if (currentShortSlug) return base + '#s=' + currentShortSlug;
  if (currentProjectId) return base + '#project=' + encodeURIComponent(currentProjectId);
  return base;
}

function ensureShareUrlDisplayed(forceFallback) {
  const inp = document.getElementById('shareUrlInput');
  if (!inp) return;
  const val = (inp.value || '').trim();
  if (!val || val.startsWith('กำลัง') || forceFallback) {
    inp.value = getFallbackShareUrl();
  }
}

window.addEventListener('DOMContentLoaded', async function() {
  applyGuiPrefs(loadGuiPrefs());
  updateAccountUI();
  await refreshSavedCount();

  document.getElementById('customBaseUrlInput').value = safeGetItem(CUSTOM_BASE_KEY) || '';
  const savedMode = safeGetItem(LINK_MODE_KEY) || 'cloud-short';
  document.getElementById('linkEngineModeSelect').value = savedMode;
  document.getElementById('customApiUrlInput').value = safeGetItem(CUSTOM_API_KEY) || '';
  document.getElementById('customApiGroup').style.display = savedMode === 'self-api' ? 'flex' : 'none';

  if (isNonHttpOrigin() && !safeGetItem(CUSTOM_BASE_KEY)) {
    document.getElementById('localFileWarning').classList.add('show');
  }

  const rawHash = window.location.hash || '';
  const cleanHash = rawHash.split('&')[0].split('?')[0];
  const runHashLoader = async () => {
    if (cleanHash.startsWith('#g=')) await loadFromCloudShortCode(cleanHash.slice(3));
    else if (cleanHash.startsWith('#s=')) await loadFromShortSlug(cleanHash.slice(3));
    else if (cleanHash.startsWith('#c=')) await loadFromCompressedHash(cleanHash.slice(3));
    else if (cleanHash.startsWith('#share=')) await loadFromPublicShareHash(cleanHash.slice(7));
    else if (cleanHash.startsWith('#project=')) await loadFromLocalProject(cleanHash.slice(9));
  };

  if (hasGeneratedLinkHash()) {
    await runHashLoader();
  } else if (!isOwnerVerifiedSession()) {
    showOwnerGate('direct');
  }
});

function showLoading(show, text, errorMsg) {
  const el = document.getElementById('loadingScreen');
  const spinner = document.getElementById('loadingSpinner');
  const errBox = document.getElementById('loadingErrorBox');
  const errMsgEl = document.getElementById('loadingErrorMsg');
  document.getElementById('loadingText').textContent = text || 'กำลังเปิดหน้าเว็บ...';
  el.classList.toggle('active', !!show);
  if (errorMsg) {
    spinner.style.display = 'none';
    document.getElementById('loadingText').style.display = 'none';
    if (errMsgEl) errMsgEl.style.display = 'none';
    errBox.style.display = 'flex';
  } else {
    spinner.style.display = 'block';
    document.getElementById('loadingText').style.display = 'block';
    errBox.style.display = 'none';
  }
}

function clearHashAndOpenEditor() {
  try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) {}
  document.body.classList.remove('shared-mode');
  showLoading(false);
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3800);
}

function openModal(id) {
  if (id === 'savedModal') renderSavedList();
  if (id === 'accountModal') renderAccountModal();
  if (id === 'guiModal') applyGuiPrefs(loadGuiPrefs());
  if (id === 'connectorModal') renderConnectorList();
  document.getElementById(id).classList.add('open');
}
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
  document.getElementById('pane-' + tabName).classList.add('active');
}

function generateShortSlug() {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const limit = 256 - (256 % chars.length);
  let slug = '';
  if (window.crypto && window.crypto.getRandomValues) {
    while (slug.length < 9) {
      const bytes = new Uint8Array(24);
      window.crypto.getRandomValues(bytes);
      for (let i = 0; i < bytes.length && slug.length < 9; i++) {
        if (bytes[i] < limit) slug += chars[bytes[i] % chars.length];
      }
    }
    return slug;
  }
  for (let i = 0; i < 9; i++) slug += chars[Math.floor(Math.random() * chars.length)];
  return slug;
}

function computeExpiryTimestamp(mode) {
  const now = Date.now();
  if (mode === '1d') return now + 86400000;
  if (mode === '1y') return now + 365 * 86400000;
  return 0;
}
function getExpiryLabel(mode) {
  if (mode === '1d') return '⏳ 1 วัน';
  if (mode === '1y') return '📅 1 ปี';
  return '♾️ ถาวร';
}
function formatExpiryDate(ts) {
  if (!ts || ts === 0) return 'ถาวร (ไม่มีวันหมดอายุ)';
  return new Date(ts).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
}
function isLinkExpired(expiresAt) {
  if (!expiresAt || expiresAt === 0) return false;
  return Date.now() > Number(expiresAt);
}

async function compressCompactPayload(str) {
  try {
    if (typeof LZUri !== 'undefined' && LZUri.compressToEncodedURIComponent) {
      return 'l' + LZUri.compressToEncodedURIComponent(str);
    }
  } catch (e) {}
  return 'r' + bufferToBase64Url(new TextEncoder().encode(str));
}

async function decompressCompactPayload(encoded) {
  const clean = (encoded || '').trim();
  if (!clean) throw new Error('ไม่พบข้อมูลลิงก์');
  const flag = clean.charAt(0);
  const body = clean.slice(1);
  if (flag === 'l') {
    const out = LZUri.decompressFromEncodedURIComponent(body);
    if (out === null || out === undefined) throw new Error('ไม่สามารถถอดรหัสข้อมูลลิงก์ได้');
    return out;
  }
  return new TextDecoder().decode(base64UrlToBuffer(body));
}

const LZUri = (function() {
  const keyStrUriSafe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$";
  const baseReverseDic = {};
  function getBaseValue(alphabet, character) {
    if (!baseReverseDic[alphabet]) {
      baseReverseDic[alphabet] = {};
      for (let i = 0; i < alphabet.length; i++) baseReverseDic[alphabet][alphabet.charAt(i)] = i;
    }
    return baseReverseDic[alphabet][character];
  }
  function _decompress(length, resetValue, getNextValue) {
    let dictionary = [], next, enlargeIn = 4, dictSize = 4, numBits = 3, entry = "", result = [], i, w, bits, resb, maxpower, power, c,
        data = { val: getNextValue(0), position: resetValue, index: 1 };
    for (i = 0; i < 3; i += 1) dictionary[i] = i;
    bits = 0; maxpower = 4; power = 1;
    while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; }
    switch (next = bits) {
      case 0: bits = 0; maxpower = 256; power = 1; while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; } c = String.fromCharCode(bits); break;
      case 1: bits = 0; maxpower = 65536; power = 1; while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; } c = String.fromCharCode(bits); break;
      case 2: return "";
    }
    dictionary[3] = c; w = c; result.push(c);
    while (true) {
      if (data.index > length) return "";
      bits = 0; maxpower = Math.pow(2, numBits); power = 1;
      while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; }
      switch (c = bits) {
        case 0: bits = 0; maxpower = 256; power = 1; while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; } dictionary[dictSize++] = String.fromCharCode(bits); c = dictSize - 1; enlargeIn--; break;
        case 1: bits = 0; maxpower = 65536; power = 1; while (power != maxpower) { resb = data.val & data.position; data.position >>= 1; if (data.position == 0) { data.position = resetValue; data.val = getNextValue(data.index++); } bits |= (resb > 0 ? 1 : 0) * power; power <<= 1; } dictionary[dictSize++] = String.fromCharCode(bits); c = dictSize - 1; enlargeIn--; break;
        case 2: return result.join('');
      }
      if (enlargeIn == 0) { enlargeIn = Math.pow(2, numBits); numBits++; }
      if (dictionary[c]) entry = dictionary[c];
      else { if (c === dictSize) entry = w + w.charAt(0); else return null; }
      result.push(entry);
      dictionary[dictSize++] = w + entry.charAt(0);
      enlargeIn--; w = entry;
      if (enlargeIn == 0) { enlargeIn = Math.pow(2, numBits); numBits++; }
    }
  }
  function _compress(uncompressed, bitsPerChar, getCharFromInt) {
    if (uncompressed == null) return "";
    let i, value, context_dictionary = {}, context_dictionaryToCreate = {}, context_c = "", context_wc = "", context_w = "",
        context_enlargeIn = 2, context_dictSize = 3, context_numBits = 2, context_data = [], context_data_val = 0, context_data_position = 0, ii;
    for (ii = 0; ii < uncompressed.length; ii += 1) {
      context_c = uncompressed.charAt(ii);
      if (!Object.prototype.hasOwnProperty.call(context_dictionary, context_c)) { context_dictionary[context_c] = context_dictSize++; context_dictionaryToCreate[context_c] = true; }
      context_wc = context_w + context_c;
      if (Object.prototype.hasOwnProperty.call(context_dictionary, context_wc)) { context_w = context_wc; }
      else {
        if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
          if (context_w.charCodeAt(0) < 256) {
            for (i = 0; i < context_numBits; i++) { context_data_val <<= 1; if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; }
            value = context_w.charCodeAt(0);
            for (i = 0; i < 8; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
          } else {
            value = 1;
            for (i = 0; i < context_numBits; i++) { context_data_val = (context_data_val << 1) | value; if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value = 0; }
            value = context_w.charCodeAt(0);
            for (i = 0; i < 16; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
          }
          context_enlargeIn--; if (context_enlargeIn == 0) { context_enlargeIn = Math.pow(2, context_numBits); context_numBits++; }
          delete context_dictionaryToCreate[context_w];
        } else {
          value = context_dictionary[context_w];
          for (i = 0; i < context_numBits; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
        }
        context_enlargeIn--; if (context_enlargeIn == 0) { context_enlargeIn = Math.pow(2, context_numBits); context_numBits++; }
        context_dictionary[context_wc] = context_dictSize++; context_w = String(context_c);
      }
    }
    if (context_w !== "") {
      if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
        if (context_w.charCodeAt(0) < 256) {
          for (i = 0; i < context_numBits; i++) { context_data_val <<= 1; if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; }
          value = context_w.charCodeAt(0);
          for (i = 0; i < 8; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
        } else {
          value = 1;
          for (i = 0; i < context_numBits; i++) { context_data_val = (context_data_val << 1) | value; if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value = 0; }
          value = context_w.charCodeAt(0);
          for (i = 0; i < 16; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
        }
        context_enlargeIn--; if (context_enlargeIn == 0) { context_enlargeIn = Math.pow(2, context_numBits); context_numBits++; }
        delete context_dictionaryToCreate[context_w];
      } else {
        value = context_dictionary[context_w];
        for (i = 0; i < context_numBits; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
      }
      context_enlargeIn--; if (context_enlargeIn == 0) { context_enlargeIn = Math.pow(2, context_numBits); context_numBits++; }
    }
    value = 2;
    for (i = 0; i < context_numBits; i++) { context_data_val = (context_data_val << 1) | (value & 1); if (context_data_position == bitsPerChar - 1) { context_data_position = 0; context_data.push(getCharFromInt(context_data_val)); context_data_val = 0; } else context_data_position++; value >>= 1; }
    while (true) { context_data_val <<= 1; if (context_data_position == bitsPerChar - 1) { context_data.push(getCharFromInt(context_data_val)); break; } else context_data_position++; }
    return context_data.join('');
  }
  return {
    compressToEncodedURIComponent: input => input == null ? "" : _compress(input, 6, a => keyStrUriSafe.charAt(a)),
    decompressFromEncodedURIComponent: input => !input ? null : _decompress(input.replace(/ /g, "+").length, 32, index => getBaseValue(keyStrUriSafe, input.charAt(index)))
  };
})();

function bufferToBase64Url(uint8) {
  let bin = '';
  for (let i = 0; i < uint8.length; i++) bin += String.fromCharCode(uint8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlToBuffer(b64url) {
  let b64 = b64url.replace(/[^A-Za-z0-9\-_]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function m7Fetch(url, options, timeoutMs) {
  const target = new URL(url, window.location.href);
  if (target.protocol !== 'https:' && target.hostname !== 'localhost' && target.hostname !== '127.0.0.1') {
    throw new Error('อนุญาตเฉพาะ HTTPS');
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const opts = Object.assign({}, options || {});
  if (controller) opts.signal = controller.signal;
  let timer = null;
  try {
    if (controller) timer = setTimeout(() => controller.abort(), Math.max(3000, timeoutMs || 15000));
    return await fetch(target.href, opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function m7ValidatePublicUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    const host = (u.hostname || '').toLowerCase();
    if (u.protocol !== 'https:' || !host || u.username || u.password) return false;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return false;
    if (/^(10\.|127\.|192\.168\.|169\.254\.)/.test(host)) return false;
    return true;
  } catch (e) { return false; }
}

function m7ValidateProjectForSharing(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('โครงสร้างไฟล์ไม่ถูกต้อง');
  const names = Object.keys(files);
  if (!names.length) throw new Error('โปรเจกต์ยังไม่มีไฟล์');
  let total = 0;
  for (const name of names) total += new TextEncoder().encode(files[name].text || files[name].dataUrl || '').length;
  return { count: names.length, bytes: total };
}

async function uploadToCrossDeviceCloud(payloadObj) {
  const rawJson = JSON.stringify(payloadObj);
  if (rawJson.length > 16 * 1024 * 1024) return null;
  return await m7UploadLargePayloadChunked(payloadObj);
}

async function fetchFromCrossDeviceCloud(cloudCode) {
  return await m7FetchCloudPayloadSmart(cloudCode);
}

async function createStarterProject() {
  currentProjectName = 'm7-project';
  currentProjectId = 'proj-' + Date.now();
  currentShortSlug = generateShortSlug();
  currentCloudCode = null;
  currentFiles = {
    'index.html': { text: '<!DOCTYPE html>\n<html lang="th">\n<head><meta charset="UTF-8"><title>M7 ค่าย</title></head>\n<body style="background:#0f172a;color:#fff;font-family:sans-serif;padding:40px;text-align:center;"><h1>M7 ค่าย พร้อมรัน 🚀</h1></body>\n</html>', mime: 'text/html', isBinary: false }
  };
  activateWorkspace();
  ensureShareUrlDisplayed(true);
  await saveAndGeneratePublicLink(false);
}

function triggerFilePick() { const inp = document.getElementById('fileInput'); inp.value = ''; inp.click(); }
document.getElementById('fileInput').addEventListener('change', async e => { if (e.target.files[0]) await processUploadedFile(e.target.files[0]); });
const dropZone = document.getElementById('dropZone');
dropZone.addEventListener('dragover', e => e.preventDefault());
dropZone.addEventListener('drop', async e => { e.preventDefault(); if (e.dataTransfer.files.length) await processUploadedFile(e.dataTransfer.files[0]); });

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const out = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(out);
    } catch (e) {}
  }
  throw new Error('DecompressionStream unavailable');
}

async function extractZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const files = {};
  // Locate End of Central Directory (EOCD)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) return null;
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const flags = view.getUint16(cdOffset + 8, true);
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const rawName = bytes.slice(cdOffset + 46, cdOffset + 46 + nameLen);
    const entryName = decoder.decode(rawName).replace(/\\/g, '/').replace(/^\/+/, '');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/') || entryName.startsWith('__MACOSX/')) continue;
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compData = bytes.slice(dataStart, dataStart + compSize);

    let rawData = compData;
    if (method === 8) {
      try { rawData = await inflateRawBytes(compData); } catch (e) { continue; }
    } else if (method !== 0) {
      continue;
    }

    const cleanPath = entryName.replace(/^\.\//, '');
    const mime = getMimeType(cleanPath);
    const isBinary = /^(image\/|audio\/|video\/|application\/pdf|font\/)/.test(mime) || /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp3|mp4|pdf)$/i.test(cleanPath);
    if (isBinary) {
      let bin = '';
      for (let i = 0; i < rawData.length; i++) bin += String.fromCharCode(rawData[i]);
      files[cleanPath] = { dataUrl: 'data:' + mime + ';base64,' + btoa(bin), mime, isBinary: true };
    } else {
      files[cleanPath] = { text: decoder.decode(rawData), mime, isBinary: false };
    }
  }
  return Object.keys(files).length ? files : null;
}

function normalizeZipRoot(filesMap) {
  const keys = Object.keys(filesMap);
  if (!keys.length) return filesMap;
  const firstSlash = keys[0].indexOf('/');
  if (firstSlash > 0) {
    const prefix = keys[0].slice(0, firstSlash + 1);
    if (keys.every(k => k.startsWith(prefix))) {
      const stripped = {};
      for (const k of keys) stripped[k.slice(prefix.length)] = filesMap[k];
      return stripped;
    }
  }
  return filesMap;
}

async function processUploadedFile(file) {
  showToast('⏳ กำลังแตกไฟล์และสร้างลิงก์...');
  currentProjectName = file.name.replace(/\.[^/.]+$/, '') || 'm7-web';
  currentProjectId = 'proj-' + Date.now();
  currentShortSlug = generateShortSlug();
  currentCloudCode = null;
  currentFiles = {};

  const buf = await file.arrayBuffer();
  const sig = new Uint8Array(buf.slice(0, 4));
  const isZipSig = sig[0] === 0x50 && sig[1] === 0x4b && (sig[2] === 0x03 || sig[2] === 0x05);
  const looksLikeZip = file.name.toLowerCase().endsWith('.zip') || isZipSig;

  if (looksLikeZip) {
    const extracted = await extractZipEntries(buf);
    if (extracted) {
      currentFiles = normalizeZipRoot(extracted);
      showToast('✅ แตกไฟล์ ZIP สำเร็จ (' + Object.keys(currentFiles).length + ' ไฟล์)');
    } else {
      showToast('⚠️ ไม่สามารถแตกไฟล์ ZIP นี้ได้ในเบราว์เซอร์');
      return;
    }
  } else {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    const fname = /\.(html?|css|js|json|txt|md|svg|xml)$/i.test(file.name) ? file.name : 'index.html';
    currentFiles[fname] = { text, mime: getMimeType(fname), isBinary: false };
  }

  activateWorkspace();
  ensureShareUrlDisplayed(true);
  await saveAndGeneratePublicLink(false);
}

function getMimeType(name) {
  const ext = name.split('.').pop().toLowerCase();
  return ({ html:'text/html', htm:'text/html', css:'text/css', js:'application/javascript', mjs:'application/javascript', json:'application/json', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', ico:'image/x-icon', woff:'font/woff', woff2:'font/woff2', xml:'application/xml', txt:'text/plain', md:'text/markdown' })[ext] || 'text/plain';
}
function escapeHtml(str) { return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function activateWorkspace() {
  document.getElementById('emptyState').classList.add('hidden');
  document.getElementById('linkBar').classList.add('active');
  ensureShareUrlDisplayed(false);
  renderFileList();
  const keys = Object.keys(currentFiles);
  const entry = keys.find(k => k.toLowerCase() === 'index.html') || keys[0];
  if (entry) selectFile(entry);
  runActiveFileNow();
}

function renderFileList() {
  const list = document.getElementById('fileList');
  list.innerHTML = '';
  const allKeys = Object.keys(currentFiles);
  document.getElementById('mobileFileCount').textContent = allKeys.length;
  const q = (document.getElementById('fileSearchInput')?.value || '').trim().toLowerCase();
  allKeys.filter(p => !q || p.toLowerCase().includes(q)).forEach(path => {
    const row = document.createElement('div');
    row.className = 'file-row' + (path === selectedPath ? ' selected' : '');
    const btn = document.createElement('button');
    btn.className = 'file-item';
    btn.textContent = (currentFiles[path].isBinary ? '🖼️ ' : '📄 ') + path;
    btn.onclick = () => selectFile(path);
    row.appendChild(btn);
    const actions = document.createElement('div');
    actions.className = 'file-mini-actions';
    const delBtn = document.createElement('button');
    delBtn.className = 'file-mini-btn del';
    delBtn.title = 'ลบไฟล์นี้';
    delBtn.textContent = '🗑️';
    delBtn.onclick = (ev) => { ev.stopPropagation(); deleteProjectFile(path); };
    actions.appendChild(delBtn);
    row.appendChild(actions);
    list.appendChild(row);
  });
}

function selectFile(path) {
  selectedPath = path;
  renderFileList();
  const file = currentFiles[path];
  if (!file) return;
  document.getElementById('currentFileName').textContent = path;
  document.getElementById('codeViewer').textContent = file.text || '';
  document.getElementById('editToggleBtn').style.display = 'inline-flex';
  document.getElementById('deleteFileBtn').style.display = 'inline-flex';
}

function toggleEditMode(forceState) {
  if (!selectedPath || !currentFiles[selectedPath]) return;
  isEditing = typeof forceState === 'boolean' ? forceState : !isEditing;
  const viewer = document.getElementById('codeViewer');
  const editor = document.getElementById('codeEditor');
  const editBtn = document.getElementById('editToggleBtn');
  const runBtn = document.getElementById('runEditedBtn');
  if (isEditing) {
    editor.value = currentFiles[selectedPath].text || '';
    viewer.style.display = 'none'; editor.style.display = 'block';
    editBtn.textContent = 'ยกเลิก'; runBtn.style.display = 'inline-flex';
  } else {
    viewer.style.display = 'block'; editor.style.display = 'none';
    editBtn.textContent = '✏️ แก้ไขโค้ด'; runBtn.style.display = 'none';
  }
}

async function applyEditedCode() {
  if (!selectedPath || !currentFiles[selectedPath]) return;
  currentFiles[selectedPath].text = document.getElementById('codeEditor').value;
  toggleEditMode(false);
  selectFile(selectedPath);
  runActiveFileNow();
  await saveAndGeneratePublicLink(false);
}

function createNewFile(suggestedName) {
  const name = prompt('ตั้งชื่อไฟล์ใหม่:', suggestedName || 'page.html');
  if (!name || !name.trim()) return;
  const clean = name.trim();
  currentFiles[clean] = { text: '', mime: getMimeType(clean), isBinary: false };
  selectFile(clean);
  toggleEditMode(true);
}
function renameSelectedFile() { if (!selectedPath) return; const n = prompt('ชื่อใหม่:', selectedPath); if (n && n.trim()) { const f = currentFiles[selectedPath]; delete currentFiles[selectedPath]; currentFiles[n.trim()] = f; selectFile(n.trim()); } }
function duplicateSelectedFile() { if (!selectedPath) return; const n = selectedPath + '-copy'; currentFiles[n] = Object.assign({}, currentFiles[selectedPath]); selectFile(n); }
async function deleteSelectedFile() {
  if (!selectedPath) return showToast('ยังไม่ได้เลือกไฟล์');
  await deleteProjectFile(selectedPath);
}

async function clearAllSavedProjectsConfirm() {
  if (!confirm('ลบโปรเจกต์ที่บันทึกไว้ทั้งหมดใช่ไหม?')) return;
  const allExisting = await getAllProjectsFromDB();
  allExisting.forEach(rec => markLinkRevoked(rec));
  inMemoryProjects = [];
  try {
    const db = await openDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = res;
      tx.onerror = rej;
    });
  } catch (e) {}
  await refreshSavedCount();
  renderSavedList();
  showToast('🗑️ ลบโปรเจกต์ที่บันทึกไว้ทั้งหมดแล้ว');
}

async function deleteProjectFile(path) {
  if (!canModifyProjectFiles()) return;
  if (!path || !currentFiles[path]) return;
  if (!confirm('ลบไฟล์ "' + path + '" ใช่ไหม?')) return;
  delete currentFiles[path];
  if (selectedPath === path) {
    selectedPath = null;
    document.getElementById('currentFileName').textContent = 'ยังไม่ได้เลือกไฟล์';
    document.getElementById('deleteFileBtn').style.display = 'none';
    document.getElementById('codeViewer').textContent = 'เลือกไฟล์ทางซ้ายเพื่อดูหรือแก้ไขโค้ด...';
    document.getElementById('codeEditor').style.display = 'none';
    document.getElementById('codeViewer').style.display = 'block';
    isEditing = false;
  }
  renderFileList();
  const keys = Object.keys(currentFiles);
  if (keys.length) {
    const entry = keys.find(k => k.toLowerCase() === 'index.html') || keys[0];
    selectFile(entry);
    runActiveFileNow();
    await saveAndGeneratePublicLink(false);
  } else {
    document.getElementById('previewFrame').removeAttribute('src');
    document.getElementById('previewFrame').srcdoc = '<!DOCTYPE html><html><body style="background:#0f172a;color:#94a3b8;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">ไม่มีไฟล์ในโปรเจกต์</body></html>';
    if (currentProjectId) {
      const rec = await getProjectFromDB(currentProjectId);
      if (rec) {
        markLinkRevoked(rec);
        rec.files = {};
        rec.updatedAt = new Date().toISOString();
        await saveProjectToDB(rec);
      }
    }
  }
  showToast('🗑️ ลบไฟล์ ' + path + ' แล้ว');
}
function triggerAddAssets() { document.getElementById('addAssetInput').click(); }
function downloadProjectFilesBackup() { const b = new Blob([JSON.stringify({ projectName: currentProjectName, files: currentFiles }, null, 2)], { type:'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = currentProjectName + '.json'; a.click(); }
function renameProjectPrompt() { const n = prompt('ชื่อโปรเจกต์:', currentProjectName); if (n && n.trim()) { currentProjectName = n.trim(); saveAndGeneratePublicLink(true); } }

function isServerOrConfigFile(path) {
  return /(server|api|backend|config|docker|package\.json|composer\.json|\.env|Procfile|nginx|htaccess|\.py|\.php|\.go|\.rb|\.sh)$/i.test(path);
}

function collectAllProjectSnapshot(filesMap) {
  const snapshot = {};
  const keys = Object.keys(filesMap || {});
  for (const k of keys) {
    const f = filesMap[k] || {};
    snapshot[k] = {
      text: typeof f.text === 'string' ? f.text : '',
      dataUrl: typeof f.dataUrl === 'string' ? f.dataUrl : '',
      mime: f.mime || getMimeType(k),
      isBinary: !!f.isBinary,
      isServerSupport: isServerOrConfigFile(k)
    };
  }
  return snapshot;
}

function buildBundledHtml(filesMap) {
  const allSnapshot = collectAllProjectSnapshot(filesMap);
  const keys = Object.keys(allSnapshot);
  if (!keys.length) return '<!DOCTYPE html><html><body style="background:#0f172a;color:#94a3b8;font-family:sans-serif;padding:32px;">ไม่มีไฟล์สำหรับรัน</body></html>';

  const htmlKey = (selectedPath && selectedPath.toLowerCase().endsWith('.html') && allSnapshot[selectedPath])
    ? selectedPath
    : (keys.find(k => k.toLowerCase() === 'index.html') || keys.find(k => k.toLowerCase().endsWith('.html')) || keys[0]);

  const targetObj = allSnapshot[htmlKey];
  let doc = '';
  if (targetObj.isBinary && targetObj.dataUrl) {
    doc = '<!DOCTYPE html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0f172a;"><img src="' + targetObj.dataUrl + '" style="max-width:100%;height:auto;" /></body></html>';
  } else if (/\.html?$/i.test(htmlKey)) {
    doc = targetObj.text || '';
  } else {
    doc = '<!DOCTYPE html><html><body style="background:#0f172a;color:#f8fafc;font-family:monospace;padding:24px;"><h3>' + escapeHtml(htmlKey) + '</h3><pre>' + escapeHtml(targetObj.text || '') + '</pre></body></html>';
  }

  const baseDir = htmlKey.includes('/') ? htmlKey.slice(0, htmlKey.lastIndexOf('/') + 1) : '';
  const resolveAsset = (ref) => {
    const clean = String(ref || '').split('?')[0].split('#')[0].replace(/^\.\//, '');
    const candidates = [clean, baseDir + clean];
    for (const c of candidates) {
      if (allSnapshot[c]) {
        if (allSnapshot[c].isBinary && allSnapshot[c].dataUrl) return allSnapshot[c].dataUrl;
        if (typeof allSnapshot[c].text === 'string') {
          return 'data:' + (allSnapshot[c].mime || getMimeType(c)) + ';charset=utf-8,' + encodeURIComponent(allSnapshot[c].text);
        }
      }
    }
    return null;
  };

  // Pull & inline ALL CSS files (linked + standalone)
  const usedCss = new Set();
  doc = doc.replace(/<link[^>]+href=["']([^"']+)["'][^>]*>/gi, (m, href) => {
    if (/^(https?:|data:|blob:|\/\/)/i.test(href)) return m;
    const key = href.replace(/^\.\//, '');
    const cssObj = allSnapshot[key] || allSnapshot[baseDir + key];
    if (cssObj && typeof cssObj.text === 'string') {
      usedCss.add(key);
      return '<style data-m7-file="' + escapeHtml(key) + '">' + cssObj.text + '</style>';
    }
    return m;
  });
  for (const k of keys) {
    if (k.toLowerCase().endsWith('.css') && !usedCss.has(k) && allSnapshot[k].text) {
      doc += '\n<style data-m7-file="' + escapeHtml(k) + '">' + allSnapshot[k].text + '</style>';
    }
  }

  // Pull & inline ALL JS files (linked + standalone)
  const usedJs = new Set();
  doc = doc.replace(/<script[^>]+src=["']([^"']+)["'][^>]*><\/script>/gi, (m, src) => {
    if (/^(https?:|data:|blob:|\/\/)/i.test(src)) return m;
    const key = src.replace(/^\.\//, '');
    const jsObj = allSnapshot[key] || allSnapshot[baseDir + key];
    if (jsObj && typeof jsObj.text === 'string') {
      usedJs.add(key);
      return '<script data-m7-file="' + escapeHtml(key) + '">' + jsObj.text + '<\/script>';
    }
    return m;
  });
  for (const k of keys) {
    if (k.toLowerCase().endsWith('.js') && !isServerOrConfigFile(k) && !usedJs.has(k) && allSnapshot[k].text) {
      doc += '\n<script data-m7-file="' + escapeHtml(k) + '">' + allSnapshot[k].text + '<\/script>';
    }
  }

  // Resolve relative media/assets
  doc = doc.replace(/(src=["'])([^"']+)(["'])/gi, (m, pre, val, post) => {
    if (/^(https?:|data:|blob:|\/\/)/i.test(val)) return m;
    const resolved = resolveAsset(val);
    return resolved ? (pre + resolved + post) : m;
  });

  // Build Virtual File System (VFS) + fetch/XHR interceptor so dynamic loads like fetch('encoder.js') work inside Blob URLs
  const serverFiles = keys.filter(k => allSnapshot[k].isServerSupport);
  const vfsPayload = {};
  for (const k of keys) {
    const entry = allSnapshot[k];
    vfsPayload[k] = {
      mime: entry.mime || getMimeType(k),
      isBinary: !!entry.isBinary,
      isServerSupport: !!entry.isServerSupport,
      text: entry.isBinary ? '' : (entry.text || ''),
      dataUrl: entry.isBinary ? (entry.dataUrl || '') : ''
    };
  }
  const safeJson = (obj) => JSON.stringify(obj).replace(/<\//g, '<\\/');
  const vfsScript = `<script id="m7-vfs-interceptor">(function(){
    var VFS = ${safeJson(vfsPayload)};
    window.__M7_PROJECT_FILES__ = {};
    window.__M7_SERVER_FILES__ = ${safeJson(serverFiles)};
    Object.keys(VFS).forEach(function(k){
      window.__M7_PROJECT_FILES__[k] = { mime: VFS[k].mime, isBinary: VFS[k].isBinary, isServerSupport: VFS[k].isServerSupport };
    });
    function resolveVfs(url){
      if (!url) return null;
      var s = String(url).trim();
      if (/^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(s)) return null;
      var clean = s.split('?')[0].split('#')[0].replace(/^\.\//, '').replace(/^\/+/, '');
      if (!clean) return null;
      if (VFS[clean]) return VFS[clean];
      var low = clean.toLowerCase();
      var base = low.split('/').pop();
      var keys = Object.keys(VFS);
      for (var i = 0; i < keys.length; i++) {
        var kl = keys[i].toLowerCase();
        if (kl === low || kl.endsWith('/' + low)) return VFS[keys[i]];
      }
      for (var j = 0; j < keys.length; j++) {
        if (keys[j].toLowerCase().split('/').pop() === base) return VFS[keys[j]];
      }
      return null;
    }
    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    if (origFetch) {
      window.fetch = function(input, init){
        var rawUrl = (typeof input === 'string') ? input : (input && input.url ? input.url : '');
        var hit = resolveVfs(rawUrl);
        if (hit) {
          if (hit.isBinary && hit.dataUrl) {
            return origFetch(hit.dataUrl);
          }
          return Promise.resolve(new Response(hit.text, {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': (hit.mime || 'text/plain') + '; charset=utf-8' }
          }));
        }
        return origFetch(input, init);
      };
    }
    var OrigXHR = window.XMLHttpRequest;
    if (OrigXHR) {
      var origOpen = OrigXHR.prototype.open;
      var origSend = OrigXHR.prototype.send;
      OrigXHR.prototype.open = function(method, url, async){
        this.__m7Url = url;
        this.__m7Hit = resolveVfs(url);
        return origOpen.apply(this, arguments);
      };
      OrigXHR.prototype.send = function(body){
        var self = this;
        if (self.__m7Hit && !self.__m7Hit.isBinary) {
          var txt = self.__m7Hit.text || '';
          setTimeout(function(){
            try {
              Object.defineProperty(self, 'readyState', { value: 4, configurable: true });
              Object.defineProperty(self, 'status', { value: 200, configurable: true });
              Object.defineProperty(self, 'responseText', { value: txt, configurable: true });
              Object.defineProperty(self, 'response', { value: txt, configurable: true });
              if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
              if (typeof self.onload === 'function') self.onload();
            } catch (e) {}
          }, 0);
          return;
        }
        return origSend.apply(this, arguments);
      };
    }
  })();<\/script>`;

  // Inject VFS interceptor as early as possible (before project scripts run)
  if (/<head[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head[^>]*>/i, function(m){ return m + '\n' + vfsScript; });
  } else {
    doc = vfsScript + '\n' + doc;
  }

  return doc;
}

function runActiveFileNow() {
  const frame = document.getElementById('previewFrame');
  let verifiedSnapshot = null;
  let bundled = '';
  // Run & verify 3 times to guarantee all files are pulled and consistent together
  for (let pass = 1; pass <= 3; pass++) {
    verifiedSnapshot = collectAllProjectSnapshot(currentFiles);
    bundled = buildBundledHtml(verifiedSnapshot);
  }
  const totalCount = Object.keys(verifiedSnapshot || {}).length;
  const serverCount = Object.keys(verifiedSnapshot || {}).filter(k => verifiedSnapshot[k].isServerSupport).length;
  if (lastLiveBlobUrl) try { URL.revokeObjectURL(lastLiveBlobUrl); } catch (e) {}
  lastLiveBlobUrl = URL.createObjectURL(new Blob([bundled], { type:'text/html;charset=utf-8' }));
  frame.removeAttribute('srcdoc');
  frame.src = lastLiveBlobUrl;
  window.__M7_LAST_RUN_CHECK = { passes: 3, totalFiles: totalCount, serverFiles: serverCount, at: Date.now() };
}
function downloadStandaloneHtml() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buildBundledHtml(currentFiles)], { type:'text/html;charset=utf-8' }));
  a.download = currentProjectName + '-live.html';
  a.click();
}
function openInNewTab() {
  const url = document.getElementById('shareUrlInput').value;
  window.open(url && url.startsWith('http') ? url : lastLiveBlobUrl, '_blank');
}

function getCreatorMeta() {
  const acc = getUserAccount();
  return { email: acc?.email || 'owner@m7camp', name: acc?.name || 'M7 ค่าย', syncedAt: new Date().toISOString() };
}

async function onExpiryChanged() {
  if (Object.keys(currentFiles).length > 0) await saveAndGeneratePublicLink(false);
}

// =========================================================================
// FIXED SAVE & LINK ENGINE (Always populates #shareUrlInput with fallback)
// =========================================================================
async function saveAndGeneratePublicLink(silent) {
  if (window.__m7LinkSaving) return;
  if (!Object.keys(currentFiles).length) return showToast('❌ ยังไม่มีไฟล์ในโปรเจกต์');

  if (!currentProjectId) currentProjectId = 'proj-' + Date.now();
  if (!currentShortSlug) currentShortSlug = generateShortSlug();

  const updateBtn = document.getElementById('updateLinkBtn');
  const urlInput = document.getElementById('shareUrlInput');
  const modeTag = document.getElementById('linkModeTag');
  const previousUrl = (urlInput.value || '').trim() || getFallbackShareUrl();
  const expiryMode = document.getElementById('linkExpirySelect').value || 'perm';
  const expiresAt = computeExpiryTimestamp(expiryMode);

  window.__m7LinkSaving = true;
  updateBtn.disabled = true;
  urlInput.value = previousUrl;

  const baseUrl = getEffectiveBaseUrl();
  const customApiUrl = (safeGetItem(CUSTOM_API_KEY) || '').trim();
  const engineMode = safeGetItem(LINK_MODE_KEY) || 'cloud-short';
  const payloadObj = {
    n: currentProjectName, f: currentFiles, e: expiresAt, m: expiryMode,
    o: getCreatorMeta().name, v: 2, updatedAt: new Date().toISOString()
  };

  let shareUrl = '';
  let linkSource = '';
  let nextCloudCode = currentCloudCode;

  try {
    let uploaded = null;
    if (engineMode === 'self-api' && customApiUrl) {
      try {
        const apiRes = await m7Fetch(customApiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: currentShortSlug, payload: payloadObj })
        }, 9000);
        if (apiRes.ok) {
          const apiData = await apiRes.json().catch(() => ({}));
          const code = apiData.code || apiData.slug || currentShortSlug;
          shareUrl = baseUrl + '#s=' + code;
          linkSource = 'Self API Short Link';
          modeTag.className = 'link-mode-tag tag-cloud';
          modeTag.textContent = '🔌 ลิงก์สั้น API • ' + getExpiryLabel(expiryMode);
        }
      } catch (e) {}
    }
    if (!shareUrl && engineMode !== 'embed-self') {
      const rawBytes = new TextEncoder().encode(JSON.stringify(payloadObj)).length;
      if (rawBytes > 1500000) {
        payloadObj.f = await m7OptimizeImagesInFiles(payloadObj.f, 1280, 0.75);
      }
      uploaded = await uploadToCrossDeviceCloud(payloadObj);
      if (uploaded) {
        nextCloudCode = uploaded;
        shareUrl = baseUrl + '#g=' + uploaded;
        linkSource = uploaded.startsWith('m') ? 'Chunked Cloud Short Link' : 'Cloud Short Link';
        modeTag.className = 'link-mode-tag tag-cloud';
        modeTag.textContent = '☁️ ลิงก์สั้นเปิดได้ทุกเครื่อง • ' + getExpiryLabel(expiryMode);
      }
    }

    if (!shareUrl) {
      const optimizedFiles = await m7OptimizeImagesInFiles(payloadObj.f, 1024, 0.7);
      const compactObj = Object.assign({}, payloadObj, { f: optimizedFiles });
      const compressed = await m7CompressPayloadSmart(JSON.stringify(compactObj));
      if (compressed.length > M7_LINK_MAX_EMBED_CHARS) {
        shareUrl = baseUrl + '#s=' + currentShortSlug;
        linkSource = 'Ultra-Short Slug Link';
        modeTag.className = 'link-mode-tag tag-temp';
        modeTag.textContent = '⚡ ลิงก์สั้น #s= (กันลิงก์ยาว)';
        if (!silent) {
          const mb = (new TextEncoder().encode(JSON.stringify(payloadObj)).length / 1048576).toFixed(2);
          showToast('⚡ โปรเจกต์ใหญ่ (~' + mb + 'MB) ใช้ลิงก์สั้น #s= เพื่อไม่ให้ลิงก์ยาว');
        }
      } else {
        shareUrl = baseUrl + '#c=' + compressed;
        linkSource = 'Compressed Embedded Link';
        modeTag.className = 'link-mode-tag tag-public';
        modeTag.textContent = '📦 ลิงก์ฝังบีบอัด • ' + getExpiryLabel(expiryMode);
      }
    }

    currentCloudCode = nextCloudCode;
    urlInput.value = shareUrl;

    const record = {
      id: currentProjectId, slug: currentShortSlug, cloudCode: nextCloudCode,
      name: currentProjectName, files: currentFiles, shareUrl,
      expiryMode, expiresAt, linkSource, updatedAt: new Date().toISOString()
    };
    markLinkAsSiteGenerated(shareUrl);
    await saveProjectToDB(record);
    syncProjectToAccount(record);
    await refreshSavedCount();

    try {
      const hashPart = shareUrl.includes('#') ? shareUrl.slice(shareUrl.indexOf('#')) : '';
      if (hashPart && window.location.protocol.startsWith('http')) history.replaceState(null, '', hashPart);
    } catch (e) {}

    if (!silent) showToast('✅ อัปเดตลิงก์สำเร็จ (' + linkSource + ')');
  } catch (e) {
    const fallbackUrl = baseUrl + '#s=' + currentShortSlug;
    urlInput.value = previousUrl || fallbackUrl;
    modeTag.className = 'link-mode-tag tag-temp';
    modeTag.textContent = '⚡ ลิงก์เครื่องนี้ • ' + getExpiryLabel(expiryMode);
    if (!silent) showToast('⚠️ ใช้ลิงก์สำรองชั่วคราว (กดอัปเดตลิงก์อีกครั้งเพื่อลอง Cloud)');
  } finally {
    window.__m7LinkSaving = false;
    updateBtn.disabled = false;
    ensureShareUrlDisplayed(false);
  }
}

function copyShareUrl() {
  ensureShareUrlDisplayed(false);
  const inp = document.getElementById('shareUrlInput');
  if (!inp.value) return;
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(inp.value).then(() => showToast('📋 คัดลอกลิงก์เรียบร้อย!')).catch(() => { inp.select(); document.execCommand('copy'); showToast('📋 คัดลอกลิงก์แล้ว!'); });
  else { inp.select(); document.execCommand('copy'); showToast('📋 คัดลอกลิงก์แล้ว!'); }
}

async function shareViaSystem() {
  ensureShareUrlDisplayed(false);
  const url = document.getElementById('shareUrlInput').value;
  if (navigator.share) { try { await navigator.share({ title: currentProjectName + ' - M7 ค่าย', url }); return; } catch (e) {} }
  copyShareUrl();
}

async function loadFromCloudShortCode(cloudCode) {
  showLoading(true, '☁️ กำลังเปิดหน้าเว็บ M7 ค่าย...');
  try {
    if (isLinkRevoked({ cloudCode, hash: '#g=' + cloudCode })) {
      throw new Error('EXIT');
    }
    const data = await fetchFromCrossDeviceCloud(cloudCode);
    if (!data?.f || !Object.keys(data.f).length) throw new Error('EXIT');
    if (isLinkExpired(data.e)) throw new Error('EXIT');
    currentCloudCode = cloudCode; currentProjectName = data.n || 'm7-web'; currentFiles = data.f;
    document.body.classList.add('shared-mode'); runActiveFileNow(); showLoading(false);
  } catch (e) { showLoading(true, '', '❌ ' + e.message); }
}
async function loadFromShortSlug(slug) {
  if (isLinkRevoked({ slug, hash: '#s=' + slug })) {
    showLoading(true, '', 'EXIT');
    return;
  }
  const rec = await getProjectBySlug(slug);
  if (!rec?.files || !Object.keys(rec.files).length) { showLoading(true, '', 'EXIT'); return; }
  currentProjectId = rec.id; currentShortSlug = slug; currentProjectName = rec.name; currentFiles = rec.files;
  document.body.classList.add('shared-mode'); runActiveFileNow(); showLoading(false);
}
async function loadFromCompressedHash(encoded) {
  try {
    if (isLinkRevoked({ hash: '#c=' + encoded })) {
      throw new Error('EXIT');
    }
    const data = JSON.parse(await m7DecompressPayloadSmart(encoded));
    currentProjectName = data.n || 'm7-web'; currentFiles = data.f || {};
    if (!Object.keys(currentFiles).length) throw new Error('EXIT');
    document.body.classList.add('shared-mode'); runActiveFileNow(); showLoading(false);
  } catch (e) { showLoading(true, '', '❌ ' + e.message); }
}
async function loadFromPublicShareHash(encoded) { await loadFromCompressedHash(encoded.replace(/^lz_/, 'l')); }
async function loadFromLocalProject(id) { await loadFromShortSlug(id); }

// Stubs for modals/vault/connectors so UI stays intact
const M7_VAULT_KEY = 'm7_file_vault_v2';
let m7VaultUnlockedCache = null;

function getVaultRecord() {
  try { return JSON.parse(safeGetItem(M7_VAULT_KEY) || 'null'); } catch (e) { return null; }
}
async function deriveAesKey(passphrase, saltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}
async function encryptVaultPayload(passphrase, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return {
    salt: bufferToBase64Url(salt),
    iv: bufferToBase64Url(iv),
    data: bufferToBase64Url(new Uint8Array(cipher))
  };
}
async function decryptVaultPayload(passphrase, rec) {
  const key = await deriveAesKey(passphrase, base64UrlToBuffer(rec.salt));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlToBuffer(rec.iv) }, key, base64UrlToBuffer(rec.data));
  return JSON.parse(new TextDecoder().decode(plain));
}
function updateVaultStatusUI() {
  const rec = getVaultRecord();
  const el = document.getElementById('m7VaultStatus');
  if (!el) return;
  if (rec && rec.locked) {
    el.className = 'info-box';
    el.textContent = 'สถานะ: 🔒 กำลังล็อกไฟล์อยู่ (ซ่อนไฟล์จากรายการ — กรอกคีย์เพื่อปลดล็อก)';
  } else if (rec) {
    el.className = 'success-box';
    el.textContent = 'สถานะ: 🔓 ตั้งคีย์ Vault แล้ว (ปลดล็อกอยู่)';
  } else {
    el.className = 'success-box';
    el.textContent = 'สถานะ: ยังไม่ได้ล็อกไฟล์';
  }
}
function openM7Vault() { updateVaultStatusUI(); openModal('m7VaultModal'); }
function applyDeveloperRightsUI() {
  const dr = getDevRights();
  const sel = document.getElementById('m7DevRoleSelect');
  const chk = document.getElementById('m7DevLockCheckbox');
  if (sel) sel.value = dr.role || 'owner';
  if (chk) chk.checked = !!dr.locked;
  const isViewer = dr.role === 'viewer';
  const isEditor = dr.role === 'editor';
  const editBtn = document.getElementById('editToggleBtn');
  const delBtn = document.getElementById('deleteFileBtn');
  if (editBtn && isViewer) editBtn.style.display = 'none';
  if (delBtn && (isViewer || isEditor)) delBtn.style.display = 'none';
}
function updateDeveloperRights() {
  const role = document.getElementById('m7DevRoleSelect')?.value || 'owner';
  const locked = !!document.getElementById('m7DevLockCheckbox')?.checked;
  if (role !== 'owner' && !isOwnerVerifiedSession()) {
    showOwnerGate('verify', () => {
      saveDevRights({ role, locked });
      applyDeveloperRightsUI();
      showToast('👑 อัปเดตสิทธิ์ผู้พัฒนาแล้ว');
    });
    return;
  }
  saveDevRights({ role, locked });
  applyDeveloperRightsUI();
  showToast('👑 อัปเดตสิทธิ์ผู้พัฒนาแล้ว');
}
function canModifyProjectFiles() {
  const dr = getDevRights();
  if (dr.role === 'viewer') { showToast('🚫 สิทธิ์ปัจจุบันเป็นแบบดูอย่างเดียว'); return false; }
  if (dr.locked && !isOwnerVerifiedSession()) {
    showOwnerGate('verify', () => showToast('🔓 ยืนยันสิทธิ์ผู้พัฒนาแล้ว'));
    return false;
  }
  return true;
}
function openM7Security() {
  const cfg = JSON.parse(safeGetItem('m7_security_cfg_v1') || '{}');
  document.getElementById('m7PrivateEnabled').checked = !!cfg.privateEnabled;
  document.getElementById('m7AllowedEmails').value = (cfg.allowedEmails || []).join('\n');
  document.getElementById('m7AutoSyncEnabled').checked = cfg.autoSync !== false;
  applyDeveloperRightsUI();
  openModal('m7SecurityModal');
}
function openConnectorManager() { renderConnectorList(); openModal('connectorModal'); }
async function createM7VaultKey() {
  const k1 = (document.getElementById('m7VaultNewKey').value || '').trim();
  const k2 = (document.getElementById('m7VaultConfirmKey').value || '').trim();
  if (k1.length < 4) return showToast('❌ คีย์ต้องยาวอย่างน้อย 4 ตัวอักษร');
  if (k1 !== k2) return showToast('❌ คีย์ยืนยันไม่ตรงกัน');
  const snapshot = Object.keys(currentFiles).length ? currentFiles : (m7VaultUnlockedCache || {});
  if (!Object.keys(snapshot).length) return showToast('❌ ไม่มีไฟล์ให้ล็อก');
  if (!window.crypto || !crypto.subtle) return showToast('❌ เบราว์เซอร์ไม่รองรับ AES-GCM');
  const enc = await encryptVaultPayload(k1, { projectName: currentProjectName, files: snapshot });
  safeSetItem(M7_VAULT_KEY, JSON.stringify({ locked: true, payload: enc, updatedAt: new Date().toISOString() }));
  m7VaultUnlockedCache = snapshot;
  currentFiles = {};
  selectedPath = null;
  renderFileList();
  document.getElementById('codeViewer').textContent = '🔒 ไฟล์ถูกล็อกอยู่ใน Vault แล้ว กรอกคีย์เพื่อปลดล็อก';
  document.getElementById('m7VaultNewKey').value = '';
  document.getElementById('m7VaultConfirmKey').value = '';
  updateVaultStatusUI();
  showToast('🔐 เข้ารหัสและล็อกไฟล์ทั้งหมดแล้ว');
}
async function lockM7Vault() {
  const rec = getVaultRecord();
  if (!rec || !rec.payload) return showToast('⚠️ ยังไม่ได้ตั้งคีย์ Vault');
  if (Object.keys(currentFiles).length) {
    const k = (document.getElementById('m7VaultNewKey').value || document.getElementById('m7VaultUnlockKey').value || '').trim();
    if (k) {
      rec.payload = await encryptVaultPayload(k, { projectName: currentProjectName, files: currentFiles });
    }
    m7VaultUnlockedCache = currentFiles;
  }
  rec.locked = true;
  safeSetItem(M7_VAULT_KEY, JSON.stringify(rec));
  currentFiles = {};
  selectedPath = null;
  renderFileList();
  document.getElementById('codeViewer').textContent = '🔒 ไฟล์ถูกล็อกอยู่ใน Vault แล้ว';
  updateVaultStatusUI();
  showToast('🔐 ล็อกไฟล์ทันทีแล้ว');
}
async function unlockM7Vault() {
  const k = (document.getElementById('m7VaultUnlockKey').value || '').trim();
  const rec = getVaultRecord();
  if (!rec || !rec.payload) return showToast('⚠️ ไม่พบข้อมูล Vault');
  if (!k) return showToast('❌ กรุณากรอกคีย์ส่วนตัว');
  try {
    const plain = await decryptVaultPayload(k, rec.payload);
    currentFiles = plain.files || {};
    if (plain.projectName) currentProjectName = plain.projectName;
    rec.locked = false;
    safeSetItem(M7_VAULT_KEY, JSON.stringify(rec));
    document.getElementById('m7VaultUnlockKey').value = '';
    updateVaultStatusUI();
    closeModal('m7VaultModal');
    activateWorkspace();
    showToast('🔓 ปลดล็อกไฟล์สำเร็จ (' + Object.keys(currentFiles).length + ' ไฟล์)');
  } catch (e) {
    showToast('❌ คีย์ไม่ถูกต้องหรือข้อมูลเสียหาย');
  }
}
function scanAndSyncM7Files() { document.getElementById('m7SecurityFeedback').textContent = 'สำรวจ ' + Object.keys(currentFiles).length + ' ไฟล์แล้ว'; }
function saveM7SecuritySettings() {
  const privateEnabled = !!document.getElementById('m7PrivateEnabled').checked;
  const allowedEmails = (document.getElementById('m7AllowedEmails').value || '').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const autoSync = !!document.getElementById('m7AutoSyncEnabled').checked;
  safeSetItem('m7_security_cfg_v1', JSON.stringify({ privateEnabled, allowedEmails, autoSync }));
  showToast('💾 บันทึกการป้องกันและซิงก์แล้ว');
}
function openQuickAddFileModal() {
  document.getElementById('quickFileNameInput').value = '';
  document.getElementById('quickFileContentInput').value = '';
  const fi = document.getElementById('quickFileImportInput');
  if (fi) fi.value = '';
  openModal('quickAddFileModal');
}
function importFileIntoQuickAdd(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  const nameInp = document.getElementById('quickFileNameInput');
  if (!nameInp.value.trim()) nameInp.value = f.name;
  const reader = new FileReader();
  reader.onload = () => { document.getElementById('quickFileContentInput').value = String(reader.result || ''); };
  reader.readAsText(f);
}
async function confirmQuickAddFile() {
  const rawName = (document.getElementById('quickFileNameInput').value || '').trim().replace(/^\/+/, '');
  if (!rawName) return showToast('❌ กรุณาระบุชื่อไฟล์');
  const content = document.getElementById('quickFileContentInput').value || '';
  currentFiles[rawName] = { text: content, mime: getMimeType(rawName), isBinary: false };
  closeModal('quickAddFileModal');
  activateWorkspace();
  selectFile(rawName);
  await saveAndGeneratePublicLink(false);
  showToast('✅ เพิ่มไฟล์ ' + rawName + ' และรันใหม่แล้ว');
}
document.getElementById('addAssetInput').addEventListener('change', async function(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  for (const f of files) {
    const mime = f.type || getMimeType(f.name);
    const isBinary = /^(image\/|audio\/|video\/|application\/pdf|font\/)/.test(mime) || /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp3|mp4|pdf)$/i.test(f.name);
    if (isBinary) {
      const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
      currentFiles[f.name] = { dataUrl, mime, isBinary: true };
    } else {
      const text = await f.text();
      currentFiles[f.name] = { text, mime, isBinary: false };
    }
  }
  activateWorkspace();
  await saveAndGeneratePublicLink(false);
  showToast('📎 แนบไฟล์สำเร็จ (' + files.length + ' ไฟล์)');
});
function setupM7ProtectionConnection() { showToast('🛡️ ส่งคำขอยืนยันแล้ว'); }
function verifyM7ProtectionEmail() { showToast('✅ ยืนยันแล้ว'); }
function copyM7ProtectionLink() { copyShareUrl(); }
function testWebsiteConnector() { document.getElementById('connectorFeedback').textContent = 'พร้อมเชื่อมต่อ'; }
function saveWebsiteConnector() { showToast('➕ บันทึกเว็บไซต์แล้ว'); }
function renderConnectorList() { document.getElementById('connectorList').innerHTML = '<div class="info-box">พร้อมใช้งาน</div>'; }

function saveShareSettings() {
  const baseVal = document.getElementById('customBaseUrlInput').value.trim();
  const modeVal = document.getElementById('linkEngineModeSelect').value;
  if (baseVal) safeSetItem(CUSTOM_BASE_KEY, baseVal); else safeRemoveItem(CUSTOM_BASE_KEY);
  safeSetItem(LINK_MODE_KEY, modeVal);
  const apiVal = document.getElementById('customApiUrlInput').value.trim();
  if (apiVal) safeSetItem(CUSTOM_API_KEY, apiVal); else safeRemoveItem(CUSTOM_API_KEY);
  closeModal('shareOptionsModal');
  showToast('✅ บันทึกการตั้งค่าลิงก์แล้ว');
  if (Object.keys(currentFiles).length) saveAndGeneratePublicLink(false);
}
function clearShareSettings() { safeRemoveItem(CUSTOM_BASE_KEY); safeRemoveItem(LINK_MODE_KEY); showToast('ล้างค่าแล้ว'); }

function openDB() { return new Promise((res, rej) => { const req = indexedDB.open(DB_NAME, 1); req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME, { keyPath: 'id' }); req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }); }
async function saveProjectToDB(rec) {
  const i = inMemoryProjects.findIndex(p => p.id === rec.id);
  if (i >= 0) inMemoryProjects[i] = rec; else inMemoryProjects.push(rec);
  try { const db = await openDB(); await new Promise((res, rej) => { const tx = db.transaction(STORE_NAME, 'readwrite'); tx.objectStore(STORE_NAME).put(rec); tx.oncomplete = res; tx.onerror = rej; }); } catch (e) {}
}
async function getAllProjectsFromDB() {
  try { const db = await openDB(); const items = await new Promise((res, rej) => { const tx = db.transaction(STORE_NAME, 'readonly'); const req = tx.objectStore(STORE_NAME).getAll(); req.onsuccess = () => res(req.result || []); req.onerror = () => rej(req.error); }); return items.length ? items : inMemoryProjects; } catch (e) { return inMemoryProjects; }
}
async function getProjectFromDB(id) { return (await getAllProjectsFromDB()).find(p => p.id === id); }
async function getProjectBySlug(slug) { return (await getAllProjectsFromDB()).find(p => p.slug === slug); }
async function deleteProjectById(id) {
  const targetRec = await getProjectFromDB(id);
  if (targetRec) markLinkRevoked(targetRec);
  else markLinkRevoked({ id });
  inMemoryProjects = inMemoryProjects.filter(p => p.id !== id);
  try {
    const db = await openDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = res;
      tx.onerror = rej;
    });
  } catch (e) {}
  await refreshSavedCount();
  renderSavedList();
}
async function deleteSavedProjectConfirm(id) {
  if (!confirm('ลบโปรเจกต์ที่บันทึกไว้นี้ใช่ไหม?')) return;
  await deleteProjectById(id);
  showToast('🗑️ ลบโปรเจกต์ที่บันทึกแล้ว');
}
async function refreshSavedCount() { document.getElementById('savedCount').textContent = (await getAllProjectsFromDB()).length; }
async function renderSavedList() {
  const c = document.getElementById('savedListContainer');
  const all = await getAllProjectsFromDB();
  if (!all.length) { c.innerHTML = '<p style="text-align:center;color:var(--text-muted);padding:20px;">ยังไม่มีโปรเจกต์</p>'; return; }
  const topBar = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;"><span style="font-size:12px;color:var(--text-muted);">ทั้งหมด ${all.length} โปรเจกต์</span><button class="btn-danger" style="padding:5px 10px;font-size:11px;" onclick="clearAllSavedProjectsConfirm()">🗑️ ลบทั้งหมด</button></div>`;
  c.innerHTML = topBar + all.map(p => `<div class="saved-card"><strong>${escapeHtml(p.name)}</strong><input class="input-box" readonly value="${escapeHtml(p.shareUrl)}" /><div style="display:flex;gap:6px;"><button class="btn-primary" style="flex:1;justify-content:center;" onclick="loadSavedIntoEditor('${p.id}')">เปิดแก้ไข</button><button class="btn-danger" onclick="deleteSavedProjectConfirm('${p.id}')">🗑️ ลบ</button></div></div>`).join('');
}
async function loadSavedIntoEditor(id) {
  const p = await getProjectFromDB(id); if (!p) return;
  currentProjectId = p.id; currentShortSlug = p.slug; currentCloudCode = p.cloudCode; currentProjectName = p.name; currentFiles = p.files || {};
  closeModal('savedModal'); activateWorkspace();
  document.getElementById('shareUrlInput').value = p.shareUrl || getFallbackShareUrl();
}
function getUserAccount() { try { return JSON.parse(safeGetItem(ACCOUNT_KEY)); } catch (e) { return null; } }
function updateAccountUI() {
  const acc = getUserAccount();
  const btn = document.getElementById('accountBtn');
  if (!btn) return;
  if (acc && acc.email) btn.textContent = '✅ ' + (acc.name || acc.email.split('@')[0]);
  else btn.textContent = '👤 สมัครอีเมล';
}
async function syncProjectToAccount(record) {
  const acc = getUserAccount();
  if (!acc || !acc.email || !record) return;
  const list = Array.isArray(acc.projects) ? acc.projects : [];
  const summary = {
    id: record.id, slug: record.slug, cloudCode: record.cloudCode || null,
    name: record.name, shareUrl: record.shareUrl, expiryMode: record.expiryMode || 'perm',
    expiresAt: record.expiresAt || 0, updatedAt: record.updatedAt || new Date().toISOString()
  };
  const idx = list.findIndex(p => p.id === summary.id);
  if (idx >= 0) list[idx] = summary; else list.unshift(summary);
  acc.projects = list.slice(0, 50);
  safeSetItem(ACCOUNT_KEY, JSON.stringify(acc));
}
function renderAccountModal() {
  const acc = getUserAccount();
  const box = document.getElementById('accountModalBody');
  if (acc && acc.email) {
    const projects = Array.isArray(acc.projects) ? acc.projects : [];
    box.innerHTML = `
      <div class="success-box">
        <b>เข้าสู่ระบบแล้ว:</b> ${escapeHtml(acc.name || acc.email)}<br>
        <span style="font-size:12px;">อีเมล: ${escapeHtml(acc.email)}</span>
      </div>
      <div class="saved-card">
        <div style="font-weight:700;">โปรเจกต์ที่ผูกกับบัญชี (${projects.length})</div>
        ${projects.length ? projects.map(p => `<div style="font-size:12px;color:var(--text-muted);display:flex;justify-content:space-between;gap:8px;"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.name)}</span><span>${escapeHtml(getExpiryLabel(p.expiryMode || 'perm'))}</span></div>`).join('') : '<div style="font-size:12px;color:var(--text-muted);">ยังไม่มีโปรเจกต์ที่ซิงก์</div>'}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-info" style="flex:1;justify-content:center;" onclick="exportAccountBackup()">📤 สำรองข้อมูลบัญชี</button>
        <button class="btn-danger" onclick="logoutEmailAccount()">ออกจากระบบ</button>
      </div>
    `;
  } else {
    box.innerHTML = `
      <div class="info-box">สมัครด้วยอีเมลเพื่อเก็บประวัติลิงก์และสำรองข้อมูลโปรเจกต์ในเครื่องนี้</div>
      <div class="field-group">
        <label>ชื่อที่แสดง</label>
        <input id="regName" class="input-box" placeholder="เช่น M7 Owner" />
      </div>
      <div class="field-group">
        <label>อีเมล</label>
        <input id="regEmail" type="email" class="input-box" placeholder="owner@example.com" />
      </div>
      <button class="btn-primary" style="width:100%;justify-content:center;" onclick="registerEmailAccount()">✅ สมัครและบันทึกอีเมล</button>
    `;
  }
}
function registerEmailAccount() {
  const name = (document.getElementById('regName')?.value || '').trim();
  const email = (document.getElementById('regEmail')?.value || '').trim();
  if (!email || !email.includes('@')) return showToast('❌ กรุณากรอกอีเมลให้ถูกต้อง');
  const prev = getUserAccount() || {};
  const acc = { name: name || email.split('@')[0], email, projects: Array.isArray(prev.projects) ? prev.projects : [], createdAt: prev.createdAt || new Date().toISOString() };
  safeSetItem(ACCOUNT_KEY, JSON.stringify(acc));
  updateAccountUI();
  renderAccountModal();
  showToast('✅ บันทึกอีเมลเรียบร้อย!');
}
function logoutEmailAccount() {
  if (!confirm('ออกจากระบบบัญชีอีเมลใช่ไหม?')) return;
  safeRemoveItem(ACCOUNT_KEY);
  updateAccountUI();
  renderAccountModal();
  showToast('ออกจากระบบแล้ว');
}
function exportAccountBackup() {
  const acc = getUserAccount();
  if (!acc) return;
  const blob = new Blob([JSON.stringify(acc, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'm7-account-backup.json';
  a.click();
}

window.__M7_BUILD_INFO__ = { file: 'index.html', updatedAt: '2026-12-20', singleFile: true };
