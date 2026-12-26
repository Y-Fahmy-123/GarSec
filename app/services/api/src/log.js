// One JSON line per event. Callers pass identifiers and outcomes only: never
// passwords, tokens, email addresses or request bodies (SC-X.9).
export function log(event, fields = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

// Error messages can quote the value that caused them, so only the type, code
// and code locations are logged.
export function describeError(error) {
  return {
    error: error?.name,
    code: error?.code,
    cause: error?.cause?.code,
    stack: String(error?.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 5),
  };
}
