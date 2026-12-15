// src/services/Features/holidayService.js
//
// BB-169: company holidays + Identified Holiday Leave (HL), mounted at /api/holidays.
//
// Rules (user, 2026-12-15):
//   - A holiday is an ordinary day unless the company marks it as Holiday Leave
//     (isHolidayLeave) and says who it applies to: departments and/or employees
//     (HolidayLeaveTarget). Without that, no punch on a rostered holiday = absent / leave.
//   - Each recipient gets their own ROSTERED hours that day (UserShift durations, the
//     same way leave hours are priced): a 5.5h shift = 5.5h HL; Driver/Aide = all
//     assigned shifts. Nothing rostered that day = no HL (listed as skipped).
//   - HL is paid whether or not they work; worked hours are paid on top and only
//     worked hours count toward overtime (HL is not a punch, so cutoff OT never sees it).
//   - Fixed-hours employees (BB-089): HL is already inside the fixed rate. The HL day is
//     simply not an absence for BB-170; reports show it in HL and take it out of Regular.
//   - Compute = preview (saves nothing). Apply = recompute on the server and save the
//     recipients (HolidayLeaveGrant), replacing any earlier Apply. Changing the date, the
//     switch or the recipients clears the saved result until Apply runs again.
//   - Leave filed on the holiday by a recipient is only flagged in the preview; the
//     admin reverts it by hand if needed.
//   - Holiday type (regular / special / double) is a label only: no pay multiplier.
//   - Processed cutoffs keep their payroll export as it was (flagged in the preview).
//     Open / locked cutoffs pick HL up when they are processed.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");

class HolidayError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = new Set(["regular", "special", "double"]);
const ymd = (d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const dbDate = (s) => new Date(`${s}T00:00:00.000Z`);
const round2 = (v) => Math.round(v * 100) / 100;
const n = (v) => (v == null ? 0 : parseFloat(v.toString()));
const personName = (u) => {
  const first = (u?.profile?.firstName || "").trim();
  const last = (u?.profile?.lastName || "").trim();
  return [first, last].filter(Boolean).join(" ") || u?.email || "—";
};

const holidayInclude = {
  leaveTargets: {
    select: {
      departmentId: true,
      userId: true,
      department: { select: { id: true, name: true } },
      user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
    },
  },
  _count: { select: { leaveGrants: true } },
};

function shape(h) {
  const targets = h.leaveTargets || [];
  return {
    id: h.id,
    name: h.name,
    date: ymd(h.date),
    description: h.description,
    type: h.type || "regular",
    isHolidayLeave: h.isHolidayLeave,
    appliesTo: {
      departments: targets.filter((t) => t.department).map((t) => ({ id: t.department.id, name: t.department.name })),
      employees: targets.filter((t) => t.user).map((t) => ({ id: t.user.id, name: personName(t.user) })),
    },
    // null = Holiday Leave not applied (or cleared by a change since)
    applied: h.appliedAt ? { at: h.appliedAt, byId: h.appliedById, recipients: h._count?.leaveGrants ?? 0 } : null,
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
  };
}

async function findOwn(actor, id) {
  const h = await prisma.holiday.findFirst({ where: { id, companyId: actor.companyId }, include: holidayInclude });
  if (!h) throw new HolidayError(404, "Holiday not found.", "HOLIDAY_NOT_FOUND");
  return h;
}

// ── validation ──────────────────────────────────────────────────────────────

function uniqStrings(v, field) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x))
    throw new HolidayError(400, `${field} must be a list of ids.`, "HOLIDAY_INVALID");
  return [...new Set(v)];
}

