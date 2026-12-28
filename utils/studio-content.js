const { LANGUAGES, normalizeLanguage } = require('./language');
const { VIDEO_FORMATS, normalizeFormat } = require('./video-formats');

const CONTENT_LIMIT = 4000;
const MAX_SECONDS = 600;
const SENTENCE_GAP_SECONDS = 0.25;
const PART_GAP_SECONDS = 0.6;
const START_SECONDS = 0.4;
const END_SECONDS = 2;
// Speech planned at a calm pace can be squeezed this much before it sounds rushed or overlaps
const TIGHTEST_FIT = 0.8;

const WORDING = {
  vi: {
    title: 'Tiêu đề',
    channel: 'Kênh',
    rule: 'Video có lời đọc. Đọc nguyên văn từng câu "Đọc" dưới đây, đủ và đúng thứ tự, không thêm bớt. Mỗi phần chạy đúng khoảng giây ghi trong ngoặc vuông. Chữ trên màn chỉ là ý chính, không chép cả câu.',
    say: 'Đọc',
    show: 'Hình gợi ý',
    opening: 'Mở đầu',
    ending: 'Kết',
    seconds: 'giây'
  },
  en: {
    title: 'Title',
    channel: 'Channel',
    rule: 'The video is narrated. Speak every "Say" text below word for word, all of it, in order. Each part fills exactly the seconds given in its brackets. On-screen text shows only the key idea, not the whole sentence.',
    say: 'Say',
    show: 'Visual idea',
    opening: 'Opening',
    ending: 'Ending',
    seconds: 'seconds'
  }
};

const round = seconds => Math.round(seconds * 100) / 100;

const spoken = parts => parts.filter(Boolean).map(part => part.trim()).filter(Boolean).join(' ');

/**
 * The script as spoken parts on a timeline: { parts: [{ name, say, show, start, end }], lines: [{ t, text }], seconds }.
 * The scene and the narration are both made from it, so they stay in step.
 */
function narrationPlan(script) {
  const language = normalizeLanguage(script.language);
  const words = WORDING[language];
  const { hook, introduction, mainContent, conclusion, callToAction } = script;

  const parts = [
    {
      name: words.opening,
      say: spoken([hook?.text, introduction?.greeting, introduction?.topicIntro, introduction?.valueProposition])
    },
    ...mainContent.sections.map(section => ({
      name: section.title,
      say: spoken([section.content]),
      show: (section.visuals || []).join('; ')
    })),
    {
      name: words.ending,
      say: spoken([
        ...(conclusion?.recap || []), conclusion?.finalThought,
        callToAction?.subscribe, callToAction?.like, callToAction?.comment
      ])
    }
  ].filter(part => part.say);

  const lines = [];
  let time = START_SECONDS;
  for (const part of parts) {
    part.start = lines.length ? time : 0;
    for (const text of part.say.split(/(?<=[.!?…])\s+/)) {
      lines.push({ t: round(time), text });
      time += text.split(/\s+/).length / LANGUAGES[language].wordsPerSecond + SENTENCE_GAP_SECONDS;
    }
    time += PART_GAP_SECONDS;
    part.end = time;
  }
  return { parts, lines, seconds: time - PART_GAP_SECONDS };
}

// The planned lines moved to fit a finished video, or null when it is too short for them
function fitNarration(plan, videoSeconds) {
  const scale = Math.min(1, (videoSeconds - 0.3) / plan.seconds);
  if (scale < TIGHTEST_FIT) return null;
  return plan.lines.map(line => ({ ...line, t: round(line.t * scale) }));
}

// Turns a script into the job LumReels expects. Without a voice on this computer only music is asked for.
function studioJobFromScript(script, { templateId, channelName, voice = true } = {}) {
  const words = WORDING[normalizeLanguage(script.language)];
  const { parts, seconds: spokenSeconds } = narrationPlan(script);

  const write = withVisuals => [
    `${words.title}: ${script.title}`,
    channelName ? `${words.channel}: ${channelName}` : '',
    words.rule,
    ...parts.map(part => [
      `[${part.name} | ${words.seconds} ${Math.round(part.start)}-${Math.round(part.end)}]`,
      `${words.say}: ${part.say}`,
      withVisuals && part.show ? `${words.show}: ${part.show}` : ''
    ].filter(Boolean).join('\n'))
  ].filter(Boolean).join('\n\n');

  let content = write(true);
  if (content.length > CONTENT_LIMIT) content = write(false);
  if (content.length > CONTENT_LIMIT) {
    throw new Error(`The script is ${content.length} characters, more than the ${CONTENT_LIMIT} LumReels accepts`);
  }

  const { aspect } = VIDEO_FORMATS[normalizeFormat(script.format)];
  return {
    templateId,
    content,
    aspect,
    durationS: Math.min(MAX_SECONDS, Math.max(10, Math.ceil(spokenSeconds + END_SECONDS))),
    audio: { music: 'auto', voice: voice ? 'auto' : 'none', sfx: true }
  };
}

const wordsOf = text => new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);

/**
 * Pick a style: narrated, made for faceless channels, not a heavy 3D scene. The one whose
 * description shares most words with the topic wins; ties change from day to day.
 */
function chooseTemplate(templates, topic, now = Date.now()) {
  const usable = templates.filter(item => item.hasGuidance);
  const suited = usable.filter(item => (
    item.source === 'builtin' && item.narration && item.category === 'faceless' && item.difficulty <= 3
  ));
  const pool = suited.length ? suited : usable;
  if (!pool.length) throw new Error('LumReels has no video style installed');

  const topicWords = wordsOf(topic);
  const scored = pool.map(item => {
    const words = wordsOf([item.genre, item.blurb, item.genre_en, item.blurb_en].join(' '));
    return { item, score: [...topicWords].filter(word => words.has(word)).length };
  });
  const best = Math.max(...scored.map(entry => entry.score));
  const top = scored.filter(entry => entry.score === best);
  return top[Math.floor(now / 86400000) % top.length].item;
}

// SRT text from spoken lines [{ t, text }]. Each line stays up until the next one starts.
function captionsFromNarration(lines, videoSeconds) {
  const stamp = seconds => {
    const ms = Math.round(seconds * 1000);
    const pad = (value, size = 2) => String(value).padStart(size, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  return lines.map((line, i) => {
    const next = lines[i + 1]?.t ?? videoSeconds;
    const end = Math.max(line.t + 0.5, next);
    return `${i + 1}\n${stamp(line.t)} --> ${stamp(end)}\n${line.text.replace(/\s+/g, ' ').trim()}\n`;
  }).join('\n');
}

module.exports = { narrationPlan, fitNarration, studioJobFromScript, chooseTemplate, captionsFromNarration };
