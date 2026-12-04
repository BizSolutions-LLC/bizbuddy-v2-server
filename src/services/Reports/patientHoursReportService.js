// src/services/Reports/patientHoursReportService.js
//
// BB-154: Patient Hours report (billing). For companies with Patient billing on:
// how many hours each employee worked for each patient, day by day.
//
//   - Patient of a punch = the patient on the shift template the punch matches
//     (same matcher as the questionnaires: buildShiftMatcher). Worked out when the
//     report runs (demo phase, user 2026-12-01): if a template's patient changes,
//     past reports change too. No shift / shift without patient → "Unassigned".
//   - Billable = APPROVED hours (TimeLogApproval.actualHours), the numbers payroll
//     uses. Not approved yet (pending, or no cutoff row yet) = the punch's live net
//     hours, shown separately as "Not billable yet". Excluded punches count nowhere.
//   - Every active patient is listed even with no hours (so an empty company still
//     shows the layout); inactive patients only when they have hours.
//   - Scope: admins the company, supervisors their team (same as the Employee Report).

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { resolveRequester } = require("@services/Reports/reportRequester");
const { teamUserWhere, TaskReportError } = require("@services/Features/dailyTaskReportService");
const { buildShiftMatcher } = require("@services/Features/taskReportFormAssignmentService");

const DEFAULT_TZ = "America/Los_Angeles";
const MAX_DAYS = 62;
const UNASSIGNED = "unassigned";

