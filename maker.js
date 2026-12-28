'use strict';
/* ================================================================
   PACK MAKER: turn any video into a pack.
   Lines are marked on a timeline; building makes a still + the original voice for each line,
   and a music track (the video's own sound, turned down while lines are spoken).
   ================================================================ */
const MK = { file: null, url: '', audio: null, peaks: null, pkScale: 1, pps: 100, chars: [], lines: [], sel: null, editing: null,
  title: '', duck: 0.15, view: 20, t0: 0, drag: null, snapAt: null, playUntil: null, loop: false, raf: 0, key: '', lastChar: '',
  undo: [], redo: [], capPushed: null, sound: null, subs: '', loadId: 0,
  cut: null, music: null, multi: new Set(), film: [] };
const TL_TOP = 26, FILM_H = 44, MIN_LINE = 0.2, MIN_VIEW = 2;    // ruler height (px), shortest line and closest zoom (seconds)
const mkV = () => $('#mkVid');
const mkDur = () => { const d = mkV().duration; return isFinite(d) ? d : 0; };
const fmtMs = t => `${Math.floor((t || 0) / 60)}:${((t || 0) % 60).toFixed(1).padStart(4, '0')}`;
const mkColor = name => COLORS[Math.max(0, MK.chars.indexOf(name)) % COLORS.length];
const mkSorted = () => [...MK.lines].sort((a, b) => a.start - b.start);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const cleanName = n => String(n || '').trim().replace(/["\\]/g, '').slice(0, 30);

/* ---- saving + undo ---- */
const mkData = () => ({ chars: MK.chars, lines: MK.lines.map(({ id, char, start, end, caption }) => ({ id, char, start, end, caption })), cut: MK.cut });
function mkSave() { store.set(MK.key, JSON.stringify({ ...mkData(), title: MK.title, duck: MK.duck })); }
function mkPush(snap = JSON.stringify(mkData())) {      // call right before a change, so it can be undone
  MK.undo.push(snap); if (MK.undo.length > 100) MK.undo.shift();
  MK.redo = [];
}
function mkUndo(from = MK.undo, to = MK.redo) {
  if (!from.length) return;
  to.push(JSON.stringify(mkData()));
  const d = JSON.parse(from.pop()), id = MK.editing?.id;
  Object.assign(MK, { chars: d.chars, lines: d.lines, cut: d.cut || null, multi: new Set(), editing: d.lines.find(l => l.id === id) || null, capPushed: null });
  MK.sel = MK.editing ? { start: MK.editing.start, end: MK.editing.end } : null;
  $('#mkCap').value = MK.editing?.caption || '';
  mkChanged();
}
const mkRedo = () => mkUndo(MK.redo, MK.undo);
function mkChanged() { mkSave(); mkRenderChars(); mkRenderLines(); mkRenderEditor(); }

/* ---- recent projects: the last few videos stay in this browser, so a refresh doesn't lose your work ---- */
const MK_KEEP = 4;
function mkDb(mode, fn) {
  return new Promise((res, rej) => {
    const o = indexedDB.open('dubbooth-maker', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('projects', { keyPath: 'key' });
    o.onerror = () => rej(o.error);
    o.onsuccess = () => {
      const db = o.result, tx = db.transaction('projects', mode), q = fn(tx.objectStore('projects'));
      tx.oncomplete = () => { db.close(); res(q?.result); };
      tx.onerror = tx.onabort = () => { db.close(); rej(tx.error); };
    };
  });
}
async function mkRemember() {
  try {
    await mkDb('readwrite', s => s.put({ key: MK.key, name: MK.title || MK.file.name, file: MK.file, music: MK.music && { name: MK.music.name, blob: MK.music.blob }, when: Date.now() }));
    const all = (await mkDb('readonly', s => s.getAll())).sort((a, b) => b.when - a.when);
    for (const p of all.slice(MK_KEEP)) await mkDb('readwrite', s => s.delete(p.key));
  } catch (e) { console.warn('project not stored (probably not enough space)', e); }
}
async function mkRenderRecent() {
  let all = [];
  try { all = (await mkDb('readonly', s => s.getAll())).sort((a, b) => b.when - a.when); } catch {}
  $('#mkRecent').hidden = !all.length;
  $('#mkRecentList').replaceChildren(...all.map(p => {
    let d = {}; try { d = JSON.parse(store.get(p.key) || '{}'); } catch {}
    return el('li', { onclick: () => mkLoad(p.file, { key: p.key, music: p.music }) }, el('span', { class: 'tx' }, el('b', {}, d.title || p.name)),
      el('span', { class: 'meta' }, `${d.lines?.length || 0} lines · ${(p.file.size / 1e6).toFixed(0)} MB`),
      el('button', { title: 'Remove from this list', onclick: async e => { e.stopPropagation(); await mkDb('readwrite', s => s.delete(p.key)).catch(() => {}); mkRenderRecent(); } }, '✕'));
  }));
}

/* ---- opening a video or a pack ---- */
function peaksOf(buf, pps) {                     // loudest point per 1/100 s, for drawing the timeline
  const n = Math.ceil(buf.duration * pps), out = new Float32Array(n), step = buf.sampleRate / pps;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) { let m = 0; for (let j = Math.floor(i * step), e = Math.min(d.length, Math.floor((i + 1) * step)); j < e; j += 4) m = Math.max(m, Math.abs(d[j])); out[i] = Math.max(out[i], m); }
  }
  return out;
}
async function mkOpenPack(f) {
  const msg = $('#mkLoadMsg'), packs = await readPackFiles([f], msg);
  if (packs.length) await mkFromPack(packs[0]).catch(e => { console.error(e); msg.textContent = ''; showCheck([{ name: f.name, state: 'bad', text: 'This pack won\'t open in the editor.', fix: e.message }]); });
}
// Open a finished pack in the editor. Its voices and music are separate files, so they're mixed back together to hear and see them.
async function mkFromPack(p) {
  if (!p.video) { $('#mkLoadMsg').textContent = ''; return showCheck([{ name: p.title, state: 'bad', text: 'This pack has no video, so it can\'t be edited here.', fix: 'You can still play it.' }]); }
  if (S.screen !== 'maker') go('maker');
  mkClose();
  $('#mkLoadMsg').textContent = 'Reading the pack…';
  const lines = [], refs = [];
  for (const l of p.lines) {
    const ref = await refBuf(l);
    for (const start of l.ts.filter(Number.isFinite)) {
      lines.push({ id: newId(), char: cleanName(l.chars[0]) || 'Someone', start, end: start + Math.max(MIN_LINE, ref?.duration || 2), caption: l.caption });
      if (ref) refs.push([start, ref]);
    }
  }
  const back = await backBuf(p);
  let sound = null;
  if (back) {
    const sr = 44100, len = Math.ceil(Math.max(back.duration, ...lines.map(l => l.end)) * sr);
    const mix = async withMusic => {
      const oc = new OfflineAudioContext(1, len, sr), add = (b, t) => { const s = oc.createBufferSource(); s.buffer = b; s.connect(oc.destination); s.start(t); };
      if (withMusic) add(back, 0);
      for (const [t, b] of refs) add(b, Math.max(0, t));
      return oc.startRendering();
    };
    sound = { backing: { name: p.backing.name, blob: await p.backing.get() }, voice: await mix(false), mix: await mix(true) };
  }
  const file = new File([await p.video.get()], p.video.name);
  await mkLoad(file, { key: 'dubbooth-maker:pack:' + p.fp, sound, data: { chars: [...new Set(lines.map(l => l.char))], lines, title: p.title } });
}
function mkClose() {
  mkV().pause(); $('#mkSound').pause();
  MK.file = null; MK.sound = null; MK.loadId++;
  renderMaker();
}
async function mkLoad(file, { key, data, sound = null, music = null } = {}) {
  const v = mkV(), msg = $('#mkLoadMsg'), my = ++MK.loadId, say = t => { if (my === MK.loadId) msg.textContent = t; };
  key ||= 'dubbooth-maker:' + file.name + ':' + file.size;
  const id = await identify(file), nope = (text, fix) => { say(''); showCheck([{ name: file.name, state: 'bad', text, fix }]); };
  if (id.kind !== 'video' && id.kind !== 'audio') return nope(`This is ${id.kind === 'bad' ? '' : 'a '}${id.label}${id.kind === 'bad' ? '' : ' file, not a video'}.`, id.fix || 'Pick a video or a sound file.');
  if (id.kind === 'video' && file.size > BIG) toast('This video is over 2 GB. It may be too big for the browser, especially if it needs converting.', 9000);
  say('Opening the video…');
  const ext = extOf(file.name), { hevc, sound: hasSound } = await sniffVideo(file);
  const plays = id.kind === 'video' && await playsHere(file);
  let safe = plays && /^(MP4|MOV|WebM)$/.test(id.label) && SAFE_EXT.includes(ext) && !hevc, audio = sound?.mix || null, subs = '';
  const readSound = async () => { try { return await decode(file); } catch { return null; } };
  if (safe && !audio) { say('Reading the sound…'); audio = await readSound(); if (!audio && hasSound) safe = false; }
  if (!safe && canConvert()) {                       // also when it plays here but wouldn't for friends (mkv, iPhone HEVC)
    $('#mkStop').hidden = false;
    try { ({ file, subs } = await convertVideo(file, say, { audioOnly: id.kind === 'audio' })); safe = true; if (!audio) { say('Reading the sound…'); audio = await readSound(); } }
    catch (e) {
      if (e.message === 'cancelled') return say('Cancelled.');
      console.warn(e);
      if (!plays) return nope(`This ${id.label} file won't work: ${e.message}.`, e.fix || (navigator.onLine ? 'Try again. If it keeps failing, save it as MP4 first.' : 'You\'re offline, and the converter has to be downloaded once.'));
      toast('Couldn\'t convert this video. It works here, but some friends may not see it.', 9000);
    } finally { $('#mkStop').hidden = true; }
  } else if (!plays) return nope('This browser can\'t play it.', 'Open the online version of this site, which can convert it, or save it as MP4 first.');
  if (my !== MK.loadId) return;
  if (!audio && !safe) audio = await readSound();
  if (!audio) toast('No readable sound in this video, so the pack won\'t have original voices or music.', 8000);

  if (MK.url) URL.revokeObjectURL(MK.url);
  const url = URL.createObjectURL(file);
  const ready = new Promise(res => { v.onloadedmetadata = () => res(true); v.onerror = () => res(false); setTimeout(() => res(v.readyState >= 1), 15000); });
  v.src = url; v.muted = !!sound;
  if (!(await ready)) return say('Something went wrong while opening the video. Try again.');
  if (my !== MK.loadId) return;
  const snd = $('#mkSound');                         // opened packs: the video is silent, the mixed sound plays next to it
  if (snd.src) URL.revokeObjectURL(snd.src);
  if (sound) snd.src = URL.createObjectURL(wavEncodeAll(sound.mix)); else snd.removeAttribute('src');
  let saved = null; try { saved = JSON.parse(store.get(key) || 'null'); } catch {}
  const from = saved?.lines?.length ? saved : data || saved;
  Object.assign(MK, { file, url, key, sound, subs, audio, peaks: audio ? peaksOf(audio, MK.pps) : null, pkScale: 1, sel: null, editing: null, playUntil: null, undo: [], redo: [], capPushed: null, t0: 0,
    chars: from?.chars || [], lines: from?.lines || [], cut: from?.cut || null, multi: new Set(), film: [], music: null, title: from?.title || file.name.replace(/\.[^.]+$/, '').slice(0, 60), duck: from?.duck ?? 0.15 });
  if (MK.peaks) { let m = 0; for (const x of MK.peaks) m = Math.max(m, x); MK.pkScale = m ? 1 / m : 1; }
  if (saved?.lines?.length) toast(`Picked up where you left off: ${saved.lines.length} line${saved.lines.length > 1 ? 's' : ''}.`);
  $('#mkCap').value = ''; $('#mkMsg').textContent = '';
  v.playbackRate = +$('#mkSpeed').value;
  say('');
  if (music) try { MK.music = { ...music, buf: await decode(music.blob) }; } catch (e) { console.warn(e); }
  mkSave(); renderMaker(); mkFilm(url, my);
  if (!sound) mkRemember();
}
function renderMaker() {
  $('#mkStart').hidden = !!MK.file; $('#mkWork').hidden = !MK.file; $('#mkOther').hidden = !MK.file;
  $('#mkBack').textContent = S.inGame ? '← Back to the game' : '← Back';
  if (!MK.file) { mkRenderRecent(); return; }
  $('#mkTitle').value = MK.title;
  $('#mkDuckBox').hidden = !!MK.sound || !!MK.music; mkRenderMusic();
  $('#mkDuck').value = Math.round(MK.duck * 100); $('#mkDuckTxt').textContent = Math.round(MK.duck * 100) + '%';
  $('#mkSubsIn').hidden = !MK.subs;
  mkRenderChars(); mkRenderLines(); mkRenderEditor(); mkLoop();
}
// Small pictures along the timeline, taken one by one with a second, hidden video.
async function mkFilm(url, my) {
  const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = url;
  await withTimeout(new Promise(r => { v.onloadeddata = r; v.onerror = r; }), 10000);
  const dur = mkDur(), n = clamp(Math.ceil(dur / 1.5), 8, 80), film = [];
  for (let i = 0; i < n && v.videoWidth && my === MK.loadId; i++) {
    const t = (i + 0.5) / n * dur;
    await withTimeout(new Promise(r => { v.onseeked = r; v.currentTime = t; }), 3000);
    const c = document.createElement('canvas'); c.height = FILM_H * 2; c.width = Math.round(c.height * v.videoWidth / v.videoHeight);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    film.push({ t, c }); if (my === MK.loadId) MK.film = film;
  }
  v.removeAttribute('src'); v.load();
}
function mkDrawFilm(g, W, x, t0, span) {
  const film = MK.film; if (!film.length) return;
  const w = FILM_H * film[0].c.width / film[0].c.height, step = w / W * span;
  for (let t = Math.floor(t0 / step) * step; t < t0 + span; t += step) {     // fixed to the video, so it slides when you scroll
    let best = film[0]; for (const f of film) if (Math.abs(f.t - t - step / 2) < Math.abs(best.t - t - step / 2)) best = f;
    if (t < mkDur()) g.drawImage(best.c, x(t), TL_TOP, w, FILM_H);
  }
}
{ // keep an opened pack's sound glued to the video
  const v = mkV(), a = $('#mkSound'), on = () => !!MK.sound;
  v.addEventListener('play', () => { if (on()) { a.currentTime = v.currentTime; a.playbackRate = v.playbackRate; a.play().catch(() => {}); } });
  v.addEventListener('pause', () => a.pause());
  v.addEventListener('seeked', () => { if (on()) a.currentTime = v.currentTime; });
  v.addEventListener('ratechange', () => { a.playbackRate = v.playbackRate; });
  v.addEventListener('timeupdate', () => { if (on() && !v.paused && Math.abs(a.currentTime - v.currentTime) > 0.15) a.currentTime = v.currentTime; });
}

/* ---- timeline: view + drawing ---- */
function mkView() {                               // which part of the video the timeline shows
  const dur = mkDur(), span = MK.view && MK.view < dur ? MK.view : dur || 1;
  MK.t0 = clamp(MK.t0, 0, Math.max(0, dur - span));
  return { t0: MK.t0, span, dur };
}
function mkZoom(factor, at = mkV().currentTime) {   // keeps the moment `at` under the same spot
  const { t0, span, dur } = mkView(), next = clamp(span * factor, Math.min(MIN_VIEW, dur), dur), k = clamp((at - t0) / span, 0, 1);
  MK.view = next; MK.t0 = at - k * next;
}
function mkReveal(t) { const { t0, span } = mkView(); if (t < t0 || t > t0 + span * 0.95) MK.t0 = t - span * 0.2; }
function mkSeek(t) { mkV().currentTime = clamp(t, 0, mkDur()); mkReveal(t); }
function mkLanes() {                              // lines that overlap get their own row
  const ends = [], lane = new Map();
  for (const l of mkSorted()) { let i = ends.findIndex(e => e <= l.start + 0.001); if (i < 0) i = ends.length; ends[i] = l.end; lane.set(l, i); }
  return { lane, n: Math.max(1, ends.length) };
}
function sizeCanvas(cv) {
  const k = Math.min(2, devicePixelRatio || 1), w = Math.round(cv.clientWidth * k), h = Math.round(cv.clientHeight * k);
  if (w && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d'); g.setTransform(k, 0, 0, k, 0, 0);
  return { g, W: cv.clientWidth, H: cv.clientHeight };
}
function mkDraw() {
  const { g, W, H } = sizeCanvas($('#mkTl')), { t0, span } = mkView(), x = t => (t - t0) / span * W;
  g.fillStyle = '#071b21'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#0d2f38'; g.fillRect(0, 0, W, TL_TOP);
  const step = [0.5, 1, 2, 5, 10, 30, 60, 300, 900].find(s => s / span * W > 60) || 1800;
  g.font = '11px Figtree, sans-serif'; g.textBaseline = 'top';
  for (let s = Math.ceil(t0 / step) * step; s <= t0 + span; s += step) { g.fillStyle = '#1c4b58'; g.fillRect(Math.round(x(s)), 0, 1, H); g.fillStyle = '#a5c9ce'; g.fillText(step < 1 ? fmtMs(s) : fmt(s), x(s) + 4, 7); }
  const TOP = TL_TOP + FILM_H;
  mkDrawFilm(g, W, x, t0, span);
  if (MK.peaks) {                                  // the sound, so you can see where people talk
    const mid = (H + TOP) / 2, amp = (H - TOP - 6) / 2;
    g.fillStyle = '#ffd23f'; g.globalAlpha = 0.5;
    for (let px = 0; px < W; px++) {
      const a = Math.floor((t0 + px / W * span) * MK.pps), b = Math.max(a + 1, Math.floor((t0 + (px + 1) / W * span) * MK.pps));
      let m = 0; for (let i = a; i < b && i < MK.peaks.length; i++) m = Math.max(m, MK.peaks[i]);
      const h = Math.max(0.5, m * MK.pkScale * amp); g.fillRect(px, mid - h, 1, 2 * h);
    }
    g.globalAlpha = 1;
  }
  const { lane, n } = mkLanes(), lh = (H - TOP) / n;
  for (const l of MK.lines) {                      // marked lines, coloured by character
    const a = x(l.start), w = Math.max(3, x(l.end) - a), y = TOP + lane.get(l) * lh, on = MK.editing === l || MK.multi.has(l.id);
    if (a > W || a + w < 0) continue;
    g.fillStyle = mkColor(l.char); g.globalAlpha = on ? 0.5 : 0.22; g.fillRect(a, y, w, lh - 1); g.globalAlpha = 1;
    g.fillRect(a, y, w, 3); g.fillRect(a, y, on ? 3 : 1, lh - 1); g.fillRect(a + w - (on ? 3 : 1), y, on ? 3 : 1, lh - 1);
    if (w > 24) { g.save(); g.beginPath(); g.rect(a, y, w - 4, lh); g.clip(); g.fillStyle = '#fff'; g.fillText(l.char, a + 6, y + 7); if (lh > 34) { g.globalAlpha = 0.75; g.fillText(l.caption, a + 6, y + 21); } g.restore(); }
  }
  if (MK.sel && !MK.editing) { const a = x(MK.sel.start), b = x(MK.sel.end); g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(a, TL_TOP, b - a, H); g.fillStyle = '#ffffff'; g.fillRect(a - 1, TL_TOP, 3, H); g.fillRect(b - 1, TL_TOP, 3, H); }
  if (MK.cut) {                                    // the parts that won't be in the pack
    g.fillStyle = 'rgba(4,16,20,.82)'; const a = clamp(x(MK.cut.a), 0, W), b = clamp(x(MK.cut.b), 0, W);
    g.fillRect(0, TL_TOP, a, H); g.fillRect(b, TL_TOP, W - b, H); g.fillStyle = '#fff'; g.fillRect(a - 1, TL_TOP, 2, H); g.fillRect(b - 1, TL_TOP, 2, H);
  }
  if (MK.snapAt != null) { g.fillStyle = '#6fe8ae'; g.fillRect(x(MK.snapAt), 0, 1, H); }
  const px = x(mkV().currentTime); g.fillStyle = '#ff6a55'; g.fillRect(px - 1, 0, 2, H);
  g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px, 9); g.fill();
  mkDrawMini(t0, span);
}
function mkDrawMini(t0, span) {                    // the whole video in one strip, with the visible part framed
  const { g, W, H } = sizeCanvas($('#mkMini')), d = mkDur() || 1, x = t => t / d * W;
  g.fillStyle = '#071b21'; g.fillRect(0, 0, W, H);
  for (const l of MK.lines) { g.fillStyle = mkColor(l.char); g.fillRect(x(l.start), 5, Math.max(1, x(l.end) - x(l.start)), H - 10); }
  g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(x(t0), 0, x(span), H);
  g.strokeStyle = '#a5c9ce'; g.lineWidth = 1; g.strokeRect(x(t0) + 0.5, 0.5, Math.max(2, x(span) - 1), H - 1);
  g.fillStyle = '#ff6a55'; g.fillRect(x(mkV().currentTime) - 1, 0, 2, H);
}
function mkLoop() {
  cancelAnimationFrame(MK.raf);
  const tick = () => {
    if (S.screen !== 'maker' || !MK.file) return;
    const v = mkV(), t = v.currentTime;
    if (MK.playUntil != null && t >= MK.playUntil && !mkBusy) {
      if (MK.loop && MK.sel) { v.currentTime = MK.sel.start; MK.playUntil = MK.sel.end; }
      else { v.pause(); MK.playUntil = null; }
    }
    if (!v.paused && !MK.drag) mkReveal(t);
    $('#mkTime').textContent = `${fmtMs(t)} / ${fmtMs(mkDur())}`;
    $('#mkPlay').firstChild.textContent = v.paused ? '▶ Play' : '❚❚ Pause';
    const cap = MK.lines.filter(l => t >= l.start && t < l.end).map(l => l.caption).filter(Boolean).join(' / ');
    if ($('#mkCapNow').textContent !== cap) $('#mkCapNow').textContent = cap;
    mkDraw();
    MK.raf = requestAnimationFrame(tick);
  };
  tick();
}

/* ---- characters + line list + editor ---- */
function mkRenderChars() {
  $('#mkChars').replaceChildren(...MK.chars.map((c, i) => el('span', { class: 'chipx' }, i < 9 && el('kbd', { title: `Press ${i + 1} to use this character` }, i + 1), el('i', { class: 'pdot', style: `background:${mkColor(c)}` }),
    el('a', { title: 'Rename', style: 'cursor:pointer', onclick: () => mkRenameChar(c) }, c),
    el('button', { title: 'Remove', onclick: () => mkDelChar(c) }, '✕'))), MK.chars.length ? '' : el('span', { class: 'meta' }, 'No characters yet. Add the people who talk in the clip.'));
  const sel = $('#mkChar'), want = MK.editing?.char || MK.lastChar, cur = MK.chars.includes(want) ? want : MK.chars[0];
  sel.replaceChildren(...MK.chars.map(c => el('option', { value: c, selected: c === cur }, c)), el('option', { value: '__new', selected: !cur }, '＋ New character…'));
}
function mkAddChar(name) {
  name = cleanName(name);
  if (!name) return null;
  if (!MK.chars.includes(name)) { mkPush(); MK.chars.push(name); }
  MK.lastChar = name; mkSave(); mkRenderChars();
  return name;
}
function mkRenameChar(c) {                         // renaming to a name that exists merges the two
  const n = cleanName(prompt(`New name for ${c}:`, c));
  if (!n || n === c) return;
  mkPush();
  MK.chars = [...new Set(MK.chars.map(x => x === c ? n : x))];
  for (const l of MK.lines) if (l.char === c) l.char = n;
  if (MK.lastChar === c) MK.lastChar = n;
  mkChanged();
}
function mkDelChar(c) {
  const n = MK.lines.filter(l => l.char === c).length;
  if (n) return toast(`${n} line${n > 1 ? 's use' : ' uses'} ${c}. Delete or change ${n > 1 ? 'those' : 'it'} first.`);
  mkPush(); MK.chars = MK.chars.filter(x => x !== c); mkChanged();
}
function mkRenderLines() {
  const sorted = mkSorted();
  $('#mkLinesHead').textContent = `Lines · ${sorted.length}`;
  $('#mkLines').replaceChildren(...sorted.map(l => el('li', { class: MK.multi.has(l.id) || MK.editing === l ? 'sel' : '', onclick: e => e.ctrlKey || e.metaKey || e.shiftKey ? mkPick(l, e.shiftKey) : (MK.multi.clear(), mkEdit(l)) },
    el('input', { type: 'checkbox', title: 'Select', checked: MK.multi.has(l.id), onclick: e => { e.stopPropagation(); mkPick(l, e.shiftKey); } }),
    el('i', { class: 'pdot', style: `background:${mkColor(l.char)}` }),
    el('span', { class: 'time' }, fmtMs(l.start)),
    el('span', { class: 'tx' }, el('b', {}, l.char + ': '), l.caption || '…'),
    el('button', { title: 'Play this line', onclick: e => { e.stopPropagation(); mkPlayRange(l.start, l.end); } }, '▶'),
    el('button', { title: 'Delete', onclick: e => { e.stopPropagation(); mkDelLine(l); } }, '✕'))),
    sorted.length ? '' : el('li', { class: 'meta', style: 'cursor:default' }, 'No lines yet. Drag over the timeline to mark the first one.'));
  const n = MK.multi.size; $('#mkMulti').hidden = !n; $('#mkMultiTxt').textContent = `${n} selected`;
  $('#mkMultiChar').replaceChildren(el('option', { value: '' }, 'Change character…'), ...MK.chars.map(c => el('option', { value: c }, c)), el('option', { value: '__new' }, '＋ New character…'));
  $('#mkCutTxt').textContent = MK.cut ? `Keeping ${fmtMs(MK.cut.a)} → ${fmtMs(MK.cut.b)}` : ''; $('#mkCutAll').hidden = !MK.cut;
  $('#mkUndo').disabled = !MK.undo.length; $('#mkRedo').disabled = !MK.redo.length;
}
function mkRenderEditor() {
  const s = MK.sel, ed = !!MK.editing;
  $('#mkEdTitle').textContent = ed ? 'Edit line' : 'New line';
  $('#mkAdd').firstChild.textContent = ed ? '✓ Done' : '＋ Add line';
  for (const id of ['#mkDup', '#mkDel']) $(id).disabled = !ed;
  $('#mkSelTxt').textContent = s ? `${fmtMs(s.start)} → ${fmtMs(s.end)}  (${(s.end - s.start).toFixed(1)}s)` + (ed ? ' · changes save as you make them' : '') : 'Drag over the timeline (or use Start/End) to mark when the line is said.';
}
/* ---- several lines at once ---- */
let mkLastPick = null;
function mkPick(l, range) {                        // Ctrl+click or the box = one more line, Shift+click = everything in between
  const s = mkSorted(), a = s.findIndex(x => x.id === mkLastPick), b = s.indexOf(l);
  if (range && a >= 0) for (const x of s.slice(Math.min(a, b), Math.max(a, b) + 1)) MK.multi.add(x.id);
  else if (!MK.multi.delete(l.id)) MK.multi.add(l.id);
  mkLastPick = l.id; mkRenderLines();
}
const mkPicked = () => mkSorted().filter(l => MK.multi.has(l.id));
function mkMultiChar(c) {
  if (c === '__new') c = cleanName(prompt('Character name?')); if (!c) return mkRenderLines();
  mkPush(); if (!MK.chars.includes(c)) MK.chars.push(c);
  for (const l of mkPicked()) l.char = c;
  MK.lastChar = c; mkChanged();
}
function mkMultiDel() { const ids = new Set(MK.multi); mkPush(); MK.lines = MK.lines.filter(l => !ids.has(l.id)); MK.multi.clear(); if (ids.has(MK.editing?.id)) mkCancel(); mkChanged(); }
function mkMerge() {                               // several lines become one, from the first start to the last end
  const p = mkPicked(); if (p.length < 2) return toast('Select at least two lines to join.');
  const ids = new Set(MK.multi); mkPush();
  const one = { ...p[0], id: newId(), end: Math.max(...p.map(l => l.end)), caption: p.map(l => l.caption).filter(Boolean).join(' ').slice(0, 200) };
  MK.lines = MK.lines.filter(l => !ids.has(l.id)); MK.lines.push(one); MK.multi.clear(); mkSave(); mkEdit(one);
}

/* ---- keep only part of the video ---- */
function mkSetCut(edge) {
  const t = mkV().currentTime, dur = mkDur(), c = MK.cut || { a: 0, b: dur }, n = edge === 'a' ? { a: t, b: c.b } : { a: c.a, b: t };
  if (n.b - n.a < 1) return toast('Keep at least one second.');
  mkPush(); MK.cut = n.a <= 0.01 && n.b >= dur - 0.01 ? null : n; mkChanged();
}

/* ---- your own music track (without the voices) ---- */
async function mkSetMusic(f) {
  const id = await identify(f);
  if (id.kind !== 'audio' && id.kind !== 'video') return showCheck([badRow(f, id.kind === 'bad' ? id : { label: `a ${id.label} file, not a sound`, fix: 'Pick an MP3, WAV or another sound file.' })]);
  toast('Reading the music…');
  try {
    const buf = await decodeAny({ name: f.name, get: async () => f });
    MK.music = { name: f.name, blob: f, buf }; mkRemember(); renderMaker();
    const off = Math.abs(buf.duration - mkDur());
    toast(off > 1 ? `Added. It's ${off.toFixed(0)}s ${buf.duration > mkDur() ? 'longer' : 'shorter'} than the video, so check that it lines up.` : 'Music track added.', 6000);
  } catch (e) { console.warn(e); showCheck([{ name: f.name, state: 'bad', text: 'This sound file won\'t play.', fix: whyFailed(e.message) }]); }
}
function mkRenderMusic() {
  $('#mkMusicTxt').textContent = MK.music ? MK.music.name : MK.sound ? 'The pack\'s own music track' : 'The video\'s own sound, turned down during lines';
  $('#mkMusicDel').hidden = !MK.music;
}
async function mkSubsFile(f) {
  const id = await identify(f);
  if (id.kind !== 'subs') return showCheck([badRow(f, id.kind === 'bad' ? id : { label: `a ${id.label} file, not subtitles`, fix: `Use one of these: ${ACCEPTED.Subtitles}.` })]);
  const found = parseSubs(decodeText(await f.arrayBuffer()));
  if (!found.length) return showCheck([{ name: f.name, state: 'bad', text: 'I found no timed lines in these subtitles.', fix: 'Save them as .srt and try again.' }]);
  mkAddMany(found, 'subtitles');
}

function mkEdit(l, seek = true) {
  mkLastPick = l.id; MK.editing = l; MK.sel = { start: l.start, end: l.end }; MK.lastChar = l.char; MK.capPushed = null;
  $('#mkCap').value = l.caption;
  if (seek) mkSeek(l.start);
  mkRenderChars(); mkRenderLines(); mkRenderEditor();
  showInList($('#mkLines li.sel'));
}
function mkCancel() { MK.multi.clear(); MK.editing = null; MK.sel = null; MK.capPushed = null; $('#mkCap').value = ''; mkRenderChars(); mkRenderLines(); mkRenderEditor(); }
function mkAddLine() {
  if (MK.editing) return mkCancel();               // edits are already saved
  const s = MK.sel; let ch = $('#mkChar').value;
  if (!s || s.end - s.start < MIN_LINE) return toast('First mark when the line is said: drag over the timeline.');
  if (!ch || ch === '__new') { ch = mkAddChar(prompt('Who says this line?')); if (!ch) return; }
  mkPush();
  MK.lines.push({ id: newId(), char: ch, start: s.start, end: s.end, caption: $('#mkCap').value.trim() });
  MK.lastChar = ch; MK.sel = null; $('#mkCap').value = '';
  $('#mkCap').blur();                              // so the shortcut keys work again
  mkChanged();
}
function mkDelLine(l) { if (!l) return; mkPush(); MK.lines = MK.lines.filter(x => x !== l); if (MK.editing === l) mkCancel(); mkChanged(); }
function mkDupLine(l) {                            // the copy lands right after the original
  if (!l) return;
  const len = l.end - l.start, start = Math.max(0, Math.min(l.end + 0.05, mkDur() - len));
  mkPush(); const c = { ...l, id: newId(), start, end: start + len }; MK.lines.push(c); mkSave(); mkEdit(c);
}
function mkSplit() {                               // cut the line under the playhead in two; the words are shared out by time
  const t = mkV().currentTime, inside = l => l && t > l.start + MIN_LINE && t < l.end - MIN_LINE, l = inside(MK.editing) ? MK.editing : MK.lines.find(inside);
  if (!l) return toast('Put the red playhead in the middle of a line first.');
  mkPush();
  const w = l.caption.split(/\s+/).filter(Boolean), k = Math.round(w.length * (t - l.start) / (l.end - l.start));
  const b = { ...l, id: newId(), start: t, caption: w.slice(k).join(' ') };
  l.end = t; l.caption = w.slice(0, k).join(' ');
  MK.lines.push(b); mkSave(); mkEdit(b, false);
}
function mkStep(d) {
  const s = mkSorted(); if (!s.length) return;
  const i = MK.editing ? s.indexOf(MK.editing) + d : d > 0 ? s.findIndex(l => l.start >= mkV().currentTime) : s.findLastIndex(l => l.start < mkV().currentTime);
  mkEdit(s[clamp(i, 0, s.length - 1)]);
}
function mkPlayRange(a, b) { const v = mkV(); v.currentTime = a; mkReveal(a); MK.playUntil = b; v.play().catch(() => {}); }
function mkToggle() { const v = mkV(); if (v.paused) { MK.playUntil = null; v.play().catch(() => {}); } else v.pause(); }
function mkSetSel(start, end) {                    // moves the selection, and the line itself while one is being edited
  MK.sel = { start, end };
  if (MK.editing) Object.assign(MK.editing, MK.sel);
  mkRenderEditor();
}
function mkMark(which) {
  const t = mkV().currentTime, s = MK.sel;
  if (MK.editing) mkPush();
  if (which === 's') mkSetSel(t, s && s.end > t + MIN_LINE ? s.end : Math.min(mkDur(), t + 2));
  else mkSetSel(s && s.start < t - MIN_LINE ? s.start : Math.max(0, t - 2), t);
  if (MK.editing) mkChanged();
}
function mkKey(e) {
  const v = mkV(), k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (/^[1-9]$/.test(k)) {                          // 1-9 = that character, for the picked lines, the open line or the next one
    const c = MK.chars[k - 1]; if (!c) return;
    if (MK.multi.size) mkMultiChar(c); else { MK.lastChar = c; if (MK.editing && MK.editing.char !== c) { mkPush(); MK.editing.char = c; } mkChanged(); }
    return;
  }
  const del = () => MK.multi.size ? mkMultiDel() : mkDelLine(MK.editing);
  const act = {
    ' ': mkToggle, i: () => mkMark('s'), o: () => mkMark('e'), p: () => MK.sel && mkPlayRange(MK.sel.start, MK.sel.end), s: mkSplit, d: () => mkDupLine(MK.editing),
    Delete: del, Backspace: del, '[': () => mkStep(-1), ']': () => mkStep(1), '+': () => mkZoom(0.6), '=': () => mkZoom(0.6), '-': () => mkZoom(1 / 0.6),
    ArrowLeft: () => mkSeek(v.currentTime - (e.shiftKey ? 0.1 : 1)), ArrowRight: () => mkSeek(v.currentTime + (e.shiftKey ? 0.1 : 1)), Enter: mkAddLine, Escape: mkCancel,
  }[k];
  if (act) { e.preventDefault(); act(); }
}
document.addEventListener('keydown', e => {        // Ctrl/Cmd+Z, Ctrl+Y (text boxes keep their own undo)
  if (S.screen !== 'maker' || !MK.file || !(e.ctrlKey || e.metaKey) || e.target.matches('input,select,textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') { e.preventDefault(); (k === 'y' || e.shiftKey) ? mkRedo() : mkUndo(); }
});

/* ---- timeline: mouse + touch ----
   ruler: scrub · empty space: drag = mark a line, click = jump there · a line: click = edit, drag = move, drag an edge = trim */
{
  const tl = $('#mkTl'), EDGE = 7, SNAP = 8;
  const at = e => { const r = tl.getBoundingClientRect(), { t0, span, dur } = mkView(), x = e.clientX - r.left; return { x, y: e.clientY - r.top, t: clamp(t0 + x / r.width * span, 0, dur), pps: r.width / span, h: r.height }; };
  const hit = p => {
    if (p.y < TL_TOP + FILM_H) return { mode: 'scrub' };
    const near = l => Math.abs(p.t - l.start) * p.pps < EDGE ? 'start' : Math.abs(p.t - l.end) * p.pps < EDGE ? 'end' : null;
    if (MK.sel && !MK.editing && near(MK.sel)) return { mode: 'trim', edge: near(MK.sel) };
    const { lane, n } = mkLanes(), row = clamp(Math.floor((p.y - TL_TOP - FILM_H) / ((p.h - TL_TOP - FILM_H) / n)), 0, n - 1);
    const row_ = MK.lines.filter(l => lane.get(l) === row).sort((a, b) => (b === MK.editing) - (a === MK.editing));   // the line being edited wins a shared edge
    for (const l of row_) if (near(l)) return { mode: 'trim', edge: near(l), line: l };
    const line = row_.find(l => p.t >= l.start && p.t <= l.end);
    return line ? { mode: 'move', line } : { mode: 'select' };
  };
  const snap = (t, pps, skip, off) => {            // stick to the playhead and to other lines' edges (hold Alt to turn off)
    MK.snapAt = null; if (off) return t;
    let best = SNAP / pps;
    for (const c of [mkV().currentTime, ...MK.lines.filter(l => l !== skip).flatMap(l => [l.start, l.end])]) if (Math.abs(c - t) < best) { best = Math.abs(c - t); MK.snapAt = c; }
    return MK.snapAt ?? t;
  };
  tl.onpointerdown = e => {
    if (!MK.file || e.button) return;
    document.activeElement?.blur();
    tl.setPointerCapture(e.pointerId);
    const p = at(e), h = hit(p);
    MK.drag = { ...h, a: p.t, x: e.clientX, moved: false, before: JSON.stringify(mkData()), from: h.line ? { start: h.line.start, end: h.line.end } : MK.sel && { ...MK.sel } };
    if (h.mode === 'scrub') { MK.playUntil = null; mkV().currentTime = p.t; }
  };
  tl.onpointermove = e => {
    const p = at(e), d = MK.drag;
    if (!d) { tl.style.cursor = { scrub: 'pointer', trim: 'ew-resize', move: 'grab', select: 'crosshair' }[hit(p).mode]; return; }
    if (d.mode === 'scrub') { mkV().currentTime = p.t; return; }
    if (!d.moved) {
      if (Math.abs(e.clientX - d.x) <= 4) return;
      d.moved = true;
      if (d.line && MK.editing !== d.line) mkEdit(d.line, false);
      if (d.mode === 'select' && MK.editing) mkCancel();
    }
    if (d.mode === 'select') {
      const b = snap(p.t, p.pps, null, e.altKey);
      mkSetSel(Math.min(d.a, b), Math.max(d.a, b));
    } else if (d.mode === 'trim') {
      const t = snap(p.t, p.pps, d.line, e.altKey);
      if (d.edge === 'start') mkSetSel(Math.min(t, d.from.end - MIN_LINE), d.from.end); else mkSetSel(d.from.start, Math.max(t, d.from.start + MIN_LINE));
    } else {
      tl.style.cursor = 'grabbing';
      const len = d.from.end - d.from.start, want = d.from.start + p.t - d.a;
      let s = snap(want, p.pps, d.line, e.altKey);
      if (MK.snapAt == null) s = snap(want + len, p.pps, d.line, e.altKey) - len;
      s = clamp(s, 0, Math.max(0, mkDur() - len)); mkSetSel(s, s + len);
    }
  };
  const end = e => {
    const d = MK.drag; if (!d) return;
    MK.drag = null; MK.snapAt = null;
    if (d.mode === 'scrub') return;
    if (!d.moved) { if (d.line) mkEdit(d.line, false); mkV().currentTime = d.a; MK.playUntil = null; }
    else if (d.line) { mkPush(d.before); mkChanged(); }
    else if (e.type === 'pointerup' && d.mode === 'select') { if (MK.sel.end - MK.sel.start < MIN_LINE) MK.sel = null; else $('#mkCap').focus({ preventScroll: true }); mkRenderEditor(); }
  };
  tl.onpointerup = end; tl.onpointercancel = end;
  tl.ondblclick = e => { const h = hit(at(e)); if (h.line) mkPlayRange(h.line.start, h.line.end); };
  tl.addEventListener('wheel', e => {              // wheel = zoom, shift+wheel or a sideways swipe = scroll
    if (!MK.file) return; e.preventDefault();
    const p = at(e), side = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
    if (side) MK.t0 += side / p.pps; else mkZoom(Math.exp(clamp(e.deltaY, -100, 100) * 0.003), p.t);
  }, { passive: false });
  const mini = $('#mkMini'), jump = e => { const r = mini.getBoundingClientRect(), { span, dur } = mkView(); MK.t0 = (e.clientX - r.left) / r.width * dur - span / 2; };
  mini.onpointerdown = e => { mini.setPointerCapture(e.pointerId); jump(e); };
  mini.onpointermove = e => { if (e.buttons) jump(e); };
}

/* ---- quick starts: subtitles and finding speech ---- */
// .srt, .vtt and .ass/.ssa -> [{ start, end, caption, char }]. "NAME: text" and .ass names become characters.
function parseSubs(text) {
  const T = '(?:(\\d+):)?(\\d+):(\\d+)[.,](\\d+)', sec = (m, i) => (+m[i] || 0) * 3600 + +m[i + 1] * 60 + +m[i + 2] + +('0.' + m[i + 3]);
  const out = [], add = (start, end, raw, char = '') => {
    let cap = raw.replace(/<v[ .]([^>]+)>/i, (_, n) => { char ||= n; return ''; }).replace(/<[^>]*>|\{[^}]*\}/g, '').replace(/\\[Nnh]/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
    const who = /^-?\s*([A-Z][\w .'’-]{0,23}):\s+(.+)$/.exec(cap);
    if (!char && who) { char = who[1]; cap = who[2]; }
    if (cap && !/^[♪♫#\s]+$/.test(cap) && end - start >= MIN_LINE) out.push({ start, end, caption: cap.slice(0, 200), char: cleanName(char) });
  };
  text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  if (/^Dialogue:/m.test(text)) {
    for (const row of text.match(/^Dialogue:.*$/gm)) {
      const f = row.slice(9).split(','), a = new RegExp(T).exec(f[1]), b = new RegExp(T).exec(f[2]);
      if (a && b) add(sec(a, 1), sec(b, 1), f.slice(9).join(','), f[4].trim());
    }
  } else if (/<tt[\s>]/.test(text)) {               // TTML / DFXP
    const tt = v => { const m = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/.exec(v || ''); return m ? (+m[1] || 0) * 3600 + m[2] * 60 + +m[3] : parseFloat(v) / (/ms$/.test(v) ? 1000 : 1); };
    for (const p of new DOMParser().parseFromString(text, 'text/xml').getElementsByTagNameNS('*', 'p')) { const a = tt(p.getAttribute('begin')), b = p.getAttribute('end') ? tt(p.getAttribute('end')) : a + tt(p.getAttribute('dur')); if (b > a) add(a, b, p.innerHTML.replace(/<[^>]*br[^>]*>/g, ' ')); }
  } else if (/^\{\d+\}\{\d+\}/m.test(text)) {       // MicroDVD .sub counts frames
    const rows = [...text.matchAll(/^\{(\d+)\}\{(\d+)\}(.*)$/gm)], fps = +(/^\{1\}\{1\}([\d.]+)/m.exec(text)?.[1] || 23.976);
    for (const r of rows) add(r[1] / fps, r[2] / fps, r[3].replace(/\|/g, ' '));
  } else if (/^\[\d+:\d+/m.test(text)) {             // LRC only has start times
    const rows = [...text.matchAll(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/gm)].map(r => [r[1] * 60 + +r[2], r[3]]);
    rows.forEach(([t, w], i) => add(t, Math.min(rows[i + 1]?.[0] ?? t + 4, t + 6), w));
  } else if (/^\d+:\d+:\d+\.\d+,\d+:\d+:\d+\.\d+/m.test(text)) {   // SBV
    for (const block of text.split(/\n\s*\n/)) { const m = new RegExp('^\\s*' + T + ',' + T + '\\s*\\n([\\s\\S]*)').exec(block); if (m) add(sec(m, 1), sec(m, 5), m[9]); }
  } else for (const block of text.split(/\n\s*\n/)) {
    const m = new RegExp(T + '\\s*-->\\s*' + T + '[^\\n]*\\n([\\s\\S]*)').exec(block);
    if (m) add(sec(m, 1), sec(m, 5), m[9]);
  }
  return out;
}
function mkAddMany(found, what) {                  // skips anything that sits on a line you already have
  const same = new Set(), dur = mkDur(), fresh = found.filter(f => { const k = f.start.toFixed(2) + f.caption; if (f.caption && same.has(k)) return false; same.add(k); return true; }).filter(f => f.start < dur - MIN_LINE && !MK.lines.some(l => Math.min(l.end, f.end) - Math.max(l.start, f.start) > 0.3 * (f.end - f.start)));
  if (!fresh.length) return toast(found.length ? `Those ${what} are already covered by your lines.` : `No ${what} found.`);
  mkPush();
  const fallback = MK.lastChar && MK.chars.includes(MK.lastChar) ? MK.lastChar : MK.chars[0] || 'Someone';
  for (const f of fresh) {
    const char = f.char || fallback;
    if (!MK.chars.includes(char)) MK.chars.push(char);
    MK.lines.push({ id: newId(), char, start: f.start, end: Math.min(dur, f.end), caption: f.caption || '' });
  }
  mkChanged();
  toast(`Added ${fresh.length} line${fresh.length > 1 ? 's' : ''}. Now check who says what.`, 6000);
}
// Finds stretches louder than the quiet parts. It can't tell speech from music, so it's a starting point, not the answer.
function findSpeech() {
  const p = MK.peaks, w = 8, n = Math.ceil(p.length / w), lv = new Float32Array(n);      // 80 ms steps
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * w; j < Math.min(p.length, (i + 1) * w); j++) s += p[j] * MK.pkScale; lv[i] = s / w; }
  const sorted = [...lv].sort((a, b) => a - b), q = k => sorted[Math.floor((n - 1) * k)], th = Math.max(0.03, q(0.2) + 0.22 * (q(0.95) - q(0.2)));
  const s = w / MK.pps, segs = [];
  for (let i = 0; i < n; i++) if (lv[i] > th) { const l = segs.at(-1); if (l && i - l[1] <= 0.4 / s) l[1] = i + 1; else segs.push([i, i + 1]); }
  const out = [], cut = ([a, b]) => {              // very long stretches are cut at their quietest moment
    if ((b - a) * s <= 8) { if ((b - a) * s >= 0.3) out.push({ start: Math.max(0, a * s - 0.08), end: b * s + 0.08 }); return; }
    const edge = Math.ceil(1.5 / s); let m = a + edge; for (let i = m; i < b - edge; i++) if (lv[i] < lv[m]) m = i;
    cut([a, m]); cut([m, b]);
  };
  segs.forEach(cut);
  return out;
}

/* ---- buttons ---- */
$('#mkOpen').onclick = () => { if (recState === 'idle') go('maker'); };
$('#mkBack').onclick = () => go(S.inGame ? 'lobby' : 'home');
$('#mkOther').onclick = mkClose;                   // your lines are saved, so this never loses work
$('#mkStop').onclick = e => { e.preventDefault(); cancelConvert(); };
$('#mkVidIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openAnything([f]); };
$('#mkPlay').onclick = mkToggle;
$('#mkBk').onclick = () => mkSeek(mkV().currentTime - 1);
$('#mkFw').onclick = () => mkSeek(mkV().currentTime + 1);
$('#mkSetS').onclick = () => mkMark('s');
$('#mkSetE').onclick = () => mkMark('e');
$('#mkPlaySel').onclick = () => MK.sel && mkPlayRange(MK.sel.start, MK.sel.end);
$('#mkLoopCk').onchange = e => { MK.loop = e.target.checked; };
$('#mkSpeed').onchange = e => { mkV().playbackRate = +e.target.value; };
$('#mkZin').onclick = () => mkZoom(0.6);
$('#mkZout').onclick = () => mkZoom(1 / 0.6);
$('#mkZfit').onclick = () => { MK.view = 0; MK.t0 = 0; };
$('#mkUndo').onclick = () => mkUndo();
$('#mkRedo').onclick = mkRedo;
$('#mkSplit').onclick = mkSplit;
$('#mkDup').onclick = () => mkDupLine(MK.editing);
$('#mkDel').onclick = () => mkDelLine(MK.editing);
$('#mkFind').onclick = () => MK.peaks ? mkAddMany(findSpeech(), 'voices') : toast('This video has no sound to search.');
$('#mkSubsIn').onclick = () => mkAddMany(parseSubs(MK.subs), 'subtitles');
$('#mkSrt').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) mkSubsFile(f); };
$('#mkCutA').onclick = () => mkSetCut('a');
$('#mkCutB').onclick = () => mkSetCut('b');
$('#mkCutAll').onclick = () => { mkPush(); MK.cut = null; mkChanged(); };
$('#mkMusicIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) mkSetMusic(f); };
$('#mkMusicDel').onclick = () => { MK.music = null; mkRemember(); renderMaker(); };
$('#mkMultiChar').onchange = e => { mkMultiChar(e.target.value); e.target.blur(); };
$('#mkMultiDel').onclick = mkMultiDel;
$('#mkMerge').onclick = mkMerge;
$('#mkMultiNone').onclick = () => { MK.multi.clear(); mkRenderLines(); };
$('#mkAdd').onclick = mkAddLine;
$('#mkCap').oninput = e => {                       // one undo step per line you type in
  const l = MK.editing; if (!l) return;
  if (MK.capPushed !== l) { mkPush(); MK.capPushed = l; }
  l.caption = e.target.value.replace(/[\r\n]+/g, ' '); mkSave(); mkRenderLines();
};
$('#mkCap').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); mkAddLine(); e.target.blur(); } else if (e.key === 'Escape') { mkCancel(); e.target.blur(); } };
$('#mkChar').onchange = e => {
  const n = e.target.value === '__new' ? mkAddChar(prompt('Character name?')) : e.target.value;
  if (!n) return mkRenderChars();
  MK.lastChar = n;
  if (MK.editing && MK.editing.char !== n) { mkPush(); MK.editing.char = n; mkChanged(); }
  e.target.blur();
};
$('#mkAddChar').onclick = () => { if (mkAddChar($('#mkNewChar').value)) { $('#mkNewChar').value = ''; mkRenderLines(); } };
$('#mkNewChar').onkeydown = e => { if (e.key === 'Enter') $('#mkAddChar').click(); };
$('#mkTitle').oninput = e => { MK.title = e.target.value; mkSave(); };
$('#mkDuck').oninput = e => { MK.duck = e.target.value / 100; $('#mkDuckTxt').textContent = e.target.value + '%'; mkSave(); };

/* ---- building the pack ---- */
function wavEncodeAll(buf) {                     // 16-bit WAV, all channels
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate, ab = new ArrayBuffer(44 + n * ch * 2), v = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true);
  v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buf.getChannelData(c));
  for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < ch; c++, o += 2) v.setInt16(o, clamp(data[c][i], -1, 1) * 0x7fff, true);
  return new Blob([ab], { type: 'audio/wav' });
}
async function mkBacking(a, lines, duck) {       // the video's sound with the voices turned down while lines are spoken
  const sr = 32000, f = 0.06, oc = new OfflineAudioContext(Math.min(2, a.numberOfChannels), Math.ceil(a.duration * sr), sr);
  const s = oc.createBufferSource(), g = oc.createGain(); s.buffer = a; s.connect(g).connect(oc.destination);
  const ranges = [];                               // merge overlapping lines first
  for (const l of [...lines].sort((x, y) => x.start - y.start)) {
    const last = ranges.at(-1);
    if (last && l.start - f * 2 <= last.end) last.end = Math.max(last.end, l.end); else ranges.push({ start: l.start, end: l.end });
  }
  g.gain.setValueAtTime(1, 0);
  for (const r of ranges) {
    g.gain.setValueAtTime(1, Math.max(0, r.start - f)); g.gain.linearRampToValueAtTime(duck, r.start);
    g.gain.setValueAtTime(duck, r.end); g.gain.linearRampToValueAtTime(1, r.end + f);
  }
  s.start();
  return wavEncodeAll(await oc.startRendering());
}
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
async function crc32(blob) {
  let c = 0xffffffff; const r = blob.stream().getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; for (let i = 0; i < value.length; i++) c = CRC_T[(c ^ value[i]) & 255] ^ (c >>> 8); }
  return (c ^ 0xffffffff) >>> 0;
}
async function makeZip(entries) {                // [[name, blob]] -> zip (stored: video and sound don't shrink anyway, and the video is never copied)
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const [name, blob] of entries) {
    const nb = enc.encode(name), crc = await crc32(blob), size = blob.size, h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, nb.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    parts.push(h.buffer, nb, blob); central.push(c.buffer, nb);
    off += 30 + nb.length + size;
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}
let mkBusy = false;
async function mkBuild() {
  if (mkBusy) return null;
  const cut = MK.cut, inCut = l => !cut || Math.min(l.end, cut.b) - Math.max(l.start, cut.a) >= MIN_LINE;
  if (!MK.lines.some(inCut)) { toast(MK.lines.length ? 'None of your lines are in the part you\'re keeping.' : 'Add at least one line first.'); return null; }
  mkBusy = true; $('#mkPlayNow').disabled = $('#mkDownload').disabled = true;
  const msg = $('#mkMsg');
  try {
    const title = ($('#mkTitle').value.trim() || 'My pack').replace(/["\\]/g, '').slice(0, 60);
    const dir = title.replace(/[\/:*?<>|]/g, '').trim() || 'My pack';
    const lines = mkSorted().filter(inCut).map(l => cut ? { ...l, start: Math.max(l.start, cut.a), end: Math.min(l.end, cut.b) } : l), files = [], c0 = cut?.a || 0;
    const ids = lines.map((l, i) => `${String(i + 1).padStart(3, '0')}_${l.char.replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '_') || 'line'}`);
    const v = mkV(); v.pause(); MK.playUntil = null;                   // a still picture from the moment each line starts
    const cv = document.createElement('canvas'), k = Math.min(1, 640 / (v.videoWidth || 640));
    cv.width = Math.round((v.videoWidth || 640) * k); cv.height = Math.round((v.videoHeight || 360) * k);
    const g = cv.getContext('2d');
    for (let i = 0; i < lines.length; i++) {
      msg.textContent = `Taking pictures… ${i + 1}/${lines.length}`;
      await withTimeout(new Promise(res => { v.addEventListener('seeked', res, { once: true }); v.currentTime = Math.min(lines[i].start + 0.15, lines[i].end); }), 4000);
      g.drawImage(v, 0, 0, cv.width, cv.height);
      files.push([`${ids[i]}.jpg`, await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82))]);
    }
    if (MK.audio) {                                // each line's original voice + the music track
      msg.textContent = 'Cutting the sound…';
      const a = MK.sound?.voice || MK.audio, sr = a.sampleRate;
      lines.forEach((l, i) => {
        const s0 = Math.floor(l.start * sr), s1 = Math.min(a.length, Math.ceil(l.end * sr)), mono = new Float32Array(Math.max(1, s1 - s0));
        for (let c = 0; c < a.numberOfChannels; c++) { const d = a.getChannelData(c); for (let j = 0; j < mono.length; j++) mono[j] += (d[s0 + j] || 0) / a.numberOfChannels; }
        files.push([`${ids[i]}.wav`, wavEncode(mkBuf(mono, sr))]);
      });
    }
    msg.textContent = 'Making the music track…';
    const bk = MK.music || MK.sound?.backing;        // your own music, or the track an opened pack came with
    if (bk && !cut) files.push([`_backing_track.${extOf(bk.name) || 'wav'}`, bk.blob]);
    else if (bk || MK.audio) {
      const full = bk ? bk.buf || await decode(bk.blob) : await decode(await mkBacking(MK.audio, lines, MK.duck));
      files.push(['_backing_track.wav', wavEncodeAll(cut ? sliceBuf(full, cut.a, cut.b) : full)]);
    }
    const video = cut ? (await convertVideo(MK.file, t => { msg.textContent = t; }, { cut })).file : MK.file;
    lines.forEach((l, i) => files.push([`${ids[i]}.ini`, new Blob([`[data]\n\ncaption=${JSON.stringify(l.caption || '…')}\nimage="${ids[i]}.jpg"\ndub_timestamps=[${(l.start - c0).toFixed(3)}]\ndub_characters=[${JSON.stringify(l.char)}]\n`])]));
    files.push(['_pack_info.ini', new Blob([`[data]\n\ntitle=${JSON.stringify(title)}\nicon="${ids[0]}.jpg"\nauthors=[${JSON.stringify(myName() || 'Pack Maker')}]\n`])]);
    const ext = (video.name.match(/\.([a-z0-9]+)$/i)?.[1] || 'mp4').toLowerCase();
    files.push([`dub_video.${ext}`, video]);
    msg.textContent = 'Packing the zip…';
    const zip = await makeZip(files.map(([n, b]) => [`${dir}/${n}`, b]));
    msg.textContent = `Done: ${lines.length} line${lines.length > 1 ? 's' : ''}, ${(zip.size / 1e6).toFixed(1)} MB.`;
    return { zip, name: `${slug(title)}.zip` };
  } catch (e) { console.error(e); msg.textContent = ''; showCheck([{ name: MK.title || 'Your pack', state: 'bad', text: `The pack couldn't be built: ${e.message}.`, fix: e.fix || 'Your lines are saved. Try again.' }], 'Something went wrong'); return null; }
  finally { mkBusy = false; $('#mkPlayNow').disabled = $('#mkDownload').disabled = false; }
}
$('#mkDownload').onclick = async () => { const r = await mkBuild(); if (r) { download(r.zip, r.name); toast('Send this zip to your friends so they can join with the same pack.', 6000); } };
$('#mkPlayNow').onclick = async () => {
  if (!myName()) { go('home'); needName(); return; }
  const r = await mkBuild(); if (!r) return;
  const added = await loadZip(new File([r.zip], r.name));
  if (!added.length) return toast('The pack didn\'t load. Your lines are saved, so try again.');
  added[0].madeZip = r;
  hostPack(added[0]);
};
