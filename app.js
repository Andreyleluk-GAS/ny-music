(() => {
'use strict';

const $ = id => document.getElementById(id);
const primaryAudio = $('audio');
const listEl = $('list');
const feedEl = $('feed');
const storiesEl = $('stories');
const sheetEl = $('sheet');
const sheetBackdrop = $('sheetBackdrop');
const sheetListEl = $('sheetList');
const seekClassic = $('seek');
const seekTape = $('seekTape');
const tapeShelfEl = $('tapeShelf');
const tapeEqCv = $('tapeEq');
const cassetteBodyEl = $('cassetteBody');
const tapeWindowLayerEl = $('tapeWindowLayer');

const SKIN_ORDER = ['classic', 'gram', 'tape'];
const SKIN_LABELS = {
  classic: '🎄 Новогодний вайб',
  gram: '✨ NewYearGram',
  tape: '📼 Ретро-кассетник'
};

const CLASS_NAMES = { 1: 'Elementary', 2: 'Middle' };
const activeClass = (() => {
  let raw = window.PLAYLIST_CLASS;
  if (raw == null) raw = new URLSearchParams(location.search).get('class');
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'elementary' || s === 'elem') return 1;
  if (s === '2' || s === 'middle' || s === 'mid') return 2;
  return null;
})();
const ENTRY_KEY = activeClass === 1 ? 'elementary' : (activeClass === 2 ? 'middle' : 'all');
const FALLBACK_SKIN = SKIN_ORDER.includes(window.DEFAULT_SKIN)
  ? window.DEFAULT_SKIN
  : (activeClass === 1 ? 'classic' : 'gram');
let DEFAULT_SKIN = (() => {
  try {
    const cached = JSON.parse(localStorage.getItem('ny_skins_cache') || '{}');
    if (cached && SKIN_ORDER.includes(cached[ENTRY_KEY])) return cached[ENTRY_KEY];
  } catch (_) {}
  return FALLBACK_SKIN;
})();

const REACTS = [['fire', '🔥'], ['tree', '🎄'], ['snow', '❄️']];
let tracks = [], cur = -1, visibleIdx = 0;
let currentSkin = DEFAULT_SKIN;
let userSwitchedSkin = false;
let classicCards = [], slides = [], storyBtns = [], sheetItems = [], tapeShelfItems = [], tapeReactBtns = [];
let lastTapeIdx = -1, tapeXfTimer = null;
const tapePeaks = new Float32Array(18);
let userStarted = false, repeatOne = false, hasSwiped = false;
let programmaticScroll = false, scrollLockTimer = null;
let karaokeEnabled = localStorage.getItem('ny_karaoke') !== '0';
const lyricsCache = new Map();

/* ===== Навигация для аппаратной кнопки «Назад» (Android) + окно «Выключить Новый Год?» ===== */
const Nav = {
  history: [],
  navigatingBack: false,
  rootActivated: false,
  exiting: false,
  toastTimer: null,
  showToast(msg, ms = 2500) {
    const el = $('navToast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  },
  // Ставит нескипаемый корневой барьер во время реального жеста пользователя (Chromium-совместимо)
  armRoot(force = false) {
    if (this.exiting) return;
    if (this.rootActivated && !force) return;
    try {
      window.history.pushState({ nyRole: 'root', activated: true }, '', location.href);
      this.rootActivated = true;
    } catch (_) {}
  },
  pushAction(role) {
    this.armRoot(false);
    try {
      window.history.pushState({ nyRole: role, activated: true }, '', location.href);
    } catch (_) {}
  },
  recordTrack(fromIdx, toIdx) {
    if (this.navigatingBack) return;
    if (fromIdx == null || fromIdx < 0 || fromIdx === toIdx) return;
    if (this.history[this.history.length - 1] !== fromIdx) {
      this.history.push(fromIdx);
      if (this.history.length > 15) this.history.shift();
    }
    this.pushAction('track');
  },
  isExitOpen() {
    const m = $('exitModal');
    return Boolean(m && !m.hidden);
  },
  openExitModal() {
    const m = $('exitModal');
    if (!m) return;
    m.hidden = false;
  },
  closeExitModal(rearm = true) {
    const m = $('exitModal');
    if (m) m.hidden = true;
    if (rearm) this.armRoot(true);
  },
  confirmExit() {
    this.exiting = true;
    this.closeExitModal(false);
    try { pauseAll(); } catch (_) {}
    try {
      const st = window.history.state || {};
      if (st.nyRole && st.nyRole !== 'base') {
        window.history.go(-2);
      } else {
        window.history.back();
      }
    } catch (_) {}
    setTimeout(() => {
      try { window.close(); } catch (_) {}
    }, 150);
  },
  init() {
    // 1. Ставим базовую и раннюю защитную запись сразу при загрузке
    // (срабатывает сразу в Telegram WebView, Яндекс, Samsung, Firefox)
    try {
      window.history.replaceState({ nyRole: 'base' }, '', location.href);
      window.history.pushState({ nyRole: 'root', activated: false }, '', location.href);
    } catch (_) {}

    // 2. При первом реальном жесте пользователя ставим нескипаемый барьер для Chrome Android
    const onGesture = ev => {
      if (ev && ev.target && ev.target.closest && ev.target.closest('#exitModal')) return;
      this.armRoot(false);
    };
    window.addEventListener('touchstart', onGesture, { passive: true, capture: true });
    window.addEventListener('pointerdown', onGesture, { passive: true, capture: true });
    window.addEventListener('click', onGesture, { passive: true, capture: true });
    window.addEventListener('keydown', onGesture, { passive: true, capture: true });

    // Кнопки модального окна «Выключить Новый Год?»
    const exitModal = $('exitModal');
    const yesBtn = $('exitYesBtn');
    const noBtn = $('exitNoBtn');
    if (noBtn) noBtn.onclick = () => this.closeExitModal(true);
    if (yesBtn) yesBtn.onclick = () => this.confirmExit();
    if (exitModal) {
      exitModal.addEventListener('click', ev => {
        if (ev.target === exitModal) this.closeExitModal(true);
      });
    }

    window.addEventListener('popstate', ev => {
      if (this.exiting) return;
      const st = ev.state || {};

      // Если окно «Выключить Новый Год?» уже открыто — повторное «Назад» подтверждает выход
      if (this.isExitOpen()) {
        this.confirmExit();
        return;
      }

      // 1. Закрываем выдвижную шторку плейлиста
      if (sheetEl && !sheetEl.hidden) {
        closeSheet();
        if (st.nyRole === 'base') this.rootActivated = false;
        return;
      }
      // 2. Возвращаемся из альтернативного скина в основной
      if (currentSkin !== DEFAULT_SKIN && tracks.length > 0) {
        setSkin(DEFAULT_SKIN, true);
        if (st.nyRole === 'base') this.rootActivated = false;
        return;
      }
      // 3. Возвращаемся к предыдущему треку в истории переходов
      if (this.history.length > 0) {
        const prevIdx = this.history.pop();
        if (prevIdx >= 0 && prevIdx < tracks.length) {
          this.navigatingBack = true;
          try {
            const shouldPlay = isActivePlaying();
            if (currentSkin === 'gram') scrollToSlide(prevIdx);
            if (shouldPlay && prevIdx !== cur) play(prevIdx);
          } finally {
            setTimeout(() => { this.navigatingBack = false; }, 600);
          }
          if (st.nyRole === 'base') this.rootActivated = false;
          return;
        }
      }
      // 4. На первой позиции / корневом экране — показываем «Выключить Новый Год?»
      this.rootActivated = false;
      this.openExitModal();
    });
  }
};

function renderBadgeInto(el, t) {
  if (!el || !t) return;
  el.innerHTML = '';
  if (t.cover) {
    el.classList.add('has-cover-img');
    const img = document.createElement('img');
    img.className = 'cover-img';
    img.src = t.cover;
    img.alt = t.title || '';
    img.loading = 'lazy';
    img.onerror = () => {
      el.classList.remove('has-cover-img');
      el.textContent = t.emoji || '🎄';
    };
    el.appendChild(img);
  } else {
    el.classList.remove('has-cover-img');
    el.textContent = t.emoji || '🎄';
  }
}

/* ===== Караоке (LRC-парсер и синхронизация 60fps, с поддержкой пауз/проигрышей) ===== */
function parseLrc(raw) {
  const lines = [];
  let offsetSec = 0;
  const rows = String(raw || '').split(/\r?\n/);
  const timeRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const row of rows) {
    const offMatch = row.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offMatch) { offsetSec = Number(offMatch[1]) / 1000; continue; }
    if (/^\[(ti|ar|al|au|by|re|ve|length):/i.test(row.trim())) continue;
    const times = [];
    let m;
    timeRe.lastIndex = 0;
    while ((m = timeRe.exec(row)) !== null) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
      times.push(min * 60 + sec + frac);
    }
    const text = row.replace(timeRe, '').trim();
    if (times.length) {
      for (const tm of times) lines.push({ time: Math.max(0, tm + offsetSec), text, pause: !text });
    }
  }
  const hasLyrics = lines.some(l => !l.pause);
  if (hasLyrics && lines.length >= 2) {
    lines.sort((a, b) => a.time - b.time || (a.pause === b.pause ? 0 : a.pause ? -1 : 1));
    // Убираем подряд идущие дубли пауз и определяем проигрыши / финальный стоп
    const cleaned = [];
    for (const item of lines) {
      if (item.pause && cleaned.length && cleaned[cleaned.length - 1].pause) continue;
      cleaned.push(item);
    }
    for (let i = 0; i < cleaned.length; i++) {
      const curItem = cleaned[i];
      if (!curItem.pause) continue;
      const nextItem = cleaned[i + 1];
      if (!nextItem) {
        curItem.end = true;
      } else {
        curItem.instrumental = (nextItem.time - curItem.time) >= 1.5;
      }
    }
    return { synced: true, lines: cleaned };
  }
  const plain = rows
    .map(r => r.replace(timeRe, '').trim())
    .filter(Boolean)
    .map(text => ({ time: null, text, pause: false }));
  return plain.length ? { synced: false, lines: plain } : null;
}

async function loadTrackLyrics(idx) {
  const t = tracks[idx];
  if (!t || !t.lyrics) return null;
  if (lyricsCache.has(t.id)) return lyricsCache.get(t.id);
  const p = fetch(t.lyrics)
    .then(r => (r.ok ? r.text() : ''))
    .then(txt => parseLrc(txt))
    .catch(() => null);
  lyricsCache.set(t.id, p);
  return p;
}

function syncKaraokeUI(idx) {
  const s = slides[idx];
  if (!s) return;
  const hasFile = Boolean(tracks[idx] && tracks[idx].lyrics);
  const has = s.kLoaded ? Boolean(s.kData && s.kData.lines.length) : hasFile;
  const active = karaokeEnabled && Boolean(s.kData && s.kData.lines.length);
  s.el.classList.toggle('karaoke-on', active);
  s.kStage.hidden = !active;
  if (s.kBtn) {
    s.kBtn.classList.toggle('k-has', has);
    s.kBtn.classList.toggle('k-none', !has);
    s.kBtn.classList.toggle('on', active);
    s.kBtn.setAttribute('aria-pressed', String(active));
    s.kBtn.title = has ? 'Караоке-текст' : 'Нет текста караоке';
  }
  if (active) {
    s.kLastLine = -2;
    updateKaraokeFrame(idx);
  }
}

function toggleKaraoke() {
  karaokeEnabled = !karaokeEnabled;
  localStorage.setItem('ny_karaoke', karaokeEnabled ? '1' : '0');
  slides.forEach((_, idx) => syncKaraokeUI(idx));
}

function seekToLyric(idx, timeSec) {
  if (timeSec == null || !isFinite(timeSec)) return;
  if (idx !== cur) {
    play(idx, timeSec);
  } else {
    const d = activeDeck();
    if (d.el.readyState >= 1) d.el.currentTime = timeSec;
    if (d.el.paused) resumeActive();
  }
}

async function ensureSlideLyrics(idx) {
  const s = slides[idx];
  if (!s || s.kLoaded) { if (s) syncKaraokeUI(idx); return; }
  s.kLoaded = true;
  const data = await loadTrackLyrics(idx);
  s.kData = data;
  if (!data || !data.lines.length) {
    syncKaraokeUI(idx);
    return;
  }
  s.kList.innerHTML = '';
  s.kEls = data.lines.map((line, li) => {
    if (line.pause) {
      const div = document.createElement('div');
      div.className = 'k-line k-pause ' + (line.end ? 'k-end' : (line.instrumental ? 'k-interlude' : 'k-gap'));
      div.dataset.li = li;
      div.setAttribute('aria-hidden', 'true');
      if (line.instrumental) {
        const span = document.createElement('span');
        span.className = 'k-text';
        span.textContent = '• • •';
        div.appendChild(span);
      }
      s.kList.appendChild(div);
      return div;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'k-line';
    btn.dataset.li = li;
    const span = document.createElement('span');
    span.className = 'k-text';
    span.textContent = line.text;
    btn.appendChild(span);
    btn.onclick = ev => {
      ev.stopPropagation();
      if (data.synced) seekToLyric(idx, line.time);
      else if (idx === cur && activeDeck().el.duration) {
        seekToLyric(idx, (li / data.lines.length) * activeDeck().el.duration);
      } else {
        play(idx);
      }
    };
    s.kList.appendChild(btn);
    return btn;
  });
  syncKaraokeUI(idx);
}

function updateKaraokeFrame(idx) {
  const s = slides[idx];
  if (!s || !s.kData || !s.kEls || !s.kEls.length || s.kStage.hidden) return;
  const data = s.kData;
  const lines = data.lines;
  const isCurrent = idx === cur;
  const d = activeDeck();
  const t = isCurrent ? (d.el.currentTime || 0) : 0;
  const dur = isCurrent && isFinite(d.el.duration) && d.el.duration > 0 ? d.el.duration : 0;

  let activeLine = -1;
  let progress = 0;

  if (data.synced) {
    for (let i = 0; i < lines.length; i++) {
      if (t + 0.08 >= lines[i].time) activeLine = i;
      else break;
    }
    if (activeLine >= 0) {
      const curItem = lines[activeLine];
      const start = curItem.time;
      const nextStart = activeLine + 1 < lines.length ? lines[activeLine + 1].time : (dur > start ? dur : start + 4.5);
      const rawSpan = Math.max(0.25, nextStart - start);
      const span = curItem.pause ? rawSpan : Math.min(rawSpan, 12);
      progress = Math.max(0, Math.min(1, (t - start) / span));
    }
  } else if (dur > 0 && isCurrent) {
    const pos = (t / dur) * lines.length;
    activeLine = Math.min(lines.length - 1, Math.floor(pos));
    progress = Math.max(0, Math.min(1, pos - activeLine));
  } else {
    activeLine = 0;
    progress = 0;
  }

  if (activeLine !== s.kLastLine) {
    s.kLastLine = activeLine;
    for (let i = 0; i < s.kEls.length; i++) {
      const el = s.kEls[i];
      el.classList.toggle('active', i === activeLine);
      el.classList.toggle('past', activeLine >= 0 && i < activeLine);
      if (i !== activeLine) el.style.removeProperty('--kp');
    }
    let focusIdx = activeLine >= 0 ? activeLine : 0;
    if (lines[focusIdx] && lines[focusIdx].end && focusIdx > 0) focusIdx--;
    const targetEl = s.kEls[focusIdx];
    if (targetEl && s.kStage.clientHeight) {
      const centerY = s.kStage.clientHeight * 0.5;
      const offset = centerY - (targetEl.offsetTop + targetEl.offsetHeight / 2);
      s.kList.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
    }
  }

  if (activeLine >= 0 && s.kEls[activeLine]) {
    const pct = (isCurrent ? progress * 100 : 0).toFixed(1) + '%';
    s.kEls[activeLine].style.setProperty('--kp', pct);
  }
}

/* ===== Реакции: хранилище (Yandex Cloud + localStorage кэш) ===== */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const Store = {
  pending: new Set(),
  lastLoadAt: 0,
  mine: () => JSON.parse(localStorage.getItem('ny_mine') || '{}'),
  counts: () => JSON.parse(localStorage.getItem('ny_counts') || '{}'),
  client() {
    let c = localStorage.getItem('ny_client');
    if (!c) {
      c = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
      localStorage.setItem('ny_client', c);
    }
    return c;
  },
  async loadCounts() {
    if (window.API_URL && this.pending.size === 0) try {
      const resp = await fetch(window.API_URL + '?client=' + this.client());
      if (resp.ok) {
        const r = await resp.json();
        this.lastLoadAt = Date.now();
        // Если пока шёл GET пользователь успел кликнуть реакцию — не затираем её
        if (this.pending.size === 0) {
          localStorage.setItem('ny_mine', JSON.stringify(r.mine || {}));
          localStorage.setItem('ny_counts', JSON.stringify(r.counts || {}));
        }
      }
    } catch (e) { /* офлайн — берём кэш */ }
    return this.counts();
  },
  async sendReaction(id, type) {
    this.pending.add(id);
    try {
      if (window.API_URL) {
        const delays = [0, 600, 1400];
        for (let attempt = 0; attempt < delays.length; attempt++) {
          if (delays[attempt]) await sleep(delays[attempt]);
          try {
            const resp = await fetch(window.API_URL, {
              method: 'POST',
              body: JSON.stringify({ id, type, client: this.client() })
            });
            if (resp.ok) {
              const r = await resp.json();
              if (r.counts) {
                const mine = this.mine(), counts = this.counts();
                if (r.mine) mine[id] = r.mine; else delete mine[id];
                counts[id] = r.counts;
                localStorage.setItem('ny_mine', JSON.stringify(mine));
                localStorage.setItem('ny_counts', JSON.stringify(counts));
                return { mine: r.mine, counts: r.counts };
              }
            }
            if (resp.status < 500 && resp.status !== 429) break;
          } catch (e) { /* повторим попытку */ }
        }
      }
      const mine = this.mine(), counts = this.counts();
      const c = counts[id] = counts[id] || {};
      if (mine[id]) c[mine[id]] = Math.max(0, (c[mine[id]] || 1) - 1);
      if (mine[id] === type) delete mine[id];
      else { mine[id] = type; c[type] = (c[type] || 0) + 1; }
      localStorage.setItem('ny_mine', JSON.stringify(mine));
      localStorage.setItem('ny_counts', JSON.stringify(counts));
      return { mine: mine[id], counts: c };
    } finally {
      this.pending.delete(id);
    }
  }
};

const fmt = s => isFinite(s) && s >= 0 ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';
const pad2 = n => String(n).padStart(2, '0');

/* ===== Аудио-движок: 3 деки + Web Audio кроссфейд + AnalyserNode ===== */
const CROSSFADE_SEC = 1.0;
const PAUSE_FADE_SEC = 0.4;
const SOFT_START_SEC = 0.4;
const FADE_STEPS = 12;

let audioCtx = null, masterGain = null, analyser = null, freqData = null;
let useWebAudio = true, activeIdx = 0, switchGen = 0, seeking = false;

function makeDeck(el) {
  el.preload = 'none';
  el.playsInline = true;
  return {
    el, source: null, gain: null,
    ramp: { t0: 0, dur: 0, from: 1, to: 1, curve: 'linear' },
    fadeTimer: null, fadeRaf: null, onStart: null,
    fadingOut: false, pausing: false, pendingStart: false
  };
}

function createExtraAudio() {
  const el = document.createElement('audio');
  el.preload = 'none';
  el.setAttribute('playsinline', '');
  if (primaryAudio && primaryAudio.parentNode) primaryAudio.parentNode.insertBefore(el, primaryAudio.nextSibling);
  return el;
}

const decks = [makeDeck(primaryAudio), makeDeck(createExtraAudio()), makeDeck(createExtraAudio())];
const activeDeck = () => decks[activeIdx];
const nowSec = () => (useWebAudio && audioCtx ? audioCtx.currentTime : performance.now() / 1000);

function evalRamp(r, t) {
  if (!r || r.dur <= 0 || t >= r.t0 + r.dur) return r ? r.to : 1;
  if (t <= r.t0) return r.from;
  const p = (t - r.t0) / r.dur;
  if (r.curve === 'in') return r.from + (r.to - r.from) * Math.sin(p * Math.PI * 0.5);
  if (r.curve === 'out') return r.to + (r.from - r.to) * Math.cos(p * Math.PI * 0.5);
  return r.from + (r.to - r.from) * p;
}

function getDeckGain(d) {
  return Math.max(0, Math.min(1, evalRamp(d.ramp, nowSec())));
}

function ensureAudioCtx() {
  if (!useWebAudio) return;
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { useWebAudio = false; return; }
      audioCtx = new Ctx();
      masterGain = audioCtx.createGain();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.82;
      freqData = new Uint8Array(analyser.frequencyBinCount);
      masterGain.connect(analyser);
      analyser.connect(audioCtx.destination);
      decks.forEach(d => {
        d.source = audioCtx.createMediaElementSource(d.el);
        d.gain = audioCtx.createGain();
        d.source.connect(d.gain);
        d.gain.connect(masterGain);
        d.el.volume = 1;
      });
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch (e) {
    useWebAudio = false;
  }
}

function clearDeckTimers(d) {
  if (d.fadeTimer) { clearTimeout(d.fadeTimer); d.fadeTimer = null; }
  if (d.fadeRaf) { cancelAnimationFrame(d.fadeRaf); d.fadeRaf = null; }
}

function clearStartListeners(d) {
  if (d.onStart) {
    d.el.removeEventListener('playing', d.onStart);
    d.el.removeEventListener('timeupdate', d.onStart);
    d.onStart = null;
  }
}

function setDeckGainImmediate(d, val) {
  val = Math.max(0, Math.min(1, val));
  clearDeckTimers(d);
  const t = nowSec();
  d.ramp = { t0: t, dur: 0, from: val, to: val, curve: 'linear' };
  if (useWebAudio && audioCtx && d.gain) {
    d.gain.gain.cancelScheduledValues(t);
    d.gain.gain.setValueAtTime(val, t);
  } else {
    d.el.volume = val;
  }
}

function fadeDeck(d, target, dur, curve, onDone) {
  target = Math.max(0, Math.min(1, target));
  clearDeckTimers(d);
  if (useWebAudio && audioCtx && d.gain) {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime;
    const from = getDeckGain(d);
    d.gain.gain.cancelScheduledValues(t0);
    d.gain.gain.setValueAtTime(from, t0);
    d.ramp = { t0, dur, from, to: target, curve };
    if (dur > 0) {
      for (let s = 1; s <= FADE_STEPS; s++) {
        const ts = t0 + (dur * s) / FADE_STEPS;
        d.gain.gain.linearRampToValueAtTime(evalRamp(d.ramp, ts), ts);
      }
    } else {
      d.gain.gain.setValueAtTime(target, t0);
    }
    if (onDone) d.fadeTimer = setTimeout(() => { d.fadeTimer = null; onDone(); }, Math.ceil(dur * 1000) + 40);
  } else {
    const t0 = performance.now() / 1000;
    const from = getDeckGain(d);
    d.ramp = { t0, dur, from, to: target, curve };
    if (dur <= 0) { d.el.volume = target; if (onDone) onDone(); return; }
    const step = () => {
      const now = performance.now() / 1000;
      const v = Math.max(0, Math.min(1, evalRamp(d.ramp, now)));
      d.el.volume = v;
      if (now < t0 + dur) d.fadeRaf = requestAnimationFrame(step);
      else { d.fadeRaf = null; d.el.volume = target; if (onDone) onDone(); }
    };
    d.fadeRaf = requestAnimationFrame(step);
  }
}

function fadeOutAndPause(d, dur, asPause = false) {
  clearStartListeners(d);
  d.pendingStart = false;
  d.fadingOut = true;
  d.pausing = asPause;
  if (d.el.paused || d.el.ended) {
    d.fadingOut = false; d.pausing = false;
    setDeckGainImmediate(d, 0);
    return;
  }
  fadeDeck(d, 0, dur, 'out', () => {
    d.el.pause();
    d.fadingOut = false; d.pausing = false;
  });
}

function pickDeckForSwitch(outgoing) {
  const idle = decks.find(d => !outgoing.includes(d));
  if (idle) return idle;
  let best = decks[0], bestGain = Infinity;
  for (const d of decks) {
    if (d === activeDeck()) continue;
    const g = getDeckGain(d);
    if (g < bestGain) { bestGain = g; best = d; }
  }
  clearStartListeners(best);
  clearDeckTimers(best);
  setDeckGainImmediate(best, 0);
  best.el.pause();
  best.fadingOut = false; best.pausing = false; best.pendingStart = false;
  return best;
}

function setAllProgress(idx, val, tCurStr, tDurStr) {
  const v = Math.max(0, Math.min(1000, Number(val) || 0));
  const pct = (v / 10).toFixed(2) + '%';
  // Классический плеер
  seekClassic.value = v;
  seekClassic.style.setProperty('--p', pct);
  if (tCurStr !== undefined) $('tCur').textContent = tCurStr;
  if (tDurStr !== undefined) $('tDur').textContent = tDurStr;
  // Скин Ретро-кассетник
  if (seekTape) {
    seekTape.value = v;
    seekTape.style.setProperty('--p', pct);
    if (tapeWindowLayerEl) tapeWindowLayerEl.style.setProperty('--tape-p', (v / 1000).toFixed(3));
    if (tCurStr !== undefined && $('tCurTape')) $('tCurTape').textContent = tCurStr;
    if (tDurStr !== undefined && $('tDurTape')) $('tDurTape').textContent = tDurStr;
  }
  // Скин NewYearGram
  const s = slides[idx];
  if (s) {
    s.scrub.value = v;
    s.scrub.style.setProperty('--p', pct);
    if (tCurStr !== undefined) s.tCur.textContent = tCurStr;
    if (tDurStr !== undefined) s.tDur.textContent = tDurStr;
  }
}

function play(i, startAtSec = 0) {
  if (i < 0 || i >= tracks.length) return;
  if (i === cur && !startAtSec) { toggle(); return; }
  userStarted = true;
  ensureAudioCtx();
  const gen = ++switchGen;

  decks.forEach(d => {
    if (d.pendingStart) {
      clearStartListeners(d);
      clearDeckTimers(d);
      d.pendingStart = false; d.fadingOut = false; d.pausing = false;
      setDeckGainImmediate(d, 0);
      d.el.pause();
    }
  });

  const outgoing = decks.filter(d => !d.el.paused && !d.el.ended);
  const doCrossfade = outgoing.some(d => !d.pausing);
  const nextDeck = outgoing.length > 0 ? pickDeckForSwitch(outgoing) : activeDeck();
  activeIdx = decks.indexOf(nextDeck);

  const prevCur = cur;
  if (prevCur >= 0 && prevCur !== i) Nav.recordTrack(prevCur, i);
  if (cur >= 0 && slides[cur]) {
    slides[cur].scrub.value = 0;
    slides[cur].scrub.style.setProperty('--p', '0%');
    slides[cur].tCur.textContent = '0:00';
  }
  cur = i;
  const t = tracks[i];

  clearStartListeners(nextDeck);
  clearDeckTimers(nextDeck);
  nextDeck.fadingOut = false;
  nextDeck.pausing = false;
  nextDeck.pendingStart = true;
  setDeckGainImmediate(nextDeck, 0);

  let started = false;
  const onStarted = () => {
    if (started) return;
    started = true;
    clearStartListeners(nextDeck);
    nextDeck.pendingStart = false;
    if (gen !== switchGen || nextDeck.pausing || nextDeck.el.paused) return;

    const stillAudible = outgoing.filter(d => d !== nextDeck && !d.el.paused && !d.el.ended);
    if (doCrossfade && stillAudible.length > 0) {
      stillAudible.forEach(d => { if (!d.fadingOut) fadeOutAndPause(d, CROSSFADE_SEC, false); });
      fadeDeck(nextDeck, 1, CROSSFADE_SEC, 'in');
    } else {
      fadeDeck(nextDeck, 1, SOFT_START_SEC, 'in');
    }
    sync();
  };

  nextDeck.onStart = onStarted;
  nextDeck.el.addEventListener('playing', onStarted);
  nextDeck.el.addEventListener('timeupdate', onStarted);
  nextDeck.el.src = t.file;
  if (startAtSec > 0) {
    const applyStartSeek = () => {
      try { nextDeck.el.currentTime = startAtSec; } catch (_) {}
      nextDeck.el.removeEventListener('loadedmetadata', applyStartSeek);
    };
    nextDeck.el.addEventListener('loadedmetadata', applyStartSeek);
  }

  const p = nextDeck.el.play();
  if (p && p.then) {
    p.then(() => {
      if (gen === switchGen && !nextDeck.el.paused && nextDeck.el.readyState >= 3) onStarted();
    }).catch(err => {
      if (err && err.name === 'AbortError') return;
      clearStartListeners(nextDeck);
      nextDeck.pendingStart = false;
      if (gen === switchGen) {
        outgoing.forEach(d => { if (d !== nextDeck && !d.fadingOut) fadeOutAndPause(d, 0.3, false); });
        sync();
      }
    });
  }

  $('player').hidden = false;
  $('pTitle').textContent = t.title;
  $('pArtist').textContent = t.artist;
  renderBadgeInto($('pCover'), t);
  updateTapeDeckMeta(i, true);
  setAllProgress(i, 0, '0:00', '0:00');
  ensureSlideLyrics(i);
  if (i + 1 < tracks.length) ensureSlideLyrics(i + 1);
  sync();

  updateMediaMetadata(t);
  updateMediaPosition();
}

function pauseAll() {
  switchGen++;
  decks.forEach(d => {
    if (d.pendingStart) {
      clearStartListeners(d);
      clearDeckTimers(d);
      d.pendingStart = false; d.fadingOut = false; d.pausing = false;
      setDeckGainImmediate(d, 0);
      d.el.pause();
    } else if (!d.el.paused && !d.el.ended) {
      fadeOutAndPause(d, PAUSE_FADE_SEC, d === activeDeck());
    }
  });
  sync();
}

function resumeActive() {
  if (cur < 0) { play(currentSkin === 'gram' ? visibleIdx : 0); return; }
  userStarted = true;
  ensureAudioCtx();
  const d = activeDeck();
  clearDeckTimers(d);
  d.fadingOut = false;
  d.pausing = false;
  if (d.el.paused || d.el.ended) {
    setDeckGainImmediate(d, 0);
    const gen = ++switchGen;
    d.pendingStart = true;
    let started = false;
    const onStarted = () => {
      if (started) return;
      started = true;
      clearStartListeners(d);
      d.pendingStart = false;
      if (gen !== switchGen || d.pausing || d.el.paused) return;
      fadeDeck(d, 1, PAUSE_FADE_SEC, 'in');
      sync();
    };
    clearStartListeners(d);
    d.onStart = onStarted;
    d.el.addEventListener('playing', onStarted);
    d.el.addEventListener('timeupdate', onStarted);
    const p = d.el.play();
    if (p && p.then) {
      p.then(() => { if (gen === switchGen && !d.el.paused && d.el.readyState >= 3) onStarted(); })
       .catch(() => { clearStartListeners(d); d.pendingStart = false; sync(); });
    }
  } else {
    fadeDeck(d, 1, PAUSE_FADE_SEC, 'in');
  }
  sync();
}

const isActivePlaying = () => {
  const d = activeDeck();
  return !!(d && !d.el.paused && !d.pausing);
};
const toggle = () => isActivePlaying() ? pauseAll() : resumeActive();

function scrollToSlide(i, instant = false) {
  const s = slides[i];
  if (!s) return;
  programmaticScroll = true;
  clearTimeout(scrollLockTimer);
  feedEl.scrollTo({ top: s.el.offsetTop, behavior: instant ? 'auto' : 'smooth' });
  visibleIdx = i;
  highlightStory(i);
  scrollLockTimer = setTimeout(() => { programmaticScroll = false; }, 560);
}

function goToTrack(i, shouldPlay = true) {
  if (!tracks.length) return;
  const prevIdx = currentSkin === 'gram' ? visibleIdx : cur;
  const idx = (i + tracks.length) % tracks.length;
  if (prevIdx >= 0 && prevIdx !== idx) Nav.recordTrack(prevIdx, idx);
  if (currentSkin === 'gram') scrollToSlide(idx);
  if (shouldPlay) play(idx);
}

const nextTrack = () => goToTrack((cur < 0 ? visibleIdx : cur) + 1, true);
const prevTrack = () => {
  if (cur >= 0 && activeDeck().el.currentTime > 3) {
    activeDeck().el.currentTime = 0;
    setAllProgress(cur, 0, '0:00');
    return;
  }
  goToTrack((cur < 0 ? visibleIdx : cur) - 1, true);
};
const shuffleTrack = () => {
  if (tracks.length < 2) return goToTrack(0, true);
  let n;
  const base = cur >= 0 ? cur : visibleIdx;
  do { n = Math.floor(Math.random() * tracks.length); } while (n === base);
  goToTrack(n, true);
};

function toggleRepeat() {
  repeatOne = !repeatOne;
  const rClassic = $('repeat');
  if (rClassic) {
    rClassic.classList.toggle('on', repeatOne);
    rClassic.setAttribute('aria-pressed', String(repeatOne));
  }
  const rTape = $('repeatTape');
  if (rTape) {
    rTape.classList.toggle('on', repeatOne);
    rTape.setAttribute('aria-pressed', String(repeatOne));
  }
  slides.forEach(s => {
    s.repBtn.classList.toggle('on', repeatOne);
    s.repBtn.setAttribute('aria-pressed', String(repeatOne));
  });
}

function highlightStory(idx) {
  storyBtns.forEach((b, n) => {
    b.classList.toggle('current', n === idx);
    b.classList.toggle('playing', n === cur && isActivePlaying());
  });
  const btn = storyBtns[idx];
  if (currentSkin === 'gram' && btn) {
    const targetLeft = btn.offsetLeft - (storiesEl.clientWidth - btn.offsetWidth) / 2;
    storiesEl.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
  }
  sheetItems.forEach((b, n) => b.classList.toggle('active', n === (cur >= 0 ? cur : idx)));
}

function sync() {
  const playing = isActivePlaying();
  // Классический скин
  $('player').classList.toggle('is-playing', playing);
  const st = $('pState');
  if (st) st.textContent = playing ? 'Играет' : 'Пауза';
  classicCards.forEach((c, n) => {
    c.classList.toggle('active', n === cur);
    c.classList.toggle('playing', n === cur && playing);
  });
  // Скин Ретро-кассетник
  const deck = $('tapeDeck');
  if (deck) deck.classList.toggle('is-playing', playing);
  const stLbl = $('tapeStatusLbl');
  if (stLbl) stLbl.textContent = playing ? 'PLAYING' : (cur >= 0 ? 'PAUSED' : 'STANDBY');
  tapeShelfItems.forEach((item, n) => {
    item.classList.toggle('active', n === cur);
    item.classList.toggle('playing', n === cur && playing);
  });
  // Скин NewYearGram
  slides.forEach((s, n) => {
    const isThis = n === cur && playing;
    s.el.classList.toggle('playing', isThis);
    s.statusText.textContent = isThis ? 'В эфире' : (n === cur ? 'На паузе' : 'Нажми · Слушать');
  });
  highlightStory(cur >= 0 ? cur : visibleIdx);
  updateMediaPosition();
}

function nextSkinName(skin) {
  const idx = SKIN_ORDER.indexOf(skin);
  return SKIN_ORDER[(idx + 1) % SKIN_ORDER.length];
}

function updateSkinBtnHints() {
  const nextLabel = SKIN_LABELS[nextSkinName(currentSkin)];
  const title = `Сменить скин → ${nextLabel}`;
  ['skinBtnClassic', 'skinBtnGram', 'skinBtnTape'].forEach(id => {
    const btn = $(id);
    if (btn) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
  });
}

function cycleSkin() {
  userSwitchedSkin = true;
  const next = nextSkinName(currentSkin);
  setSkin(next);
  Nav.showToast(SKIN_LABELS[next], 1700);
}

/* ===== Переключение скина по кнопке «снежинка» ===== */
function setSkin(skin, fromBack = false) {
  const prevSkin = currentSkin;
  currentSkin = skin;
  const isGram = skin === 'gram';
  const isClassic = skin === 'classic';
  const isTape = skin === 'tape';
  if (!fromBack && skin !== DEFAULT_SKIN && prevSkin === DEFAULT_SKIN) {
    Nav.pushAction('skin');
  }
  document.documentElement.classList.toggle('skin-gram', isGram);
  document.documentElement.classList.toggle('skin-tape', isTape);
  document.body.classList.toggle('skin-classic', isClassic);
  document.body.classList.toggle('skin-gram', isGram);
  document.body.classList.toggle('skin-tape', isTape);
  $('viewClassic').hidden = !isClassic;
  $('viewGram').hidden = !isGram;
  if ($('viewTape')) $('viewTape').hidden = !isTape;
  closeSheet();
  updateSkinBtnHints();

  if (isGram) {
    window.scrollTo(0, 0);
    buildGramLights();
    const target = cur >= 0 ? cur : visibleIdx;
    ensureSlideLyrics(target);
    if (target + 1 < tracks.length) ensureSlideLyrics(target + 1);
    requestAnimationFrame(() => {
      scrollToSlide(target, true);
      refreshMarquees();
      syncKaraokeUI(target);
    });
  } else if (isClassic) {
    buildClassicLights();
  } else if (isTape) {
    window.scrollTo(0, 0);
    const target = cur >= 0 ? cur : 0;
    if (tracks.length) {
      updateTapeDeckMeta(target, false);
      ensureSlideLyrics(target);
      requestAnimationFrame(() => {
        const el = tapeShelfItems[target];
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'auto', block: 'nearest' });
      });
    }
  }
  sync();
}

