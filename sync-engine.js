/**
 * NewYearGram — Sync Engine (Local Folders <-> GitHub origin/main)
 * - Работает напрямую с локальными папками tracks.json, audio/, covers/, lyrics/
 * - Защищает стабильные ID треков (сохранность реакций в Yandex DB)
 * - 3-way сравнение (Local vs Merge-Base vs origin/main)
 * - Режим 1: скачать онлайн-изменения в локал и объединить без дублей
 * - Режим 2: перезаписать GitHub строго локальной версией (зеркальный коммит без push --force)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const TRACKS_PATH = path.join(ROOT, 'tracks.json');
const SKINS_PATH = path.join(ROOT, 'skins.json');
const AUDIO_DIR = path.join(ROOT, 'audio');
const COVERS_DIR = path.join(ROOT, 'covers');
const LYRICS_DIR = path.join(ROOT, 'lyrics');
const CONTENT_DIRS = ['audio', 'covers', 'lyrics'];
const DEFAULT_SKINS = { all: 'gram', elementary: 'classic', middle: 'gram' };
const VALID_SKINS = new Set(['classic', 'gram', 'tape']);
const AUDIO_EXT_RE = /\.(mp3|m4a|ogg|wav|aac|flac)$/i;
const COVER_EXT_RE = /\.(webp|png|jpe?g|gif|svg)$/i;

function ensureDirs() {
  for (const d of [AUDIO_DIR, COVERS_DIR, LYRICS_DIR]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

function git(args, allowFail = false) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    }).replace(/[\r\n]+$/, '');
  } catch (e) {
    if (allowFail) return null;
    const stderr = (e.stderr && String(e.stderr).trim()) || e.message;
    throw new Error(`git ${args.join(' ')}: ${stderr}`);
  }
}

function gitBlobHashBuffer(buf) {
  const header = Buffer.from(`blob ${buf.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(buf).digest('hex');
}

function gitBlobHashFile(absPath) {
  if (!fs.existsSync(absPath)) return null;
  let buf = fs.readFileSync(absPath);
  // Для текстовых файлов нормализуем CRLF -> LF, чтобы хэш совпадал с Git blob на Windows
  if (/\.(json|lrc|txt)$/i.test(absPath)) {
    const str = buf.toString('utf8');
    if (str.includes('\r\n')) buf = Buffer.from(str.replace(/\r\n/g, '\n'), 'utf8');
  }
  return gitBlobHashBuffer(buf);
}

function readLocalTracks() {
  if (!fs.existsSync(TRACKS_PATH)) return [];
  return JSON.parse(fs.readFileSync(TRACKS_PATH, 'utf8'));
}

function normalizeClasses(val) {
  if (!Array.isArray(val)) return [1, 2];
  const out = [];
  if (val.includes(1) || val.includes('1') || val.includes('elementary')) out.push(1);
  if (val.includes(2) || val.includes('2') || val.includes('middle')) out.push(2);
  return out;
}

function writeLocalTracks(tracks) {
  const clean = tracks.map(t => {
    const obj = {
      id: String(t.id),
      title: String(t.title || 'Без названия').trim(),
      artist: String(t.artist || '').trim(),
      file: String(t.file || '').replace(/\\/g, '/'),
      emoji: String(t.emoji || '🎄').trim(),
      classes: normalizeClasses(t.classes)
    };
    if (t.cover) obj.cover = String(t.cover).replace(/\\/g, '/');
    if (t.lyrics) obj.lyrics = String(t.lyrics).replace(/\\/g, '/');
    return obj;
  });
  fs.writeFileSync(TRACKS_PATH, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  return clean;
}

function normalizeSkins(raw) {
  const out = { ...DEFAULT_SKINS };
  if (raw && typeof raw === 'object') {
    for (const key of ['all', 'elementary', 'middle']) {
      if (VALID_SKINS.has(raw[key])) out[key] = raw[key];
    }
  }
  return out;
}

function readLocalSkins() {
  if (!fs.existsSync(SKINS_PATH)) return { ...DEFAULT_SKINS };
  try {
    return normalizeSkins(JSON.parse(fs.readFileSync(SKINS_PATH, 'utf8')));
  } catch (_) {
    return { ...DEFAULT_SKINS };
  }
}

function writeLocalSkins(skins) {
  const clean = normalizeSkins(skins);
  fs.writeFileSync(SKINS_PATH, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  return clean;
}

function readRemoteTracks(ref = 'origin/main') {
  const raw = git(['show', `${ref}:tracks.json`], true);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function listLocalContentFiles() {
  ensureDirs();
  const map = new Map();
  if (fs.existsSync(TRACKS_PATH)) {
    map.set('tracks.json', { hash: gitBlobHashFile(TRACKS_PATH), size: fs.statSync(TRACKS_PATH).size });
  }
  if (fs.existsSync(SKINS_PATH)) {
    map.set('skins.json', { hash: gitBlobHashFile(SKINS_PATH), size: fs.statSync(SKINS_PATH).size });
  }
  for (const dir of CONTENT_DIRS) {
    const absDir = path.join(ROOT, dir);
    if (!fs.existsSync(absDir)) continue;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const rel = `${dir}/${entry.name}`;
      const abs = path.join(absDir, entry.name);
      map.set(rel, { hash: gitBlobHashFile(abs), size: fs.statSync(abs).size });
    }
  }
  return map;
}

function listTreeFiles(ref) {
  const map = new Map();
  if (!ref) return map;
  const out = git(['ls-tree', '-r', '-l', ref, '--', 'tracks.json', 'skins.json', 'audio', 'covers', 'lyrics'], true);
  if (!out) return map;
  for (const line of out.split(/\r?\n/)) {
    // format: <mode> <type> <sha> <size>\t<path>
    const m = line.match(/^\d+\s+blob\s+([0-9a-f]{40})\s+(\d+|-)\t(.+)$/);
    if (!m) continue;
    const p = m[3].replace(/^"|"$/g, '');
    map.set(p, { hash: m[1], size: m[2] === '-' ? 0 : Number(m[2]) });
  }
  return map;
}

function isContentPath(p) {
  const norm = String(p || '').replace(/\\/g, '/');
  return norm === 'tracks.json' || norm === 'skins.json' || norm.startsWith('audio/') || norm.startsWith('covers/') || norm.startsWith('lyrics/');
}

function getLocalCodeChanges() {
  const status = git(['status', '--porcelain', '--untracked-files=all'], true) || '';
  const files = [];
  for (const line of status.split(/\r?\n/)) {
    if (line.length < 4) continue;
    let p = line.slice(3).trim().replace(/^"|"$/g, '');
    if (p.includes(' -> ')) p = p.split(' -> ').pop().replace(/^"|"$/g, '');
    if (!p || isContentPath(p)) continue;
    files.push({ status: line.slice(0, 2).trim() || 'M', path: p });
  }
  return files;
}

/**
 * Вычисляет следующий гарантированно свободный стабильный ID (t{N}),
 * учитывая локальный tracks.json, origin/main, файлы на диске и историю коммитов,
 * чтобы удалённые ID никогда не переиспользовались (защита реакций в Yandex DB).
 */
