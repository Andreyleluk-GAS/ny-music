(() => {
'use strict';

const $ = id => document.getElementById(id);

const DEFAULT_SKINS = { all: 'gram', elementary: 'classic', middle: 'gram' };
const VALID_SKINS = new Set(['classic', 'gram', 'tape']);

const state = {
  localMode: false,      // true на http://localhost:8085 с local-server.js
  connected: false,      // true в онлайн-режиме (GitHub API)
  tracks: [],            // текущий рабочий массив треков
  originalTracks: [],    // снимок после загрузки
  skins: { ...DEFAULT_SKINS },
  originalSkins: { ...DEFAULT_SKINS },
  classFilter: 'all',    // 'all' | 1 (Elementary) | 2 (Middle)
  nextIdMin: 1,          // минимально допустимый номер следующего стабильного ID
  unregisteredAudio: [], // файлы в локальной audio/, которых нет в tracks.json
  // Локальные ожидающие сохранения/публикации изменения:
  pendingAudio: new Map(),   // trackId -> { file, ext, objectUrl }
  pendingCovers: new Map(),  // trackId -> { base64, ext, dataUrl } | null (null = удалить обложку)
  pendingLyrics: new Map(),  // trackId -> string (текст lrc) | null (null = удалить lrc)
  previewCovers: new Map(),  // coverPath -> dataUrl (мгновенный показ после публикации)
  deletedPaths: new Set(),   // пути файлов на удаление
  cacheBust: Date.now(),
  dirty: false,
  editingIdx: -1,            // индекс трека в state.tracks
  syncLines: [],
  syncIdx: 0,
  syncStamped: []
};

/* ===== Утилиты ===== */
let toastTimer = null;
function toast(msg, ms = 3200) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function getCfg() {
  return {
    owner: $('ghOwner').value.trim(),
    repo: $('ghRepo').value.trim(),
    branch: $('ghBranch').value.trim() || 'main',
    token: $('ghToken').value.trim()
  };
}

function saveCfg() {
  const c = getCfg();
  localStorage.setItem('ny_adm_owner', c.owner);
  localStorage.setItem('ny_adm_repo', c.repo);
  localStorage.setItem('ny_adm_branch', c.branch);
  if (c.token) localStorage.setItem('ny_adm_token', c.token);
}

function loadCfg() {
  if (localStorage.getItem('ny_adm_owner')) $('ghOwner').value = localStorage.getItem('ny_adm_owner');
  if (localStorage.getItem('ny_adm_repo')) $('ghRepo').value = localStorage.getItem('ny_adm_repo');
  if (localStorage.getItem('ny_adm_branch')) $('ghBranch').value = localStorage.getItem('ny_adm_branch');
  if (localStorage.getItem('ny_adm_token')) $('ghToken').value = localStorage.getItem('ny_adm_token');
}

function nextTrackId() {
  let max = state.nextIdMin - 1;
  for (const t of state.tracks) {
    const m = String(t.id || '').match(/^t(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const next = max + 1;
  state.nextIdMin = next + 1;
  return `t${next}`;
}

function updateNextIdHint(nextIdStr) {
  const m = String(nextIdStr || '').match(/^t(\d+)$/);
  if (m) state.nextIdMin = Math.max(state.nextIdMin, Number(m[1]));
}

function usedEmojis(exceptIdx = -1) {
  return state.tracks
    .filter((_, i) => i !== exceptIdx)
    .map(t => t.emoji)
    .filter(Boolean);
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  return arrayBufferToBase64(bytes.buffer);
}

function base64ToUtf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function resolveAssetUrl(relPath) {
  if (!relPath) return '';
  if (/^(data:|blob:|https?:)/i.test(relPath)) return relPath;
  if (state.previewCovers.has(relPath)) return state.previewCovers.get(relPath);
  if (state.connected) {
    const { owner, repo, branch } = getCfg();
    return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${relPath}?t=${state.cacheBust}`;
  }
  return `${relPath}?t=${state.cacheBust}`;
}

function formatLrcTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  const whole = Math.floor(r);
  const cs = Math.floor((r - whole) * 100);
  return `[${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

function formatFullDur(sec) {
  if (!isFinite(sec) || sec <= 0) return '';
  const totalCs = Math.round(sec * 100);
  const m = Math.floor(totalCs / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function getLrcLastSec(lrcText) {
  if (!lrcText) return 0;
  const re = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  let m, max = 0;
  while ((m = re.exec(lrcText)) !== null) {
    const t = Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0);
    if (t > max) max = t;
  }
  return max;
}

function probeAudioDuration(src) {
  return new Promise(resolve => {
    if (!src) return resolve(0);
    const a = document.createElement('audio');
    a.preload = 'metadata';
    let done = false;
    const finish = val => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      a.removeAttribute('src');
      a.load();
      resolve(isFinite(val) && val > 0 ? val : 0);
    };
    const timer = setTimeout(() => finish(0), 8000);
    a.onloadedmetadata = () => finish(a.duration);
    a.onerror = () => finish(0);
    a.src = src;
  });
}

/* ===== Встроенный парсер ID3v2 / ID3v1 и имени файла ===== */
function decodeId3Text(bytes, encoding) {
  if (!bytes || !bytes.length) return '';
  try {
    if (encoding === 3) {
      return new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '').trim();
    }
    if (encoding === 1 || encoding === 2) {
      let enc = 'utf-16be';
      let slice = bytes;
      if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) { enc = 'utf-16le'; slice = bytes.subarray(2); }
      else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) { enc = 'utf-16be'; slice = bytes.subarray(2); }
      return new TextDecoder(enc).decode(slice).replace(/\0/g, '').trim();
    }
    // ISO-8859-1 часто используется для кириллицы в Windows-1251 у старых MP3
    const hasHigh = bytes.some(b => b >= 0xC0);
    const dec = new TextDecoder(hasHigh ? 'windows-1251' : 'iso-8859-1');
    return dec.decode(bytes).replace(/\0/g, '').trim();
  } catch (e) {
    return '';
  }
}

async function extractMp3Meta(file) {
  const out = { title: '', artist: '' };
  try {
    // Читаем первые 256 КБ для ID3v2
    const headBuf = await file.slice(0, Math.min(file.size, 262144)).arrayBuffer();
    const u = new Uint8Array(headBuf);
    if (u.length > 10 && u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) { // "ID3"
      const ver = u[3];
      const tagSize = ((u[6] & 0x7f) << 21) | ((u[7] & 0x7f) << 14) | ((u[8] & 0x7f) << 7) | (u[9] & 0x7f);
      const end = Math.min(u.length, 10 + tagSize);
      let pos = 10;
      if (u[5] & 0x40) { // extended header
        const extSize = (u[pos] << 24) | (u[pos + 1] << 16) | (u[pos + 2] << 8) | u[pos + 3];
        pos += Math.max(4, extSize);
      }
      while (pos + 10 < end && (!out.title || !out.artist)) {
        const fid = String.fromCharCode(u[pos], u[pos + 1], u[pos + 2], u[pos + 3]);
        if (!/^[A-Z0-9]{4}$/.test(fid)) break;
        const fsize = ver === 4
          ? ((u[pos + 4] & 0x7f) << 21) | ((u[pos + 5] & 0x7f) << 14) | ((u[pos + 6] & 0x7f) << 7) | (u[pos + 7] & 0x7f)
          : (u[pos + 4] << 24) | (u[pos + 5] << 16) | (u[pos + 6] << 8) | u[pos + 7];
        pos += 10;
        if (fsize <= 0 || pos + fsize > end) break;
        if (fid === 'TIT2' && !out.title) {
          out.title = decodeId3Text(u.subarray(pos + 1, pos + fsize), u[pos]);
        } else if (fid === 'TPE1' && !out.artist) {
          out.artist = decodeId3Text(u.subarray(pos + 1, pos + fsize), u[pos]);
        }
        pos += fsize;
      }
    }
    // Фоллбек на ID3v1 в последних 128 байтах
    if ((!out.title || !out.artist) && file.size > 128) {
      const tailBuf = await file.slice(file.size - 128).arrayBuffer();
      const t = new Uint8Array(tailBuf);
      if (t[0] === 0x54 && t[1] === 0x41 && t[2] === 0x47) { // "TAG"
        if (!out.title) out.title = decodeId3Text(t.subarray(3, 33), 0);
        if (!out.artist) out.artist = decodeId3Text(t.subarray(33, 63), 0);
      }
    }
  } catch (e) { /* игнорируем ошибки парсинга */ }

  // Фоллбек из имени файла ("Исполнитель - Название.mp3")
  if (!out.title) {
    let base = file.name.replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '').replace(/_/g, ' ').trim();
    const parts = base.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
      if (!out.artist) out.artist = parts[0].trim();
      out.title = parts.slice(1).join(' - ').trim();
    } else {
      out.title = base || 'Новая песня';
    }
  }
  return out;
}

/* ===== Сжатие загруженной картинки-обложки до 256×256 WebP/PNG ===== */
async function processCoverImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const size = 640;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = (img.height - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    let dataUrl = cv.toDataURL('image/webp', 0.88);
    let ext = 'webp';
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = cv.toDataURL('image/png');
      ext = 'png';
    }
    const base64 = dataUrl.split(',')[1];
    return { base64, ext, dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ===== Поиск караоке в LRCLIB ===== */
function cleanSearch(s) {
  return (s || '').replace(/\(.*?\)|\[.*?\]|«|»|"/g, ' ').replace(/[!?,.:;]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function searchLrclib(title, artist) {
  const t = cleanSearch(title);
  const a = cleanSearch(artist);
  if (!t) return [];
  const queries = [];
  if (a) queries.push(`track_name=${encodeURIComponent(t)}&artist_name=${encodeURIComponent(a)}`);
  queries.push(`q=${encodeURIComponent(a ? `${t} ${a}` : t)}`);
  if (a) queries.push(`q=${encodeURIComponent(t)}`);

  const seen = new Set();
  const results = [];
  for (const qs of queries) {
    try {
      const r = await fetch(`https://lrclib.net/api/search?${qs}`);
      if (!r.ok) continue;
      const arr = await r.json();
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item.syncedLyrics && !item.plainLyrics) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        results.push(item);
      }
      if (results.some(x => x.syncedLyrics)) break;
    } catch (e) { /* ignore */ }
  }
  // Синхронизированные сверху
  results.sort((x, y) => Number(Boolean(y.syncedLyrics)) - Number(Boolean(x.syncedLyrics)));
  return results.slice(0, 8);
}

/* ===== GitHub API ===== */
async function ghReq(path, options = {}) {
  const { owner, repo, token } = getCfg();
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${path}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(options.headers || {})
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(url, { ...options, headers });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) {}
  if (!resp.ok) {
    const msg = (data && data.message) || `GitHub HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return data;
}

/* ===== Локальный режим (http://localhost:8085 + local-server.js) ===== */
function renderUnregisteredBanner() {
  const box = $('unregBanner');
  if (!state.localMode || !state.unregisteredAudio.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const names = state.unregisteredAudio.map(f => f.name).join(', ');
  box.hidden = false;
  box.innerHTML = `
    <div>📂 В локальной папке <b>audio/</b> найдены новые файлы вне плейлиста: <b></b></div>
    <button class="btn sm gold" type="button" id="addUnregBtn">+ Добавить в плейлист</button>
  `;
  box.querySelector('b:last-of-type').textContent = names;
  box.querySelector('#addUnregBtn').onclick = async () => {
    const items = state.unregisteredAudio.map(f => {
      const base = f.name.replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '').replace(/_/g, ' ').trim();
      const parts = base.split(/\s+[-–—]\s+/);
      const artist = parts.length >= 2 ? parts[0].trim() : '';
      const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : (base || f.name);
      const emoji = window.SmartEmoji ? window.SmartEmoji.pick(title, artist, usedEmojis()) : '🎄';
      return { path: f.path, title, artist, emoji };
    });
    const r = await fetch('/api/local/reconcile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addAudio: items })
    });
    const data = await r.json();
    if (!r.ok || !data.ok) { toast(`Ошибка: ${data.error || r.status}`, 5000); return; }
    applyLocalState(data);
    toast(`Добавлено в локальный плейлист: ${items.length} ✓`);
  };
}

function normalizeSkins(raw) {
  const out = { ...DEFAULT_SKINS };
  if (raw && typeof raw === 'object') {
    for (const k of ['all', 'elementary', 'middle']) {
      if (VALID_SKINS.has(raw[k])) out[k] = raw[k];
    }
  }
  return out;
}

function isSkinsDirty() {
  return ['all', 'elementary', 'middle'].some(k => state.skins[k] !== state.originalSkins[k]);
}

function renderSkinsBox() {
  const map = [
    ['all', 'skinAll', 'skinRowAll'],
    ['elementary', 'skinElementary', 'skinRowElementary'],
    ['middle', 'skinMiddle', 'skinRowMiddle']
  ];
  for (const [k, selId, rowId] of map) {
    const sel = $(selId);
    const row = $(rowId);
    if (sel) sel.value = state.skins[k] || DEFAULT_SKINS[k];
    if (row) row.classList.toggle('dirty', state.skins[k] !== state.originalSkins[k]);
  }
  const dirty = isSkinsDirty();
  const statusEl = $('skinsStatus');
  const saveBtn = $('saveSkinsBtn');
  if (statusEl) {
    statusEl.className = dirty ? 'pill warn' : 'pill ok';
    statusEl.textContent = dirty ? 'Есть несохранённые изменения' : '✓ Сохранено';
  }
  if (saveBtn) {
    saveBtn.hidden = !dirty;
    saveBtn.textContent = state.localMode ? '💾 Сохранить скины' : '🚀 Опубликовать скины';
  }
}

function applyLocalState(data) {
  state.localMode = true;
  state.connected = false;
  state.cacheBust = Date.now();
  state.tracks = data.tracks || [];
  state.originalTracks = JSON.parse(JSON.stringify(state.tracks));
  state.skins = normalizeSkins(data.skins);
  state.originalSkins = { ...state.skins };
  state.unregisteredAudio = data.unregisteredAudio || [];
  updateNextIdHint(data.nextId);
  clearPending();

  $('localBox').hidden = false;
  $('githubBox').hidden = true;
  $('publishBtn').textContent = '💾 Сохранить в локальные папки';
  $('localStatus').className = 'pill ok';
  $('localStatus').textContent = `🏠 Локальные папки (${state.tracks.length} треков)`;
  renderUnregisteredBanner();
  renderSkinsBox();
  renderList();
}

async function detectAndLoadLocal(showToast = false) {
  const isLocalHost = /^(localhost|127\.0\.0\.1)$/i.test(location.hostname);
  if (!isLocalHost) return false;
  try {
    const r = await fetch('/api/local/status?t=' + Date.now());
    if (!r.ok) return false;
    const data = await r.json();
    if (!data || !data.ok || data.mode !== 'local') return false;
    applyLocalState(data);
    if (showToast) {
      toast(data.linked && data.linked.length
        ? `Папки пересканированы · автоподвязано: ${data.linked.length} ✓`
        : 'Локальные папки синхронизированы ✓');
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function saveLocalToDisk() {
  const btn = $('publishBtn');
  btn.disabled = true;
  const setStatus = txt => { $('pubInfo').textContent = txt; };
  try {
    setStatus('Подготовка файлов для записи на диск...');
    const audioUploads = [];
    for (const [id, info] of state.pendingAudio.entries()) {
      const t = state.tracks.find(x => x.id === id);
      if (!t) continue;
      setStatus(`Копирование MP3: ${t.title}...`);
      const buf = await info.file.arrayBuffer();
      audioUploads.push({ id, path: t.file, base64: arrayBufferToBase64(buf) });
    }
    const coverUploads = [];
    for (const [id, cov] of state.pendingCovers.entries()) {
      const t = state.tracks.find(x => x.id === id);
      if (!t || !cov || !t.cover) continue;
      coverUploads.push({ id, path: t.cover, base64: cov.base64 });
    }
    const lyricsUploads = [];
    for (const [id, lrcText] of state.pendingLyrics.entries()) {
      const t = state.tracks.find(x => x.id === id);
      if (!t || !lrcText || !t.lyrics) continue;
      lyricsUploads.push({ id, path: t.lyrics, text: lrcText });
    }

    setStatus('Сохранение в локальные папки...');
    const resp = await fetch('/api/local/tracks/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tracks: state.tracks,
        skins: state.skins,
        audioUploads,
        coverUploads,
        lyricsUploads,
        deletedPaths: [...state.deletedPaths]
      })
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);

    state.cacheBust = Date.now();
    state.tracks = data.tracks;
    state.originalTracks = JSON.parse(JSON.stringify(data.tracks));
    if (data.skins) {
      state.skins = normalizeSkins(data.skins);
      state.originalSkins = { ...state.skins };
      try { localStorage.setItem('ny_skins_cache', JSON.stringify(state.skins)); } catch (_) {}
    }
    updateNextIdHint(data.nextId);
    clearPending();
    $('localStatus').textContent = `🏠 Локальные папки (${state.tracks.length} треков)`;
    renderSkinsBox();
    renderList();
    toast('💾 Сохранено на диск! Изменения сразу активны локально.', 4500);
    return true;
  } catch (e) {
    console.error(e);
    toast(`Ошибка сохранения: ${e.message}`, 6000);
    updatePublishBar();
    return false;
  } finally {
    btn.disabled = false;
  }
}

/* ===== Модалка двусторонней синхронизации Local <-> GitHub ===== */
function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function openSyncGitModal() {
  if (state.dirty) {
    const ok = await saveLocalToDisk();
    if (!ok) return;
  }
  if ($('syncGitModal').hidden) AdminNav.pushAction('sync');
  $('syncGitModal').hidden = false;
  $('syncGitBody').innerHTML = '<div style="padding:12px 0">⏳ Выполняется <code>git fetch origin main</code> и сравнение локальных папок с GitHub...</div>';
  $('syncCodeWrap').style.display = 'none';
  $('syncGitActions').innerHTML = '';

  try {
    const r = await fetch('/api/local/sync/diff?t=' + Date.now());
    const diff = await r.json();
    if (!diff || !diff.ok) {
      $('syncGitBody').innerHTML = `<div class="diff-sec danger"><h4>⚠️ Ошибка связи с GitHub</h4><div style="font-size:0.82rem">${escHtml(diff && diff.error || 'Неизвестная ошибка')}</div></div>`;
      $('syncGitActions').innerHTML = '<button class="btn" type="button" id="syncCancelBtn">Закрыть</button>';
      $('syncCancelBtn').onclick = () => { $('syncGitModal').hidden = true; };
      return;
    }
    renderSyncDiffModal(diff);
  } catch (e) {
    $('syncGitBody').innerHTML = `<div class="diff-sec danger"><h4>⚠️ Ошибка</h4><div>${escHtml(e.message)}</div></div>`;
    $('syncGitActions').innerHTML = '<button class="btn" type="button" id="syncCancelBtn">Закрыть</button>';
    $('syncCancelBtn').onclick = () => { $('syncGitModal').hidden = true; };
  }
}

function renderSyncDiffModal(diff) {
  const parts = [];
  if (diff.isIdentical) {
    parts.push('<div class="diff-sec ok"><h4>✓ Локальные папки и GitHub полностью одинаковы</h4><div style="font-size:0.82rem;color:#a7f3d0">Расхождений в tracks.json, audio/, covers/, lyrics/ и коде сайта нет.</div></div>');
  } else {
    if (diff.tracksRemoteOnly.length || diff.remoteOnlyFiles.length) {
      const items = [];
      for (const t of diff.tracksRemoteOnly) items.push(`<b>Новый трек онлайн (${escHtml(t.id)}):</b> ${escHtml(t.title)} — ${escHtml(t.artist)}`);
      for (const f of diff.remoteOnlyFiles) items.push(`Файл онлайн: <code>${escHtml(f.path)}</code> (${escHtml(f.action)})`);
      parts.push(`<div class="diff-sec remote"><h4>🔵 Есть на GitHub, но нет локально (${items.length})</h4><ul>${items.map(x => `<li>${x}</li>`).join('')}</ul></div>`);
    }
    if (diff.conflictFiles.length) {
      const items = diff.conflictFiles.map(f => `<code>${escHtml(f.path)}</code> — изменён и локально, и на GitHub`);
      parts.push(`<div class="diff-sec conflict"><h4>🟡 Изменены с обеих сторон (${items.length})</h4><ul>${items.map(x => `<li>${x}</li>`).join('')}</ul></div>`);
    }
    if (diff.tracksLocalOnly.length || diff.localOnlyFiles.length || diff.orderChanged) {
      const items = [];
      for (const t of diff.tracksLocalOnly) items.push(`<b>Новый локальный трек (${escHtml(t.id)}):</b> ${escHtml(t.title)} — ${escHtml(t.artist)}`);
      if (diff.orderChanged) items.push('<b>Изменён порядок треков</b> (ID и реакции сохраняются)');
      for (const f of diff.localOnlyFiles) items.push(`Локальный файл: <code>${escHtml(f.path)}</code>`);
      parts.push(`<div class="diff-sec ok"><h4>🟢 Локальные изменения к отправке (${items.length})</h4><ul>${items.map(x => `<li>${x}</li>`).join('')}</ul></div>`);
    }
    if (diff.tracksDeletedLocal.length || diff.deletedLocallyFiles.length) {
      const items = [];
      for (const t of diff.tracksDeletedLocal) items.push(`<b>Удалён трек (${escHtml(t.id)}):</b> ${escHtml(t.title)}`);
      for (const f of diff.deletedLocallyFiles) items.push(`Удалён файл: <code>${escHtml(f.path)}</code>`);
      parts.push(`<div class="diff-sec danger"><h4>🔴 Удалены локально (${items.length})</h4><ul>${items.map(x => `<li>${x}</li>`).join('')}</ul></div>`);
    }
  }

  $('syncGitBody').innerHTML = parts.join('') || '<div class="diff-sec ok"><h4>✓ Контент (audio, covers, lyrics, tracks.json) совпадает</h4></div>';

  // Опциональная галочка для кода сайта
  if (diff.codeChanges && diff.codeChanges.length) {
    $('syncCodeWrap').style.display = 'flex';
    $('syncIncludeCode').checked = false;
    const sample = diff.codeChanges.slice(0, 4).map(c => c.path).join(', ') + (diff.codeChanges.length > 4 ? ` и ещё ${diff.codeChanges.length - 4}` : '');
    $('syncIncludeCodeLbl').textContent = `Также загрузить изменения кода сайта (${diff.codeChanges.length}: ${sample})`;
  } else {
    $('syncCodeWrap').style.display = 'none';
    $('syncIncludeCode').checked = false;
  }

  const acts = $('syncGitActions');
  acts.innerHTML = '';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn';
  cancelBtn.type = 'button';
  cancelBtn.textContent = diff.isIdentical ? 'Закрыть' : 'Отмена';
  cancelBtn.onclick = () => { $('syncGitModal').hidden = true; };
  acts.appendChild(cancelBtn);

  if (diff.hasRemoteChanges) {
    const pullBtn = document.createElement('button');
    pullBtn.className = 'btn gold';
    pullBtn.type = 'button';
    pullBtn.textContent = '⬇️ Скачать с GitHub в локал и объединить';
    pullBtn.onclick = () => runLocalPull(pullBtn);
    acts.appendChild(pullBtn);

    const forceBtn = document.createElement('button');
    forceBtn.className = 'btn danger';
    forceBtn.type = 'button';
    forceBtn.textContent = '⬆️ Отменить онлайн и записать локал';
    forceBtn.onclick = () => {
      const warnList = [
        ...diff.tracksRemoteOnly.map(t => `• Трек ${t.id}: ${t.title}`),
        ...diff.remoteOnlyFiles.map(f => `• Файл: ${f.path}`),
        ...diff.conflictFiles.map(f => `• Конфликт: ${f.path}`)
      ].slice(0, 12).join('\n');
      if (!confirm(`ВНИМАНИЕ! Онлайн-изменения, которых нет локально, будут затёрты локальной версией:\n\n${warnList}\n\nПродолжить перезапись GitHub строго локальными папками?`)) return;
      runLocalPush('overwrite', forceBtn);
    };
    acts.appendChild(forceBtn);
  } else if (!diff.isIdentical) {
    const pushBtn = document.createElement('button');
    pushBtn.className = 'btn gold';
    pushBtn.type = 'button';
    pushBtn.textContent = '🚀 Загрузить на GitHub';
    pushBtn.onclick = () => runLocalPush('safe', pushBtn);
    acts.appendChild(pushBtn);
  }
}

async function runLocalPull(btn) {
  btn.disabled = true;
  btn.textContent = '⏳ Скачивание в локал...';
  try {
    const r = await fetch('/api/local/sync/pull', { method: 'POST' });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || `HTTP ${r.status}`);
    applyLocalState(data);
    $('syncGitModal').hidden = true;
    toast(`⬇️ Скачано в локал: файлов ${data.downloaded.length}, треков добавлено ${data.addedTracks.length}. Можно продолжать редактирование!`, 5500);
  } catch (e) {
    toast(`Ошибка скачивания: ${e.message}`, 6000);
    btn.disabled = false;
    btn.textContent = '⬇️ Скачать с GitHub в локал и объединить';
  }
}

async function runLocalPush(mode, btn) {
  btn.disabled = true;
  const origText = btn.textContent;
  btn.textContent = '⏳ Отправка на GitHub...';
  try {
    const includeCode = Boolean($('syncIncludeCode') && $('syncIncludeCode').checked);
    const r = await fetch('/api/local/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, includeCode })
    });
    const data = await r.json();
    if (r.status === 409 && data.needsDecision && data.diff) {
      renderSyncDiffModal(data.diff);
      return;
    }
    if (!r.ok || !data.ok) throw new Error(data.error || `HTTP ${r.status}`);
    $('syncGitModal').hidden = true;
    await detectAndLoadLocal(false);
    toast(data.noop
      ? (data.message || 'Локал и GitHub уже совпадают')
      : `🎉 Синхронизировано с GitHub (${data.commitSha})! Локал и онлайн полностью одинаковы.`, 5500);
  } catch (e) {
    toast(`Ошибка отправки: ${e.message}`, 6000);
    btn.disabled = false;
    btn.textContent = origText;
  }
}

async function loadPlaylist(fromGitHub = false) {
  if (!fromGitHub) {
    const localOk = await detectAndLoadLocal(false);
    if (localOk) return;
  }
  const statusEl = $('connStatus');
  if (fromGitHub) {
    saveCfg();
    const { token, branch } = getCfg();
    if (!token) {
      toast('Введите GitHub Token для подключения');
      return;
    }
    statusEl.className = 'pill warn';
    statusEl.textContent = 'Подключение...';
    try {
      const [fileData, skinsFileData, lrcDir, covDir] = await Promise.all([
        ghReq(`/contents/tracks.json?ref=${encodeURIComponent(branch)}`),
        ghReq(`/contents/skins.json?ref=${encodeURIComponent(branch)}`).catch(() => null),
        ghReq(`/contents/lyrics?ref=${encodeURIComponent(branch)}`).catch(() => []),
        ghReq(`/contents/covers?ref=${encodeURIComponent(branch)}`).catch(() => [])
      ]);
      const raw = base64ToUtf8(fileData.content);
      const parsed = JSON.parse(raw);
      let loadedSkins = { ...DEFAULT_SKINS };
      if (skinsFileData && skinsFileData.content) {
        try { loadedSkins = normalizeSkins(JSON.parse(base64ToUtf8(skinsFileData.content))); } catch (_) {}
      }

      // Синхронизируем с фактическими файлами в папках lyrics/ и covers/ на GitHub
      const lrcSet = new Set(Array.isArray(lrcDir) ? lrcDir.map(f => f.name) : []);
      const covMap = new Map();
      if (Array.isArray(covDir)) {
        for (const f of covDir) {
          const base = String(f.name || '').replace(/\.[^.]+$/, '');
          if (base) covMap.set(base, `covers/${f.name}`);
        }
      }
      let autoSynced = 0;
      for (const t of parsed) {
        if (!t.lyrics && lrcSet.has(`${t.id}.lrc`)) {
          t.lyrics = `lyrics/${t.id}.lrc`;
          autoSynced++;
        }
        if (!t.cover && covMap.has(t.id)) {
          t.cover = covMap.get(t.id);
          autoSynced++;
        }
      }

      state.connected = true;
      state.cacheBust = Date.now();
      state.tracks = parsed;
      state.originalTracks = JSON.parse(JSON.stringify(parsed));
      state.skins = { ...loadedSkins };
      state.originalSkins = { ...loadedSkins };
      clearPending();
      if (autoSynced > 0) {
        state.dirty = true;
        updatePublishBar();
      }
      statusEl.className = 'pill ok';
      statusEl.textContent = `✓ Подключено (${parsed.length} треков)`;
      toast(autoSynced > 0
        ? `Плейлист загружен ✓ Найдено и привязано файлов из папок: ${autoSynced} (нажмите «Опубликовать»)`
        : 'Плейлист загружен из GitHub ✓');
      renderSkinsBox();
      renderList();
      return;
    } catch (e) {
      state.connected = false;
      statusEl.className = 'pill err';
      statusEl.textContent = 'Ошибка подключения';
      toast(`Ошибка GitHub: ${e.message}`, 5000);
      return;
    }
  }

  // Автозагрузка: если есть токен — пробуем GitHub, иначе локальный tracks.json
  if (getCfg().token) {
    await loadPlaylist(true);
    return;
  }
  try {
    const [r, sr] = await Promise.all([
      fetch('tracks.json?t=' + Date.now()),
      fetch('skins.json?t=' + Date.now()).catch(() => null)
    ]);
    if (sr && sr.ok) {
      const sk = normalizeSkins(await sr.json().catch(() => null));
      state.skins = { ...sk };
      state.originalSkins = { ...sk };
    }
    if (r.ok) {
      const parsed = await r.json();
      state.tracks = parsed;
      state.originalTracks = JSON.parse(JSON.stringify(parsed));
      statusEl.className = 'pill warn';
      statusEl.textContent = 'Локальный просмотр (введите токен для публикации)';
      renderSkinsBox();
      renderList();
    }
  } catch (_) {}
}

function clearPending() {
  for (const v of state.pendingAudio.values()) {
    if (v && v.objectUrl) URL.revokeObjectURL(v.objectUrl);
  }
  state.pendingAudio.clear();
  state.pendingCovers.clear();
  state.pendingLyrics.clear();
  state.deletedPaths.clear();
  state.dirty = false;
  updatePublishBar();
}

function markDirty() {
  state.dirty = true;
  updatePublishBar();
  renderList();
}

function updatePublishBar() {
  const bar = $('publishBar');
  if (!state.dirty) { bar.hidden = true; return; }
  bar.hidden = false;
  const parts = [];
  if (isSkinsDirty()) parts.push('скины по умолчанию');
  if (state.pendingAudio.size) parts.push(`аудио: ${state.pendingAudio.size}`);
  if (state.pendingCovers.size) parts.push(`обложек: ${state.pendingCovers.size}`);
  if (state.pendingLyrics.size) parts.push(`текстов: ${state.pendingLyrics.size}`);
  if (state.deletedPaths.size) parts.push(`удалений: ${state.deletedPaths.size}`);
  $('pubInfo').textContent = `Несохранённые изменения (${parts.length ? parts.join(' · ') : 'плейлист обновлён'})`;
}

async function publishToGitHub() {
  const cfg = getCfg();
  if (!cfg.token) {
    toast('Сначала введите GitHub Token в блоке «Подключение к GitHub»', 4500);
    $('ghToken').focus();
    return;
  }
  saveCfg();
  const btn = $('publishBtn');
  btn.disabled = true;
  const setStatus = txt => { $('pubInfo').textContent = txt; };

  try {
    setStatus('1/4 Получаем актуальное состояние ветки...');
    const refData = await ghReq(`/git/ref/heads/${encodeURIComponent(cfg.branch)}`);
    const headSha = refData.object.sha;
    const commitData = await ghReq(`/git/commits/${headSha}`);
    const baseTreeSha = commitData.tree.sha;

    const treeEntries = [];

    // 1. Загрузка новых/заменённых аудиофайлов
    let idx = 0;
    const totalAudio = state.pendingAudio.size;
    for (const [id, info] of state.pendingAudio.entries()) {
      idx++;
      const t = state.tracks.find(x => x.id === id);
      if (!t) continue;
      setStatus(`2/4 Загрузка MP3 (${idx}/${totalAudio}): ${t.title}...`);
      const buf = await info.file.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);
      const blob = await ghReq('/git/blobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: b64, encoding: 'base64' })
      });
      treeEntries.push({ path: t.file, mode: '100644', type: 'blob', sha: blob.sha });
    }

    // 2. Загрузка обложек
    for (const [id, cov] of state.pendingCovers.entries()) {
      const t = state.tracks.find(x => x.id === id);
      if (!t || !cov) continue;
      setStatus(`3/4 Загрузка обложки: ${t.title}...`);
      const blob = await ghReq('/git/blobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: cov.base64, encoding: 'base64' })
      });
      treeEntries.push({ path: t.cover, mode: '100644', type: 'blob', sha: blob.sha });
    }

    // 3. Загрузка текстов караоке
    for (const [id, lrcText] of state.pendingLyrics.entries()) {
      const t = state.tracks.find(x => x.id === id);
      if (!t || !lrcText || !t.lyrics) continue;
      setStatus(`3/4 Загрузка караоке: ${t.title}...`);
      const blob = await ghReq('/git/blobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: utf8ToBase64(lrcText.trim() + '\n'), encoding: 'base64' })
      });
      treeEntries.push({ path: t.lyrics, mode: '100644', type: 'blob', sha: blob.sha });
    }

    // 4. Удалённые файлы (sha: null удаляет файл из дерева Git)
    const activePaths = new Set();
    for (const t of state.tracks) {
      if (t.file) activePaths.add(t.file);
      if (t.cover) activePaths.add(t.cover);
      if (t.lyrics) activePaths.add(t.lyrics);
    }
    for (const delPath of state.deletedPaths) {
      if (!activePaths.has(delPath)) {
        treeEntries.push({ path: delPath, mode: '100644', type: 'blob', sha: null });
      }
    }

    // 5. Обновлённый tracks.json (убираем служебные поля, если вдруг есть)
    setStatus('4/4 Сохраняем tracks.json и создаём коммит...');
    const cleanTracks = state.tracks.map(t => {
      const obj = {
        id: t.id,
        title: t.title,
        artist: t.artist || '',
        file: t.file,
        emoji: t.emoji || (window.SmartEmoji ? window.SmartEmoji.pick(t.title, t.artist) : '🎄'),
        classes: getTrackClasses(t)
      };
      if (t.cover) obj.cover = t.cover;
      if (t.lyrics) obj.lyrics = t.lyrics;
      return obj;
    });
    const jsonBlob = await ghReq('/git/blobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: utf8ToBase64(JSON.stringify(cleanTracks, null, 2) + '\n'), encoding: 'base64' })
    });
    treeEntries.push({ path: 'tracks.json', mode: '100644', type: 'blob', sha: jsonBlob.sha });

    // 6. Обновлённый skins.json (скины по умолчанию для All / Elementary / Middle)
    const cleanSkins = normalizeSkins(state.skins);
    const skinsBlob = await ghReq('/git/blobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: utf8ToBase64(JSON.stringify(cleanSkins, null, 2) + '\n'), encoding: 'base64' })
    });
    treeEntries.push({ path: 'skins.json', mode: '100644', type: 'blob', sha: skinsBlob.sha });

    const newTree = await ghReq('/git/trees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries })
    });

    const msg = `Admin: update playlist (${cleanTracks.length} tracks)`;
    const newCommit = await ghReq('/git/commits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, tree: newTree.sha, parents: [headSha] })
    });

    await ghReq(`/git/refs/heads/${encodeURIComponent(cfg.branch)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: newCommit.sha })
    });

    // Сохраняем превью только что загруженных обложек в памяти, чтобы не ждать CDN/Pages
    for (const [id, cov] of state.pendingCovers.entries()) {
      const t = cleanTracks.find(x => x.id === id);
      if (t && t.cover && cov && cov.dataUrl) state.previewCovers.set(t.cover, cov.dataUrl);
    }
    for (const delPath of state.deletedPaths) state.previewCovers.delete(delPath);

    state.cacheBust = Date.now();
    state.tracks = cleanTracks;
    state.originalTracks = JSON.parse(JSON.stringify(cleanTracks));
    state.skins = { ...cleanSkins };
    state.originalSkins = { ...cleanSkins };
    try { localStorage.setItem('ny_skins_cache', JSON.stringify(cleanSkins)); } catch (_) {}
    clearPending();
    renderSkinsBox();
    renderList();
    $('connStatus').className = 'pill ok';
    $('connStatus').textContent = `✓ Опубликовано (${cleanTracks.length} треков)`;
    toast('🎉 Опубликовано на GitHub! Сайт обновится через 1–2 минуты.', 5500);
  } catch (e) {
    console.error(e);
    toast(`Ошибка публикации: ${e.message}`, 6000);
    updatePublishBar();
  } finally {
    btn.disabled = false;
  }
}