/* ===== Бегущая строка по кругу для длинных названий в NewYearGram ===== */
function applyMarquee(titleEl, rawText) {
  titleEl.classList.remove('marquee');
  titleEl.textContent = rawText;
  if (!titleEl.clientWidth) return;
  if (titleEl.scrollWidth > titleEl.clientWidth + 2) {
    const dur = Math.max(7, Math.min(20, (titleEl.scrollWidth + 48) / 38));
    titleEl.classList.add('marquee');
    titleEl.innerHTML = `<span class="marquee-track" style="--mdur:${dur.toFixed(1)}s"><span class="marquee-seg"></span><span class="marquee-seg" aria-hidden="true"></span></span>`;
    titleEl.querySelectorAll('.marquee-seg').forEach(seg => { seg.textContent = rawText; });
  }
}

function refreshMarquees() {
  if (currentSkin !== 'gram') return;
  slides.forEach((s, i) => applyMarquee(s.titleEl, tracks[i].title));
}

/* ===== События аудио-дек ===== */
decks.forEach(d => {
  d.el.addEventListener('play', () => { if (d === activeDeck()) sync(); });
  d.el.addEventListener('pause', () => { if (d === activeDeck()) sync(); });
  d.el.addEventListener('ended', () => {
    if (d !== activeDeck()) return;
    if (repeatOne) {
      d.el.currentTime = 0;
      setAllProgress(cur, 0, '0:00');
      setDeckGainImmediate(d, 0);
      d.el.play().then(() => fadeDeck(d, 1, SOFT_START_SEC, 'in')).catch(() => {});
      sync();
    } else {
      nextTrack();
    }
  });
  d.el.addEventListener('loadedmetadata', () => {
    if (d === activeDeck() && cur >= 0) {
      setAllProgress(cur, seekClassic.value, undefined, fmt(d.el.duration));
      updateMediaPosition();
    }
  });
  d.el.addEventListener('timeupdate', () => {
    if (d !== activeDeck() || cur < 0) return;
    const dur = d.el.duration;
    const val = (!seeking && dur) ? (d.el.currentTime / dur * 1000) : seekClassic.value;
    setAllProgress(cur, val, fmt(d.el.currentTime), fmt(dur));
  });
  d.el.addEventListener('error', () => {
    if (d !== activeDeck() || cur < 0) return;
    clearStartListeners(d);
    d.pendingStart = false;
    decks.forEach(other => { if (other !== d && !other.el.paused && !other.fadingOut) fadeOutAndPause(other, 0.3, false); });
    const msg = '⚠ файл не найден: ' + tracks[cur].file;
    $('pArtist').textContent = msg;
    if (slides[cur]) slides[cur].artistEl.textContent = msg;
    sync();
  });
});