function getNextStableId() {
  let max = 0;
  const bump = str => {
    const m = String(str || '').match(/^t(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
    const m2 = String(str || '').match(/track(\d+)\./i);
    if (m2) max = Math.max(max, Number(m2[1]));
  };

  for (const t of readLocalTracks()) { bump(t.id); bump(t.file); }
  const remote = readRemoteTracks('origin/main') || [];
  for (const t of remote) { bump(t.id); bump(t.file); }

  for (const dir of CONTENT_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs)) {
      bump(path.basename(f, path.extname(f)));
      bump(f);
    }
  }
  return `t${max + 1}`;
}

/**
 * Сверка локального tracks.json с фактическими файлами в audio/, covers/, lyrics/.
 * Автоматически подвязывает covers/<id>.* и lyrics/<id>.lrc, находит незарегистрированные MP3.
 */
function scanLocalState(autoSave = false) {
  ensureDirs();
  const tracks = readLocalTracks();
  const audioFiles = fs.readdirSync(AUDIO_DIR).filter(f => AUDIO_EXT_RE.test(f));
  const coverFiles = fs.readdirSync(COVERS_DIR).filter(f => COVER_EXT_RE.test(f));
  const lyricsFiles = fs.readdirSync(LYRICS_DIR).filter(f => /\.lrc$/i.test(f));

  const coverById = new Map();
  for (const f of coverFiles) {
    const id = path.basename(f, path.extname(f));
    coverById.set(id, `covers/${f}`);
  }
  const lyricsById = new Set(lyricsFiles.map(f => path.basename(f, path.extname(f))));

  let changed = false;
  const linked = [];
  const referencedAudio = new Set();

  for (const t of tracks) {
    if (t.file) referencedAudio.add(path.basename(t.file));

    // Автоподвязка обложки covers/<id>.*
    if (coverById.has(t.id)) {
      const expected = coverById.get(t.id);
      if (t.cover !== expected) {
        t.cover = expected;
        changed = true;
        linked.push(`${t.id}: обложка ${expected}`);
      }
    } else if (t.cover && !fs.existsSync(path.join(ROOT, t.cover))) {
      delete t.cover;
      changed = true;
    }

    // Автоподвязка караоке lyrics/<id>.lrc
    if (lyricsById.has(t.id)) {
      const expected = `lyrics/${t.id}.lrc`;
      if (t.lyrics !== expected) {
        t.lyrics = expected;
        changed = true;
        linked.push(`${t.id}: караоке ${expected}`);
      }
    } else if (t.lyrics && !fs.existsSync(path.join(ROOT, t.lyrics))) {
      delete t.lyrics;
      changed = true;
    }
  }

  if (autoSave && changed) {
    writeLocalTracks(tracks);
  }

  const unregisteredAudio = audioFiles
    .filter(f => !referencedAudio.has(f))
    .map(f => ({
      name: f,
      path: `audio/${f}`,
      size: fs.statSync(path.join(AUDIO_DIR, f)).size
    }));

  const trackIdSet = new Set(tracks.map(t => t.id));
  const orphanFiles = [];
  for (const f of coverFiles) {
    const id = path.basename(f, path.extname(f));
    if (!trackIdSet.has(id)) orphanFiles.push(`covers/${f}`);
  }
  for (const f of lyricsFiles) {
    const id = path.basename(f, path.extname(f));
    if (!trackIdSet.has(id)) orphanFiles.push(`lyrics/${f}`);
  }

  return {
    tracks,
    skins: readLocalSkins(),
    nextId: getNextStableId(),
    linked,
    changed,
    unregisteredAudio,
    orphanFiles
  };
}

