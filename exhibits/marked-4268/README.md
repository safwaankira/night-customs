# A behaviour change the description doesn't mention

Before: 'foo\nbar\n``` `\n===\n' renders as one paragraph: <p>foo\nbar\n``` `\n===</p>

After: The same input renders as <p>foo</p>, <p>bar</p> and <h1>``` `</h1>.

- Pull request: https://github.com/markedjs/marked/pull/4268
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `test/unit` of the repository.
- Then, from the folder `.`, run `node --test test/unit/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