function updateMediaMetadata(t) {
  if (!('mediaSession' in navigator) || !t) return;
  try {
    const artwork = [];
    if (t.cover) {
      const absUrl = new URL(t.cover, location.href).href;
      artwork.push({ src: absUrl, sizes: '640x640', type: t.cover.endsWith('.png') ? 'image/png' : 'image/webp' });
    }
    const album = window.PLAYLIST_LABEL ? `NewYearGram · ${window.PLAYLIST_LABEL}` : 'NewYearGram · Новогодний вайб';
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title || '',
      artist: t.artist || '',
      album,
      artwork
    });
  } catch (_) {}
}

function updateMediaPosition() {
  if (!('mediaSession' in navigator)) return;
  try {
    const playing = isActivePlaying();
    navigator.mediaSession.playbackState = cur < 0 ? 'none' : (playing ? 'playing' : 'paused');
    const d = activeDeck();
    if (cur >= 0 && d && d.el && isFinite(d.el.duration) && d.el.duration > 0 && navigator.mediaSession.setPositionState) {
      navigator.mediaSession.setPositionState({
        duration: d.el.duration,
        playbackRate: 1,
        position: Math.max(0, Math.min(d.el.duration, d.el.currentTime || 0))
      });
    }
  } catch (_) {}
}

