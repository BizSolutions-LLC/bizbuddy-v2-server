// src/services/cutoff/daycareCutoffStrategy.js
//
// Cutoff approval strategy for DayCare / Driver-Aide companies.
// Handles: single approve/exclude, bulk approve, conflict resolution.
//
// FROZEN once extracted — changes here affect DayCare only.
// New company types → new strategy file, not a branch inside this one.

const { prisma }                = require("@config/connection");
const moment                    = require("moment-timezone");
const { computeTimeLogSummary,
        lunchDeductionFor }     = require("@services/timeLogComputeService");
const { lunchOverlapMs }        = require("@services/timeLogComputeUtils");
const { recomputeOtForTimeLog,
        recomputeAllOtForCutoff } = require("./cutoffOtService");
const { findShiftForPunch }     = require("./shiftLookupUtils");
const { isOnPartLeave, isSegmentOnPartLeave, workedPart } = require("@services/Leave/partialLeaveService"); // BB-168
const { capToPreApproval }      = require("@services/Features/overtimeRequestService"); // BB-161
const { isDriverSegmentPunchType, lastDriverSegment, applyTrainingHours } = require("@utils/punchTypeUtils");
const { revertLeaveForPunch, honorPunchResult } = require("./leaveConflictCredit");
const { graceRulesFor }         = require("@utils/graceRules"); // BB-121: grace settings, 0 = off

// ── Strategy-level HTTP error ─────────────────────────────────────────────────
class StrategyError extends Error {
  constructor(message, statusCode = 400, code = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.name = "StrategyError";
  }
}

