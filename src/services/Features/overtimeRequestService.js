// src/services/Features/overtimeRequestService.js
//
// BB-161: OT approval mode. Company.otPreApprovalEnabled off = POST-approval (the
// existing /overtime/submit flow, unchanged); on = PRE-approval (this file).
//
// Agreed with the user 2026-12-04 (reworked the same day):
//   - Off for every company (on for Little Sprouts Learning Nest, set by the user in
//     Company Settings). Company.otPreApprovalLeadDays is no longer used (kept in the
//     schema; requests are for today only).
//   - A request = { hours, reason, approver } for TODAY (company zone), the day of the
//     employee's shift. The employee must have punched in today; the punch may be open
//     or already closed (a request after clock-out the same day is fine).
//   - Push + in-app: the chosen approver gets the request, the employee gets a
//     "request sent" confirmation with the same details (so both can check it), the
//     employee gets the decision, the approver gets a cancellation.
//   - Only APPROVED requests make OT payable. A request still pending at cutoff
//     review blocks approving that day's punch until it's decided (the approver
//     can approve it from the cutoff page).
//   - A day with no approved request is paid up to the schedule (cutoff approval
//     caps at the shift; see capToPreApproval) and gets no OT block; cutoff OT is
//     capped at the approved hours (cutoffOtService.preApprovalCap).
//   - The after-the-fact OT request (/overtime/submit) is refused while the rule is on.
//
// Scope: employees file their own; approvers = admins/superadmins (company),
// supervisors (their team, teamUserWhere), never their own request.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { teamUserWhere, TaskReportError } = require("@services/Features/dailyTaskReportService");

const DEFAULT_TZ = "America/Los_Angeles";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_HOURS = 0.25;
const MAX_HOURS = 16;
const MAX_REASON = 500;
const ACTIVE = ["pending", "approved"];
const MANAGER_ROLES = ["admin", "superadmin"];
const KIND = "pre"; // payload marker: pre-approval request (vs the post-approval Overtime row)

class OvertimeRequestError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const err = (status, message, code) => new OvertimeRequestError(status, message, code);