/* ===== Классы (Elementary = 1, Middle = 2) и рендер списка треков ===== */
function getTrackClasses(t) {
  if (!t || !Array.isArray(t.classes)) return [1, 2];
  const out = [];
  if (t.classes.includes(1) || t.classes.includes('1')) out.push(1);
  if (t.classes.includes(2) || t.classes.includes('2')) out.push(2);
  return out;
}

function hasClass(t, clsNum) {
  return getTrackClasses(t).includes(clsNum);
}

function toggleTrackClass(idx, clsNum, checked) {
  const t = state.tracks[idx];
  if (!t) return;
  const set = new Set(getTrackClasses(t));
  if (checked) set.add(clsNum); else set.delete(clsNum);
  t.classes = [1, 2].filter(n => set.has(n));
  markDirty();
}

function getTrackCoverSrc(t) {
  const pend = state.pendingCovers.get(t.id);
  if (pend && pend.dataUrl) return pend.dataUrl;
  if (pend === null) return '';
  return t.cover ? resolveAssetUrl(t.cover) : '';
}

function renderList() {
  const list = $('trackList');
  list.innerHTML = '';

  // Считаем условную сквозную нумерацию для каждого класса
  const posC1 = new Map();
  const posC2 = new Map();
  let c1Count = 0, c2Count = 0;
  state.tracks.forEach((t, i) => {
    if (hasClass(t, 1)) posC1.set(i, ++c1Count);
    if (hasClass(t, 2)) posC2.set(i, ++c2Count);
  });

  if ($('ftAll')) $('ftAll').textContent = `Все (${state.tracks.length})`;
  if ($('ftC1')) $('ftC1').textContent = `Elementary (${c1Count})`;
  if ($('ftC2')) $('ftC2').textContent = `Middle (${c2Count})`;
  document.querySelectorAll('#classFilterBar .ftab').forEach(btn => {
    const f = btn.dataset.filter;
    btn.classList.toggle('active', String(state.classFilter) === f);
  });

  const visibleIndices = [];
  state.tracks.forEach((t, i) => {
    if (state.classFilter === 'all' || hasClass(t, state.classFilter)) visibleIndices.push(i);
  });

  const labelMap = { all: `${state.tracks.length} треков`, 1: `Elementary: ${c1Count}`, 2: `Middle: ${c2Count}` };
  $('plCount').textContent = labelMap[state.classFilter] || `${state.tracks.length} треков`;

  if (!visibleIndices.length) {
    list.innerHTML = '<div style="padding:18px;text-align:center;color:var(--muted);font-size:0.86rem">В этом классе пока нет выбранных треков. Переключитесь на «Все» и отметьте нужные песни.</div>';
    return;
  }

  visibleIndices.forEach((i, visPos) => {
    const t = state.tracks[i];
    const inC1 = hasClass(t, 1);
    const inC2 = hasClass(t, 2);
    const isNewOrEdited = state.pendingAudio.has(t.id) || state.pendingCovers.has(t.id) || state.pendingLyrics.has(t.id);
    const card = document.createElement('div');
    card.className = 'item-card' + (isNewOrEdited ? ' dirty' : '');

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    thumb.title = 'Нажмите для редактирования';
    const covSrc = getTrackCoverSrc(t);
    if (covSrc) {
      thumb.innerHTML = `<img src="${covSrc}" alt="">`;
    } else {
      thumb.textContent = t.emoji || '🎄';
    }
    thumb.onclick = () => openEditor(i);

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    const tags = [];
    tags.push(`<span class="tag">${t.id}</span>`);
    if (covSrc) tags.push('<span class="tag gold">🖼️ Картинка</span>');
    if (t.lyrics || (state.pendingLyrics.get(t.id))) tags.push('<span class="tag ok">🎤 Караоке</span>');
    else tags.push('<span class="tag">Без текста</span>');
    if (state.pendingAudio.has(t.id)) tags.push('<span class="tag gold">🆕 Новый MP3</span>');
    if (state.classFilter === 'all') {
      if (inC1) tags.push(`<span class="tag c1">Elem #${posC1.get(i)}</span>`);
      if (inC2) tags.push(`<span class="tag c2">Mid #${posC2.get(i)}</span>`);
      if (!inC1 && !inC2) tags.push('<span class="tag">Скрыт</span>');
    }

    meta.innerHTML = `
      <div class="item-title"></div>
      <div class="item-sub"></div>
      <div class="tags">${tags.join('')}</div>
    `;
    const displayNum = visPos + 1;
    meta.querySelector('.item-title').textContent = `${displayNum}. ${t.title}`;
    meta.querySelector('.item-sub').textContent = t.artist || 'Исполнитель не указан';

    const acts = document.createElement('div');
    acts.className = 'item-acts';
    acts.innerHTML = `
      <button class="btn sm" data-act="up" ${visPos === 0 ? 'disabled' : ''} title="Выше">↑</button>
      <button class="btn sm" data-act="down" ${visPos === visibleIndices.length - 1 ? 'disabled' : ''} title="Ниже">↓</button>
      <button class="btn sm mint" data-act="edit">✏️ Изменить</button>
      <button class="btn sm danger" data-act="del" title="Удалить трек">🗑️</button>
      <label class="cls-chk c1${inC1 ? ' on' : ''}" title="Показывать в Elementary">
        <input type="checkbox" data-cls="1"${inC1 ? ' checked' : ''}><span>Elem</span>
      </label>
      <label class="cls-chk c2${inC2 ? ' on' : ''}" title="Показывать в Middle">
        <input type="checkbox" data-cls="2"${inC2 ? ' checked' : ''}><span>Mid</span>
      </label>
    `;
    acts.querySelector('[data-act="up"]').onclick = () => {
      if (visPos > 0) swapTracks(i, visibleIndices[visPos - 1]);
    };
    acts.querySelector('[data-act="down"]').onclick = () => {
      if (visPos < visibleIndices.length - 1) swapTracks(i, visibleIndices[visPos + 1]);
    };
    acts.querySelector('[data-act="edit"]').onclick = () => openEditor(i);
    acts.querySelector('[data-act="del"]').onclick = () => deleteTrack(i);
    acts.querySelectorAll('input[data-cls]').forEach(inp => {
      inp.onchange = () => toggleTrackClass(i, Number(inp.dataset.cls), inp.checked);
    });

    card.append(thumb, meta, acts);
    list.appendChild(card);
  });
}