if ('mediaSession' in navigator) {
  const m = navigator.mediaSession;
  const safeSet = (act, fn) => { try { m.setActionHandler(act, fn); } catch (_) {} };
  safeSet('play', resumeActive);
  safeSet('pause', pauseAll);
  safeSet('previoustrack', prevTrack);
  safeSet('nexttrack', nextTrack);
  safeSet('seekto', details => {
    const d = activeDeck();
    if (cur >= 0 && d && d.el && isFinite(d.el.duration) && details && isFinite(details.seekTime)) {
      d.el.currentTime = Math.max(0, Math.min(d.el.duration, details.seekTime));
      updateMediaPosition();
    }
  });
  safeSet('seekbackward', details => {
    const d = activeDeck();
    if (cur >= 0 && d && d.el) {
      d.el.currentTime = Math.max(0, (d.el.currentTime || 0) - ((details && details.seekOffset) || 10));
      updateMediaPosition();
    }
  });
  safeSet('seekforward', details => {
    const d = activeDeck();
    if (cur >= 0 && d && d.el && isFinite(d.el.duration)) {
      d.el.currentTime = Math.min(d.el.duration, (d.el.currentTime || 0) + ((details && details.seekOffset) || 10));
      updateMediaPosition();
    }
  });
}

/* ===== Реакции и синхронизация между обоими скинами ===== */
function burst(emoji, x, y) {
  for (let i = 0; i < 8; i++) {
    const s = document.createElement('span');
    s.className = 'fly';
    s.textContent = emoji;
    s.style.left = x + 'px';
    s.style.top = y + 'px';
    s.style.setProperty('--dx', (Math.random() * 110 - 55) + 'px');
    s.style.animationDelay = (Math.random() * 0.14) + 's';
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1200);
  }
}

