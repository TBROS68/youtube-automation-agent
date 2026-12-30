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

const LEAD = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'new', 'how', 'why', 'what', '3', '5']);
// Words that end the subject noun phrase of an English headline: verbs, clause words, "now".
const STOP = new Set(['now', 'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'can', 'could', 'will', 'would',
  'may', 'might', 'should', 'do', 'does', 'did', 'that', 'which', 'who', 'why', 'how', 'when', 'you', 'we', 'they', 'it',
  'and', 'or', 'but', 'to', 'for', 'with', 'from', 'of', 'in', 'on', 'at', 'as', 'by', 'into', 'after', 'before',
  'turns', 'route', 'routes', 'hit', 'hits', 'pass', 'passes', 'remain', 'remains', 'turned', 'dropped', 'drop', 'drops',
  'becoming', 'become', 'spreading', 'spread', 'explained', 'compared', 'cite', 'cites', 'add', 'adds', 'got', 'gets',
  'replace', 'replaces', 'fill', 'fills', 'run', 'runs', 'make', 'makes', 'flipped', 'flip', 'track', 'tracks',
  'quietly', 'just', 'still', 'again', 'here']);
const TRAIL = new Set(['now', 'is', 'are', 'was', 'were', 'the', 'a', 'an', 'today', 'here']);
const VAGUE = new Set(['something', 'someone', 'people', 'things', 'thing', 'stuff', 'it']);

