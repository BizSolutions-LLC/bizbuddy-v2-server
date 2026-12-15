// src/services/Cutoff/leaveConflictCredit.js
//
// Shared "punch wins over leave" logic, used by both daycareCutoffStrategy.js
// and bncCutoffStrategy.js's resolveConflict (manual "Honor Punch" and the
// company's "Automatically Resolve Punch-vs-Leave Conflicts" setting).
//
// BB-125: reverts only the punched DAY of the leave, not the whole request.
//   - That day's LeaveDay rows get revertedAt (+ the punch's timeLogId); every
//     hours reader skips reverted days, so the day stops counting as leave.
//   - Its paid hours go back to the balance and to the same fiscal-year lots
//     (restoreToLots), with an "adjustment" ledger row.
//   - A "reverted" ledger row records the event.
//   - The leave's actualPaidHours / actualUnpaidHours drop by that day.
//   - Once every day of the leave is reverted, Leave.status becomes "reverted".
//     Until then it stays "approved" (the client shows "Partly reverted").
// A leave approved before LeaveDay existed (no day rows) is reverted whole,
// refunding its recorded deduction.
//
// BB-168: on a day with a plotted shift that was only PARTLY worked, honoring the
// punch shortens the leave day to the part of the shift not worked instead of
// reverting it: the day's hours drop (unpaid first, then paid), the paid part
// cut goes back to the balance (adjustment), LeaveDay.originalHours keeps what it
// was and trimmedAt when. A whole shift worked (or a day with no shift) is still
// the BB-125 full revert. Which side wins follows the company setting / the
// approver's choice, exactly as before.
//
// Must be called with a `tx` already inside a prisma $transaction.

const { prisma } = require("@config/connection");
const { leaveDayWindows } = require("@utils/leaveUtils");
const { loadCreditCompanyForPolicy, isTracked, restoreToLots } = require("@services/Leave/leaveCreditService");

const r2 = (n) => Math.round(Number(n) * 100) / 100;

async function refund(tx, { leave, policyId, hours, userId, note }) {
  if (!(hours > 0) || !policyId) return;
  const existing = await tx.leaveBalance.findUnique({
    where: { userId_policyId: { userId: leave.userId, policyId } },
  });
  const balanceBefore = existing ? Number(existing.balanceHours) : 0;
  const balanceAfter  = r2(balanceBefore + hours);

  await tx.leaveBalance.upsert({
    where:  { userId_policyId: { userId: leave.userId, policyId } },
    update: { balanceHours: balanceAfter },
    create: { userId: leave.userId, policyId, balanceHours: balanceAfter },
  });

  // BB-098: put the hours back into the same fiscal-year lots the approval drew from.
  const creditCompany = await loadCreditCompanyForPolicy(tx, policyId);
  if (isTracked(creditCompany)) {
    await restoreToLots(tx, creditCompany, {
      userId: leave.userId, policyId, hours, balanceBefore, leaveId: leave.id,
    });
  }

  await tx.leaveTransaction.create({
    data: {
      userId:        leave.userId,
      policyId,
      type:          "adjustment",
      hours,
      balanceBefore,
      balanceAfter,
      leaveId:       leave.id,
      performedById: userId ?? null,
      note,
    },
  });
}

/**
 * Reverts one day of an approved leave because a punch on that day was honored.
 *
 * @param tx       prisma transaction client
 * @param leave    the Leave row (needs id, userId, policyId, leaveType)
 * @param dateStr  the punch's calendar date in the company zone, "YYYY-MM-DD"
 * @param userId   acting admin, or null for the automatic setting
 * @param timeLogId the honored punch
 * @returns {Promise<{ reverted: boolean, hours: number, leaveStatus: string|null }>}
 *   reverted=false when there was nothing left to revert (day already reverted,
 *   not a leave day, or the leave is no longer approved) — nothing was written.
 */
