// src/utils/generateMileageReportXlsx.js
//
// BB-163 part 2: Mileage / Movement report as Excel on the shared template.
//
//   "Summary" — headline figures + one line per employee (miles, days with / without GPS,
//               coverage, time without updates, time in one place, flags).
//   "Daily"   — one row per employee per day.

const XL = require("@utils/xlsx/reportWorkbook");

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const PCT = "0%";
const MILES = "0.00";
const hoursOf = (min) => (min == null ? null : Math.round((min / 60) * 100) / 100);

function generateMileageReportXlsx(report) {
  const { company, requester, filters, totals, employees, daily } = report;
  const book = XL.createWorkbook({
    company: company.name,
    reportName: "Mileage",
    tag: "client",
    requester,
    generatedLabel: report.generatedAt.format("MMM D, YYYY, h:mm A z"),
    timeZone: company.timeZone,
  });
  const subtitle = `${filters.rangeLabel} · ${report.scopeLabel} · ${plural(totals.employees, "employee")} · ${totals.miles.toFixed(2)} mi`;

  const notes = [
    "Miles are measured from the GPS points the phone sends every minute while the employee is clocked in: straight lines between points, so slightly less than the real road distance. Points less accurate than 100 m, fake-GPS points and impossible jumps (over 120 mph) are left out.",
    "Without updates = time the phone sent nothing while the employee moved (app closed, phone paused background location). Miles across such a gap are a straight line between its two ends.",
    "In one place = time without updates where the employee stayed within 150 m (phones pause location when still). It is not missing data and is left out of coverage.",
    "Coverage = points received ÷ points expected (one a minute, not counting time in one place).",
    "No GPS data = the employee punched but no point was received that day (web punch, location permission off, or the phone not sending). It does not mean 0 miles.",
    `Dates and times are in ${company.timeZone} (the company's time zone). GPS points are kept for 90 days.`,
  ];
  if (!company.breadcrumbsEnabled) notes.unshift("GPS breadcrumbs are OFF for this company: only days from when it was on can have data.");
  if (report.beforeRetention) notes.unshift(`Days before ${report.beforeRetention} have no GPS points any more (kept 90 days).`);
  if (report.truncatedDays.length)
    notes.unshift(`Some points were left out on ${report.truncatedDays.join(", ")} (more than 50,000 that day). Run the report for fewer employees to see them all.`);

  XL.addSummarySheet(book, {
    name: "Summary",
    title: "Mileage — Summary",
    subtitle,
    figures: [
      { label: "Total miles", value: totals.miles, hours: true, note: `${totals.km.toFixed(2)} km` },
      { label: "Employees", value: totals.employees },
      { label: "Days with GPS", value: totals.gpsDays, note: "employee-days" },
      { label: "Days without GPS data", value: totals.noGpsDays, note: "punched, but no point received" },
      { label: "Coverage", value: totals.coverage != null ? `${Math.round(totals.coverage * 100)}%` : "—", note: "points received ÷ expected" },
      { label: "Hours without updates", value: hoursOf(totals.gapMinutes), hours: true, note: "while moving" },
      { label: "Hours in one place", value: hoursOf(totals.stationaryMinutes), hours: true, note: "not missing data" },
    ],
    tables: [
      {
        heading: "Miles per employee",
        columns: [
          { header: "Employee", value: (e) => e.name, width: 24 },
          { header: "Employee ID", value: (e) => e.employeeId, width: 12 },
          { header: "Department", value: (e) => e.department, width: 16 },
          { header: "Miles", value: (e) => e.miles, type: "number", numFmt: MILES },
          { header: "Km", value: (e) => e.km, type: "number", numFmt: MILES },
          { header: "Days with GPS", value: (e) => e.gpsDays, type: "int" },
          { header: "Days without GPS", value: (e) => e.noGpsDays || null, type: "int" },
          { header: "Avg mi / day", value: (e) => e.avgMilesPerDay, type: "number", numFmt: "0.0" },
          { header: "Coverage", value: (e) => e.coverage, type: "number", numFmt: PCT },
          { header: "Hours without updates", value: (e) => (e.gpsDays ? hoursOf(e.gapMinutes) : null), type: "hours" },
          { header: "Hours in one place", value: (e) => (e.gpsDays ? hoursOf(e.stationaryMinutes) : null), type: "hours" },
          { header: "Flags", value: (e) => e.flags, width: 22 },
        ],
        rows: employees,
        totals: {
          label: "Total",
          values: {
            3: totals.miles, 4: totals.km, 5: totals.gpsDays, 6: totals.noGpsDays || null,
            8: totals.coverage, 9: hoursOf(totals.gapMinutes), 10: hoursOf(totals.stationaryMinutes),
          },
        },
      },
    ],
    notes,
  });

  XL.addTableSheet(book, {
    name: "Daily",
    title: "Mileage — by day",
    subtitle,
    freezeColumns: 2,
    columns: [
      { header: "Date", value: (d) => d.date, type: "date" },
      { header: "Employee", value: (d) => d.name, width: 22 },
      { header: "Employee ID", value: (d) => d.employeeId, width: 12 },
      { header: "Department", value: (d) => d.department, width: 16 },
      { header: "Punches", value: (d) => d.punches, type: "int" },
      { header: "First clock-in", value: (d) => d.firstIn, type: "datetime" },
      { header: "Last clock-out", value: (d) => d.lastOut, type: "datetime" }, // blank while still clocked in (see Flags)
      { header: "GPS", value: (d) => d.status, width: 13 },
      { header: "Miles", value: (d) => d.miles, type: "number", numFmt: MILES },
      { header: "Km", value: (d) => d.km, type: "number", numFmt: MILES },
      { header: "Points", value: (d) => (d.hasGps ? d.points : null), type: "int" },
      { header: "Coverage", value: (d) => d.coverage, type: "number", numFmt: PCT },
      { header: "Hours without updates", value: (d) => hoursOf(d.gapMinutes), type: "hours" },
      { header: "Longest gap (min)", value: (d) => d.longestGap, type: "int" },
      { header: "Hours in one place", value: (d) => hoursOf(d.stationaryMinutes), type: "hours" },
      { header: "Flags", value: (d) => d.flags, width: 22 },
    ],
    rows: daily,
    totals: { label: "Total", values: { 8: totals.miles, 9: totals.km } },
    notes,
  });

  return XL.finish(book);
}

module.exports = { generateMileageReportXlsx };