function syncTapeReacts(idx) {
  if (!tapeReactBtns.length || idx < 0 || idx >= tracks.length) return;
  const t = tracks[idx];
  const mineVal = Store.mine()[t.id];
  const countsObj = Store.counts()[t.id] || {};
  tapeReactBtns.forEach((btn, n) => {
    const k = REACTS[n][0], e = REACTS[n][1];
    btn.classList.toggle('on', mineVal === k);
    btn.textContent = `${e} ${countsObj[k] || 0}`;
  });
}

function updateTrackReacts(idx, mineVal, countsObj) {
  // Классическая карточка
  const card = classicCards[idx];
  if (card) {
    card.querySelectorAll('.react').forEach((x, n) => {
      x.classList.toggle('on', mineVal === x.dataset.k);
      x.textContent = `${REACTS[n][1]} ${(countsObj && countsObj[x.dataset.k]) || 0}`;
    });
  }
  // Слайд NewYearGram
  const s = slides[idx];
  if (s) {
    s.reactBtns.forEach(btn => {
      const k = btn.dataset.k;
      btn.classList.toggle('on', mineVal === k);
      btn.querySelector('.rail-cnt').textContent = (countsObj && countsObj[k]) || 0;
    });
  }
  // Реакции Ретро-кассетника
  const tapeIdx = cur >= 0 ? cur : 0;
  if (idx === tapeIdx && tapeReactBtns.length) {
    tapeReactBtns.forEach((btn, n) => {
      const k = REACTS[n][0], e = REACTS[n][1];
      btn.classList.toggle('on', mineVal === k);
      btn.textContent = `${e} ${(countsObj && countsObj[k]) || 0}`;
    });
  }
}

/* ===== СКИН 3: Ретро-кассетник (WinterDeck C-90) ===== */
function stripIds(root) {
  if (root.removeAttribute) root.removeAttribute('id');
  root.querySelectorAll && root.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
  return root;
}

