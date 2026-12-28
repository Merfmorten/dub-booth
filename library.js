'use strict';
/* ================================================================
   LIBRARY: packs you've played and dubs you've recorded stay in this browser (IndexedDB),
   and the host can hand the pack to friends directly, so nobody has to hunt for the same zip.
   ================================================================ */
function libDb(name, mode, fn) {
  return new Promise((res, rej) => {
    const o = indexedDB.open('dubbooth-library', 1);
    o.onupgradeneeded = () => { o.result.createObjectStore('packs', { keyPath: 'fp' }); o.result.createObjectStore('dubs', { keyPath: 'id' }); };
    o.onerror = () => rej(o.error);
    o.onsuccess = () => {
      const db = o.result, tx = db.transaction(name, mode), q = fn(tx.objectStore(name));
      tx.oncomplete = () => { db.close(); res(q?.result); };
      tx.onerror = tx.onabort = () => { db.close(); rej(tx.error); };
    };
  });
}
const libAll = async name => { try { return (await libDb(name, 'readonly', s => s.getAll())).sort((a, b) => b.when - a.when); } catch (e) { console.warn(e); return []; } };
const libDel = (name, key) => libDb(name, 'readwrite', s => s.delete(key)).catch(e => console.warn(e));

/* ---- packs ---- */
function packZip(p) {                              // the pack as one zip, whether it came from a zip, a folder or a friend
  return p.zip ||= p.zipFile ? Promise.resolve(p.zipFile) : (async () => {
    const dir = p.title.replace(/[\/:*?<>|\\]/g, '').trim() || 'pack', entries = [];
    for (const [name, get] of p.files) entries.push([`${dir}/${name}`, await get()]);
    return makeZip(entries);
  })().catch(e => { p.zip = null; throw e; });
}
async function rememberPack(p) {
  try {
    if (await libDb('packs', 'readonly', s => s.getKey(p.fp))) return;
    const zip = await packZip(p);
    const icon = p.iconUrl ? await (await fetch(p.iconUrl)).blob() : null;
    navigator.storage?.persist?.().catch(() => {});
    await libDb('packs', 'readwrite', s => s.put({ fp: p.fp, title: p.title, lines: p.lines.length, actors: p.characters.length, zip, icon, when: Date.now() }));
  } catch (e) { console.warn('pack not saved', e); toast('Couldn\'t save this pack in your browser (probably not enough space). It still works for this game.', 6000); }
}
async function savedPack(fp) {
  const have = S.packs.find(p => p.fp === fp); if (have) return have;
  const row = await libDb('packs', 'readonly', s => s.get(fp)).catch(() => null); if (!row) return null;
  const packs = await loadZip(new File([row.zip], row.title + '.zip'));
  return packs.find(p => p.fp === fp) || (packs.length === 1 ? packs[0] : null);   // saved before a fix that changed its fingerprint
}

