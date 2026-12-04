// src/controllers/Features/overtimeRequestController.js
//
// BB-161: OT pre-approval requests (today's shift, push to approver + employee). See
// services/Features/overtimeRequestService.js for the rules.

const svc = require("@services/Features/overtimeRequestService");

const fail = (res, err, what) => {
  if (err instanceof svc.OvertimeRequestError)
    return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }), ...(err.extra || {}) });
  console.error(`[BB-161 OT requests] ${what} error:`, err);
  return res.status(500).json({ message: "Something went wrong with the OT request." });
};

exports.createRequest = async (req, res) => {
  try {
    return res.status(201).json({ message: "OT request sent.", data: await svc.create(req.user, req.body) });
  } catch (e) {
    return fail(res, e, "create");
  }
};

exports.myRequests = async (req, res) => {
  try {
    return res.status(200).json({ data: await svc.listMine(req.user, req.query) });
  } catch (e) {
    return fail(res, e, "my");
  }
};

exports.cancelRequest = async (req, res) => {
  try {
    return res.status(200).json({ message: "OT request cancelled.", data: await svc.cancel(req.user, req.params.id) });
  } catch (e) {
    return fail(res, e, "cancel");
  }
};

exports.listRequests = async (req, res) => {
  try {
    return res.status(200).json({ data: await svc.listForApprover(req.user, req.query) });
  } catch (e) {
    return fail(res, e, "list");
  }
};

exports.approveRequest = async (req, res) => {
  try {
    return res.status(200).json({ message: "OT request approved.", data: await svc.decide(req.user, req.params.id, "approve", req.body) });
  } catch (e) {
    return fail(res, e, "approve");
  }
};

exports.rejectRequest = async (req, res) => {
  try {
    return res.status(200).json({ message: "OT request rejected.", data: await svc.decide(req.user, req.params.id, "reject", req.body) });
  } catch (e) {
    return fail(res, e, "reject");
  }
};
