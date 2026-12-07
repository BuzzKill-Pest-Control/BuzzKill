import { describe, expect, it, vi } from "vitest";
import { customerSearchFailure, customerSearchFailureDiagnostic } from "./customerSearchDiagnostics";

describe("bounded customer-search failure diagnostics", () => {
  it.each([
    ["AccessDeniedException", "access_denied"], ["ThrottlingException", "throttled"],
    ["ProvisionedThroughputExceededException", "throttled"], ["ResourceNotFoundException", "not_found"],
    ["ValidationException", "validation"], ["TransactionCanceledException", "transaction_canceled"],
    ["TransactionConflictException", "conflict"], ["InternalServerError", "unavailable"],
  ])("retains only the fixed category for %s before provider errors are replaced", (name, category) => {
    const original = Object.assign(new Error("private customer and provider body"), { name, cause: { id: "private-customer" } });
    const failure = customerSearchFailure("write", original);
    const wrapped = customerSearchFailure("snapshot", failure);
    expect(customerSearchFailureDiagnostic(wrapped)).toEqual({ phase: "write", category });
    expect(wrapped.message).toBe("Customer search index write failed");
    expect(wrapped).not.toHaveProperty("cause");
    expect(JSON.stringify(customerSearchFailureDiagnostic(wrapped))).not.toContain("private");
  });

  it("does not inspect raw messages, causes, arbitrary names or accessor properties", () => {
    const getter = vi.fn(() => { throw new Error("private accessor"); });
    const accessor = Object.defineProperty({}, "name", { get: getter });
    const hostile = new Proxy({}, { getOwnPropertyDescriptor: getter });
    const raw = { name: "private-customer-name", message: "private payload", phase: "write", category: "access_denied" };
    for (const error of [raw, accessor, hostile, "private string", null]) {
      expect(customerSearchFailureDiagnostic(customerSearchFailure("snapshot", error))).toEqual({ phase: "snapshot", category: "unknown" });
    }
    expect(getter).toHaveBeenCalledTimes(1); // Only the proxy descriptor trap; the name getter is never invoked.
    expect(customerSearchFailureDiagnostic(raw)).toEqual({ phase: "record", category: "unknown" });
  });

  it("marks exhausted retries and invalid identities without copying the thrown value", () => {
    expect(customerSearchFailureDiagnostic(customerSearchFailure("conflict_retry"))).toEqual({ phase: "conflict_retry", category: "conflict" });
    expect(customerSearchFailureDiagnostic(customerSearchFailure("stream_key"))).toEqual({ phase: "stream_key", category: "invalid_input" });
    expect(customerSearchFailureDiagnostic(customerSearchFailure("source_identity"))).toEqual({ phase: "source_identity", category: "invalid_input" });
  });
});