/* ---- dubs: every take of a game, saved as you go ---- */
let dubTimer = null;
function saveDubSoon() { clearTimeout(dubTimer); dubTimer = setTimeout(saveDub, 600); }
async function saveDub() {
  clearTimeout(dubTimer); dubTimer = null;
  const p = S.pack, takes = p?.lines.filter(l => l.take); if (!takes?.length) return;
  S.dubId ||= Date.now().toString(36) + randCode();
  const pcm = b => b && bufToPcm(b);
  try {
    await libDb('dubs', 'readwrite', s => s.put({
      id: S.dubId, fp: p.fp, title: p.title, when: Date.now(), total: p.lines.length, me: S.me.id, myRoles: Object.keys(S.roles).filter(c => S.roles[c] === S.me.id),
      takes: takes.map(l => ({ line: l.id, pid: l.take.pid, name: l.take.name, judges: l.take.judges, fx: l.take.fx, vol: l.take.vol, nudge: l.take.nudge, buf: pcm(l.take.buf), raw: pcm(l.take.raw) })),
    }));
  } catch (e) { console.warn('dub not saved', e); }
}
async function openDub(d) {
  if (needName()) return;
  const p = await savedPack(d.fp).catch(e => { console.warn(e); return null; });   // missing or unreadable
  if (!p) return toast(`Load the pack "${d.title}" again, then open this dub.`, 6000);
  hostPack(p);
  S.dubId = d.id;
  const me = id => id === d.me ? 'host' : id === 'host' ? 'was-host' : id;     // a dub from a friend's room: you're the host now
  for (const c of d.myRoles || []) if (p.characters.includes(c)) S.roles[c] = 'host';
  ac();
  for (const t of d.takes) {
    const l = p.lines.find(x => x.id === t.line); if (!l) continue;
    l.take = { buf: pcmToBuf(t.buf.pcm, t.buf.sr), raw: t.raw ? pcmToBuf(t.raw.pcm, t.raw.sr) : null, fx: t.fx, vol: t.vol, nudge: t.nudge, pid: me(t.pid), name: t.name, judges: t.judges };
    l.takes = l.take.pid === 'host' ? [l.take] : [];
  }
  setPhase('record');
}
const libUrls = [];
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
async function renderLibrary() {
  const [packs, dubs] = await Promise.all([libAll('packs'), libAll('dubs')]);
  const icons = new Map(packs.map(p => [p.fp, p.icon]));
  for (const u of libUrls.splice(0)) URL.revokeObjectURL(u);
  const card = (icon, title, meta, open, label, del) => {
    const url = icon && URL.createObjectURL(icon); if (url) libUrls.push(url);
    return el('li', { onclick: open }, el('div', { class: 'thumb', style: url ? `background-image:url("${url}")` : '' }), el('div', { class: 'body' }, el('b', {}, title), el('span', { class: 'meta' }, meta),
      el('div', { class: 'row' }, el('button', { class: 'primary' }, label), el('button', { title: `Delete ${title}`, onclick: e => { e.stopPropagation(); if (confirm(`Delete "${title}" from this browser?`)) del().then(renderLibrary); } }, 'Delete'))));
  };
  $('#library').hidden = !packs.length && !dubs.length;
  $('#libPacks').replaceChildren(...packs.map(p => card(p.icon, p.title, `${p.lines} lines, ${p.actors} character${p.actors > 1 ? 's' : ''}, ${(p.zip.size / 1e6).toFixed(0)} MB`,
    async () => { if (needName()) return; try { const q = await savedPack(p.fp); if (q) hostPack(q); else toast('That saved pack is damaged. Load it again.'); } catch (e) { console.error(e); toast('Couldn\'t open that pack.'); } }, 'Play', () => libDel('packs', p.fp))),
    packs.length ? '' : el('li', { class: 'none' }, 'Packs you play show up here.'));
  $('#libDubs').replaceChildren(...dubs.map(d => card(icons.get(d.fp), d.title, `${d.takes.length} of ${d.total} lines, ${ago(d.when)}`, () => openDub(d), 'Continue', () => libDel('dubs', d.id))),
    dubs.length ? '' : el('li', { class: 'none' }, 'Your recordings are saved here as you go.'));
}

/* ---- sending the pack to friends ----
   The guest asks for pieces and the host answers; a few requests are always on the way, so it's fast without flooding the line. */
