'use strict';
/* ================================================================
   TAKE TOOLS: keep several takes of a line, set volume and timing, trim;
   player volumes at the premiere; translated captions.
   ================================================================ */
const MAX_TAKES = 6;
const myTake = line => line?.take && line.take.pid === S.me.id ? line.take : null;
function addTake(line, take) { line.takes = [...(line.takes || []), take].slice(-MAX_TAKES); line.take = take; }
function takeChanged(line) { shareTake(line); renderTakeTools(line); drawWave(line); }

function renderTakeTools(line) {
  const t = myTake(line), box = $('#takeTools');
  box.hidden = !t; if (!t) return;
  $('#tkVol').value = t.vol ?? 1; $('#tkVolTxt').textContent = Math.round((t.vol ?? 1) * 100) + '%';
  $('#tkNudge').value = t.nudge || 0; $('#tkNudgeTxt').textContent = nudgeText(t.nudge || 0);
  const all = line.takes || [];
  $('#tkList').replaceChildren(...(all.length > 1 ? all.map((x, i) => el('button', { class: x === t ? 'primary' : '', title: 'Use this take', onclick: () => {
    if (recState !== 'idle') return;
    line.take = x; takeChanged(line); renderJudges(line, false); playTake();
  } }, `Take ${i + 1}`)) : []));
}
const nudgeText = ms => ms ? `${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}` : 'on time';
$('#tkVol').oninput = e => { const t = myTake(curLine()); if (t) { t.vol = +e.target.value; $('#tkVolTxt').textContent = Math.round(t.vol * 100) + '%'; } };
$('#tkNudge').oninput = e => { const t = myTake(curLine()); if (t) { t.nudge = +e.target.value; $('#tkNudgeTxt').textContent = nudgeText(t.nudge); drawWave(curLine()); } };
$('#tkVol').onchange = $('#tkNudge').onchange = e => { if (myTake(curLine())) takeChanged(curLine()); e.target.blur(); };

/* ---- trimming: drag the two handles over the whole recording ---- */
const TRIM = { line: null, src: null, a: 0, b: 0, drag: null };
function openTrim() {
  const line = curLine(), t = myTake(line); if (!t || recState !== 'idle') return;
  const src = t.full || t.raw || t.buf;            // the untouched recording, when it's still around
  Object.assign(TRIM, { line, src, a: t.full ? t.from : 0, b: t.full ? t.to : src.duration });
  $('#trimDlg').showModal(); drawTrim();
}
function drawTrim() {
  const { g, W, H } = sizeCanvas($('#trimCv')), { src, a, b } = TRIM, x = t => t / src.duration * W, d = src.getChannelData(0), mid = H / 2;
  g.fillStyle = '#0a080d'; g.fillRect(0, 0, W, H);
  let pk = 0.01; for (let i = 0; i < d.length; i += 8) pk = Math.max(pk, Math.abs(d[i]));
  for (let px = 0; px < W; px++) {
    let m = 0; for (let i = Math.floor(px / W * d.length), e = Math.floor((px + 1) / W * d.length); i < e; i += 4) m = Math.max(m, Math.abs(d[i]));
    const h = Math.max(0.5, m / pk * mid * 0.9); g.fillStyle = px >= x(a) && px <= x(b) ? '#3fd8ff' : '#3a3346'; g.fillRect(px, mid - h, 1, 2 * h);
  }
  g.fillStyle = '#ffb547'; for (const t of [a, b]) { g.fillRect(clamp(x(t) - 1.5, 0, W - 3), 0, 3, H); g.beginPath(); g.arc(clamp(x(t), 7, W - 7), mid, 7, 0, 7); g.fill(); }
  $('#trimTxt').textContent = `${a.toFixed(2)}s → ${b.toFixed(2)}s  (${(b - a).toFixed(2)}s of ${src.duration.toFixed(2)}s)`;
}
{ const cv = $('#trimCv'), at = e => { const r = cv.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * TRIM.src.duration; };
  const move = e => { const t = at(e); if (TRIM.drag === 'a') TRIM.a = Math.min(t, TRIM.b - 0.1); else TRIM.b = Math.max(t, TRIM.a + 0.1); TRIM.a = Math.max(0, TRIM.a); drawTrim(); };
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); const t = at(e); TRIM.drag = Math.abs(t - TRIM.a) < Math.abs(t - TRIM.b) ? 'a' : 'b'; move(e); };
  cv.onpointermove = e => TRIM.drag && move(e);
  cv.onpointerup = cv.onpointercancel = () => { TRIM.drag = null; };
}
const trimCut = () => sliceBuf(TRIM.src, TRIM.a, TRIM.b);
$('#tkTrim').onclick = openTrim;
$('#trimPlay').onclick = () => { stopPreview(); playBuf(trimCut(), 1.2); };
$('#trimCancel').onclick = () => { stopPreview(); $('#trimDlg').close(); };
$('#trimApply').onclick = async () => {
  const { line, a, b, src } = TRIM, t = myTake(line); stopPreview(); $('#trimDlg').close(); if (!t) return;
  const raw = trimCut(), hadRaw = !!(t.full || t.raw);
  Object.assign(t, { raw, buf: hadRaw ? await applyFx(raw, t.fx) : raw, judges: await judge(line, raw), _pct: null });
  if (t.full === src) { t.from = a; t.to = b; }
  takeChanged(line); renderJudges(line, false); playTake();
};

