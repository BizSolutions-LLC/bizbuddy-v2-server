// scripts/check-bnc-punch-detail.js
//
// READ-ONLY. One B&C employee's punch(es) on one day, checked end to end.
// Started from a Punch Logs row (2026-12-02): Tue Dec 8 2026, 9:00 AM – 12:00 PM, shift
// "Claire" 8:00 AM – 5:00 PM, Period Hours 9.00h, Late 1.00h, Undertime 5.00h,
// Duration 3.00h, cutoff 11/30 – 12/13 Awaiting. Dec 8 was still in the future when it
// was seen, so this script also traces WHERE the punch came from.
//
// Sections per punch
//   1. The punch as stored: UTC, company zone and shift zone; created / updated /
//      calculated; original times; breaks; device; location; remarks.
//   2. Origin: punch request (RequestedTimeLog), contests, and the API calls that
//      wrote it (RequestLog from 2 min before to 2 min after createdAt / updatedAt / calculatedAt, same company).
//   3. Schedule: UserShifts on that date (and the days either side), the shift's
//      zone and patient, custom times; ShiftSchedule fallback when no UserShift.
//   4. Recompute: the B&C rules (services/strategies/bncStrategy.computeBnC), done in memory
//      here with the pure helpers, compared with the stored values. Nothing is written.
//   5. Cutoff: approval rows, the cutoff period, overtime requests, face photos,
//      breadcrumbs, questionnaire.
//   6. Flags: future clock-in, punch recorded before it happened, shift zone ≠
//      company zone (B&C reads shift times in the company zone), custom times ignored
//      by B&C compute, stored ≠ recomputed.
//
// Usage
//   node scripts/check-bnc-punch-detail.js --name "<part of first/last name or email>" --date 2026-12-08
//   node scripts/check-bnc-punch-detail.js --user <userId> --date 2026-12-08
//   node scripts/check-bnc-punch-detail.js --timelog <timeLogId>
//   --company <companyId>   default: B&C (cmo5xr1nm0qyvsq4tdeejn5bj, by id)

const moment = require("moment-timezone");
const { PrismaClient } = require("@prisma/client");
const {
  combineDateWithTimeTz,
  sumCoffeeBreakMinutes,
  lunchBreakMinutes,
  matchShiftToWindow,
} = require("../src/services/timeLogComputeUtils");

const prisma = new PrismaClient();

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const COMPANY_ID = arg("--company", "cmo5xr1nm0qyvsq4tdeejn5bj"); // B&C (companyTypes.BNC_COMPANY_IDS)
const NAME       = arg("--name", null);
const USER_ID    = arg("--user", null);
const DATE       = arg("--date", "2026-12-08");
const TIMELOG_ID = arg("--timelog", null);

const num  = (v) => (v == null ? null : Number(v));
const hms  = (t) => (t ? new Date(t).toISOString().slice(11, 19) : null); // @db.Time → wall clock
const ymd  = (d) => new Date(d).toISOString().slice(0, 10);
const at   = (d, tz) => (d ? moment(d).tz(tz).format("ddd YYYY-MM-DD h:mm:ss A z") : "—");
const both = (d, tz, tz2) =>
  !d ? "—" : `${new Date(d).toISOString()}  |  ${at(d, tz)}${tz2 && tz2 !== tz ? `  |  ${at(d, tz2)}` : ""}`;
