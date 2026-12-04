// src/services/Features/taskReportFormExportService.js
//
// BB-156: all questionnaire answers in one spreadsheet, like the Responses tab of
// Google Forms. The Excel opens as-is in Google Sheets (upload / File → Import).
//
//   - One "Responses" sheet per form: one row per answered punch, fixed columns
//     (date, employee, department, shift, punch, status) then one column per question.
//   - A form edited over time: every question that was ever answered keeps its own
//     column (matched by question id, labelled from the newest version), so older
//     answers are never lost. Values are read with the question as it was answered
//     (the response's frozen snapshot).
//   - A "Summary" sheet: counts per option for choice / yes-no questions,
//     average / min / max for number questions (like the Summary tab of Google Forms).
//
// Same people and statuses as the Employee Report list (listTeamRows): submitted +
// incomplete (a draft past its answer window), never open drafts. Admins: whole
// company. Supervisors: department + direct reports. Employees: 403.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { resolveRequester } = require("@services/Reports/reportRequester");
const { teamUserWhere, TaskReportError } = require("@services/Features/dailyTaskReportService");
const { TaskReportFormResponseError } = require("@services/Features/taskReportFormResponseService");

const DEFAULT_TZ = "America/Los_Angeles";
const MAX_RANGE_DAYS = 366;
const STATUSES = ["all", "submitted", "incomplete"];
const CHOICE_TYPES = ["single_choice", "checkboxes", "dropdown"];

const err = (status, message, code) => new TaskReportFormResponseError(status, message, code);
const zoneOf = (tz) => (tz && moment.tz.zone(tz) ? tz : DEFAULT_TZ);
const ymdOf = (date) => moment.utc(date).format("YYYY-MM-DD"); // @db.Date → "YYYY-MM-DD"
const dbDate = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const personName = (u) => `${u?.profile?.firstName || ""} ${u?.profile?.lastName || ""}`.trim() || u?.email || "Unknown";
const fileSafe = (s) => String(s || "").replace(/[^a-z0-9-]+/gi, "_").replace(/^_+|_+$/g, "");
const isEmpty = (v) =>
  v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);

function parseRange(query, tz) {
  const parse = (v) => {
    const m = moment.tz(String(v || ""), "YYYY-MM-DD", true, tz);
    if (!m.isValid()) throw err(400, "Dates must be YYYY-MM-DD.", "INVALID_QUERY");
    return m.format("YYYY-MM-DD");
  };
  const to = query.to ? parse(query.to) : moment.tz(tz).format("YYYY-MM-DD");
  const from = query.from ? parse(query.from) : moment.tz(to, tz).subtract(30, "days").format("YYYY-MM-DD");
  if (from > to) throw err(400, "from must be on or before to.", "INVALID_QUERY");
  if (moment(to).diff(moment(from), "days") > MAX_RANGE_DAYS)
    throw err(400, `The range can be at most ${MAX_RANGE_DAYS} days.`, "INVALID_QUERY");
  return { from, to };
}

/** One answer as a spreadsheet value, read with the question as it was answered. */
function cellValue(q, v, tz = "America/Los_Angeles") {
  if (isEmpty(v)) return null;
  switch (q?.type) {
    case "signature": {
      // BB-158: the image isn't in the file; say a signature is included, by whom and when.
      if (typeof v !== "object") return String(v);
      const who = v.signerType === "representative"
        ? `${v.name || "Representative"} (representative${v.relationship ? `, ${v.relationship}` : ""})`
        : `${v.name || "Patient"} (patient)`;
      const when = v.signedAt ? moment(v.signedAt).tz(tz).format("MM-DD-YYYY h:mm A z") : null;
      return `Signature included: ${who}${when ? `, signed ${when}` : ""}`;
    }
    case "checkboxes":
      return Array.isArray(v) ? v.join(", ") : String(v);
    case "yes_no":
      return v === true ? "Yes" : v === false ? "No" : String(v);
    case "number": {
      const n = Number(v);
      return Number.isFinite(n) ? n : String(v);
    }
    case "time": {
      const m = moment(String(v), "HH:mm", true);
      return m.isValid() ? m.format("h:mm A") : String(v);
    }
    default:
      return typeof v === "string" ? v : String(v);
  }
}

/**
 * Every question ever answered on this form, newest version first:
 * the newest snapshot's order, then questions only older snapshots had.
 * rows are newest first.
 */
function questionColumns(rows) {
  const byId = new Map();
  for (const r of rows) {
    const qs = Array.isArray(r.form?.questions) ? r.form.questions : [];
    for (const q of qs) if (q?.id && !byId.has(q.id)) byId.set(q.id, q);
  }
  return [...byId.values()];
}

function summaryFor(questions, rows) {
  const lines = [];
  for (const q of questions) {
    // only responses whose own snapshot asked this question
    const asked = rows.filter((r) => (r.form?.questions || []).some((x) => x.id === q.id));
    const answers = asked.map((r) => r.answers?.[q.id]).filter((v) => !isEmpty(v));
    if (CHOICE_TYPES.includes(q.type) || q.type === "yes_no") {
      const options = q.type === "yes_no" ? ["Yes", "No"] : Array.isArray(q.options) ? [...q.options] : [];
      const counts = new Map(options.map((o) => [o, 0]));
      for (const v of answers) {
        const picked = q.type === "yes_no" ? [v === true ? "Yes" : "No"] : Array.isArray(v) ? v : [v];
        for (const p of picked) counts.set(String(p), (counts.get(String(p)) || 0) + 1);
      }
      for (const [option, count] of counts) {
        lines.push({ question: q.label, answer: option, count, share: answers.length ? count / answers.length : null, answered: answers.length });
      }
    } else if (q.type === "number") {
      const nums = answers.map(Number).filter(Number.isFinite);
      if (!nums.length) {
        lines.push({ question: q.label, answer: "No answers", count: 0, share: null, answered: 0 });
        continue;
      }
      const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
      lines.push({ question: q.label, answer: "Average", count: nums.length, value: Math.round(avg * 100) / 100, answered: nums.length });
      lines.push({ question: q.label, answer: "Lowest", count: nums.length, value: Math.min(...nums), answered: nums.length });
      lines.push({ question: q.label, answer: "Highest", count: nums.length, value: Math.max(...nums), answered: nums.length });
    }
  }
  return lines;
}