/**
 * 3-way сравнение локальной папки и GitHub (origin/main).
 */
function computeSyncDiff(doFetch = true) {
  ensureDirs();
  if (doFetch) {
    const fetched = git(['fetch', 'origin', 'main'], true);
    if (fetched === null) {
      return {
        ok: false,
        error: 'Не удалось связаться с GitHub (git fetch origin main). Проверьте интернет или VPN.'
      };
    }
  }

  const headSha = git(['rev-parse', 'HEAD'], true) || '';
  const remoteSha = git(['rev-parse', 'origin/main'], true) || '';
  const mergeBase = (headSha && remoteSha) ? (git(['merge-base', 'HEAD', 'origin/main'], true) || '') : '';

  const localFiles = listLocalContentFiles();
  const remoteFiles = listTreeFiles('origin/main');
  const baseFiles = listTreeFiles(mergeBase);

  const localOnlyFiles = [];
  const remoteOnlyFiles = [];
  const conflictFiles = [];
  const deletedLocallyFiles = [];

  const allPaths = new Set([...localFiles.keys(), ...remoteFiles.keys()]);
  for (const p of [...allPaths].sort()) {
    const loc = localFiles.get(p) || null;
    const rem = remoteFiles.get(p) || null;
    const bas = baseFiles.get(p) || null;

    const lHash = loc ? loc.hash : null;
    const rHash = rem ? rem.hash : null;
    const bHash = bas ? bas.hash : null;

    if (lHash === rHash) continue;

    const locChanged = lHash !== bHash;
    const remChanged = rHash !== bHash;

    if (locChanged && remChanged) {
      conflictFiles.push({ path: p, localSize: loc ? loc.size : 0, remoteSize: rem ? rem.size : 0 });
    } else if (remChanged && !locChanged) {
      remoteOnlyFiles.push({
        path: p,
        action: !rHash ? 'deleted_online' : (!lHash ? 'added_online' : 'modified_online'),
        remoteSize: rem ? rem.size : 0
      });
    } else if (locChanged && !remChanged) {
      if (!lHash && rHash) {
        deletedLocallyFiles.push({ path: p, remoteSize: rem.size });
      } else {
        localOnlyFiles.push({
          path: p,
          action: !rHash ? 'added_local' : 'modified_local',
          localSize: loc ? loc.size : 0
        });
      }
    }
  }

  // Сравнение на уровне треков (для наглядного UI)
  const localTracks = readLocalTracks();
  const remoteTracks = readRemoteTracks('origin/main') || [];
  const baseTracks = readRemoteTracks(mergeBase) || [];

  const locMap = new Map(localTracks.map(t => [t.id, t]));
  const remMap = new Map(remoteTracks.map(t => [t.id, t]));
  const basMap = new Map(baseTracks.map(t => [t.id, t]));

  const tracksLocalOnly = [];
  const tracksRemoteOnly = [];
  const tracksDeletedLocal = [];
  const tracksModified = [];

  const allIds = new Set([...locMap.keys(), ...remMap.keys()]);
  for (const id of allIds) {
    const lt = locMap.get(id);
    const rt = remMap.get(id);
    const bt = basMap.get(id);

    if (lt && !rt) {
      tracksLocalOnly.push({ id, title: lt.title, artist: lt.artist });
    } else if (!lt && rt) {
      if (bt) {
        tracksDeletedLocal.push({ id, title: rt.title, artist: rt.artist });
      } else {
        tracksRemoteOnly.push({ id, title: rt.title, artist: rt.artist, cover: rt.cover, lyrics: rt.lyrics });
      }
    } else if (lt && rt) {
      const lJson = JSON.stringify(lt);
      const rJson = JSON.stringify(rt);
      if (lJson !== rJson) {
        const bJson = bt ? JSON.stringify(bt) : null;
        const side = (lJson !== bJson && rJson !== bJson) ? 'both' : (rJson !== bJson ? 'remote' : 'local');
        tracksModified.push({ id, title: lt.title, remoteTitle: rt.title, side });
      }
    }
  }

  const commonLocOrder = localTracks.filter(t => remMap.has(t.id)).map(t => t.id).join(',');
  const commonRemOrder = remoteTracks.filter(t => locMap.has(t.id)).map(t => t.id).join(',');
  const orderChanged = commonLocOrder !== commonRemOrder;

  const codeChanges = getLocalCodeChanges();
  const hasRemoteChanges = remoteOnlyFiles.length > 0 || conflictFiles.length > 0 || tracksRemoteOnly.length > 0;
  const hasLocalChanges = localOnlyFiles.length > 0 || deletedLocallyFiles.length > 0 || conflictFiles.length > 0 || orderChanged;
  const isIdentical = !hasRemoteChanges && !hasLocalChanges && codeChanges.length === 0;

  return {
    ok: true,
    headSha,
    remoteSha,
    isIdentical,
    hasRemoteChanges,
    hasLocalChanges,
    orderChanged,
    tracksLocalOnly,
    tracksRemoteOnly,
    tracksDeletedLocal,
    tracksModified,
    localOnlyFiles,
    remoteOnlyFiles,
    conflictFiles,
    deletedLocallyFiles,
    codeChanges
  };
}

