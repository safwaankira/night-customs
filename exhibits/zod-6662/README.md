# A behaviour change the description doesn't mention

Before: z.union([z.object({ flag: z.stringbool() }), z.number()]).safeParse({ flag: "maybe" }) gives one issue: code invalid_union, path [].

After: The same call gives one issue: code invalid_value, path ["flag"], with no invalid_union wrapper.

- Pull request: https://github.com/colinhacks/zod/pull/6662
- Repository licence: MIT
- Save the test as `night-customs-exhibit.test.js` in the folder `packages/zod/src` of the repository.
- Then, from the folder `.`, run `node_modules/.bin/vitest run packages/zod/src/night-customs-exhibit.test.js`

This is an open question for a maintainer, not a verdict.