// ── Exclude note (BB-121) ─────────────────────────────────────────────────────
// TimeLogApproval has one `notes` column. Keep both the reason and the free-text
// note when both are sent ("reason — note"); before this, the note was dropped.
// Shared with the B&C strategy.
function buildExcludeNote(reason, notes, action) {
  const r = typeof reason === "string" ? reason.trim() : "";
  const n = typeof notes  === "string" ? notes.trim()  : "";
  if (r && n) return r === n ? r : `${r} — ${n}`;
  if (r || n) return r || n;
  return action === "reject" ? "Rejected by supervisor" : null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * After each DRIVER_AIDE segment is decided, check whether all sibling segments
 * for the same punch are now terminal (approved or excluded — BB-057: excluded is
 * a decided state, not a lesser/incomplete one, so it must not block this the same
 * way a still-pending segment does). If so, write the reviewed hours back to the
 * TimeLog segment fields — approved segments get their actualHours, excluded
 * segments get 0 — so the timelog detail view reflects the reviewed reality instead
 * of staying stuck on pre-review computeTimeLogSummary output.
 *
 * Fires automatically — no manual trigger needed. Safe to call after every
 * DRIVER_AIDE approval; no-ops when siblings are still pending.
 */
async function syncApprovedSegmentsToTimeLog(timeLogId, cutoffPeriodId) {
  const pendingCount = await prisma.timeLogApproval.count({
    where: { timeLogId, cutoffPeriodId, status: { notIn: ["approved", "excluded"] } },
  });
  if (pendingCount > 0) return;

  const segs = await prisma.timeLogApproval.findMany({
    where:  { timeLogId, cutoffPeriodId, status: { in: ["approved", "excluded"] } },
    select: { segmentType: true, actualHours: true, status: true },
  });
  if (segs.length === 0) return; // no rows in this cutoff — nothing reviewed to write back

  const segMap = {};
  for (const s of segs) {
    // Excluded segments contribute 0 hours — actualHours stays null on those rows.
    segMap[s.segmentType] = s.status === "approved" && s.actualHours != null
      ? parseFloat(s.actualHours.toString())
      : 0;
  }

  const netWorkedHours = parseFloat(
    Object.values(segMap).reduce((sum, h) => sum + h, 0).toFixed(2)
  );

  await prisma.timeLog.update({
    where: { id: timeLogId },
    data: {
      ...(segMap.driver_am != null && { driverAmSegmentHours: segMap.driver_am }),
      ...(segMap.regular   != null && { regularSegmentHours:  segMap.regular   }),
      ...(segMap.driver_pm != null && { driverPmSegmentHours: segMap.driver_pm }),
      netWorkedHours,
      rawOtMinutes: 0,
    },
  });

  console.log(
    `[✅ DayCare] Segment sync-back: ${timeLogId}` +
    ` AM:${segMap.driver_am ?? "-"} REG:${segMap.regular ?? "-"} PM:${segMap.driver_pm ?? "-"}` +
    ` net:${netWorkedHours}h`
  );
}

/**
 * After a REGULAR punch's (single) approval, write the approved actualHours back
 * to TimeLog.netWorkedHours so the Punch Logs / timelog detail view matches the
 * approved payroll figure instead of the pre-approval computeTimeLogSummary value.
 *
 * Unlike DRIVER_AIDE (3 sibling segments, gated on all-approved), REGULAR has
 * exactly one TimeLogApproval per TimeLog — safe to sync immediately.
 */
async function syncApprovedRegularToTimeLog(timeLogId, actualHours) {
  if (actualHours == null) return;
  await prisma.timeLog.update({
    where: { id: timeLogId },
    data:  { netWorkedHours: actualHours },
  });
}

/**
 * BB-149: approved hours for a TRAINING punch. Recomputes the TimeLog first
 * (applyTrainingHours: clock span − coffee breaks − lunch deduction, no cap), so
 * the punch log and the approval always show the same hours.
 * Was min(raw span, defaultShiftHours) with no break/lunch deduction.
 * Refuses an open punch — there are no real hours to credit yet.
 *
 * BB-149 follow-up: Edit works for Training. Edited times (from the cutoff page's
 * Edit) replace the punch times before the recompute, exactly like a Regular edit:
 * the real punch stays in originalTimeIn/Out (only if empty), so Reset restores it.
 * Returns { hours, clockIn, clockOut } — the times the hours were computed from.
 */
async function approvedTrainingHours(timeLog, companyId, { editedClockIn, editedClockOut } = {}) {
  const clockIn  = editedClockIn  ? new Date(editedClockIn)  : new Date(timeLog.timeIn);
  const clockOut = editedClockOut ? new Date(editedClockOut) : (timeLog.timeOut ? new Date(timeLog.timeOut) : null);

  if (!clockOut) {
    throw new StrategyError("This training punch has no clock-out yet. Approve it after the employee clocks out.");
  }
  if (isNaN(clockIn) || isNaN(clockOut)) {
    throw new StrategyError("Edited clock-in or clock-out is not a valid date/time.");
  }
  if (clockOut <= clockIn) {
    throw new StrategyError("Edited clock-out must be after clock-in.");
  }
  if (clockOut - clockIn > 24 * 3600000) {
    throw new StrategyError("Edited training punch can't be longer than 24 hours.");
  }

  const changed =
    clockIn.getTime() !== new Date(timeLog.timeIn).getTime() ||
    !timeLog.timeOut || clockOut.getTime() !== new Date(timeLog.timeOut).getTime();
  if (changed) {
    await prisma.timeLog.update({
      where: { id: timeLog.id },
      data: {
        originalTimeIn:  timeLog.originalTimeIn  || timeLog.timeIn,
        originalTimeOut: timeLog.originalTimeOut || timeLog.timeOut,
        timeIn:          clockIn,
        timeOut:         clockOut,
      },
    });
  }

  const updated = await applyTrainingHours(timeLog.id, companyId);
  return { hours: parseFloat(Number(updated?.netWorkedHours ?? 0).toFixed(2)), clockIn, clockOut };
}

/**
 * BB-124 follow-up: Driver/Aide segment clock-out in Raw mode. Rule (user, 2026-11-25): Schedule =
 * the company accepts the fixed segment window; Raw = what actually happened.
 * Before this, Raw used the real clock-out only on the LAST segment, so an AM or
 * Regular segment was paid to its end even when the employee had already left
 * (e.g. clock-out 11:59 AM, Regular 8:00–1:30 paid 5.50h instead of 4.0h).
 * Now in Raw a segment never ends after the real clock-out, and a segment that
 * starts after the clock-out ends at its start (0h). Schedule is unchanged.
 */
function capRawSegmentOut(approvalMode, approvedIn, approvedOut, timeOut) {
  if (approvalMode !== "raw" || !approvedOut || !timeOut) return approvedOut;
  let out = new Date(Math.min(approvedOut.getTime(), new Date(timeOut).getTime()));
  if (approvedIn && out < approvedIn) out = new Date(approvedIn);
  return out;
}

function calculateHours(timeIn, timeOut) {
  if (!timeIn || !timeOut) return 0;
  // BB-121: never store negative hours (a schedule that ends before the
  // clock-in used to give e.g. −15h).
  return Math.max(0, (new Date(timeOut) - new Date(timeIn)) / 3600000);
}

/**
 * BB-121: Approve Schedule produced a clock-out before the clock-in (the punch
 * is outside its schedule window). Log it and end at the clock-in (0h) so the
 * TimeLog never gets timeOut < timeIn. The real times stay in originalTimeIn/Out.
 */
function clampOutsideSchedule(timeLogId, finalClockIn, finalClockOut) {
  if (finalClockIn && finalClockOut && finalClockOut < finalClockIn) {
    console.warn(`[daycareCutoffStrategy] Punch ${timeLogId} is outside its schedule window; hours set to 0.`);
    return new Date(finalClockIn);
  }
  return finalClockOut;
}

/**
 * BB-121: lunch hours taken off a REGULAR approval, from the company settings.
 *   - Department "Paid lunch breaks" (paidBreak) → 0.
 *   - Unpaid → the same rule as the punch summary and B&C (lunchDeductionFor):
 *     deductible auto-lunch → its minutes; non-deductible auto-lunch → 0;
 *     punched lunch → max(punched, company minimum); none → company minimum.
 * PadPro (minimum 0) only loses a punched lunch; BizSolutions (minimum 60) an hour.
 */
function regularLunchHours(timeLog, company, onPartLeave = false) {
  if (timeLog?.user?.department?.paidBreak) return 0;
  const minimumLunchMins = company?.minimumLunchMinutes ?? 60;
  // BB-168: approved leave on the rest of the shift → only a punched lunch comes off.
  return Math.max(0, lunchDeductionFor(timeLog, minimumLunchMins, { noAutoLunch: onPartLeave })) / 60;
}

/** BB-168: approved leave covers part of the picked shift. */
function pickOnPartLeave(timeLog, pick) {
  if (!pick) return false;
  return isOnPartLeave({
    userId: timeLog.userId, dateStr: pick.dateStr, start: pick.scheduledStart, end: pick.scheduledEnd,
  });
}

/** Hours minus the lunch deduction, never below 0. */
function netOfLunch(hours, lunchHours) {
  return hours == null ? null : Math.max(0, hours - lunchHours);
}

/**
 * BB-121: approval note for an Edit — the reason is required (5–500 chars).
 * Returns the note to store; throws EDIT_REASON_REQUIRED otherwise.
 */
function editNote(reason, notes) {
  const why = String(reason ?? notes ?? "").trim();
  if (why.length < 5 || why.length > 500) {
    throw new StrategyError(
      "A reason (5–500 characters) is required to approve with edited times.", 400, "EDIT_REASON_REQUIRED"
    );
  }
  const extra = reason != null && notes && String(notes).trim() !== why ? ` — ${String(notes).trim()}` : "";
  return `${why}${extra}`;
}

/**
 * BB-121: the approved clock-in / clock-out of a REGULAR punch (glossary,
 * docs/CUTOFF_PAGE_GLOSSARY.md, agreed 2026-11-27).
 *
 *   schedule — the shift as scheduled, period: shift start → shift end,
 *              whatever the punch. "With OT" keeps the real clock-out when the
 *              employee stayed past the shift end. No shift → real times.
 *   raw      — the real punch, with the company's grace settings:
 *              late within the grace period → shift start (beyond → real);
 *              early clock-out within Early Clock-Out Grace → shift end
 *              (beyond → real). Early clock-in and staying late count as real.
 *   edit     — the edited times (the side not edited stays real). No snap.
 *
 * BB-168, approved leave on part of the shift (onPartLeave): the leave pays the rest, so
 * Scheduled = the worked part of the shift (refused when none of it was worked) and Raw
 * has no grace. Otherwise the same minutes would be paid twice.
 *
 * Lunch is taken off afterwards by the caller (regularLunchHours).
 * @returns {{ finalClockIn: Date, finalClockOut: Date|null, writeTimes: boolean, approvedClockIn: Date }}
 */
function regularApprovalTimes({ timeLog, mode, withOT, editedClockIn, editedClockOut, pick, graceMs, earlyOutGraceMs, onPartLeave = false }) {
  const realIn  = new Date(timeLog.timeIn);
  const realOut = timeLog.timeOut ? new Date(timeLog.timeOut) : null;

  if (mode === "edit") {
    const inAt  = editedClockIn  ? new Date(editedClockIn)  : realIn;
    const outAt = editedClockOut ? new Date(editedClockOut) : realOut;
    if (isNaN(inAt) || (outAt && isNaN(outAt))) {
      throw new StrategyError("Edited clock-in or clock-out is not a valid date/time.");
    }
    if (outAt && outAt <= inAt) throw new StrategyError("Edited clock-out must be after clock-in.");
    return { finalClockIn: inAt, finalClockOut: outAt, writeTimes: true, approvedClockIn: inAt };
  }

  if (mode === "schedule") {
    if (!pick) return { finalClockIn: realIn, finalClockOut: realOut, writeTimes: true, approvedClockIn: realIn };
    if (onPartLeave) {
      const worked = workedPart(realIn, realOut, pick.scheduledStart, pick.scheduledEnd);
      if (!worked) {
        throw new StrategyError(
          "This shift is already paid by approved leave and wasn't worked. Pick the shift that was worked, or use Raw.",
          409, "SHIFT_ON_LEAVE"
        );
      }
      const end = withOT && realOut > pick.scheduledEnd ? realOut : worked.end;
      return { finalClockIn: worked.start, finalClockOut: end, writeTimes: true, approvedClockIn: worked.start };
    }
    let outAt = pick.scheduledEnd;
    if (withOT && realOut && realOut > pick.scheduledEnd) outAt = realOut;
    return { finalClockIn: pick.scheduledStart, finalClockOut: outAt, writeTimes: true, approvedClockIn: pick.scheduledStart };
  }

  // raw
  let inAt  = realIn;
  let outAt = realOut;
  if (pick && !onPartLeave) {
    const lateMs = inAt - pick.scheduledStart;
    if (lateMs > 0 && lateMs <= graceMs) inAt = pick.scheduledStart;
    if (outAt) {
      const earlyMs = pick.scheduledEnd - outAt;
      if (earlyMs > 0 && earlyMs <= earlyOutGraceMs) outAt = pick.scheduledEnd;
    }
  }
  // The punch's own clock-in stays the displayed approved clock-in (grace only affects hours).
  return { finalClockIn: inAt, finalClockOut: outAt, writeTimes: false, approvedClockIn: realIn };
}

/** BB-121: Scheduled on a multi-shift day needs the shift picked. */
function requireShiftPick(pick, mode, shiftId) {
  if (mode !== "schedule") return;
  if (shiftId && !pick) {
    throw new StrategyError("The selected shift is not one of this employee's shifts on that day.", 400, "SHIFT_NOT_ON_DAY");
  }
  if (!shiftId && !pick) {
    // Scheduled pays the shift; without one there's nothing to pay. Raw / Edit still work.
    throw new StrategyError(
      "No shift found for this day. Add the shift first, then approve as Scheduled (or use Raw / Edit).", 400, "NO_SHIFT_FOR_DAY"
    );
  }
  if (!shiftId && pick?.candidateCount > 1) {
    throw new StrategyError(
      "This day has more than one shift. Pick the shift to approve as Scheduled.", 400, "SHIFT_REQUIRED"
    );
  }
}

// ── Approval include for single-record operations ─────────────────────────────
const APPROVAL_INCLUDE = {
  timeLog: {
    include: {
      user: {
        select: {
          id: true,
          departmentId: true,
          // BB-121: Department Lunch Break Policy (paid / unpaid) for REGULAR approvals
          department: { select: { paidBreak: true } },
        },
      },
    },
  },
};

// ── approveSingle ─────────────────────────────────────────────────────────────

async function approveSingle(approvalId, {
  cutoffPeriodId, action, approvalMode, userId, companyId,
  notes, reason, withOT, shiftId, editedClockIn, editedClockOut,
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
    console.log("[✅ DayCare] Record excluded", approvalId);
    return { message: "Record excluded from payroll.", data: updated };
  }

  // BB-121: Edit (approve with edited times) needs a reason.
  const isEdit      = !!(editedClockIn || editedClockOut);
  const approveNote = isEdit ? editNote(reason, notes) : notes;

  // ── Approve ───────────────────────────────────────────────────────────────
  const company = await prisma.company.findUnique({
    where:  { id: companyId },
    select: { gracePeriodMinutes: true, timeZone: true, defaultShiftHours: true, minimumLunchMinutes: true, earlyClockOutGraceMinutes: true },
  });
  // BB-121: grace settings from one place (0 = off). See utils/graceRules.js.
  const graceRules         = graceRulesFor(company);
  const graceMs            = graceRules.lateGraceMs;
  const companyTz          = company?.timeZone || "America/Los_Angeles";
  const timeLog            = approval.timeLog;

  // ── TRAINING (BB-149): real net hours, no cap; Edit's times honoured ────────
  if (timeLog.punchType === "TRAINING") {
    const { hours: trainingHours, clockIn, clockOut } =
      await approvedTrainingHours(timeLog, companyId, { editedClockIn, editedClockOut });
    const updated = await prisma.timeLogApproval.update({
      where: { id: approvalId },
      data: {
        status:           "approved",
        approvedBy:       userId,
        approvedAt:       new Date(),
        approvedClockIn:  clockIn,
        approvedClockOut: clockOut,
        scheduledHours:   trainingHours,
        actualHours:      trainingHours,
        approvalMode:     isEdit ? "edit" : (approvalMode === "raw" ? "raw" : "schedule"),
        approvedShiftId:  null,
        ...(approveNote && { notes: approveNote }),
      },
    });
    recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
      console.error("[OT] recompute failed after training approve:", e.message)
    );
    console.log("[✅ DayCare] Training record approved", approvalId, `(${trainingHours}h net)`);
    return { message: "Training record approved successfully.", data: updated };
  }

  // ── Driver/Aide segment: trust stored computed segment hours ──────────────
  // Covers DRIVER_AIDE (full day, 3 segments) and DRIVER_AIDE_AM/PM (single-route
  // day, 2 segments — see DRIVER_SEGMENT_MAP in punchTypeUtils.js).
  if (isDriverSegmentPunchType(timeLog.punchType)) {
    return approveDriverSegment(approval, {
      approvalMode, userId, notes, cutoffPeriodId, companyId, company, graceMs,
    });
  }

  // ── REGULAR ───────────────────────────────────────────────────────────────
  // BB-121: Scheduled = the shift as scheduled; Raw = real punch + grace
  // settings; Edit = edited times. See regularApprovalTimes.
  const mode = isEdit ? "edit" : (approvalMode === "raw" ? "raw" : "schedule");
  const earlyOutGraceMs = graceRules.earlyOutGraceMs;

  // Shift date + times in the shift's own zone; on a multi-shift day the picked one.
  const pick = await findShiftForPunch({
    userId: timeLog.userId, timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
    departmentId: timeLog.user?.departmentId, companyId, companyTz, shiftId: shiftId || null,
  });
  requireShiftPick(pick, mode, shiftId);

  const onPartLeave = await pickOnPartLeave(timeLog, pick); // BB-168
  const times = regularApprovalTimes({
    timeLog, mode, withOT, editedClockIn, editedClockOut, pick, graceMs, earlyOutGraceMs, onPartLeave,
  });
  // BB-161: OT pre-approval rule — paid up to the schedule + the day's approved OT
  // (a pending OT request blocks: 409 OT_REQUEST_PENDING). No-op while the rule is off.
  let preCap;
  try {
    preCap = await capToPreApproval({
      companyId, userId: timeLog.userId, timeIn: timeLog.timeIn,
      finalClockIn: times.finalClockIn, finalClockOut: times.finalClockOut, pick,
    });
  } catch (e) {
    if (e.code === "OT_REQUEST_PENDING") throw new StrategyError(e.message, 409, e.code);
    throw e;
  }
  const finalClockIn  = preCap.finalClockIn;
  const finalClockOut = preCap.finalClockOut;
  let scheduledHours  = finalClockOut ? calculateHours(finalClockIn, finalClockOut) : null;

  await prisma.timeLog.update({
    where: { id: timeLog.id },
    data: {
      originalTimeIn:  timeLog.originalTimeIn  || timeLog.timeIn,
      originalTimeOut: timeLog.originalTimeOut || timeLog.timeOut,
      // Raw leaves the punch's times as clocked; Scheduled / Edit write the approved ones.
      ...(times.writeTimes && { timeIn: finalClockIn, timeOut: finalClockOut }),
      isApproved:      true,
    },
  });

  // BB-121: unpaid lunch comes off (Department Lunch Break Policy + minimum lunch).
  const lunchHours  = regularLunchHours(timeLog, company, onPartLeave);
  scheduledHours    = netOfLunch(scheduledHours, lunchHours);
  const actualHours = finalClockOut ? netOfLunch(calculateHours(finalClockIn, finalClockOut), lunchHours) : null;

  try {
    await computeTimeLogSummary(timeLog.id);
  } catch (err) {
    console.error(`[daycareCutoffStrategy] computeTimeLogSummary failed for ${timeLog.id}:`, err.message);
  }

  const updated = await prisma.timeLogApproval.update({
    where: { id: approvalId },
    data: {
      status:           "approved",
      approvedBy:       userId,
      approvedAt:       new Date(),
      approvedClockIn:  times.approvedClockIn,
      approvedClockOut: finalClockOut,
      scheduledHours:   scheduledHours != null ? parseFloat(scheduledHours.toFixed(2)) : null,
      actualHours:      actualHours    != null ? parseFloat(actualHours.toFixed(2))    : null,
      approvalMode:     mode,
      approvedShiftId:  pick?.userShift?.shift?.id ?? null,
      ...(approveNote && { notes: approveNote }),
    },
  });

  syncApprovedRegularToTimeLog(timeLog.id, updated.actualHours != null ? parseFloat(updated.actualHours.toString()) : null).catch((e) =>
    console.error("[sync-back] failed for regular punch after approve:", e.message)
  );

  recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
    console.error("[OT] recompute failed after regular approve:", e.message)
  );
  console.log("[✅ DayCare] Record approved", approvalId, `(${mode})`, withOT ? "(with OT)" : "", preCap.capped ? "(capped: OT pre-approval rule)" : "");
  return { message: "Time log approved successfully.", data: updated };
}

