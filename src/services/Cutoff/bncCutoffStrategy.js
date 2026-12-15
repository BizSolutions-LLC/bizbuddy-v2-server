// src/services/cutoff/bncCutoffStrategy.js
//
// Cutoff approval strategy for B&C Residential LLC.
//
// Four approval modes (passed as `approvalMode` in the request body):
//   "schedule" — snap to the admin-selected shift (shiftId required)
//   "raw"      — approve actual punch times as-is, no snapping
//   "edit"     — approve with admin-corrected times (editedClockIn / editedClockOut required)
//   default    — falls back to "raw" when approvalMode is absent
//
// Bulk approve always uses raw mode — shift picker cannot be applied per-record in bulk.
// Conflict resolution (honor punch) uses raw mode — times are already the employee's actual punch.
//
// rawOtMinutes is always null for B&C — OT is a day/week/cutoff aggregate, not per-punch.

const { prisma }                         = require("@config/connection");
const moment                             = require("moment-timezone");
const { computeTimeLogSummary }          = require("@services/timeLogComputeService");
const { combineDateWithTimeTz }          = require("@services/timeLogComputeUtils");
const { StrategyError, buildExcludeNote, editNote } = require("./daycareCutoffStrategy");
const { findShiftForPunch }              = require("./shiftLookupUtils");
const { isOnPartLeave, workedPart }      = require("@services/Leave/partialLeaveService"); // BB-168
const { GRACE_SELECT, graceRulesFor, rawGraceCredit } = require("@utils/graceRules"); // BB-121
const { recomputeOtForTimeLog,
        recomputeAllOtForCutoff }        = require("./cutoffOtService");
const { revertLeaveForPunch, honorPunchResult } = require("./leaveConflictCredit");

// ── Raw-mode grace credit ──────────────────────────────────────────────────────
// Raw approval preserves the actual punch (TimeLog.timeIn/timeOut untouched); the
// grace the punch earns is added on top of netWorkedHours (computeBnC, no grace):
//   - late clock-in within gracePeriodMinutes → counted from the shift start;
//   - early clock-out within earlyClockOutGraceMinutes → counted to the shift end.
// Each is off when its company setting is 0 (utils/graceRules.js, same as DayCare).
//
// BB-121 (user, 2026-12-14): measured against the punch's OWN shift. It used to take
// the day's first UserShift (fetchScheduleForDate → findFirst), so on a two-shift day
// the evening punch could be compared to the morning start and lose its grace.
// Now: the shift picked in the UI (shiftId) when sent, else the shift the punch
// overlaps most, read in the shift's zone (findShiftForPunch, as DayCare does).
async function computeGraceCreditHours(timeLog, companyId, shiftId = null) {
  const company = await prisma.company.findUnique({
    where:  { id: companyId },
    select: { ...GRACE_SELECT, timeZone: true },
  });
  const rules     = graceRulesFor(company);
  if (!rules.lateGraceMs && !rules.earlyOutGraceMs) return 0;
  const companyTz = company?.timeZone || "America/Los_Angeles";

  const pick = await findShiftForPunch({
    userId: timeLog.userId, timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
    departmentId: timeLog.user?.departmentId, companyId, companyTz, shiftId: shiftId || null,
  });
  // A picked shift that isn't on the punch's day: fall back to the best match.
  const shift = pick || (shiftId ? await findShiftForPunch({
    userId: timeLog.userId, timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
    departmentId: timeLog.user?.departmentId, companyId, companyTz,
  }) : null);
  if (!shift) return 0;
  // BB-168: approved leave already pays the late / early minutes of this shift.
  if (await isOnPartLeave({
    userId: timeLog.userId, dateStr: shift.dateStr, start: shift.scheduledStart, end: shift.scheduledEnd,
  })) return 0;

  const { lateCreditMs, earlyOutCreditMs } = rawGraceCredit({
    timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
    scheduledStart: shift.scheduledStart, scheduledEnd: shift.scheduledEnd, rules,
  });
  return (lateCreditMs + earlyOutCreditMs) / 3600000;
}

