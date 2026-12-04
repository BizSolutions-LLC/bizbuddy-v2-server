// src/services/Reports/mileageReportService.js
//
// BB-163 part 2: Mileage / Movement report (Excel) from the GPS breadcrumbs.
// GET /api/reports/mileage?from&to&departmentId&employeeIds
//
//   - Same maths as the Employee Map Routes view: each day is read through
//     buildBreadcrumbLayer (accuracy filter, impossible-travel legs left out,
//     stationary gaps, coverage), so the report and the map always agree.
//     Reading one day at a time also keeps each read under the layer's point cap.
//   - One row per employee per day (company zone). A punch that crosses midnight
//     counts its miles on the day each point was recorded.
//   - Employees who punched but have no points that day are listed as
//     "No GPS data" (web punch, permission off, phone not sending), never as 0 mi.
//   - Raw points are kept 90 days (breadcrumbService.RETENTION_DAYS); older days
//     show no data. A long-term per-punch mileage summary is a later step.
//   - Scope: admins the company, supervisors their team (same as the Employee Report).
//   - Miles only (no reimbursement rate yet, user 2026-12-04); km shown alongside.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { resolveRequester } = require("@services/Reports/reportRequester");
const { teamUserWhere, TaskReportError } = require("@services/Features/dailyTaskReportService");
const { buildBreadcrumbLayer, RETENTION_DAYS } = require("@services/Locations/breadcrumbService");

const DEFAULT_TZ = "America/Los_Angeles";
const MAX_DAYS = 31;
const METERS_PER_MILE = 1609.344;

class MileageReportError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const err = (status, message, code) => new MileageReportError(status, message, code);

