# A behaviour change the description doesn't mention

Before: The returned promise rejects with the error from the last attempt.

After: The returned promise resolves to undefined, and the error from the last attempt is not passed to the caller.

- Pull request: none, this is a local sample
- Repository licence: not recorded
- Save the test as `night-customs-exhibit.test.mjs` in the folder `.` of the repository.
- Then, from the folder `.`, run `node --test night-customs-exhibit.test.mjs`

This is an open question for a maintainer, not a verdict.