async function revertLeaveDayOnConflict(tx, { leave, dateStr, userId, timeLogId, kept = null }) {
  const nothing = { reverted: false, hours: 0, leaveStatus: null };
  const cause = userId ? "Reverted: punch honored over leave" : "Auto-reverted: punch honored over leave";

  const deductionTxn = await tx.leaveTransaction.findFirst({
    where:   { leaveId: leave.id, type: "deduction" },
    orderBy: { createdAt: "desc" },
  });
  const policyId = deductionTxn?.policyId ?? leave.policyId ?? leave.leaveType;

  const dayCount = await tx.leaveDay.count({ where: { leaveId: leave.id } });

  // ── Legacy leave (no LeaveDay rows): revert the whole request ──────────────
  if (dayCount === 0) {
    const claim = await tx.leave.updateMany({
      where: { id: leave.id, status: "approved" },
      data:  { status: "reverted" },
    });
    if (claim.count === 0) return nothing;
    const hours = deductionTxn ? Math.abs(Number(deductionTxn.hours)) : 0;
    await tx.leaveTransaction.create({
      data: {
        userId: leave.userId, policyId, type: "reverted", leaveId: leave.id,
        performedById: userId ?? null,
        note: `${cause} — ${dateStr} (whole leave: no per-day records)`,
      },
    });
    await refund(tx, { leave, policyId, hours, userId, note: `${cause} — ${dateStr}` });
    return { reverted: true, hours, leaveStatus: "reverted" };
  }

  // ── BB-168: partly worked shift day → shorten instead of revert ─────────────
  if (kept && kept.hours > 0.009) {
    return shrinkLeaveDay(tx, { leave, dateStr, userId, timeLogId, kept, policyId });
  }

  // ── Per-day revert ─────────────────────────────────────────────────────────
  const dayDate = new Date(`${dateStr}T00:00:00.000Z`);
  const days = await tx.leaveDay.findMany({
    where: { leaveId: leave.id, date: dayDate, revertedAt: null },
  });
  if (!days.length) return nothing;

  // The leave must still be approved — claim it first so a concurrent revert
  // (e.g. the 3 segment approvals of one Driver/Aide day) can't double-refund.
  const stillApproved = await tx.leave.updateMany({
    where: { id: leave.id, status: "approved" },
    data:  { updatedAt: new Date() },
  });
  if (stillApproved.count === 0) return nothing;

  const claimed = await tx.leaveDay.updateMany({
    where: { id: { in: days.map((d) => d.id) }, revertedAt: null },
    data:  { revertedAt: new Date(), revertedTimeLogId: timeLogId ?? null },
  });
  if (claimed.count !== days.length) {
    throw new Error(`Leave day ${dateStr} of ${leave.id} was reverted concurrently — rolled back`);
  }

  const paid   = r2(days.filter((d) => d.isPaid).reduce((s, d) => s + Number(d.hours), 0));
  const unpaid = r2(days.filter((d) => !d.isPaid).reduce((s, d) => s + Number(d.hours), 0));
  const remaining = await tx.leaveDay.count({ where: { leaveId: leave.id, revertedAt: null } });

  const current = await tx.leave.findUnique({
    where:  { id: leave.id },
    select: { actualPaidHours: true, actualUnpaidHours: true },
  });
  const leaveStatus = remaining === 0 ? "reverted" : "approved";
  await tx.leave.update({
    where: { id: leave.id },
    data: {
      ...(current?.actualPaidHours   != null && { actualPaidHours:   Math.max(0, r2(Number(current.actualPaidHours)   - paid)) }),
      ...(current?.actualUnpaidHours != null && { actualUnpaidHours: Math.max(0, r2(Number(current.actualUnpaidHours) - unpaid)) }),
      ...(remaining === 0 && { status: "reverted" }),
    },
  });

  await tx.leaveTransaction.create({
    data: {
      userId: leave.userId, policyId, type: "reverted", leaveId: leave.id,
      performedById: userId ?? null,
      note: `${cause} — ${dateStr}: ${paid}h paid${unpaid ? `, ${unpaid}h unpaid` : ""} returned`
        + (remaining === 0 ? " (all days reverted)" : ` (${remaining} leave day(s) remain)`),
    },
  });
  await refund(tx, { leave, policyId, hours: paid, userId, note: `${cause} — ${dateStr}` });

  return { reverted: true, hours: paid, leaveStatus };
}

/**
 * BB-168: the part of a leave day's shift(s) the employee did NOT punch.
 * null = not a shift day (the full BB-125 revert applies); hours 0 = whole shift worked.
 */
async function keptLeaveTimeForDay(leave, dateStr) {
  const opts = {
    requestedStartTime: leave.requestedStartTime,
    requestedEndTime:   leave.requestedEndTime,
    excludeShiftIds:    Array.isArray(leave.excludedShiftIds) ? leave.excludedShiftIds : [],
    includeWeekends:    leave.includeWeekends !== false,
  };
  const [full, left] = await Promise.all([
    leaveDayWindows(leave.userId, dateStr, dateStr, opts),
    leaveDayWindows(leave.userId, dateStr, dateStr, { ...opts, minusPunches: true }),
  ]);
  if (!full.some((w) => w.date === dateStr && w.kind === "shift")) return null;
  const ws = left.filter((w) => w.date === dateStr && w.kind === "shift");
  return {
    hours: r2(ws.reduce((t, w) => t + w.hours, 0)),
    label: ws.map((w) => `${w.startLocal}–${w.endLocal}`).join(", "),
  };
}

