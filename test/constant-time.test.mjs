import { test } from "node:test";
import assert from "node:assert/strict";
import { constantTimeEqual } from "../worker.js";

test("identical secrets match", () => {
  assert.equal(constantTimeEqual("s3cr3t-token-value", "s3cr3t-token-value"), true);
});

test("a single differing character does not match", () => {
  assert.equal(constantTimeEqual("s3cr3t-token-value", "s3cr3t-token-valuf"), false);
});

test("different lengths do not match", () => {
  assert.equal(constantTimeEqual("short", "much-longer-secret"), false);
});

test("an empty candidate never matches a real secret", () => {
  assert.equal(constantTimeEqual("", "real-secret"), false);
});

test("two empty strings match", () => {
  assert.equal(constantTimeEqual("", ""), true);
});
