# A behaviour change the description doesn't mention

Before: paginate with pageSize 80 over 120 items returns 80 items and pageSize 80.

After: The same call returns 50 items and pageSize 50.

- Pull request: none, this is a local sample
- Repository licence: not recorded
- Save the test as `night-customs-exhibit.test.mjs` in the folder `.` of the repository.
- Then, from the folder `.`, run `node --test night-customs-exhibit.test.mjs`

This is an open question for a maintainer, not a verdict.
