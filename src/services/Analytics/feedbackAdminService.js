// src/services/Analytics/feedbackAdminService.js
//
// BB-112 (user, 2026-12-14): the in-app "Send Feedback" reports, seen and worked
// from System Admin, plus a short email to the team for every new report.
//
//   listFeedback(query)              GET   /api/system-admin/feedback
//   getFeedback(id)                  GET   /api/system-admin/feedback/:id
//   setFeedbackStatus(id, status)    PATCH /api/system-admin/feedback/:id
//   notifyTeam(feedback)             called by POST /api/feedback (never throws)
//
// "Complete and accurate" (user): the detail shows every stored field, and who
// sent it is read from the database, never from what the browser said
// (submittedBy in the request body is ignored here). For B. Buddy reports the
// support staff member comes from the request log (agentId of that POST), and
// each value says where it came from when it isn't the Feedback row itself.
//
// The email carries no description (it can hold employee or patient names, and
// the BAAs are still open): number, category, title, company, sender, page and a
// link to System Admin, where the full report is read.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { sendMail } = require("@utils/mailer");
const { renderEmail, webUrl } = require("@emails/renderEmail");
const { screenshotView } = require("@services/Features/feedbackScreenshotService");
const { recipientsFor } = require("@services/Analytics/notificationRecipientService");

const CATEGORIES = { bug: "Bug Report", suggestion: "Suggestion", question: "Question", other: "Other" };
const STATUSES = ["open", "in_progress", "resolved"];
const STATUS_LABELS = { open: "Open", in_progress: "In progress", resolved: "Resolved" };
const TEAM_ZONE = "America/Los_Angeles";
const EMAILS_PER_USER_PER_HOUR = 10; // more than this: stored, not emailed
const REQUEST_MATCH_MS = 2 * 60 * 1000;

class FeedbackAdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
const fullName = (p) => (p ? `${p.firstName || ""} ${p.lastName || ""}`.trim() : "") || null;