function swapTracks(i, j) {
  if (i < 0 || j < 0 || i >= state.tracks.length || j >= state.tracks.length || i === j) return;
  const tmp = state.tracks[i];
  state.tracks[i] = state.tracks[j];
  state.tracks[j] = tmp;
  markDirty();
}

function deleteTrack(i) {
  const t = state.tracks[i];
  if (!confirm(`Удалить трек «${t.title}» из плейлиста?`)) return;
  if (t.file) state.deletedPaths.add(t.file);
  if (t.cover) state.deletedPaths.add(t.cover);
  if (t.lyrics) state.deletedPaths.add(t.lyrics);
  const pa = state.pendingAudio.get(t.id);
  if (pa && pa.objectUrl) URL.revokeObjectURL(pa.objectUrl);
  state.pendingAudio.delete(t.id);
  state.pendingCovers.delete(t.id);
  state.pendingLyrics.delete(t.id);
  state.tracks.splice(i, 1);
  markDirty();
}

/* ===== Массовое добавление MP3 (Drag & Drop) ===== */
async function handleNewMp3Files(fileList) {
  const files = Array.from(fileList || []).filter(f => /\.(mp3|m4a|ogg|wav)$/i.test(f.name) || (f.type && f.type.startsWith('audio/')));
  if (!files.length) { toast('Выберите аудиофайлы (MP3, M4A, OGG, WAV)'); return; }

  toast(`Обработка ${files.length} файл(ов)...`);
  let firstAddedIdx = -1;

  for (const file of files) {
    const id = nextTrackId();
    const num = id.slice(1);
    const extMatch = file.name.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? '.' + extMatch[1].toLowerCase() : '.mp3';
    const meta = await extractMp3Meta(file);
    const emoji = window.SmartEmoji ? window.SmartEmoji.pick(meta.title, meta.artist, usedEmojis()) : '🎄';

    const track = {
      id,
      title: meta.title,
      artist: meta.artist,
      file: `audio/track${num}${ext}`,
      emoji,
      classes: [1, 2]
    };
    state.tracks.push(track);
    if (firstAddedIdx < 0) firstAddedIdx = state.tracks.length - 1;
    state.pendingAudio.set(id, { file, ext, objectUrl: URL.createObjectURL(file) });

    // Фоновый автопоиск синхронизированного караоке (только при хорошем совпадении артиста/названия)
    searchLrclib(track.title, track.artist).then(hits => {
      const aLow = cleanSearch(track.artist).toLowerCase();
      const tLow = cleanSearch(track.title).toLowerCase();
      const best = hits.find(h => {
        if (!h.syncedLyrics) return false;
        const ha = cleanSearch(h.artistName).toLowerCase();
        const ht = cleanSearch(h.trackName).toLowerCase();
        const titleOk = ht && (ht.includes(tLow) || tLow.includes(ht));
        const artistOk = !aLow || (ha && (ha.includes(aLow) || aLow.includes(ha)));
        return titleOk && artistOk;
      });
      if (best && !state.pendingLyrics.has(track.id)) {
        track.lyrics = `lyrics/${track.id}.lrc`;
        state.pendingLyrics.set(track.id, best.syncedLyrics.trim());
        renderList();
        updatePublishBar();
      }
    }).catch(() => {});
  }

  markDirty();
  if (files.length === 1 && firstAddedIdx >= 0) {
    openEditor(firstAddedIdx);
  } else {
    toast(`Добавлено треков: ${files.length}. Можно отредактировать или сразу опубликовать!`);
  }
}