/** Validated fields from a create/update body. `partial` = only what was sent. */
async function readBody(actor, body = {}, { partial }) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) throw new HolidayError(400, "Name is required (up to 100 characters).", "HOLIDAY_INVALID");
    out.name = name;
  }
  if (!partial || body.date !== undefined) {
    if (typeof body.date !== "string" || !YMD_RE.test(body.date) || !moment.utc(body.date, "YYYY-MM-DD", true).isValid())
      throw new HolidayError(400, "Date must be YYYY-MM-DD.", "HOLIDAY_INVALID");
    out.date = body.date;
  }
  if (body.type !== undefined) {
    if (body.type !== null && !TYPES.has(body.type))
      throw new HolidayError(400, "Type must be regular, special or double.", "HOLIDAY_INVALID");
    out.type = body.type || "regular";
  }
  if (body.description !== undefined) {
    if (body.description !== null && (typeof body.description !== "string" || body.description.length > 500))
      throw new HolidayError(400, "Description is up to 500 characters.", "HOLIDAY_INVALID");
    out.description = body.description ? body.description.trim() || null : null;
  }
  if (!partial || body.isHolidayLeave !== undefined) {
    if (body.isHolidayLeave !== undefined && typeof body.isHolidayLeave !== "boolean")
      throw new HolidayError(400, "isHolidayLeave must be true or false.", "HOLIDAY_INVALID");
    out.isHolidayLeave = body.isHolidayLeave === true;
  }
  if (!partial || body.appliesTo !== undefined) {
    const a = body.appliesTo || {};
    const departmentIds = uniqStrings(a.departmentIds, "appliesTo.departmentIds");
    const userIds = uniqStrings(a.userIds, "appliesTo.userIds");
    if (departmentIds.length) {
      const found = await prisma.department.count({ where: { id: { in: departmentIds }, companyId: actor.companyId } });
      if (found !== departmentIds.length) throw new HolidayError(400, "A department isn't in this company.", "HOLIDAY_INVALID");
    }
    if (userIds.length) {
      const found = await prisma.user.count({ where: { ...HUMAN_ONLY, id: { in: userIds }, companyId: actor.companyId } });
      if (found !== userIds.length) throw new HolidayError(400, "An employee isn't in this company.", "HOLIDAY_INVALID");
    }
    out.appliesTo = { departmentIds, userIds };
  }
  return out;
}

async function assertDateFree(companyId, date, exceptId) {
  const clash = await prisma.holiday.findFirst({
    where: { companyId, date: dbDate(date), ...(exceptId && { id: { not: exceptId } }) },
    select: { name: true },
  });
  if (clash) throw new HolidayError(409, `${date} is already a holiday (${clash.name}).`, "HOLIDAY_DATE_TAKEN");
}

function targetRows(holidayId, { departmentIds, userIds }) {
  return [
    ...departmentIds.map((departmentId) => ({ holidayId, departmentId })),
    ...userIds.map((userId) => ({ holidayId, userId })),
  ];
}

// ── CRUD ────────────────────────────────────────────────────────────────────

/** ?year=2026 (default: this year) or ?from=YYYY-MM-DD&to=YYYY-MM-DD */
async function list(actor, query = {}) {
  let from, to;
  if (YMD_RE.test(query.from || "") && YMD_RE.test(query.to || "")) {
    from = query.from;
    to = query.to;
  } else {
    const year = /^\d{4}$/.test(String(query.year || "")) ? Number(query.year) : moment.utc().year();
    from = `${year}-01-01`;
    to = `${year}-12-31`;
  }
  const rows = await prisma.holiday.findMany({
    where: { companyId: actor.companyId, date: { gte: dbDate(from), lte: dbDate(to) } },
    include: holidayInclude,
    orderBy: { date: "asc" },
  });
  return rows.map(shape);
}

async function getOne(actor, id) {
  return shape(await findOwn(actor, id));
}

async function create(actor, body) {
  const f = await readBody(actor, body, { partial: false });
  if (f.isHolidayLeave && !f.appliesTo.departmentIds.length && !f.appliesTo.userIds.length)
    throw new HolidayError(400, "Pick at least one department or employee for the Holiday Leave.", "HOLIDAY_LEAVE_NO_RECIPIENTS");
  await assertDateFree(actor.companyId, f.date);
  const h = await prisma.$transaction(async (tx) => {
    const created = await tx.holiday.create({
      data: {
        companyId: actor.companyId,
        name: f.name,
        date: dbDate(f.date),
        type: f.type || "regular",
        description: f.description ?? null,
        isHolidayLeave: f.isHolidayLeave,
      },
    });
    const rows = targetRows(created.id, f.appliesTo);
    if (rows.length) await tx.holidayLeaveTarget.createMany({ data: rows });
    return created;
  });
  return getOne(actor, h.id);
}