const short = (v, n = 300) => {
  if (v == null) return "—";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const line = (t) => console.log(`\n── ${t} ${"─".repeat(Math.max(0, 76 - t.length))}`);

async function findUser() {
  if (USER_ID) {
    return prisma.user.findFirst({ where: { id: USER_ID }, include: { profile: true, department: true } });
  }
  if (!NAME) return null;
  const users = await prisma.user.findMany({
    where: {
      companyId: COMPANY_ID,
      OR: [
        { email: { contains: NAME, mode: "insensitive" } },
        { profile: { firstName: { contains: NAME, mode: "insensitive" } } },
        { profile: { lastName: { contains: NAME, mode: "insensitive" } } },
      ],
    },
    include: { profile: true, department: true },
  });
  if (users.length > 1) {
    console.log(`"${NAME}" matches ${users.length} people, pass --user <id>:`);
    for (const u of users) console.log(`  ${u.id}  ${u.profile?.firstName ?? ""} ${u.profile?.lastName ?? ""}  ${u.email}  ${u.role} ${u.status}`);
    return null;
  }
  return users[0] || null;
}

async function main() {
  const company = await prisma.company.findUnique({
    where: { id: COMPANY_ID },
    select: {
      id: true, name: true, timeZone: true, gracePeriodMinutes: true, minimumLunchMinutes: true,
      defaultShiftHours: true, otBasis: true, dailyOtThresholdHours: true, autoBreakBasis: true,
      autoLunchEnabled: true, autoCoffeeEnabled: true,
    },
  });
  if (!company) return console.log(`Company ${COMPANY_ID} not found.`);
  const tz = company.timeZone || "America/Los_Angeles";

  // ── Which punches ─────────────────────────────────────────────────────────
  let user;
  let punches;
  if (TIMELOG_ID) {
    const one = await prisma.timeLog.findUnique({ where: { id: TIMELOG_ID } });
    if (!one) return console.log(`TimeLog ${TIMELOG_ID} not found.`);
    user = await prisma.user.findFirst({ where: { id: one.userId }, include: { profile: true, department: true } });
    punches = [one];
  } else {
    user = await findUser();
    if (!user) return console.log("No employee found. Pass --name or --user (see the header).");
    const from = moment.tz(DATE, "YYYY-MM-DD", tz).startOf("day").toDate();
    const to   = moment.tz(DATE, "YYYY-MM-DD", tz).endOf("day").toDate();
    punches = await prisma.timeLog.findMany({
      where: { userId: user.id, timeIn: { gte: from, lte: to } },
      orderBy: { timeIn: "asc" },
    });
  }
  if (user.companyId !== COMPANY_ID) {
    console.log(`Note: this employee belongs to company ${user.companyId}, not ${COMPANY_ID}. Re-run with --company ${user.companyId}.`);
  }

  const now = new Date();
  line("Company");
  console.log(`${company.name} (${company.id})  zone ${tz}`);
  console.log(`grace ${company.gracePeriodMinutes ?? 15} min | minimum lunch ${company.minimumLunchMinutes ?? 60} min | default shift ${company.defaultShiftHours ?? 8}h`);
  console.log(`OT basis ${company.otBasis ?? "daily"} (daily threshold ${company.dailyOtThresholdHours ?? 8}h) | auto breaks by ${company.autoBreakBasis ?? "—"} (lunch ${company.autoLunchEnabled}, coffee ${company.autoCoffeeEnabled})`);
  console.log(`Checked at ${both(now, tz)}`);

  line("Employee");
  console.log(`${user.profile?.firstName ?? ""} ${user.profile?.lastName ?? ""} (${user.id})  ${user.email}`);
  console.log(`role ${user.role} | status ${user.status} | department ${user.department?.name ?? "—"} (${user.departmentId ?? "—"})`);

  if (!punches.length) {
    console.log(`\nNo punch with a clock-in on ${DATE} (${tz}).`);
    const near = await prisma.timeLog.findMany({
      where: { userId: user.id, timeIn: { gte: moment.tz(DATE, tz).subtract(3, "days").toDate(), lte: moment.tz(DATE, tz).add(4, "days").toDate() } },
      orderBy: { timeIn: "asc" },
      select: { id: true, timeIn: true, timeOut: true, createdAt: true },
    });
    for (const p of near) console.log(`  nearby: ${p.id}  in ${at(p.timeIn, tz)}  out ${at(p.timeOut, tz)}  created ${at(p.createdAt, tz)}`);
    return;
  }

  for (const log of punches) {
    const flags = [];
    console.log(`\n${"═".repeat(80)}\nPUNCH ${log.id}\n${"═".repeat(80)}`);

    // ── 3 (first, to know the shift zone). Schedule ─────────────────────────
    const localDate = moment(log.timeIn).tz(tz).format("YYYY-MM-DD");
    const dayStart  = new Date(`${localDate}T00:00:00.000Z`);
    const dayEnd    = new Date(`${localDate}T23:59:59.999Z`);
    const around    = await prisma.userShift.findMany({
      where: {
        userId: log.userId,
        assignedDate: { gte: moment.utc(localDate).subtract(1, "day").toDate(), lte: moment.utc(localDate).add(1, "day").endOf("day").toDate() },
      },
      include: { shift: { include: { patient: { select: { id: true, patientNumber: true, label: true } } } } },
      orderBy: [{ assignedDate: "asc" }],
    });
    const sameDay = around.filter((us) => ymd(us.assignedDate) === localDate && us.status !== "cancelled");
    const shiftTz = sameDay.find((us) => us.shift?.timeZone)?.shift.timeZone || null;

    // ── 1. As stored ─────────────────────────────────────────────────────────
    line("1. Punch as stored (UTC | company zone | shift zone if different)");
    console.log(`clock-in       ${both(log.timeIn, tz, shiftTz)}`);
    console.log(`clock-out      ${both(log.timeOut, tz, shiftTz)}`);
    console.log(`original in    ${both(log.originalTimeIn, tz)}`);
    console.log(`original out   ${both(log.originalTimeOut, tz)}`);
    console.log(`created        ${both(log.createdAt, tz)}`);
    console.log(`updated        ${both(log.updatedAt, tz)}`);
    console.log(`calculated     ${both(log.calculatedAt, tz)}`);
    console.log(`punchType ${log.punchType} | open ${log.status} | isApproved ${log.isApproved} | autoClockOut ${log.autoClockOut} ${log.autoClockOutAt ? `at ${at(log.autoClockOutAt, tz)}` : ""} | tooEarly ${log.isTooEarlyPunch} | contestedPolicyApproved ${log.contestedPolicyApproved}`);
    console.log(`stored: gross ${num(log.grossHours)}h | net ${num(log.netWorkedHours)}h | scheduled ${num(log.scheduledHours)}h | late ${num(log.lateHours)}h | undertime ${num(log.undertimeHours)}h | lunch deduction ${log.lunchDeductionMinutes} min | coffee ${log.totalBreakMinutes} min | rawOt ${log.rawOtMinutes}`);
    console.log(`auto lunch: deduction ${log.autoLunchDeductionMinutes ?? "—"} min, applied ${log.autoLunchApplied} | auto coffee applied ${log.autoCoffeeApplied}`);
    console.log(`coffeeBreaks   ${short(log.coffeeBreaks)}`);
    console.log(`lunchBreak     ${short(log.lunchBreak)}`);
    console.log(`deviceInfo     ${short(log.deviceInfo, 600)}`);
    console.log(`location       ${short(log.location, 300)}`);
    console.log(`remarks        ${short(log.remarks, 600)}`);

    if (log.timeIn > now) flags.push(`FUTURE clock-in: ${at(log.timeIn, tz)} is after now (${at(now, tz)}).`);
    if (log.timeOut && log.timeOut > now) flags.push(`FUTURE clock-out: ${at(log.timeOut, tz)}.`);
    if (log.createdAt < log.timeIn) flags.push(`Recorded BEFORE it happened: created ${at(log.createdAt, tz)}, clock-in ${at(log.timeIn, tz)} → not a live punch (request / import / manual entry / edit).`);
    if (log.timeOut && log.timeOut <= log.timeIn) flags.push("Clock-out is not after clock-in.");
    if (log.originalTimeIn || log.originalTimeOut) flags.push("Times were edited (originalTimeIn/Out set).");

    // ── 2. Origin ────────────────────────────────────────────────────────────
    line("2. Origin");
    const [requests, contests] = await Promise.all([
      prisma.requestedTimeLog.findMany({
        where: { OR: [{ createdTimeLogId: log.id }, { userId: log.userId, requestedDate: { gte: dayStart, lte: dayEnd } }] },
        orderBy: { createdAt: "asc" },
      }),
      prisma.contestTimeLog.findMany({ where: { timeLogId: log.id }, orderBy: { createdAt: "asc" } }),
    ]);
    if (!requests.length) console.log("punch requests: none");
    for (const r of requests) {
      console.log(`punch request ${r.id} ${r.status}${r.createdTimeLogId === log.id ? " (CREATED THIS PUNCH)" : ""}`);
      console.log(`   requested ${at(r.requestedClockIn, tz)} → ${at(r.requestedClockOut, tz)} (${r.requestedPunchType ?? "—"}) | date ${ymd(r.requestedDate)}`);
      console.log(`   submitted ${at(r.submittedAt, tz)} by ${r.createdByUserId ?? r.userId} | approved ${at(r.approvedAt, tz)} by ${r.approverId ?? "—"} | reason ${short(r.reason, 120)}`);
    }
    if (!contests.length) console.log("contests: none");
    for (const c of contests) {
      console.log(`contest ${c.id} ${c.status} | current ${at(c.currentClockIn, tz)} → ${at(c.currentClockOut, tz)} | requested ${at(c.requestedClockIn, tz)} → ${at(c.requestedClockOut, tz)} | accepted ${at(c.acceptedClockIn, tz)} → ${at(c.acceptedClockOut, tz)}`);
      console.log(`   submitted ${at(c.submittedAt, tz)} | decided ${at(c.approvedAt, tz)} by ${c.approverId ?? "—"} | reason ${short(c.reason, 120)}`);
    }

    // API calls that wrote it: writes by anyone in the company around created / updated / calculated.
    const moments = [log.createdAt, log.updatedAt, log.calculatedAt].filter(Boolean);
    const windows = moments.map((m) => ({ createdAt: { gte: new Date(m.getTime() - 120000), lte: new Date(m.getTime() + 120000) } }));
    const calls = await prisma.requestLog.findMany({
      where: { companyId: user.companyId, method: { not: "GET" }, OR: windows },
      orderBy: { createdAt: "asc" },
      take: 60,
      select: {
        createdAt: true, method: true, url: true, statusCode: true, userId: true, userRole: true,
        isSystemAgent: true, agentId: true, userAgent: true, requestBody: true,
      },
    });
    console.log(`\nAPI writes in the company from 2 min before to 2 min after created / updated / calculated (${calls.length}${calls.length === 60 ? ", first 60" : ""}):`);
    for (const c of calls) {
      const who = c.userId === log.userId ? "THE EMPLOYEE" : `${c.userRole ?? "?"} ${c.userId ?? "—"}${c.isSystemAgent ? ` (B. Buddy, agent ${c.agentId})` : ""}`;
      console.log(`  ${at(c.createdAt, tz)}  ${c.method} ${c.url}  → ${c.statusCode}  by ${who}`);
      console.log(`     UA ${short(c.userAgent, 120)}`);
      if (c.requestBody) console.log(`     body ${short(c.requestBody, 300)}`);
    }

    // ── 3. Schedule ──────────────────────────────────────────────────────────
    line(`3. Schedule (UserShifts ${moment.utc(localDate).subtract(1, "day").format("MM-DD")} → ${moment.utc(localDate).add(1, "day").format("MM-DD")}; punch date ${localDate})`);
    if (!around.length) console.log("no UserShift rows on these days");
    for (const us of around) {
      const s = us.shift;
      console.log(`${ymd(us.assignedDate)}${ymd(us.assignedDate) === localDate ? " *" : "  "} ${us.status.padEnd(9)} "${s?.shiftName}" ${hms(s?.startTime)}–${hms(s?.endTime)}${s?.crossesMidnight ? " (crosses midnight)" : ""} zone ${s?.timeZone ?? "(company)"} | patient ${s?.patient ? `${s.patient.patientNumber} ${s.patient.label}` : "—"} | custom ${hms(us.customStartTime) ?? "—"}–${hms(us.customEndTime) ?? "—"} | from ${us.createdFrom ?? "—"} | userShift ${us.id} shift ${us.shiftId}`);
    }

    // B&C compute input: same-day UserShifts, else ShiftSchedule fallback (same as computeBnC).
    let userShifts = sameDay.slice().sort((a, b) => hms(a.shift.startTime).localeCompare(hms(b.shift.startTime)));
    let usedFallback = false;
    if (!userShifts.length) {
      const dayOfWeek = moment(localDate).day();
      const or = [{ assignmentType: "individual", targetId: log.userId }, { assignmentType: "all" }];
      if (user.departmentId) or.push({ assignmentType: "department", targetId: user.departmentId });
      const schedules = await prisma.shiftSchedule.findMany({
        where: { companyId: user.companyId, OR: or, startDate: { lte: dayStart }, endDate: { gte: dayStart }, isActive: true },
        include: { shift: true },
      });
      const PRIORITY = { individual: 0, department: 1, all: 2 };
      const matched = schedules.filter((s) => Array.isArray(s.daysOfWeek) && s.daysOfWeek.includes(dayOfWeek));
      if (matched.length) {
        const best = Math.min(...matched.map((s) => PRIORITY[s.assignmentType] ?? 99));
        userShifts = matched.filter((s) => (PRIORITY[s.assignmentType] ?? 99) === best && s.shift)
          .map((s) => ({ id: s.id, shift: s.shift, assignedDate: dayStart, customStartTime: null, customEndTime: null }));
        usedFallback = true;
        console.log(`no UserShift that day → ShiftSchedule fallback: ${userShifts.map((u) => `"${u.shift.shiftName}" ${hms(u.shift.startTime)}–${hms(u.shift.endTime)} (schedule ${u.id})`).join(", ")}`);
      } else {
        console.log("no UserShift and no ShiftSchedule that day → B&C uses clock-in + default shift hours, no late");
      }
    }
    for (const us of userShifts) {
      if (us.shift?.timeZone && us.shift.timeZone !== tz) {
        flags.push(`Shift "${us.shift.shiftName}" is in ${us.shift.timeZone} but B&C compute reads its times in the company zone ${tz}.`);
      }
      if (us.customStartTime || us.customEndTime) {
        flags.push(`UserShift ${us.id} has custom times ${hms(us.customStartTime)}–${hms(us.customEndTime)}; B&C compute ignores them and uses the shift template.`);
      }
    }
    if (sameDay.length > 1) flags.push(`${sameDay.length} shifts that day: compute picks one by overlap (matchShiftToWindow).`);

    // ── 4. Recompute in memory (bncStrategy.computeBnC rules) ────────────────
    line("4. Recompute (B&C rules, in memory) vs stored");
    if (!log.timeOut) {
      console.log("open punch: nothing computed yet");
    } else {
      const timeIn  = new Date(log.timeIn);
      const timeOut = new Date(log.timeOut);
      const graceMs = ((company.gracePeriodMinutes ?? 15) * 60 + 59) * 1000;
      const minLunch = company.minimumLunchMinutes ?? 60;

      let breakConfig = null;
      if (company.autoBreakBasis === "department" && user.departmentId) {
        breakConfig = await prisma.department.findUnique({ where: { id: user.departmentId } });
      }
      const matchedUs = userShifts.length > 1 ? matchShiftToWindow(userShifts, timeIn, timeOut, tz) : null;
      const effective = matchedUs ? [matchedUs] : userShifts;
      if (company.autoBreakBasis === "shift") breakConfig = matchedUs?.shift ?? userShifts[0]?.shift ?? null;
      if (matchedUs) console.log(`matched shift: "${matchedUs.shift.shiftName}" (${matchedUs.id})`);

      let shiftStart = null;
      let shiftEnd = null;
      if (effective.length) {
        if (effective[0].shift?.startTime) shiftStart = combineDateWithTimeTz(timeIn, effective[0].shift.startTime, tz);
        for (const us of effective) {
          if (!us.shift?.endTime) continue;
          const e = combineDateWithTimeTz(timeIn, us.shift.endTime, tz);
          if (!shiftEnd || e > shiftEnd) shiftEnd = e;
        }
        if (shiftStart && shiftEnd && shiftEnd <= shiftStart) shiftEnd = moment(shiftEnd).add(1, "day").toDate();
      }
      if (!shiftEnd) shiftEnd = new Date(timeIn.getTime() + parseFloat(company.defaultShiftHours ?? 8) * 3600000);

      const gross = +((timeOut - timeIn) / 3600000).toFixed(2);
      const coffee = sumCoffeeBreakMinutes(log.coffeeBreaks);
      const lunch  = lunchBreakMinutes(log.lunchBreak);
      let lunchDed;
      let lunchWhy;
      if (log.autoLunchDeductionMinutes != null) { lunchDed = log.autoLunchDeductionMinutes; lunchWhy = "auto lunch (deductible)"; }
      else if (log.autoLunchApplied) { lunchDed = 0; lunchWhy = "auto lunch (not deductible)"; }
      else if (lunch > 0) { lunchDed = Math.max(lunch, minLunch); lunchWhy = `punched lunch ${lunch} min, minimum ${minLunch}`; }
      else {
        lunchDed = breakConfig?.autoLunchEntitled && breakConfig?.autoBreakLunchDeductible ? (breakConfig.autoBreakLunchMinutes ?? minLunch) : 0;
        lunchWhy = lunchDed ? `no lunch punched, ${company.autoBreakBasis} config deducts` : "no lunch punched, nothing deductible configured";
      }
      const totalBreak = Math.round(coffee + lunchDed);

      let scheduled = null;
      const seen = new Set();
      let ms = 0;
      for (const us of effective) {
        if (!us.shift?.startTime || !us.shift?.endTime) continue;
        if (us.shift.id && seen.has(us.shift.id)) continue;
        if (us.shift.id) seen.add(us.shift.id);
        const a = combineDateWithTimeTz(timeIn, us.shift.startTime, tz);
        let b = combineDateWithTimeTz(timeIn, us.shift.endTime, tz);
        if (b <= a) b = moment(b).add(1, "day").toDate();
        ms += b - a;
      }
      if (ms > 0) scheduled = +(ms / 3600000).toFixed(2);

      const late = shiftStart ? ((timeIn - shiftStart) > graceMs ? +((timeIn - shiftStart) / 3600000).toFixed(2) : 0) : null;
      const under = (shiftEnd - timeOut) > graceMs ? +((shiftEnd - timeOut) / 3600000).toFixed(2) : 0;
      const net = +(Math.max(0, (timeOut - timeIn) - totalBreak * 60000) / 3600000).toFixed(2);

      console.log(`shift window used: ${at(shiftStart, tz)} → ${at(shiftEnd, tz)}${usedFallback ? " (schedule fallback)" : ""}`);
      console.log(`lunch: ${lunchDed} min (${lunchWhy}) | coffee ${coffee} min`);
      const rows = [
        ["gross hours",     gross,     num(log.grossHours)],
        ["net hours (Duration)", net,  num(log.netWorkedHours)],
        ["scheduled (Period Hours)", scheduled, num(log.scheduledHours)],
        ["late hours",      late,      num(log.lateHours)],
        ["undertime hours", under,     num(log.undertimeHours)],
        ["lunch deduction min", Math.round(lunchDed), log.lunchDeductionMinutes],
      ];
      console.log(`${"field".padEnd(26)}${"recomputed".padStart(12)}${"stored".padStart(10)}`);
      for (const [k, a, b] of rows) {
        const diff = (a ?? null) !== (b ?? null) && !(a != null && b != null && Math.abs(a - b) < 0.011);
        console.log(`${k.padEnd(26)}${String(a ?? "—").padStart(12)}${String(b ?? "—").padStart(10)}${diff ? "   ≠" : ""}`);
        if (diff) flags.push(`${k}: stored ${b ?? "—"} but the B&C rules give ${a ?? "—"} (stale compute, edit without recompute, or a rule change).`);
      }
      if (scheduled != null) {
        console.log(`note: Period Hours = whole shift length (${scheduled}h); B&C does not take lunch off scheduled hours.`);
      }
    }

    // ── 5. Cutoff and the rest ───────────────────────────────────────────────
    line("5. Cutoff, overtime, photos, breadcrumbs, questionnaire");
    const [approvals, overtime, photos, crumbs, form] = await Promise.all([
      prisma.timeLogApproval.findMany({
        where: { timeLogId: log.id },
        include: { cutoffPeriod: { select: { id: true, periodStart: true, periodEnd: true, paymentDate: true, status: true, departmentId: true } } },
        orderBy: { createdAt: "asc" },
      }),
      prisma.overtime.findMany({ where: { timeLogId: log.id } }),
      prisma.punchFacePhoto.count({ where: { timeLogId: log.id } }).catch(() => "n/a"),
      prisma.locationBreadcrumb.count({ where: { timeLogId: log.id } }).catch(() => "n/a"),
      prisma.taskReportFormResponse.findUnique({ where: { timeLogId: log.id }, select: { id: true, status: true } }).catch(() => null),
    ]);
    if (!approvals.length) console.log("approval rows: none (not synced into a cutoff yet)");
    for (const a of approvals) {
      const cp = a.cutoffPeriod;
      console.log(`approval ${a.id} ${a.status}${a.segmentType ? ` [${a.segmentType}]` : ""} | mode ${a.approvalMode ?? "—"} shift ${a.approvedShiftId ?? "—"} | scheduled ${num(a.scheduledHours)} actual ${num(a.actualHours)} edited ${num(a.editedHours)}`);
      console.log(`   approved in/out ${at(a.approvedClockIn, tz)} → ${at(a.approvedClockOut, tz)} | by ${a.approvedBy ?? "—"} at ${at(a.approvedAt, tz)} | notes ${short(a.notes, 120)}`);
      if (cp) console.log(`   cutoff ${cp.id} ${ymd(cp.periodStart)} → ${ymd(cp.periodEnd)} pay ${cp.paymentDate ? ymd(cp.paymentDate) : "—"} ${cp.status} dept ${cp.departmentId ?? "—"}`);
      if (cp && (ymd(cp.periodStart) > localDate || ymd(cp.periodEnd) < localDate)) flags.push(`Approval ${a.id} sits in cutoff ${ymd(cp.periodStart)}–${ymd(cp.periodEnd)}, which does not contain ${localDate}.`);
    }
    for (const o of overtime) console.log(`overtime ${o.id} ${o.status} requested ${num(o.requestedHours)}h | ${short(o.requesterReason, 100)}`);
    if (!overtime.length) console.log("overtime requests: none");
    console.log(`face photos: ${photos} | breadcrumbs: ${crumbs} | questionnaire: ${form ? `${form.id} ${form.status}` : "none"}`);

    // ── 6. Flags ─────────────────────────────────────────────────────────────
    line("6. Flags");
    if (!flags.length) console.log("none: the stored values match the B&C rules for this schedule.");
    for (const f of flags) console.log(`! ${f}`);
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