/* ===== Модальное окно редактирования + тапалка караоке ===== */
let modalCoverDraft = undefined; // undefined = не меняли, null = удалить, {base64, ext, dataUrl} = новая картинка
let modalAudioDraft = null;      // { file, ext, objectUrl }
let modalAudioDurationSec = 0;
let modalLyricsLoadFailed = false;
let modalLyricsInitial = '';

async function updateEditorAudioDuration(expectedIdx) {
  const badge = $('edAudioDur');
  modalAudioDurationSec = 0;
  const src = getEditorAudioSrc();
  if (!src) { badge.hidden = true; return; }
  badge.hidden = false;
  badge.textContent = '⏱ определение...';
  const dur = await probeAudioDuration(src);
  if (state.editingIdx !== expectedIdx) return;
  modalAudioDurationSec = dur;
  if (dur > 0) {
    badge.textContent = `⏱ ${formatFullDur(dur)}`;
  } else {
    badge.hidden = true;
  }
}

async function fetchLyricsText(relPath) {
  if (state.connected) {
    try {
      const { branch } = getCfg();
      const data = await ghReq(`/contents/${relPath}?ref=${encodeURIComponent(branch)}`);
      if (data && data.content) return { ok: true, text: base64ToUtf8(data.content) };
    } catch (_) {}
  }
  try {
    const r = await fetch(resolveAssetUrl(relPath));
    if (r.ok) return { ok: true, text: await r.text() };
  } catch (_) {}
  return { ok: false, text: '' };
}

