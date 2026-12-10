import { problemSchema } from "@agendoxa/shared";

// Pure OPE-02 helpers shared by the bookings adapter and its tests: the
// GET /bookings query string and the typed reading of a failed response.

/**
 * @typedef {{
 *   customerId?: string,
 *   status?: readonly string[],
 *   from?: string,
 *   to?: string,
 *   sort?: "startAt" | "-startAt",
 *   cursor?: string,
 *   limit?: number,
 * }} BookingListInput
 */

/**
 * A failed booking request, by what a screen can do about it. Any other 4xx
 * is a refusal shown with its code and reason, without inventing a status.
 * `retryWithSameKey` tells a create form whether a retry may reuse its
 * Idempotency-Key: only transient failures are not stored by the API
 * (API-DM-10). Any other answer is stored for the key, so a changed request,
 * such as one acknowledging a blocked customer, needs a new key.
 * @typedef {
 *   | { kind: "validation", errors: { path: string, message: string }[] }
 *   | { kind: "unauthenticated" }
 *   | { kind: "forbidden" }
 *   | { kind: "not_found" }
 *   | { kind: "refused", status: number, code: string, reason: string | null, retryWithSameKey: boolean }
 *   | { kind: "unavailable", retryWithSameKey: true }
 * } BookingFailure
 */

/** @param {BookingListInput} input */
export function bookingListSearch(input) {
  const query = new URLSearchParams();
  for (const name of ["customerId", "from", "to", "sort", "cursor"]) {
    const value = input[/** @type {keyof BookingListInput} */ (name)];
    if (typeof value === "string") query.set(name, value);
  }
  for (const status of input.status ?? []) query.append("status", status);
  if (input.limit !== undefined) query.set("limit", String(input.limit));
  return query.toString();
}

const transientReasons = new Set([
  "resource_busy",
  "idempotency_request_in_progress",
]);

/**
 * @param {number} status
 * @param {unknown} body
 * @returns {BookingFailure}
 */
export function bookingFailure(status, body) {
  const parsed = problemSchema.safeParse(body);
  const problem = parsed.success ? parsed.data : undefined;
  if (status === 400)
    return { kind: "validation", errors: problem?.errors ?? [] };
  if (status === 401) return { kind: "unauthenticated" };
  if (status === 403) return { kind: "forbidden" };
  if (status === 404) return { kind: "not_found" };
  if (status >= 500) return { kind: "unavailable", retryWithSameKey: true };
  const reason = problem?.reason ?? null;
  return {
    kind: "refused",
    status,
    code: problem?.code ?? "unknown",
    reason,
    retryWithSameKey: reason !== null && transientReasons.has(reason),
  };
}
