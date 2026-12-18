// Understands everyday times for reminders and timers (English), so a reminder is never set at a guessed time:
//   how long:   "in 20 min", "in 1 hour 30 minutes", "for 25 minutes", "in an hour", "in half an hour", "90 sec",
//               "in twenty minutes", "in 2 days", "in a week"
//   which day:  "today", "tonight", "tomorrow", "the day after tomorrow", "on Friday", "next Monday", "next week",
//               "on 5 December", "December 5", "5 Dec", "5/12" (day/month), "the 5th"
//   what time:  "at 18:00", "at 6pm", "6:30 pm", "at noon", "midnight", "in the morning", "this evening"
//   repeating:  "every day at 9", "daily", "on weekdays", "every Monday", "every week", "every month on the 5th",
//               "every year on 3 March" (birthdays)
//   exact:      "2026-12-05 18:30" (what Soleth's AI writes, so anything you can say to it works)
// Returns null when it can't tell when: callers must then ask, never guess.
const UNIT = { h: 3600000, m: 60000, s: 1000 };
const unitOf = (u) => (/^h/.test(u) ? "h" : /^s/.test(u) ? "s" : "m");
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_RE = "(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday)?";
const dayIndex = (w) => DAYS.findIndex((d) => d.startsWith(w.slice(0, 3)));
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const monIndex = (w) => MONTHS.indexOf(w.slice(0, 3));
const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };

// "twenty five minutes" → "25 minutes", "a couple of days" → "2 days", "quarter past 6" → "6:15"
function words(s) {
  s = s.replace(/\ba couple of\b/g, "2").replace(/\ba few\b(?=\s+(?:min|minute|hour|day|week))/g, "3");
  s = s.replace(/\b(twenty|thirty|forty|fifty)[\s-](one|two|three|four|five|six|seven|eight|nine)\b/g, (_m, t, u) => String(NUM[t] + NUM[u]));
  s = s.replace(new RegExp(`\\b(${Object.keys(NUM).join("|")})\\b`, "g"), (w) => String(NUM[w]));
  s = s.replace(/\bquarter past (\d{1,2})\b/g, "$1:15").replace(/\bhalf past (\d{1,2})\b/g, "$1:30").replace(/\bquarter to (\d{1,2})\b/g, (_m, h) => `${(+h + 11) % 12 || 12}:45`);
  return s;
}

