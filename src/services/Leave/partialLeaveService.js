// src/services/Leave/partialLeaveService.js
//
// BB-168 (user, 2026-12-15): approved leave on part of a shift, seen from the punch side.
//
// The leave pays the part of the shift that wasn't punched, so the punch may only pay
// what was really worked inside it:
//   - Schedule pays the worked part of the shift, not the whole shift (it would pay
//     the leave's hours twice);
//   - no late / early-out grace on that shift (the leave already pays those minutes);
//   - no AUTOMATIC lunch; a lunch the employee punched is still deducted.
//
// Nothing here applies when the whole shift was worked (no leave time left on it), or
// on days without a plotted shift.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { leaveDayWindows } = require("@utils/leaveUtils");

const MINUTE = 60000;

/**
 * The shift time covered by the employee's approved leave on one day, punches taken out.
 * @param {string} dateStr  the shift's calendar date (YYYY-MM-DD), same as LeaveDay.date
 * @returns {Promise<Array<{ leaveId, from: Date, to: Date }>>}
 */
async function approvedLeaveWindows(userId, dateStr) {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  const leaves = await prisma.leave.findMany({
    where: {
      userId,
      status: "approved",
      days:   { some: { date, revertedAt: null, hours: { gt: 0 } } },
    },
    select: {
      id: true, requestedStartTime: true, requestedEndTime: true,
      excludedShiftIds: true, includeWeekends: true,
    },
  });
  if (!leaves.length) return [];
  const perLeave = await Promise.all(leaves.map(async (l) => {
    const windows = await leaveDayWindows(userId, dateStr, dateStr, {
      requestedStartTime: l.requestedStartTime,
      requestedEndTime:   l.requestedEndTime,
      excludeShiftIds:    Array.isArray(l.excludedShiftIds) ? l.excludedShiftIds : [],
      includeWeekends:    l.includeWeekends !== false,
      minusPunches:       true,
    });
    return windows
      .filter((w) => w.kind === "shift" && w.date === dateStr)
      .map((w) => ({ leaveId: l.id, from: w.from, to: w.to }));
  }));
  return perLeave.flat();
}

/** Does any leave window take at least a minute of start → end? */
function leaveTouches(windows, start, end) {
  const s = new Date(start).getTime(), e = new Date(end).getTime();
  return windows.some((w) => Math.min(w.to.getTime(), e) - Math.max(w.from.getTime(), s) >= MINUTE);
}

/** True when approved leave covers part (or all) of this shift / segment window. */
async function isOnPartLeave({ userId, dateStr, start, end }) {
  if (!userId || !dateStr || !start || !end) return false;
  return leaveTouches(await approvedLeaveWindows(userId, dateStr), start, end);
}

/** Same, for a Driver/Aide approval segment (its date is taken in the company zone). */
async function isSegmentOnPartLeave(approval, companyTz) {
  if (!approval?.segmentStart || !approval?.segmentEnd) return false;
  return isOnPartLeave({
    userId:  approval.timeLog.userId,
    dateStr: moment(approval.segmentStart).tz(companyTz || "America/Los_Angeles").format("YYYY-MM-DD"),
    start:   approval.segmentStart,
    end:     approval.segmentEnd,
  });
}

/** The worked part of a window: { start, end } or null when none of it was worked. */
function workedPart(timeIn, timeOut, start, end) {
  if (!timeIn || !timeOut) return null;
  const a = Math.max(new Date(timeIn).getTime(),  new Date(start).getTime());
  const b = Math.min(new Date(timeOut).getTime(), new Date(end).getTime());
  return b > a ? { start: new Date(a), end: new Date(b) } : null;
}

/**
 * After a leave is approved: recompute that range's punches so their stored lunch and
 * hours follow the leave. Only punches with no decided cutoff approval, so approved
 * hours are never overwritten (BB-040).
 */
async function recomputePunchesForLeave(leave) {
  const { computeTimeLogSummary } = require("@services/timeLogComputeService"); // lazy: circular
  const DAY = 24 * 60 * MINUTE;
  const punches = await prisma.timeLog.findMany({
    where: {
      userId:    leave.userId,
      timeIn:    {
        gte: new Date(new Date(leave.startDate).getTime() - 2 * DAY),
        lte: new Date(new Date(leave.endDate).getTime() + 2 * DAY),
      },
      timeOut:   { not: null },
      approvals: { none: { status: { not: "pending" } } },
    },
    select: { id: true },
  });
  for (const p of punches) {
    await computeTimeLogSummary(p.id).catch((e) =>
      console.error(`[BB-168] recompute failed for ${p.id}:`, e.message));
  }
}

module.exports = {
  approvedLeaveWindows, leaveTouches, isOnPartLeave, isSegmentOnPartLeave, workedPart, recomputePunchesForLeave,
};
