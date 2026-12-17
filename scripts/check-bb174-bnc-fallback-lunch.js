// scripts/check-bb174-bnc-fallback-lunch.js
//
// BB-174 follow-up: B&C punches that lost a lunch hour they shouldn't have.
//
// Seen: Navarette, Gemma 2026-12-12 6:00–8:00 PM (2h) paid 1.00h. Her only shift that
// day ("Whole Day 1", 7 AM–5 PM) has a deductible automatic lunch. The morning punch got
// the automatic lunch (12:03–1:03 PM). The evening punch was too short for it, so
// autoBreakService placed none, and bncStrategy.computeBnC's last rule ("no lunch taken,
// no automatic lunch, shift has a deductible lunch → take off the full lunch") took
// 60 minutes anyway, without checking the punch length or an earlier lunch that day.
//
// READ-ONLY: SELECTs only. No writes, no recompute. Credentials are never printed.
//
// A punch counts as a "fallback lunch" when: completed, lunchDeductionMinutes > 0, no
// automatic lunch recorded (autoLunchDeductionMinutes null, autoLunchApplied false) and
// no punched lunch. Each one is sorted into:
//   SHORT        punch shorter than "lunch after X hours" + lunch length (the rule that
//                places the automatic lunch); the planned fix would not deduct
//   SECOND_LUNCH the same person already had a lunch taken off an earlier punch that day;
//                the planned fix would not deduct
//   BOTH         both of the above
//   KEEP         long enough and first lunch of the day; the planned fix keeps it
//                (e.g. a punch entered by request/import, where the automatic lunch never ran)
// "Hours back" = the lunch minutes the fix would give back (net = gross − coffee).
// The shift settings are looked up the way computeBnC does (company autoBreakBasis:
// department → the employee's department; shift → the rostered shift that overlaps
// the punch most). Where no setting is found, defaults: after 4h, 60 min.
//
// Also lists (section 3) later punches on a day that already had a punch and were marked
// late (e.g. 11.00h late on a 6 PM punch against a 7 AM shift start). Not fixed yet;
// listed so the user can decide.
//
// Usage:
//   node scripts/check-bb174-bnc-fallback-lunch.js                       (all dates)
//   node scripts/check-bb174-bnc-fallback-lunch.js --from 2026-11-30 --to 2026-12-13
//   node scripts/check-bb174-bnc-fallback-lunch.js --json scripts/bb174-scope.json

try {
  require("dotenv").config();
} catch (_) {
  // dotenv optional
}
const fs = require("fs");
const { PrismaClient } = require("@prisma/client");
const moment = require("moment-timezone");
const prisma = new PrismaClient();

// B&C Residential LLC (src/config/companyTypes.js BNC_COMPANY_IDS)
const BNC_COMPANY_IDS = ["cmo5xr1nm0qyvsq4tdeejn5bj"];
const DEFAULT_TZ = "America/Los_Angeles";
const DEFAULT_AFTER_HOURS = 4; // autoBreakService default
const DEFAULT_LUNCH_MIN = 60;

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const FROM = arg("--from");
const TO = arg("--to");
const JSON_OUT = arg("--json");
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
if ((FROM && !isYmd(FROM)) || (TO && !isYmd(TO))) {
  console.error("--from / --to must be YYYY-MM-DD");
  process.exit(1);
}

const num = (v) => (v == null ? null : Number(v));
const h2 = (v) => (v == null ? "—" : Number(v).toFixed(2));
const lunchMinutesOf = (lb) => {
  if (!lb?.start || !lb?.end) return 0;
  const d = new Date(lb.end) - new Date(lb.start);
  return d > 0 ? d / 60000 : 0;
};
const coffeeMinutesOf = (cb) => {
  if (!Array.isArray(cb)) return 0;
  return cb.reduce((t, b) => {
    if (!b?.start || !b?.end) return t;
    if (b.auto && b.deductible === false) return t; // same rule as sumCoffeeBreakMinutes
    const d = new Date(b.end) - new Date(b.start);
    return t + (d > 0 ? d / 60000 : 0);
  }, 0);
};
// Time column (stored as 1970-01-01Txx:xx UTC) on a local date in the zone.
const onDate = (ymd, timeCol, tz) => {
  if (!timeCol) return null;
  const t = moment.utc(timeCol).format("HH:mm:ss");
  return moment.tz(`${ymd} ${t}`, "YYYY-MM-DD HH:mm:ss", tz).toDate();
};
const dbTarget = () => {
  try {
    const u = new URL(process.env.DATABASE_URL);
    return `${u.hostname} / ${u.pathname.replace(/^\//, "")}`;
  } catch (_) {
    return "(DATABASE_URL not readable)";
  }
};

