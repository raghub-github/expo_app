/**
 * The partner site and the website enforce the same attachment rules as the backend. They
 * cannot import backend/src, so each holds a copy; this fails when a copy drifts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const read = (rel: string) => readFileSync(path.join(repo, rel), "utf8").replace(/\r\n/g, "\n");

test("partnersite and cxsite carry byte-identical copies of the attachment access policy", () => {
  const canonical = read("backend/src/lib/attachment-access-policy.ts");
  assert.equal(read("partnersite/src/lib/attachment-access-policy.ts"), canonical, "partnersite copy drifted");
  assert.equal(read("cxsite/lib/server/attachment-access-policy.ts"), canonical, "cxsite copy drifted");
});