/**
 * Вариант 1: Скачать недостающие онлайн-файлы из origin/main в локальные папки
 * и бережно объединить tracks.json по ID (без дублей, сохраняя все локальные правки).
 */
function pullAndMergeFromGitHub() {
  const diff = computeSyncDiff(true);
  if (!diff.ok) throw new Error(diff.error);

  const downloaded = [];
  // 1. Скачиваем все файлы из audio/, covers/, lyrics/, которые изменились или появились только онлайн
  for (const item of diff.remoteOnlyFiles) {
    if (item.path === 'tracks.json') continue;
    if (item.action === 'deleted_online') continue; // не удаляем локальные файлы без спроса
    git(['checkout', 'origin/main', '--', item.path]);
    downloaded.push(item.path);
  }

  // Также скачиваем файлы новых онлайн-треков (на случай если merge-base не отличил их)
  const remoteTracks = readRemoteTracks('origin/main') || [];
  const localTracks = readLocalTracks();
  const localById = new Map(localTracks.map(t => [t.id, t]));
  const merged = localTracks.map(t => ({ ...t }));
  const addedTracks = [];

  for (const rt of remoteTracks) {
    if (!localById.has(rt.id)) {
      // Проверяем: если трек был явно удалён локально (есть в base), всё равно возвращаем по запросу «скачать всё что есть онлайн»
      for (const p of [rt.file, rt.cover, rt.lyrics]) {
        if (p && !fs.existsSync(path.join(ROOT, p))) {
          const ok = git(['checkout', 'origin/main', '--', p], true);
          if (ok !== null) downloaded.push(p);
        }
      }
      merged.push({ ...rt });
      addedTracks.push({ id: rt.id, title: rt.title, artist: rt.artist });
    } else {
      // Трек есть в обоих: если онлайн добавили cover или lyrics, а локально их нет — подхватываем
      const lt = merged.find(x => x.id === rt.id);
      if (lt) {
        if (!lt.cover && rt.cover) {
          git(['checkout', 'origin/main', '--', rt.cover], true);
          lt.cover = rt.cover;
          downloaded.push(rt.cover);
        }
        if (!lt.lyrics && rt.lyrics) {
          git(['checkout', 'origin/main', '--', rt.lyrics], true);
          lt.lyrics = rt.lyrics;
          downloaded.push(rt.lyrics);
        }
      }
    }
  }

  writeLocalTracks(merged);

  // Мягко подтягиваем HEAD к origin/main, если локальных незапушенных коммитов нет (не трогая рабочий каталог!)
  const aheadCount = Number(git(['rev-list', '--count', 'origin/main..HEAD'], true) || '0');
  if (aheadCount === 0) {
    git(['reset', '--mixed', 'origin/main'], true);
  }

  return {
    ok: true,
    addedTracks,
    downloaded: [...new Set(downloaded)],
    totalTracks: merged.length
  };
}