/**
 * BB-168: shorten one leave day to `kept.hours`. Unpaid hours are cut first, then
 * paid; the paid cut is refunded. Each row is updated only if its hours are still
 * what was read, so concurrent calls (the 3 segments of a Driver/Aide day) can't
 * cut twice — a clash rolls the transaction back.
 */
async function shrinkLeaveDay(tx, { leave, dateStr, userId, timeLogId, kept, policyId }) {
  const nothing = { reverted: false, shrunk: false, hours: 0, leaveStatus: null };
  const cause = userId ? "Shortened: punch honored over leave" : "Auto-shortened: punch honored over leave";
  const dayDate = new Date(`${dateStr}T00:00:00.000Z`);
  const days = await tx.leaveDay.findMany({
    where:   { leaveId: leave.id, date: dayDate, revertedAt: null },
    orderBy: { isPaid: "asc" }, // unpaid rows first
  });
  if (!days.length) return nothing;
  const current = r2(days.reduce((t, d) => t + Number(d.hours), 0));
  if (current <= kept.hours + 0.009) return { ...nothing, alreadyShrunk: true };

  const stillApproved = await tx.leave.updateMany({
    where: { id: leave.id, status: "approved" },
    data:  { updatedAt: new Date() },
  });
  if (stillApproved.count === 0) return nothing;

  let cut = r2(current - kept.hours);
  let cutPaid = 0, cutUnpaid = 0;
  for (const d of days) {
    if (cut <= 0) break;
    const h = Number(d.hours);
    const take = r2(Math.min(h, cut));
    if (take <= 0) continue;
    const claimed = await tx.leaveDay.updateMany({
      where: { id: d.id, hours: d.hours, revertedAt: null },
      data:  {
        hours:         r2(h - take),
        originalHours: d.originalHours ?? d.hours,
        trimmedAt:     new Date(),
      },
    });
    if (claimed.count !== 1) {
      throw new Error(`Leave day ${dateStr} of ${leave.id} was changed concurrently — rolled back`);
    }
    if (d.isPaid) cutPaid = r2(cutPaid + take); else cutUnpaid = r2(cutUnpaid + take);
    cut = r2(cut - take);
  }

  const cur = await tx.leave.findUnique({
    where:  { id: leave.id },
    select: { actualPaidHours: true, actualUnpaidHours: true },
  });
  await tx.leave.update({
    where: { id: leave.id },
    data: {
      ...(cur?.actualPaidHours   != null && { actualPaidHours:   Math.max(0, r2(Number(cur.actualPaidHours)   - cutPaid)) }),
      ...(cur?.actualUnpaidHours != null && { actualUnpaidHours: Math.max(0, r2(Number(cur.actualUnpaidHours) - cutUnpaid)) }),
    },
  });

  const note = `${cause} — ${dateStr}: leave now ${kept.label} (${kept.hours}h); `
    + `${cutPaid}h paid${cutUnpaid ? `, ${cutUnpaid}h unpaid` : ""} taken off`;
  if (cutPaid > 0) {
    await refund(tx, { leave, policyId, hours: cutPaid, userId, note });
  } else {
    // Nothing to refund (only unpaid hours cut) — still leave a trace in the ledger.
    await tx.leaveTransaction.create({
      data: {
        userId: leave.userId, policyId, type: "adjustment", hours: 0, leaveId: leave.id,
        performedById: userId ?? null, note,
      },
    });
  }
  return { reverted: false, shrunk: true, hours: cutPaid, keptHours: kept.hours, keptLabel: kept.label, leaveStatus: "approved", timeLogId };
}

/**
 * The approved leave covering a calendar day, matched by date (BB-073/BB-125).
 * Leave dates are calendar dates stored around noon in the company zone, so a
 * timestamp comparison against a morning punch misses them — compare the
 * YYYY-MM-DD part instead, same as getCutoffApprovals' conflict detection.
 */
