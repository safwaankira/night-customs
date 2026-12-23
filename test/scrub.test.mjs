import assert from "node:assert/strict";
import { test } from "node:test";
import { outputTail, scrub } from "../src/scrub.mjs";

const options = { home: "/home/me", realpath: () => "/private/home/me" };
const clean = (text) => scrub(text, options);

test("colour codes go and both spellings of home become ~", () => {
  assert.equal(clean("\u001B[31mred\u001B[0m at /home/me/a and /private/home/me/b"), "red at ~/a and ~/b");
  assert.equal(clean("/Users/alice/x.js:3 (/Users/bob)"), "~/x.js:3 (~)");
  assert.equal(clean("/home/meadow/x"), "/home/meadow/x");
  const unresolved = scrub("/home/me/a", { home: "/home/me", realpath: () => assert.fail("gone") });
  assert.equal(unresolved, "~/a");
});

test("tokens, keys, addresses and URLs with a password are hidden", () => {
  const secrets = [
    `ghp_${"a1".repeat(18)}`,
    `github_pat_${"b".repeat(30)}`,
    `sk-ant-${"c".repeat(20)}`,
    `npm_${"d".repeat(36)}`,
    `AKIA${"E".repeat(16)}`,
    "eyJhbGci.eyJzdWIi.c2lnbmF0",
    "someone@mail.example.org",
    "https://user:hunter2@example.org/path",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
    "0123456789abcdef".repeat(3),
    "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzq9Secret1Key",
  ];
  for (const secret of secrets) assert.equal(clean(`saw ${secret} here`), "saw [hidden] here", secret);
  assert.equal(clean("Authorization: Bearer abcdefghijkl1234"), "Authorization: Bearer [hidden]");
  assert.equal(clean("password=hunter22 API_KEY: 'abc123xyz'"), "password=[hidden] API_KEY: '[hidden]'");
});

test("ordinary output stays readable", () => {
  const text = "lodash@4.17.21 npm_config_cache packages/zod/src/v4/classic/tests/index.test.ts:12 https://example.org/a";
  assert.equal(clean(text), text);
  assert.equal(scrub(undefined), "");
});

test("the tail is the end of stderr, or of stdout when stderr is empty, scrubbed before it is cut", () => {
  assert.equal(outputTail({ stdout: "out", stderr: "err" }), "err");
  assert.equal(outputTail({ stdout: "out", stderr: " \n" }), "out");
  const long = outputTail({ stdout: "", stderr: `${"x ".repeat(2000)}ghp_${"a1".repeat(18)}` });
  assert.equal(long.length, 1200);
  assert.ok(long.endsWith("x [hidden]"));
});