async function main() {
  console.log("BB-174 check: B&C fallback lunch deductions (READ-ONLY)");
  console.log(`DB: ${dbTarget()}`);
  console.log(`Range: ${FROM || "start"} → ${TO || "now"} (punch date, company zone)\n`);

  const out = { generatedAt: new Date().toISOString(), range: { from: FROM, to: TO }, companies: [] };

  for (const companyId of BNC_COMPANY_IDS) {
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { name: true, timeZone: true, autoBreakBasis: true, autoLunchEnabled: true, minimumLunchMinutes: true },
    });
    if (!company) {
      console.log(`Company ${companyId} not found, skipped.`);
      continue;
    }
    const tz = company.timeZone || DEFAULT_TZ;
    const minLunch = company.minimumLunchMinutes ?? DEFAULT_LUNCH_MIN;
    console.log(`== ${company.name} ==`);
    console.log(`   zone ${tz} · autoBreakBasis ${company.autoBreakBasis ?? "(none)"} · autoLunchEnabled ${company.autoLunchEnabled} · minimumLunchMinutes ${minLunch}\n`);

    // Every completed punch in range (all punches, so earlier lunches that day are seen).
    const timeInWhere = {};
    if (FROM) timeInWhere.gte = moment.tz(FROM, tz).startOf("day").subtract(1, "day").toDate();
    if (TO) timeInWhere.lte = moment.tz(TO, tz).endOf("day").add(1, "day").toDate();
    const logs = await prisma.timeLog.findMany({
      where: {
        user: { companyId },
        timeOut: { not: null },
        ...(FROM || TO ? { timeIn: timeInWhere } : {}),
      },
      select: {
        id: true, userId: true, timeIn: true, timeOut: true, punchType: true,
        lunchBreak: true, coffeeBreaks: true, autoLunchApplied: true, autoLunchDeductionMinutes: true,
        lunchDeductionMinutes: true, netWorkedHours: true, grossHours: true, lateHours: true, scheduledHours: true,
        user: {
          select: {
            departmentId: true, email: true,
            profile: { select: { firstName: true, lastName: true } },
            department: {
              select: { name: true, autoLunchEntitled: true, autoBreakLunchMinutes: true, autoBreakLunchAfterHours: true, autoBreakLunchDeductible: true },
            },
          },
        },
        approvals: {
          select: {
            status: true, approvalMode: true, actualHours: true, editedHours: true, segmentType: true,
            cutoffPeriod: { select: { periodStart: true, periodEnd: true, status: true } },
          },
        },
      },
      orderBy: [{ userId: "asc" }, { timeIn: "asc" }],
    });

    const localDate = (d) => moment(d).tz(tz).format("YYYY-MM-DD");
    const inRange = (ymd) => (!FROM || ymd >= FROM) && (!TO || ymd <= TO);
    const nameOf = (u) => [u.profile?.lastName, u.profile?.firstName].filter(Boolean).join(", ") || u.email;

    // Rostered shifts for the users/dates involved (for autoBreakBasis = shift).
    const userIds = [...new Set(logs.map((l) => l.userId))];
    const dates = logs.map((l) => localDate(l.timeIn)).sort();
    const userShifts = userIds.length
      ? await prisma.userShift.findMany({
          where: {
            userId: { in: userIds },
            status: { not: "cancelled" },
            assignedDate: { gte: new Date(`${dates[0]}T00:00:00.000Z`), lte: new Date(`${dates[dates.length - 1]}T23:59:59.999Z`) },
          },
          select: {
            userId: true, assignedDate: true, customStartTime: true, customEndTime: true,
            shift: {
              select: {
                shiftName: true, startTime: true, endTime: true,
                autoLunchEntitled: true, autoBreakLunchMinutes: true, autoBreakLunchAfterHours: true, autoBreakLunchDeductible: true,
              },
            },
          },
        })
      : [];
    const shiftsByUserDay = new Map();
    for (const us of userShifts) {
      const k = `${us.userId}|${moment.utc(us.assignedDate).format("YYYY-MM-DD")}`;
      if (!shiftsByUserDay.has(k)) shiftsByUserDay.set(k, []);
      shiftsByUserDay.get(k).push(us);
    }

    // The shift a punch belongs to: most overlap, else the first of the day (as computeBnC).
    const shiftFor = (log, ymd) => {
      const list = shiftsByUserDay.get(`${log.userId}|${ymd}`) || [];
      if (!list.length) return null;
      let best = null;
      let bestOverlap = -1;
      for (const us of list) {
        const s = onDate(ymd, us.customStartTime || us.shift?.startTime, tz);
        let e = onDate(ymd, us.customEndTime || us.shift?.endTime, tz);
        if (!s || !e) continue;
        if (e <= s) e = moment(e).add(1, "day").toDate();
        const ov = Math.min(e, log.timeOut) - Math.max(s, log.timeIn);
        if (ov > bestOverlap) {
          bestOverlap = ov;
          best = us;
        }
      }
      return best || list[0];
    };

    const byUserDay = new Map();
    for (const l of logs) {
      const k = `${l.userId}|${localDate(l.timeIn)}`;
      if (!byUserDay.has(k)) byUserDay.set(k, []);
      byUserDay.get(k).push(l);
    }

    const cutoffOf = (l) => {
      const a = l.approvals.find((x) => x.cutoffPeriod) || null;
      if (!a) return { label: "no cutoff", status: "none" };
      const p = a.cutoffPeriod;
      return {
        label: `${moment.utc(p.periodStart).format("MM-DD")}–${moment.utc(p.periodEnd).format("MM-DD-YYYY")}`,
        status: p.status,
      };
    };
    const approvalOf = (l) => {
      if (!l.approvals.length) return { status: "none", mode: null, actualHours: null };
      const a = l.approvals.find((x) => x.segmentType == null) || l.approvals[0];
      return { status: a.status, mode: a.approvalMode, actualHours: num(a.editedHours ?? a.actualHours) };
    };

    const affected = [];
    const kept = [];
    const lateLater = [];

    for (const [, dayLogs] of byUserDay) {
      dayLogs.sort((a, b) => a.timeIn - b.timeIn);
      dayLogs.forEach((l, idx) => {
        const ymd = localDate(l.timeIn);
        if (!inRange(ymd)) return;
        const earlier = dayLogs.slice(0, idx);

        // Section 3: a later punch on a day that already had one, marked late.
        if (earlier.length && num(l.lateHours) > 0) {
          lateLater.push({ l, ymd, cutoff: cutoffOf(l), approval: approvalOf(l) });
        }

        const fallback =
          (l.lunchDeductionMinutes ?? 0) > 0 &&
          l.autoLunchDeductionMinutes == null &&
          !l.autoLunchApplied &&
          lunchMinutesOf(l.lunchBreak) === 0;
        if (!fallback) return;

        const us = company.autoBreakBasis === "shift" ? shiftFor(l, ymd) : null;
        const cfg = company.autoBreakBasis === "department" ? l.user.department : us?.shift || null;
        const afterH = cfg?.autoBreakLunchAfterHours ?? DEFAULT_AFTER_HOURS;
        const lunchMin = cfg?.autoBreakLunchMinutes ?? minLunch;
        const grossMin = (l.timeOut - l.timeIn) / 60000;
        const short = grossMin < afterH * 60 + lunchMin;
        const second = earlier.some(
          (e) => (e.lunchDeductionMinutes ?? 0) > 0 || e.autoLunchApplied || lunchMinutesOf(e.lunchBreak) > 0
        );
        const reason = short && second ? "BOTH" : short ? "SHORT" : second ? "SECOND_LUNCH" : "KEEP";
        const coffee = coffeeMinutesOf(l.coffeeBreaks);
        const row = {
          timeLogId: l.id,
          employee: nameOf(l.user),
          date: ymd,
          in: moment(l.timeIn).tz(tz).format("h:mm A"),
          out: moment(l.timeOut).tz(tz).format("h:mm A"),
          grossHours: +(grossMin / 60).toFixed(2),
          deductedMinutes: l.lunchDeductionMinutes,
          netNow: num(l.netWorkedHours),
          netIfFixed: reason === "KEEP" ? num(l.netWorkedHours) : +(Math.max(0, grossMin - coffee) / 60).toFixed(2),
          hoursBack: reason === "KEEP" ? 0 : +((l.lunchDeductionMinutes || 0) / 60).toFixed(2),
          reason,
          shift: us?.shift?.shiftName || (company.autoBreakBasis === "department" ? `dept: ${l.user.department?.name || "—"}` : "(no rostered shift found)"),
          lunchRule: `after ${afterH}h, ${lunchMin} min`,
          approval: approvalOf(l),
          cutoff: cutoffOf(l),
        };
        (reason === "KEEP" ? kept : affected).push(row);
      });
    }

    // ── 1. Affected punches ──
    affected.sort((a, b) => a.employee.localeCompare(b.employee) || a.date.localeCompare(b.date));
    console.log(`1. Punches the fix would change: ${affected.length}`);
    if (affected.length) {
      console.log(
        "   " + ["Employee".padEnd(24), "Date".padEnd(10), "In–Out".padEnd(19), "Gross", " Lunch", "  Net", " Fixed", "Reason".padEnd(12), "Approval".padEnd(20), "Cutoff"].join(" ")
      );
      for (const r of affected) {
        const ap = `${r.approval.status}${r.approval.mode ? `/${r.approval.mode}` : ""} ${h2(r.approval.actualHours)}`;
        console.log(
          "   " +
            [
              r.employee.slice(0, 24).padEnd(24), r.date, `${r.in}–${r.out}`.padEnd(19), h2(r.grossHours).padStart(5),
              `${r.deductedMinutes}m`.padStart(6), h2(r.netNow).padStart(5), h2(r.netIfFixed).padStart(6),
              r.reason.padEnd(12), ap.slice(0, 20).padEnd(20), `${r.cutoff.label} (${r.cutoff.status})`,
            ].join(" ")
        );
        console.log(`      shift: ${r.shift} · lunch rule ${r.lunchRule} · timeLog ${r.timeLogId}`);
      }
    }

    // ── 2. Summary ──
    const sum = (rows) => +rows.reduce((t, r) => t + r.hoursBack, 0).toFixed(2);
    console.log("\n2. Summary");
    for (const st of ["open", "locked", "processed", "none"]) {
      const rows = affected.filter((r) => r.cutoff.status === st);
      if (!rows.length) continue;
      const by = (x) => rows.filter((r) => r.reason === x).length;
      console.log(
        `   cutoff ${st.padEnd(9)} ${String(rows.length).padStart(3)} punches · ${h2(sum(rows))}h back · SHORT ${by("SHORT")} · SECOND_LUNCH ${by("SECOND_LUNCH")} · BOTH ${by("BOTH")}`
      );
    }
    const perEmp = new Map();
    for (const r of affected) perEmp.set(r.employee, (perEmp.get(r.employee) || []).concat(r));
    for (const [emp, rows] of [...perEmp].sort()) console.log(`   ${emp.padEnd(28)} ${String(rows.length).padStart(3)} punches · ${h2(sum(rows))}h back`);
    const schedMode = affected.filter((r) => r.approval.mode === "schedule").length;
    if (schedMode) console.log(`   Note: ${schedMode} of these were approved as Scheduled; check whether their paid hours used the net hours.`);
    console.log(`   Fallback lunches the fix keeps (long enough, first lunch of the day): ${kept.length}`);

    // ── 3. Late on a later punch ──
    console.log(`\n3. Later punches on an already-worked day marked late (not fixed yet): ${lateLater.length}`);
    for (const x of lateLater.sort((a, b) => nameOf(a.l.user).localeCompare(nameOf(b.l.user)) || a.ymd.localeCompare(b.ymd))) {
      console.log(
        `   ${nameOf(x.l.user).slice(0, 24).padEnd(24)} ${x.ymd} ${moment(x.l.timeIn).tz(tz).format("h:mm A").padStart(8)}–${moment(x.l.timeOut).tz(tz).format("h:mm A").padEnd(8)} late ${h2(x.l.lateHours)}h · ${x.approval.status} · ${x.cutoff.label} (${x.cutoff.status})`
      );
    }
    console.log("");

    out.companies.push({
      companyId, name: company.name, timeZone: tz, autoBreakBasis: company.autoBreakBasis,
      affected, kept: kept.length,
      lateOnLaterPunch: lateLater.map((x) => ({
        timeLogId: x.l.id, employee: nameOf(x.l.user), date: x.ymd, lateHours: num(x.l.lateHours), approval: x.approval, cutoff: x.cutoff,
      })),
    });
  }

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify(out, null, 2));
    console.log(`Saved ${JSON_OUT}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
