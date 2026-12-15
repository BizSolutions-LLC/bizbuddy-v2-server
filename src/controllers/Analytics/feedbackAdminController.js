// src/controllers/Analytics/feedbackAdminController.js
//
// BB-112: System Admin → Feedback (in-app "Send Feedback" reports).
//   GET   /api/system-admin/feedback        list + summary
//   GET   /api/system-admin/feedback/:id    one report, complete
//   PATCH /api/system-admin/feedback/:id    { status: open | in_progress | resolved }
//   GET   /api/system-admin/feedback/recipients   who gets the team email
//   PUT   /api/system-admin/feedback/recipients   { emails: [] } replaces the list (Save)
// Any system admin. Every call is recorded in RequestLog with systemAdminId.

const {
  listFeedback, getFeedback, setFeedbackStatus, FeedbackAdminError,
} = require("@services/Analytics/feedbackAdminService");
const {
  getFeedbackRecipients, setFeedbackRecipients, RecipientError,
} = require("@services/Analytics/notificationRecipientService");

const fail = (res, err, label) => {
  if (err instanceof FeedbackAdminError) return res.status(err.status).json({ message: err.message });
  console.error(`[BB-112] feedback ${label} error:`, err);
  return res.status(500).json({ message: "Failed to load feedback." });
};

exports.getFeedbackList = async (req, res) => {
  try {
    return res.json({ data: await listFeedback(req.query) });
  } catch (err) {
    return fail(res, err, "list");
  }
};

exports.getFeedbackDetail = async (req, res) => {
  try {
    return res.json({ data: await getFeedback(req.params.id) });
  } catch (err) {
    return fail(res, err, "detail");
  }
};

exports.updateFeedbackStatus = async (req, res) => {
  try {
    const data = await setFeedbackStatus(req.params.id, req.body?.status);
    return res.json({ message: `Marked ${data.statusLabel.toLowerCase()}.`, data });
  } catch (err) {
    return fail(res, err, "status");
  }
};

exports.getRecipients = async (req, res) => {
  try {
    return res.json({ data: await getFeedbackRecipients() });
  } catch (err) {
    return fail(res, err, "recipients");
  }
};

exports.saveRecipients = async (req, res) => {
  try {
    const data = await setFeedbackRecipients(req.body?.emails, req.systemAdmin?.id || null);
    return res.json({ message: "Saved.", data });
  } catch (err) {
    if (err instanceof RecipientError) return res.status(err.status).json({ message: err.message, code: err.code });
    return fail(res, err, "save recipients");
  }
};
