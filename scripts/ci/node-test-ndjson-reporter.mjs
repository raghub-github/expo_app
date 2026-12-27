// node:test reporter: one JSON line per finished test (describe blocks excluded),
// with the file it came from, so CI can attribute every failure to a file.
//
//   node --test --test-reporter=./scripts/ci/node-test-ndjson-reporter.mjs \
//        --test-reporter-destination=results.ndjson ...
//
// Fields: r (pass | fail | skip | todo), kind (failureType for failures:
// testCodeFailure, cancelledByParent, hookFailure, testTimeoutFailure, ...),
// file, name, ms, error (first line of the error and of its cause).
// A describe block that fails for its own reason (a before/after hook threw,
// not merely "subtests failed") is written as r: "hook": it is not a test and is
// not counted as one, but it carries the real cause when its tests were all
// cancelled by the parent.
// It writes only test names, files and error messages: no environment values.
const firstLine = (v) =>
  String(v ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 400) ?? "";

export default async function* ndjsonReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data ?? {};
    const err = d.details?.error;
    let r = event.type === "test:pass" ? "pass" : "fail";
    if (d.details?.type === "suite") {
      if (r !== "fail" || !err || err.failureType === "subtestsFailed") continue;
      r = "hook";
    }
    if (r === "pass" && d.skip !== undefined && d.skip !== false) r = "skip";
    if (r === "pass" && d.todo !== undefined && d.todo !== false) r = "todo";
    const cause = err?.cause;
    let message;
    if (err) {
      const a = firstLine(cause?.message ?? cause ?? err.message ?? err);
      const b = cause && err.message ? firstLine(err.message) : "";
      message = b && b !== a ? `${a} | ${b}` : a;
    }
    yield JSON.stringify({
      r,
      kind: err?.failureType,
      file: d.file,
      name: d.name,
      ms: d.details?.duration_ms === undefined ? undefined : Math.round(d.details.duration_ms),
      error: message,
      skip: r === "skip" && typeof d.skip === "string" ? d.skip.slice(0, 200) : undefined,
    }) + "\n";
  }
}