async function openEditor(idx) {
  state.editingIdx = idx;
  const t = state.tracks[idx];
  modalCoverDraft = undefined;
  modalAudioDraft = null;
  modalLyricsLoadFailed = false;
  modalLyricsInitial = '';

  $('modalTitle').textContent = `Редактирование: ${t.title} (${t.id})`;
  $('edTitle').value = t.title || '';
  $('edArtist').value = t.artist || '';
  $('edEmoji').value = t.emoji || '';
  const c1 = hasClass(t, 1), c2 = hasClass(t, 2);
  $('edClass1').checked = c1;
  $('edClass2').checked = c2;
  $('edClass1Lbl').classList.toggle('on', c1);
  $('edClass2Lbl').classList.toggle('on', c2);
  $('edAudioInfo').textContent = state.pendingAudio.has(t.id)
    ? `Выбран новый файл: ${state.pendingAudio.get(t.id).file.name}`
    : `Текущий файл: ${t.file}`;
  updateEditorAudioDuration(idx);

  $('lrcResults').hidden = true;
  $('lrcResults').innerHTML = '';
  $('syncBox').hidden = true;
  stopSyncAudio();

  renderModalCoverPreview();

  // Загружаем текущий текст караоке (из черновика или напрямую из GitHub / локально)
  if (state.pendingLyrics.has(t.id)) {
    const val = state.pendingLyrics.get(t.id) || '';
    $('edLyrics').value = val;
    modalLyricsInitial = val.trim();
  } else if (t.lyrics) {
    $('edLyrics').value = 'Загрузка текста...';
    const res = await fetchLyricsText(t.lyrics);
    if (state.editingIdx !== idx) return;
    if (res.ok) {
      $('edLyrics').value = res.text;
      modalLyricsInitial = res.text.trim();
    } else {
      modalLyricsLoadFailed = true;
      $('edLyrics').value = '';
      toast('⚠️ Не удалось загрузить текущий .lrc — существующий файл не будет удалён', 4500);
    }
  } else {
    $('edLyrics').value = '';
  }

  if ($('editModal').hidden) AdminNav.pushAction('edit');
  $('editModal').hidden = false;
}

