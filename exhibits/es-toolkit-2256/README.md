# A behaviour change the description doesn't mention

Before: retry rejects with the value the last attempt rejected with (null or undefined).

After: retry rejects with a new Error: "The retry operation was aborted due to an abort signal."

- Pull request: https://github.com/toss/es-toolkit/pull/2256
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