/**
 * Partial update. A change to the date, the switch or the recipients clears the saved
 * Apply result (grants), so reports never pay a list that no longer matches the setup.
 */
async function update(actor, id, body) {
  const current = await findOwn(actor, id);
  const f = await readBody(actor, body, { partial: true });

  const curDepts = current.leaveTargets.filter((t) => t.departmentId).map((t) => t.departmentId).sort();
  const curUsers = current.leaveTargets.filter((t) => t.userId).map((t) => t.userId).sort();
  const nextLeave = f.isHolidayLeave ?? current.isHolidayLeave;
  const nextTargets = f.appliesTo || { departmentIds: curDepts, userIds: curUsers };
  if (nextLeave && !nextTargets.departmentIds.length && !nextTargets.userIds.length)
    throw new HolidayError(400, "Pick at least one department or employee for the Holiday Leave.", "HOLIDAY_LEAVE_NO_RECIPIENTS");
  if (f.date && f.date !== ymd(current.date)) await assertDateFree(actor.companyId, f.date, id);

  const same = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
  const targetsChanged =
    !!f.appliesTo && (!same(f.appliesTo.departmentIds, curDepts) || !same(f.appliesTo.userIds, curUsers));
  const clearsApply =
    targetsChanged ||
    (f.date !== undefined && f.date !== ymd(current.date)) ||
    (f.isHolidayLeave !== undefined && f.isHolidayLeave !== current.isHolidayLeave);

  await prisma.$transaction(async (tx) => {
    await tx.holiday.update({
      where: { id },
      data: {
        ...(f.name !== undefined && { name: f.name }),
        ...(f.date !== undefined && { date: dbDate(f.date) }),
        ...(f.type !== undefined && { type: f.type }),
        ...(f.description !== undefined && { description: f.description }),
        ...(f.isHolidayLeave !== undefined && { isHolidayLeave: f.isHolidayLeave }),
        ...(clearsApply && { appliedAt: null, appliedById: null }),
      },
    });
    if (targetsChanged) {
      await tx.holidayLeaveTarget.deleteMany({ where: { holidayId: id } });
      const rows = targetRows(id, f.appliesTo);
      if (rows.length) await tx.holidayLeaveTarget.createMany({ data: rows });
    }
    if (clearsApply) await tx.holidayLeaveGrant.deleteMany({ where: { holidayId: id } });
  });
  return { ...(await getOne(actor, id)), applyCleared: clearsApply && current.appliedAt != null };
}

async function remove(actor, id) {
  const h = await findOwn(actor, id);
  await prisma.holiday.delete({ where: { id } }); // targets + grants cascade
  return { id, name: h.name, date: ymd(h.date), hadAppliedLeave: h.appliedAt != null };
}

// ── compute / apply ─────────────────────────────────────────────────────────

function shiftHours(shift) {
  let hrs = (shift.endTime.getTime() - shift.startTime.getTime()) / 36e5;
  if (shift.crossesMidnight || hrs < 0) hrs += 24;
  return hrs;
}
const hhmm = (t) => t.toISOString().slice(11, 16);

/**
 * Who gets the Holiday Leave and how many hours, from the saved setup. Saves nothing.
 */
