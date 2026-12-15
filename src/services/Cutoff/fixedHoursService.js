// src/services/Cutoff/fixedHoursService.js
//
// BB-089: fixed-hours employees (e.g. some SV staff). An employee is on fixed
// hours when BOTH their own User.fixedHoursEnabled and their department's
// fixedHoursEnabled master switch are on. They are paid the department's flat
// fixedHoursPerCutoff (default 80) per cutoff regardless of their clock-ins:
//   - one CutoffFixedHours row per member per cutoff, created already
//     "approved" — admins can edit its hours (e.g. partial cutoff);
//   - their pending punches on SCHEDULED days are auto-excluded with
//     FIXED_HOURS_NOTE so they stay visible for attendance but never block
//     lock/finalize or count for pay — the flat hours cover scheduled duty,
//     including running past the shift end;
//   - punches on OFF days (no UserShift that date) stay pending with
//     OFF_DAY_NOTE for the admin to approve or exclude; approved off-day hours
//     are paid as OT (cutoffOtService, no threshold). A member with no
//     schedule at all in the cutoff falls back to Sat/Sun as off days, so a
//     missing schedule can't turn every punch into an OT request;
//   - the fixed hours include paid leave: regular = max(0, hours − paid leave).
//   - BB-170: the flat hours are a cap. Each ABSENT rostered day comes off at
//     (flat hours ÷ rostered days in the cutoff), so full attendance is exactly
//     the flat hours. Absent = a past date with a UserShift, no punch, no paid
//     leave, and no Identified Holiday Leave for that person (BB-169). Unpaid
//     leave counts as absent (a split paid/unpaid day: the unpaid share). No
//     roster in the cutoff → flat hours, flagged. A row an admin edited by hand
//     is never recalculated. Open cutoffs only (see computeFixedHoursAbsences).
//
// Only open cutoffs are reconciled — locked/processed cutoffs keep whatever
// rows they had. Membership is the user's *current* department (there is no
// department history), same as every other cutoff department scope.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");

const FIXED_HOURS_NOTE = "Fixed-hours department (BB-089) — not counted for pay";
const OFF_DAY_NOTE     = "Off-day work (BB-089) — paid as OT if approved";

