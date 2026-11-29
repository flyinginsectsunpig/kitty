// The ledger API through Caddy (/api/...), as the mobile app calls it. Every request is tagged kind: read | write |
// setup; the thresholds only look at read and write. Every write carries an Idempotency-Key, as the apps send.
import http from "k6/http";
import { uuid } from "./ids.js";

const API = `${__ENV.BASE_URL || "http://kitty.localhost"}/api`;

function params(token, kind, name, write) {
  const headers = { Authorization: `Bearer ${token}` };
  if (write) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = uuid();
  }
  return { headers, tags: { kind, name } }; // name groups URLs with ids into one metric series
}

const get = (token, path, name, kind = "read") => http.get(`${API}${path}`, params(token, kind, name, false));
const post = (token, path, body, name, kind = "write") =>
  http.post(`${API}${path}`, body === null ? null : JSON.stringify(body), params(token, kind, name, true));

export const me = (token, kind) => get(token, "/me", "GET /me", kind);
export const listGroups = (token) => get(token, "/groups", "GET /groups");
export const getGroup = (token, groupId, kind) => get(token, `/groups/${groupId}`, "GET /groups/{id}", kind);
export const getBalances = (token, groupId, kind) =>
  get(token, `/groups/${groupId}/balances`, "GET /groups/{id}/balances", kind);
export const listExpenses = (token, groupId) => get(token, `/groups/${groupId}/expenses`, "GET /groups/{id}/expenses");

export const createGroup = (token, name) =>
  post(token, "/groups", { id: uuid(), name, baseCurrency: "ZAR" }, "POST /groups", "setup");
export const createInvite = (token, groupId) =>
  post(token, `/groups/${groupId}/invites`, { memberId: null }, "POST /groups/{id}/invites", "setup");
export const acceptInvite = (token, inviteToken) =>
  post(token, `/invites/${inviteToken}/accept`, null, "POST /invites/{token}/accept", "setup");

/** An expense paid by `payerId`, split equally between `memberIds`. */
export function addEqualExpense(token, groupId, payerId, memberIds, amountMinor) {
  return post(token, `/groups/${groupId}/expenses`, {
    id: uuid(),
    description: "Load test",
    category: "food",
    currency: "ZAR",
    amountMinor,
    occurredOn: new Date().toISOString().slice(0, 10),
    payers: [{ memberId: payerId, amountMinor }],
    split: { method: "equal", participants: memberIds.map((memberId) => ({ memberId, value: null })) },
    version: null,
  }, "POST /groups/{id}/expenses");
}

export function recordSettlement(token, groupId, fromMemberId, toMemberId, amountMinor) {
  return post(token, `/groups/${groupId}/settlements`,
    { id: uuid(), fromMemberId, toMemberId, currency: "ZAR", amountMinor }, "POST /groups/{id}/settlements");
}