async function compute(actor, id) {
  const h = await findOwn(actor, id);
  if (!h.isHolidayLeave)
    throw new HolidayError(400, "This holiday isn't marked as Holiday Leave.", "HOLIDAY_LEAVE_OFF");
  const departmentIds = h.leaveTargets.filter((t) => t.departmentId).map((t) => t.departmentId);
  const userIds = h.leaveTargets.filter((t) => t.userId).map((t) => t.userId);
  if (!departmentIds.length && !userIds.length)
    throw new HolidayError(400, "Pick at least one department or employee for the Holiday Leave.", "HOLIDAY_LEAVE_NO_RECIPIENTS");

  const company = await prisma.company.findUnique({ where: { id: actor.companyId }, select: { timeZone: true } });
  const tz = company?.timeZone || "America/Los_Angeles";
  const date = ymd(h.date);
  const dayStart = moment.tz(date, tz).startOf("day").toDate();
  const dayEnd = moment.tz(date, tz).endOf("day").toDate();

  // Recipients: active employees in a picked department, plus the picked employees
  // (their current department; there is no department history).
  const people = await prisma.user.findMany({
    where: {
      ...HUMAN_ONLY,
      companyId: actor.companyId,
      status: "active",
      OR: [
        ...(departmentIds.length ? [{ departmentId: { in: departmentIds } }] : []),
        ...(userIds.length ? [{ id: { in: userIds } }] : []),
      ],
    },
    select: {
      id: true, email: true, departmentId: true, fixedHoursEnabled: true,
      profile: { select: { firstName: true, lastName: true } },
      department: { select: { id: true, name: true, fixedHoursEnabled: true } },
    },
  });
  const ids = people.map((p) => p.id);

  const [shifts, punches, leaveDays, cutoffs, grants] = await Promise.all([
    prisma.userShift.findMany({
      where: { userId: { in: ids }, assignedDate: dbDate(date), status: { not: "cancelled" } },
      select: { userId: true, shift: { select: { shiftName: true, startTime: true, endTime: true, crossesMidnight: true } } },
    }),
    prisma.timeLog.findMany({
      where: { userId: { in: ids }, timeIn: { gte: dayStart, lte: dayEnd } },
      select: { userId: true, netWorkedHours: true, timeOut: true },
    }),
    prisma.leaveDay.findMany({
      where: { date: dbDate(date), revertedAt: null, leave: { status: "approved", userId: { in: ids } } },
      select: { hours: true, isPaid: true, leave: { select: { id: true, userId: true, leaveType: true, policyId: true } } },
    }),
    prisma.cutoffPeriod.findMany({
      where: {
        companyId: actor.companyId,
        periodStart: { lte: new Date(`${date}T23:59:59.999Z`) },
        periodEnd: { gte: dbDate(date) },
      },
      select: { id: true, departmentId: true, status: true, periodStart: true, periodEnd: true },
    }),
    prisma.holidayLeaveGrant.findMany({ where: { holidayId: id }, select: { userId: true, hours: true } }),
  ]);

  const policyIds = [...new Set(leaveDays.map((l) => l.leave.policyId || l.leave.leaveType).filter(Boolean))];
  const policies = policyIds.length
    ? await prisma.leavePolicy.findMany({ where: { id: { in: policyIds } }, select: { id: true, leaveType: true } })
    : [];
  const policyName = new Map(policies.map((p) => [p.id, p.leaveType]));

  const by = (rows, key) => {
    const m = new Map();
    for (const r of rows) {
      const k = key(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  };
  const shiftsBy = by(shifts.filter((s) => s.shift), (s) => s.userId);
  const punchesBy = by(punches, (p) => p.userId);
  const leaveBy = by(leaveDays, (l) => l.leave.userId);
  const savedBy = new Map(grants.map((g) => [g.userId, n(g.hours)]));
  const cutoffFor = (deptId) =>
    cutoffs.find((c) => c.departmentId === deptId) || cutoffs.find((c) => c.departmentId == null) || null;

  const recipients = [];
  const skipped = [];
  for (const p of people) {
    const base = { userId: p.id, name: personName(p), department: p.department ? { id: p.department.id, name: p.department.name } : null };
    const dayShifts = shiftsBy.get(p.id) || [];
    if (!dayShifts.length) {
      skipped.push({ ...base, reason: "no_roster" });
      continue;
    }
    const hours = round2(dayShifts.reduce((t, s) => t + shiftHours(s.shift), 0));
    const dayPunches = punchesBy.get(p.id) || [];
    const c = cutoffFor(p.departmentId);
    recipients.push({
      ...base,
      hours,
      shifts: dayShifts.map((s) => ({ name: s.shift.shiftName, start: hhmm(s.shift.startTime), end: hhmm(s.shift.endTime), hours: round2(shiftHours(s.shift)) })),
      fixedHours: Boolean(p.fixedHoursEnabled && p.department?.fixedHoursEnabled), // HL inside the fixed rate
      worked: dayPunches.length
        ? { punches: dayPunches.length, hours: round2(dayPunches.reduce((t, x) => t + n(x.netWorkedHours), 0)), open: dayPunches.some((x) => !x.timeOut) }
        : null,
      // flagged only: the admin decides whether to revert it
      leave: (leaveBy.get(p.id) || []).map((l) => ({
        leaveId: l.leave.id,
        type: policyName.get(l.leave.policyId || l.leave.leaveType) || l.leave.leaveType || "Leave",
        hours: round2(n(l.hours)),
        isPaid: l.isPaid,
      })),
      cutoff: c ? { id: c.id, status: c.status, start: ymd(c.periodStart), end: ymd(c.periodEnd) } : null,
      savedHours: savedBy.has(p.id) ? savedBy.get(p.id) : null, // from the last Apply
    });
  }
  recipients.sort((a, b) => a.name.localeCompare(b.name));
  skipped.sort((a, b) => a.name.localeCompare(b.name));
  const newIds = new Set(recipients.map((r) => r.userId));

  return {
    holiday: shape(h),
    date,
    recipients,
    skipped,
    removed: grants.filter((g) => !newIds.has(g.userId)).map((g) => g.userId), // saved before, not any more
    totals: {
      recipients: recipients.length,
      hours: round2(recipients.reduce((t, r) => t + r.hours, 0)),
      worked: recipients.filter((r) => r.worked).length,
      withLeave: recipients.filter((r) => r.leave.length).length,
      fixedHours: recipients.filter((r) => r.fixedHours).length,
    },
    // a processed cutoff's payroll export is final and is not rewritten
    processedCutoffs: [...new Map(recipients.filter((r) => r.cutoff?.status === "processed").map((r) => [r.cutoff.id, r.cutoff])).values()],
  };
}

/** Recomputes and saves the result, replacing any earlier Apply. */
async function apply(actor, id) {
  const result = await compute(actor, id);
  await prisma.$transaction(async (tx) => {
    await tx.holidayLeaveGrant.deleteMany({ where: { holidayId: id } });
    const rows = result.recipients
      .filter((r) => r.hours > 0)
      .map((r) => ({ holidayId: id, userId: r.userId, date: dbDate(result.date), hours: r.hours }));
    if (rows.length) await tx.holidayLeaveGrant.createMany({ data: rows });
    await tx.holiday.update({ where: { id }, data: { appliedAt: new Date(), appliedById: actor.id } });
  });
  console.log(`[BB-169] Holiday Leave applied — holiday=${id} date=${result.date} recipients=${result.recipients.length} hours=${result.totals.hours} by=${actor.id}`);
  return { ...result, holiday: await getOne(actor, id) };
}

// ── readers for other modules ───────────────────────────────────────────────

/**
 * Applied Holiday Leave in a date range.
 * @param {string} companyId
 * @param {{ userIds?: string[], from: string, to: string }} opts  YYYY-MM-DD, inclusive
 * @returns {Promise<{ userId, date, hours, holidayId, holidayName }[]>}
 */
async function grantsFor(companyId, { userIds, from, to }) {
  if (Array.isArray(userIds) && !userIds.length) return [];
  const rows = await prisma.holidayLeaveGrant.findMany({
    where: {
      date: { gte: dbDate(from), lte: dbDate(to) },
      holiday: { companyId, isHolidayLeave: true },
      ...(Array.isArray(userIds) && { userId: { in: userIds } }),
    },
    select: { userId: true, date: true, hours: true, holidayId: true, holiday: { select: { name: true } } },
  });
  return rows.map((g) => ({ userId: g.userId, date: ymd(g.date), hours: n(g.hours), holidayId: g.holidayId, holidayName: g.holiday.name }));
}

module.exports = { HolidayError, list, getOne, create, update, remove, compute, apply, grantsFor };