/**
 * GET /api/task-report-forms/responses/export
 *   ?from&to (YYYY-MM-DD, punch date, ≤ 366 days; default last 30)
 *   &formId &departmentId &userId &status=all|submitted|incomplete
 */
async function buildResponsesExport(actor, query = {}) {
  const company = await prisma.company.findUnique({
    where: { id: actor.companyId },
    select: { id: true, name: true, timeZone: true },
  });
  if (!company) throw err(404, "Company not found.");
  const tz = zoneOf(company.timeZone);
  const { from, to } = parseRange(query, tz);
  const status = String(query.status || "all");
  if (!STATUSES.includes(status)) throw err(400, `status must be one of ${STATUSES.join(", ")}.`, "INVALID_QUERY");

  let userWhere;
  try {
    userWhere = await teamUserWhere(actor);
  } catch (e) {
    if (!(e instanceof TaskReportError)) throw e;
    throw err(403, "Only supervisors and admins can export questionnaire answers.", "FORBIDDEN");
  }

  const now = new Date();
  const statusWhere =
    status === "submitted" ? [{ status: "submitted" }]
    : status === "incomplete" ? [{ status: "draft", closesAt: { lt: now } }]
    : [{ status: "submitted" }, { status: "draft", closesAt: { lt: now } }];

  const [responses, me] = await Promise.all([
    prisma.taskReportFormResponse.findMany({
      where: {
        companyId: actor.companyId,
        punchDate: { gte: dbDate(from), lte: dbDate(to) },
        OR: statusWhere,
        ...(query.formId && { formId: String(query.formId) }),
        ...(query.userId && { userId: String(query.userId) }),
        user: { ...HUMAN_ONLY, ...userWhere, ...(query.departmentId && { departmentId: String(query.departmentId) }) },
      },
      include: {
        timeLog: { select: { timeIn: true, timeOut: true } },
        user: {
          select: {
            id: true, email: true, employeeId: true,
            profile: { select: { firstName: true, lastName: true } },
            department: { select: { name: true } },
          },
        },
      },
      orderBy: [{ punchDate: "desc" }, { createdAt: "desc" }],
    }),
    prisma.user.findUnique({
      where: { id: actor.id },
      select: { email: true, isSystemAgent: true, profile: { select: { firstName: true, lastName: true } } },
    }),
  ]);

  const local = (d) => (d ? moment(d).tz(tz).format("YYYY-MM-DD HH:mm") : null);
  const rows = responses.map((r) => {
    const questions = Array.isArray(r.form?.questions) ? r.form.questions : [];
    const isSubmitted = r.status === "submitted";
    return {
      id: r.id,
      formId: r.formId,
      formName: r.form?.name || "Questionnaire",
      form: r.form || {},
      answers: r.answers && typeof r.answers === "object" ? r.answers : {},
      punchDate: ymdOf(r.punchDate),
      employeeName: personName(r.user),
      employeeId: r.user.employeeId ?? null,
      email: r.user.email ?? null,
      department: r.user.department?.name ?? null,
      shiftName: r.shiftName ?? null,
      clockIn: local(r.timeLog?.timeIn),
      clockOut: local(r.timeLog?.timeOut),
      status: isSubmitted ? "submitted" : "incomplete",
      statusLabel: isSubmitted ? "Submitted" : "Incomplete",
      submittedAt: local(r.submittedAt),
      answered: questions.filter((q) => !isEmpty(r.answers?.[q.id])).length,
      questionCount: questions.length,
    };
  });

  // One group per form, the form with the most recent answer first.
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.formId)) groups.set(row.formId, []);
    groups.get(row.formId).push(row);
  }
  const forms = [...groups.entries()].map(([formId, list]) => {
    const questions = questionColumns(list);
    return { formId, name: list[0].formName, rows: list, questions, summary: summaryFor(questions, list) };
  });

  const fmt = (ymd) => moment(ymd, "YYYY-MM-DD").format("MMM D, YYYY");
  return {
    company: { name: company.name, timeZone: tz },
    requester: await resolveRequester(actor, me),
    generatedAt: moment().tz(tz),
    filters: {
      from, to, status,
      rangeLabel: from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`,
      statusLabel: status === "all" ? "Submitted + incomplete" : status === "submitted" ? "Submitted only" : "Incomplete only",
    },
    scopeLabel: ["admin", "superadmin"].includes(actor.role) ? "Whole company" : "My team",
    totals: {
      responses: rows.length,
      submitted: rows.filter((r) => r.status === "submitted").length,
      incomplete: rows.filter((r) => r.status === "incomplete").length,
      employees: new Set(responses.map((r) => r.userId)).size,
      forms: forms.length,
    },
    forms,
  };
}

function exportFileName(report) {
  const { from, to } = report.filters;
  const company = fileSafe(report.company.name) || "Company";
  return `BizBuddy_Questionnaire_Responses_${company}_${from}_to_${to}.xlsx`;
}

module.exports = { buildResponsesExport, exportFileName, cellValue };
