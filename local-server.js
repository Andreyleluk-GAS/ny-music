/**
 * NewYearGram — Локальный сервер разработки (порт 8085)
 * - Отдаёт сайт с поддержкой HTTP Range (перемотка MP3) и без кэша для мгновенного тестирования
 * - Прямое API (/api/local/*) для редактирования tracks.json, audio/, covers/, lyrics/ на диске
 * - Двусторонняя синхронизация с GitHub (Diff / Pull+Merge / Mirror Push)
 * Запуск: node local-server.js   (или start-local.bat)
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  ROOT,
  readLocalTracks,
  writeLocalTracks,
  readLocalSkins,
  writeLocalSkins,
  getNextStableId,
  scanLocalState,
  computeSyncDiff,
  pullAndMergeFromGitHub,
  pushLocalToGitHub
} = require('./sync-engine');

const PORT = Number(process.env.PORT || 8085);
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 90 * 1024 * 1024; // до 90 МБ для пакетной загрузки MP3

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.lrc': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac'
};

function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Слишком большой объём данных за один запрос (макс. 90 МБ)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('Некорректный JSON в теле запроса'));
      }
    });
    req.on('error', reject);
  });
}

function safeContentPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!/^(audio|covers|lyrics)\/[^/\\]+$/.test(norm)) {
    throw new Error(`Запрещённый путь: ${relPath}`);
  }
  const abs = path.resolve(ROOT, norm);
  if (!abs.startsWith(ROOT + path.sep)) {
    throw new Error(`Путь вне корня проекта: ${relPath}`);
  }
  return { norm, abs };
}

function removeOtherExtFiles(dirRel, id, keepFileName) {
  const absDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(absDir)) return;
  for (const name of fs.readdirSync(absDir)) {
    if (name === keepFileName) continue;
    const base = path.basename(name, path.extname(name));
    if (base === id) {
      try { fs.unlinkSync(path.join(absDir, name)); } catch (_) {}
    }
  }
}

async function handleApi(req, res, pathname) {
  // GET /api/local/status — статус, автоподвязка папок, треки
  if (req.method === 'GET' && pathname === '/api/local/status') {
    const state = scanLocalState(true);
    return sendJson(res, 200, { ok: true, mode: 'local', root: ROOT, ...state });
  }

  // POST /api/local/tracks/save — сохранить правки напрямую в локальные папки
  if (req.method === 'POST' && pathname === '/api/local/tracks/save') {
    const body = await readJsonBody(req);
    const tracks = Array.isArray(body.tracks) ? body.tracks : null;
    if (!tracks) return sendJson(res, 400, { ok: false, error: 'Ожидается массив tracks' });

    // Проверка уникальности ID
    const seenIds = new Set();
    for (const t of tracks) {
      if (!t.id || seenIds.has(t.id)) {
        return sendJson(res, 400, { ok: false, error: `Дубликат или пустой ID трека: ${t.id}` });
      }
      seenIds.add(t.id);
    }

    // 1. Запись загруженных MP3
    for (const item of (body.audioUploads || [])) {
      const { abs } = safeContentPath(item.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(item.base64, 'base64'));
    }

    // 2. Запись обложек (и очистка старых расширений того же id, чтобы не было дублей)
    for (const item of (body.coverUploads || [])) {
      const { abs } = safeContentPath(item.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(item.base64, 'base64'));
      if (item.id) removeOtherExtFiles('covers', item.id, path.basename(abs));
    }

    // 3. Запись текстов караоке .lrc
    for (const item of (body.lyricsUploads || [])) {
      const { abs } = safeContentPath(item.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, String(item.text || '').trim() + '\n', 'utf8');
    }

    // 4. Удаление файлов, которые больше не используются
    const activePaths = new Set();
    for (const t of tracks) {
      if (t.file) activePaths.add(String(t.file).replace(/\\/g, '/'));
      if (t.cover) activePaths.add(String(t.cover).replace(/\\/g, '/'));
      if (t.lyrics) activePaths.add(String(t.lyrics).replace(/\\/g, '/'));
    }
    for (const delRel of (body.deletedPaths || [])) {
      try {
        const { norm, abs } = safeContentPath(delRel);
        if (!activePaths.has(norm) && fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      } catch (_) {}
    }

    // 5. Сохранение tracks.json (и skins.json если передан)
    const saved = writeLocalTracks(tracks);
    const savedSkins = body.skins ? writeLocalSkins(body.skins) : readLocalSkins();
    return sendJson(res, 200, {
      ok: true,
      tracks: saved,
      skins: savedSkins,
      nextId: getNextStableId()
    });
  }

  // POST /api/local/skins/save — быстрое сохранение скинов по умолчанию
  if (req.method === 'POST' && pathname === '/api/local/skins/save') {
    const body = await readJsonBody(req);
    const savedSkins = writeLocalSkins(body.skins || body);
    return sendJson(res, 200, { ok: true, skins: savedSkins });
  }

  // POST /api/local/reconcile — принудительная сверка папок (и добавление найденных MP3)
  if (req.method === 'POST' && pathname === '/api/local/reconcile') {
    const body = await readJsonBody(req);
    const state = scanLocalState(true);
    const addFiles = Array.isArray(body.addAudio) ? body.addAudio : [];
    if (addFiles.length) {
      const tracks = state.tracks;
      const existingFiles = new Set(tracks.map(t => String(t.file || '').replace(/\\/g, '/')));
      for (const item of addFiles) {
        const rel = String(item.path || '').replace(/\\/g, '/');
        if (!rel || existingFiles.has(rel)) continue;
        if (!fs.existsSync(path.join(ROOT, rel))) continue;
        const id = getNextStableId();
        tracks.push({
          id,
          title: item.title || path.basename(rel, path.extname(rel)),
          artist: item.artist || '',
          file: rel,
          emoji: item.emoji || '🎄',
          classes: [1, 2]
        });
        existingFiles.add(rel);
        writeLocalTracks(tracks);
      }
    }
    return sendJson(res, 200, { ok: true, ...scanLocalState(true) });
  }

  // GET /api/local/sync/diff — сравнить локальные папки с GitHub (origin/main)
  if (req.method === 'GET' && pathname === '/api/local/sync/diff') {
    const diff = computeSyncDiff(true);
    return sendJson(res, diff.ok ? 200 : 502, diff);
  }

  // POST /api/local/sync/pull — Вариант 1: скачать онлайн в локал и объединить без дублей
  if (req.method === 'POST' && pathname === '/api/local/sync/pull') {
    const resPull = pullAndMergeFromGitHub();
    const state = scanLocalState(true);
    return sendJson(res, 200, { ...resPull, ...state });
  }

  // POST /api/local/sync/push — Вариант 2 / публикация локала на GitHub
  if (req.method === 'POST' && pathname === '/api/local/sync/push') {
    const body = await readJsonBody(req);
    const result = pushLocalToGitHub({
      mode: body.mode === 'overwrite' ? 'overwrite' : 'safe',
      includeCode: Boolean(body.includeCode),
      commitMessage: typeof body.commitMessage === 'string' ? body.commitMessage.trim() : ''
    });
    const code = result.ok ? 200 : (result.needsDecision ? 409 : 500);
    return sendJson(res, code, result);
  }

  return sendJson(res, 404, { ok: false, error: 'Неизвестный эндпоинт' });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const abs = path.resolve(ROOT, '.' + rel);
  if (!abs.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }

  const stat = fs.statSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  };

  const range = req.headers.range;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      return fs.createReadStream(abs, { start, end }).pipe(res);
    }
  }

  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(abs).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${HOST}:${PORT}`);
    if (parsedUrl.pathname.startsWith('/api/local/')) {
      await handleApi(req, res, parsedUrl.pathname);
    } else {
      serveStatic(req, res, parsedUrl.pathname);
    }
  } catch (e) {
    console.error('[local-server]', e);
    sendJson(res, 500, { ok: false, error: e.message || String(e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n🎄 NewYearGram Local Dev Server запущен!`);
  console.log(`   Плеер:   http://localhost:${PORT}/`);
  console.log(`   Админка: http://localhost:${PORT}/admin.html`);
  console.log(`   Папка:   ${ROOT}\n`);
});
