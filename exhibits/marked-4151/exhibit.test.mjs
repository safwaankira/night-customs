import test from 'node:test';
import assert from 'node:assert/strict';
import { marked } from '../../lib/marked.esm.js';

test('single-quoted definition title with a backslash before a blank line', () => {
  const source = '[foo]: /url \'a\\\n\nb\'\n\n[foo]\n';
  const expected = '<p>[foo]: /url &#39;a\\</p>\n<p>b&#39;</p>\n<p>[foo]</p>\n';

  assert.equal(marked.parse(source), expected);
});
