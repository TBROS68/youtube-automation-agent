// One idea -> one script per platform, sized for that platform's length in the niche profile.
// The hook is a complete Vietnamese sentence from the niche templates with a short keyword slot, never cut with "…".
// The body is the idea's own content. The video is a sequence of lumreels starter scenes (10 s each, one per beat),
// each stretched at most 1.5x.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkText, addDisclaimer } = require('./safety');

const STUDIO = path.join(__dirname, '..', '..', 'studio');
const PLATFORMS = ['tiktok', 'instagram', 'x', 'youtube'];
const LIMITS = { title: 48, line: 64, lines: 4, cta: 44 }; // lumreels STARTER_LIMITS
const SCENE_SEC = 10;
const MAX_STRETCH = 1.5;
const SLOT_MAX = 20;
const STYLES = ['poster', 'terminal', 'chat'];

const len = s => [...s].length;
const clean = s => String(s || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
const fits = (s, n) => len(s) <= n && !s.includes('…');

// Cut at a word boundary, never adding "…".
function cutWords(s, n) {
  s = clean(s);
  if (len(s) <= n) return s;
  let out = '';
  for (const w of s.split(' ')) {
    const next = out ? out + ' ' + w : w;
    if (len(next) > n) break;
    out = next;
  }
  return out;
}

const KEYWORDS = ['stablecoin', 'bitcoin', 'ethereum', 'restaking', 'lending vault', 'layer 2', 'wallet', 'defi', 'crypto', 'chatgpt', 'ai agent', 'ai tool', 'ai tools', 'ai'];
const LEAD = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'new', 'how', 'why']);

