// src/services/Schedules/rosterRules.js
//
// BB-173: what can still be changed on the Patient Roster. Shared by the roster view
// (editable / lockedReason per name) and the save (patientRosterEditService), so the
// page and the server never disagree.
//
// User, 2026-12-15: the roster is for planning. Past days, shifts that already ended and
// shifts already punched are closed (their hours and pay are rendered).
// Someone on leave stays in the cell: leave hours are computed from that UserShift
// (leaveUtils.calcDailyHours), so moving or removing it would change the leave.

const moment = require("moment-timezone");

const DEFAULT_TZ = "America/Los_Angeles";
const PUNCH_EARLY_MIN = 30; // a clock-in up to this early belongs to the shift

const zoneOr = (tz, fallback = DEFAULT_TZ) => (tz && moment.tz.zone(tz) ? tz : fallback);
// @db.Time columns are anchored to 1970-01-01 UTC: read the UTC wall clock.
const hhmm = (t) => moment.utc(t).format("HH:mm");
const ymdOf = (d) => d.toISOString().slice(0, 10); // @db.Date → its calendar date

/**
 * The real start and end of one assignment, in its own zone.
 * @param {object} a { date: "YYYY-MM-DD", shift: { startTime, endTime, timeZone }, customStartTime?, customEndTime? }
 */
function windowOf(a, companyTz) {
  const tz = zoneOr(a.shift.timeZone, companyTz);
  const s = hhmm(a.customStartTime || a.shift.startTime);
  const e = hhmm(a.customEndTime || a.shift.endTime);
  const start = moment.tz(`${a.date} ${s}`, "YYYY-MM-DD HH:mm", tz);
  const end = moment.tz(`${a.date} ${e}`, "YYYY-MM-DD HH:mm", tz);
  if (e <= s) end.add(1, "day");
  return { start, end };
}

const overlaps = (a, b) => a.start.isBefore(b.end) && a.end.isAfter(b.start);

/** Punches that can still touch today's or later shifts: Map userId → [{ timeIn, timeOut }] */
async function loadPunches(db, userIds, companyTz) {
  const out = new Map();
  if (!userIds.length) return out;
  const since = moment.tz(companyTz).startOf("day").subtract(1, "day").toDate();
  const logs = await db.timeLog.findMany({
    where: { userId: { in: userIds }, OR: [{ timeIn: { gte: since } }, { timeOut: { gte: since } }] },
    select: { userId: true, timeIn: true, timeOut: true },
  });
  for (const l of logs) {
    if (!out.has(l.userId)) out.set(l.userId, []);
    out.get(l.userId).push(l);
  }
  return out;
}

const isPast = (date, win, companyTz) => date < moment.tz(companyTz).format("YYYY-MM-DD") || !win.end.isAfter(moment());

/** An open punch counts up to now. */
function isPunched(win, punches = []) {
  const from = win.start.clone().subtract(PUNCH_EARLY_MIN, "minutes");
  return punches.some((p) => win.end.isAfter(p.timeIn) && from.isBefore(p.timeOut || new Date()));
}

/** Why this assignment can't be moved or removed: "PAST" | "PUNCHED" | "ON_LEAVE" | null */
function lockOf({ date, win, punches, onLeave, companyTz }) {
  if (isPast(date, win, companyTz)) return "PAST";
  if (isPunched(win, punches)) return "PUNCHED";
  return onLeave ? "ON_LEAVE" : null;
}

module.exports = { DEFAULT_TZ, zoneOr, hhmm, ymdOf, windowOf, overlaps, loadPunches, isPast, isPunched, lockOf };
