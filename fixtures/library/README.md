# parcel-kit

Zero-dependency helpers for small web shops.

- `slugify(title)`: URL slugs; accented letters are transliterated to ASCII.
- `toMinorUnits(amount, currency)`, `formatMoney(amount, currency)`: money, rounded half to even.
- `paginate(items, { page, pageSize })`: one page of a list; page size is capped at 100.
- `retry(fn, { attempts, delayMs })`: retries, then rethrows the last error.
- `mergeConfig(defaults, overrides)`: deep merge; arrays are concatenated.

Run the tests with `npm test`.