// ── Approval include ──────────────────────────────────────────────────────────
const APPROVAL_INCLUDE = {
  timeLog: {
    include: {
      user: {
        select: { id: true, departmentId: true },
      },
    },
  },
};

// ── Recompute helper — runs computeBnC and reads back fresh derived fields ────
async function recomputeAndRead(timeLogId) {
  try {
    await computeTimeLogSummary(timeLogId);
  } catch (err) {
    console.error(`[bncCutoffStrategy] computeTimeLogSummary failed for ${timeLogId}:`, err.message);
  }
  return prisma.timeLog.findUnique({
    where:  { id: timeLogId },
    select: { netWorkedHours: true, scheduledHours: true, timeIn: true, timeOut: true },
  });
}

// ── approveSingle ─────────────────────────────────────────────────────────────

async function approveSingle(approvalId, {
  cutoffPeriodId, action, approvalMode,
  userId, companyId,
  shiftId, notes, reason, editedClockIn, editedClockOut,
}) {
  const approval = await prisma.timeLogApproval.findUnique({
    where:   { id: approvalId },
    include: APPROVAL_INCLUDE,
  });

  if (!approval || approval.cutoffPeriodId !== cutoffPeriodId) {
    throw new StrategyError("Approval record not found in this cutoff period.", 404);
  }
  if (approval.status !== "pending") {
    throw new StrategyError(`Cannot modify an already ${approval.status} record.`);
  }

  // ── Exclude / reject ──────────────────────────────────────────────────────
  if (action === "exclude" || action === "reject") {
    const updated = await prisma.timeLogApproval.update({
      where: { id: approvalId },
      data: {
        status:     "excluded",
        approvedBy: userId,
        approvedAt: new Date(),
        notes:      buildExcludeNote(reason, notes, action),
      },
    });
    console.log("[✅ B&C] Record excluded", approvalId);
    return { message: "Record excluded from payroll.", data: updated };
  }

  // ── Approve — mode dispatch ───────────────────────────────────────────────
  const timeLog = approval.timeLog;

  // ── Mode: schedule — snap to the admin-selected shift ────────────────────
  if (approvalMode === "schedule") {
    if (!shiftId) {
      throw new StrategyError("shiftId is required for approve-schedule mode.");
    }

    const shift = await prisma.shift.findUnique({
      where:  { id: shiftId },
      select: { startTime: true, endTime: true, timeZone: true, crossesMidnight: true, shiftName: true },
    });
    if (!shift) {
      throw new StrategyError("Selected shift not found.", 404);
    }

    const company = await prisma.company.findUnique({
      where:  { id: companyId },
      select: { ...GRACE_SELECT, timeZone: true },
    });
    const graceMs            = graceRulesFor(company).lateGraceMs; // BB-121: 0 = off
    const companyTz          = company?.timeZone || "America/Los_Angeles";
    const tz                 = shift.timeZone || companyTz;

    const timeInDate        = new Date(timeLog.timeIn);
    const scheduledClockIn  = combineDateWithTimeTz(timeInDate, shift.startTime, tz);
    let   scheduledClockOut = combineDateWithTimeTz(timeInDate, shift.endTime, tz);
    if (scheduledClockOut <= scheduledClockIn || shift.crossesMidnight) {
      scheduledClockOut = moment(scheduledClockOut).add(1, "day").toDate();
    }

    // Within grace → snap to scheduled start. Beyond grace → keep actual (employee is late).
    let finalClockIn = timeInDate;
    const rawLateMs  = timeInDate.getTime() - scheduledClockIn.getTime();
    if (rawLateMs <= graceMs) {
      finalClockIn = scheduledClockIn;
    }

    // Cap clock-out at shift end — employee cannot earn scheduled hours past it.
    let finalClockOut = timeLog.timeOut ? new Date(timeLog.timeOut) : scheduledClockOut;
    if (finalClockOut > scheduledClockOut) {
      finalClockOut = scheduledClockOut;
    }

    // BB-168: approved leave pays the rest of this shift → only the worked part, no grace.
    if (await isOnPartLeave({
      userId: timeLog.userId, dateStr: moment(timeInDate).tz(tz).format("YYYY-MM-DD"),
      start: scheduledClockIn, end: scheduledClockOut,
    })) {
      const worked = workedPart(timeLog.timeIn, timeLog.timeOut, scheduledClockIn, scheduledClockOut);
      if (!worked) {
        throw new StrategyError(
          "This shift is already paid by approved leave and wasn't worked. Pick the shift that was worked, or use Raw.",
          409, "SHIFT_ON_LEAVE"
        );
      }
      finalClockIn  = worked.start;
      finalClockOut = worked.end;
    }

    await prisma.timeLog.update({
      where: { id: timeLog.id },
      data: {
        originalTimeIn:  timeLog.originalTimeIn  || timeLog.timeIn,
        originalTimeOut: timeLog.originalTimeOut || timeLog.timeOut,
        timeIn:          finalClockIn,
        timeOut:         finalClockOut,
        isApproved:      true,
      },
    });

    const fresh = await recomputeAndRead(timeLog.id);

    const updated = await prisma.timeLogApproval.update({
      where: { id: approvalId },
      data: {
        status:           "approved",
        approvedBy:       userId,
        approvedAt:       new Date(),
        approvedClockIn:  finalClockIn,
        approvedClockOut: finalClockOut,
        scheduledHours:   fresh?.scheduledHours != null ? parseFloat(fresh.scheduledHours.toString()) : null,
        actualHours:      fresh?.netWorkedHours != null ? parseFloat(fresh.netWorkedHours.toString()) : null,
        approvalMode:     "schedule",   // BB-121
        approvedShiftId:  shiftId,      // BB-121: the picked shift
        ...(notes && { notes }),
      },
    });

    recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
      console.error("[OT] recompute failed after schedule approve:", e.message)
    );

    console.log(`[✅ B&C] Approve Schedule — ${shift.shiftName}`, approvalId);
    return { message: "Time log approved against schedule.", data: updated };
  }

  // ── Mode: edit — admin-corrected times ────────────────────────────────────
  if (approvalMode === "edit") {
    if (!editedClockIn || !editedClockOut) {
      throw new StrategyError("editedClockIn and editedClockOut are required for edit mode.");
    }
    const approveNote = editNote(reason, notes); // BB-121: reason required

    const finalClockIn  = new Date(editedClockIn);
    const finalClockOut = new Date(editedClockOut);

    await prisma.timeLog.update({
      where: { id: timeLog.id },
      data: {
        originalTimeIn:  timeLog.originalTimeIn  || timeLog.timeIn,
        originalTimeOut: timeLog.originalTimeOut || timeLog.timeOut,
        timeIn:          finalClockIn,
        timeOut:         finalClockOut,
        isApproved:      true,
      },
    });

    const fresh = await recomputeAndRead(timeLog.id);

    const updated = await prisma.timeLogApproval.update({
      where: { id: approvalId },
      data: {
        status:           "approved",
        approvedBy:       userId,
        approvedAt:       new Date(),
        approvedClockIn:  finalClockIn,
        approvedClockOut: finalClockOut,
        scheduledHours:   fresh?.scheduledHours != null ? parseFloat(fresh.scheduledHours.toString()) : null,
        actualHours:      fresh?.netWorkedHours != null ? parseFloat(fresh.netWorkedHours.toString()) : null,
        approvalMode:     "edit",       // BB-121
        approvedShiftId:  null,
        notes:            approveNote,
      },
    });

    recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
      console.error("[OT] recompute failed after edit approve:", e.message)
    );

    console.log("[✅ B&C] Approve Edit", approvalId);
    return { message: "Time log approved with corrected times.", data: updated };
  }

  // ── Mode: raw (default) — actual punch times, no modification ────────────
  await prisma.timeLog.update({
    where: { id: timeLog.id },
    data:  { isApproved: true },
  });

  const fresh       = await recomputeAndRead(timeLog.id);
  // BB-121: grace against the shift picked in the UI, else the punch's best match.
  const creditHours = await computeGraceCreditHours(timeLog, companyId, shiftId);
  const actualHours = fresh?.netWorkedHours != null
    ? parseFloat((parseFloat(fresh.netWorkedHours.toString()) + creditHours).toFixed(2))
    : null;

  const updated = await prisma.timeLogApproval.update({
    where: { id: approvalId },
    data: {
      status:           "approved",
      approvedBy:       userId,
      approvedAt:       new Date(),
      approvedClockIn:  fresh?.timeIn  ? new Date(fresh.timeIn)  : new Date(timeLog.timeIn),
      approvedClockOut: fresh?.timeOut ? new Date(fresh.timeOut) : (timeLog.timeOut ? new Date(timeLog.timeOut) : null),
      scheduledHours:   fresh?.scheduledHours != null ? parseFloat(fresh.scheduledHours.toString()) : null,
      actualHours,
      approvalMode:     "raw",          // BB-121
      approvedShiftId:  null,
      ...(notes && { notes }),
    },
  });

  recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
    console.error("[OT] recompute failed after raw approve:", e.message)
  );

  console.log("[✅ B&C] Approve Raw", approvalId, creditHours > 0 ? `(+${creditHours.toFixed(2)}h grace credit)` : "");
  return { message: "Time log approved with raw punch times.", data: updated };
}