const num = (d) => (d == null ? 0 : parseFloat(d.toString()) || 0);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const dbDate = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const ymdOf = (d) => d.toISOString().slice(0, 10);
const personName = (u) => `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.email || "Unknown";
const PERSON = { select: { id: true, email: true, employeeId: true, profile: { select: { firstName: true, lastName: true } }, department: { select: { id: true, name: true } } } };

/** { enabled, mode, tz } for a company. enabled = pre-approval mode. */
async function otRule(companyId) {
  const c = await prisma.company.findUnique({
    where: { id: companyId },
    select: { otPreApprovalEnabled: true, timeZone: true },
  });
  const tz = c?.timeZone && moment.tz.zone(c.timeZone) ? c.timeZone : DEFAULT_TZ;
  const enabled = Boolean(c?.otPreApprovalEnabled);
  return { enabled, mode: enabled ? "pre" : "post", tz };
}

const todayOf = (rule) => moment.tz(rule.tz).format("YYYY-MM-DD");
// Kept for callers/clients: the only date a request can be for is today.
const earliestDate = (rule) => todayOf(rule);
const ruleOut = (rule) => ({ enabled: rule.enabled, mode: rule.mode, today: todayOf(rule) });

// ---- notifications (push + in-app; never block the request) ----
const hrs = (h) => `${r2(h)} hour${r2(h) === 1 ? "" : "s"}`;
const dayLabel = (ymd, rule) => (ymd === todayOf(rule) ? `today (${moment(ymd).format("MMM D")})` : moment(ymd).format("MMM D, YYYY"));

async function notify(userId, companyId, notificationCode, title, message, payload) {
  if (!userId) return;
  try {
    const { createNotification } = require("@services/notificationService");
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { departmentId: true } });
    await createNotification({ userId, companyId, departmentId: u?.departmentId || null, notificationCode, title, message, payload });
  } catch (e) {
    console.error(`[BB-161] ${notificationCode} notification failed:`, e.message);
  }
}

const payloadOf = (r) => ({ kind: KIND, overtimeRequestId: r.id, requesterId: r.userId, date: ymdOf(r.date), hours: num(r.hours), status: r.status });
const reasonLine = (r) => (r.reason ? ` Reason: ${r.reason}` : "");

/** Sum of APPROVED requested hours of a user between two calendar dates (inclusive). */
async function approvedHoursBetween(userId, fromYmd, toYmd) {
  const rows = await prisma.overtimeRequest.findMany({
    where: { userId, status: "approved", date: { gte: dbDate(fromYmd), lte: dbDate(toYmd) } },
    select: { hours: true },
  });
  return r2(rows.reduce((t, r) => t + num(r.hours), 0));
}

/** One user's day: { approvedHours, pending: [{ id, hours }] } (rule assumed on). */
async function dayStatus(userId, ymd) {
  const rows = await prisma.overtimeRequest.findMany({
    where: { userId, date: dbDate(ymd), status: { in: ACTIVE } },
    select: { id: true, hours: true, status: true },
  });
  return {
    approvedHours: r2(rows.filter((r) => r.status === "approved").reduce((t, r) => t + num(r.hours), 0)),
    pending: rows.filter((r) => r.status === "pending").map((r) => ({ id: r.id, hours: num(r.hours) })),
  };
}

const shape = (r, people = new Map()) => ({
  id: r.id,
  userId: r.userId,
  employee: people.get(r.userId) || null,
  date: ymdOf(r.date),
  hours: num(r.hours),
  reason: r.reason,
  approverId: r.approverId,
  approver: r.approverId ? people.get(r.approverId) || null : null,
  status: r.status,
  decidedById: r.decidedById,
  decidedBy: r.decidedById ? people.get(r.decidedById) || null : null,
  decidedAt: r.decidedAt,
  decisionNote: r.decisionNote,
  createdAt: r.createdAt,
});

async function peopleFor(rows) {
  const ids = [...new Set(rows.flatMap((r) => [r.userId, r.approverId, r.decidedById]).filter(Boolean))];
  if (!ids.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, ...PERSON });
  return new Map(
    users.map((u) => [u.id, { id: u.id, name: personName(u), employeeId: u.employeeId ?? null, department: u.department || null }])
  );
}

function parseRange(query, tz) {
  const parse = (v, name) => {
    if (v == null || v === "") return null;
    if (!DAY_RE.test(String(v)) || !moment(String(v), "YYYY-MM-DD", true).isValid())
      throw err(400, `${name} must be YYYY-MM-DD.`, "INVALID_QUERY");
    return String(v);
  };
  const from = parse(query.from, "from");
  const to = parse(query.to, "to");
  if (from && to && from > to) throw err(400, "from must be on or before to.", "INVALID_QUERY");
  return { from, to, tz };
}

// Same approver rule as leave requests: any admin/superadmin, a supervisor of the
// requester's department, or the requester's own supervisor. Never themself.
async function checkApprover(actor, approverId) {
  if (!approverId) return null;
  if (approverId === actor.id) throw err(400, "You can't choose yourself as the approver.", "INVALID_APPROVER");
  const me = await prisma.user.findUnique({
    where: { id: actor.id },
    select: { departmentId: true, employmentDetail: { select: { supervisorId: true } } },
  });
  const or = [{ role: { in: MANAGER_ROLES } }];
  if (me?.departmentId) or.push({ role: "supervisor", departmentId: me.departmentId });
  if (me?.employmentDetail?.supervisorId) or.push({ id: me.employmentDetail.supervisorId });
  const ok = await prisma.user.findFirst({
    where: { ...HUMAN_ONLY, id: String(approverId), companyId: actor.companyId, OR: or },
    select: { id: true },
  });
  if (!ok) throw err(400, "Invalid approver selected.", "INVALID_APPROVER");
  return ok.id;
}

/** POST /api/overtime/requests { hours, reason?, approverId, date? } — own request, today only. */
async function create(actor, body = {}) {
  const rule = await otRule(actor.companyId);
  if (!rule.enabled)
    throw err(403, "Your company uses the regular OT request (after the punch).", "OT_PREAPPROVAL_OFF");

  const today = todayOf(rule);
  const date = body.date == null || body.date === "" ? today : String(body.date);
  if (!DAY_RE.test(date) || !moment(date, "YYYY-MM-DD", true).isValid())
    throw err(400, "date must be YYYY-MM-DD.", "INVALID_ANSWER");
  if (date !== today)
    throw Object.assign(
      err(400, `OT can only be requested for today's shift (${moment(today).format("MMM D, YYYY")}).`, "OT_REQUEST_TODAY_ONLY"),
      { extra: { today } }
    );

  // The employee must have punched in today (open punch, or closed earlier today).
  const punch = await prisma.timeLog.findFirst({
    where: {
      userId: actor.id,
      timeIn: { gte: moment.tz(today, rule.tz).startOf("day").toDate(), lte: moment.tz(today, rule.tz).endOf("day").toDate() },
    },
    orderBy: { timeIn: "desc" },
    select: { id: true, timeOut: true },
  });
  if (!punch)
    throw err(400, "Clock in first: OT can be requested during or after today's shift.", "OT_REQUEST_NEEDS_PUNCH");

  const hours = Number(body.hours);
  if (!Number.isFinite(hours) || hours < MIN_HOURS || hours > MAX_HOURS)
    throw err(400, `hours must be between ${MIN_HOURS} and ${MAX_HOURS}.`, "INVALID_ANSWER");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length > MAX_REASON) throw err(400, `The reason can be at most ${MAX_REASON} characters.`, "INVALID_ANSWER");
  if (!body.approverId) throw err(400, "Choose who should approve this request.", "APPROVER_REQUIRED");
  const approverId = await checkApprover(actor, body.approverId);

  const existing = await prisma.overtimeRequest.findFirst({
    where: { userId: actor.id, date: dbDate(date), status: { in: ACTIVE } },
    select: { id: true, status: true },
  });
  if (existing)
    throw err(409, `You already have a ${existing.status} OT request for that day. Cancel it first to change it.`, "OT_REQUEST_EXISTS");

  const row = await prisma.overtimeRequest.create({
    data: {
      companyId: actor.companyId,
      userId: actor.id,
      date: dbDate(date),
      hours: r2(Math.round(hours * 4) / 4), // quarter hours
      reason: reason || null,
      approverId,
    },
  });
  const people = await peopleFor([row]);
  const out = shape(row, people);

  // Both sides get the same details so they can check the request is right.
  const who = out.employee?.name || "An employee";
  const approverName = out.approver?.name || "your approver";
  const what = `${hrs(row.hours)} of overtime for ${dayLabel(date, rule)}`;
  await Promise.all([
    notify(approverId, actor.companyId, "OVERTIME_REQUEST_SUBMITTED", "OT approval requested",
      `${who} is asking for ${what}.${reasonLine(row)}`, payloadOf(row)),
    notify(actor.id, actor.companyId, "OVERTIME_REQUEST_SENT", "OT request sent",
      `Your request for ${what} was sent to ${approverName}.${reasonLine(row)}`, payloadOf(row)),
  ]);
  return out;
}

