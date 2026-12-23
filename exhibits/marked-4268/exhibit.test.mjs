import test from 'node:test';
import assert from 'node:assert/strict';
import { marked } from '../../lib/marked.esm.js';

test('pedantic: lines above a backtick line and underline stay in one paragraph', () => {
  const html = marked.parse('foo\nbar\n``` `\n===\n', { pedantic: true });
  assert.equal(html, '<p>foo\nbar\n``` `\n===</p>\n');
});