function renderModalCoverPreview() {
  const t = state.tracks[state.editingIdx];
  if (!t) return;
  const prev = $('edPreview');
  let imgSrc = '';
  if (modalCoverDraft === null) imgSrc = '';
  else if (modalCoverDraft && modalCoverDraft.dataUrl) imgSrc = modalCoverDraft.dataUrl;
  else imgSrc = getTrackCoverSrc(t);

  if (imgSrc) {
    prev.innerHTML = `<img src="${imgSrc}" alt="">`;
    $('removeCoverBtn').hidden = false;
  } else {
    prev.textContent = $('edEmoji').value.trim() || t.emoji || '🎄';
    $('removeCoverBtn').hidden = true;
  }
}

function closeEditor() {
  stopSyncAudio();
  $('editModal').hidden = true;
  state.editingIdx = -1;
}

function saveEditor() {
  const idx = state.editingIdx;
  if (idx < 0) return;
  const t = state.tracks[idx];
  const title = $('edTitle').value.trim() || 'Без названия';
  const artist = $('edArtist').value.trim();
  let emoji = $('edEmoji').value.trim();
  if (!emoji) {
    emoji = window.SmartEmoji ? window.SmartEmoji.pick(title, artist, usedEmojis(idx)) : '🎄';
  }
  t.title = title;
  t.artist = artist;
  t.emoji = emoji;
  const cls = [];
  if ($('edClass1').checked) cls.push(1);
  if ($('edClass2').checked) cls.push(2);
  t.classes = cls;

  // Обложка
  if (modalCoverDraft === null) {
    if (t.cover) state.deletedPaths.add(t.cover);
    delete t.cover;
    state.pendingCovers.set(t.id, null);
  } else if (modalCoverDraft && modalCoverDraft.base64) {
    if (t.cover && t.cover !== `covers/${t.id}.${modalCoverDraft.ext}`) state.deletedPaths.add(t.cover);
    t.cover = `covers/${t.id}.${modalCoverDraft.ext}`;
    state.deletedPaths.delete(t.cover);
    state.pendingCovers.set(t.id, modalCoverDraft);
  }

  // Замена MP3
  if (modalAudioDraft) {
    const oldPa = state.pendingAudio.get(t.id);
    if (oldPa && oldPa.objectUrl) URL.revokeObjectURL(oldPa.objectUrl);
    const num = t.id.replace(/^t/, '');
    const newPath = `audio/track${num}${modalAudioDraft.ext}`;
    if (t.file && t.file !== newPath) state.deletedPaths.add(t.file);
    t.file = newPath;
    state.deletedPaths.delete(newPath);
    state.pendingAudio.set(t.id, modalAudioDraft);
  }

  // Караоке-текст (не трогаем файл, если текст не менялся или не загрузился из-за сети)
  const lrc = $('edLyrics').value.trim();
  if (lrc && lrc !== 'Загрузка текста...') {
    if (lrc !== modalLyricsInitial || !t.lyrics) {
      t.lyrics = `lyrics/${t.id}.lrc`;
      state.deletedPaths.delete(t.lyrics);
      state.pendingLyrics.set(t.id, lrc);
    }
  } else if (!lrc && !modalLyricsLoadFailed) {
    if (t.lyrics) state.deletedPaths.add(t.lyrics);
    delete t.lyrics;
    state.pendingLyrics.set(t.id, null);
  }

  closeEditor();
  markDirty();
  toast('Изменения сохранены в черновик ✓');
}

