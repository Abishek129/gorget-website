// Step 45: only liquid tokens count in full in the headline dollar totals.
import { test } from "node:test";
import assert from "node:assert/strict";
import { headlineUsd } from "../src/prices.ts";
import { CHAINS, OTHER_TOKEN_CAP_USD } from "../src/config.ts";

const ETH = CHAINS.ethereum!;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7"; // mixed case on purpose: lookups are case-insensitive
const ADI = "0x8b1484d57abbe239bb280661377363b03c89caea"; // Step 44: thinly traded, not on the list

test("headlineUsd: a major token counts in full, however large", () => {
  assert.deepEqual(headlineUsd(USDT, 49_900_000, ETH), { counted: 49_900_000, other: 0 });
});

test("headlineUsd: another token counts at most $1M per transfer; the rest is reported apart", () => {
  assert.equal(OTHER_TOKEN_CAP_USD, 1_000_000);
  assert.deepEqual(headlineUsd(ADI, 208_500_000, ETH), { counted: 1_000_000, other: 207_500_000 });
  assert.deepEqual(headlineUsd(ADI, 5_000_000, ETH), { counted: 1_000_000, other: 4_000_000 });
  assert.deepEqual(headlineUsd(ADI, 250_000, ETH), { counted: 250_000, other: 0 }, "small transfers are unaffected");
  assert.deepEqual(headlineUsd(ADI, 1_000_000, ETH), { counted: 1_000_000, other: 0 }, "exactly the cap counts in full");
});

test("headlineUsd: nothing for zero, negative or non-numbers", () => {
  for (const v of [0, -5, NaN]) assert.deepEqual(headlineUsd(ADI, v, ETH), { counted: 0, other: 0 });
});

test("major-token lists: lower-case addresses with a symbol, on both chains", () => {
  for (const c of Object.values(CHAINS)) {
    const entries = Object.entries(c.majorTokens);
    assert.ok(entries.length >= 5, `${c.key} list too short`);
    for (const [a, s] of entries) { assert.match(a, /^0x[0-9a-f]{40}$/); assert.ok(s.length > 0); }
  }
  assert.equal(ETH.majorTokens[ADI], undefined, "ADI is not a major token");
});
