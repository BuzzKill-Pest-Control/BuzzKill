import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GetItemCommand, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import type { DynamoDBStreamEvent } from "aws-lambda";
import { handler } from "./handler";

const mocks = vi.hoisted(() => ({ send: vi.fn(), output: vi.fn(), fetch: vi.fn() }));
vi.mock("../shared/customerSearchStore", async (original) => ({
  ...await original<typeof import("../shared/customerSearchStore")>(),
  customerSourceTable: async () => "Customers-test",
  customerSearchDynamoClient: { send: mocks.send },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CUSTOMER_SEARCH_TABLE_NAME", "CustomerSearch-test");
  vi.stubEnv("CUSTOMER_SEARCH_WORKER_ENABLED", "true");
  vi.stubEnv("BUZZKILL_MIGRATION_PREVIEW", "false");
  vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "customer-search-indexer-test");
  vi.stubEnv("SENTRY_INFRA_DSN", undefined);
  vi.stubGlobal("fetch", mocks.fetch.mockRejectedValue(new Error("Network is forbidden in offline QA")));
  vi.spyOn(process.stdout, "write").mockImplementation((line) => { mocks.output(String(line)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const event = { Records: [{ dynamodb: {
  Keys: { id: { S: "private-customer-id" } }, SequenceNumber: "private-sequence",
  NewImage: { email: { S: "private@example.com" } },
} }] } as DynamoDBStreamEvent;
const privateError = (name: string) => Object.assign(new Error("private provider response body"), {
  name, cause: { lookup: "private-key" }, $response: { body: "private response" },
});

describe("real indexer/writer with offline provider boundaries", () => {
  it.each([
    ["AccessDeniedException", "access_denied"], ["ValidationException", "validation"],
    ["TransactionCanceledException", "transaction_canceled"], ["private-provider-error-name", "unknown"],
  ])("retains a safe %s category through the writer's masking catch", async (name, category) => {
    mocks.send.mockImplementation(async (command) => {
      if (command instanceof GetItemCommand) return {};
      expect(command).toBeInstanceOf(TransactWriteItemsCommand);
      throw privateError(name);
    });
    expect(await handler(event)).toEqual({ batchItemFailures: [{ itemIdentifier: "private-sequence" }] });
    expect(mocks.send).toHaveBeenCalledTimes(3);
    const metric = JSON.parse(mocks.output.mock.calls[0][0]);
    expect(metric.FailureDiagnostics).toEqual([{ phase: "write", category, count: 1 }]);
    expect(JSON.stringify(metric)).not.toMatch(/private|response|lookup|sequence|email|cause|\$response/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("distinguishes snapshot failures from exhausted conditional-write retries", async () => {
    mocks.send.mockRejectedValue(privateError("ThrottlingException"));
    expect(await handler(event)).toEqual({ batchItemFailures: [{ itemIdentifier: "private-sequence" }] });
    expect(JSON.parse(mocks.output.mock.calls[0][0]).FailureDiagnostics).toEqual([{ phase: "snapshot", category: "throttled", count: 1 }]);
    mocks.send.mockImplementation(async (command) => {
      if (command instanceof GetItemCommand) return {};
      throw Object.assign(privateError("TransactionCanceledException"), { CancellationReasons: [{ Code: "ConditionalCheckFailed", Message: "private cancellation" }] });
    });
    mocks.send.mockClear();
    expect(await handler(event)).toEqual({ batchItemFailures: [{ itemIdentifier: "private-sequence" }] });
    expect(mocks.send).toHaveBeenCalledTimes(9); // Two strong reads and one fenced transaction on each existing attempt.
    expect(JSON.parse(mocks.output.mock.calls[1][0]).FailureDiagnostics).toEqual([{ phase: "conflict_retry", category: "conflict", count: 1 }]);
    expect(JSON.stringify(mocks.output.mock.calls)).not.toMatch(/private|cancellation|response|sequence/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("keeps the existing healthy EMF contract without diagnostic labels", async () => {
    mocks.send.mockResolvedValue({});
    expect(await handler(event)).toEqual({ batchItemFailures: [] });
    const metric = JSON.parse(mocks.output.mock.calls[0][0]);
    expect(metric.RecordFailures).toBe(0);
    expect(metric).not.toHaveProperty("FailureDiagnostics");
    expect(metric._aws.CloudWatchMetrics[0].Dimensions).toEqual([["FunctionName"]]);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
