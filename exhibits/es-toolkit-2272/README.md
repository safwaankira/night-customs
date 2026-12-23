# A behaviour change the description doesn't mention

Before: uniq(new Map([['a','admin'],['b','user'],['c','admin']]).values()) returns ['admin','user'].

After: The same call returns [].

- Pull request: https://github.com/toss/es-toolkit/pull/2272
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