/** The web page the report was sent from, as a full address (page is stored as a path). */
function pageUrl(page) {
  if (!page) return null;
  if (/^https?:\/\//i.test(page)) return page;
  return `${webUrl()}${page.startsWith("/") ? "" : "/"}${page}`;
}

/** System Admin page of one report (client route, see docs/client-update-BB-112-feedback.md). */
const adminLink = (id) => `${webUrl()}/system-admin/feedback/${id}`;

const USER_SELECT = {
  id: true, email: true, username: true, role: true, status: true, isSystemAgent: true, companyId: true,
  profile: { select: { firstName: true, lastName: true } },
  department: { select: { id: true, name: true } },
};

function shapeSubmitter(user, agent) {
  if (!user) return { userId: null, accountRemoved: true, name: null, email: null };
  const isBBuddy = !!user.isSystemAgent;
  return {
    userId:        user.id,
    accountRemoved: false,
    name:          isBBuddy ? "B. Buddy" : (fullName(user.profile) || user.username),
    email:         user.email,
    username:      user.username,
    role:          user.role,             // current role (not stored at submit time)
    accountStatus: user.status,           // current
    department:    user.department ? { id: user.department.id, name: user.department.name } : null,
    isBBuddy,
    // B. Buddy only: the support staff member behind the shared login (request log).
    supportAgent:  isBBuddy ? (agent || null) : undefined,
  };
}

// ── List ────────────────────────────────────────────────────────────────────

function parseFilters(q) {
  const where = {};
  if (q.from || q.to) {
    const from = q.from ? moment.tz(String(q.from), "YYYY-MM-DD", true, TEAM_ZONE) : null;
    const to   = q.to   ? moment.tz(String(q.to),   "YYYY-MM-DD", true, TEAM_ZONE) : null;
    if ((from && !from.isValid()) || (to && !to.isValid())) {
      throw new FeedbackAdminError(400, "from and to must be dates (YYYY-MM-DD).");
    }
    if (from && to && from.isAfter(to)) throw new FeedbackAdminError(400, "from must be on or before to.");
    where.createdAt = {
      ...(from && { gte: from.clone().startOf("day").toDate() }),
      ...(to   && { lte: to.clone().endOf("day").toDate() }),
    };
  }
  if (q.companyId) where.companyId = String(q.companyId);
  if (q.category) {
    if (!CATEGORIES[q.category]) throw new FeedbackAdminError(400, `category must be one of: ${Object.keys(CATEGORIES).join(", ")}.`);
    where.category = q.category;
  }
  if (q.status) {
    if (!STATUSES.includes(q.status)) throw new FeedbackAdminError(400, `status must be one of: ${STATUSES.join(", ")}.`);
    where.status = q.status;
  }
  const s = String(q.q || "").trim().slice(0, 100);
  if (s) {
    const n = /^#?\d+$/.test(s) ? parseInt(s.replace("#", ""), 10) : null;
    where.OR = [
      { title:       { contains: s, mode: "insensitive" } },
      { description: { contains: s, mode: "insensitive" } },
      { page:        { contains: s, mode: "insensitive" } },
      ...(n != null && n <= 2147483647 ? [{ logNumber: n }] : []),
    ];
  }
  return where;
}

/** filters: from, to (LA dates, on received time), companyId, category, status, q (text or #number); page, pageSize. */
async function listFeedback(query = {}) {
  const where = parseFilters(query);
  const pageSize = Math.min(Math.max(parseInt(query.pageSize, 10) || 50, 1), 100);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);

  const [rows, total, byStatus, byCategory] = await Promise.all([
    prisma.feedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        company: { select: { id: true, name: true } },
        user:    { select: USER_SELECT },
      },
    }),
    prisma.feedback.count({ where }),
    prisma.feedback.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.feedback.groupBy({ by: ["category"], where, _count: { _all: true } }),
  ]);

  const count = (groups, key, keys) =>
    Object.fromEntries(keys.map((k) => [k, groups.find((g) => g[key] === k)?._count._all ?? 0]));

  return {
    items: rows.map((f) => ({
      id:            f.id,
      logNumber:     f.logNumber,
      category:      f.category,
      categoryLabel: CATEGORIES[f.category] || f.category,
      title:         f.title,
      descriptionPreview: f.description.length > 160 ? `${f.description.slice(0, 157)}…` : f.description,
      status:        f.status,
      statusLabel:   STATUS_LABELS[f.status] || f.status,
      page:          f.page,
      hasScreenshot: !!f.screenshotKey,
      company:       f.company ? { id: f.company.id, name: f.company.name } : null,
      submitter:     (() => {
        const s = shapeSubmitter(f.user, null);
        return { userId: s.userId, name: s.name, email: s.email, role: s.role ?? null, isBBuddy: !!s.isBBuddy, accountRemoved: s.accountRemoved };
      })(),
      receivedAt:    iso(f.createdAt),
    })),
    total,
    page,
    pageSize,
    summary: {
      byStatus:   count(byStatus, "status", STATUSES),
      byCategory: count(byCategory, "category", Object.keys(CATEGORIES)),
    },
  };
}

// ── Detail ──────────────────────────────────────────────────────────────────

/** The POST /api/feedback request that created the report (IP, B. Buddy staff member). */
async function findSubmitRequest(f) {
  if (!f.userId) return null;
  try {
    const at = f.createdAt.getTime();
    const rows = await prisma.requestLog.findMany({
      where: {
        userId:    f.userId,
        method:    "POST",
        url:       { startsWith: "/api/feedback" },
        createdAt: { gte: new Date(at - REQUEST_MATCH_MS), lte: new Date(at + REQUEST_MATCH_MS) },
      },
      select: { id: true, createdAt: true, statusCode: true, ipAddress: true, userAgent: true, isSystemAgent: true, agentId: true },
      take: 10,
    });
    if (!rows.length) return null;
    // Closest in time; the request log row is written when the response finishes.
    rows.sort((a, b) => Math.abs(a.createdAt.getTime() - at) - Math.abs(b.createdAt.getTime() - at));
    const r = rows[0];
    return { ...r, ambiguous: rows.filter((x) => x.statusCode < 300).length > 1 };
  } catch (err) {
    console.error("[feedback-admin] request log lookup failed:", err.message);
    return null;
  }
}