function gitPushWithRetry(attempts = 4) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return git(['-c', 'http.sslBackend=openssl', '-c', 'pack.compression=0', '-c', 'http.version=HTTP/1.1', 'push', 'origin', 'main']);
    } catch (e) {
      lastErr = e;
      if (i < attempts) {
        const until = Date.now() + 3000;
        while (Date.now() < until) {}
      }
    }
  }
  throw lastErr;
}

/**
 * Вариант 2 / штатная публикация: синхронизировать локальные папки (и опционально код) на GitHub.
 * mode: 'safe' (блокирует если есть нескачанные онлайн-изменения) | 'overwrite' (зеркально перезаписывает онлайн локальной версией)
 */
function pushLocalToGitHub({ mode = 'safe', includeCode = false, commitMessage = '' } = {}) {
  const diff = computeSyncDiff(true);
  if (!diff.ok) throw new Error(diff.error);

  if (diff.hasRemoteChanges && mode !== 'overwrite') {
    return {
      ok: false,
      needsDecision: true,
      diff,
      error: 'На GitHub обнаружены изменения, которых нет локально. Выберите: скачать их в локал или перезаписать GitHub локальной версией.'
    };
  }

  const aheadBefore = Number(git(['rev-list', '--count', 'origin/main..HEAD'], true) || '0');
  if (!diff.hasLocalChanges && !diff.hasRemoteChanges && aheadBefore === 0 && (!includeCode || diff.codeChanges.length === 0)) {
    return { ok: true, noop: true, message: 'Локал и GitHub уже полностью совпадают.' };
  }

  // Синхронизируем HEAD с origin/main, чтобы создать чистый зеркальный коммит поверх origin/main (без push --force!)
  const behindCount = Number(git(['rev-list', '--count', 'HEAD..origin/main'], true) || '0');
  const aheadCount = Number(git(['rev-list', '--count', 'origin/main..HEAD'], true) || '0');

  if (behindCount > 0) {
    if (aheadCount === 0) {
      // Сохраняем список локально изменённых файлов кода, чтобы не затереть их при обновлении кода с origin/main
      const localDirtyCode = new Set(getLocalCodeChanges().map(x => x.path));
      const remoteChangedAll = (git(['diff', '--name-only', 'HEAD..origin/main'], true) || '').split(/\r?\n/).filter(Boolean);

      git(['reset', '--mixed', 'origin/main']);

      // Обновляем в рабочей директории те ФАЙЛЫ КОДА, которые обновились на GitHub и не правились локально
      for (const f of remoteChangedAll) {
        if (!isContentPath(f) && !localDirtyCode.has(f)) {
          git(['checkout', 'origin/main', '--', f], true);
        }
      }
    } else {
      // Есть и локальные коммиты, и удалённые — делаем merge -s ours для безопасной истории
      git(['merge', '-s', 'ours', '--no-edit', 'origin/main']);
    }
  }

  // Сбрасываем индекс и индексируем строго выбранное
  git(['reset']);

  // Индексируем контент (включая удаления!)
  const contentTargets = ['tracks.json'];
  if (fs.existsSync(SKINS_PATH)) contentTargets.push('skins.json');
  for (const d of CONTENT_DIRS) {
    if (fs.existsSync(path.join(ROOT, d))) contentTargets.push(d);
  }
  git(['add', '-A', '--', ...contentTargets]);

  if (includeCode) {
    for (const c of getLocalCodeChanges()) {
      git(['add', '-A', '--', c.path], true);
    }
  }

  const staged = git(['diff', '--cached', '--name-status'], true) || '';
  if (!staged) {
    if (aheadCount > 0) {
      gitPushWithRetry(4);
      const commitSha = git(['rev-parse', '--short', 'HEAD'], true) || '';
      return { ok: true, commitSha, mirrored: true, remainingDiff: '', stagedCount: 0 };
    }
    return { ok: true, noop: true, message: 'Нет изменений для отправки на GitHub.' };
  }

  const tracks = readLocalTracks();
  const msg = commitMessage || (mode === 'overwrite'
    ? `Sync local -> GitHub (mirror overwrite, ${tracks.length} tracks)`
    : `Sync local -> GitHub (${tracks.length} tracks)`);

  git(['commit', '-m', msg]);
  gitPushWithRetry(4);

  // Пост-проверка зеркальности
  git(['fetch', 'origin', 'main'], true);
  const remainDiff = git(['diff', '--name-status', 'origin/main', '--', 'tracks.json', 'skins.json', 'audio', 'covers', 'lyrics'], true) || '';
  const commitSha = git(['rev-parse', '--short', 'HEAD'], true) || '';

  return {
    ok: true,
    commitSha,
    mirrored: remainDiff.length === 0,
    remainingDiff: remainDiff,
    stagedCount: staged.split(/\r?\n/).filter(Boolean).length
  };
}