/** GET /api/overtime/requests/my?from&to&status */
async function listMine(actor, query = {}) {
  const rule = await otRule(actor.companyId);
  const { from, to } = parseRange(query, rule.tz);
  const rows = await prisma.overtimeRequest.findMany({
    where: {
      userId: actor.id,
      ...(query.status && { status: String(query.status) }),
      ...((from || to) && { date: { ...(from && { gte: dbDate(from) }), ...(to && { lte: dbDate(to) }) } }),
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 500,
  });
  const people = await peopleFor(rows);
  return {
    rule: { ...ruleOut(rule), earliestDate: rule.enabled ? earliestDate(rule) : null },
    requests: rows.map((r) => shape(r, people)),
  };
}

/** PUT /api/overtime/requests/:id/cancel — own request while still PENDING. */
async function cancel(actor, id) {
  const row = await prisma.overtimeRequest.findFirst({ where: { id: String(id), companyId: actor.companyId } });
  if (!row) throw err(404, "OT request not found.", "NOT_FOUND");
  if (row.userId !== actor.id) throw err(403, "You can only cancel your own OT request.", "FORBIDDEN");
  if (row.status === "approved")
    throw err(400, "This request is already approved; ask your approver to change it.", "OT_REQUEST_LOCKED");
  if (row.status !== "pending") throw err(400, `This request is already ${row.status}.`, "OT_REQUEST_CLOSED");
  const updated = await prisma.overtimeRequest.update({
    where: { id: row.id },
    data: { status: "cancelled", decidedById: actor.id, decidedAt: new Date() },
  });
  await recomputeDay(updated);
  const people = await peopleFor([updated]);
  const out = shape(updated, people);
  const rule = await otRule(actor.companyId);
  await notify(updated.approverId, actor.companyId, "OVERTIME_REQUEST_CANCELLED", "OT request cancelled",
    `${out.employee?.name || "An employee"} cancelled the request for ${hrs(updated.hours)} of overtime for ${dayLabel(ymdOf(updated.date), rule)}.`,
    payloadOf(updated));
  return out;
}

async function approverScope(actor) {
  try {
    return await teamUserWhere(actor);
  } catch (e) {
    if (e instanceof TaskReportError) throw err(403, "Only supervisors and admins can review OT requests.", "FORBIDDEN");
    throw e;
  }
}

/** GET /api/overtime/requests?status&from&to&userId&departmentId — approver list. */
async function listForApprover(actor, query = {}) {
  const rule = await otRule(actor.companyId);
  const { from, to } = parseRange(query, rule.tz);
  const userWhere = await approverScope(actor);
  const users = await prisma.user.findMany({
    where: {
      ...HUMAN_ONLY,
      ...userWhere,
      ...(query.userId && { id: String(query.userId) }),
      ...(query.departmentId && { departmentId: String(query.departmentId) }),
    },
    select: { id: true },
  });
  const rows = await prisma.overtimeRequest.findMany({
    where: {
      companyId: actor.companyId,
      userId: { in: users.map((u) => u.id) },
      ...(query.status && { status: String(query.status) }),
      ...((from || to) && { date: { ...(from && { gte: dbDate(from) }), ...(to && { lte: dbDate(to) }) } }),
    },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    take: 1000,
  });
  const people = await peopleFor(rows);
  return {
    rule: ruleOut(rule),
    requests: rows.map((r) => shape(r, people)),
    counts: {
      pending: rows.filter((r) => r.status === "pending").length,
      approved: rows.filter((r) => r.status === "approved").length,
    },
  };
}

/** PUT /api/overtime/requests/:id/approve | reject { note?, hours? } */
async function decide(actor, id, action, body = {}) {
  const row = await prisma.overtimeRequest.findFirst({ where: { id: String(id), companyId: actor.companyId } });
  if (!row) throw err(404, "OT request not found.", "NOT_FOUND");
  if (row.userId === actor.id) throw err(403, "You can't decide your own OT request.", "FORBIDDEN");
  const userWhere = await approverScope(actor);
  const inScope = await prisma.user.findFirst({ where: { ...HUMAN_ONLY, ...userWhere, id: row.userId }, select: { id: true } });
  if (!inScope) throw err(403, "This employee isn't in your team.", "FORBIDDEN");
  if (row.status !== "pending") throw err(400, `This request is already ${row.status}.`, "OT_REQUEST_CLOSED");

  const note = typeof body.note === "string" ? body.note.trim().slice(0, MAX_REASON) : "";
  const data = {
    status: action === "approve" ? "approved" : "rejected",
    decidedById: actor.id,
    decidedAt: new Date(),
    decisionNote: note || null,
  };
  // The approver may approve fewer hours than asked.
  if (action === "approve" && body.hours != null) {
    const h = Number(body.hours);
    if (!Number.isFinite(h) || h < MIN_HOURS || h > num(row.hours))
      throw err(400, `Approved hours must be between ${MIN_HOURS} and the ${num(row.hours)} requested.`, "INVALID_ANSWER");
    data.hours = r2(Math.round(h * 4) / 4);
  }
  const updated = await prisma.overtimeRequest.update({ where: { id: row.id }, data });
  await recomputeDay(updated);
  const people = await peopleFor([updated]);
  const out = shape(updated, people);

  const rule = await otRule(actor.companyId);
  const by = out.decidedBy?.name || "Your approver";
  const day = dayLabel(ymdOf(updated.date), rule);
  const lowered = action === "approve" && num(updated.hours) < num(row.hours);
  const noteLine = out.decisionNote ? ` Note: ${out.decisionNote}` : "";
  if (action === "approve")
    await notify(updated.userId, actor.companyId, "OVERTIME_REQUEST_APPROVED", "OT request approved",
      `${by} approved ${hrs(updated.hours)}${lowered ? ` of the ${hrs(row.hours)} you asked for` : " of overtime"} for ${day}.${noteLine}`,
      payloadOf(updated));
  else
    await notify(updated.userId, actor.companyId, "OVERTIME_REQUEST_REJECTED", "OT request not approved",
      `${by} didn't approve your request for ${hrs(row.hours)} of overtime for ${day}.${noteLine}`,
      payloadOf(updated));
  return out;
}

// Cutoff OT follows the decision: recompute the OT block(s) for that day's punches.
async function recomputeDay(req) {
  try {
    const rule = await otRule(req.companyId);
    const ymd = ymdOf(req.date);
    const start = moment.tz(ymd, rule.tz).startOf("day").toDate();
    const end = moment.tz(ymd, rule.tz).endOf("day").toDate();
    const approvals = await prisma.timeLogApproval.findMany({
      where: { timeLog: { userId: req.userId, timeIn: { gte: start, lte: end } } },
      select: { timeLogId: true, cutoffPeriodId: true },
    });
    const { recomputeOtForTimeLog } = require("@services/Cutoff/cutoffOtService");
    const seen = new Set();
    for (const a of approvals) {
      const k = `${a.timeLogId}|${a.cutoffPeriodId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      await recomputeOtForTimeLog(a.timeLogId, a.cutoffPeriodId, req.companyId);
    }
  } catch (e) {
    console.error("[BB-161] OT recompute after request change failed:", e.message);
  }
}

/**
 * Cutoff approval (DayCare REGULAR): with the rule on, the paid window is the
 * schedule plus the approved OT hours of that day; nothing more. A pending request
 * blocks the approval until it's decided. Returns the (possibly capped) times.
 *
 * @param {{ companyId, userId, timeIn: Date, finalClockIn: Date, finalClockOut: Date|null, pick: object|null }} p
 * @returns {Promise<{ finalClockIn, finalClockOut, capped: boolean, approvedOtHours: number|null }>}
 */
async function capToPreApproval({ companyId, userId, timeIn, finalClockIn, finalClockOut, pick }) {
  const rule = await otRule(companyId);
  if (!rule.enabled || !pick || !finalClockOut) return { finalClockIn, finalClockOut, capped: false, approvedOtHours: null };

  const ymd = moment(timeIn).tz(rule.tz).format("YYYY-MM-DD");
  const day = await dayStatus(userId, ymd);
  if (day.pending.length)
    throw err(
      409,
      "This day has an OT request still pending. Approve or reject it first, then approve the punch.",
      "OT_REQUEST_PENDING"
    );

  const start = new Date(pick.scheduledStart);
  const end = new Date(pick.scheduledEnd.getTime() + day.approvedHours * 3600000);
  let inAt = finalClockIn;
  let outAt = finalClockOut;
  if (inAt < start) inAt = start; // early clock-in isn't paid without OT
  if (outAt > end) outAt = end;
  if (outAt < inAt) outAt = inAt;
  return {
    finalClockIn: inAt,
    finalClockOut: outAt,
    capped: inAt.getTime() !== finalClockIn.getTime() || outAt.getTime() !== finalClockOut.getTime(),
    approvedOtHours: day.approvedHours,
  };
}

/** For the cutoff approvals page: rule + every request of the period's employees. */
async function requestsForPeriod(companyId, fromYmd, toYmd) {
  const rule = await otRule(companyId);
  if (!rule.enabled) return { otPreApproval: { enabled: false, mode: rule.mode }, otRequests: [] };
  const rows = await prisma.overtimeRequest.findMany({
    where: { companyId, date: { gte: dbDate(fromYmd), lte: dbDate(toYmd) }, status: { in: ACTIVE } },
    orderBy: [{ date: "asc" }],
  });
  const people = await peopleFor(rows);
  return { otPreApproval: { enabled: true, mode: rule.mode }, otRequests: rows.map((r) => shape(r, people)) };
}

module.exports = {
  OvertimeRequestError,
  otRule,
  earliestDate,
  approvedHoursBetween,
  dayStatus,
  create,
  listMine,
  cancel,
  listForApprover,
  decide,
  capToPreApproval,
  requestsForPeriod,
};
