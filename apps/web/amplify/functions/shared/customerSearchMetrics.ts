import { CUSTOMER_SEARCH_FAILURE_CATEGORIES, CUSTOMER_SEARCH_FAILURE_PHASES, type CustomerSearchFailureDiagnostic } from "./customerSearchDiagnostics";

export const CUSTOMER_SEARCH_METRIC_NAMESPACE = "BuzzKill/CustomerSearch";
export const CUSTOMER_SEARCH_RECORD_FAILURE_METRIC = "RecordFailures";

/** Low-cardinality EMF only: never attach event images, identities, keys or exception text. */
export function emitCustomerSearchRecordFailures(count: number, diagnostics: readonly CustomerSearchFailureDiagnostic[] = []): void {
  const configured = process.env.AWS_LAMBDA_FUNCTION_NAME ?? "";
  const functionName = /^[A-Za-z0-9_-]{1,64}$/.test(configured) ? configured : "customer-search-indexer";
  const categories = new Map<string, { phase: string; category: string; count: number }>();
  for (const diagnostic of diagnostics.slice(0, Math.min(10, Math.max(0, count)))) {
    // Revalidate at the logging boundary: TypeScript types alone are not a telemetry allowlist.
    const phase = CUSTOMER_SEARCH_FAILURE_PHASES.find((value) => value === diagnostic.phase) ?? "record";
    const category = CUSTOMER_SEARCH_FAILURE_CATEGORIES.find((value) => value === diagnostic.category) ?? "unknown";
    const key = `${phase}:${category}`;
    const group = categories.get(key);
    if (group) group.count++;
    else categories.set(key, { phase, category, count: 1 });
  }
  // Raw stdout preserves top-level EMF even if Lambda's console log format becomes JSON.
  process.stdout.write(`${JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: CUSTOMER_SEARCH_METRIC_NAMESPACE, Dimensions: [["FunctionName"]],
        Metrics: [{ Name: CUSTOMER_SEARCH_RECORD_FAILURE_METRIC, Unit: "Count" }],
      }],
    },
    FunctionName: functionName,
    [CUSTOMER_SEARCH_RECORD_FAILURE_METRIC]: count,
    ...(categories.size ? { FailureDiagnostics: [...categories.values()] } : {}),
  })}\n`);
}