// ── approveBulk ───────────────────────────────────────────────────────────────
// Always uses raw mode — shift picker cannot be applied per-record in bulk.

async function approveBulk(cutoffPeriodId, timeLogIds, { action, userId, companyId, notes }) {
  // ── Exclude / reject ──────────────────────────────────────────────────────
  if (action === "exclude" || action === "reject") {
    const updated = await prisma.timeLogApproval.updateMany({
      where: {
        cutoffPeriodId,
        timeLogId: { in: timeLogIds },
        status:    "pending",
      },
      data: {
        status:     "excluded",
        approvedBy: userId,
        approvedAt: new Date(),
        ...(notes && { notes }),
      },
    });
    return {
      message: `${updated.count} record(s) excluded from payroll.`,
      data:    { count: updated.count },
    };
  }

  // ── Bulk approve (raw) ────────────────────────────────────────────────────
  const approvals = await prisma.timeLogApproval.findMany({
    where: {
      cutoffPeriodId,
      timeLogId: { in: timeLogIds },
      status:    "pending",
    },
    include: APPROVAL_INCLUDE,
  });

  let successCount = 0;
  let failCount    = 0;

  for (const approval of approvals) {
    try {
      const timeLog = approval.timeLog;

      await prisma.timeLog.update({
        where: { id: timeLog.id },
        data:  { isApproved: true },
      });

      const fresh       = await recomputeAndRead(timeLog.id);
      const creditHours = await computeGraceCreditHours(timeLog, companyId);
      const actualHours = fresh?.netWorkedHours != null
        ? parseFloat((parseFloat(fresh.netWorkedHours.toString()) + creditHours).toFixed(2))
        : null;

      await prisma.timeLogApproval.update({
        where: { id: approval.id },
        data: {
          status:           "approved",
          approvedBy:       userId,
          approvedAt:       new Date(),
          approvedClockIn:  fresh?.timeIn  ? new Date(fresh.timeIn)  : new Date(timeLog.timeIn),
          approvedClockOut: fresh?.timeOut ? new Date(fresh.timeOut) : (timeLog.timeOut ? new Date(timeLog.timeOut) : null),
          scheduledHours:   fresh?.scheduledHours != null ? parseFloat(fresh.scheduledHours.toString()) : null,
          actualHours,
          approvalMode:     "raw",      // BB-121
          approvedShiftId:  null,
          ...(notes && { notes }),
        },
      });

      successCount++;
    } catch (err) {
      console.error(`[bncCutoffStrategy] Bulk approve failed for approval ${approval.id}:`, err.message);
      failCount++;
    }
  }

  console.log(`[✅ B&C] Bulk approve (raw): ${successCount} approved, ${failCount} failed`);

  if (successCount > 0) {
    recomputeAllOtForCutoff(cutoffPeriodId, companyId).catch((e) =>
      console.error("[OT] recomputeAllOt failed after bulk approve:", e.message)
    );
  }

  return {
    message: `${successCount} time log(s) approved successfully.${failCount > 0 ? ` ${failCount} failed.` : ""}`,
    data:    { approved: successCount, failed: failCount },
  };
}