const CHUNK = 64 * 1024, IN_FLIGHT = 12;
function servePack(conn) {
  conn.on('data', async m => {
    try {
      if (!S.pack || !m) return;
      const p = S.pack, zip = await packZip(p);
      if (m.t === 'packinfo') sendTo(conn, { t: 'packinfo', size: zip.size, fp: p.fp });
      else if (m.t === 'chunk' && Number.isInteger(m.i) && m.i >= 0 && m.i * CHUNK < zip.size && m.fp === p.fp) sendTo(conn, { t: 'chunk', i: m.i, data: await zip.slice(m.i * CHUNK, (m.i + 1) * CHUNK).arrayBuffer() });
    } catch (e) { console.warn('sending pack failed', e); sendTo(conn, { t: 'packfail' }); }
  });
}
let packGet = null;                                // the running download, if any
function fetchPack(onPct) {
  const fp = S.hostPack.fp, conn = NET.peer.connect(NET.hostConn.peer, { reliable: true, label: 'pack' });
  return new Promise((res, rej) => {
    let parts = [], next = 0, got = 0, n = 0, quiet;
    const stop = err => { clearTimeout(quiet); packGet = null; try { conn.close(); } catch {} if (err) rej(new Error(err)); };
    const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => stop('the connection went quiet'), 30000); };
    const ask = () => { if (next < n) sendTo(conn, { t: 'chunk', i: next++, fp }); };
    packGet = { cancel: () => stop('cancelled') };
    alive();
    conn.on('open', () => sendTo(conn, { t: 'packinfo' }));
    conn.on('error', () => stop('the connection failed')); conn.on('close', () => got < (n || 1) && stop('the host went away'));
    conn.on('data', m => {
      alive();
      if (m.t === 'packfail') return stop('the host couldn\'t read the pack');
      if (m.t === 'packinfo') {
        if (m.fp !== fp) return stop('the host changed packs');
        n = Math.ceil(m.size / CHUNK); parts = new Array(n);
        for (let i = 0; i < IN_FLIGHT; i++) ask();
      } else if (m.t === 'chunk' && m.i < n && !parts[m.i]) {
        parts[m.i] = new Blob([m.data]); got++; onPct(Math.round(got / n * 100));   // blobs, so big packs don't sit in memory
        if (got === n) { stop(); res(new File(parts, S.hostPack.title + '.zip')); } else ask();
      }
    });
  });
}
$('#getPack').onclick = async () => {
  if (packGet) return packGet.cancel();
  const b = $('#getPack'), msg = $('#loadMsg2'), want = S.hostPack.fp;
  b.textContent = 'Cancel'; msg.textContent = 'Asking the host for the pack…';
  try {
    const file = await fetchPack(p => { msg.textContent = `Getting the pack from ${nameOf('host')}… ${p}%`; });
    const p = (await loadZip(file)).find(x => x.fp === want);
    if (!p) throw new Error('it arrived damaged');
    msg.textContent = '';
    usePack(p); toast('Got the pack!'); onStateChanged(true); renderLobby();
  } catch (e) { console.warn(e); msg.textContent = e.message === 'cancelled' ? '' : `Couldn't get the pack: ${e.message}. Try again, or load the zip yourself.`; }
  b.textContent = 'Get it from the host';
};

/* ---- leaving / removing ---- */
async function leaveGame(why = '') {
  if (dubTimer) await saveDub();
  S.leaving = true;
  if (why) try { sessionStorage.setItem('dubbooth-msg', why); } catch {}
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
}
$('#leaveBtn').onclick = () => { if (recState === 'idle' && confirm(S.isHost && S.players.length > 1 ? 'Leave? This ends the game for everyone. Your takes are saved.' : 'Leave this game? Your takes are saved.')) leaveGame(); };
function kickPlayer(p) {
  if (!confirm(`Remove ${p.name} from the game?`)) return;
  const c = NET.conns.get(p.id);
  NET.conns.delete(p.id);
  S.players = S.players.filter(x => x !== p);
  for (const ch in S.roles) if (S.roles[ch] === p.id) delete S.roles[ch];
  if (c) { sendTo(c, { t: 'kicked' }); setTimeout(() => c.close(), 500); }
  broadcastState();
}
try { const m = sessionStorage.getItem('dubbooth-msg'); if (m) { sessionStorage.removeItem('dubbooth-msg'); toast(m, 6000); } } catch {}