const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const personName = (u) => `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.email || "Unknown";
const parseList = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x).trim()).filter(Boolean);

function resolveRange(query, tz) {
  const parse = (v) => {
    const m = moment.tz(String(v || ""), "YYYY-MM-DD", true, tz);
    if (!m.isValid()) throw err(400, "Dates must be YYYY-MM-DD.", "INVALID_QUERY");
    return m.format("YYYY-MM-DD");
  };
  const to = query.to ? parse(query.to) : moment.tz(tz).format("YYYY-MM-DD");
  const from = query.from ? parse(query.from) : moment.tz(to, tz).subtract(6, "days").format("YYYY-MM-DD");
  if (from > to) throw err(400, "from must be on or before to.", "INVALID_QUERY");
  if (moment(to).diff(moment(from), "days") + 1 > MAX_DAYS)
    throw err(400, `The range can be at most ${MAX_DAYS} days.`, "INVALID_QUERY");
  return { from, to };
}

/**
 * @returns report object for utils/generateMileageReportXlsx.js
 */
async function buildMileageReport(actor, query = {}) {
  const company = await prisma.company.findUnique({
    where: { id: actor.companyId },
    select: { id: true, name: true, timeZone: true, breadcrumbsEnabled: true },
  });
  if (!company) throw err(404, "Company not found.");
  const tz = company.timeZone && moment.tz.zone(company.timeZone) ? company.timeZone : DEFAULT_TZ;
  const range = resolveRange(query, tz);

  let teamWhere;
  try {
    teamWhere = await teamUserWhere(actor);
  } catch (e) {
    if (!(e instanceof TaskReportError)) throw e;
    throw err(403, "Only supervisors and admins can view the Mileage report.", "FORBIDDEN");
  }
  const departmentId = query.departmentId ? String(query.departmentId) : null;
  const employeeIds = parseList(query.employeeIds);
  const userWhere = {
    ...HUMAN_ONLY,
    ...teamWhere,
    ...(departmentId && { departmentId }),
    ...(employeeIds.length && { id: { in: employeeIds } }),
  };

  const dates = [];
  for (let d = moment(range.from); d.format("YYYY-MM-DD") <= range.to; d.add(1, "day")) dates.push(d.format("YYYY-MM-DD"));
  const start = moment.tz(range.from, tz).startOf("day").toDate();
  const end = moment.tz(range.to, tz).endOf("day").toDate();

  const [punches, me] = await Promise.all([
    prisma.timeLog.findMany({
      where: { timeIn: { gte: start, lte: end }, user: userWhere },
      select: {
        id: true, userId: true, timeIn: true, timeOut: true,
        user: {
          select: {
            id: true, email: true, employeeId: true,
            profile: { select: { firstName: true, lastName: true } },
            department: { select: { name: true } },
          },
        },
      },
      orderBy: { timeIn: "asc" },
    }),
    prisma.user.findUnique({
      where: { id: actor.id },
      select: { email: true, isSystemAgent: true, profile: { select: { firstName: true, lastName: true } } },
    }),
  ]);

  const people = new Map(); // userId → { name, employeeId, department }
  for (const p of punches) {
    if (!people.has(p.userId))
      people.set(p.userId, { name: personName(p.user), employeeId: p.user.employeeId ?? null, department: p.user.department?.name ?? null });
  }

  const rows = new Map(); // `${userId}|${date}` → daily row
  const rowFor = (userId, date, fallback = {}) => {
    const key = `${userId}|${date}`;
    if (!rows.has(key)) {
      const who = people.get(userId) || { name: fallback.name || "Unknown", employeeId: null, department: fallback.department ?? null };
      rows.set(key, {
        userId, date, ...who,
        punchIds: new Set(),
        firstIn: null, lastOut: null, open: false,
        meters: 0, points: 0, expected: 0,
        gapMinutes: 0, longestGap: 0, stationaryMinutes: 0,
        mocked: 0, lowAccuracy: 0, suspicious: 0,
      });
    }
    return rows.get(key);
  };

  // Punches (also gives "No GPS data" rows): counted on their clock-in day.
  for (const p of punches) {
    const row = rowFor(p.userId, moment(p.timeIn).tz(tz).format("YYYY-MM-DD"));
    row.punchIds.add(p.id);
    if (!row.firstIn || p.timeIn < row.firstIn) row.firstIn = p.timeIn;
    if (!p.timeOut) row.open = true;
    else if (!row.lastOut || p.timeOut > row.lastOut) row.lastOut = p.timeOut;
  }

  // GPS, one day at a time through the Routes maths.
  const truncatedDays = [];
  for (const date of dates) {
    const layer = await buildBreadcrumbLayer({
      companyId: actor.companyId,
      userWhere,
      start: moment.tz(date, tz).startOf("day").toDate(),
      end: moment.tz(date, tz).endOf("day").toDate(),
      tz,
    });
    if (layer.summary.truncated) truncatedDays.push(date);
    for (const t of layer.tracks) {
      const row = rowFor(t.employeeId, date, { name: t.employeeName, department: t.department });
      row.punchIds.add(t.timeLogId);
      row.meters += t.distanceMeters;
      row.points += t.pointCount;
      row.expected += t.expectedPoints || 0;
      row.gapMinutes += t.gapMinutes || 0;
      row.stationaryMinutes += t.stationaryMinutes || 0;
      for (const g of t.gaps) if (g.cause !== "stationary") row.longestGap = Math.max(row.longestGap, g.minutes);
      row.mocked += t.mockedPoints;
      row.lowAccuracy += t.lowAccuracyPoints;
      row.suspicious += t.suspicious;
    }
  }

  const fmtTime = (d) => (d ? moment(d).tz(tz).format("YYYY-MM-DD HH:mm") : null);
  const daily = [...rows.values()]
    .map((r) => {
      const hasGps = r.points > 0;
      const flags = [
        r.open ? "Still clocked in" : null,
        r.mocked ? `${r.mocked} fake GPS point${r.mocked === 1 ? "" : "s"}` : null,
        r.suspicious ? `${r.suspicious} impossible travel` : null,
      ].filter(Boolean);
      return {
        userId: r.userId,
        date: r.date,
        name: r.name,
        employeeId: r.employeeId,
        department: r.department,
        punches: r.punchIds.size,
        firstIn: fmtTime(r.firstIn),
        lastOut: r.open ? null : fmtTime(r.lastOut),
        open: r.open,
        hasGps,
        status: hasGps ? "GPS" : "No GPS data",
        miles: hasGps ? r2(r.meters / METERS_PER_MILE) : null,
        km: hasGps ? r2(r.meters / 1000) : null,
        meters: r.meters,
        points: r.points,
        expected: r.expected,
        coverage: hasGps && r.expected ? Math.min(1, r.points / r.expected) : null,
        gapMinutes: hasGps ? r.gapMinutes : null,
        longestGap: hasGps && r.longestGap ? r.longestGap : null,
        stationaryMinutes: hasGps ? r.stationaryMinutes : null,
        mocked: r.mocked,
        suspicious: r.suspicious,
        lowAccuracy: r.lowAccuracy,
        flags: flags.join(", ") || null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));

  // Per employee
  const byEmployee = new Map();
  for (const d of daily) {
    if (!byEmployee.has(d.userId))
      byEmployee.set(d.userId, {
        name: d.name, employeeId: d.employeeId, department: d.department,
        gpsDays: 0, noGpsDays: 0, punches: 0, meters: 0, points: 0, expected: 0,
        gapMinutes: 0, stationaryMinutes: 0, mocked: 0, suspicious: 0,
      });
    const e = byEmployee.get(d.userId);
    e.punches += d.punches;
    if (!d.hasGps) { e.noGpsDays += 1; continue; }
    e.gpsDays += 1;
    e.meters += d.meters;
    e.points += d.points;
    e.expected += d.expected;
    e.gapMinutes += d.gapMinutes || 0;
    e.stationaryMinutes += d.stationaryMinutes || 0;
    e.mocked += d.mocked;
    e.suspicious += d.suspicious;
  }
  const employees = [...byEmployee.values()]
    .map((e) => ({
      ...e,
      miles: e.gpsDays ? r2(e.meters / METERS_PER_MILE) : null,
      km: e.gpsDays ? r2(e.meters / 1000) : null,
      avgMilesPerDay: e.gpsDays ? r1(e.meters / METERS_PER_MILE / e.gpsDays) : null,
      coverage: e.expected ? Math.min(1, e.points / e.expected) : null,
      flags: [e.mocked ? `${e.mocked} fake GPS` : null, e.suspicious ? `${e.suspicious} impossible travel` : null].filter(Boolean).join(", ") || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalMeters = employees.reduce((t, e) => t + e.meters, 0);
  const points = employees.reduce((t, e) => t + e.points, 0);
  const expected = employees.reduce((t, e) => t + e.expected, 0);
  const retentionStart = moment.tz(tz).subtract(RETENTION_DAYS, "days").format("YYYY-MM-DD");
  const fmt = (ymd) => moment(ymd, "YYYY-MM-DD").format("MMM D, YYYY");

  return {
    company: { name: company.name, timeZone: tz, breadcrumbsEnabled: company.breadcrumbsEnabled === true },
    requester: await resolveRequester(actor, me),
    generatedAt: moment().tz(tz),
    filters: {
      from: range.from,
      to: range.to,
      rangeLabel: range.from === range.to ? fmt(range.from) : `${fmt(range.from)} – ${fmt(range.to)}`,
    },
    scopeLabel: ["admin", "superadmin"].includes(actor.role) ? "Whole company" : "My team",
    employees,
    daily,
    truncatedDays,
    beforeRetention: range.from < retentionStart ? retentionStart : null,
    totals: {
      miles: r2(totalMeters / METERS_PER_MILE),
      km: r2(totalMeters / 1000),
      employees: employees.length,
      gpsDays: employees.reduce((t, e) => t + e.gpsDays, 0),
      noGpsDays: employees.reduce((t, e) => t + e.noGpsDays, 0),
      punches: employees.reduce((t, e) => t + e.punches, 0),
      coverage: expected ? Math.min(1, points / expected) : null,
      gapMinutes: employees.reduce((t, e) => t + e.gapMinutes, 0),
      stationaryMinutes: employees.reduce((t, e) => t + e.stationaryMinutes, 0),
    },
  };
}

function fileName(report) {
  const safe = (s) => String(s || "").replace(/[^a-z0-9-]+/gi, "_").replace(/^_+|_+$/g, "");
  return `BizBuddy_Mileage_${safe(report.company.name) || "Company"}_${report.filters.from}_to_${report.filters.to}.xlsx`;
}

module.exports = { MileageReportError, buildMileageReport, fileName, MAX_DAYS };