async function getFeedback(id) {
  const f = await prisma.feedback.findUnique({
    where: { id: String(id) },
    include: {
      company: { select: { id: true, name: true, isActive: true, timeZone: true } },
      user:    { select: USER_SELECT },
    },
  });
  if (!f) throw new FeedbackAdminError(404, "Feedback not found.");

  const request = await findSubmitRequest(f);
  let agent = null;
  if (request?.isSystemAgent && request.agentId) {
    const a = await prisma.supportAgent.findUnique({
      where: { id: request.agentId },
      select: { id: true, code: true, name: true },
    }).catch(() => null);
    agent = a ? { ...a, source: "request log" } : { id: request.agentId, code: null, name: null, source: "request log" };
  }

  const companyZone = f.company?.timeZone && moment.tz.zone(f.company.timeZone) ? f.company.timeZone : TEAM_ZONE;
  const fmt = (d, zone) => (d ? moment(d).tz(zone).format("ddd, MMM D, YYYY · h:mm:ss A z") : null);
  const skewSeconds = f.submittedAt ? Math.round((f.createdAt.getTime() - f.submittedAt.getTime()) / 1000) : null;

  const emails = await prisma.emailNotificationLog.findMany({
    where: { emailType: "FEEDBACK_RECEIVED", metadata: { path: ["feedbackId"], equals: f.id } },
    select: { id: true, sentAt: true, status: true, recipientEmail: true },
    orderBy: { sentAt: "asc" },
  }).catch(() => []);

  return {
    id:            f.id,
    logNumber:     f.logNumber,
    category:      f.category,
    categoryLabel: CATEGORIES[f.category] || f.category,
    status:        f.status,
    statusLabel:   STATUS_LABELS[f.status] || f.status,
    title:         f.title,
    description:   f.description,            // full text, line breaks kept
    page: {
      path: f.page,
      url:  pageUrl(f.page),
    },
    company: f.company
      ? { id: f.company.id, name: f.company.name, isActive: f.company.isActive, timeZone: companyZone }
      : null,
    submitter: shapeSubmitter(f.user, agent),
    times: {
      receivedAt:          iso(f.createdAt),   // server clock: the reliable one
      receivedAtCompany:   fmt(f.createdAt, companyZone),
      receivedAtTeam:      fmt(f.createdAt, TEAM_ZONE),
      submittedAtBrowser:  iso(f.submittedAt), // the sender's device clock, may be off
      browserClockOffBySeconds: skewSeconds,
      lastChangedAt:       iso(f.updatedAt),   // last status change (nothing else edits a report)
    },
    // Opt-in image; 5-minute link, deleted with the bucket's 90-day rule.
    screenshot: await screenshotView(f),
    device: {
      browser:          f.browser,
      os:               f.os,
      device:           f.device,
      screenResolution: f.screenResolution,
      userAgent:        f.userAgent,
    },
    request: request
      ? {
          matched:    true,
          ambiguous:  request.ambiguous,     // two reports by the same person within 2 min
          at:         iso(request.createdAt),
          statusCode: request.statusCode,
          ipAddress:  request.ipAddress,
          viaBBuddy:  request.isSystemAgent,
        }
      : { matched: false },
    notifications: {
      emails: emails.map((e) => ({ id: e.id, sentAt: iso(e.sentAt), status: e.status, to: e.recipientEmail })),
      webhookConfigured: !!process.env.FEEDBACK_WEBHOOK_URL,
    },
  };
}

// ── Status ──────────────────────────────────────────────────────────────────

async function setFeedbackStatus(id, status) {
  if (!STATUSES.includes(status)) {
    throw new FeedbackAdminError(400, `status must be one of: ${STATUSES.join(", ")}.`);
  }
  const existing = await prisma.feedback.findUnique({ where: { id: String(id) }, select: { id: true, status: true } });
  if (!existing) throw new FeedbackAdminError(404, "Feedback not found.");
  if (existing.status !== status) {
    await prisma.feedback.update({ where: { id: existing.id }, data: { status } });
  }
  return getFeedback(existing.id);
}

// ── Team email ──────────────────────────────────────────────────────────────