/* ---- player volumes (only change what you hear and export) ---- */
const PV = new Map();                              // player id -> volume
function renderPlayerVols() {
  const by = new Map(); for (const l of S.pack.lines) if (l.take) by.set(l.take.pid, l.take.name);
  $('#pvPanel').hidden = !by.size;
  $('#pvList').replaceChildren(...[...by].map(([pid, name]) => {
    const txt = el('span', { class: 'meta' }, Math.round((PV.get(pid) ?? 1) * 100) + '%');
    return el('label', { class: 'pv' }, el('span', { class: 'row', style: 'justify-content:space-between' }, el('span', { style: `color:${colorOf(pid)};font-weight:600` }, name), txt),
      el('input', { type: 'range', min: 0, max: 3, step: 0.05, value: PV.get(pid) ?? 1, oninput: e => { PV.set(pid, +e.target.value); txt.textContent = Math.round(e.target.value * 100) + '%'; const g = P.pg?.get(pid); if (g) g.gain.value = +e.target.value; } }));
  }));
}
$('#pvEven').onclick = () => {                     // bring everyone to the same average loudness
  const lv = new Map();
  for (const l of S.pack.lines) if (l.take) {
    const d = l.take.buf.getChannelData(0), v = l.take.vol ?? 1, r = lv.get(l.take.pid) || { s: 0, n: 0 };
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i]) > 0.005) { r.s += (d[i] * v) ** 2; r.n++; }   // pauses don't count
    lv.set(l.take.pid, r);
  }
  const rms = [...lv].map(([pid, r]) => [pid, Math.sqrt(r.s / Math.max(1, r.n))]).filter(([, v]) => v > 0); if (!rms.length) return;
  const goal = Math.exp(rms.reduce((a, [, v]) => a + Math.log(v), 0) / rms.length);
  for (const [pid, v] of rms) { PV.set(pid, clamp(Math.round(goal / v * 20) / 20, 0.1, 3)); const g = P.pg?.get(pid); if (g) g.gain.value = PV.get(pid); }
  renderPlayerVols();
};
$('#pvReset').onclick = () => { PV.clear(); for (const g of P.pg?.values() || []) g.gain.value = 1; renderPlayerVols(); };

/* ---- translated captions: uses the browser's own translator (Chrome and Edge on a computer), nothing is sent anywhere ---- */
const TR_LANGS = { en: 'English', es: 'Español', pt: 'Português', fr: 'Français', de: 'Deutsch', it: 'Italiano', pl: 'Polski', ru: 'Русский', tr: 'Türkçe', ar: 'العربية', hi: 'हिन्दी', ja: '日本語', ko: '한국어', zh: '中文', th: 'ไทย', vi: 'Tiếng Việt', id: 'Bahasa Indonesia', nl: 'Nederlands' };
$('#trBox').hidden = !('Translator' in self);
$('#trSel').replaceChildren(el('option', { value: '' }, 'Original'), ...Object.entries(TR_LANGS).map(([k, n]) => el('option', { value: k }, n)));
$('#trSel').onchange = async e => {
  const sel = e.target, to = sel.value, p = S.pack, lines = p.lines;
  for (const l of lines) { l.capOrig ??= l.caption; l.caption = l.capOrig; }
  const redraw = () => { if (S.screen === 'record' && S.pack === p) { renderLine(); renderList(); } };
  if (!to) return redraw();
  sel.disabled = true;
  try {
    let from = 'en';
    if ('LanguageDetector' in self) from = (await (await LanguageDetector.create()).detect(lines.map(l => l.capOrig).join(' ').slice(0, 2000)))[0]?.detectedLanguage || 'en';
    if (from.split('-')[0] !== to) {
      toast('Translating the captions… (the first time, your browser downloads the language)', 6000);
      const tr = await Translator.create({ sourceLanguage: from, targetLanguage: to }), out = [];
      for (const l of lines) out.push(l.capOrig ? await tr.translate(l.capOrig) : '');
      lines.forEach((l, i) => { l.caption = out[i]; });
    }
  } catch (err) { console.warn(err); sel.value = ''; toast('Your browser can\'t translate this pack\'s captions.', 6000); }
  sel.disabled = false; redraw();
};
