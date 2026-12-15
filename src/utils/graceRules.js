// src/utils/graceRules.js
// BB-121 (user, 2026-12-14): one place for the two approval grace settings, so the
// DayCare and B&C cutoff strategies read them the same way and nothing is
// hard-coded per strategy.
//
//   gracePeriodMinutes         late clock-in within N min → counted from the shift start
//   earlyClockOutGraceMinutes  early clock-out within N min → counted to the shift end
//
// A setting of 0 means OFF (no grace). Missing (null) = the schema default
// (15 / 20), same as before. Late grace keeps its +59 s (a punch at 8:15:40 on an
// 8:00 shift with 15 min grace is still within grace), as everywhere else.

const DEFAULT_LATE_GRACE_MINUTES      = 15;
const DEFAULT_EARLY_OUT_GRACE_MINUTES = 20;

/** Company fields graceRulesFor needs; spread into a prisma `select`. */
const GRACE_SELECT = { gracePeriodMinutes: true, earlyClockOutGraceMinutes: true };

function minutesOr(value, fallback) {
  const n = value == null ? fallback : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * @param {{ gracePeriodMinutes?: number|null, earlyClockOutGraceMinutes?: number|null }} company
 * @returns {{ lateGraceMinutes: number, lateGraceMs: number, earlyOutGraceMinutes: number, earlyOutGraceMs: number }}
 *          0 ms = that grace is off.
 */
function graceRulesFor(company) {
  const lateGraceMinutes     = minutesOr(company?.gracePeriodMinutes,        DEFAULT_LATE_GRACE_MINUTES);
  const earlyOutGraceMinutes = minutesOr(company?.earlyClockOutGraceMinutes, DEFAULT_EARLY_OUT_GRACE_MINUTES);
  return {
    lateGraceMinutes,
    lateGraceMs:     lateGraceMinutes > 0 ? (lateGraceMinutes * 60 + 59) * 1000 : 0,
    earlyOutGraceMinutes,
    earlyOutGraceMs: earlyOutGraceMinutes * 60 * 1000,
  };
}

/**
 * Raw approval: the grace a real punch earns against its shift window.
 * Late within grace → credit from the shift start; early clock-out within grace
 * → credit to the shift end. Times are never rewritten; this only says how much
 * to add to the paid hours.
 *
 * @returns {{ lateCreditMs: number, earlyOutCreditMs: number, creditedIn: Date, creditedOut: Date|null }}
 */
function rawGraceCredit({ timeIn, timeOut, scheduledStart, scheduledEnd, rules }) {
  const inAt  = new Date(timeIn);
  const outAt = timeOut ? new Date(timeOut) : null;
  let lateCreditMs = 0;
  let earlyOutCreditMs = 0;
  if (scheduledStart) {
    const lateMs = inAt - new Date(scheduledStart);
    if (lateMs > 0 && lateMs <= rules.lateGraceMs) lateCreditMs = lateMs;
  }
  if (scheduledEnd && outAt) {
    const earlyMs = new Date(scheduledEnd) - outAt;
    if (earlyMs > 0 && earlyMs <= rules.earlyOutGraceMs) earlyOutCreditMs = earlyMs;
  }
  return {
    lateCreditMs,
    earlyOutCreditMs,
    creditedIn:  lateCreditMs     ? new Date(scheduledStart) : inAt,
    creditedOut: earlyOutCreditMs ? new Date(scheduledEnd)   : outAt,
  };
}

module.exports = {
  GRACE_SELECT,
  graceRulesFor,
  rawGraceCredit,
  DEFAULT_LATE_GRACE_MINUTES,
  DEFAULT_EARLY_OUT_GRACE_MINUTES,
};