// BB-112: recipients come from the Feedback page's email field (System Admin),
// else FEEDBACK_EMAIL_TO / CONTACT_FORM_TO (notificationRecipientService).
const recentByUser = new Map(); // userId → [timestamps] (in memory, resets on restart)
function underLimit(userId) {
  if (!userId) return true;
  const now = Date.now();
  const recent = (recentByUser.get(userId) || []).filter((t) => now - t < 3600000);
  if (recent.length >= EMAILS_PER_USER_PER_HOUR) {
    recentByUser.set(userId, recent);
    return false;
  }
  recent.push(now);
  recentByUser.set(userId, recent);
  return true;
}

/**
 * Renders and sends the team email for one report. Used by notifyTeam and by
 * the System Admin test send (BB-140 catalog), which passes its own `to`.
 * @param {{ id, logNumber, category, title, page, createdAt }} f
 * @param {{ companyName, senderName, senderRole, viaBBuddy, hasScreenshot }} who
 */
async function sendFeedbackEmail(f, who, { to } = {}) {
  const list = to && to.length ? to : (await recipientsFor("FEEDBACK_RECEIVED")).emails;
  if (!list.length) throw new Error("No recipient for Feedback received (Email Notifications list and FEEDBACK_EMAIL_TO / CONTACT_FORM_TO empty).");
  const { subject, html, text } = renderEmail("feedback-received", {
    log_number:     f.logNumber,
    category_label: CATEGORIES[f.category] || f.category,
    title:          f.title,
    company:        who.companyName || "Unknown company",
    sender:         who.senderName || "Unknown",
    sender_role:    who.senderRole || "",
    via_bbuddy:     !!who.viaBBuddy,
    page:           f.page || "",
    has_screenshot: !!who.hasScreenshot,
    received_at:    moment(f.createdAt || new Date()).tz(TEAM_ZONE).format("ddd, MMM D, YYYY · h:mm A z"),
    admin_link:     adminLink(f.id),
  });
  // One email per recipient, so the Email log (and the report's "Notifications")
  // shows exactly who got it and whether it failed for anyone.
  const results = await Promise.allSettled(list.map((address) => sendMail({
    to: address,
    subject: subject.slice(0, 160),
    html,
    text,
    log: {
      type: "FEEDBACK_RECEIVED",
      companyId: f.companyId || null,
      metadata: { feedbackId: f.id, logNumber: f.logNumber, category: f.category },
    },
  })));
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length === results.length) throw failed[0].reason;
  if (failed.length) console.warn(`[feedback] #${f.logNumber}: ${failed.length} of ${results.length} team emails failed.`);
}

/** After a report is saved. Never throws, never delays the response. */
async function notifyTeam(feedback, { viaBBuddy = false, hasScreenshot = false } = {}) {
  try {
    const { emails } = await recipientsFor("FEEDBACK_RECEIVED");
    if (!emails.length) {
      console.warn("[feedback] nobody receives Feedback received (Email Notifications list and env empty): report saved, no email.");
      return;
    }
    if (!underLimit(feedback.userId)) {
      console.warn(`[feedback] #${feedback.logNumber}: over ${EMAILS_PER_USER_PER_HOUR} emails/hour for this user, saved without email.`);
      return;
    }
    const [company, user] = await Promise.all([
      prisma.company.findUnique({ where: { id: feedback.companyId }, select: { name: true } }),
      feedback.userId ? prisma.user.findUnique({ where: { id: feedback.userId }, select: USER_SELECT }) : null,
    ]);
    const s = shapeSubmitter(user, null);
    await sendFeedbackEmail(feedback, {
      companyName: company?.name,
      senderName:  s.name,
      senderRole:  s.role,
      viaBBuddy:   viaBBuddy || !!s.isBBuddy,
      hasScreenshot,
    }, { to: emails });
  } catch (err) {
    console.error(`[feedback] team email failed for #${feedback?.logNumber}:`, err.message);
  }
}

module.exports = {
  listFeedback,
  getFeedback,
  setFeedbackStatus,
  notifyTeam,
  sendFeedbackEmail,
  FeedbackAdminError,
  CATEGORIES,
  STATUSES,
};
