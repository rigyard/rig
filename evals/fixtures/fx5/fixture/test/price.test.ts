import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePrice } from "../src/price.ts";

test("plain integer", () => {
  assert.equal(parsePrice("12"), 12);
});
test("thousands and decimals", () => {
  assert.equal(parsePrice("1,234.50"), 1234.5);
});
test("comma only", () => {
  assert.equal(parsePrice("1,234"), 1.234);
});