async function findApprovedLeaveForDay(db, userId, dateStr) {
  const day = new Date(`${dateStr}T00:00:00.000Z`);
  const candidates = await db.leave.findMany({
    where: {
      userId,
      status:    "approved",
      startDate: { lte: new Date(day.getTime() + 2 * 86400000) },
      endDate:   { gte: new Date(day.getTime() - 86400000) },
    },
    orderBy: { startDate: "asc" },
  });
  return candidates.find((l) =>
    l.startDate.toISOString().slice(0, 10) <= dateStr && l.endDate.toISOString().slice(0, 10) >= dateStr
  ) ?? null;
}

// BB-125: revert the punched day of the approved leave (matched by calendar date,
// not timestamp — the BB-073 bug). Best-effort: the punch approval above already
// happened and must not be rolled back if the leave side fails; the result says
// whether it worked so callers never report a revert that didn't happen.
// Used by both cutoff strategies' resolveConflict.
async function revertLeaveForPunch(timeLog, localDateStr, userId) {
  try {
    const leave = await findApprovedLeaveForDay(prisma, timeLog.userId, localDateStr);
    if (!leave) {
      // A sibling Driver/Aide segment may have reverted it already (a 1-day leave is
      // then "reverted", no longer "approved").
      const done = await prisma.leaveDay.findFirst({
        where: { revertedTimeLogId: timeLog.id, date: new Date(`${localDateStr}T00:00:00.000Z`) },
      });
      return { reverted: false, hours: 0, leaveStatus: null, alreadyReverted: !!done };
    }
    // BB-168: worked time is known before the transaction (punches are committed).
    const kept = await keptLeaveTimeForDay(leave, localDateStr);
    const result = await prisma.$transaction(
      (tx) => revertLeaveDayOnConflict(tx, { leave, dateStr: localDateStr, userId, timeLogId: timeLog.id, kept }),
      { maxWait: 10000, timeout: 30000 } // ~15 queries; the 5 s default is tight under load
    );
    if (result.reverted) {
      console.log("[✅ BB-125] Leave day reverted and credit returned", leave.id, localDateStr, `${result.hours}h`);
      return { ...result, alreadyReverted: false };
    }
    if (result.shrunk || result.alreadyShrunk) {
      if (result.shrunk) console.log("[✅ BB-168] Leave day shortened", leave.id, localDateStr, `kept ${result.keptHours}h`, `${result.hours}h returned`);
      return { ...result, alreadyReverted: false };
    }
    // Nothing reverted: either that day was already reverted (fine) or the leave
    // has no counted day on that date (e.g. an excluded weekend) — only the first
    // counts as done.
    const done = await prisma.leaveDay.findFirst({
      where: { leaveId: leave.id, date: new Date(`${localDateStr}T00:00:00.000Z`), revertedAt: { not: null } },
    });
    return { ...result, alreadyReverted: !!done };
  } catch (leaveErr) {
    console.error("[⚠️  BB-125] Could not revert leave day:", leaveErr.message);
    return { reverted: false, hours: 0, leaveStatus: null, alreadyReverted: false, error: leaveErr.message };
  }
}

function honorPunchResult(choice, leaveResult) {
  const ok = leaveResult.reverted || leaveResult.alreadyReverted;
  const shortened = Boolean(leaveResult.shrunk || leaveResult.alreadyShrunk);
  return {
    message: leaveResult.shrunk
      ? `Punch honored. Leave shortened to ${leaveResult.keptLabel} (${leaveResult.keptHours}h)${leaveResult.hours > 0 ? ` — ${leaveResult.hours}h returned to the employee's balance` : ""}.`
      : leaveResult.alreadyShrunk
      ? "Punch honored. The leave day already covers only the time not worked."
      : leaveResult.reverted
      ? `Punch honored. Leave day reverted — ${leaveResult.hours}h returned to the employee's balance.`
      : leaveResult.alreadyReverted
        ? "Punch honored. The leave day was already reverted."
        : "Punch honored. Note: the leave day could not be reverted automatically — please review manually.",
    data: {
      choice,
      punchApproved:  true,
      leaveReverted:  ok,
      leaveCancelled: ok, // legacy name — kept for existing callers
      leaveShortened: shortened, // BB-168: the day still counts as leave, for the time not worked
      keptHours:      leaveResult.keptHours ?? null,
      revertedHours:  leaveResult.hours,
      leaveStatus:    leaveResult.leaveStatus,
    },
  };
}

module.exports = { revertLeaveDayOnConflict, findApprovedLeaveForDay, revertLeaveForPunch, honorPunchResult, keptLeaveTimeForDay };
