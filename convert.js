'use strict';
/* ================================================================
   VIDEO CONVERTER: turns videos a browser can't play (mkv, avi, wmv, flv, HEVC .mov, ...)
   into an .mp4 that works for everyone. Runs on your own computer; the video is never uploaded.
   The converter itself (ffmpeg, GPL, ~35 MB) is only downloaded the first time it's needed.
   ================================================================ */
const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'wmv', 'asf', 'flv', 'f4v', 'mpg', 'mpeg', 'mpe', 'm2v', 'vob', 'ts', 'mts', 'm2ts', '3gp', '3g2', 'ogv', 'ogg', 'ogm', 'divx', 'rm', 'rmvb', 'mxf', 'gif', 'mjpeg', 'mjpg', 'dv', 'y4m', 'ivf', 'nut', 'wtv', 'amv', 'dat', 'mod', 'tod', 'qt', 'm4s', 'h264', '264', 'h265', 'hevc'];
const SAFE_EXT = ['mp4', 'm4v', 'webm', 'mov'];      // containers every modern browser opens (if the codec inside is fine)
const extOf = name => (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

const CORE_VER = '0.13.0';
const CORE_HOSTS = ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/'].map(h => `${h}@ffmpeg/core@${CORE_VER}/dist/umd/`);
const CORE_FILES = {                                  // name -> [type, sha256, size]: a changed or broken download is refused
  'ffmpeg-core.js': ['text/javascript', '620c14438d1c05ca7dab489417b64fb272218b985921e5ab8b0a725d94117505', 114283],
  'ffmpeg-core.wasm': ['application/wasm', '835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996', 34716119],
};
const canConvert = () => location.protocol !== 'file:' && typeof WebAssembly === 'object' && !!window.crypto?.subtle;

async function fetchCore(name, onPct) {
  const [type, sha, size] = CORE_FILES[name];
  let err;
  for (const host of CORE_HOSTS) {
    try {
      const r = await fetch(host + name);
      if (!r.ok) throw new Error(`${r.status} from ${host}`);
      const parts = [], rd = r.body.getReader(); let got = 0;
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onPct?.(Math.min(99, Math.round(got / size * 100))); }
      const blob = new Blob(parts, { type });
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
      if (hex !== sha) throw new Error(`${name} doesn't match its fingerprint`);
      return URL.createObjectURL(blob);
    } catch (e) { err = e; console.warn('converter download failed', e); }
  }
  throw err;
}
let coreUrls = null, ffLive = null, ffQueue = Promise.resolve();
async function startFF(onMsg) {
  if (!window.FFmpegWASM) await new Promise((res, rej) => document.head.append(el('script', { src: 'ffmpeg.js', onload: res, onerror: () => rej(new Error('ffmpeg.js is missing')) })));
  if (!coreUrls) {
    onMsg('Downloading the video converter (35 MB, first time only)…');
    const coreURL = await fetchCore('ffmpeg-core.js');
    coreUrls = { coreURL, wasmURL: await fetchCore('ffmpeg-core.wasm', p => onMsg(`Downloading the video converter… ${p}%`)) };
  }
  const ff = new FFmpegWASM.FFmpeg();
  await ff.load(coreUrls);
  return ff;
}
function cancelConvert() { ffLive?.cancel(); }

