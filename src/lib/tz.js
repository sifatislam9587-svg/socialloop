// Time-zone helpers (replace Python zoneinfo/datetime). A "tz" is an IANA name like "Asia/Dhaka".
const dtfCache = new Map();
function dtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    dtfCache.set(tz, f);
  }
  return f;
}
export function validTz(tz) { try { dtf(tz); return true; } catch { return false; } }
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
/** unix ts -> {y,mo,d,h,mi,s,weekday(Mon=0..Sun=6)} in tz */
export function localParts(ts, tz) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ts * 1000))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, weekday: WD[o.weekday] };
}
/** local wall-clock time in tz -> unix ts (month 1-12; day/hour overflow is normalised like Date.UTC) */
export function localToTs(tz, y, mo, d, h = 0, mi = 0, s = 0) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s) / 1000;
  let ts = guess;
  for (let i = 0; i < 3; i++) {
    const p = localParts(ts, tz);
    const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) / 1000;
    ts += guess - asUtc;
  }
  return Math.round(ts);
}
/** "YYYY-MM-DD" -> ts of local midnight (null if invalid) */
export function dayStart(tz, ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
  if (!m) return null;
  return localToTs(tz, +m[1], +m[2], +m[3]);
}
/** local midnight of the day containing ts, shifted by `days` days */
export function startOfDay(ts, tz, days = 0) {
  const p = localParts(ts, tz);
  return localToTs(tz, p.y, p.mo, p.d + days);
}
const P2 = (n) => String(n).padStart(2, "0");
const MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** strftime subset: %Y %m %d %H %M %S %y %b %B %a %A %I %p %j(no) %% */
export function fmt(ts, tz, f = "%Y-%m-%d %H:%M") {
  const p = localParts(ts, tz);
  return f.replace(/%([YmdHMSyaAbBIp%])/g, (_, c) => ({
    Y: p.y, m: P2(p.mo), d: P2(p.d), H: P2(p.h), M: P2(p.mi), S: P2(p.s), y: P2(p.y % 100),
    a: DAY[p.weekday].slice(0, 3), A: DAY[p.weekday], b: MON[p.mo - 1].slice(0, 3), B: MON[p.mo - 1],
    I: P2(p.h % 12 || 12), p: p.h < 12 ? "AM" : "PM", "%": "%",
  }[c]));
}
