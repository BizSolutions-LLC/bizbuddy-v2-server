// src/services/Analytics/notificationRecipientService.js
//
// BB-112 (user, 2026-12-14): who gets the "Feedback received" team email.
// A plain list of email addresses, edited on the System Admin Feedback page
// (one field + Save; any system admin). No separate page.
//
//   recipientsFor(event)       what senders call (never throws)
//   getFeedbackRecipients()    GET /api/system-admin/feedback/recipients
//   setFeedbackRecipients()    PUT /api/system-admin/feedback/recipients { emails: [] }
//
// Stored in SystemNotificationRecipient (one row per address; `events` keeps the
// door open for other team emails later; `name` = the address). With nobody on
// the list it falls back to FEEDBACK_EMAIL_TO, else CONTACT_FORM_TO, so nothing
// goes silent while the list is empty or the table isn't there yet.

const { prisma } = require("@config/connection");

const FEEDBACK_EVENT = "FEEDBACK_RECEIVED";
const FALLBACK_ENV = { [FEEDBACK_EVENT]: ["FEEDBACK_EMAIL_TO", "CONTACT_FORM_TO"] };

const EMAIL_RE = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const MAX_RECIPIENTS = 20;

class RecipientError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const splitEnv = (raw) =>
  String(raw || "").split(/[,;]/).map((s) => s.trim().toLowerCase()).filter((s) => EMAIL_RE.test(s));

function fallbackFor(event) {
  for (const key of FALLBACK_ENV[event] || []) {
    const list = splitEnv(process.env[key]);
    if (list.length) return { source: key, emails: list };
  }
  return { source: null, emails: [] };
}

/**
 * Addresses for one event. Never throws.
 * @returns {Promise<{ emails: string[], source: "list" | string | null }>}
 */
async function recipientsFor(event) {
  try {
    const rows = await prisma.systemNotificationRecipient.findMany({
      where: { active: true, events: { has: event } },
      select: { email: true },
      orderBy: { createdAt: "asc" },
    });
    if (rows.length) return { emails: rows.map((r) => r.email), source: "list" };
  } catch (err) {
    // Table not created yet / prisma generate not run: use the env, as before.
    console.warn(`[notification-recipients] list unavailable (${err.message.split("\n")[0]}), using env.`);
  }
  const fb = fallbackFor(event);
  return { emails: fb.emails, source: fb.source };
}

async function adminNames(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await prisma.systemAdmin.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(rows.map((a) => [a.id, a.name]));
}

/** The field's value + who actually gets the next email. */
async function getFeedbackRecipients() {
  const rows = await prisma.systemNotificationRecipient.findMany({
    where: { active: true, events: { has: FEEDBACK_EVENT } },
    orderBy: { createdAt: "asc" },
  });
  const names = await adminNames(rows.map((r) => r.createdBySystemAdminId));
  const fb = fallbackFor(FEEDBACK_EVENT);
  return {
    emails: rows.map((r) => ({
      email:   r.email,
      addedBy: r.createdBySystemAdminId ? names.get(r.createdBySystemAdminId) || null : null,
      addedAt: r.createdAt.toISOString(),
    })),
    // Nobody on the list: the server's default address(es) get it, if set.
    usingDefault: !rows.length && fb.emails.length > 0,
    warning:      !rows.length && !fb.emails.length ? "Nobody receives the feedback email." : null,
  };
}

/** Replaces the list with `emails` (Save). Addresses kept keep their "added by". */
async function setFeedbackRecipients(input, adminId) {
  if (!Array.isArray(input)) throw new RecipientError(400, "Send emails as a list.", "INVALID_EMAILS");
  const emails = [...new Set(input.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))];
  const bad = emails.filter((e) => !EMAIL_RE.test(e) || e.length > 254);
  if (bad.length) throw new RecipientError(400, `Not a valid email: ${bad.join(", ")}.`, "INVALID_EMAILS");
  if (emails.length > MAX_RECIPIENTS) throw new RecipientError(400, `At most ${MAX_RECIPIENTS} emails.`, "TOO_MANY_EMAILS");

  const existing = await prisma.systemNotificationRecipient.findMany();
  const byEmail = new Map(existing.map((r) => [r.email, r]));

  await prisma.$transaction(async (tx) => {
    // Off the list: drop this event (and the row when it has no other event).
    for (const r of existing) {
      if (emails.includes(r.email) || !r.events.includes(FEEDBACK_EVENT)) continue;
      const rest = r.events.filter((e) => e !== FEEDBACK_EVENT);
      if (rest.length) {
        await tx.systemNotificationRecipient.update({ where: { id: r.id }, data: { events: rest, updatedBySystemAdminId: adminId } });
      } else {
        await tx.systemNotificationRecipient.delete({ where: { id: r.id } });
      }
    }
    // On the list: add, or switch on.
    for (const email of emails) {
      const r = byEmail.get(email);
      if (!r) {
        await tx.systemNotificationRecipient.create({
          data: { email, name: email, events: [FEEDBACK_EVENT], active: true, createdBySystemAdminId: adminId, updatedBySystemAdminId: adminId },
        });
      } else if (!r.active || !r.events.includes(FEEDBACK_EVENT)) {
        await tx.systemNotificationRecipient.update({
          where: { id: r.id },
          data: { active: true, events: [...new Set([...r.events, FEEDBACK_EVENT])], updatedBySystemAdminId: adminId },
        });
      }
    }
  });

  return getFeedbackRecipients();
}

module.exports = {
  FEEDBACK_EVENT,
  recipientsFor,
  getFeedbackRecipients,
  setFeedbackRecipients,
  RecipientError,
};
