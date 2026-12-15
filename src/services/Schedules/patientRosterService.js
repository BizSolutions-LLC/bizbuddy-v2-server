// src/services/Schedules/patientRosterService.js
//
// BB-159: Roster from the patient's point of view (Patient billing companies only).
//
//   Rows    = patient → slot (the patient's shift template, or the custom times of a
//             split assignment), sorted by start time.
//   Columns = days of the range.
//   Cell    = the employees scheduled on that slot that day (UserShift rows, not
//             cancelled), each with any leave covering it.
//
// Agreed with the user 2026-12-04:
//   - Only while Company.patientBillingEnabled is on (403 PATIENT_BILLING_OFF).
//   - Leave shown in the cell: APPROVED and PENDING (pending / pending_secondary),
//     code from the leave type (SL, VL, …, same codes as the Payroll Grid, BB-150)
//     + the employee's name. A cell covers the leave when the leave's dates include
//     the day and that assignment isn't deselected (Leave.excludedShiftIds), the same
//     rule as the leave's hours (calcDailyHours). Approved days returned by a punch
//     (BB-125, LeaveDay.revertedAt) don't count.
//   - Hours: scheduled hours = the slot's shift times (start → end, overnight +24h),
//     no lunch/break deduction (a schedule, not a payroll figure). Split into
//     covered (nobody on leave) and on leave (approved / pending).
//   - "Needs cover": a slot/day where every scheduled employee is on leave.
//   - Excel too (generatePatientRosterXlsx).
//
// Scope: admins, supervisors and superadmins see the whole company, the same as the
// Roster (/api/usershifts/range): a patient's slots are only complete with everyone
// on them. Department filter = the employee's department.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { resolveRequester } = require("@services/Reports/reportRequester");
const { leaveCode } = require("@services/Reports/punchLogPayrollGrid");
const { windowOf, loadPunches, lockOf } = require("@services/Schedules/rosterRules"); // BB-173

const DEFAULT_TZ = "America/Los_Angeles";
const MAX_DAYS = 62;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const LEAVE_STATUSES = ["approved", "pending", "pending_secondary"];

