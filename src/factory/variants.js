// One idea -> one script per platform, sized for that platform's length in the niche profile.
// Renders with lumreels offline starters (fixed 10 s), then stretches the starter timeline to the target length.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { checkText, addDisclaimer } = require('./safety');

const STUDIO = path.join(__dirname, '..', '..', 'studio');
const PLATFORMS = ['tiktok', 'instagram', 'x', 'youtube'];
const LIMITS = { title: 48, line: 64, lines: 4, cta: 44 }; // lumreels STARTER_LIMITS

const clip = (s, n) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if ([...s].length <= n) return s;
  const cut = [...s].slice(0, n - 1).join('');
  return (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut) + '…';
};

// Body points of an idea: its angle split into sentences, plus generic follow-ups when short.
function points(idea, lang) {
  const parts = String(idea.angle || '').split(/(?<=[.!?])\s+|\s*[;\n]\s*/).map(s => s.replace(/[.!?]+$/, '').trim()).filter(Boolean);
  const extra = lang === 'en'
    ? ['Why it matters now', 'What to check before you try', 'Save this for later']
    : ['Vì sao điều này đáng chú ý', 'Cần kiểm tra gì trước khi thử', 'Lưu lại để xem sau'];
  for (const e of extra) if (parts.length < 4) parts.push(e);
  return parts;
}

// Script for one platform. Longer platforms get more points.
function makeVariant(idea, niche, platform, { lang = niche.lang } = {}) {
  if (!PLATFORMS.includes(platform)) throw new Error('unknown platform: ' + platform);
  const [min, max] = niche.lengths[platform];
  const targetSec = Math.round((min + max) / 2);
  const hook = idea.hook || idea.topic;
  const all = points(idea, lang);
  const count = { instagram: 2, x: 3, youtube: 3, tiktok: 4 }[platform];
  const lines = all.slice(0, count).map(l => clip(l, LIMITS.line));
  let cta = lang === 'en' ? 'Follow for more' : 'Theo dõi để xem thêm';
  if (niche.disclaimer) cta = niche.disclaimer;
  const v = {
    platform,
    targetSec,
    title: clip(hook, LIMITS.title),
    lines,
    cta: clip(cta, LIMITS.cta),
    hook
  };
  v.script = [v.title, ...v.lines, v.cta].join('\n');
  const tags = niche.hashtags || [];
  v.caption = addDisclaimer([idea.topic, ...tags].join(' '), niche);
  v.hashtags = tags;
  const safety = checkText(v.script + '\n' + v.caption, niche);
  v.blocked = safety.ok ? null : safety.hits;
  return v;
}

function runLumreels(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(STUDIO, 'cli.mjs'), ...args], { cwd: STUDIO, timeout: 20 * 60 * 1000, maxBuffer: 10 << 20 },
      (err, stdout, stderr) => err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout));
  });
}

// Scale a starter scene from its 10 s timeline to `sec` seconds: text timings, composition and sfx.
function stretchScene(jobDir, sec) {
  const file = path.join(jobDir, 'scene', 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const m = /(<script id="lr-data" type="application\/json">)(.*?)(<\/script>)/s.exec(html);
  const data = JSON.parse(m[2]);
  const base = data.times.duration;
  if (sec === base) return;
  const k = sec / base;
  const r = x => Math.round(x * k * 100) / 100;
  for (const key of ['title', 'cta', 'gap']) data.times[key] = r(data.times[key]);
  data.times.lines = data.times.lines.map(r);
  data.times.duration = sec;
  html = html.slice(0, m.index + m[1].length) + JSON.stringify(data).replace(/</g, '\\u003c') + html.slice(m.index + m[1].length + m[2].length);
  html = html.replace(/data-duration="[\d.]+"/, `data-duration="${sec}"`).replace(/duration: [\d.]+, fps/, `duration: ${sec}, fps`);
  fs.writeFileSync(file, html);
  const audioFile = path.join(jobDir, 'scene', 'audio.json');
  const audio = JSON.parse(fs.readFileSync(audioFile, 'utf8'));
  for (const s of audio.sfx || []) s.t = r(s.t);
  fs.writeFileSync(audioFile, JSON.stringify(audio, null, 2));
}

// Render a variant. Returns { mp4, jobId }.
async function renderVariant(styleId, v) {
  const out = await runLumreels(['make', '--starter', styleId, '--title', v.title, '--lines', v.lines.join('|'),
    '--cta', v.cta, '--lang', v.lang === 'en' ? 'en' : 'vi', '--json']);
  const job = JSON.parse(out);
  if (job.status !== 'done') throw new Error(`lumreels job ${job.id}: ${job.status} ${job.error || ''}`);
  const dir = path.join(STUDIO, 'jobs', job.id);
  if (v.targetSec !== job.durationS) {
    stretchScene(dir, v.targetSec);
    const again = JSON.parse(await runLumreels(['render', job.id, '--json']));
    if (again.status !== 'done') throw new Error(`lumreels render ${job.id}: ${again.status} ${again.error || ''}`);
  }
  return { jobId: job.id, mp4: path.join(dir, 'out.mp4') };
}

module.exports = { makeVariant, renderVariant, stretchScene, PLATFORMS };
