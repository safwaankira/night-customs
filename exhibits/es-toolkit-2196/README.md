# A behaviour change the description doesn't mention

Before: For a Set subclass whose iterator yields sorted items, built from 'c','a','b', concatenating with reduce and seed '' returns 'abc'. A Map subclass with a sorted iterator is likewise visited in sorted key order.

After: The same Set call returns 'cab' (insertion order), and the Map subclass is visited in insertion order, giving 'ba' for keys inserted as 'b','a'.

- Pull request: https://github.com/toss/es-toolkit/pull/2196
- Repository licence: MIT
- Save the test as `night-customs-exhibit.spec.js` in the folder `src` of the repository.
- Then, from the folder `.`, run `yarn vitest run src/night-customs-exhibit.spec.js`

This is an open question for a maintainer, not a verdict.
