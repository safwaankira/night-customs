import assert from "node:assert/strict";
import { test } from "node:test";
import { isNeutral, neutralClaim, neutralSentences, withoutMentions } from "../src/neutral.mjs";

test("mentions and addresses go; packages, decorators and versions stay", () => {
  assert.equal(withoutMentions("thanks @alice and @Org/Team."), "thanks and .");
  assert.equal(withoutMentions("ping @alice. Then @dependabot[bot] ran"), "ping . Then ran");
  assert.equal(withoutMentions("mail bob.x+y@mail.example.com now"), "mail now");
  const kept = "uses @future-agi/omega-core, lodash@4.17.21, `@property` and @Component()";
  assert.equal(withoutMentions(kept), kept);
  assert.equal(withoutMentions(null), "");
});

test("words of blame are whole words in any case", () => {
  for (const word of ["bug", "BAD", "broken", "Wrong", "regression", "sloppy", "careless", "mistake", "fault", "incorrect", "breaks"]) {
    assert.equal(isNeutral(`a ${word} here`), false, word);
  }
  assert.equal(isNeutral("the debugger uses the default badge"), true);
});

test("a claim loses mentions and blaming sentences", () => {
  const claim = neutralClaim({
    changedBehaviour: "@bob broke nothing but this is a bug",
    before: "Returns 1. That was wrong. Logs it.",
    after: "This breaks callers.",
    extra: 3,
  });
  assert.deepEqual(claim, {
    changedBehaviour: "a behaviour change the description doesn't mention",
    before: "Returns 1. Logs it.",
    after: "",
    extra: 3,
  });
  assert.equal(neutralClaim({ changedBehaviour: "by @al rounds up" }).changedBehaviour, "by rounds up");
  assert.equal(neutralClaim(null), null);
  assert.equal(neutralSentences("Two  spaces.\nKept."), "Two  spaces.\nKept.");
});