// ── resolveConflict ───────────────────────────────────────────────────────────
// Honor punch uses raw approval — no snapping on conflict resolution.

async function resolveConflict(approvalId, { cutoffPeriodId, choice, userId, companyId }) {
  const approval = await prisma.timeLogApproval.findUnique({
    where:   { id: approvalId },
    include: APPROVAL_INCLUDE,
  });

  if (!approval || approval.cutoffPeriodId !== cutoffPeriodId) {
    throw new StrategyError("Approval record not found.", 404);
  }
  if (approval.status !== "pending") {
    throw new StrategyError(`Cannot resolve — record is already ${approval.status}.`);
  }

  const timeLog = approval.timeLog;

  // ── Honor leave ───────────────────────────────────────────────────────────
  if (choice === "leave") {
    await prisma.timeLogApproval.update({
      where: { id: approvalId },
      data: {
        status:     "excluded",
        approvedBy: userId,
        approvedAt: new Date(),
        notes:      "Conflict resolved — leave takes precedence",
      },
    });
    console.log("[✅ B&C] Conflict resolved — leave honored", approvalId);
    return {
      message: "Leave honored. Punch excluded from payroll.",
      data:    { choice, leaveKept: true, punchExcluded: true },
    };
  }

  // ── Honor punch: raw approval + cancel leave ──────────────────────────────
  await prisma.timeLog.update({
    where: { id: timeLog.id },
    data:  { isApproved: true },
  });

  const fresh       = await recomputeAndRead(timeLog.id);
  const creditHours = await computeGraceCreditHours(timeLog, companyId);
  const actualHours = fresh?.netWorkedHours != null
    ? parseFloat((parseFloat(fresh.netWorkedHours.toString()) + creditHours).toFixed(2))
    : null;

  await prisma.timeLogApproval.update({
    where: { id: approvalId },
    data: {
      status:           "approved",
      approvedBy:       userId,
      approvedAt:       new Date(),
      approvedClockIn:  fresh?.timeIn  ? new Date(fresh.timeIn)  : new Date(timeLog.timeIn),
      approvedClockOut: fresh?.timeOut ? new Date(fresh.timeOut) : (timeLog.timeOut ? new Date(timeLog.timeOut) : null),
      scheduledHours:   fresh?.scheduledHours != null ? parseFloat(fresh.scheduledHours.toString()) : null,
      actualHours,
      notes:            "Conflict resolved — punch takes precedence",
    },
  });

  // BB-125: revert only the punched day of the approved leave, matched by calendar
  // date in the company zone (the old timestamp lookup missed noon-stored leaves).
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { timeZone: true } });
  const localDateStr = moment.tz(timeLog.timeIn, company?.timeZone || "America/Los_Angeles").format("YYYY-MM-DD");
  const leaveResult  = await revertLeaveForPunch(timeLog, localDateStr, userId);

  console.log("[✅ B&C] Conflict resolved — punch honored", approvalId);
  return honorPunchResult(choice, leaveResult);
}

module.exports = { approveSingle, approveBulk, resolveConflict };