// ── approveBulk ───────────────────────────────────────────────────────────────

async function approveBulk(cutoffPeriodId, timeLogIds, { action, approvalMode, userId, companyId, notes }) {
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

  // ── Bulk approve ──────────────────────────────────────────────────────────
  const company = await prisma.company.findUnique({
    where:  { id: companyId },
    select: { gracePeriodMinutes: true, timeZone: true, defaultShiftHours: true, minimumLunchMinutes: true, earlyClockOutGraceMinutes: true },
  });
  // BB-121: grace settings from one place (0 = off). See utils/graceRules.js.
  const graceRules         = graceRulesFor(company);
  const graceMs            = graceRules.lateGraceMs;
  const companyTz          = company?.timeZone || "America/Los_Angeles";
  // Driver/Aide regular-segment cap (unchanged; Training no longer uses it — BB-149).
  const maxRegularSegHours = parseFloat((company?.defaultShiftHours ?? 8).toString());
  const earlyOutGraceMs    = graceRules.earlyOutGraceMs;
  const needsShiftPick     = []; // BB-121: Scheduled skipped — multi-shift day, pick needed
  const noShift            = []; // BB-121: Scheduled skipped — no shift that day
  const otRequestPending   = []; // BB-161: skipped — that day's OT request is still pending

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

      // ── TRAINING ────────────────────────────────────────────────────────
      if (timeLog.punchType === "TRAINING") {
        // BB-149: real net hours, no cap. An open punch throws → counted as failed.
        // Bulk approve has no Edit, so the punch's own times are used.
        const { hours: trainingHours, clockIn, clockOut } = await approvedTrainingHours(timeLog, companyId);
        await prisma.timeLogApproval.update({
          where: { id: approval.id },
          data: {
            status:           "approved",
            approvedBy:       userId,
            approvedAt:       new Date(),
            approvedClockIn:  clockIn,
            approvedClockOut: clockOut,
            scheduledHours:   trainingHours,
            actualHours:      trainingHours,
            approvalMode:     approvalMode === "raw" ? "raw" : "schedule",
            approvedShiftId:  null,
            ...(notes && { notes }),
          },
        });
        successCount++;
        continue;
      }

      // ── Driver/Aide (DRIVER_AIDE full day, or DRIVER_AIDE_AM/PM single route) ──
      if (isDriverSegmentPunchType(timeLog.punchType)) {
        try { await computeTimeLogSummary(timeLog.id); } catch (_) {}

        const fresh = await prisma.timeLog.findUnique({
          where:  { id: timeLog.id },
          select: { driverAmSegmentHours: true, regularSegmentHours: true, driverPmSegmentHours: true },
        });
        const segHoursMap = {
          driver_am: fresh?.driverAmSegmentHours,
          regular:   fresh?.regularSegmentHours,
          driver_pm: fresh?.driverPmSegmentHours,
        };
        const segHours = segHoursMap[approval.segmentType];

        // BB-168: leave on part of this segment → only what was worked, no grace.
        const segOnLeave  = await isSegmentOnPartLeave(approval, companyTz);
        const approvedIn  = approvalMode === "schedule" && !segOnLeave && approval.segmentStart
          ? new Date(approval.segmentStart)
          : approval.segmentStart
            ? new Date(Math.max(new Date(timeLog.timeIn).getTime(), new Date(approval.segmentStart).getTime()))
            : new Date(timeLog.timeIn);
        const isLastSegment = approval.segmentType === lastDriverSegment(timeLog.punchType);
        const approvedOut = capRawSegmentOut(segOnLeave ? "raw" : approvalMode, approvedIn,
          (approvalMode === "raw" && isLastSegment && timeLog.timeOut)
            ? new Date(timeLog.timeOut)
            : approval.segmentEnd
              ? new Date(approval.segmentEnd)
              : (timeLog.timeOut ? new Date(timeLog.timeOut) : null),
          timeLog.timeOut);

        // Raw mode: grace-period snap affects the hours computation only — approvedIn
        // (displayed/stored clock-in) stays the actual punch.
        let creditedIn = approvedIn;
        if (approvalMode !== "schedule" && !segOnLeave && approval.segmentStart) {
          const segStart = new Date(approval.segmentStart);
          const lateMs   = new Date(timeLog.timeIn).getTime() - segStart.getTime();
          if (lateMs > 0 && lateMs <= graceMs) creditedIn = segStart;
        }

        // BB-092: lunch inside the credited window is unpaid (same as approveSingle).
        const rawSegHours = creditedIn && approvedOut
          ? Math.max(0, calculateHours(creditedIn, approvedOut) - lunchOverlapMs(timeLog.lunchBreak, creditedIn, approvedOut) / 3600000)
          : (segHours != null ? parseFloat(segHours.toString()) : null);

        // Regular (program) segment is fixed-rate: cap at defaultShiftHours.
        // Driving segments (driver_am, driver_pm) use actual elapsed time.
        const approvedSegHours = (approval.segmentType === "regular" && rawSegHours != null)
          ? Math.min(rawSegHours, maxRegularSegHours)
          : rawSegHours;

        await prisma.timeLogApproval.update({
          where: { id: approval.id },
          data: {
            status:           "approved",
            approvedBy:       userId,
            approvedAt:       new Date(),
            approvedClockIn:  approvedIn,
            approvedClockOut: approvedOut,
            scheduledHours:   approvedSegHours != null ? parseFloat(approvedSegHours.toFixed(2)) : null,
            actualHours:      approvedSegHours != null ? parseFloat(approvedSegHours.toFixed(2)) : null,
            approvalMode:     approvalMode === "raw" ? "raw" : "schedule",
            ...(notes && { notes }),
          },
        });
        successCount++;
        continue;
      }

      // ── REGULAR ─────────────────────────────────────────────────────────
      // BB-121: same rules as single approve (regularApprovalTimes). Bulk has
      // no shift picker, so Scheduled skips multi-shift days (needsShiftPick).
      const mode = approvalMode === "raw" ? "raw" : "schedule";
      const pick = await findShiftForPunch({
        userId: timeLog.userId, timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
        departmentId: timeLog.user?.departmentId, companyId, companyTz,
      });
      if (mode === "schedule" && pick?.candidateCount > 1) {
        needsShiftPick.push(timeLog.id);
        continue;
      }
      if (mode === "schedule" && !pick) {
        noShift.push(timeLog.id); // BB-121: Scheduled needs a shift — left pending
        continue;
      }

      const onPartLeave = await pickOnPartLeave(timeLog, pick); // BB-168
      const times = regularApprovalTimes({
        timeLog, mode, withOT: false, pick, graceMs, earlyOutGraceMs, onPartLeave,
      });
      // BB-161: OT pre-approval rule (see approveSingle). A pending OT request leaves the punch pending.
      let preCap;
      try {
        preCap = await capToPreApproval({
          companyId, userId: timeLog.userId, timeIn: timeLog.timeIn,
          finalClockIn: times.finalClockIn, finalClockOut: times.finalClockOut, pick,
        });
      } catch (e) {
        if (e.code === "OT_REQUEST_PENDING") { otRequestPending.push(timeLog.id); continue; }
        throw e;
      }
      const finalClockIn  = preCap.finalClockIn;
      const finalClockOut = preCap.finalClockOut;
      let scheduledHours  = finalClockOut ? calculateHours(finalClockIn, finalClockOut) : null;

      await prisma.timeLog.update({
        where: { id: timeLog.id },
        data: {
          originalTimeIn:  timeLog.originalTimeIn  || timeLog.timeIn,
          originalTimeOut: timeLog.originalTimeOut || timeLog.timeOut,
          ...(times.writeTimes && { timeIn: finalClockIn, timeOut: finalClockOut }),
          isApproved:      true,
        },
      });

      // BB-121: unpaid lunch comes off (Department Lunch Break Policy + minimum lunch).
      const lunchHours  = regularLunchHours(timeLog, company, onPartLeave);
      scheduledHours    = netOfLunch(scheduledHours, lunchHours);
      const actualHours = finalClockOut ? netOfLunch(calculateHours(finalClockIn, finalClockOut), lunchHours) : null;

      try { await computeTimeLogSummary(timeLog.id); } catch (_) {}

      await prisma.timeLogApproval.update({
        where: { id: approval.id },
        data: {
          status:           "approved",
          approvedBy:       userId,
          approvedAt:       new Date(),
          approvedClockIn:  times.approvedClockIn,
          approvedClockOut: finalClockOut,
          scheduledHours:   scheduledHours != null ? parseFloat(scheduledHours.toFixed(2)) : null,
          actualHours:      actualHours    != null ? parseFloat(actualHours.toFixed(2))    : null,
          approvalMode:     mode,
          approvedShiftId:  pick?.userShift?.shift?.id ?? null,
          ...(notes && { notes }),
        },
      });

      syncApprovedRegularToTimeLog(timeLog.id, actualHours).catch((e) =>
        console.error("[sync-back] failed for regular punch after bulk approve:", e.message)
      );

      successCount++;
    } catch (err) {
      console.error(`[daycareCutoffStrategy] Bulk approve failed for approval ${approval.id}:`, err.message);
      failCount++;
    }
  }

  console.log(`[✅ DayCare] Bulk approve: ${successCount} approved, ${failCount} failed`);

  if (successCount > 0) {
    recomputeAllOtForCutoff(cutoffPeriodId, companyId).catch((e) =>
      console.error("[OT] recomputeAllOt failed after bulk approve:", e.message)
    );

    // Sync approved segment hours back to TimeLog fields for every Driver/Aide
    // punch that was touched. Fire-and-forget per timeLogId — each call is safe
    // to run independently.
    const driverTimeLogIds = [...new Set(
      approvals
        .filter((a) => isDriverSegmentPunchType(a.timeLog?.punchType))
        .map((a) => a.timeLog.id)
    )];
    for (const tlId of driverTimeLogIds) {
      syncApprovedSegmentsToTimeLog(tlId, cutoffPeriodId).catch((e) =>
        console.error(`[sync-back] failed for ${tlId} after bulk approve:`, e.message)
      );
    }
  }

  const pickNote = (needsShiftPick.length
    ? ` ${needsShiftPick.length} skipped: more than one shift that day, approve them one by one and pick the shift.`
    : "") + (noShift.length
    ? ` ${noShift.length} skipped: no shift that day, add the shift or approve them with Raw.`
    : "") + (otRequestPending.length
    ? ` ${otRequestPending.length} skipped: an OT request for that day is still pending, decide it first.`
    : "");
  return {
    message: `${successCount} time log(s) approved successfully.${failCount > 0 ? ` ${failCount} failed.` : ""}${pickNote}`,
    // BB-121: needsShiftPick = timeLogIds left pending (multi-shift day, Scheduled needs a pick)
    data:    { approved: successCount, failed: failCount, needsShiftPick, noShift, otRequestPending },
  };
}

