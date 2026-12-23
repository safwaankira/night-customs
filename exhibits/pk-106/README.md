# A behaviour change the description doesn't mention

Before: mergeConfig({tags:["a","b"]}, {tags:["c"]}).tags is ["a","b","c"].

After: The same call returns tags equal to ["c"].

- Pull request: none, this is a local sample
- Repository licence: not recorded
- Save the test as `night-customs-exhibit.test.mjs` in the folder `.` of the repository.
- Then, from the folder `.`, run `node --test night-customs-exhibit.test.mjs`

This is an open question for a maintainer, not a verdict.