function updateTapeDeckMeta(idx, animateCrossfade = false) {
  if (idx < 0 || idx >= tracks.length) return;
  const t = tracks[idx];
  const shouldCrossfade = animateCrossfade && currentSkin === 'tape' && lastTapeIdx >= 0 && lastTapeIdx !== idx;
  lastTapeIdx = idx;

  const numSlot = $('tapeNumSlot'), numEl = $('tapeNum');
  const labelStage = $('tapeLabelStage'), labelBody = $('tapeLabelBody');
  const winStage = $('tapeWindowStage');

  if (shouldCrossfade) {
    clearTimeout(tapeXfTimer);
    [numSlot, labelStage, winStage].forEach(st => {
      if (st) st.querySelectorAll('.xf-out').forEach(g => g.remove());
    });

    // 1. Старый номер кассеты плавно исчезает
    if (numSlot && numEl) {
      const ghostNum = stripIds(numEl.cloneNode(true));
      ghostNum.classList.remove('xf-in');
      ghostNum.classList.add('xf-out');
      numSlot.appendChild(ghostNum);
    }

    // 2. Старая обложка и подписи плавно исчезают
    if (labelStage && labelBody) {
      const ghostLabel = stripIds(labelBody.cloneNode(true));
      ghostLabel.classList.remove('xf-in');
      ghostLabel.classList.add('xf-out');
      labelStage.appendChild(ghostLabel);
    }

    // 3. Старые барашки с текущей намоткой плёнки плавно исчезают (фиксируя угол поворота)
    if (winStage && tapeWindowLayerEl) {
      const curReels = tapeWindowLayerEl.querySelectorAll('.reel');
      const reelTransforms = Array.from(curReels).map(r => getComputedStyle(r).transform);
      const ghostWin = stripIds(tapeWindowLayerEl.cloneNode(true));
      ghostWin.classList.remove('xf-in');
      ghostWin.classList.add('xf-out');
      ghostWin.querySelectorAll('.reel').forEach((r, ri) => {
        if (reelTransforms[ri] && reelTransforms[ri] !== 'none') r.style.transform = reelTransforms[ri];
      });
      winStage.appendChild(ghostWin);
    }
  }

  // Обновляем реальное содержимое (новые надписи, обложка, свежая плёнка)
  if (numEl) numEl.textContent = `A-${pad2(idx + 1)}`;
  if ($('tapeTitle')) $('tapeTitle').textContent = t.title;
  if ($('tapeArtist')) $('tapeArtist').textContent = t.artist;
  renderBadgeInto($('tapeCover'), t);
  if (tapeWindowLayerEl && shouldCrossfade) tapeWindowLayerEl.style.setProperty('--tape-p', '0');
  syncTapeReacts(idx);

  if (shouldCrossfade) {
    [numEl, labelBody, tapeWindowLayerEl].forEach(el => {
      if (!el) return;
      el.classList.remove('xf-in');
      void el.offsetWidth;
      el.classList.add('xf-in');
    });
    tapeXfTimer = setTimeout(() => {
      [numSlot, labelStage, winStage].forEach(st => {
        if (st) st.querySelectorAll('.xf-out').forEach(g => g.remove());
      });
      [numEl, labelBody, tapeWindowLayerEl].forEach(el => {
        if (el) el.classList.remove('xf-in');
      });
    }, 450);
  }

  if (animateCrossfade && currentSkin === 'tape') {
    const shelfBtn = tapeShelfItems[idx];
    if (shelfBtn && shelfBtn.scrollIntoView) {
      shelfBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
}

function buildTapeShelf() {
  if (!tapeShelfEl) return;
  tapeShelfEl.innerHTML = '';
  tapeShelfItems = [];
  const spineColors = ['#ff4d6d', '#f7cf76', '#34d399', '#7ce8ff', '#c084fc', '#ff9e5e'];

  tracks.forEach((t, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'shelf-item';
    btn.style.setProperty('--spine', spineColors[i % spineColors.length]);
    btn.innerHTML = `
      <span class="shelf-num">A${pad2(i + 1)}</span>
      <span class="shelf-cover"></span>
      <span class="shelf-meta">
        <div class="shelf-title"></div>
        <div class="shelf-artist"></div>
      </span>
      <span class="shelf-eq" aria-hidden="true"><i></i><i></i><i></i></span>
    `;
    renderBadgeInto(btn.querySelector('.shelf-cover'), t);
    btn.querySelector('.shelf-title').textContent = t.title;
    btn.querySelector('.shelf-artist').textContent = t.artist;
    btn.onclick = () => play(i);
    li.appendChild(btn);
    tapeShelfEl.appendChild(li);
    tapeShelfItems.push(btn);
  });
}

function updateTapeKaraoke() {
  const wrap = $('tapeKaraoke');
  const lineEl = $('tapeKaraokeLine');
  if (!wrap || !lineEl) return;
  if (cur < 0 || !slides[cur]) { wrap.hidden = true; return; }
  const s = slides[cur];
  const data = s.kData;
  if (!data || !data.lines || !data.lines.length) { wrap.hidden = true; return; }
  const d = activeDeck();
  const t = d.el.currentTime || 0;
  let activeLine = -1;
  if (data.synced) {
    for (let i = 0; i < data.lines.length; i++) {
      if (t + 0.08 >= data.lines[i].time) activeLine = i;
      else break;
    }
  } else if (isFinite(d.el.duration) && d.el.duration > 0) {
    activeLine = Math.min(data.lines.length - 1, Math.floor((t / d.el.duration) * data.lines.length));
  }
  const item = activeLine >= 0 ? data.lines[activeLine] : null;
  if (!item || item.pause) {
    if (item && item.instrumental) {
      wrap.hidden = false;
      if (lineEl.textContent !== '• • •') lineEl.textContent = '• • •';
    } else {
      wrap.hidden = true;
    }
    return;
  }
  wrap.hidden = false;
  if (lineEl.textContent !== item.text) lineEl.textContent = item.text;
}

function drawTapeEq(playing) {
  if (!tapeEqCv) return;
  const rect = tapeEqCv.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(180, Math.round(rect.width * dpr));
  const h = Math.max(36, Math.round(rect.height * dpr));
  if (tapeEqCv.width !== w || tapeEqCv.height !== h) {
    tapeEqCv.width = w;
    tapeEqCv.height = h;
  }
  const ctx = tapeEqCv.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const BANDS = tapePeaks.length;
  const SEGS = 8;
  let hasLive = false;
  if (playing && analyser && freqData) {
    analyser.getByteFrequencyData(freqData);
    for (let i = 0; i < 24; i++) { if (freqData[i] > 4) { hasLive = true; break; } }
  }

  const colW = w / BANDS;
  const barW = Math.max(3 * dpr, colW * 0.68);
  const segGap = Math.max(1.5 * dpr, h * 0.045);
  const segH = (h - segGap * (SEGS - 1)) / SEGS;

  for (let i = 0; i < BANDS; i++) {
    const norm = i / (BANDS - 1);
    const env = 0.55 + 0.45 * Math.sin(norm * Math.PI);
    let level = 0.1;
    if (playing) {
      if (hasLive) {
        const bin = Math.min(freqData.length - 1, Math.floor(1 + norm * 28));
        level = Math.max(0.14, Math.pow((freqData[bin] || 0) / 255, 0.85) * env);
      } else {
        level = (0.28 + 0.62 * Math.abs(Math.sin(wavePhase * 1.45 + i * 0.52))) * env;
      }
    } else {
      level = 0.12 + 0.05 * Math.sin(wavePhase * 0.7 + i * 0.45);
    }

    if (level >= tapePeaks[i]) tapePeaks[i] = level;
    else tapePeaks[i] = Math.max(level, tapePeaks[i] - 0.016);

    const litCount = Math.round(level * SEGS);
    const peakIdx = Math.min(SEGS - 1, Math.floor(tapePeaks[i] * SEGS));
    const x = i * colW + (colW - barW) / 2;

    for (let s = 0; s < SEGS; s++) {
      const y = h - (s + 1) * segH - s * segGap;
      const isLit = s < litCount;
      const isPeak = playing && s === peakIdx && peakIdx >= litCount;
      let col = '#34d399';
      if (s >= 6) col = '#ff4d6d';
      else if (s >= 4) col = '#ffd166';

      if (isLit || isPeak) {
        ctx.fillStyle = col;
        ctx.globalAlpha = isPeak ? 0.95 : (playing ? 0.92 : 0.35);
      } else {
        ctx.fillStyle = 'rgba(139, 233, 255, 0.08)';
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, barW, segH, 1.5 * dpr);
      else ctx.rect(x, y, barW, segH);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

async function handleReact(idx, key, emoji, ev) {
  const t = tracks[idx];
  const r = await Store.sendReaction(t.id, key);
  updateTrackReacts(idx, r.mine, r.counts);
  if (r.mine === key && ev) burst(emoji, ev.clientX, ev.clientY);
}

/* ===== Живой визуализатор звуковой волны (NewYearGram) ===== */
let wavePhase = 0;
function startWaveLoop() {
  const BARS = 34;
  function draw() {
    if (!document.hidden && currentSkin === 'gram' && slides.length) {
      wavePhase += 0.055;
      const playing = isActivePlaying();
      const targetIdx = cur >= 0 ? cur : visibleIdx;
      updateKaraokeFrame(targetIdx);
      if (visibleIdx !== targetIdx) updateKaraokeFrame(visibleIdx);
      const s = slides[targetIdx];
      if (s && s.waveCv) {
        const cv = s.waveCv;
        const rect = cv.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(120, Math.round(rect.width * dpr));
        const h = Math.max(36, Math.round(rect.height * dpr));
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, w, h);

        let hasLiveData = false;
        if (playing && analyser && freqData) {
          analyser.getByteFrequencyData(freqData);
          for (let i = 0; i < 20; i++) { if (freqData[i] > 4) { hasLiveData = true; break; } }
        }

        const gap = w / BARS;
        const barW = Math.max(2 * dpr, gap * 0.54);
        const cy = h / 2;
        const grad = ctx.createLinearGradient(0, 0, w, 0);
        grad.addColorStop(0, s.accent);
        grad.addColorStop(0.5, '#fff4cc');
        grad.addColorStop(1, s.accent2);
        ctx.fillStyle = grad;

        for (let i = 0; i < BARS; i++) {
          const norm = i / (BARS - 1);
          const env = Math.sin(norm * Math.PI);
          let amp = 0.14;
          if (playing) {
            if (hasLiveData) {
              const bin = Math.floor(Math.abs(norm - 0.5) * 2 * 26) + 1;
              const raw = (freqData[bin] || 0) / 255;
              amp = Math.max(0.16, Math.pow(raw, 0.85) * (0.55 + env * 0.45));
            } else {
              amp = (0.24 + 0.48 * Math.abs(Math.sin(wavePhase * 1.4 + i * 0.45))) * (0.4 + env * 0.6);
            }
          } else {
            amp = (0.12 + 0.1 * Math.sin(wavePhase * 0.6 + i * 0.38)) * (0.45 + env * 0.55);
          }
          const bh = Math.max(4 * dpr, amp * (h * 0.9));
          const x = i * gap + (gap - barW) / 2;
          const y = cy - bh / 2;
          const r = barW / 2;
          ctx.globalAlpha = playing ? (0.45 + amp * 0.55) : 0.38;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(x, y, barW, bh, r) : ctx.rect(x, y, barW, bh);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    } else if (!document.hidden && currentSkin === 'tape') {
      wavePhase += 0.06;
      const playing = isActivePlaying();
      drawTapeEq(playing);
      updateTapeKaraoke();
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

/* ===== Извлечение гармоничной палитры из обложки трека ===== */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return [h, s * 100, l * 100];
}

function extractCoverPalette(img) {
  try {
    const cv = document.createElement('canvas');
    cv.width = 24; cv.height = 24;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;

    // 12 секторов цветового круга + нейтральный
    const buckets = Array.from({ length: 12 }, () => ({ w: 0, hSin: 0, hCos: 0, s: 0, l: 0 }));
    let sumR = 0, sumG = 0, sumB = 0, cnt = 0;

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 140) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      sumR += r; sumG += g; sumB += b; cnt++;
      const [h, s, l] = rgbToHsl(r, g, b);
      if (l < 7 || l > 94) continue;
      const bi = Math.floor(((h % 360) + 360) % 360 / 30) % 12;
      const weight = 0.25 + (s / 100) * 1.9 * (1 - Math.abs(l - 50) / 55);
      const rad = h * Math.PI / 180;
      const bk = buckets[bi];
      bk.w += weight;
      bk.hSin += Math.sin(rad) * weight;
      bk.hCos += Math.cos(rad) * weight;
      bk.s += s * weight;
      bk.l += l * weight;
    }

    const sorted = buckets
      .map((bk, idx) => ({
        idx, w: bk.w,
        h: bk.w > 0 ? ((Math.atan2(bk.hSin, bk.hCos) * 180 / Math.PI) + 360) % 360 : 0,
        s: bk.w > 0 ? bk.s / bk.w : 0
      }))
      .filter(x => x.w > 0.5)
      .sort((a, b) => b.w - a.w);

    let h1, s1, h2, s2;
    if (sorted.length) {
      h1 = sorted[0].h;
      s1 = Math.max(26, Math.min(72, sorted[0].s));
      const second = sorted.find(x => {
        const diff = Math.abs(x.h - h1);
        return Math.min(diff, 360 - diff) >= 28;
      }) || sorted[1] || sorted[0];
      h2 = second.h;
      s2 = Math.max(24, Math.min(68, second.s));
    } else if (cnt > 0) {
      const [h, s] = rgbToHsl(sumR / cnt, sumG / cnt, sumB / cnt);
      h1 = h; s1 = Math.max(22, Math.min(55, s));
      h2 = (h + 32) % 360; s2 = s1;
    } else {
      return null;
    }

    const topGlow = `hsl(${h1.toFixed(0)} ${Math.min(78, s1 + 8).toFixed(0)}% 28%)`;
    const midTone = `hsl(${h2.toFixed(0)} ${Math.max(24, s2 * 0.85).toFixed(0)}% 14%)`;
    const deepTone = `hsl(${((h1 + h2) / 2).toFixed(0)} ${Math.max(20, s1 * 0.65).toFixed(0)}% 7%)`;
    return {
      bg: `radial-gradient(120% 72% at 50% 24%, ${topGlow} 0%, ${midTone} 52%, ${deepTone} 100%)`,
      accent: `hsl(${h1.toFixed(0)} ${Math.max(58, Math.min(90, s1 + 22)).toFixed(0)}% 72%)`,
      accent2: `hsl(${h2.toFixed(0)} ${Math.max(55, Math.min(88, s2 + 20)).toFixed(0)}% 68%)`,
      glow: `hsla(${h1.toFixed(0)} ${Math.max(60, Math.min(92, s1 + 20)).toFixed(0)}% 58% / 0.42)`
    };
  } catch (e) {
    return null;
  }
}

/* ===== Построение слайда NewYearGram ===== */
function buildSlide(t, i, total, counts, mine) {
  const scene = window.AudioGramArt.getScene(t, i);
  const sec = document.createElement('section');
  sec.className = 'slide';
  sec.dataset.idx = i;

  const card = document.createElement('article');
  card.className = 'gram-card';
  card.style.background = scene.bg;
  card.innerHTML = `
    ${t.cover ? '<div class="cover-ambient" aria-hidden="true"></div>' : ''}
    <div class="art-stage">${t.cover ? '<div class="art-cover-frame"><img class="art-cover-img" alt=""></div>' : scene.svg}</div>
    <div class="card-scrim"></div>
    <div class="karaoke-stage" hidden><div class="karaoke-list"></div></div>
    <div class="card-top">
      <span class="track-chip"><span class="live-dot"></span><span class="st-lbl">Нажми · Слушать</span></span>
      <span class="track-num">${pad2(i + 1)} / ${pad2(total)}</span>
    </div>
    <div class="tap-badge" aria-hidden="true">
      <svg class="ic-play" viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M7.5 5.6a1.3 1.3 0 0 1 1.98-1.1l10.2 6.4a1.3 1.3 0 0 1 0 2.2l-10.2 6.4a1.3 1.3 0 0 1-1.98-1.1V5.6z"/></svg>
      <svg class="ic-pause" viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><rect x="6" y="4.5" width="4.4" height="15" rx="2"/><rect x="13.6" y="4.5" width="4.4" height="15" rx="2"/></svg>
    </div>
    <div class="dbl-pop" aria-hidden="true">🔥</div>
    <div class="rail"></div>
    <div class="card-bottom">
      <div class="wave-wrap"><canvas class="wave-cv"></canvas></div>
      <div class="track-meta">
        <div class="track-title"></div>
        <div class="track-artist"></div>
      </div>
      <div class="scrub-row">
        <span class="t-lbl t-cur">0:00</span>
        <input type="range" class="scrub" min="0" max="1000" value="0" aria-label="Перемотка трека">
        <span class="t-lbl t-dur">0:00</span>
      </div>
      <div class="ctrl-row">
        <button class="c-btn c-prev" aria-label="Предыдущий трек">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="4.5" y="5" width="2.6" height="14" rx="1.3"/><path d="M19.5 6.4a1.2 1.2 0 0 0-1.85-1.01L8.9 11a1.2 1.2 0 0 0 0 2.02l8.75 5.6A1.2 1.2 0 0 0 19.5 17.6V6.4z"/></svg>
        </button>
        <button class="c-btn c-play" aria-label="Воспроизвести или пауза">
          <svg class="ic-play" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M7.5 5.6a1.3 1.3 0 0 1 1.98-1.1l10.2 6.4a1.3 1.3 0 0 1 0 2.2l-10.2 6.4a1.3 1.3 0 0 1-1.98-1.1V5.6z"/></svg>
          <svg class="ic-pause" viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4.5" width="4.4" height="15" rx="2"/><rect x="13.6" y="4.5" width="4.4" height="15" rx="2"/></svg>
        </button>
        <button class="c-btn c-next" aria-label="Следующий трек">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="16.9" y="5" width="2.6" height="14" rx="1.3"/><path d="M4.5 6.4a1.2 1.2 0 0 1 1.85-1.01L15.1 11a1.2 1.2 0 0 1 0 2.02l-8.75 5.6A1.2 1.2 0 0 1 4.5 17.6V6.4z"/></svg>
        </button>
      </div>
    </div>
    ${i === 0 ? '<div class="swipe-hint" id="swipeHint">↑ Свайп вверх — следующий трек</div>' : ''}
  `;

  const titleEl = card.querySelector('.track-title');
  const artistEl = card.querySelector('.track-artist');
  titleEl.textContent = t.title;
  artistEl.textContent = t.artist;

  const rail = card.querySelector('.rail');
  const reactBtns = [];
  REACTS.forEach(([k, e]) => {
    const b = document.createElement('button');
    b.className = 'rail-btn' + (mine[t.id] === k ? ' on' : '');
    b.dataset.k = k;
    b.setAttribute('aria-label', `Реакция ${e}`);
    b.innerHTML = `<span class="rail-circle">${e}</span><span class="rail-cnt">${(counts[t.id] || {})[k] || 0}</span>`;
    b.onclick = ev => handleReact(i, k, e, ev);
    rail.appendChild(b);
    reactBtns.push(b);
  });

  const hasLrc = Boolean(t.lyrics);
  const kBtn = document.createElement('button');
  kBtn.className = 'rail-btn mini k-toggle ' + (hasLrc ? 'k-has' : 'k-none') + (hasLrc && karaokeEnabled ? ' on' : '');
  kBtn.setAttribute('aria-label', hasLrc ? 'Текст караоке' : 'Нет текста караоке');
  kBtn.setAttribute('aria-pressed', String(hasLrc && karaokeEnabled));
  kBtn.title = hasLrc ? 'Караоке-текст' : 'Нет текста караоке';
  kBtn.innerHTML = `<span class="rail-circle"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg></span>`;
  kBtn.onclick = () => { if (tracks[i] && tracks[i].lyrics) toggleKaraoke(); };
  rail.appendChild(kBtn);

  const shufBtn = document.createElement('button');
  shufBtn.className = 'rail-btn mini';
  shufBtn.setAttribute('aria-label', 'Случайный трек');
  shufBtn.innerHTML = `<span class="rail-circle"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg></span>`;
  shufBtn.onclick = shuffleTrack;
  rail.appendChild(shufBtn);

  const repBtn = document.createElement('button');
  repBtn.className = 'rail-btn mini';
  repBtn.setAttribute('aria-label', 'Повтор трека');
  repBtn.innerHTML = `<span class="rail-circle" style="position:relative"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg><span class="rep-badge">1</span></span>`;
  repBtn.onclick = toggleRepeat;
  rail.appendChild(repBtn);

  const artStage = card.querySelector('.art-stage');
  const kStage = card.querySelector('.karaoke-stage');
  const kList = card.querySelector('.karaoke-list');
  const tapBadge = card.querySelector('.tap-badge');
  const dblPop = card.querySelector('.dbl-pop');
  let lastTap = 0, tapTimer = null;

  const flashBadge = () => {
    tapBadge.classList.remove('flash');
    void tapBadge.offsetWidth;
    tapBadge.classList.add('flash');
    setTimeout(() => tapBadge.classList.remove('flash'), 420);
  };

  const handleStageTap = () => {
    const now = Date.now();
    if (now - lastTap < 240) {
      clearTimeout(tapTimer);
      lastTap = 0;
      dblPop.classList.remove('go');
      void dblPop.offsetWidth;
      dblPop.classList.add('go');
      if (Store.mine()[t.id] !== 'fire') handleReact(i, 'fire', '🔥');
    } else {
      lastTap = now;
      tapTimer = setTimeout(() => {
        lastTap = 0;
        if (i !== cur) play(i);
        else toggle();
        flashBadge();
      }, 210);
    }
  };

  artStage.addEventListener('click', handleStageTap);
  kStage.addEventListener('click', ev => {
    if (ev.target && ev.target.closest('.k-line')) return;
    handleStageTap();
  });

  const scrub = card.querySelector('.scrub');
  const tCur = card.querySelector('.t-cur');
  const tDur = card.querySelector('.t-dur');
  scrub.addEventListener('input', () => {
    seeking = true;
    const v = Number(scrub.value) || 0;
    scrub.style.setProperty('--p', (v / 10).toFixed(2) + '%');
    if (i === cur && activeDeck().el.duration) tCur.textContent = fmt(v / 1000 * activeDeck().el.duration);
  });
  scrub.addEventListener('change', () => {
    if (i === cur && activeDeck().el.duration) activeDeck().el.currentTime = (Number(scrub.value) || 0) / 1000 * activeDeck().el.duration;
    else if (i !== cur) play(i);
    seeking = false;
  });

  card.querySelector('.c-prev').onclick = prevTrack;
  card.querySelector('.c-next').onclick = nextTrack;
  card.querySelector('.c-play').onclick = () => (i === cur ? toggle() : play(i));

  sec.appendChild(card);
  feedEl.appendChild(sec);

  const slideObj = {
    el: sec, titleEl, artistEl,
    statusText: card.querySelector('.st-lbl'),
    waveCv: card.querySelector('.wave-cv'),
    scrub, tCur, tDur, reactBtns, repBtn,
    kStage, kList, kBtn, kLoaded: false, kData: null, kEls: null, kLastLine: -2,
    accent: scene.accent, accent2: scene.accent2
  };

  if (t.cover) {
    const ambient = card.querySelector('.cover-ambient');
    const coverImg = card.querySelector('.art-cover-img');
    if (ambient) ambient.style.backgroundImage = `url("${t.cover.replace(/"/g, '\\"')}")`;
    if (coverImg) {
      coverImg.alt = t.title || '';
      coverImg.decoding = 'async';
      coverImg.onload = () => {
        const pal = extractCoverPalette(coverImg);
        if (pal) {
          card.style.background = pal.bg;
          card.style.setProperty('--cover-glow', pal.glow);
          slideObj.accent = pal.accent;
          slideObj.accent2 = pal.accent2;
        }
      };
      coverImg.onerror = () => {
        if (ambient) ambient.remove();
        artStage.innerHTML = scene.svg;
      };
      coverImg.src = t.cover;
    }
  }

  return slideObj;
}

function openSheet() {
  if (sheetEl.hidden) Nav.pushAction('sheet');
  sheetBackdrop.hidden = false;
  sheetEl.hidden = false;
}
function closeSheet() { sheetBackdrop.hidden = true; sheetEl.hidden = true; }

/* ===== Гирлянды и постоянный снег ===== */
function buildClassicLights() {
  const ul = $('lightsClassic');
  if (!ul) return;
  const colors = ['#ffd166', '#ff4d6d', '#34d399', '#7ce8ff', '#ffad42'];
  ul.innerHTML = '';
  const n = Math.max(10, Math.min(34, Math.floor(window.innerWidth / 34)));
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li');
    const u = (i + 0.5) / n;
    const drop = 10 + Math.abs(Math.sin(u * Math.PI * 4)) * 15;
    li.style.color = colors[i % colors.length];
    li.style.setProperty('--drop', drop.toFixed(1) + 'px');
    li.style.setProperty('--dly', ((i % 6) * 0.35).toFixed(2) + 's');
    li.style.setProperty('--spd', (1.9 + (i % 4) * 0.35).toFixed(2) + 's');
    ul.appendChild(li);
  }
}

function buildGramLights() {
  const ul = $('lightsGram');
  if (!ul) return;
  const colors = ['#ffd166', '#ff4d6d', '#34d399', '#7ce8ff', '#ffad42'];
  ul.innerHTML = '';
  const w = ($('app') && $('app').clientWidth) || window.innerWidth;
  const n = Math.max(11, Math.min(20, Math.floor(w / 26)));
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li');
    li.style.color = colors[i % colors.length];
    li.style.setProperty('--dly', ((i % 5) * 0.35).toFixed(2) + 's');
    li.style.setProperty('--spd', (1.9 + (i % 4) * 0.35).toFixed(2) + 's');
    ul.appendChild(li);
  }
}

function initSnowAlways() {
  const cv = $('snow'), ctx = cv.getContext('2d');
  let flakes = [], raf;
  const resize = () => { cv.width = innerWidth; cv.height = innerHeight; };
  resize();
  addEventListener('resize', resize);
  const N = innerWidth < 520 ? 44 : 88;
  for (let i = 0; i < N; i++) {
    const gold = i % 9 === 0;
    flakes.push({
      x: Math.random() * cv.width,
      y: Math.random() * cv.height,
      r: gold ? Math.random() * 1.7 + 0.8 : Math.random() * 2.2 + 0.6,
      v: Math.random() * 0.78 + 0.28,
      d: Math.random() * Math.PI * 2,
      a: gold ? 0.52 : Math.random() * 0.5 + 0.22,
      gold
    });
  }
  function frame() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const f of flakes) {
      f.y += f.v; f.d += 0.012; f.x += Math.sin(f.d) * 0.42;
      if (f.y > cv.height + 6) { f.y = -6; f.x = Math.random() * cv.width; }
      ctx.beginPath();
      ctx.fillStyle = f.gold ? `rgba(255,220,135,${f.a})` : `rgba(235,246,255,${f.a})`;
      ctx.arc(f.x, f.y, f.r, 0, 6.283);
      ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else { cancelAnimationFrame(raf); frame(); }
  });
  frame();
}

/* ===== Инициализация ===== */
async function init() {
  const initIsGram = currentSkin === 'gram';
  const initIsClassic = currentSkin === 'classic';
  const initIsTape = currentSkin === 'tape';
  document.documentElement.classList.toggle('skin-gram', initIsGram);
  document.documentElement.classList.toggle('skin-tape', initIsTape);
  document.body.classList.toggle('skin-classic', initIsClassic);
  document.body.classList.toggle('skin-gram', initIsGram);
  document.body.classList.toggle('skin-tape', initIsTape);
  $('viewClassic').hidden = !initIsClassic;
  $('viewGram').hidden = !initIsGram;
  if ($('viewTape')) $('viewTape').hidden = !initIsTape;
  updateSkinBtnHints();
  if (initIsGram) buildGramLights();
  else if (initIsClassic) buildClassicLights();
  initSnowAlways();
  addEventListener('resize', () => {
    if (currentSkin === 'classic') buildClassicLights();
    else if (currentSkin === 'gram') { buildGramLights(); refreshMarquees(); }
  });

  // Кнопки-снежинки циклично переключают 3 скина
  $('skinBtnClassic').onclick = cycleSkin;
  $('skinBtnGram').onclick = cycleSkin;
  if ($('skinBtnTape')) $('skinBtnTape').onclick = cycleSkin;

  // Кнопки классического плеера
  $('play').onclick = () => cur < 0 ? play(0) : toggle();
  $('next').onclick = nextTrack;
  $('prev').onclick = prevTrack;
  $('shuffle').onclick = shuffleTrack;
  $('repeat').onclick = toggleRepeat;

  // Кнопки Ретро-кассетника
  if ($('playTape')) $('playTape').onclick = () => cur < 0 ? play(0) : toggle();
  if ($('nextTape')) $('nextTape').onclick = nextTrack;
  if ($('prevTape')) $('prevTape').onclick = prevTrack;
  if ($('shuffleTape')) $('shuffleTape').onclick = shuffleTrack;
  if ($('repeatTape')) $('repeatTape').onclick = toggleRepeat;
  if (cassetteBodyEl) {
    cassetteBodyEl.onclick = () => cur < 0 ? play(0) : toggle();
    cassetteBodyEl.onkeydown = ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); cur < 0 ? play(0) : toggle(); }
    };
  }

  seekClassic.addEventListener('input', () => {
    seeking = true;
    const v = Number(seekClassic.value) || 0;
    seekClassic.style.setProperty('--p', (v / 10).toFixed(2) + '%');
    if (cur >= 0 && activeDeck().el.duration) $('tCur').textContent = fmt(v / 1000 * activeDeck().el.duration);
  });
  seekClassic.addEventListener('change', () => {
    if (cur >= 0 && activeDeck().el.duration) activeDeck().el.currentTime = (Number(seekClassic.value) || 0) / 1000 * activeDeck().el.duration;
    seeking = false;
  });

  if (seekTape) {
    seekTape.addEventListener('input', () => {
      seeking = true;
      const v = Number(seekTape.value) || 0;
      seekTape.style.setProperty('--p', (v / 10).toFixed(2) + '%');
      if (tapeWindowLayerEl) tapeWindowLayerEl.style.setProperty('--tape-p', (v / 1000).toFixed(3));
      if (cur >= 0 && activeDeck().el.duration && $('tCurTape')) $('tCurTape').textContent = fmt(v / 1000 * activeDeck().el.duration);
    });
    seekTape.addEventListener('change', () => {
      if (cur >= 0 && activeDeck().el.duration) activeDeck().el.currentTime = (Number(seekTape.value) || 0) / 1000 * activeDeck().el.duration;
      seeking = false;
    });
  }

  // Плейлист-шторка NewYearGram
  $('listBtn').onclick = openSheet;
  $('sheetClose').onclick = closeSheet;
  sheetBackdrop.onclick = closeSheet;

  let remoteSkins = null;
  try {
    const [tracksResp, skinsResp] = await Promise.all([
      fetch('tracks.json'),
      fetch('skins.json', { cache: 'no-cache' }).catch(() => null)
    ]);
    tracks = await tracksResp.json();
    if (skinsResp && skinsResp.ok) {
      remoteSkins = await skinsResp.json().catch(() => null);
    }
  } catch (e) {
    $('err').hidden = false;
    $('err').textContent = 'Не удалось загрузить tracks.json';
    return;
  }

  if (remoteSkins && typeof remoteSkins === 'object') {
    try { localStorage.setItem('ny_skins_cache', JSON.stringify(remoteSkins)); } catch (_) {}
    const configured = remoteSkins[ENTRY_KEY];
    if (SKIN_ORDER.includes(configured)) {
      DEFAULT_SKIN = configured;
      if (!userSwitchedSkin && currentSkin !== DEFAULT_SKIN) {
        currentSkin = DEFAULT_SKIN;
        const isG = currentSkin === 'gram', isC = currentSkin === 'classic', isT = currentSkin === 'tape';
        document.documentElement.classList.toggle('skin-gram', isG);
        document.documentElement.classList.toggle('skin-tape', isT);
        document.body.classList.toggle('skin-classic', isC);
        document.body.classList.toggle('skin-gram', isG);
        document.body.classList.toggle('skin-tape', isT);
        $('viewClassic').hidden = !isC;
        $('viewGram').hidden = !isG;
        if ($('viewTape')) $('viewTape').hidden = !isT;
        updateSkinBtnHints();
        if (isG) buildGramLights();
        else if (isC) buildClassicLights();
      }
    }
  }

  const classLabel = activeClass ? (window.PLAYLIST_LABEL || CLASS_NAMES[activeClass]) : '';

  if (activeClass) {
    tracks = tracks.filter(t => !Array.isArray(t.classes) || t.classes.includes(activeClass));
    document.querySelectorAll('.festive-badge').forEach(badgeEl => {
      badgeEl.innerHTML = `<span class="spark">✦</span> ${classLabel}`;
    });
    document.title = DEFAULT_SKIN === 'classic'
      ? `Новогодний вайб 🎄 — ${classLabel}`
      : `Новогодний вайб 🎄 — ${classLabel} · NewYearGram`;
  }

  const n = tracks.length, m10 = n % 10, m100 = n % 100;
  const word = (m10 === 1 && m100 !== 11) ? 'трек' : (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) ? 'трека' : 'треков';
  const tapeWord = (m10 === 1 && m100 !== 11) ? 'кассета' : (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) ? 'кассеты' : 'кассет';
  const countStr = `${n} ${word}`;
  $('trackCountClassic').textContent = countStr;
  $('trackCountGram').textContent = classLabel ? `${classLabel} · ${countStr}` : countStr;
  if ($('trackCountTape')) $('trackCountTape').textContent = `${n} ${tapeWord}`;

  if (!tracks.length) {
    setSkin('classic');
    $('err').hidden = false;
    $('err').textContent = classLabel
      ? `В плейлисте «${classLabel}» пока нет выбранных треков`
      : 'Плейлист пока пуст';
    return;
  }

  const counts = await Store.loadCounts(), mine = Store.mine();
  const usedEmojis = tracks.map(x => x.emoji).filter(Boolean);

  tracks.forEach((t, i) => {
    if (!t.emoji || !String(t.emoji).trim()) {
      t.emoji = window.SmartEmoji ? window.SmartEmoji.pick(t.title, t.artist, usedEmojis) : '🎄';
      usedEmojis.push(t.emoji);
    }

    // 1. Классическая карточка
    const li = document.createElement('li');
    li.className = 'card';
    li.id = 'c' + i;
    const row = document.createElement('button');
    row.className = 'row';
    row.innerHTML = `<span class="cover"></span><span class="meta"><div class="title"></div><div class="artist"></div></span><span class="eq"><i></i><i></i><i></i></span>`;
    renderBadgeInto(row.querySelector('.cover'), t);
    row.querySelector('.title').textContent = t.title;
    row.querySelector('.artist').textContent = t.artist;
    row.onclick = () => play(i);
    const rs = document.createElement('div');
    rs.className = 'reacts';
    REACTS.forEach(([k, e]) => {
      const b = document.createElement('button');
      b.className = 'react' + (mine[t.id] === k ? ' on' : '');
      b.dataset.k = k;
      b.textContent = `${e} ${(counts[t.id] || {})[k] || 0}`;
      b.onclick = ev => handleReact(i, k, e, ev);
      rs.appendChild(b);
    });
    li.append(row, rs);
    listEl.appendChild(li);
    classicCards.push(li);

    // 2. Story ring (NewYearGram)
    const sb = document.createElement('button');
    sb.className = 'story' + (i === 0 ? ' current' : '');
    sb.innerHTML = `<span class="story-ring"><span class="story-avatar"></span></span><span class="story-label"></span>`;
    renderBadgeInto(sb.querySelector('.story-avatar'), t);
    sb.querySelector('.story-label').textContent = t.title.split(/\s+/)[0];
    sb.title = `${t.title} — ${t.artist}`;
    sb.onclick = () => goToTrack(i, true);
    storiesEl.appendChild(sb);
    storyBtns.push(sb);

    // 3. Слайд NewYearGram
    slides.push(buildSlide(t, i, tracks.length, counts, mine));

    // 4. Элемент шторки плейлиста
    const sli = document.createElement('li');
    const srow = document.createElement('button');
    srow.className = 'sheet-item' + (i === 0 ? ' active' : '');
    srow.innerHTML = `<span class="si-ico"></span><span class="si-meta"><div class="si-title"></div><div class="si-artist"></div></span><span class="si-num">${pad2(i + 1)}</span>`;
    renderBadgeInto(srow.querySelector('.si-ico'), t);
    srow.querySelector('.si-title').textContent = t.title;
    srow.querySelector('.si-artist').textContent = t.artist;
    srow.onclick = () => { closeSheet(); goToTrack(i, true); };
    sli.appendChild(srow);
    sheetListEl.appendChild(sli);
    sheetItems.push(srow);
  });

  // 5. Полка кассет и реакции Ретро-кассетника
  buildTapeShelf();
  const tapeReactsEl = $('tapeReacts');
  if (tapeReactsEl) {
    tapeReactsEl.innerHTML = '';
    tapeReactBtns = REACTS.map(([k, e]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tape-react';
      b.dataset.k = k;
      b.setAttribute('aria-label', `Реакция ${e}`);
      b.textContent = `${e} 0`;
      b.onclick = ev => handleReact(cur >= 0 ? cur : 0, k, e, ev);
      tapeReactsEl.appendChild(b);
      return b;
    });
  }
  if (tracks.length) updateTapeDeckMeta(0, false);

  // Отслеживание свайпов в NewYearGram
  const io = new IntersectionObserver(entries => {
    if (currentSkin !== 'gram') return;
    for (const ent of entries) {
      if (!ent.isIntersecting || ent.intersectionRatio < 0.6) continue;
      const idx = Number(ent.target.dataset.idx);
      if (idx === visibleIdx) continue;
      if (!programmaticScroll) Nav.recordTrack(visibleIdx, idx);
      visibleIdx = idx;
      if (!hasSwiped && idx > 0) {
        hasSwiped = true;
        const hint = $('swipeHint');
        if (hint) hint.remove();
      }
      highlightStory(idx);
      ensureSlideLyrics(idx);
      if (idx + 1 < tracks.length) ensureSlideLyrics(idx + 1);
      if (!programmaticScroll && userStarted && isActivePlaying() && idx !== cur) {
        play(idx);
      }
    }
  }, { root: feedEl, threshold: [0.65] });
  slides.forEach(s => io.observe(s.el));

  // Клавиатура на ПК
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && Nav.isExitOpen()) { Nav.closeExitModal(true); return; }
    if (ev.key === 'Escape' && !sheetEl.hidden) { closeSheet(); return; }
    if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'BUTTON')) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { ev.preventDefault(); nextTrack(); }
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { ev.preventDefault(); prevTrack(); }
    else if (ev.key === ' ') { ev.preventDefault(); cur < 0 ? play(currentSkin === 'gram' ? visibleIdx : 0) : toggle(); }
  });

  if (currentSkin === 'gram') {
    buildGramLights();
    ensureSlideLyrics(0);
    if (tracks.length > 1) ensureSlideLyrics(1);
    requestAnimationFrame(() => {
      refreshMarquees();
      syncKaraokeUI(0);
    });
  } else if (currentSkin === 'classic') {
    buildClassicLights();
  }

  startWaveLoop();
  startLiveCounts();
  Nav.init();
}

let busy = false;
async function refreshCounts(force = false) {
  if (busy || !window.API_URL || document.hidden || Store.pending.size > 0) return;
  if (!force && Date.now() - Store.lastLoadAt < 15000) return;
  busy = true;
  try {
    const counts = await Store.loadCounts(), mine = Store.mine();
    if (Store.pending.size === 0) {
      tracks.forEach((t, i) => updateTrackReacts(i, mine[t.id], counts[t.id]));
    }
  } finally { busy = false; }
}
function startLiveCounts() {
  if (!window.API_URL) return;
  setInterval(() => refreshCounts(true), 40000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshCounts(false);
  });
}

init();
})();
