# A behaviour change the description doesn't mention

Before: For `[foo]: /url 'a\`, a blank line, then `b'`, no definition is recognised: the lines render as separate paragraphs and `[foo]` stays plain text.

After: The same lines are consumed as one definition with a title containing the blank line, and `[foo]` renders as a link to /url with that title.

- Pull request: https://github.com/markedjs/marked/pull/4151
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `test/unit` of the repository.
- Then, from the folder `.`, run `node --test test/unit/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
