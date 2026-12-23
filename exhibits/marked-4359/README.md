# A behaviour change the description doesn't mention

Before: new Tokenizer().emStrong('plain text', 'plain text') and new Tokenizer().del('~open', '~open') throw an error: Cannot read properties of undefined (reading 'inline').

After: The same calls return undefined, so a Tokenizer that was not set up by a Lexer gives no error for these inputs.

- Pull request: https://github.com/markedjs/marked/pull/4359
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `test/unit` of the repository.
- Then, from the folder `.`, run `node --test test/unit/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
