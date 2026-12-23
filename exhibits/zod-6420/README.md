# A behaviour change the description doesn't mention

Before: ctx.addIssue({ code: "custom", message: "Unknown table", schema: "public" }) yields a returned issue whose `schema` is "public".

After: The same call yields a returned issue with no `schema` field, so reading issue.schema gives undefined.

- Pull request: https://github.com/colinhacks/zod/pull/6420
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `packages/zod/src` of the repository.
- Then, from the folder `.`, run `node_modules/.bin/vitest run packages/zod/src/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