// ── Driver/Aide segment approval ──────────────────────────────────────────────
// Shared by approveSingle and (BB-125) resolveConflict's "honor punch" path, so a
// Driver/Aide punch on a leave day is approved per segment — each segment keeps
// its own window and hours — instead of being snapped to a single shift.
async function approveDriverSegment(approval, { approvalMode, userId, notes, cutoffPeriodId, companyId, company, graceMs }) {
  const timeLog = approval.timeLog;
  const approvalId = approval.id;
  try { await computeTimeLogSummary(timeLog.id); } catch (_) {}

  const fresh = await prisma.timeLog.findUnique({
    where:  { id: timeLog.id },
    select: { driverAmSegmentHours: true, regularSegmentHours: true, driverPmSegmentHours: true },
  });
  const segHoursMap = {
    driver_am: fresh?.driverAmSegmentHours,
    regular:   fresh?.regularSegmentHours,
    driver_pm: fresh?.driverPmSegmentHours,
  };
  const segHours = segHoursMap[approval.segmentType];

  // "schedule" → snap clock-in to segment window start (full window credited).
  // "raw"      → use max(actual punch-in, segmentStart) — never go before the segment
  //              begins (the global clock-in precedes PM/Regular windows).
  // BB-168: leave on part of this segment → only what was worked, no grace.
  const segOnLeave  = await isSegmentOnPartLeave(approval, company?.timeZone);
  const approvedIn  = approvalMode === "schedule" && !segOnLeave && approval.segmentStart
    ? new Date(approval.segmentStart)
    : approval.segmentStart
      ? new Date(Math.max(new Date(timeLog.timeIn).getTime(), new Date(approval.segmentStart).getTime()))
      : new Date(timeLog.timeIn);
  // The chronologically-last segment for this punch type — Raw pays through actual
  // clock-out (no subsequent segment to capture that time). For DRIVER_AIDE that's
  // driver_pm; for DRIVER_AIDE_AM (no PM route that day) it's regular instead.
  // Earlier segments still cap at segmentEnd to avoid double-counting — and, in Raw,
  // at the real clock-out when the employee left before the segment ended.
  const isLastSegment = approval.segmentType === lastDriverSegment(timeLog.punchType);
  const approvedOut = capRawSegmentOut(segOnLeave ? "raw" : approvalMode, approvedIn,
    (approvalMode === "raw" && isLastSegment && timeLog.timeOut)
      ? new Date(timeLog.timeOut)
      : approval.segmentEnd
        ? new Date(approval.segmentEnd)
        : (timeLog.timeOut ? new Date(timeLog.timeOut) : null),
    timeLog.timeOut);

  // Raw mode: grace-period snap affects the hours computation only — approvedIn
  // (displayed/stored clock-in) stays the actual punch. If the punch falls within
  // the company's grace window of the segment start, hours are still credited
  // from segmentStart, matching the REGULAR-punch raw behavior below.
  let creditedIn = approvedIn;
  if (approvalMode !== "schedule" && !segOnLeave && approval.segmentStart) {
    const segStart = new Date(approval.segmentStart);
    const lateMs   = new Date(timeLog.timeIn).getTime() - segStart.getTime();
    if (lateMs > 0 && lateMs <= graceMs) creditedIn = segStart;
  }

  // Recalculate hours from the credited approved window (raw in → segment end may differ).
  // BB-092: lunch inside the credited window is unpaid in both Schedule and Raw mode.
  // (The stored segHours fallback already has lunch subtracted by computeTimeLogSummary.)
  const rawSegHours = creditedIn && approvedOut
    ? Math.max(0, calculateHours(creditedIn, approvedOut) - lunchOverlapMs(timeLog.lunchBreak, creditedIn, approvedOut) / 3600000)
    : (segHours != null ? parseFloat(segHours.toString()) : null);

  // Regular (program) segment is fixed-rate: cap at defaultShiftHours.
  // Driving segments (driver_am, driver_pm) use actual elapsed time.
  const defaultShiftHours   = parseFloat((company?.defaultShiftHours ?? 8).toString());
  const approvedSegHours    = (approval.segmentType === "regular" && rawSegHours != null)
    ? Math.min(rawSegHours, defaultShiftHours)
    : rawSegHours;

  const updated = await prisma.timeLogApproval.update({
    where: { id: approvalId },
    data: {
      status:           "approved",
      approvedBy:       userId,
      approvedAt:       new Date(),
      approvedClockIn:  approvedIn,
      approvedClockOut: approvedOut,
      scheduledHours:   approvedSegHours != null ? parseFloat(approvedSegHours.toFixed(2)) : null,
      actualHours:      approvedSegHours != null ? parseFloat(approvedSegHours.toFixed(2)) : null,
      approvalMode:     approvalMode === "raw" ? "raw" : "schedule",
      ...(notes && { notes }),
    },
  });
  recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
    console.error("[OT] recompute failed after segment approve:", e.message)
  );
  syncApprovedSegmentsToTimeLog(timeLog.id, cutoffPeriodId).catch((e) =>
    console.error("[sync-back] failed after segment approve:", e.message)
  );
  console.log("[✅ DayCare] Segment approved", approvalId, approval.segmentType, approvalMode === "schedule" ? "(segment window)" : "(raw times)");
  return { message: "Segment approved successfully.", data: updated };
}