/* ===== Тапалка таймкодов ===== */
function stopSyncAudio() {
  const a = $('syncAudio');
  if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
}

function getEditorAudioSrc() {
  const t = state.tracks[state.editingIdx];
  if (!t) return '';
  if (modalAudioDraft && modalAudioDraft.objectUrl) return modalAudioDraft.objectUrl;
  const pa = state.pendingAudio.get(t.id);
  if (pa && pa.objectUrl) return pa.objectUrl;
  return t.file ? resolveAssetUrl(t.file) : '';
}

function updateSyncDisplay() {
  const total = state.syncLines.length;
  const cur = state.syncIdx;
  $('syncNow').textContent = cur < total ? state.syncLines[cur] : '🎉 Все строки размечены! Нажмите «Готово»';
  $('syncNext').textContent = cur + 1 < total ? `Далее: ${state.syncLines[cur + 1]}` : '';
  $('syncProgress').textContent = `Размечено: ${cur} из ${total}`;
}

function startSyncTool() {
  const raw = $('edLyrics').value;
  const cleanLines = raw
    .split(/\r?\n/)
    .map(l => l.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim())
    .filter(Boolean);
  if (!cleanLines.length) {
    toast('Сначала вставьте текст песни в поле ниже');
    $('edLyrics').focus();
    return;
  }
  state.syncLines = cleanLines;
  state.syncIdx = 0;
  state.syncStamped = [];
  const audioSrc = getEditorAudioSrc();
  if (audioSrc) {
    $('syncAudio').src = audioSrc;
  }
  if ($('syncBox').hidden) AdminNav.pushAction('syncBox');
  $('syncBox').hidden = false;
  updateSyncDisplay();
}

function tapSyncLine() {
  if ($('syncBox').hidden) return;
  if (state.syncIdx >= state.syncLines.length) return;
  const t = $('syncAudio').currentTime || 0;
  const line = state.syncLines[state.syncIdx];
  state.syncStamped.push(`${formatLrcTime(t)} ${line}`);
  state.syncIdx++;
  updateSyncDisplay();
  $('edLyrics').value = state.syncStamped.join('\n') +
    (state.syncIdx < state.syncLines.length ? '\n' + state.syncLines.slice(state.syncIdx).join('\n') : '');
}

/* ===== Привязка событий ===== */
$('connectBtn').onclick = () => loadPlaylist(true);
$('reloadBtn').onclick = () => (state.localMode ? detectAndLoadLocal(true) : loadPlaylist(Boolean(getCfg().token)));
$('openSyncGitBtn').onclick = openSyncGitModal;
$('rescanLocalBtn').onclick = () => detectAndLoadLocal(true);
$('closeSyncGitBtn').onclick = () => { $('syncGitModal').hidden = true; };
document.querySelectorAll('#classFilterBar .ftab').forEach(btn => {
  btn.onclick = () => {
    const f = btn.dataset.filter;
    state.classFilter = f === 'all' ? 'all' : Number(f);
    renderList();
  };
});
$('edClass1').onchange = () => $('edClass1Lbl').classList.toggle('on', $('edClass1').checked);
$('edClass2').onchange = () => $('edClass2Lbl').classList.toggle('on', $('edClass2').checked);
$('forgetTokenBtn').onclick = () => {
  localStorage.removeItem('ny_adm_token');
  $('ghToken').value = '';
  state.connected = false;
  $('connStatus').className = 'pill';
  $('connStatus').textContent = 'Токен удалён';
  toast('Токен удалён из браузера');
};

const dz = $('dropzone');
const mp3Input = $('mp3Input');
dz.onclick = () => mp3Input.click();
dz.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); mp3Input.click(); } };
mp3Input.onchange = e => { handleNewMp3Files(e.target.files); mp3Input.value = ''; };
dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
dz.ondragleave = () => dz.classList.remove('over');
dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); handleNewMp3Files(e.dataTransfer.files); };

$('publishBtn').onclick = () => (state.localMode ? saveLocalToDisk() : publishToGitHub());
if ($('saveSkinsBtn')) $('saveSkinsBtn').onclick = () => (state.localMode ? saveLocalToDisk() : publishToGitHub());
[
  ['all', 'skinAll'],
  ['elementary', 'skinElementary'],
  ['middle', 'skinMiddle']
].forEach(([key, id]) => {
  const sel = $(id);
  if (!sel) return;
  sel.onchange = () => {
    if (!VALID_SKINS.has(sel.value)) return;
    state.skins[key] = sel.value;
    renderSkinsBox();
    const hasTrackChanges = state.pendingAudio.size > 0 || state.pendingCovers.size > 0 || state.pendingLyrics.size > 0 || state.deletedPaths.size > 0 || JSON.stringify(state.tracks) !== JSON.stringify(state.originalTracks);
    state.dirty = isSkinsDirty() || hasTrackChanges;
    updatePublishBar();
  };
});
$('discardBtn').onclick = () => {
  if (!confirm('Отменить все неопубликованные изменения?')) return;
  state.tracks = JSON.parse(JSON.stringify(state.originalTracks));
  state.skins = { ...state.originalSkins };
  clearPending();
  renderSkinsBox();
  renderList();
  toast('Изменения отменены');
};