export function parseWhen(input, now = new Date()) {
  const raw = String(input || "");
  let s = ` ${words(raw.toLowerCase().replace(/[’']/g, "'"))} `;
  const used = []; // pieces that were about the time (taken out of the "what")
  const take = (re) => { const m = s.match(re); if (m) { used.push(m[0]); s = s.replace(m[0], " "); } return m; };
  let repeat = null, weekdayRepeat = null;

  // ---------- repeating ----------
  let m;
  if ((m = take(new RegExp(`\\bevery\\s+${DAY_RE}\\b`)))) { repeat = "week"; weekdayRepeat = dayIndex(m[1]); }
  else if (take(/\b(?:every\s+weekday|on\s+weekdays|weekdays|every\s+work(?:ing)?\s*day|mondays?\s+to\s+fridays?)\b/)) repeat = "weekdays";
  else if (take(/\b(?:every\s*day|daily|each\s+day|every\s+morning|every\s+evening|every\s+night)\b/)) repeat = "day";
  else if (take(/\b(?:every\s+week|weekly)\b/)) repeat = "week";
  else if (take(/\b(?:every\s+month|monthly)\b/)) repeat = "month";
  else if (take(/\b(?:every\s+year|yearly|annually|each\s+year)\b/)) repeat = "year";
  if (/\bevery\s+(?:morning)\b/.test(raw.toLowerCase())) s += " in the morning ";
  if (/\bevery\s+(?:evening|night)\b/.test(raw.toLowerCase())) s += " in the evening ";

  // ---------- exact (from Soleth's AI): 2026-12-05 18:30 ----------
  if ((m = take(/\b(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?\b/))) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 9, m[5] ? +m[5] : 0, 0, 0);
    if (!isNaN(d)) return result(d.getTime());
  }

  // ---------- how long from now ----------
  if ((m = take(/\b(?:in|for|after)\s+(half an hour|an hour and a half|an hour|a minute|a few minutes|a sec(?:ond)?)\b/))) {
    const min = { "half an hour": 30, "an hour and a half": 90, "an hour": 60, "a minute": 1, "a few minutes": 5, "a sec": 1 / 60, "a second": 1 / 60 }[m[1]];
    return result(now.getTime() + min * 60000);
  }
  if ((m = take(/(?:\b(?:in|for|after)\s+)?\b(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b(?:\s*(?:and\s+)?(\d+)\s*(m|min|mins|minute|minutes|s|sec|secs|seconds)\b)?/))) {
    let ms = parseFloat(m[1].replace(",", ".")) * UNIT[unitOf(m[2])];
    if (m[3]) ms += parseInt(m[3], 10) * UNIT[unitOf(m[4])];
    if (ms > 0) return result(now.getTime() + ms);
  }

  // ---------- which day ----------
  let day = null, dayExplicit = false, defaultHour = 9;
  const at0 = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const today0 = at0(now);
  const plusDays = (n) => { const x = new Date(today0); x.setDate(x.getDate() + n); return x; };
  if ((m = take(/\b(?:in|after)\s+(\d+|a|an)\s+(day|days|week|weeks)\b/))) { const n = /\d/.test(m[1]) ? +m[1] : 1; day = plusDays(/week/.test(m[2]) ? 7 * n : n); dayExplicit = true; }
  else if (take(/\b(?:the\s+)?day\s+after\s+tomorrow\b/)) { day = plusDays(2); dayExplicit = true; }
  else if (take(/\btomorrow\b/)) { day = plusDays(1); dayExplicit = true; }
  else if (take(/\btonight\b/)) { day = plusDays(0); defaultHour = 20; }
  else if ((m = take(/\bthis\s+(morning|afternoon|evening)\b/))) { day = plusDays(0); defaultHour = { morning: 9, afternoon: 15, evening: 19 }[m[1]]; }
  else if (take(/\btoday\b/)) day = plusDays(0);
  else if (take(/\bnext\s+week\b/)) { day = plusDays(7); dayExplicit = true; }
  else if ((m = take(new RegExp(`\\b(?:on\\s+|this\\s+|next\\s+|coming\\s+)?${DAY_RE}\\b`)))) {
    const want = dayIndex(m[1]);
    let n = (want - now.getDay() + 7) % 7;
    if (/\bnext\s/.test(m[0]) && n === 0) n = 7;
    day = plusDays(n); dayExplicit = true;
    if (n === 0) day.sameDayWeekday = true; // today: if the time has passed, next week
  } else if ((m = take(new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MON_RE}(?:\\s+(\\d{4}))?`))) ||
             (m = take(new RegExp(`\\b(?:on\\s+)?${MON_RE}\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`)))) {
    const dayFirst = /^\d/.test(m[0].trim().replace(/^on\s+/, "").replace(/^the\s+/, ""));
    const dd = +(dayFirst ? m[1] : m[2]), mo = monIndex(dayFirst ? m[2] : m[1]), yy = m[3] ? +m[3] : null;
    day = new Date(yy || now.getFullYear(), mo, dd); dayExplicit = true;
    if (!yy && day < today0) day.setFullYear(day.getFullYear() + 1);
  } else if ((m = take(/\b(?:on\s+)?(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\b(?!\s*(?:am|pm|h\b|:))/))) {
    let yy = m[3] ? +m[3] : null; if (yy && yy < 100) yy += 2000;
    day = new Date(yy || now.getFullYear(), +m[2] - 1, +m[1]); dayExplicit = true; // day/month, as in most of Europe
    if (!yy && day < today0) day.setFullYear(day.getFullYear() + 1);
  } else if ((m = take(/\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)\b|\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/))) {
    const dd = +(m[1] || m[2]);
    day = new Date(now.getFullYear(), now.getMonth(), dd); dayExplicit = true;
    if (day < today0) day.setMonth(day.getMonth() + 1);
  }

  // ---------- what time ----------
  let hh = null, mm = 0, ap = null;
  if (take(/\b(?:at\s+)?(?:noon|midday)\b/)) hh = 12;
  else if (take(/\b(?:at\s+)?midnight\b/)) { hh = 0; if (!day) { day = plusDays(1); dayExplicit = true; } }
  else if ((m = take(/\b(?:at\s+)?(\d{1,2})(?::|\.)(\d{2})\s*(am|pm)?\b/) || take(/\b(?:at\s+)(\d{1,2})()\s*(am|pm)?\b/) || take(/\b(\d{1,2})()\s*(am|pm)\b/))) {
    hh = +m[1]; mm = m[2] ? +m[2] : 0; ap = m[3] || null;
  }
  if ((m = take(/\b(?:in\s+the\s+)?(morning|afternoon|evening|night)\b/))) {
    const part = m[1];
    if (hh == null) hh = { morning: 9, afternoon: 15, evening: 19, night: 21 }[part];
    else if (part !== "morning" && hh < 12) hh += 12;
  }
  if (hh != null && !ap && defaultHour >= 15 && hh < 12) hh += 12; // "tonight at 8", "this evening at 7"
  if (ap === "pm" && hh < 12) hh += 12;
  if (ap === "am" && hh === 12) hh = 0;
  if (hh != null && (hh > 23 || mm > 59)) return null;

  if (day == null && hh == null && !weekdayRepeat && !repeat) return null;
  if (day == null && weekdayRepeat != null) { const n = (weekdayRepeat - now.getDay() + 7) % 7; day = plusDays(n); day.sameDayWeekday = n === 0; dayExplicit = true; }
  const time = hh == null ? { h: day && dayExplicit ? 9 : defaultHour, m: 0 } : { h: hh, m: mm };
  if (hh == null && day == null) return null; // "every day" with no time: ask
  const d = new Date(day || today0);
  d.setHours(time.h, time.m, 0, 0);
  if (d.getTime() <= now.getTime()) {
    if (day && day.sameDayWeekday) d.setDate(d.getDate() + 7);
    else if (!dayExplicit) {
      // "at 6" when it's already 14:00 probably means 18:00; otherwise the next day
      if (hh != null && !ap && !repeat && hh < 12 && hh + 12 > now.getHours()) d.setHours(hh + 12);
      else d.setDate(d.getDate() + 1);
    } else if (repeat) while (d.getTime() <= now.getTime()) advance(d, repeat);
    else return null; // a moment that has already passed (e.g. "today at 8" at 10:00): ask instead of guessing
  }
  return result(d.getTime());

  function result(due) {
    // the words that are left, with your own capital letters ("meet Ali", not "meet ali")
    const orig = new Map(raw.split(/\s+/).map((w) => [w.toLowerCase().replace(/[’']/g, "'"), w]));
    const what = s.split(/\s+/).map((w) => orig.get(w) || w).join(" ");
    return { due, repeat, what: cleanWhat(what), isTimer: /\btimer\b/.test(raw.toLowerCase()) && !repeat };
  }
}

/** The next time a repeating reminder rings, after `d` (changes d). */
export function advance(d, repeat) {
  if (repeat === "day") d.setDate(d.getDate() + 1);
  else if (repeat === "weekdays") { do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6); }
  else if (repeat === "week") d.setDate(d.getDate() + 7);
  else if (repeat === "month") d.setMonth(d.getMonth() + 1);
  else if (repeat === "year") d.setFullYear(d.getFullYear() + 1);
  else d.setDate(d.getDate() + 1);
  return d;
}
export const REPEAT_LABEL = { day: "every day", weekdays: "on weekdays", week: "every week", month: "every month", year: "every year" };

function cleanWhat(t) {
  let w = t.replace(/\s+/g, " ").trim()
    .replace(/^(?:hey\s+shii[,!]?\s*)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, "")
    .replace(/^(?:set|start|make|create|add)\s+(?:a|an|me a)?\s*(?:repeating\s+)?(?:timer|reminder|alarm)\s*(?:for|to|about|that)?\s*/i, "")
    .replace(/^(?:remind me|reminder|remind)\s*(?:to|about|that|of)?\s*/i, "")
    .replace(/^(?:a\s+)?timer\s*(?:for|to)?\s*/i, "")
    .replace(/^(?:to|about|that)\s+/i, "")
    .replace(/\s+(?:at|on|in|for|by)$/i, "")
    .replace(/\s*(?:please|thanks|thank you)[.!]*$/i, "")
    .replace(/[\s.,!?]+$/, "")
    .trim();
  return w ? w[0].toUpperCase() + w.slice(1) : "";
}

/** "in 12 min", "in 1 h 5 min (17:30)", "today 18:00", "tomorrow 09:00", "Mon 9 Dec 09:00" */
export function fmtDue(ms, now = Date.now()) {
  const d = new Date(ms), diff = ms - now;
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diff <= 0) return "now";
  if (diff < 60000) return `in ${Math.ceil(diff / 1000)} s`;
  if (diff < 3600000) return `in ${Math.round(diff / 60000)} min`;
  const today = new Date(now).toDateString(), tmr = new Date(now + 86400000).toDateString();
  if (diff < 6 * 3600000) { const all = Math.round(diff / 60000), h = Math.floor(all / 60), mi = all % 60; return `in ${h} h${mi ? ` ${mi} min` : ""} (${hm})`; }
  if (d.toDateString() === today) return `today ${hm}`;
  if (d.toDateString() === tmr) return `tomorrow ${hm}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${hm}`;
}
/** "12:04" countdown for timers */
export function fmtCountdown(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