// ── resolveConflict ───────────────────────────────────────────────────────────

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

  const company = await prisma.company.findUnique({
    where:  { id: companyId },
    select: { gracePeriodMinutes: true, timeZone: true, defaultShiftHours: true, minimumLunchMinutes: true, earlyClockOutGraceMinutes: true },
  });
  // BB-121: grace settings from one place (0 = off). See utils/graceRules.js.
  const graceRules         = graceRulesFor(company);
  const graceMs            = graceRules.lateGraceMs;
  const companyTz          = company?.timeZone || "America/Los_Angeles";

  // ── Honor leave: exclude the punch ───────────────────────────────────────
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
    console.log("[✅ DayCare] Conflict resolved — leave honored", approvalId);
    return {
      message: "Leave honored. Punch excluded from payroll.",
      data:    { choice, leaveKept: true, punchExcluded: true },
    };
  }

  const localDateStr = moment.tz(timeLog.timeIn, companyTz).format("YYYY-MM-DD");

  // ── Honor punch, Driver/Aide (BB-125): approve this segment through the normal
  // segment path in Raw mode (actual punch, grace credited). The TimeLog's times
  // are never rewritten, each segment keeps its own window and hours. The leave
  // day is reverted once — the sibling segments find it already reverted.
  if (isDriverSegmentPunchType(timeLog.punchType)) {
    await approveDriverSegment(approval, {
      approvalMode: "raw",
      userId,
      notes:        "Conflict resolved — punch takes precedence",
      cutoffPeriodId,
      companyId,
      company,
      graceMs,
    });
    const leaveResult = await revertLeaveForPunch(timeLog, localDateStr, userId);
    console.log("[✅ DayCare] Conflict resolved — Driver/Aide punch honored", approvalId, approval.segmentType);
    return honorPunchResult(choice, leaveResult);
  }

  // ── Honor punch: snap + recompute + revert the leave day ─────────────────
  // BB-121: shift date + times in the shift's own zone (localDateStr stays the
  // company-zone date for the leave lookup below).
  const schedule = await findShiftForPunch({
    userId: timeLog.userId, timeIn: timeLog.timeIn, timeOut: timeLog.timeOut,
    departmentId: timeLog.user?.departmentId, companyId, companyTz,
  });

  const onPartLeave  = await pickOnPartLeave(timeLog, schedule); // BB-168: the leave keeps the rest

  let finalClockIn   = new Date(timeLog.timeIn);
  let finalClockOut  = timeLog.timeOut ? new Date(timeLog.timeOut) : null;
  let scheduledHours = null;

  if (schedule) {
    const scheduledClockIn  = schedule.scheduledStart;
    const scheduledClockOut = schedule.scheduledEnd;

    if (finalClockIn > scheduledClockIn) {
      const rawLateMs = finalClockIn - scheduledClockIn;
      finalClockIn = !onPartLeave && rawLateMs <= graceMs ? scheduledClockIn : finalClockIn;
    } else {
      finalClockIn = scheduledClockIn;
    }
    finalClockOut = finalClockOut
      ? (finalClockOut < scheduledClockOut ? finalClockOut : scheduledClockOut)
      : scheduledClockOut;

    finalClockOut  = clampOutsideSchedule(timeLog.id, finalClockIn, finalClockOut);
    scheduledHours = calculateHours(finalClockIn, finalClockOut);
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

  try {
    await computeTimeLogSummary(timeLog.id);
  } catch (err) {
    console.error(`[daycareCutoffStrategy] computeTimeLogSummary failed for ${timeLog.id}:`, err.message);
  }

  // BB-125 (v2.11.11): actualHours is what the payroll export pays. It was never
  // set here, so every honored regular punch exported 0h. Same rule as the normal
  // Approve (approveSingle REGULAR): hours of the approved window.
  // BB-121: unpaid lunch comes off (Department Lunch Break Policy + minimum lunch).
  const lunchHours  = regularLunchHours(timeLog, company, onPartLeave);
  scheduledHours    = netOfLunch(scheduledHours, lunchHours);
  const actualHours = finalClockOut ? netOfLunch(calculateHours(finalClockIn, finalClockOut), lunchHours) : null;

  await prisma.timeLogApproval.update({
    where: { id: approvalId },
    data: {
      status:           "approved",
      approvedBy:       userId,
      approvedAt:       new Date(),
      approvedClockIn:  finalClockIn,
      approvedClockOut: finalClockOut,
      scheduledHours:   scheduledHours != null ? parseFloat(scheduledHours.toFixed(2)) : null,
      actualHours:      actualHours    != null ? parseFloat(actualHours.toFixed(2))    : null,
      notes:            "Conflict resolved — punch takes precedence",
    },
  });

  syncApprovedRegularToTimeLog(timeLog.id, actualHours != null ? parseFloat(actualHours.toFixed(2)) : null).catch((e) =>
    console.error("[sync-back] failed for regular punch after conflict resolve:", e.message)
  );

  recomputeOtForTimeLog(timeLog.id, cutoffPeriodId, companyId).catch((e) =>
    console.error("[OT] recompute failed after conflict resolve:", e.message)
  );

  const leaveResult = await revertLeaveForPunch(timeLog, localDateStr, userId);
  console.log("[✅ DayCare] Conflict resolved — punch honored", approvalId);
  return honorPunchResult(choice, leaveResult);
}

module.exports = { approveSingle, approveBulk, resolveConflict, StrategyError, buildExcludeNote, editNote, syncApprovedSegmentsToTimeLog, syncApprovedRegularToTimeLog };