// file -> { file: an .mp4 every browser plays, subs: subtitle text found inside (or '') }. One at a time.
// opts: audioOnly (a sound file: gets a plain picture), cut { a, b } (keep only this part)
function convertVideo(file, onMsg = () => {}, opts = {}) {
  const run = ffQueue.then(() => convertNow(file, onMsg, opts));
  ffQueue = run.catch(() => {});
  return run;
}
// A sound file the browser can't read -> .wav
async function toWav(file) {
  const run = ffQueue.then(async () => {
    const ff = await startFF(() => {});
    try {
      await ff.writeFile('/a', new Uint8Array(await file.arrayBuffer()));
      if (await ff.exec(['-y', '-i', '/a', '-vn', '-ar', '44100', '/a.wav']) !== 0) throw new Error('not a sound file');
      return new Blob([await ff.readFile('/a.wav')], { type: 'audio/wav' });
    } finally { try { ff.terminate(); } catch {} }
  });
  ffQueue = run.catch(() => {});
  return run;
}
const fail = (msg, fix) => Object.assign(new Error(msg), { fix });
async function convertNow(file, onMsg, { audioOnly = false, cut = null } = {}) {
  const live = ffLive = { cancelled: false, ff: null, cancel() { this.cancelled = true; try { this.ff?.terminate(); } catch {} } };
  const check = () => { if (live.cancelled) throw new Error('cancelled'); };
  try {
    const ff = live.ff = await startFF(onMsg); check();
    let log = [], dur = 0, label = '';
    ff.on('log', ({ message }) => {
      log.push(message);
      const t = /time=(\d+):(\d+):([\d.]+)/.exec(message);
      if (t && dur && label) onMsg(`${label} ${Math.min(99, Math.round((t[1] * 3600 + t[2] * 60 + +t[3]) / dur * 100))}%`);
    });
    // the original is read straight from disk, so big files don't have to fit in memory twice
    await ff.createDir('/in');
    await ff.mount('WORKERFS', { blobs: [{ name: 'video', data: file }] }, '/in');
    const src = '/in/video';
    onMsg('Checking the video…');
    await ff.exec(['-hide_banner', '-i', src]); check();
    const info = log.join('\n'), d = /Duration: (\d+):(\d+):([\d.]+)/.exec(info);
    if (d) dur = d[1] * 3600 + d[2] * 60 + +d[3];
    const vid = /Stream #0.*Video: (?!mjpeg.*attached pic|png.*attached pic)(.*)/.exec(info)?.[1], aud = /Stream #0.*Audio: (.*)/.exec(info)?.[1];
    if (!vid && !aud) throw fail('nothing playable inside', whyFailed(info));
    if (!vid) audioOnly = true;                      // e.g. an .mp4 that only holds music
    if (audioOnly && !aud) throw fail('no sound inside', whyFailed(info));
    if (cut) dur = cut.b - cut.a;
    const copyV = !cut && !audioOnly && /^h264/.test(vid) && /yuvj?420p[,( ]/.test(vid), copyA = !cut && /^aac/.test(aud || '');
    const encode = async (v, a) => {
      log = [];
      const code = await ff.exec(['-hide_banner', '-y', ...(cut ? ['-ss', cut.a.toFixed(3)] : []), ...(audioOnly ? ['-f', 'lavfi', '-i', 'color=c=0x123039:s=640x360:r=10'] : []), '-i', src,
        ...(audioOnly ? ['-map', '0:v:0', '-map', '1:a:0', '-shortest'] : ['-map', '0:V:0', '-map', '0:a:0?']), '-sn', '-dn', ...(cut ? ['-t', dur.toFixed(3)] : []),
        ...(v ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-g', '60', '-vf', "scale='trunc(min(1280,iw*sar)/2)*2':-2,setsar=1", '-pix_fmt', 'yuv420p']),
        ...(a ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k', '-ac', '2']), '-movflags', '+faststart', '/out.mp4']);
      check();
      if (code !== 0) { live.why = log.slice(-30).join('\n'); console.warn('ffmpeg:', live.why); return null; }
      const data = await ff.readFile('/out.mp4');
      if (!data.length) return null;
      return new File([data], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' });
    };
    label = cut ? 'Cutting the video…' : audioOnly ? 'Making a video from the sound…' : copyV ? 'Repacking the video…' : 'Converting the video… (long videos take a while)';
    onMsg(label);
    let out = await encode(copyV, copyA);
    if (copyV && (!out || !(await playsHere(out)))) { check(); label = 'Converting the video…'; out = await encode(false, false); }
    if (!out) throw fail('the converter couldn\'t read it', whyFailed(live.why || info));
    let subs = '';
    label = '';
    if (/Stream #0.*Subtitle: (subrip|ass|ssa|mov_text|webvtt|text)/.test(info)) {
      try { if (await ff.exec(['-y', '-i', src, '-map', '0:s:0', '/subs.srt']) === 0) subs = new TextDecoder().decode(await ff.readFile('/subs.srt')); } catch (e) { console.warn(e); }
    }
    return { file: out, subs };
  } catch (e) { throw live.cancelled ? new Error('cancelled') : e; }
  finally { try { live.ff?.terminate(); } catch {} if (ffLive === live) ffLive = null; }   // gives the memory back
}

/* ---- can this file be used as it is? ---- */
function playsHere(file) {
  return new Promise(res => {
    const v = document.createElement('video'), url = URL.createObjectURL(file);
    let t;
    const done = ok => { clearTimeout(t); v.onloadeddata = v.onerror = null; v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); res(ok); };
    v.muted = true; v.preload = 'auto';
    v.onloadeddata = () => done(v.videoWidth > 0); v.onerror = () => done(false);
    t = setTimeout(() => done(v.readyState >= 2 && v.videoWidth > 0), 15000);
    v.src = url;
  });
}
// Looks at the file's index for codec names (the index sits at the start or the end of the file).
async function sniffVideo(file) {
  const N = 4e6, td = new TextDecoder('latin1');
  const s = td.decode(await file.slice(0, N).arrayBuffer()) + (file.size > N ? td.decode(await file.slice(Math.max(N, file.size - N)).arrayBuffer()) : '');
  return { hevc: /hvc1|hev1|V_MPEGH/.test(s), sound: /soun|A_[A-Z]{3}/.test(s) };
}