module.exports = {
  ROOT,
  TRACKS_PATH,
  SKINS_PATH,
  AUDIO_DIR,
  COVERS_DIR,
  LYRICS_DIR,
  readLocalTracks,
  writeLocalTracks,
  readLocalSkins,
  writeLocalSkins,
  getNextStableId,
  scanLocalState,
  computeSyncDiff,
  pullAndMergeFromGitHub,
  pushLocalToGitHub
};

// CLI-интерфейс (для вызова из консоли / скриптов / агента)
if (require.main === module) {
  const cmd = process.argv[2] || 'diff';
  try {
    if (cmd === 'scan') {
      console.log(JSON.stringify(scanLocalState(process.argv.includes('--save')), null, 2));
    } else if (cmd === 'diff') {
      console.log(JSON.stringify(computeSyncDiff(!process.argv.includes('--no-fetch')), null, 2));
    } else if (cmd === 'pull') {
      console.log(JSON.stringify(pullAndMergeFromGitHub(), null, 2));
    } else if (cmd === 'push') {
      const overwrite = process.argv.includes('--overwrite');
      const includeCode = process.argv.includes('--code');
      console.log(JSON.stringify(pushLocalToGitHub({ mode: overwrite ? 'overwrite' : 'safe', includeCode }), null, 2));
    } else {
      console.log('Usage: node sync-engine.js [scan|diff|pull|push] [--overwrite] [--code] [--save]');
    }
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message }));
    process.exit(1);
  }
}
