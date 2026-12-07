export const CUSTOMER_SEARCH_FAILURE_PHASES = ["stream_key", "source_identity", "snapshot", "write", "conflict_retry", "record"] as const;
export const CUSTOMER_SEARCH_FAILURE_CATEGORIES = ["invalid_input", "conflict", "transaction_canceled", "access_denied", "throttled", "not_found", "validation", "unavailable", "unknown"] as const;
export type CustomerSearchFailurePhase = typeof CUSTOMER_SEARCH_FAILURE_PHASES[number];
export type CustomerSearchFailureCategory = typeof CUSTOMER_SEARCH_FAILURE_CATEGORIES[number];
export type CustomerSearchFailureDiagnostic = { phase: CustomerSearchFailurePhase; category: CustomerSearchFailureCategory };

// Keep only labels created here. Never attach the original exception, its message/cause, or record facts.
const diagnostics = new WeakMap<object, CustomerSearchFailureDiagnostic>();
const messages: Record<CustomerSearchFailurePhase, string> = {
  stream_key: "Customer search stream key is missing",
  source_identity: "Customer search source identity is invalid",
  snapshot: "Customer search index snapshot failed",
  write: "Customer search index write failed",
  conflict_retry: "Customer search maintenance conflicted; retry is required",
  record: "Customer search stream record failed",
};
const providerCategories = new Map<string, CustomerSearchFailureCategory>([
  ["AccessDeniedException", "access_denied"], ["UnrecognizedClientException", "access_denied"], ["ExpiredTokenException", "access_denied"],
  ["ProvisionedThroughputExceededException", "throttled"], ["ThrottlingException", "throttled"], ["RequestLimitExceeded", "throttled"],
  ["ResourceNotFoundException", "not_found"], ["ValidationException", "validation"],
  ["TransactionCanceledException", "transaction_canceled"], ["TransactionConflictException", "conflict"], ["ConditionalCheckFailedException", "conflict"],
  ["InternalServerError", "unavailable"], ["ServiceUnavailable", "unavailable"], ["TimeoutError", "unavailable"],
]);

const isObject = (value: unknown): value is object => value !== null && (typeof value === "object" || typeof value === "function");
function providerCategory(error: unknown): CustomerSearchFailureCategory {
  if (!isObject(error)) return "unknown";
  try {
    // Do not invoke an arbitrary getter or inspect response bodies, messages, stack frames, or cancellation details.
    const name = Object.getOwnPropertyDescriptor(error, "name")?.value;
    return typeof name === "string" ? providerCategories.get(name) ?? "unknown" : "unknown";
  } catch { return "unknown"; }
}

/** Replace provider details with a fixed error, retaining only a bounded phase/category across internal catches. */
export function customerSearchFailure(phase: CustomerSearchFailurePhase, error?: unknown): Error {
  const prior = isObject(error) ? diagnostics.get(error) : undefined;
  const detail = prior ?? { phase, category: phase === "stream_key" || phase === "source_identity" ? "invalid_input"
    : phase === "conflict_retry" ? "conflict" : providerCategory(error) };
  const failure = new Error(messages[detail.phase]);
  diagnostics.set(failure, detail);
  return failure;
}

/** Return a fresh allowlisted value; the thrown object's own fields are never copied into telemetry. */
export function customerSearchFailureDiagnostic(error: unknown): CustomerSearchFailureDiagnostic {
  const detail = isObject(error) ? diagnostics.get(error) : undefined;
  return detail ? { ...detail } : { phase: "record", category: providerCategory(error) };
}
