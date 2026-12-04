// src/services/Cutoff/shiftLookupUtils.js
//
// Shared day-shift auto-lookup, used by every cutoff approval strategy that
// needs to know an employee's assigned shift for a given date (e.g. to
// compare an actual punch against the grace period). Extracted out of
// daycareCutoffStrategy.js (which is frozen to DayCare-only changes) so
// other strategies (B&C, future company types) can reuse it without
// duplicating the UserShift/ShiftSchedule resolution logic.

const { prisma } = require("@config/connection");
const moment      = require("moment-timezone");

function combineDateTime(date, time, shiftTimezone = "America/Los_Angeles") {
  const dateStr = (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))
    ? date
    : moment.tz(date, shiftTimezone).format("YYYY-MM-DD");

  let timeStr;
  if (typeof time === "string") {
    timeStr = time;
  } else if (time instanceof Date) {
    const h = String(time.getUTCHours()).padStart(2, "0");
    const m = String(time.getUTCMinutes()).padStart(2, "0");
    const s = String(time.getUTCSeconds()).padStart(2, "0");
    timeStr = `${h}:${m}:${s}`;
  } else {
    timeStr = "00:00:00";
  }
  return moment.tz(`${dateStr} ${timeStr}`, "YYYY-MM-DD HH:mm:ss", shiftTimezone).toDate();
}

async function fetchScheduleForDate(userId, dateOnly, userDepartmentId, companyId, localDateStr) {
  // BB-121: assignedDate / startDate / endDate are @db.Date (UTC midnight).
  // Callers used to pass the company-zone midnight (07:00Z for Los Angeles),
  // so [dateOnly, +24h) caught the NEXT day's UserShift west of UTC. Search
  // the punch's calendar date as a UTC day instead.
  if (localDateStr) dateOnly = new Date(`${localDateStr}T00:00:00.000Z`);
  const SHIFT_SELECT = {
    id: true, shiftName: true, startTime: true,
    endTime: true, crossesMidnight: true, timeZone: true,
  };

  // UserShift — highest priority (explicit daily assignment)
  const userShift = await prisma.userShift.findFirst({
    where: {
      userId,
      assignedDate: {
        gte: dateOnly,
        lt:  new Date(dateOnly.getTime() + 24 * 60 * 60 * 1000),
      },
      status: { not: "cancelled" },
    },
    include: { shift: { select: SHIFT_SELECT } },
  });
  if (userShift) return userShift;

  // ShiftSchedule fallback — individual > department > all
  const orConditions = [
    { assignmentType: "individual", targetId: userId },
    { assignmentType: "all" },
  ];
  if (userDepartmentId) {
    orConditions.push({ assignmentType: "department", targetId: userDepartmentId });
  }

  const schedules = await prisma.shiftSchedule.findMany({
    where: {
      ...(companyId ? { companyId } : {}),
      OR:        orConditions,
      startDate: { lte: dateOnly },
      endDate:   { gte: dateOnly },
      isActive:  true,
    },
    include: { shift: { select: SHIFT_SELECT } },
  });

  if (!schedules.length) return null;

  const PRIORITY = { individual: 0, department: 1, all: 2 };
  schedules.sort((a, b) => (PRIORITY[a.assignmentType] ?? 99) - (PRIORITY[b.assignmentType] ?? 99));

  const dayOfWeek = localDateStr ? moment(localDateStr).day() : dateOnly.getDay();

  for (const schedule of schedules) {
    const days = Array.isArray(schedule.daysOfWeek) ? schedule.daysOfWeek : [];
    if (days.includes(dayOfWeek)) {
      return { id: schedule.id, shift: schedule.shift, customStartTime: null, customEndTime: null };
    }
  }

  // Adjacent-day fallback — handles timezone offset edge cases
  for (const offset of [1, -1]) {
    const adjDay = localDateStr
      ? moment(localDateStr).add(offset, "day").day()
      : (dayOfWeek + offset + 7) % 7;
    for (const schedule of schedules) {
      const days = Array.isArray(schedule.daysOfWeek) ? schedule.daysOfWeek : [];
      if (days.includes(adjDay)) {
        return {
          id: schedule.id, shift: schedule.shift, customStartTime: null, customEndTime: null,
          _adjDate: moment(localDateStr || dateOnly).add(offset, "day").format("YYYY-MM-DD"),
        };
      }
    }
  }

  return null;
}

// ── BB-121: shift of a punch, read in the SHIFT's zone ──────────────────────
//
// A company in Los Angeles can have shifts in Manila (Shift.timeZone). The
// punch's date must be taken in the shift's zone, and the shift's times joined
// to that same date in that same zone. Picking the date in the company zone
// and joining in the shift zone gave a schedule a day before the punch
// (negative hours on Approve Schedule).

const DAY_MS = 24 * 60 * 60 * 1000;

function validZone(tz, fallback) {
  return tz && moment.tz.zone(tz) ? tz : fallback;
}