class PatientRosterError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const err = (status, message, code) => new PatientRosterError(status, message, code);

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const personName = (u) => `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.email || "Unknown";
const parseList = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x).trim()).filter(Boolean);
const ymdOf = (d) => d.toISOString().slice(0, 10); // @db.Date → its calendar date
// @db.Time columns are anchored to 1970-01-01 UTC: read the UTC wall clock.
const hhmm = (t) => (t ? moment.utc(t).format("HH:mm") : null);
// Roster-style short time: 8a, 10:30a, 2p
const short = (t) => {
  const m = moment.utc(t);
  return (m.minutes() ? m.format("h:mma") : m.format("ha")).slice(0, -1);
};
const shortLabel = (start, end) => `${short(start)}–${short(end)}`;
const longTime = (t) => moment.utc(t).format("h:mm A");

function spanHours(start, end, crossesMidnight) {
  const s = moment.utc(start);
  const e = moment.utc(end);
  let mins = e.hours() * 60 + e.minutes() - (s.hours() * 60 + s.minutes());
  if (crossesMidnight || mins <= 0) mins += 24 * 60;
  return r2(mins / 60);
}

function parseDay(v, name) {
  if (typeof v !== "string" || !DAY_RE.test(v) || !moment(v, "YYYY-MM-DD", true).isValid())
    throw err(400, `${name} is required as YYYY-MM-DD.`, "INVALID_QUERY");
  return v;
}

/**
 * GET /api/usershifts/patient-roster?from&to[&patientIds][&departmentId]
 */
async function buildPatientRoster(actor, query = {}) {
  const company = await prisma.company.findUnique({
    where: { id: actor.companyId },
    select: { id: true, name: true, timeZone: true, patientBillingEnabled: true },
  });
  if (!company) throw err(404, "Company not found.");
  if (!company.patientBillingEnabled)
    throw err(403, "Patient billing is off for this company. Turn it on in Company Settings first.", "PATIENT_BILLING_OFF");
  const tz = company.timeZone && moment.tz.zone(company.timeZone) ? company.timeZone : DEFAULT_TZ;

  const from = parseDay(query.from, "from");
  const to = parseDay(query.to, "to");
  if (to < from) throw err(400, "to must be on or after from.", "INVALID_QUERY");
  if (moment(to).diff(moment(from), "days") + 1 > MAX_DAYS)
    throw err(400, `The range can be at most ${MAX_DAYS} days.`, "INVALID_QUERY");
  const dates = [];
  for (let d = moment(from); d.format("YYYY-MM-DD") <= to; d.add(1, "day")) dates.push(d.format("YYYY-MM-DD"));

  const patientIds = parseList(query.patientIds || query.patientId);
  const departmentId = query.departmentId ? String(query.departmentId) : null;
  if (departmentId) {
    const dept = await prisma.department.findFirst({ where: { id: departmentId, companyId: company.id }, select: { id: true } });
    if (!dept) throw err(403, "Access denied. Department not in your company.", "FORBIDDEN");
  }

  const [patients, assignments] = await Promise.all([
    prisma.patient.findMany({
      where: { companyId: company.id, ...(patientIds.length && { id: { in: patientIds } }) },
      select: { id: true, patientNumber: true, label: true, status: true },
      orderBy: { patientNumber: "asc" },
    }),
    prisma.userShift.findMany({
      where: {
        assignedDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
        status: { not: "cancelled" },
        shift: {
          companyId: company.id,
          patientId: patientIds.length ? { in: patientIds } : { not: null },
        },
        user: { ...HUMAN_ONLY, companyId: company.id, ...(departmentId && { departmentId }) },
      },
      select: {
        id: true, userId: true, assignedDate: true, status: true,
        customStartTime: true, customEndTime: true,
        shift: { select: { id: true, shiftName: true, startTime: true, endTime: true, crossesMidnight: true, timeZone: true, patientId: true } },
        user: {
          select: {
            id: true, email: true, employeeId: true,
            profile: { select: { firstName: true, lastName: true } },
            department: { select: { id: true, name: true } },
          },
        },
      },
    }),
  ]);

  // ── Leave (approved + pending) of the scheduled employees touching the range ──
  const userIds = [...new Set(assignments.map((a) => a.userId))];
  const rangeStart = moment.tz(from, tz).startOf("day").toDate();
  const rangeEnd = moment.tz(to, tz).endOf("day").toDate();
  const leaves = userIds.length
    ? await prisma.leave.findMany({
        where: {
          userId: { in: userIds },
          status: { in: LEAVE_STATUSES },
          startDate: { lte: rangeEnd },
          endDate: { gte: rangeStart },
        },
        select: {
          id: true, userId: true, status: true, leaveType: true, policyId: true, isPaid: true,
          startDate: true, endDate: true, excludedShiftIds: true,
          days: { select: { date: true, revertedAt: true } },
        },
      })
    : [];
  const policyIds = [...new Set(leaves.map((l) => l.policyId || l.leaveType).filter(Boolean))];
  const policies = policyIds.length
    ? await prisma.leavePolicy.findMany({ where: { id: { in: policyIds } }, select: { id: true, leaveType: true } })
    : [];
  const policyName = new Map(policies.map((p) => [p.id, p.leaveType]));

  const legend = new Map(); // code → leave type name
  const leaveBy = new Map(); // userId|ymd → [{ ...leave, code, name, excluded:Set }]
  for (const l of leaves) {
    const name = policyName.get(l.policyId || l.leaveType) || l.leaveType || "Leave";
    const code = leaveCode(name);
    if (!legend.has(code)) legend.set(code, name);
    // Days returned by a punch (BB-125): every LeaveDay row of that date reverted.
    const rowsByDate = new Map();
    for (const d of l.days || []) {
      const k = ymdOf(d.date);
      if (!rowsByDate.has(k)) rowsByDate.set(k, []);
      rowsByDate.get(k).push(d);
    }
    const excluded = new Set(Array.isArray(l.excludedShiftIds) ? l.excludedShiftIds : []);
    const first = moment(l.startDate).tz(tz).format("YYYY-MM-DD");
    const last = moment(l.endDate).tz(tz).format("YYYY-MM-DD");
    for (const ymd of dates) {
      if (ymd < first || ymd > last) continue;
      const rows = rowsByDate.get(ymd);
      if (rows && rows.length && rows.every((r) => r.revertedAt)) continue;
      const k = `${l.userId}|${ymd}`;
      if (!leaveBy.has(k)) leaveBy.set(k, []);
      leaveBy.get(k).push({ id: l.id, status: l.status, code, name, isPaid: l.isPaid, excluded });
    }
  }
  const leaveFor = (userId, ymd, userShiftId) => {
    const list = (leaveBy.get(`${userId}|${ymd}`) || []).filter((l) => !l.excluded.has(userShiftId));
    if (!list.length) return null;
    // Approved wins over pending when both cover the day.
    const approved = list.filter((l) => l.status === "approved");
    const pick = approved.length ? approved : list;
    const codes = [...new Set(pick.map((l) => l.code))];
    return {
      code: codes.join("/"),
      name: [...new Set(pick.map((l) => l.name))].join(" / "),
      status: approved.length ? "approved" : "pending",
      leaveIds: pick.map((l) => l.id),
      paid: pick.some((l) => l.isPaid),
    };
  };

  // BB-173: what the page may edit (days before today are closed)
  const today = moment.tz(tz).format("YYYY-MM-DD");
  const lockedDates = dates.filter((d) => d < today);
  const punches = to >= today ? await loadPunches(prisma, userIds, tz) : new Map();

  // ── Group: patient → slot → day → people ──
  const blank = () => ({ scheduledHours: 0, coveredHours: 0, leaveHours: 0, approvedLeaveHours: 0, pendingLeaveHours: 0, people: 0, needsCover: 0 });
  const add = (t, s) => {
    for (const k of Object.keys(t)) t[k] = r2(t[k] + (s[k] || 0));
  };
  const byPatient = new Map(); // patientId → Map(slotKey → slot)

  for (const a of assignments) {
    const start = a.customStartTime || a.shift.startTime;
    const end = a.customEndTime || a.shift.endTime;
    const custom = Boolean(a.customStartTime || a.customEndTime);
    const key = `${a.shift.id}|${hhmm(start)}|${hhmm(end)}`;
    if (!byPatient.has(a.shift.patientId)) byPatient.set(a.shift.patientId, new Map());
    const slots = byPatient.get(a.shift.patientId);
    if (!slots.has(key)) {
      slots.set(key, {
        key,
        shiftId: a.shift.id,
        shiftName: a.shift.shiftName,
        startTime: hhmm(start),
        endTime: hhmm(end),
        label: shortLabel(start, end),
        timeLabel: `${longTime(start)} – ${longTime(end)}`,
        custom,
        timeZone: a.shift.timeZone || null,
        hours: spanHours(start, end, a.shift.crossesMidnight),
        days: {},
        _sort: hhmm(start),
      });
    }
    const slot = slots.get(key);
    const ymd = ymdOf(a.assignedDate);
    if (!slot.days[ymd]) slot.days[ymd] = [];
    const leave = leaveFor(a.userId, ymd, a.id);
    const lockedReason = lockOf({
      date: ymd, win: windowOf({ ...a, date: ymd }, tz), punches: punches.get(a.userId), onLeave: Boolean(leave), companyTz: tz,
    });
    slot.days[ymd].push({
      userShiftId: a.id,
      userId: a.userId,
      name: personName(a.user),
      firstName: a.user.profile?.firstName || null,
      lastName: a.user.profile?.lastName || null,
      employeeId: a.user.employeeId ?? null,
      department: a.user.department ? { id: a.user.department.id, name: a.user.department.name } : null,
      status: a.status,
      leave,
      editable: !lockedReason, // BB-173
      lockedReason,
    });
  }

  const totals = blank();
  const dayTotals = Object.fromEntries(dates.map((d) => [d, blank()]));
  const out = [];
  const unscheduled = [];

  for (const p of patients) {
    const slotMap = byPatient.get(p.id);
    if (!slotMap) {
      if (p.status === "active") unscheduled.push({ id: p.id, patientNumber: p.patientNumber, label: p.label, displayName: `${p.patientNumber} – ${p.label}` });
      continue;
    }
    // Earliest slot first by time of day (08:00 before 14:00), then end time, then name.
    const slots = [...slotMap.values()].sort((a, b) =>
      a._sort.localeCompare(b._sort) || String(a.endTime).localeCompare(String(b.endTime)) || a.shiftName.localeCompare(b.shiftName));
    const pDays = Object.fromEntries(dates.map((d) => [d, blank()]));
    const pTot = blank();
    const people = new Set();
    const peopleByDay = Object.fromEntries(dates.map((d) => [d, new Set()]));

    for (const s of slots) {
      delete s._sort;
      for (const [ymd, list] of Object.entries(s.days)) {
        list.sort((x, y) => x.name.localeCompare(y.name));
        const t = blank();
        for (const person of list) {
          people.add(person.userId);
          peopleByDay[ymd].add(person.userId);
          t.scheduledHours += s.hours;
          if (!person.leave) t.coveredHours += s.hours;
          else {
            t.leaveHours += s.hours;
            if (person.leave.status === "approved") t.approvedLeaveHours += s.hours;
            else t.pendingLeaveHours += s.hours;
          }
        }
        if (list.length && list.every((x) => x.leave)) t.needsCover = 1;
        add(pDays[ymd], t);
      }
      s.needsCover = Object.values(s.days).filter((l) => l.length && l.every((x) => x.leave)).length;
    }
    for (const d of dates) {
      pDays[d].people = peopleByDay[d].size;
      add(pTot, { ...pDays[d], people: 0 });
      add(dayTotals[d], pDays[d]);
    }
    pTot.people = people.size;
    add(totals, { ...pTot, people: 0 });
    out.push({
      id: p.id,
      patientNumber: p.patientNumber,
      label: p.label,
      displayName: `${p.patientNumber} – ${p.label}`,
      status: p.status,
      slots,
      days: pDays,
      totals: pTot,
    });
  }
  totals.people = new Set(assignments.map((a) => a.userId)).size;
  totals.patients = out.length;

  const me = await prisma.user.findUnique({
    where: { id: actor.id },
    select: { email: true, isSystemAgent: true, profile: { select: { firstName: true, lastName: true } } },
  });
  const fmt = (ymd) => moment(ymd, "YYYY-MM-DD").format("MMM D, YYYY");
  return {
    company: { name: company.name, timeZone: tz },
    requester: await resolveRequester(actor, me),
    generatedAt: moment().tz(tz),
    filters: {
      from, to, departmentId, patientIds,
      rangeLabel: from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`,
    },
    dates,
    lockedDates,
    patients: out,
    unscheduledPatients: unscheduled,
    dayTotals,
    totals,
    legend: [...legend.entries()].map(([code, name]) => ({ code, name })),
  };
}

/** JSON for the web Roster (no workbook-only fields). */
function toJson(report) {
  const { requester, generatedAt, ...rest } = report;
  return rest;
}

function fileName(report) {
  const safe = (s) => String(s || "").replace(/[^a-z0-9-]+/gi, "_").replace(/^_+|_+$/g, "");
  return `BizBuddy_Patient_Roster_${safe(report.company.name) || "Company"}_${report.filters.from}_to_${report.filters.to}.xlsx`;
}

module.exports = { PatientRosterError, buildPatientRoster, toJson, fileName, MAX_DAYS };
