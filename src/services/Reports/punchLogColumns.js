// src/services/Reports/punchLogColumns.js
//
// BB-174 part 2: choose which columns the Punch Logs report's Punches table includes.
// One catalog per format (xlsx = Excel Detail "Punches" sheet, pdf = PDF "Punches" table,
// csv = Details CSV). The order here is the order in the file; callers can only switch
// columns on or off, never reorder them (user, 2026-12-18).
//
//   GET /api/reports/punch-logs/columns?format=xlsx|pdf|csv&scope=mine|team
//     → the columns this company can pick (availableColumns).
//   GET /api/reports/punch-logs?…&columns=key,key
//     → only those columns (+ the locked ones). No `columns` = every column, as before.
//
// A column can depend on the company (`needs`):
//   driverAide → only when Company.driverAideEnabled (BB-174 part 1)
//   dailyOt    → per-row OT, not offered when overtime is counted per cutoff
//   punchType  → offered always; still shown only when it applies (Driver/Aide on, or the
//                report has Training punches), so it's marked `auto`.
// Summary / By employee / cutoff tables are not affected.

const { BNC_COMPANY_IDS } = require("@config/companyTypes");

const GROUP_LABEL = {
  employee: "Employee",
  time: "Time",
  hours: "Hours",
  overtime: "Overtime",
  breaks: "Breaks",
  cutoff: "Cutoff",
  location: "Location & device",
};

// team: only on the company (team) report. locked: always included.
const DETAIL = [
  { key: "lastName", label: "Last name", group: "employee", locked: true },
  { key: "firstName", label: "First name", group: "employee", locked: true },
  { key: "employeeId", label: "Employee ID", group: "employee" },
  { key: "email", label: "Email", group: "employee", formats: ["csv"] },
  { key: "department", label: "Department", group: "employee" },
  { key: "date", label: "Date", group: "time", locked: true },
  { key: "timeIn", label: "Time in", group: "time" },
  { key: "timeOut", label: "Time out", group: "time" },
  { key: "adjusted", label: "Adjusted in review", group: "time" },
  { key: "status", label: "Status", group: "time" },
  { key: "punchType", label: "Punch type", group: "time", needs: "punchType" },
  { key: "scheduledFlag", label: "Scheduled / Unscheduled", group: "time" },
  { key: "worked", label: "Worked hours", group: "hours" },
  { key: "gross", label: "Gross hours", group: "hours" },
  { key: "am", label: "Driver/Aide AM", group: "hours", needs: "driverAide" },
  { key: "regular", label: "Regular (Driver/Aide day)", group: "hours", needs: "driverAide" },
  { key: "pm", label: "Driver/Aide PM", group: "hours", needs: "driverAide" },
  { key: "scheduledHours", label: "Scheduled hours", group: "hours" },
  { key: "otHours", label: "OT hours", group: "overtime", needs: "dailyOt" },
  { key: "otStatus", label: "OT status", group: "overtime", needs: "dailyOt" },
  { key: "late", label: "Late hours", group: "hours" },
  { key: "undertime", label: "Undertime hours", group: "hours" },
  { key: "coffee", label: "Coffee (min)", group: "breaks" },
  { key: "lunch", label: "Lunch (min)", group: "breaks" },
  { key: "lunchStart", label: "Lunch start", group: "breaks" },
  { key: "lunchEnd", label: "Lunch end", group: "breaks" },
  { key: "cutoffStatus", label: "Cutoff status", group: "cutoff" },
  { key: "basis", label: "Data basis", group: "cutoff" },
  { key: "locationRequired", label: "Location required", group: "location" },
  { key: "locationIn", label: "Check-in location", group: "location" },
  { key: "locationOut", label: "Check-out location", group: "location" },
  { key: "deviceIn", label: "Device in", group: "location" },
  { key: "deviceOut", label: "Device out", group: "location" },
];
// The Excel sheet shows name / ID / department only on the team report; the CSV always has them.
const XLSX_TEAM_ONLY = new Set(["lastName", "firstName", "employeeId", "department"]);

const PDF = [
  { key: "employee", label: "Employee", group: "employee", locked: true, team: true },
  { key: "date", label: "Date", group: "time", locked: true },
  { key: "timeIn", label: "In", group: "time" },
  { key: "timeOut", label: "Out", group: "time" },
  { key: "punchType", label: "Punch type", group: "time", needs: "punchType" },
  { key: "worked", label: "Worked", group: "hours" },
  { key: "am", label: "D/A AM", group: "hours", needs: "driverAide" },
  { key: "regular", label: "Regular (Driver/Aide day)", group: "hours", needs: "driverAide" },
  { key: "pm", label: "D/A PM", group: "hours", needs: "driverAide" },
  { key: "scheduledHours", label: "Scheduled", group: "hours" },
  { key: "otHours", label: "OT", group: "overtime", needs: "dailyOt" },
  { key: "otStatus", label: "OT status", group: "overtime", needs: "dailyOt" },
  { key: "late", label: "Late", group: "hours" },
  { key: "undertime", label: "Undertime", group: "hours" },
  { key: "cutoffStatus", label: "Cutoff status", group: "cutoff" },
];

const FORMATS = ["xlsx", "pdf", "csv"];

function catalogFor(format, team) {
  if (format === "pdf") return PDF.filter((c) => !c.team || team);
  return DETAIL.filter((c) => {
    if (c.formats && !c.formats.includes(format)) return false;
    if (format === "xlsx" && !team && XLSX_TEAM_ONLY.has(c.key)) return false;
    return true;
  });
}

/**
 * The columns a company can pick for one format.
 * @param {string} format xlsx | pdf | csv
 * @param {{ team: boolean, driverAideEnabled: boolean, cutoffBasis: boolean }} ctx
 */
function availableColumns(format, ctx) {
  return catalogFor(format, ctx.team)
    .filter((c) => {
      if (c.needs === "driverAide") return ctx.driverAideEnabled;
      // The Details CSV keeps its OT columns (blank under cutoff OT), as before.
      if (c.needs === "dailyOt") return format === "csv" || !ctx.cutoffBasis;
      return true;
    })
    .map((c) => ({
      key: c.key,
      label: c.label,
      group: c.group,
      groupLabel: GROUP_LABEL[c.group],
      locked: c.locked === true,
      default: true,
      ...(c.needs === "punchType" && { auto: true }),
    }));
}

/**
 * `columns=a,b` → Set of keys to include (locked ones added), or null = every column.
 * Throws { status: 400, message } on an unknown key.
 */
function parseColumns(raw, format, team) {
  if (raw == null || raw === "" || !FORMATS.includes(format)) return null;
  const keys = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  const catalog = catalogFor(format, team);
  const known = new Set(catalog.map((c) => c.key));
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) {
    const err = new Error(`Unknown column${unknown.length > 1 ? "s" : ""} for ${format}: ${unknown.join(", ")}`);
    err.status = 400;
    throw err;
  }
  const set = new Set(keys);
  for (const c of catalog) if (c.locked) set.add(c.key);
  return set;
}

/** true when the column is wanted (no selection = all). */
const wants = (selected, key) => !selected || selected.has(key);

const cutoffBasisFor = (companyId, company) => !BNC_COMPANY_IDS.has(companyId) && company?.otBasis === "cutoff";

module.exports = { availableColumns, parseColumns, wants, cutoffBasisFor, FORMATS, GROUP_LABEL };