class PatientHoursReportError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const err = (status, message, code) => new PatientHoursReportError(status, message, code);

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (d) => (d == null ? 0 : parseFloat(d.toString()) || 0);
const personName = (u) => `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.email || "Unknown";
const hhmm = (t) => (t ? moment.utc(t).format("h:mm A") : "");
// BB-165: scheduled length of a shift template (end − start; overnight adds 24 h), no lunch deduction
const shiftDuration = (s) => {
  if (!s?.startTime || !s?.endTime) return null;
  const mod = (t) => { const m = moment.utc(t); return m.hours() * 60 + m.minutes(); };
  let mins = mod(s.endTime) - mod(s.startTime);
  if (mins <= 0) mins += 24 * 60;
  return r2(mins / 60);
};
const parseList = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x).trim()).filter(Boolean);

async function resolveRange(actor, query, tz) {
  if (query.cutoffPeriodId) {
    const p = await prisma.cutoffPeriod.findFirst({
      where: { id: String(query.cutoffPeriodId), companyId: actor.companyId },
      select: { id: true, periodStart: true, periodEnd: true, departmentId: true },
    });
    if (!p) throw err(404, "Cutoff period not found.", "CUTOFF_NOT_FOUND");
    // period dates are UTC calendar dates (never read through the company zone)
    return { from: p.periodStart.toISOString().slice(0, 10), to: p.periodEnd.toISOString().slice(0, 10), departmentId: p.departmentId, cutoff: p };
  }
  const parse = (v) => {
    const m = moment.tz(String(v || ""), "YYYY-MM-DD", true, tz);
    if (!m.isValid()) throw err(400, "Dates must be YYYY-MM-DD.", "INVALID_QUERY");
    return m.format("YYYY-MM-DD");
  };
  const to = query.to ? parse(query.to) : moment.tz(tz).format("YYYY-MM-DD");
  const from = query.from ? parse(query.from) : moment.tz(to, tz).subtract(13, "days").format("YYYY-MM-DD");
  if (from > to) throw err(400, "from must be on or before to.", "INVALID_QUERY");
  return { from, to, departmentId: null, cutoff: null };
}

/**
 * GET /api/reports/patient-hours?from&to | cutoffPeriodId &patientId &departmentId &employeeIds
 */
async function buildPatientHoursReport(actor, query = {}) {
  const company = await prisma.company.findUnique({
    where: { id: actor.companyId },
    select: { id: true, name: true, timeZone: true, patientBillingEnabled: true },
  });
  if (!company) throw err(404, "Company not found.");
  if (!company.patientBillingEnabled)
    throw err(403, "Patient billing is off for this company. Turn it on in Company Settings first.", "PATIENT_BILLING_OFF");
  const tz = company.timeZone && moment.tz.zone(company.timeZone) ? company.timeZone : DEFAULT_TZ;

  const range = await resolveRange(actor, query, tz);
  if (moment(range.to).diff(moment(range.from), "days") + 1 > MAX_DAYS)
    throw err(400, `The range can be at most ${MAX_DAYS} days (one column per day).`, "INVALID_QUERY");
  const dates = [];
  for (let d = moment(range.from); d.format("YYYY-MM-DD") <= range.to; d.add(1, "day")) dates.push(d.format("YYYY-MM-DD"));

  let userWhere;
  try {
    userWhere = await teamUserWhere(actor);
  } catch (e) {
    if (!(e instanceof TaskReportError)) throw e;
    throw err(403, "Only supervisors and admins can view the Patient Hours report.", "FORBIDDEN");
  }
  const departmentId = query.departmentId ? String(query.departmentId) : range.departmentId;
  const employeeIds = parseList(query.employeeIds);
  const patientFilter = query.patientId ? String(query.patientId) : null;

  const [patients, me] = await Promise.all([
    prisma.patient.findMany({
      where: { companyId: actor.companyId, ...(patientFilter && patientFilter !== UNASSIGNED && { id: patientFilter }) },
      include: { shifts: { select: { id: true, shiftName: true, startTime: true, endTime: true }, orderBy: { startTime: "asc" } } },
      orderBy: { patientNumber: "asc" },
    }),
    prisma.user.findUnique({
      where: { id: actor.id },
      select: { email: true, isSystemAgent: true, profile: { select: { firstName: true, lastName: true } } },
    }),
  ]);

  const start = moment.tz(range.from, tz).startOf("day").toDate();
  const end = moment.tz(range.to, tz).endOf("day").toDate();
  const punches = await prisma.timeLog.findMany({
    where: {
      timeIn: { gte: start, lte: end },
      timeOut: { not: null },
      user: {
        ...HUMAN_ONLY, ...userWhere,
        ...(departmentId && { departmentId }),
        ...(employeeIds.length && { id: { in: employeeIds } }),
      },
    },
    select: {
      id: true, userId: true, timeIn: true, timeOut: true, netWorkedHours: true,
      approvals: { select: { status: true, actualHours: true } },
      user: {
        select: {
          id: true, companyId: true, departmentId: true, email: true, employeeId: true,
          profile: { select: { firstName: true, lastName: true } },
          department: { select: { name: true } },
        },
      },
    },
    orderBy: { timeIn: "asc" },
  });

  // punch → shift, one matcher per employee
  const byUser = new Map();
  for (const p of punches) {
    if (!byUser.has(p.userId)) byUser.set(p.userId, []);
    byUser.get(p.userId).push(p);
  }
  const shiftOf = new Map();
  for (const list of byUser.values()) {
    const match = await buildShiftMatcher(list[0].user, list, tz);
    for (const p of list) shiftOf.set(p.id, match(p));
  }

  // groups: patientId | "unassigned" → employees → days
  const groups = new Map();
  const group = (key) => {
    if (!groups.has(key)) groups.set(key, { employees: new Map(), shifts: new Map(), billable: 0, notYet: 0 });
    return groups.get(key);
  };
  const detail = [];

  for (const p of punches) {
    const shift = shiftOf.get(p.id);
    const key = shift?.patientId || UNASSIGNED;
    if (patientFilter && key !== patientFilter) continue;

    const rows = p.approvals || [];
    if (rows.length && rows.every((a) => a.status === "excluded" || a.status === "rejected")) continue; // not paid, not billed
    const approved = rows.filter((a) => a.status === "approved");
    const billable = r2(approved.reduce((t, a) => t + num(a.actualHours), 0));
    const open = rows.length === 0 || rows.some((a) => a.status === "pending");
    const notYet = open ? r2(Math.max(0, num(p.netWorkedHours) - billable)) : 0;

    const day = moment(p.timeIn).tz(tz).format("YYYY-MM-DD");
    const g = group(key);
    if (!g.employees.has(p.userId))
      g.employees.set(p.userId, {
        id: p.userId,
        name: personName(p.user),
        employeeId: p.user.employeeId ?? null,
        department: p.user.department?.name ?? null,
        days: {},
        billable: 0,
        notYet: 0,
      });
    const e = g.employees.get(p.userId);
    e.days[day] = r2((e.days[day] || 0) + billable);
    e.billable = r2(e.billable + billable);
    e.notYet = r2(e.notYet + notYet);
    g.billable = r2(g.billable + billable);
    g.notYet = r2(g.notYet + notYet);
    if (shift?.id) {
      // BB-165: per shift template totals
      if (!g.shifts.has(shift.id)) g.shifts.set(shift.id, { shift, punches: 0, billable: 0, notYet: 0 });
      const st = g.shifts.get(shift.id);
      st.punches += 1;
      st.billable = r2(st.billable + billable);
      st.notYet = r2(st.notYet + notYet);
    }

    detail.push({
      date: day,
      employeeName: e.name,
      employeeId: e.employeeId,
      patient: key,
      shiftName: shift ? `${shift.shiftName} (${hhmm(shift.startTime)} – ${hhmm(shift.endTime)})` : null,
      shiftDuration: shift ? shiftDuration(shift) : null, // BB-165
      clockIn: moment(p.timeIn).tz(tz).format("YYYY-MM-DD HH:mm"),
      clockOut: moment(p.timeOut).tz(tz).format("YYYY-MM-DD HH:mm"),
      status: approved.length && !open ? "Approved" : approved.length ? "Partly approved" : "Pending",
      billable,
      notYet,
    });
  }

  // BB-165: every shift template of the patient (even with no hours), then any matched
  // shift no longer on the list, with its punches and hours in the range.
  const shiftRowsFor = (templates, g) => {
    const row = (s, t) => ({
      id: s.id,
      name: s.shiftName,
      startTime: hhmm(s.startTime),
      endTime: hhmm(s.endTime),
      timeLabel: s.startTime && s.endTime ? `${hhmm(s.startTime)} – ${hhmm(s.endTime)}` : "",
      durationHours: shiftDuration(s),
      punches: t?.punches || 0,
      billable: t?.billable || 0,
      notYet: t?.notYet || 0,
    });
    const seen = new Set(templates.map((s) => s.id));
    const list = templates.map((s) => [s, g?.shifts.get(s.id)]);
    for (const [id, t] of g?.shifts || []) if (!seen.has(id)) list.push([t.shift, t]);
    // Earliest shift first by time of day (8:00 AM before 2:00 PM), then end time, then name.
    // Not the DB order: the stored startTime carries a date, which can differ between templates.
    const clock = (t) => (t ? moment.utc(t).format("HH:mm") : "99:99");
    list.sort(([a], [b]) =>
      clock(a.startTime).localeCompare(clock(b.startTime)) ||
      clock(a.endTime).localeCompare(clock(b.endTime)) ||
      String(a.shiftName || "").localeCompare(String(b.shiftName || "")));
    return list.map(([s, t]) => row(s, t));
  };
  const sortEmployees = (g) => [...g.employees.values()].sort((a, b) => a.name.localeCompare(b.name));
  const blocks = [];
  for (const pt of patients) {
    const g = groups.get(pt.id);
    if (!g && pt.status !== "active") continue; // inactive with no hours: leave out
    blocks.push({
      key: pt.id,
      patientNumber: pt.patientNumber,
      label: pt.label,
      displayName: `${pt.patientNumber} – ${pt.label}`,
      status: pt.status,
      shifts: pt.shifts.map((s) => `${s.shiftName} ${hhmm(s.startTime)}–${hhmm(s.endTime)}`),
      shiftRows: shiftRowsFor(pt.shifts, g),
      employees: g ? sortEmployees(g) : [],
      billable: g?.billable || 0,
      notYet: g?.notYet || 0,
    });
  }
  const un = groups.get(UNASSIGNED);
  if (un && (un.billable || un.notYet || un.employees.size))
    blocks.push({
      key: UNASSIGNED,
      patientNumber: null,
      label: "Unassigned",
      displayName: "Unassigned (shift without a patient, or no shift)",
      status: "unassigned",
      shifts: [],
      shiftRows: [],
      employees: sortEmployees(un),
      billable: un.billable,
      notYet: un.notYet,
    });

  const names = new Map(blocks.map((b) => [b.key, b.displayName]));
  for (const d of detail) d.patient = names.get(d.patient) || d.patient;

  const fmt = (ymd) => moment(ymd, "YYYY-MM-DD").format("MMM D, YYYY");
  const employeesAll = new Set(detail.map((d) => d.employeeName));
  return {
    company: { name: company.name, timeZone: tz },
    requester: await resolveRequester(actor, me),
    generatedAt: moment().tz(tz),
    filters: { from: range.from, to: range.to, rangeLabel: range.from === range.to ? fmt(range.from) : `${fmt(range.from)} – ${fmt(range.to)}`, cutoff: Boolean(range.cutoff) },
    scopeLabel: ["admin", "superadmin"].includes(actor.role) ? "Whole company" : "My team",
    dates,
    blocks,
    detail,
    totals: {
      patients: blocks.filter((b) => b.key !== UNASSIGNED).length,
      employees: employeesAll.size,
      billable: r2(blocks.reduce((t, b) => t + b.billable, 0)),
      notYet: r2(blocks.reduce((t, b) => t + b.notYet, 0)),
      unassigned: r2(un?.billable || 0),
    },
  };
}

function fileName(report) {
  const safe = (s) => String(s || "").replace(/[^a-z0-9-]+/gi, "_").replace(/^_+|_+$/g, "");
  return `BizBuddy_Patient_Hours_${safe(report.company.name) || "Company"}_${report.filters.from}_to_${report.filters.to}.xlsx`;
}

module.exports = { PatientHoursReportError, buildPatientHoursReport, fileName };
