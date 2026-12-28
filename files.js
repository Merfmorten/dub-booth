'use strict';
/* ================================================================
   FILE CHECKER: works out what a file really is by looking inside it (names can lie),
   opens zip / 7z / rar / tar packs, and says in plain words when something won't work and what to do.
   ================================================================ */
const ACCEPTED = {
  Packs: 'ZIP, 7Z, RAR, TAR, TAR.GZ, or an unzipped folder',
  Videos: 'MP4, M4V, MOV, WebM, MKV, AVI, WMV, ASF, FLV, F4V, MPG, MPEG, M2V, VOB, TS, MTS, M2TS, 3GP, 3G2, OGV, OGM, DivX, RM, RMVB, MXF, MJPEG, DV, Y4M, IVF, NUT, WTV, AMV, GIF',
  Sound: 'MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WMA, AIFF, AC3, EAC3, DTS, AMR, CAF, MP2, MKA, AU',
  Subtitles: 'SRT, VTT, ASS, SSA, SBV, LRC, TTML, DFXP, SUB',
};
const SOUND_EXT = ['mp3', 'wav', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif', 'aifc', 'ac3', 'eac3', 'dts', 'amr', 'caf', 'mp2', 'mka', 'au', 'ape', 'wv', 'tta'];
const SUB_EXT = ['srt', 'vtt', 'ass', 'ssa', 'sbv', 'lrc', 'ttml', 'dfxp', 'sub'];
// Files people often mix up with a finished video: extension -> [what it is, what to do]
const NOT_MEDIA = {};
const notMedia = (exts, what, fix) => exts.split(' ').forEach(e => { NOT_MEDIA[e] = [what, fix]; });
notMedia('prproj aep veg vegproj drp fcpxml fcpbundle kdenlive mlt wlmp capcut draft imovieproj camproj tscproj osp', 'a video editor\'s project, not a video', 'Open it in that editor and export it as MP4.');
notMedia('flp als logic band aup aup3 ptx cpr rpp', 'a music project, not a sound file', 'Open it in that program and export it as WAV or MP3.');
notMedia('crdownload part download opdownload partial aria2 !ut', 'a download that hasn\'t finished', 'Wait for it to finish, or download it again.');
notMedia('torrent', 'a torrent, which only points to files', 'Open it in a torrent program and use the video it downloads.');
notMedia('lnk url webloc desktop', 'a shortcut, not the file itself', 'Open the folder where the real file is and pick that one.');
notMedia('m3u8 m3u pls mpd xspf', 'a playlist that points to a video somewhere else', 'Save the actual video as MP4 first.');
notMedia('m4p', 'copy-protected music', 'Protected files can\'t be opened outside the shop\'s own app.');
notMedia('sub idx sup', 'picture subtitles', 'Use text subtitles instead, such as .srt.');
delete NOT_MEDIA.sub;                              // .sub can be text; checked by its content

const BIG = 2e9;                                   // the converter can't write files over 2 GB
async function identify(file) {
  const ext = extOf(file.name), is = (kind, label) => ({ kind, label, ext }), bad = (label, fix) => ({ kind: 'bad', label, fix, ext });
  if (!file.size) return bad('empty (0 bytes)', 'The copy or download failed. Get the file again.');
  let u;
  try { u = new Uint8Array(await file.slice(0, 4096).arrayBuffer()); }
  catch { return bad('unreadable', 'It was moved, deleted, or is still in the cloud. Download it to your computer, then pick it again.'); }
  const s = String.fromCharCode(...u), at = (i, t) => s.startsWith(t, i);
  if (NOT_MEDIA[ext] && ext !== 'm4p') return bad(...NOT_MEDIA[ext]);
  // archives
  if (at(0, 'PK\x03\x04') || at(0, 'PK\x05\x06')) return /^(docx|xlsx|pptx|odt|odp)$/.test(ext) ? bad('an Office document', 'Pick a pack or a video instead.') : /^(apk|jar)$/.test(ext) ? bad('an app', 'Pick a pack or a video instead.') : is('archive', 'zip');
  if (at(0, '7z\xbc\xaf')) return is('archive', '7z');
  if (at(0, 'Rar!')) return is('archive', 'rar');
  if (at(0, '\x1f\x8b') || at(0, 'BZh') || at(0, '\xfd7zXZ') || at(257, 'ustar')) return is('archive', 'tar');
  // video and sound
  if (at(4, 'ftyp')) {
    const brand = s.slice(8, 12);
    if (/^M4P/.test(brand) || ext === 'm4p') return bad(...NOT_MEDIA.m4p);
    if (/^(heic|heix|mif1|msf1|avif)/.test(brand)) return is('image', 'picture');
    return /^M4[AB]/.test(brand) || ['m4a', 'm4b', 'aac'].includes(ext) ? is('audio', 'M4A') : is('video', brand === 'qt  ' ? 'MOV' : 'MP4');
  }
  if (/^(moov|mdat|wide|free|skip|pnot)$/.test(s.slice(4, 8))) return is('video', 'MOV');
  if (at(0, '\x1aE\xdf\xa3')) return ext === 'mka' ? is('audio', 'MKA') : is('video', s.includes('webm') ? 'WebM' : 'MKV');
  if (at(0, 'RIFF') || at(0, 'RF64')) return at(8, 'WAVE') ? is('audio', 'WAV') : at(8, 'WEBP') ? is('image', 'picture') : is('video', 'AVI');
  if (at(0, 'FLV')) return is('video', 'FLV');
  if (at(0, '\x30\x26\xb2\x75')) return ext === 'wma' ? is('audio', 'WMA') : is('video', 'WMV');
  if (at(0, 'OggS')) return s.includes('theora') || s.includes('fishead') || /^(ogv|ogm)$/.test(ext) ? is('video', 'OGV') : is('audio', 'OGG');
  if (at(0, '\0\0\x01\xba') || at(0, '\0\0\x01\xb3')) return is('video', 'MPG');
  if ((u[0] === 0x47 && u[188] === 0x47) || (u[4] === 0x47 && u[196] === 0x47)) return is('video', 'TS');
  if (at(0, '\x06\x0e\x2b\x34')) return is('video', 'MXF');
  if (at(0, '.RMF')) return is('video', 'RealVideo');
  if (at(0, 'GIF8')) return is('video', 'GIF');
  if (at(0, 'YUV4MPEG2') || at(0, 'DKIF') || at(0, 'nut/multimedia')) return is('video', ext.toUpperCase());
  if (at(0, 'ID3') || at(0, 'fLaC') || at(0, 'caff') || at(0, '#!AMR') || at(0, '.snd') || at(0, 'MAC ') || at(0, 'wvpk') || at(0, 'TTA1') || (at(0, 'FORM') && at(8, 'AIF')) || at(0, '\x0b\x77') || at(0, '\x7f\xfe\x80\x01')) return is('audio', (ext || 'sound').toUpperCase());
  if (u[0] === 0xff && (u[1] & 0xe0) === 0xe0 && u[1] !== 0xff && !(u[1] === 0xfe)) return is('audio', (ext || 'mp3').toUpperCase());
  // things that certainly aren't
  if (at(0, '\x89PNG') || at(0, '\xff\xd8\xff') || at(0, 'BM')) return is('image', 'picture');
  if (at(0, 'MZ') || at(0, '\x7fELF')) return bad('a program', 'Don\'t open it here. If it was supposed to be a video, it may be harmful, so delete it.');
  if (at(0, '%PDF')) return bad('a PDF', 'Pick a video, a sound file or a pack.');
  if (at(0, '\xd0\xcf\x11\xe0')) return bad('an Office document', 'Pick a video, a sound file or a pack.');
  const text = looksText(u) ? decodeText(u.buffer).trimStart() : null;
  if (text != null) {
    if (/^<(!doctype html|html)/i.test(text)) return bad('a web page, not a video', 'The download saved the page instead of the video. Go back and use the site\'s real download button.');
    if (/^#EXTM3U/.test(text)) return bad(...NOT_MEDIA.m3u8);
    if (SUB_EXT.includes(ext) || /-->/.test(text)) return is('subs', 'subtitles');
    if (/^(ini|txt|json|md)$/.test(ext)) return is('text', 'text');
    return bad('a text file', 'Pick a video, a sound file, subtitles or a pack.');
  }
  if (ext === 'sub') return bad(...NOT_MEDIA.sup);
  if (VIDEO_EXT.includes(ext) || /^video\//.test(file.type)) return is('video', ext.toUpperCase());   // unusual insides: let the converter try
  if (SOUND_EXT.includes(ext) || /^audio\//.test(file.type)) return is('audio', ext.toUpperCase());
  return bad(ext ? `a .${ext} file, which I don't know` : 'something I don\'t recognise', 'Try turning it into MP4 (video), MP3 (sound) or ZIP (pack) first.');
}
function looksText(u) {
  if ((u[0] === 0xff && u[1] === 0xfe) || (u[0] === 0xfe && u[1] === 0xff)) return true;
  const n = Math.min(u.length, 1024); let odd = 0;
  for (let i = 0; i < n; i++) if (u[i] < 32 && u[i] !== 9 && u[i] !== 10 && u[i] !== 13) odd++;
  return odd === 0;
}
// The converter's own messages, in plain words.
function whyFailed(log) {
  if (/moov atom not found|partial file|truncated/i.test(log)) return 'The file is incomplete: part of it is missing. Download or export it again.';
  if (/encrypt|drm|protected/i.test(log)) return 'It\'s copy-protected, so it can\'t be opened outside its own app.';
  if (/decoder.*not found|unknown codec|Could not find codec|unsupported codec|Decoder .* not/i.test(log)) return 'It uses a rare format I can\'t read. Convert it to MP4 with HandBrake or VLC first.';
  if (/memory|out of bounds|OOM/i.test(log)) return 'It\'s too big for the browser\'s memory. Cut it shorter or save it at a lower quality.';
  return 'The file is damaged, or isn\'t really a video. Check that it plays in VLC, then export it as MP4.';
}

/* ---- the "file check" box ---- */
const MARK = { ok: '✓', fixed: '↻', warn: '!', bad: '✕' };
const checkRow = r => el('li', { class: 'ck-' + r.state }, el('span', { class: 'mark' }, MARK[r.state]), el('div', {}, el('b', {}, r.name), el('div', {}, r.text), r.fix && el('div', { class: 'fix' }, r.fix)));
function showCheck(rows, title) {
  const bad = rows.filter(r => r.state === 'bad').length;
  $('#chkTitle').textContent = title || (bad === rows.length ? (bad > 1 ? 'These files won\'t work' : 'This file won\'t work') : `${bad} of ${rows.length} files won't work`);
  $('#chkList').replaceChildren(...rows.map(checkRow));
  if (!$('#chkDlg').open) $('#chkDlg').showModal();
}
const badRow = (file, id) => ({ name: file.name, state: 'bad', text: `This is ${id.label}.`, fix: id.fix });
$('#chkClose').onclick = () => $('#chkDlg').close();
$('#helpFormats').replaceChildren(...Object.entries(ACCEPTED).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
for (const d of document.querySelectorAll('[data-help]')) d.addEventListener('click', () => $('#helpDlg').showModal());
$('#helpClose').onclick = () => $('#helpDlg').close();

/* ---- packs in any archive ---- */
async function loadArchive(file) {                 // zip has its own fast reader; everything else goes through libarchive
  const id = await identify(file);
  if (id.label === 'zip') {
    if (await zipLocked(file)) throw Object.assign(new Error('locked'), { fix: 'It has a password. Unzip it on your computer, then use "Choose folder".' });
    try { return await loadZip(file); } catch (e) { throw Object.assign(e, { fix: 'The zip is damaged or only partly downloaded. Download it again.' }); }
  }
  let ar;
  try {
    const { Archive } = await import('./libarchive.js');
    Archive.init({ workerUrl: new URL('worker-bundle.js', location.href).href });
    ar = await Archive.open(file);
    if (await ar.hasEncryptedData()) throw Object.assign(new Error('locked'), { fix: 'It has a password. Unpack it on your computer, then use "Choose folder".' });
    await ar.extractFiles();
    const groups = new Map();
    for (const { file: f, path } of await ar.getFilesArray()) {
      if (path.includes('__MACOSX') || f.name.startsWith('._')) continue;
      if (!groups.has(path)) groups.set(path, new Map());
      groups.get(path).set(f.name, async () => f);
    }
    return await addGroups(groups);
  } catch (e) { console.warn('unpack failed', e); throw e.fix ? e : /passphrase|password|encrypt/i.test(String(e?.message || e)) ? Object.assign(new Error('locked'), { fix: 'It has a password. Unpack it on your computer, then use "Choose folder".' }) : Object.assign(new Error(String(e?.message || e)), { fix: `I couldn't unpack this ${id.label}. It may be damaged. Unpack it on your computer, then use "Choose folder".` }); }
  finally { try { await ar?.close(); } catch {} }
}
async function zipLocked(file) { const h = new Uint8Array(await file.slice(0, 8).arrayBuffer()); return (h[6] & 1) === 1; }

async function readPackFiles(files, msgEl) {
  const out = [], rows = [], list = [...files], kinds = await Promise.all(list.map(identify));
  // loose files picked or dropped together (line files + their sounds) are a pack without a folder
  if (kinds.some(k => k.kind === 'text') && kinds.some(k => k.kind === 'audio')) {
    const p = await loadFolder(list); if (p.length) return p;
  }
  for (const [i, f] of list.entries()) {
    const id = kinds[i];
    if (id.kind === 'bad') { rows.push(badRow(f, id)); continue; }
    if (id.kind !== 'archive') { rows.push({ name: f.name, state: 'bad', text: `This is a ${id.label} file, not a pack.`, fix: id.kind === 'video' || id.kind === 'audio' ? 'Open it in the Editor to turn it into a pack.' : 'A pack comes as a ZIP, 7Z or RAR, or as a folder.' }); continue; }
    msgEl.textContent = `Reading ${f.name}…`;
    try {
      const got = await loadArchive(f); out.push(...got);
      rows.push(got.length ? { name: f.name, state: 'ok', text: `Pack loaded: ${got.map(p => p.title).join(', ')}` } : { name: f.name, state: 'bad', text: 'There is no dub pack inside.', fix: 'A pack has line files (01_Name.ini or .txt) next to their sounds (01_Name.wav). If there\'s another zip inside, unpack this one first.' });
    } catch (e) { console.error(e); rows.push({ name: f.name, state: 'bad', text: 'I couldn\'t open this.', fix: e.fix || e.message }); }
  }
  msgEl.textContent = '';
  if (rows.some(r => r.state === 'bad')) showCheck(rows);
  return out;
}

/* ---- pack check: looks through a loaded pack and lists what won't work ---- */
async function checkPack(p) {
  const rows = [], add = (state, name, text, fix) => rows.push({ state, name, text, fix });
  if (!p.video) add('warn', 'No video', 'The line pictures play as a slideshow instead.');
  else {
    const id = await identify(new File([await p.video.get()], p.video.name));
    if (id.kind === 'bad') add('bad', p.video.name, `The video is ${id.label}.`, 'The line pictures play instead. ' + id.fix);
    else if (!/^(MP4|MOV|WebM|OGV)$/.test(id.label)) add(canConvert() ? 'fixed' : 'bad', p.video.name, canConvert() ? `${id.label} video: it gets converted on each computer first.` : `This browser can't play ${id.label} here.`);
  }
  if (!p.backing) add('warn', 'No music track', 'Only the voices will be heard.');
  const quiet = [], broken = [], untimed = p.lines.filter(l => !l.ts.length);
  await Promise.all(p.lines.map(async l => {
    if (!l.audio) return quiet.push(l.id);
    if (l.slice) return;
    const id = await identify(new File([await l.audio.get()], l.audio.name));
    if (id.kind !== 'audio' && id.kind !== 'video') broken.push(`${l.audio.name} (${id.label})`);
  }));
  const some = a => a.slice(0, 5).join(', ') + (a.length > 5 ? ` and ${a.length - 5} more` : '');
  if (broken.length) add('bad', `${broken.length} sound file${broken.length > 1 ? 's' : ''} won't play`, some(broken), 'You can still record those lines.');
  if (quiet.length) add('warn', `${quiet.length} line${quiet.length > 1 ? 's have' : ' has'} no original voice`, some(quiet), 'You can still record them, but there is nothing to compare with.');
  if (untimed.length) add('bad', `${untimed.length} line${untimed.length > 1 ? 's have' : ' has'} no time in the video`, some(untimed.map(l => l.id)), 'They won\'t be heard in the premiere. Set their time in the Editor.');
  if (p.dupes?.length) add('fixed', `${p.dupes.length} repeated line${p.dupes.length > 1 ? 's' : ''} removed`, some(p.dupes));
  return rows;
}
async function renderPackCheck() {
  const p = S.pack, box = $('#packCheck'); if (!p) { box.hidden = true; return; }
  const rows = await (p.check ||= checkPack(p)).catch(e => { console.warn(e); return []; }); if (S.pack !== p) return;
  const bad = rows.filter(r => r.state === 'bad').length;
  box.hidden = false; box.className = 'packcheck ' + (bad ? 'bad' : 'ok'); box.open = !!bad;
  box.replaceChildren(el('summary', {}, bad ? `Pack check: ${bad} problem${bad > 1 ? 's' : ''}` : rows.length ? 'Pack check: ready to play, with notes' : 'Pack check: everything works'), el('ul', { class: 'checks' }, rows.length ? rows.map(checkRow) : el('li', {}, 'Video, music and every line are fine.')));
}

/* ---- one door for everything: drop or choose any file and it goes to the right place ---- */
async function openAnything(files) {
  files = [...files]; if (!files.length) return;
  if (S.screen === 'record' || S.screen === 'premiere' || (S.screen === 'lobby' && S.pack)) return toast('Leave this game first to open another file.');
  const ids = await Promise.all(files.map(identify)), first = k => files[ids.findIndex(i => i.kind === k)];
  const media = first('video') || first('audio');
  if (S.screen === 'maker' && MK.file && first('subs')) return mkSubsFile(first('subs'));
  if (media && !first('archive') && !first('text')) { const m = ids[files.indexOf(media)]; if (files.length > 1) toast(`Opening ${media.name}. The editor takes one ${m.kind === 'video' ? 'video' : 'file'} at a time.`); if (S.screen !== 'maker') go('maker'); mkClose(); return mkLoad(media); }
  if (first('subs') && !first('archive')) return showCheck([{ name: first('subs').name, state: 'warn', text: 'These are subtitles.', fix: 'Open the video in the Editor first, then add them there.' }], 'Open the video first');
  if (S.screen === 'maker') { const a = first('archive'); return a ? mkOpenPack(a) : showCheck(files.map((f, i) => badRow(f, ids[i].kind === 'bad' ? ids[i] : { label: `a ${ids[i].label}`, fix: 'Pick a video, a sound file or a pack.' }))); }
  if (S.screen === 'lobby') return guestGotPacks(await readPackFiles(files, $('#loadMsg2')));
  if (needName() && first('archive')) return;
  hostGotPacks(await readPackFiles(files, $('#loadMsg')));
}
{ let depth = 0; const veil = $('#veil'), hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; veil.hidden = false; } });
  addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; veil.hidden = true; } });
  addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('drop', async e => {
    if (!hasFiles(e)) return; e.preventDefault(); depth = 0; veil.hidden = true;
    const items = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), files = [...e.dataTransfer.files];
    if (!items.some(i => i.isDirectory)) return openAnything(files);
    const out = [];                                // a dropped folder: collect everything inside
    const walk = async (en, path) => {
      if (en.isFile) { const f = await new Promise((r, j) => en.file(r, j)); Object.defineProperty(f, 'webkitRelativePath', { value: path + f.name }); out.push(f); return; }
      const rd = en.createReader(); for (;;) { const part = await new Promise((r, j) => rd.readEntries(r, j)); if (!part.length) break; for (const x of part) await walk(x, path + en.name + '/'); }
    };
    try { for (const i of items) await walk(i, ''); } catch (err) { console.warn(err); }
    const packs = await loadFolder(out);
    if (!packs.length) return showCheck([{ name: items[0].name, state: 'bad', text: 'There is no dub pack in this folder.', fix: 'A pack has line files (01_Name.ini or .txt) next to their sounds (01_Name.wav).' }]);
    if (S.screen === 'lobby') guestGotPacks(packs); else if (S.screen === 'maker') mkFromPack(packs[0]); else if (!needName()) hostGotPacks(packs);
  });
}
