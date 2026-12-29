// Languages the channel can publish in. Speaking rates are words per second,
// where a "word" is anything separated by spaces (one syllable in Vietnamese).
const LANGUAGES = {
  vi: { name: 'Vietnamese', wordsPerSecond: 3.6 },
  en: { name: 'English', wordsPerSecond: 2.5 }
};
const DEFAULT_LANGUAGE = 'vi';

function normalizeLanguage(value) {
  const code = String(value || '').trim().toLowerCase();
  if (LANGUAGES[code]) return code;
  const configured = String(process.env.CONTENT_LANGUAGE || '').trim().toLowerCase();
  return LANGUAGES[configured] ? configured : DEFAULT_LANGUAGE;
}

module.exports = { LANGUAGES, normalizeLanguage };