function dbDateKey(date) {
  return moment.utc(date).format("YYYY-MM-DD");
}

/** Scheduled window of a shift on dateStr (YYYY-MM-DD) in tz. */
function shiftWindow(dateStr, startTime, endTime, crossesMidnight, tz) {
  const start = combineDateTime(dateStr, startTime, tz);
  let   end   = combineDateTime(dateStr, endTime,   tz);
  if (crossesMidnight || end <= start) end = moment(end).add(1, "day").toDate();
  return { start, end };
}

/**
 * Finds the shift a punch belongs to.
 *
 * @param {string} [shiftId]  BB-121 multi-shift picker: the chosen Shift.id (or UserShift.id).
 *                             When given, only that shift of the punch's day is returned
 *                             (null if the punch's day has no such shift).
 * @returns {Promise<null | {
 *   userShift, dateStr, tz, scheduledStart: Date, scheduledEnd: Date, candidateCount: number
 * }>}  dateStr = the shift's calendar date, tz = the shift's zone (else company).
 *      candidateCount = how many shifts the punch's day has (> 1 = multi-shift day).
 */
async function findShiftForPunch({ userId, timeIn, timeOut, departmentId, companyId, companyTz, shiftId = null }) {
  const companyZone = validZone(companyTz, "America/Los_Angeles");
  const inDate      = new Date(timeIn);
  const outDate     = timeOut ? new Date(timeOut) : inDate;
  const companyDay  = moment(inDate).tz(companyZone).format("YYYY-MM-DD");
  const dayUtc      = new Date(`${companyDay}T00:00:00.000Z`);

  const SHIFT_SELECT = {
    id: true, shiftName: true, startTime: true,
    endTime: true, crossesMidnight: true, timeZone: true,
  };

  // Company day −1 … +1 covers every zone offset (UTC−12 … UTC+14).
  const userShifts = await prisma.userShift.findMany({
    where: {
      userId,
      assignedDate: { gte: new Date(dayUtc.getTime() - DAY_MS), lte: new Date(dayUtc.getTime() + DAY_MS) },
      status:       { not: "cancelled" },
    },
    include: { shift: { select: SHIFT_SELECT } },
  });

  const candidates = [];
  for (const us of userShifts) {
    if (!us.shift?.startTime || !us.shift?.endTime) continue;
    const tz        = validZone(us.shift.timeZone, companyZone);
    const dateStr   = dbDateKey(us.assignedDate);
    const punchDay  = moment(inDate).tz(tz).format("YYYY-MM-DD");
    const prevDay   = moment.tz(punchDay, "YYYY-MM-DD", tz).subtract(1, "day").format("YYYY-MM-DD");
    const { start, end } = shiftWindow(
      dateStr,
      us.customStartTime || us.shift.startTime,
      us.customEndTime   || us.shift.endTime,
      us.shift.crossesMidnight,
      tz
    );
    // Same day in the shift's zone, or yesterday's overnight shift still running at clock-in.
    const sameDay      = dateStr === punchDay;
    const overnightRun = dateStr === prevDay && end > inDate && start <= inDate;
    if (!sameDay && !overnightRun) continue;

    const overlap = Math.max(0, Math.min(outDate.getTime(), end.getTime()) - Math.max(inDate.getTime(), start.getTime()));
    const dist    = Math.abs(inDate.getTime() - start.getTime());
    candidates.push({ userShift: us, dateStr, tz, scheduledStart: start, scheduledEnd: end, overlap, dist });
  }

  if (candidates.length) {
    const candidateCount = candidates.length;
    if (shiftId) {
      const chosen = candidates.find((c) => c.userShift.shift?.id === shiftId || c.userShift.id === shiftId);
      if (!chosen) return null;
      const { overlap, dist, ...result } = chosen;
      return { ...result, candidateCount };
    }
    const best = candidates.reduce((a, b) =>
      b.overlap > a.overlap || (b.overlap === a.overlap && b.dist < a.dist) ? b : a
    );
    const { overlap, dist, ...result } = best;
    return { ...result, candidateCount };
  }

  // ShiftSchedule fallback (recurring). Date + weekday in the schedule shift's
  // zone; the shift isn't known before the lookup, so look up on the company
  // day first, then redo the date in the found shift's zone.
  const found = await fetchScheduleForDate(userId, dayUtc, departmentId, companyId, companyDay);
  if (!found?.shift?.startTime || !found?.shift?.endTime) return null;
  if (shiftId && found.shift.id !== shiftId && found.id !== shiftId) return null;
  const tz      = validZone(found.shift.timeZone, companyZone);
  const dateStr = found._adjDate || moment(inDate).tz(tz).format("YYYY-MM-DD");
  const { start, end } = shiftWindow(dateStr, found.shift.startTime, found.shift.endTime, found.shift.crossesMidnight, tz);
  return { userShift: found, dateStr, tz, scheduledStart: start, scheduledEnd: end, candidateCount: 1 };
}

module.exports = { combineDateTime, fetchScheduleForDate, findShiftForPunch };
