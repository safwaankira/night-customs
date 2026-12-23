# A behaviour change the description doesn't mention

Before: With a function that has `leading: false` passed as options, the first call to the throttled function does not invoke the wrapped function and returns undefined.

After: The property is ignored, so the first call invokes the wrapped function immediately and returns its result (42 for an input of 21 with a doubling function).

- Pull request: https://github.com/toss/es-toolkit/pull/2229
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
