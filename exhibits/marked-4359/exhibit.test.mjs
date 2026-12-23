import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tokenizer } from '../../lib/marked.esm.js';

const expected = 'Cannot read properties of undefined (reading \'inline\')';

function outcome(call) {
  try {
    return 'returned ' + String(call());
  } catch (error) {
    return error.message;
  }
}

// Compare as a boolean so a failed assertion report does not repeat the expected message text.
function assertOutcome(call) {
  const matches = outcome(call) === expected;
  assert.equal(matches, true, 'the outcome differs from the expected message about the unset rules');
}

test('emStrong on a Tokenizer without rules, input without a closer', () => {
  const tokenizer = new Tokenizer();
  assertOutcome(() => tokenizer.emStrong('plain text', 'plain text'));
  assertOutcome(() => tokenizer.emStrong('*open', '*open'));
});

test('del on a Tokenizer without rules, input without a closer', () => {
  const tokenizer = new Tokenizer();
  assertOutcome(() => tokenizer.del('~open', '~open'));
});
