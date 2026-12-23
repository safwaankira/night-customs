# A behaviour change the description doesn't mention

Before: safeParse reports issue paths ["kids",0,"v"] and ["kids",1,"v"], one for each position.

After: The two issues share path data that is prefixed more than once, so the reported paths do not match ["kids",0,"v"] and ["kids",1,"v"].

- Pull request: https://github.com/colinhacks/zod/pull/6387
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `packages/zod/src` of the repository.
- Then, from the folder `.`, run `node_modules/.bin/vitest run packages/zod/src/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