const stripPunct = s => s.replace(/^[\s"'“”‘’([{#]+|[\s"'“”‘’)\]}.,:;!?…]+$/g, '').trim();
const bare = w => w.toLowerCase().replace(/^[^\p{L}\p{N}$]+|[^\p{L}\p{N}]+$/gu, '');

function trimPhrase(words) {
  words = words.map(stripPunct).filter(Boolean);
  while (words.length > 1 && LEAD.has(bare(words[0]))) words.shift();
  while (words.length && TRAIL.has(bare(words[words.length - 1]))) words.pop();
  return words.join(' ');
}

// Keyword for the hook slot: a meaningful phrase from the topic (ticker, subject noun phrase), never cut by length.
// Returns null when no clean phrase is found; the hook is then a generic niche hook without a slot.
function slotOf(idea) {
  let topic = clean(idea.topic).replace(/^#/, '').replace(/\s*\([^)]*\)\s*$/, '');
  if (!topic) return null;
  const ticker = /^\$[A-Za-z][A-Za-z0-9]{1,9}\b/.exec(topic);
  if (ticker) return ticker[0];
  if (VI.test(topic)) {
    const t = trimPhrase(topic.split(' '));
    return t || null;
  }
  // "Onchain treasuries: how DAOs track runway" -> the part before the colon names the subject.
  const head = topic.split(/:\s+/)[0];
  const words = [];
  for (const w of head.split(' ')) {
    if (words.length && STOP.has(bare(w))) break;
    words.push(w);
    if (/[,;]$/.test(w)) break;
  }
  let phrase = trimPhrase(words);
  // "Automating email triage with an AI agent": the subject is the thing after "with".
  if (/^\p{L}+ing$/u.test(bare(head.split(' ')[0]))) {
    const m = /\bwith (?:a |an |the )?(.+)$/i.exec(topic);
    if (m) phrase = trimPhrase(m[1].split(' ').slice(0, 4));
  }
  // "3 things nobody tells you about MEV bots": the subject follows "about".
  if (!phrase || phrase.split(' ').some(w => VAGUE.has(bare(w)))) {
    const m = /\babout (?:a |an |the )?(.+)$/i.exec(topic);
    phrase = m ? trimPhrase(m[1].split(/:\s+/)[0].split(' ')) : '';
  }
  if (!phrase || phrase.split(' ').some(w => VAGUE.has(bare(w)))) return null;
  if (phrase.split(' ').length > 5) return null;
  const named = /\$|^\p{Lu}|\b(ai|defi|crypto|bitcoin|ethereum|stablecoin|restaking|wallet|layer 2)\b/iu.test(phrase);
  return named ? phrase : null;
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

// Generic hooks with no keyword slot, used when the topic gives no clean phrase.
const GENERIC_HOOKS = {
  'crypto-defi': ['Điều gì đang diễn ra trên thị trường crypto?', 'Có gì đáng chú ý trong crypto tuần này?'],
  'ai-tools': ['Công cụ AI nào đáng thử tuần này?', 'AI đang thay đổi cách làm việc ra sao?']
};
const GENERIC_DEFAULT = ['Điều gì đáng chú ý tuần này?'];
const genericHooks = niche => GENERIC_HOOKS[niche.id] || GENERIC_DEFAULT;

// Template and slot repeat a word ("Công cụ AI này làm AI tool"): skip that template.
function repeats(template, slot) {
  const words = x => x.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const tw = new Set(words(template.replace('{topic}', ' ')));
  return words(slot).some(w => tw.has(w) && (/\d/.test(w) ? w.length > 1 : /[a-z]/.test(w) || w.length > 2));
}

// Keep a hook that is already a short Vietnamese sentence and does not paste in a non-Vietnamese topic.
// Otherwise fill the chosen niche template with the slot; if it does not fit, use another template.
// The slot is never shortened; if no template fits it, use a generic hook.
// Returns { text, template }: template is the hook template actually filled, null when a ready hook or a generic hook is used.
function buildHookInfo(idea, niche) {
  const given = clean(idea.hook);
  const topic = clean(idea.topic).replace(/^#/, '');
  const pasted = topic && !VI.test(topic) && given.toLowerCase().includes(topic.toLowerCase());
  if (!idea.hookTemplate && given && VI.test(given) && fits(given, LIMITS.title) && !pasted) return { text: given, template: null };

  const slot = slotOf(idea);
  const generic = genericHooks(niche).find(h => fits(h, LIMITS.title));
  if (!slot) return { text: generic, template: null };
  const templates = [];
  if (idea.hookTemplate) templates.push(idea.hookTemplate);
  for (const t of niche.hookTemplates || []) if (!templates.includes(t)) templates.push(t);
  const usable = templates.filter(completeTemplate);
  for (const t of FALLBACK_TEMPLATES) if (!usable.includes(t)) usable.push(t);
  for (const t of usable) {
    if (repeats(t, slot)) continue;
    const filled = clean(t.replace(/\{topic\}/g, slot));
    if (fits(filled, LIMITS.title)) return { text: filled, template: t };
  }
  return { text: generic, template: null };
}

function buildHook(idea, niche) {
  return buildHookInfo(idea, niche).text;
}

// Body beats for a non-Vietnamese trend: the trend text itself, quoted whole (or whole clauses of it), the numbers it
// gives and the source handle, each in a short Vietnamese frame. Nothing is cut; no generic questions.
function trendLines(idea) {
  const text = clean(idea.angle && !/^hook [\d.]+s,/.test(idea.angle) && !/^[\d.]+[KM]? posts on TikTok$/.test(idea.angle) ? idea.angle : idea.topic)
    .replace(/^#/, '');
  const lines = [];
  const add = l => { if (l && len(l) <= LIMITS.line && !lines.includes(l)) lines.push(l); };
  const quoted = t => 'Xu hướng: "' + t + '"';
  if (len(quoted(text)) <= LIMITS.line) add(quoted(text));
  else if (len(text) <= LIMITS.line) add(text);
  else {
    for (const c of text.split(/\s*[:;,]\s*|\s+[-–]\s+/).map(x => x.trim()).filter(Boolean)) {
      if (len(quoted(c)) <= LIMITS.line && c.split(' ').length >= 3) add(quoted(c));
      else if (len(c) <= LIMITS.line && c.split(' ').length >= 3) add(c);
    }
  }
  const nums = text.match(/\$?\d[\d.,]*\s?(?:%|[KMB]\b|nghìn|triệu|tỷ)?/g) || [];
  for (const n of nums.map(x => x.trim())) if (!/^\d$/.test(n)) add('Con số trong xu hướng: ' + n);
  // Too long to quote whole: keep the closing phrase after its last preposition, whole, if it is a phrase of 2+ words.
  if (!lines.length) {
    const w = text.split(' ');
    let cut = -1;
    for (let i = 1; i < w.length - 1; i++) if (['for', 'through', 'from', 'with', 'into', 'about', 'of', 'on', 'in'].includes(w[i].toLowerCase())) cut = i;
    const tail = cut > 0 ? stripPunct(w.slice(cut + 1).join(' ')) : '';
    if (tail.split(' ').filter(Boolean).length >= 2) add('Nói về: ' + tail);
  }
  const posts = /^([\d.]+[KMB]?) posts on TikTok$/.exec(clean(idea.angle));
  if (posts) add('TikTok: ' + posts[1] + ' bài đăng');
  const h = /(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\//.exec(idea.sourceUrl || '');
  if (h && h[1] !== 'i') add(len('Nguồn: @' + h[1] + ' trên X') <= LIMITS.line ? 'Nguồn: @' + h[1] + ' trên X' : 'Nguồn: @' + h[1]);
  else if (/tiktok\.com/.test(idea.sourceUrl || '') && idea.angle) add('TikTok: ' + clean(idea.angle));
  const slot = slotOf(idea);
  if (slot) add('Chủ đề: ' + slot);
  return lines;
}

const isVietnamese = idea => VI.test(clean(idea.topic) + ' ' + clean(idea.angle));

// Body beats. Vietnamese ideas: their own sentences, whole. Other ideas: Vietnamese beat templates with the keyword.
function bodyLines(idea) {
  if (!isVietnamese(idea)) return trendLines(idea);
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
  const hookInfo = buildHookInfo(idea, niche);
  const hook = hookInfo.text;
  const all = bodyLines(idea).filter(l => l !== hook);
  const lines = all.slice(0, POINTS[platform]);
  const follow = 'Theo dõi để xem thêm';
  const endCta = cutWords(niche.disclaimer || follow, LIMITS.cta);

  // Beats: hook, each body line, closing line. One starter scene per beat.
  const minScenes = Math.ceil(min / (SCENE_SEC * MAX_STRETCH));
  const wantScenes = Math.max(minScenes, Math.round(((min + max) / 2) / SCENE_SEC));
  for (let i = lines.length; i < all.length && lines.length < LIMITS.lines && 2 + lines.length < wantScenes; i++) lines.push(all[i]);
  // Not enough beats for the platform minimum: show the content beats again (a second pass), never filler.
  const content = [...lines];
  for (let i = 0; content.length && 2 + lines.length < minScenes && lines.length < LIMITS.lines; i++) lines.push(content[i % content.length]);

  const fallback = lines[0] || slotOf(idea) || hook;
  const beats = [
    { title: hook, lines: [lines[0] || fallback], cta: follow },
    ...lines.map(l => ({ title: hook, lines: [l], cta: follow })),
    { title: hook, lines: [lines[lines.length - 1] || fallback], cta: endCta }
  ];
  const scenes = beats.length;
  const mid = Math.round((min + max) / 2);
  const targetSec = Math.min(mid, max, Math.floor(scenes * SCENE_SEC * MAX_STRETCH));

  const v = { platform, targetSec, hookTemplate: hookInfo.template, title: hook, lines, cta: endCta, hook, scenes: beats };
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
  // The chat title bar is a one-line contact name: a hook there gets clipped. Show the hook as the first message instead.
  const chat = styleId === 'chat';
  const title = chat ? (lang === 'en' ? 'Trending' : 'Xu hướng') : scene.title;
  const body = chat ? [scene.title, ...scene.lines] : scene.lines;
  const defer = sec != null && Math.abs(sec - SCENE_SEC) > 0.01;
  const out = await runLumreels(['make', '--starter', styleId, '--title', safe(title), '--lines', body.map(safe).join('|'),
    '--cta', safe(scene.cta), '--lang', lang === 'en' ? 'en' : 'vi',
    ...(voice && voice !== 'auto' ? ['--voice', voice] : []), ...(defer ? ['--no-render'] : []), '--json']);
  const job = JSON.parse(out);
  if (job.status !== (defer ? 'queued' : 'done')) throw new Error(`lumreels job ${job.id}: ${job.status} ${job.error || ''}`);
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
  // Scenes cycle only within the styles the account chose (v.styles); the hook scene uses styleId.
  const pool = (v.styles || []).filter(s => STYLES.includes(s));
  if (!pool.includes(styleId)) pool.unshift(styleId);
  const start = pool.indexOf(styleId);
  const sceneStyles = scenes.map((_, i) => pool[(start + i) % pool.length]);
  const files = [];
  for (let i = 0; i < scenes.length; i++) {
    files.push(await renderScene(sceneStyles[i], scenes[i], v.lang, sec, v.voice));
  }
  if (files.length === 1) return { jobId: path.basename(path.dirname(files[0])), mp4: files[0], styles: sceneStyles };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-variant-'));
  let handedOff = false;
  try {
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, files.map(f => `file '${f.replace(/'/g, "'\\\\''")}'`).join('\n'));
    const mp4 = path.join(dir, 'out.mp4');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', mp4]);
    handedOff = true;
    return { jobId: files.map(f => path.basename(path.dirname(f))).join(','), mp4, styles: sceneStyles, tempDir: dir };
  } finally {
    if (!handedOff) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { makeVariant, renderVariant, renderScene, stretchScene, buildHook, slotOf, completeTemplate, PLATFORMS };
