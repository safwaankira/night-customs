import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BudgetExceededError, createBudget } from "../src/budget.mjs";

const now = () => new Date("2025-01-02T03:04:05Z");

function ledger(t) {
  const dir = mkdtempSync(join(tmpdir(), "nc-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "spend", "ledger.jsonl");
}

const lines = (file) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));

test("records entries and keeps counting after a restart", (t) => {
  const file = ledger(t);
  const budget = createBudget({ file, capUsd: 1, now });
  assert.equal(budget.totalUsd(), 0);
  budget.record({ sessionId: "s", task: "desk", model: "m", costUsd: 0.25, status: "completed", sandboxDegraded: false });
  assert.deepEqual(lines(file)[0], {
    at: "2025-01-02T03:04:05.000Z", sessionId: "s", task: "desk", model: "m",
    costUsd: 0.25, status: "completed", sandboxDegraded: false,
  });
  const reopened = createBudget({ file, capUsd: 1 });
  assert.equal(reopened.totalUsd(), 0.25);
  assert.equal(reopened.remainingUsd(), 0.75);
});

test("an unknown cost is never free", (t) => {
  const file = ledger(t);
  const budget = createBudget({ file, capUsd: 10 });
  for (const costUsd of [undefined, null, Number.NaN, Infinity, -1, "0"]) {
    const stored = budget.record({ costUsd });
    assert.equal(stored.costUsd, null);
    assert.equal(stored.estimated, true);
    assert.equal(stored.sandboxDegraded, true);
  }
  assert.equal(budget.totalUsd(), 3);
  assert.equal(createBudget({ file, capUsd: 10, unknownCostUsd: 1 }).totalUsd(), 6);
});

test("reaching the cap stops spending, without float drift", (t) => {
  const budget = createBudget({ file: ledger(t), capUsd: 0.8 });
  budget.record({ costUsd: 0.7 });
  budget.assertCanSpend();
  budget.record({ costUsd: 0.1 });
  assert.throws(() => budget.assertCanSpend(), BudgetExceededError);
  assert.equal(budget.remainingUsd(), 0);
});

test("a torn last line is charged; a damaged complete line refuses to open", (t) => {
  const file = ledger(t);
  createBudget({ file, capUsd: 5 }).record({ costUsd: 1 });
  appendFileSync(file, '{"costUsd": 2');
  assert.equal(createBudget({ file, capUsd: 5 }).totalUsd(), 1.5);
  assert.equal(createBudget({ file, capUsd: 5 }).totalUsd(), 1.5);
  assert.equal(lines(file).at(-1).status, "torn-entry");
  writeFileSync(file, "garbage\n");
  assert.throws(() => createBudget({ file, capUsd: 5 }), /damaged spend ledger/);
});

test("headroom is kept back, growing with the largest cost of its kind", (t) => {
  const file = ledger(t);
  const budget = createBudget({ file, capUsd: 2 });
  assert.deepEqual(["inspect", "rework", "ask"].map((kind) => budget.headroomFor(kind)), [0.4, 0.4, 0.05]);
  budget.record({ sessionId: "a", task: "inspect:p", costUsd: 0.6 });
  budget.record({ task: "rework:p", costUsd: 0.4 });
  budget.record({ task: "desk", costUsd: 0.1 });
  const reopened = createBudget({ file, capUsd: 2 });
  for (const [kind, expected] of [["inspect", 0.9], ["rework", 0.6], ["ask", 0.15]]) {
    assert.ok(Math.abs(reopened.headroomFor(kind) - expected) < 1e-9, kind);
  }
  reopened.assertCanSpend(0.9);
  assert.throws(() => reopened.assertCanSpend(0.91), BudgetExceededError);
  assert.throws(() => reopened.assertCanSpend(Number.NaN), TypeError);
  assert.throws(() => reopened.headroomFor("lunch"), TypeError);
  assert.deepEqual(["a", "b", null].map((id) => reopened.hasSession(id)), [true, false, false]);
  budget.record({ sessionId: "b", costUsd: 0 });
  assert.equal(budget.hasSession("b"), true);
});

test("a cap or price that is not a number is refused", (t) => {
  const file = ledger(t);
  for (const capUsd of [undefined, Number.NaN, -1]) {
    assert.throws(() => createBudget({ file, capUsd }), TypeError);
  }
  assert.throws(() => createBudget({ file, capUsd: 1, unknownCostUsd: Number.NaN }), TypeError);
});