const dateStr = (d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

/**
 * TimeLog ids of `userIds`' punches in this cutoff that fall on an off day —
 * a company-timezone date with no non-cancelled UserShift, or a Sat/Sun for
 * users with no schedule anywhere in the cutoff (see header).
 * @returns {Promise<Set<string>>}
 */
async function getOffDayTimeLogIds(cutoffPeriod, userIds) {
  if (!userIds.length) return new Set();

  const company = await prisma.company.findUnique({
    where:  { id: cutoffPeriod.companyId },
    select: { timeZone: true },
  });
  const tz = company?.timeZone || "America/Los_Angeles";

  const [approvals, shifts] = await Promise.all([
    prisma.timeLogApproval.findMany({
      where:  { cutoffPeriodId: cutoffPeriod.id, timeLog: { userId: { in: userIds } } },
      select: { timeLogId: true, timeLog: { select: { userId: true, timeIn: true } } },
    }),
    prisma.userShift.findMany({
      where: {
        userId:       { in: userIds },
        assignedDate: {
          gte: new Date(`${dateStr(cutoffPeriod.periodStart)}T00:00:00.000Z`),
          lte: new Date(`${dateStr(cutoffPeriod.periodEnd)}T00:00:00.000Z`),
        },
        status: { not: "cancelled" },
      },
      select: { userId: true, assignedDate: true },
    }),
  ]);

  const scheduled = new Map(); // userId -> Set<YYYY-MM-DD>
  for (const s of shifts) {
    if (!scheduled.has(s.userId)) scheduled.set(s.userId, new Set());
    scheduled.get(s.userId).add(dateStr(s.assignedDate));
  }

  const offDay = new Set();
  for (const a of approvals) {
    const local = moment.tz(a.timeLog.timeIn, tz);
    const days  = scheduled.get(a.timeLog.userId);
    // No schedule plotted in this cutoff (common for SVs) — fall back to
    // weekends: the flat hours assume Mon–Fri × 8h.
    const isOff = days ? !days.has(local.format("YYYY-MM-DD")) : [0, 6].includes(local.day());
    if (isOff) offDay.add(a.timeLogId);
  }
  return offDay;
}

function n(v) {
  return v == null ? 0 : parseFloat(v.toString());
}

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * BB-169: dates that are an applied Identified Holiday Leave for each user. A holiday
 * the company did not identify as Holiday Leave (or not for this person) is a normal
 * day (user, 2026-12-15). For fixed-hours users HL is inside the fixed rate, so the
 * day just isn't an absence.
 * @returns {Promise<Map<string, Set<string>>>} userId -> Set<YYYY-MM-DD>
 */
async function holidayLeaveDatesFor(companyId, userIds, fromStr, toStr) {
  const { grantsFor } = require("@services/Features/holidayService"); // lazy: avoids a load cycle
  const out = new Map();
  for (const g of await grantsFor(companyId, { userIds, from: fromStr, to: toStr })) {
    if (!out.has(g.userId)) out.set(g.userId, new Set());
    out.get(g.userId).add(g.date);
  }
  return out;
}

/**
 * BB-170: absent rostered days and the resulting hours for fixed-hours users.
 *
 *   rosteredDays = distinct UserShift dates (not cancelled) in the cutoff
 *   rate         = base ÷ rosteredDays
 *   absent day   = rostered, before today (company zone), no punch that day
 *                  (any punch counts, incl. auto-excluded / still open),
 *                  no Identified Holiday Leave for the user, and not fully
 *                  covered by paid leave: deduction = rate × unpaid share
 *                  (no leave at all → the whole rate)
 *   hours        = max(0, base − Σ deductions)
 *
 * @param {object} cutoffPeriod  { id, companyId, periodStart, periodEnd }
 * @param {Map<string, number>} baseByUser  userId -> flat hours (department fixedHoursPerCutoff)
 * @returns {Promise<Map<string, {
 *   baseHours, rosteredDays, dailyRate, absentDates: {date, reason, deductedHours}[],
 *   deductedHours, hours, noSchedule, countedThrough
 * }>>}
 */
async function computeFixedHoursAbsences(cutoffPeriod, baseByUser) {
  const userIds = [...baseByUser.keys()];
  const result  = new Map();
  if (!userIds.length) return result;

  const company = await prisma.company.findUnique({
    where:  { id: cutoffPeriod.companyId },
    select: { timeZone: true },
  });
  const tz       = company?.timeZone || "America/Los_Angeles";
  const startStr = dateStr(cutoffPeriod.periodStart);
  const endStr   = dateStr(cutoffPeriod.periodEnd);
  const todayStr = moment.tz(tz).format("YYYY-MM-DD");
  // Days up to yesterday count; today and later haven't finished yet.
  const lastCounted = moment.min(
    moment.utc(endStr),
    moment.utc(todayStr).subtract(1, "day")
  ).format("YYYY-MM-DD");

  const DAY_MS = 24 * 60 * 60 * 1000;
  const [shifts, punches, leaveDays, holidayLeave] = await Promise.all([
    prisma.userShift.findMany({
      where: {
        userId:       { in: userIds },
        assignedDate: { gte: new Date(`${startStr}T00:00:00.000Z`), lte: new Date(`${endStr}T00:00:00.000Z`) },
        status:       { not: "cancelled" },
      },
      select: { userId: true, assignedDate: true },
    }),
    // Company day ±1 around the cutoff; the local date is taken below.
    prisma.timeLog.findMany({
      where: {
        userId: { in: userIds },
        timeIn: {
          gte: new Date(new Date(`${startStr}T00:00:00.000Z`).getTime() - DAY_MS),
          lt:  new Date(new Date(`${endStr}T00:00:00.000Z`).getTime() + 2 * DAY_MS),
        },
      },
      select: { userId: true, timeIn: true },
    }),
    prisma.leaveDay.findMany({
      where: {
        date:       { gte: new Date(`${startStr}T00:00:00.000Z`), lte: new Date(`${endStr}T00:00:00.000Z`) },
        revertedAt: null, // BB-125: a reverted day was worked
        leave:      { status: "approved", userId: { in: userIds } },
      },
      select: { date: true, isPaid: true, hours: true, leave: { select: { userId: true } } },
    }),
    holidayLeaveDatesFor(cutoffPeriod.companyId, userIds, startStr, endStr),
  ]);

  const rostered = new Map(); // userId -> Set<date>
  for (const s of shifts) {
    if (!rostered.has(s.userId)) rostered.set(s.userId, new Set());
    rostered.get(s.userId).add(dateStr(s.assignedDate));
  }
  const punched = new Map(); // userId -> Set<date> (company zone)
  for (const p of punches) {
    if (!punched.has(p.userId)) punched.set(p.userId, new Set());
    punched.get(p.userId).add(moment.tz(p.timeIn, tz).format("YYYY-MM-DD"));
  }
  const leaveByDay = new Map(); // `${userId}|${date}` -> { paid, unpaid }
  for (const ld of leaveDays) {
    const key = `${ld.leave.userId}|${dateStr(ld.date)}`;
    const cur = leaveByDay.get(key) || { paid: 0, unpaid: 0 };
    if (ld.isPaid) cur.paid += n(ld.hours); else cur.unpaid += n(ld.hours);
    leaveByDay.set(key, cur);
  }

  for (const userId of userIds) {
    const base  = baseByUser.get(userId);
    const days  = [...(rostered.get(userId) || [])].sort();
    if (!days.length) {
      result.set(userId, {
        baseHours: base, rosteredDays: 0, dailyRate: null, absentDates: [],
        deductedHours: 0, hours: round2(base), noSchedule: true, countedThrough: lastCounted,
        holidayLeaveDates: [],
      });
      continue;
    }
    const rate    = base / days.length;
    const absent  = [];
    const hlDays  = []; // BB-169: rostered days covered by Holiday Leave (not deducted)
    let deducted  = 0;
    for (const d of days) {
      if (d > lastCounted) continue;                               // not finished yet
      if (holidayLeave.get(userId)?.has(d)) { hlDays.push(d); continue; } // BB-169 holiday leave (worked or not)
      if (punched.get(userId)?.has(d)) continue;                    // worked
      const lv = leaveByDay.get(`${userId}|${d}`);
      let share = 1, reason = "no_punch";
      if (lv && lv.paid + lv.unpaid > 0) {
        share  = lv.unpaid / (lv.paid + lv.unpaid);
        reason = lv.paid > 0 ? "partly_unpaid_leave" : "unpaid_leave";
      }
      if (share <= 0) continue;                                     // paid leave covers it
      const cut = round2(rate * share);
      deducted += rate * share;
      absent.push({ date: d, reason, deductedHours: cut });
    }
    result.set(userId, {
      baseHours:     round2(base),
      rosteredDays:  days.length,
      dailyRate:     round2(rate),
      absentDates:   absent,
      deductedHours: round2(deducted),
      hours:         round2(Math.max(0, base - deducted)),
      noSchedule:    false,
      countedThrough: lastCounted,
      holidayLeaveDates: hlDays,
    });
  }
  return result;
}

/**
 * Active users in this cutoff's scope who are on fixed hours themselves and
 * whose department's master switch is on.
 * @returns {Promise<Map<string, number>>} userId -> department fixedHoursPerCutoff
 */
async function getFixedHoursMembers(cutoffPeriod) {
  const users = await prisma.user.findMany({
    where: {
      ...HUMAN_ONLY,
      companyId: cutoffPeriod.companyId,
      status:    "active",
      fixedHoursEnabled: true,
      ...(cutoffPeriod.departmentId ? { departmentId: cutoffPeriod.departmentId } : {}),
      department: { fixedHoursEnabled: true },
    },
    select: { id: true, department: { select: { fixedHoursPerCutoff: true } } },
  });
  return new Map(users.map((u) => [u.id, n(u.department.fixedHoursPerCutoff)]));
}

/**
 * Brings an open cutoff in line with the current department settings:
 * creates missing fixed-hours rows, auto-excludes members' pending
 * scheduled-day punches, keeps their off-day punches pending (OFF_DAY_NOTE),
 * and reverses all of it for users who are no longer members. Safe to call on
 * every review load / lock / finalize.
 * @returns {Promise<Set<string>>} userIds currently on fixed hours for this cutoff
 */
async function applyFixedHoursForCutoff(cutoffPeriod) {
  const { id: cutoffPeriodId } = cutoffPeriod;

  if (cutoffPeriod.status !== "open") {
    const rows = await prisma.cutoffFixedHours.findMany({
      where:  { cutoffPeriodId },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  const members   = await getFixedHoursMembers(cutoffPeriod);
  const memberIds = [...members.keys()];

  if (memberIds.length > 0) {
    await prisma.cutoffFixedHours.createMany({
      data: memberIds.map((userId) => ({
        cutoffPeriodId,
        userId,
        hours:  members.get(userId),
        status: "approved",
      })),
      skipDuplicates: true,
    });

    // BB-170: flat hours minus absent rostered days. Rows an admin edited by
    // hand (editedBy set) keep their value.
    const absences = await computeFixedHoursAbsences(cutoffPeriod, members);
    const autoRows = await prisma.cutoffFixedHours.findMany({
      where:  { cutoffPeriodId, userId: { in: memberIds }, editedBy: null },
      select: { id: true, userId: true, hours: true },
    });
    for (const row of autoRows) {
      const target = absences.get(row.userId)?.hours;
      if (target == null || Math.abs(n(row.hours) - target) < 0.005) continue;
      await prisma.cutoffFixedHours.update({ where: { id: row.id }, data: { hours: target.toFixed(2) } });
      console.log(`[BB-170] Cutoff ${cutoffPeriodId} — fixed hours for ${row.userId}: ${n(row.hours)} → ${target}`);
    }

    const offDayIds = [...await getOffDayTimeLogIds(cutoffPeriod, memberIds)];

    const excluded = await prisma.timeLogApproval.updateMany({
      where: {
        cutoffPeriodId,
        status:    "pending",
        timeLogId: { notIn: offDayIds },
        timeLog:   { userId: { in: memberIds } },
      },
      data: { status: "excluded", notes: FIXED_HOURS_NOTE },
    });
    // Off-day punches go to the admin: undo an earlier auto-exclude (e.g. a
    // shift was removed, or excluded before off-day work was supported), and
    // mark the pending ones.
    const reopened = await prisma.timeLogApproval.updateMany({
      where: { cutoffPeriodId, status: "excluded", notes: FIXED_HOURS_NOTE, timeLogId: { in: offDayIds } },
      data:  { status: "pending", notes: OFF_DAY_NOTE },
    });
    await prisma.timeLogApproval.updateMany({
      where: { cutoffPeriodId, status: "pending", notes: null, timeLogId: { in: offDayIds } },
      data:  { notes: OFF_DAY_NOTE },
    });
    if (excluded.count > 0 || reopened.count > 0) {
      console.log(`[BB-089] Cutoff ${cutoffPeriodId} — auto-excluded ${excluded.count} scheduled-day punch(es), reopened ${reopened.count} off-day punch(es) for approval`);
    }
  }

  // Employee or department switched off, or user moved departments — undo only what we did.
  const removed = await prisma.cutoffFixedHours.deleteMany({
    where: { cutoffPeriodId, userId: { notIn: memberIds } },
  });
  const restored = await prisma.timeLogApproval.updateMany({
    where: {
      cutoffPeriodId,
      status:  "excluded",
      notes:   FIXED_HOURS_NOTE,
      timeLog: { userId: { notIn: memberIds } },
    },
    data: { status: "pending", notes: null },
  });
  await prisma.timeLogApproval.updateMany({
    where: { cutoffPeriodId, status: "pending", notes: OFF_DAY_NOTE, timeLog: { userId: { notIn: memberIds } } },
    data:  { notes: null },
  });
  if (removed.count > 0 || restored.count > 0) {
    console.log(`[BB-089] Reverted fixed hours in cutoff ${cutoffPeriodId} — ${removed.count} row(s) removed, ${restored.count} punch(es) back to pending`);
  }

  return new Set(memberIds);
}

/**
 * Paid, approved LeaveDay hours per user within [periodStart, periodEnd] —
 * same filter as payrollExportService's ptoHours.
 * @returns {Promise<Map<string, number>>}
 */
async function getPaidLeaveHoursByUser(userIds, periodStart, periodEnd) {
  if (userIds.length === 0) return new Map();
  const leaveDays = await prisma.leaveDay.findMany({
    where: {
      date:   { gte: periodStart, lte: periodEnd },
      isPaid: true,
      revertedAt: null, // BB-125
      leave:  { status: "approved", userId: { in: userIds } },
    },
    select: { hours: true, leave: { select: { userId: true } } },
  });
  const byUser = new Map();
  for (const ld of leaveDays) {
    byUser.set(ld.leave.userId, (byUser.get(ld.leave.userId) ?? 0) + n(ld.hours));
  }
  return byUser;
}

/** Fixed hours include paid leave: the rest is regular. */
function splitFixedHours(hours, leaveHours) {
  return {
    hours:        parseFloat(n(hours).toFixed(2)),
    leaveHours:   parseFloat(leaveHours.toFixed(2)),
    regularHours: parseFloat(Math.max(0, n(hours) - leaveHours).toFixed(2)),
  };
}

/**
 * Fixed-hours rows for a cutoff, with the regular/leave split — the shape
 * returned to the review page and the cutoff summary.
 */
async function getFixedHoursForCutoff(cutoffPeriod) {
  const rows = await prisma.cutoffFixedHours.findMany({
    where:   { cutoffPeriodId: cutoffPeriod.id },
    include: {
      user:   {
        select: {
          id: true, email: true, username: true, departmentId: true, profile: true,
          department: { select: { fixedHoursPerCutoff: true } },
        },
      },
      editor: { select: { id: true, profile: { select: { firstName: true, lastName: true } } } },
    },
  });
  const leaveByUser = await getPaidLeaveHoursByUser(
    rows.map((r) => r.userId),
    cutoffPeriod.periodStart,
    cutoffPeriod.periodEnd
  );
  // BB-170: how the hours were reached (open cutoffs only; locked/processed
  // cutoffs keep their stored hours and return absences: null).
  const absences = cutoffPeriod.status === "open"
    ? await computeFixedHoursAbsences(
        cutoffPeriod,
        new Map(rows.map((r) => [r.userId, n(r.user.department?.fixedHoursPerCutoff ?? 80)]))
      )
    : new Map();
  return rows
    .map((r) => ({
      id:       r.id,
      userId:   r.userId,
      user:     r.user,
      status:   r.status,
      ...splitFixedHours(r.hours, leaveByUser.get(r.userId) ?? 0),
      editedBy: r.editor,
      editedAt: r.editedAt,
      notes:    r.notes,
      // BB-170: { baseHours, rosteredDays, dailyRate, absentDates[{date, reason,
      // deductedHours}], deductedHours, hours (calculated), noSchedule, countedThrough,
      // manualOverride }. manualOverride = an admin set the hours; they aren't recalculated.
      absences: absences.has(r.userId)
        ? { ...absences.get(r.userId), manualOverride: r.editedBy != null }
        : null,
    }))
    .sort((a, b) => (a.user.profile?.lastName || "").localeCompare(b.user.profile?.lastName || ""));
}

/**
 * Admin override of one fixed-hours row (open cutoffs only).
 * @returns {Promise<{ status: number, message: string, data?: object }>}
 */
async function updateFixedHours(cutoffPeriod, fixedHoursId, { hours, notes, userId, auto = false }) {
  if (cutoffPeriod.status !== "open") {
    return { status: 400, message: `Cannot edit fixed hours on a ${cutoffPeriod.status} cutoff period.` };
  }

  // BB-170: { auto: true } drops the manual override — the hours go back to
  // the calculated value (flat hours minus absent rostered days).
  if (auto === true) {
    const row = await prisma.cutoffFixedHours.findUnique({
      where:   { id: fixedHoursId },
      include: { user: { select: { department: { select: { fixedHoursPerCutoff: true } } } } },
    });
    if (!row || row.cutoffPeriodId !== cutoffPeriod.id) {
      return { status: 404, message: "Fixed hours record not found in this cutoff period." };
    }
    const base = n(row.user.department?.fixedHoursPerCutoff ?? 80);
    const calc = (await computeFixedHoursAbsences(cutoffPeriod, new Map([[row.userId, base]]))).get(row.userId);
    const updated = await prisma.cutoffFixedHours.update({
      where: { id: fixedHoursId },
      data:  {
        hours: calc.hours.toFixed(2), editedBy: null, editedAt: null,
        ...(notes !== undefined && { notes: notes || null }),
      },
    });
    const leaveByUser = await getPaidLeaveHoursByUser([updated.userId], cutoffPeriod.periodStart, cutoffPeriod.periodEnd);
    return {
      status:  200,
      message: "Fixed hours set back to the calculated value.",
      data: {
        ...updated,
        ...splitFixedHours(updated.hours, leaveByUser.get(updated.userId) ?? 0),
        absences: { ...calc, manualOverride: false },
      },
    };
  }

  const value = Number(hours);
  if (hours === undefined || hours === null || hours === "" || !Number.isFinite(value) || value < 0 || value > 999) {
    return { status: 400, message: "hours must be a number between 0 and 999." };
  }

  const row = await prisma.cutoffFixedHours.findUnique({ where: { id: fixedHoursId } });
  if (!row || row.cutoffPeriodId !== cutoffPeriod.id) {
    return { status: 404, message: "Fixed hours record not found in this cutoff period." };
  }

  const updated = await prisma.cutoffFixedHours.update({
    where: { id: fixedHoursId },
    data: {
      hours:    value.toFixed(2),
      editedBy: userId,
      editedAt: new Date(),
      ...(notes !== undefined && { notes: notes || null }),
    },
  });

  const leaveByUser = await getPaidLeaveHoursByUser([updated.userId], cutoffPeriod.periodStart, cutoffPeriod.periodEnd);
  return {
    status:  200,
    message: "Fixed hours updated.",
    data: {
      ...updated,
      ...splitFixedHours(updated.hours, leaveByUser.get(updated.userId) ?? 0),
    },
  };
}

module.exports = {
  computeFixedHoursAbsences,
  FIXED_HOURS_NOTE,
  OFF_DAY_NOTE,
  getOffDayTimeLogIds,
  applyFixedHoursForCutoff,
  getFixedHoursForCutoff,
  updateFixedHours,
  splitFixedHours,
};
