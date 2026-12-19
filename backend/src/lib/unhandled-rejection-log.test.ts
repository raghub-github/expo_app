import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rejectionFields } from "./unhandled-rejection-log.js";

describe("rejectionFields", () => {
  it("keeps the message and stack of an Error reason", () => {
    const err = Object.assign(new Error("pool checkout failed"), { code: "57014" });
    const fields = rejectionFields(err);
    assert.equal(fields.message, "pool checkout failed");
    assert.equal(fields.code, "57014");
    assert.equal(typeof fields.stack, "string");
  });

  it("keeps a plain rejection message", () => {
    const fields = rejectionFields({ message: "lock failed", code: "LOCK" });
    assert.equal(fields.message, "lock failed");
    assert.equal(fields.code, "LOCK");
  });
});