// Short keyword for the hook slot: a $ticker, a short topic as is, else the first words of the topic.
function slotOf(idea) {
  const text = clean(idea.topic) + ' ' + clean(idea.angle);
  const ticker = /\$[A-Za-z][A-Za-z0-9]{1,9}\b/.exec(text);
  if (ticker) return ticker[0];
  let topic = clean(idea.topic).replace(/^#/, '').replace(/\s*\([^)]*\)\s*$/, '');
  if (len(topic) <= SLOT_MAX) return topic;
  const known = KEYWORDS.find(k => new RegExp('(^|[^a-z0-9])' + k + 's?($|[^a-z0-9])', 'i').exec(topic));
  if (known) {
    const m = new RegExp(known + 's?', 'i').exec(topic);
    return m[0];
  }
  const words = topic.split(' ');
  while (words.length > 1 && LEAD.has(words[0].toLowerCase())) words.shift();
  return cutWords(words.join(' '), SLOT_MAX) || [...words[0]].slice(0, SLOT_MAX).join('');
}

const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// A hook template must read as a full sentence once the slot is filled: the slot cannot follow a dangling word
// ("Ví này vừa {topic}", "Sai lầm phổ biến khi {topic}") and the template cannot end on one.
const DANGLING = new Set(['vừa', 'khi', 'và', 'của', 'cho', 'với', 'để', 'là', 'thay', 'bị', 'được', 'sẽ', 'đã', 'đang',
  'rất', 'các', 'những', 'một', 'trong', 'từ', 'đến', 'về', 'như', 'hay', 'hoặc', 'nếu', 'vì', 'mà', 'thì', 'còn', 'cũng']);

function completeTemplate(t) {
  t = clean(t);
  if (!t.includes('{topic}')) return false;
  const words = t.replace(/[?!.,:;]+$/, '').split(' ');
  if (DANGLING.has(words[words.length - 1].toLowerCase())) return false;
  const before = /(\S+)\s+\{topic\}/.exec(t);
  if (before && ['vừa', 'khi', 'thay', 'đang', 'sẽ', 'đã', 'bị', 'được'].includes(before[1].toLowerCase())) return false;
  return true;
}

const FALLBACK_TEMPLATES = ['Vì sao {topic} được chú ý tuần này?', 'Điều gì đang xảy ra với {topic}?'];

// Vietnamese beats for ideas whose text is not Vietnamese, so no English fragment is ever shown.
const EN_BEATS = [
  'Điều gì đang xảy ra với {kw}?',
  'Vì sao {kw} được chú ý tuần này?',
  'Cần biết gì trước khi tìm hiểu {kw}?',
  'Những điểm chính về {kw}'
];

// Keep a hook that is already a short Vietnamese sentence and does not paste in a non-Vietnamese topic.
// Otherwise fill the chosen niche template with the slot; if it does not fit the title, use a shorter template.
function buildHook(idea, niche) {
  const given = clean(idea.hook);
  const topic = clean(idea.topic).replace(/^#/, '');
  const pasted = topic && !VI.test(topic) && given.toLowerCase().includes(topic.toLowerCase());
  if (!idea.hookTemplate && given && VI.test(given) && fits(given, LIMITS.title) && !pasted) return given;

  let slot = slotOf(idea);
  const templates = [];
  if (idea.hookTemplate) templates.push(idea.hookTemplate);
  for (const t of niche.hookTemplates || []) if (!templates.includes(t)) templates.push(t);
  const usable = templates.filter(completeTemplate);
  for (const t of FALLBACK_TEMPLATES) if (!usable.includes(t)) usable.push(t);
  for (;;) {
    const filled = usable.map(t => clean(t.replace(/\{topic\}/g, slot)));
    const preferred = filled[0];
    if (fits(preferred, LIMITS.title)) return preferred;
    const shorter = filled.find(s => fits(s, LIMITS.title));
    if (shorter) return shorter;
    const cut = cutWords(slot, len(slot) - 1);
    if (!cut) return cutWords(filled.sort((a, b) => len(a) - len(b))[0], LIMITS.title);
    slot = cut;
  }
}

const isVietnamese = idea => VI.test(clean(idea.topic) + ' ' + clean(idea.angle));

// Body beats. Vietnamese ideas: their own sentences, whole. Other ideas: Vietnamese beat templates with the keyword.
function bodyLines(idea) {
  if (!isVietnamese(idea)) {
    const kw = slotOf(idea);
    return EN_BEATS.map(t => t.replace('{kw}', kw));
  }
  const angle = clean(idea.angle);
  const topic = clean(idea.topic).replace(/^#/, '').replace(/\s*\([^)]*\)\s*$/, '');
  const split = s => s.split(/(?<=[.!?])\s+|\s*[;\n]\s*/).map(x => x.replace(/[.!?]+$/, '').trim()).filter(Boolean);
  const parts = [];
  if (topic) parts.push(...split(topic));
  // Competitor angles describe shot structure ("hook 76s, 1 shots, ..."), not content.
  if (angle && !/^hook [\d.]+s,/.test(angle)) parts.push(...split(angle));
  const lines = [];
  for (const p of parts) {
    if (len(p) > LIMITS.line) continue; // never cut a sentence mid-phrase
    if (!lines.some(l => l.toLowerCase() === p.toLowerCase())) lines.push(p);
  }
  return lines;
}

const POINTS = { instagram: 2, x: 3, youtube: 3, tiktok: 4 };

function makeVariant(idea, niche, platform, { lang = niche.lang } = {}) {
  if (!PLATFORMS.includes(platform)) throw new Error('unknown platform: ' + platform);
  const [min, max] = niche.lengths[platform];
  const hook = buildHook(idea, niche);
  const all = bodyLines(idea).filter(l => l !== hook);
  const lines = all.slice(0, POINTS[platform]);
  const follow = 'Theo dõi để xem thêm';
  const endCta = cutWords(niche.disclaimer || follow, LIMITS.cta);

  // Beats: hook, each body line, closing line. One starter scene per beat.
  const minScenes = Math.ceil(min / (SCENE_SEC * MAX_STRETCH));
  const wantScenes = Math.max(minScenes, Math.round(((min + max) / 2) / SCENE_SEC));
  for (let i = lines.length; i < all.length && lines.length < LIMITS.lines && 2 + lines.length < wantScenes; i++) lines.push(all[i]);
  // Not enough beats for the platform minimum: add Vietnamese keyword beats, never fragments.
  const kw = slotOf(idea);
  for (const t of EN_BEATS) {
    if (2 + lines.length >= minScenes || lines.length >= LIMITS.lines) break;
    const l = t.replace('{kw}', kw);
    if (l !== hook && !lines.includes(l)) lines.push(l);
  }

  const fallback = lines[0] || kw || hook;
  const beats = [
    { title: hook, lines: [lines[0] || fallback], cta: follow },
    ...lines.map(l => ({ title: hook, lines: [l], cta: follow })),
    { title: hook, lines: [lines[lines.length - 1] || fallback], cta: endCta }
  ];
  const scenes = beats.length;
  const mid = Math.round((min + max) / 2);
  const targetSec = Math.min(mid, max, Math.floor(scenes * SCENE_SEC * MAX_STRETCH));

  const v = { platform, targetSec, title: hook, lines, cta: endCta, hook, scenes: beats };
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

const safe = s => String(s).replace(/\|/g, ' ');

async function renderScene(styleId, scene, lang, sec, voice) {
  // 'auto' keeps the starter default (no narration).
  const out = await runLumreels(['make', '--starter', styleId, '--title', safe(scene.title), '--lines', scene.lines.map(safe).join('|'),
    '--cta', safe(scene.cta), '--lang', lang === 'en' ? 'en' : 'vi',
    ...(voice && voice !== 'auto' ? ['--voice', voice] : []), '--json']);
  const job = JSON.parse(out);
  if (job.status !== 'done') throw new Error(`lumreels job ${job.id}: ${job.status} ${job.error || ''}`);
  const dir = path.join(STUDIO, 'jobs', job.id);
  if (Math.abs(sec - job.durationS) > 0.01) {
    stretchScene(dir, sec);
    const again = JSON.parse(await runLumreels(['render', job.id, '--json']));
    if (again.status !== 'done') throw new Error(`lumreels render ${job.id}: ${again.status} ${again.error || ''}`);
  }
  return path.join(dir, 'out.mp4');
}

// Render a variant as a sequence of starter scenes, one per beat. Returns { mp4, jobId }.
async function renderVariant(styleId, v) {
  const scenes = v.scenes || [{ title: v.title, lines: v.lines, cta: v.cta }];
  const sec = Math.round((v.targetSec / scenes.length) * 100) / 100;
  const start = Math.max(0, STYLES.indexOf(styleId));
  const files = [];
  for (let i = 0; i < scenes.length; i++) {
    files.push(await renderScene(STYLES[(start + i) % STYLES.length], scenes[i], v.lang, sec, v.voice));
  }
  if (files.length === 1) return { jobId: path.basename(path.dirname(files[0])), mp4: files[0] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-variant-'));
  const list = path.join(dir, 'list.txt');
  fs.writeFileSync(list, files.map(f => `file '${f.replace(/'/g, "'\\\\''")}'`).join('\n'));
  const mp4 = path.join(dir, 'out.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', mp4]);
  return { jobId: files.map(f => path.basename(path.dirname(f))).join(','), mp4 };
}

module.exports = { makeVariant, renderVariant, stretchScene, buildHook, slotOf, completeTemplate, PLATFORMS };
