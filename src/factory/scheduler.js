const { transition } = require('./state');
const { getNiche } = require('./niches');

const JITTER_MIN = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Videos that take up one of the day's postsPerDay slots.
const COUNTED = ['scheduled', 'posting', 'posted'];

// Offset (ms) of a timezone from UTC at the given instant.
function tzOffset(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Local calendar date (YYYY-MM-DD) of an instant in a timezone.
function localDate(date, timeZone) {
  return new Date(date.getTime() + tzOffset(date, timeZone)).toISOString().slice(0, 10);
}

const prevDate = ymd => new Date(Date.parse(ymd + 'T00:00:00Z') - DAY_MS).toISOString().slice(0, 10);
const nextDate = ymd => new Date(Date.parse(ymd + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10);
const toMin = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Local wall-clock parts of an instant.
function localParts(date, timeZone) {
  const d = new Date(date.getTime() + tzOffset(date, timeZone));
  return { ymd: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 };
}

// Instant of a local wall-clock time (minutes after midnight of ymd, may be >= 1440 for the next day).
// Returns null when that local time does not exist (spring-forward gap).
function wallTimeToUtc(ymd, minute, timeZone) {
  const days = Math.floor(minute / 1440);
  const m = minute - days * 1440;
  const date = days ? new Date(Date.parse(ymd + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10) : ymd;
  const wanted = Date.parse(date + 'T00:00:00Z') + Math.round(m * 60) * 1000;
  let t = wanted - tzOffset(new Date(wanted), timeZone);
  t = wanted - tzOffset(new Date(t), timeZone);
  const got = localParts(new Date(t), timeZone);
  if (got.ymd !== date || Math.abs(got.minute - m) > 0.5) return null;
  return t;
}

// "22:00-02:00" runs past midnight: end gets +24h. Windows with start === end are ignored.
function parseWindows(postWindows) {
  return postWindows
    .filter(w => typeof w === 'string' && /^\d\d:\d\d-\d\d:\d\d$/.test(w))
    .map(w => {
      const a = toMin(w.slice(0, 5));
      let b = toMin(w.slice(6, 11));
      if (b <= a) b += 1440;
      return [a, b];
    })
    .filter(([a, b]) => b !== a + 1440)
    .sort((x, y) => x[0] - y[0]);
}

// Candidate slots for one local day: postsPerDay slots spread evenly over the windows,
// each moved by a random jitter in [-7, +7] minutes but kept inside its window.
// Each slot is built as a local wall-clock time and converted to UTC on its own (DST-safe).
function slotsForDay(account, ymd, random = Math.random) {
  const windows = parseWindows(account.postWindows);
  const total = windows.reduce((sum, [a, b]) => sum + (b - a), 0);
  const n = account.postsPerDay;
  const slots = [];
  for (let i = 0; i < n && total > 0; i++) {
    let pos = ((i + 0.5) * total) / n;
    let [a, b] = windows[windows.length - 1];
    for (const w of windows) {
      if (pos < w[1] - w[0]) { [a, b] = w; break; }
      pos -= w[1] - w[0];
    }
    const base = a + pos;
    const jitter = (random() * 2 - 1) * JITTER_MIN;
    let minute = Math.min(Math.max(base + jitter, a), b - 1 / 60);
    let t = wallTimeToUtc(ymd, minute, account.timezone);
    // Nonexistent local time (DST gap): move forward to the first valid minute inside the window.
    for (let step = 1; t === null && minute + step < b; step++) t = wallTimeToUtc(ymd, minute + step, account.timezone);
    if (t !== null) slots.push(new Date(t));
  }
  return slots.sort((x, y) => x - y);
}

// The local day a scheduled time counts for. A time in the after-midnight part of an
// overnight window counts for the day the window started.
function slotDay(at, account) {
  const { ymd, minute } = localParts(at, account.timezone);
  const overnight = parseWindows(account.postWindows).some(([a, b]) => b > 1440 && minute < b - 1440);
  return overnight ? prevDate(ymd) : ymd;
}

// Give each approved video of each active account a slot. Returns the scheduled videos.
async function scheduleApproved(repo, { now = new Date(), random = Math.random } = {}) {
  const scheduled = [];
  for (let account of await repo.listAccounts()) {
    if (account.status !== 'active') continue;
    const videos = await repo.listVideos({ accountId: account.id });
    const pending = videos.filter(v => v.status === 'approved');
    if (!pending.length) continue;
    if (!account.postWindows.length && account.nicheId) {
      const niche = await getNiche(repo, account.nicheId);
      if (niche) account = { ...account, postWindows: niche.postWindows };
    }
    if (!parseWindows(account.postWindows).length) {
      // No usable window: say so on the videos instead of silently never scheduling them.
      const error = 'no valid postWindows on account ' + account.id;
      console.warn('[scheduler] ' + account.handle + ': ' + error);
      for (const v of pending) if (v.error !== error) await repo.updateVideo(v.id, { error });
      continue;
    }

    const used = new Map();
    const taken = new Set();
    for (const v of videos) {
      if (!COUNTED.includes(v.status) || !v.scheduledAt) continue;
      const at = new Date(v.scheduledAt);
      const day = slotDay(at, account);
      used.set(day, (used.get(day) || 0) + 1);
      taken.add(at.getTime());
    }

    let day = localDate(now, account.timezone);
    for (let d = 0; pending.length && d < 60; d++, day = nextDate(day)) {
      for (const slot of slotsForDay(account, day, random)) {
        if (!pending.length) break;
        if (slot <= now || taken.has(slot.getTime())) continue;
        if ((used.get(day) || 0) >= account.postsPerDay) break;
        const video = pending.shift();
        transition(video, 'scheduled');
        video.scheduledAt = slot.toISOString();
        await repo.updateVideo(video.id, { status: video.status, scheduledAt: video.scheduledAt, error: null });
        used.set(day, (used.get(day) || 0) + 1);
        taken.add(slot.getTime());
        scheduled.push(video);
      }
    }
  }
  return scheduled;
}

module.exports = { scheduleApproved, slotsForDay, localDate, parseWindows, JITTER_MIN };
