# A behaviour change the description doesn't mention

Before: deferredTasks serializes as an array with one entry per waiting acquire, so one waiter gives [null].

After: deferredTasks serializes as an empty object {} however many acquirers are waiting.

- Pull request: https://github.com/toss/es-toolkit/pull/2149
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
