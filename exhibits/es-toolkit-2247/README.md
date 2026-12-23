# A behaviour change the description doesn't mention

Before: With wait 0 and { maxWait: undefined }, two back-to-back calls do not run the function synchronously; both return undefined.

After: With the same input, the second call runs the function synchronously with its argument and returns its result.

- Pull request: https://github.com/toss/es-toolkit/pull/2247
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
