# A behaviour change the description doesn't mention

Before: toMinorUnits(0.125, "USD") returns 12 and formatMoney(0.125, "USD") returns "USD 0.12".

After: toMinorUnits(0.125, "USD") returns 13 and formatMoney(0.125, "USD") returns "USD 0.13".

- Pull request: none, this is a local sample
- Repository licence: not recorded
- Save the test as `night-customs-exhibit.test.mjs` in the folder `.` of the repository.
- Then, from the folder `.`, run `node --test night-customs-exhibit.test.mjs`

This is an open question for a maintainer, not a verdict.
