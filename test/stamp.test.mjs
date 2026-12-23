import assert from "node:assert/strict";
import { test } from "node:test";
import { stampParcel } from "../src/stamp.mjs";

const proven = {
  unpack: { ok: true },
  desk: { ok: true },
  inspection: { kind: "exhibit" },
  scales: { accepted: true },
  appeal: { verdict: "undeclared" },
  xray: { status: "clean" },
};
const stamp = (change) => stampParcel({ ...proven, ...change });

test("every branch of the rules", () => {
  const cases = [
    [{}, "SEIZED", "proven, undeclared and x-ray clean"],
    [{ unpack: undefined }, "HELD", "could not open the parcel"],
    [{ unpack: { ok: false, reason: "parcel too big to inspect" } }, "HELD", "parcel too big to inspect"],
    [{ desk: null }, "HELD", "the desk gave no readable answer"],
    [{ desk: { ok: false, error: "bad desk reply" } }, "HELD", "bad desk reply"],
    [{ inspection: null }, "HELD", "the inspection did not finish"],
    [{ inspection: { kind: "broken", reason: "the inspection timed out" } }, "HELD", "the inspection timed out"],
    [{ inspection: { kind: "nothing" } }, "GREEN CHANNEL", "nothing found"],
    [{ scales: null }, "HELD", "the exhibit was not weighed"],
    [{ scales: { accepted: false, voidReason: "it passed on head" } }, "HELD", "it passed on head"],
    [{ appeal: { verdict: "declared" } }, "DECLARED", "the description declares it"],
    [{ appeal: { verdict: "unsure", reason: "vague" } }, "HELD", "vague"],
    [{ appeal: null }, "HELD", "the appeal was not decided"],
    [{ xray: { status: "issues" } }, "HELD", "x-ray: issues"],
    [{ xray: null }, "HELD", "x-ray: missing"],
  ];
  for (const [change, outcome, reason] of cases) {
    assert.deepEqual(stamp(change), { outcome, reason }, JSON.stringify(change));
    assert.doesNotMatch(reason, /safe/i);
  }
  assert.equal(stampParcel().outcome, "HELD");
});