$('closeModalBtn').onclick = closeEditor;
$('cancelEditBtn').onclick = closeEditor;
$('saveEditBtn').onclick = saveEditor;

$('edEmoji').oninput = renderModalCoverPreview;
$('rerollEmojiBtn').onclick = () => {
  const curEm = $('edEmoji').value.trim();
  const next = window.SmartEmoji
    ? window.SmartEmoji.pick($('edTitle').value, $('edArtist').value, usedEmojis(state.editingIdx), curEm)
    : '🎄';
  $('edEmoji').value = next;
  renderModalCoverPreview();
};

$('uploadCoverBtn').onclick = () => $('coverFileInput').click();
$('coverFileInput').onchange = async e => {
  const file = e.target.files && e.target.files[0];
  $('coverFileInput').value = '';
  if (!file) return;
  try {
    modalCoverDraft = await processCoverImage(file);
    renderModalCoverPreview();
    toast('Картинка сжата (640×640) и готова к загрузке ✓');
  } catch (err) {
    toast('Не удалось обработать картинку');
  }
};
$('removeCoverBtn').onclick = () => {
  modalCoverDraft = null;
  renderModalCoverPreview();
};

$('replaceAudioBtn').onclick = () => $('replaceAudioInput').click();
$('replaceAudioInput').onchange = e => {
  const file = e.target.files && e.target.files[0];
  $('replaceAudioInput').value = '';
  if (!file) return;
  const extMatch = file.name.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? '.' + extMatch[1].toLowerCase() : '.mp3';
  if (modalAudioDraft && modalAudioDraft.objectUrl) URL.revokeObjectURL(modalAudioDraft.objectUrl);
  modalAudioDraft = { file, ext, objectUrl: URL.createObjectURL(file) };
  $('edAudioInfo').textContent = `Будет заменён на: ${file.name}`;
  updateEditorAudioDuration(state.editingIdx);
  toast('Новый MP3 выбран ✓');
};

$('searchLrcBtn').onclick = async () => {
  const box = $('lrcResults');
  box.hidden = false;
  box.innerHTML = '<div style="font-size:0.82rem;color:var(--muted)">Поиск в LRCLIB...</div>';
  const hits = await searchLrclib($('edTitle').value, $('edArtist').value);
  if (!hits.length) {
    box.innerHTML = '<div style="font-size:0.82rem;color:#fda4af">Ничего не найдено. Можно вставить текст вручную и разметить тапалкой ⏱</div>';
    return;
  }
  if (modalAudioDurationSec > 0) {
    hits.sort((a, b) => {
      const sa = Number(Boolean(a.syncedLyrics)), sb = Number(Boolean(b.syncedLyrics));
      if (sa !== sb) return sb - sa;
      const da = a.duration ? Math.abs(a.duration - modalAudioDurationSec) : 9999;
      const db = b.duration ? Math.abs(b.duration - modalAudioDurationSec) : 9999;
      return da - db;
    });
  }
  box.innerHTML = '';
  for (const h of hits) {
    const row = document.createElement('div');
    row.className = 'lrc-hit';
    const badge = h.syncedLyrics
      ? '<span class="tag ok">✓ С таймкодами</span>'
      : '<span class="tag">Только текст</span>';
    const durFull = formatFullDur(h.duration) || '—';
    const lastLrc = getLrcLastSec(h.syncedLyrics);
    const lrcEndStr = lastLrc > 0 ? ` · LRC до ${formatFullDur(lastLrc)}` : '';
    let diffTag = '';
    if (modalAudioDurationSec > 0 && h.duration > 0) {
      const diff = Math.abs(h.duration - modalAudioDurationSec);
      if (diff <= 3) diffTag = ` <span class="tag ok">≈ совпадает (±${diff.toFixed(1)}с)</span>`;
      else diffTag = ` <span class="tag">разн. ${diff.toFixed(1)}с</span>`;
    }
    row.innerHTML = `
      <div style="min-width:0;flex:1">
        <b></b>
        <small></small>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex:none">${badge}<button class="btn sm gold" type="button">Вставить</button></div>
    `;
    row.querySelector('b').textContent = `${h.artistName || ''} — ${h.trackName || ''}`;
    row.querySelector('small').innerHTML = `Длительность: <b>${durFull}</b>${lrcEndStr}${diffTag}`;
    row.querySelector('button').onclick = () => {
      $('edLyrics').value = (h.syncedLyrics || h.plainLyrics || '').trim();
      box.hidden = true;
      toast(h.syncedLyrics ? 'Синхронизированный текст вставлен ✓' : 'Текст вставлен (можно разметить тапалкой ⏱)');
    };
    box.appendChild(row);
  }
};

$('clearLrcBtn').onclick = () => { $('edLyrics').value = ''; };
$('openSyncBtn').onclick = startSyncTool;
$('syncTapBtn').onclick = tapSyncLine;
$('syncBackBtn').onclick = () => {
  if (state.syncIdx <= 0) return;
  state.syncIdx--;
  state.syncStamped.pop();
  const a = $('syncAudio');
  if (a.currentTime > 2) a.currentTime -= 2;
  updateSyncDisplay();
};
$('syncRestartBtn').onclick = () => {
  state.syncIdx = 0;
  state.syncStamped = [];
  $('syncAudio').currentTime = 0;
  updateSyncDisplay();
};
$('syncDoneBtn').onclick = () => {
  stopSyncAudio();
  $('syncBox').hidden = true;
  toast('Таймкоды готовы ✓ Нажмите «Сохранить в черновик»');
};

document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') {
    if (!$('syncBox').hidden) { stopSyncAudio(); $('syncBox').hidden = true; return; }
    if (!$('editModal').hidden) { closeEditor(); return; }
    if (!$('syncGitModal').hidden) { $('syncGitModal').hidden = true; return; }
  }
  if ($('editModal').hidden || $('syncBox').hidden) return;
  if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
  if (ev.code === 'Space') {
    ev.preventDefault();
    tapSyncLine();
  }
});

/* ===== Навигация для аппаратной кнопки «Назад» (Android) в админке ===== */
const AdminNav = {
  rootArmed: false,
  exitArmedUntil: 0,
  armRoot() {
    if (this.rootArmed) return;
    try {
      window.history.pushState({ nyAdminRole: 'root' }, '', location.href);
      this.rootArmed = true;
    } catch (_) {}
  },
  pushAction(role) {
    this.exitArmedUntil = 0;
    this.armRoot();
    try {
      window.history.pushState({ nyAdminRole: role }, '', location.href);
    } catch (_) {}
  },
  init() {
    try {
      window.history.replaceState({ nyAdminRole: 'base' }, '', location.href);
    } catch (_) {}

    const arm = () => this.armRoot();
    window.addEventListener('pointerdown', arm, { passive: true, capture: true });
    window.addEventListener('click', arm, { passive: true, capture: true });
    window.addEventListener('keydown', arm, { passive: true, capture: true });

    window.addEventListener('popstate', ev => {
      const st = ev.state || {};
      // 1. Закрываем тапалку таймкодов
      if (!$('syncBox').hidden) {
        stopSyncAudio();
        $('syncBox').hidden = true;
        this.exitArmedUntil = 0;
        if (st.nyAdminRole === 'base') this.rootArmed = false;
        return;
      }
      // 2. Закрываем модалку редактирования трека
      if (!$('editModal').hidden) {
        closeEditor();
        this.exitArmedUntil = 0;
        if (st.nyAdminRole === 'base') this.rootArmed = false;
        return;
      }
      // 3. Закрываем модалку синхронизации с GitHub
      if (!$('syncGitModal').hidden) {
        $('syncGitModal').hidden = true;
        this.exitArmedUntil = 0;
        if (st.nyAdminRole === 'base') this.rootArmed = false;
        return;
      }
      // 4. Защита от случайного выхода при несохранённых правках (или двойное «Назад»)
      if (st.nyAdminRole === 'base') {
        this.rootArmed = false;
        const now = Date.now();
        if (now < this.exitArmedUntil) {
          this.exitArmedUntil = 0;
          return;
        }
        this.exitArmedUntil = now + 2500;
        toast(state.dirty
          ? '⚠️ Есть несохранённые изменения! Нажмите «Назад» ещё раз для выхода'
          : 'Нажмите «Назад» ещё раз для выхода', 2500);
      }
    });

    window.addEventListener('beforeunload', ev => {
      if (state.dirty) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });
  }
};

// Старт
AdminNav.init();
loadCfg();
loadPlaylist(false);
})();
