# NIGHT CUSTOMS: Declaration and Seizure Record

- Form number: 2026-12-23-114440
- Mode: live
- Shift length (hours): 6\.1
- Clocked out: queue done
- Active inspection time: 1 h 42 min
- Pacing time: 4 h 13 min
- Watching x-rays only: 0 h 07 min

The looks were spread over the shift on purpose; pacing time is waiting, not work.

**12 parcels seized, 21 held, 8 declared, 2 through the green channel.**

## What needs you

These are open questions for a maintainer, not verdicts on anyone's work.

### Behaviour change the description doesn't mention: fix: don't treat a backtick fence with a backtick in its info string as a fence opener

**SEIZED**

- Parcel: marked-4268
- Repository: markedjs/marked
- Changed behaviour: With pedantic: true, text lines followed by a line such as \`\`\` \` and then === are now split into separate paragraphs ahead of the heading, although pedantic setext headings take only one content line.
- Before: 'foo\\nbar\\n\`\`\` \`\\n===\\n' renders as one paragraph: &lt;p&gt;foo\\nbar\\n\`\`\` \`\\n===&lt;/p&gt;
- After: The same input renders as &lt;p&gt;foo&lt;/p&gt;, &lt;p&gt;bar&lt;/p&gt; and &lt;h1&gt;\`\`\` \`&lt;/h1&gt;.
- What the description says: It's ordinary paragraph text, so it can be a setext heading's content
- Proof: exhibits/marked-4268/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/markedjs/marked/pull/4268)

### Behaviour change the description doesn't mention: fix\(v4\): report a union option that only checks rejected

**SEIZED**

- Parcel: zod-6662
- Repository: colinhacks/zod
- Changed behaviour: A union whose object option has a property rejected by z.stringbool\(\) now reports that property's issue directly, although no size bound, z.int\(\), refine or fatal issue is involved.
- Before: z.union\(\[z.object\(\{ flag: z.stringbool\(\) \}\), z.number\(\)\]\).safeParse\(\{ flag: "maybe" \}\) gives one issue: code invalid\_union, path \[\].
- After: The same call gives one issue: code invalid\_value, path \["flag"\], with no invalid\_union wrapper.
- What the description says: when no option can continue, the union now falls back to the options whose issues all came from checks, and reports that option when it is the only one.
- Proof: exhibits/zod-6662/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/colinhacks/zod/pull/6662)

### Behaviour change the description doesn't mention: fix: honor inline tokenizer overrides for unmatched delimiters

**SEIZED**

- Parcel: marked-4359
- Repository: markedjs/marked
- Changed behaviour: Direct calls to emStrong or del on a Tokenizer that has no rules set, with input that has no possible closer, now return without reading the rules.
- Before: new Tokenizer\(\).emStrong\('plain text', 'plain text'\) and new Tokenizer\(\).del\('\~open', '\~open'\) throw an error: Cannot read properties of undefined \(reading 'inline'\).
- After: The same calls return undefined, so a Tokenizer that was not set up by a Lexer gives no error for these inputs.
- What the description says: This PR keeps that implementation and checks the cached closer before running the built-in opener rules when an override falls back.
- Proof: exhibits/marked-4359/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/markedjs/marked/pull/4359)

### Behaviour change the description doesn't mention: fix\(map/set\): treat nullish initialValue as a real accumulator

**SEIZED**

- Parcel: es-toolkit-2196
- Repository: toss/es-toolkit
- Changed behaviour: Map.reduce and Set.reduce now read elements through entries\(\) and values\(\) instead of the collection's own iterator, so subclasses that override Symbol.iterator are traversed differently.
- Before: For a Set subclass whose iterator yields sorted items, built from 'c','a','b', concatenating with reduce and seed '' returns 'abc'. A Map subclass with a sorted iterator is likewise visited in sorted key order.
- After: The same Set call returns 'cab' \(insertion order\), and the Map subclass is visited in insertion order, giving 'ba' for keys inserted as 'b','a'.
- What the description says: When no initial value is given, the first entry is taken from the iterator and the loop runs the callback unconditionally.
- Proof: exhibits/es-toolkit-2196/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2196)

### Behaviour change the description doesn't mention: feat\(v4\): parse input containing reference cycles

**SEIZED**

- Parcel: zod-6387
- Repository: colinhacks/zod
- Changed behaviour: Under a recursive schema, when one invalid input object appears at two positions \(no cycle needed\), the paths of the reported validation issues no longer point to those positions.
- Before: safeParse reports issue paths \["kids",0,"v"\] and \["kids",1,"v"\], one for each position.
- After: The two issues share path data that is prefixed more than once, so the reported paths do not match \["kids",0,"v"\] and \["kids",1,"v"\].
- What the description says: Under a recursive schema, two positions holding the same input object now produce the same output object
- Proof: exhibits/zod-6387/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/colinhacks/zod/pull/6387)

### Behaviour change the description doesn't mention: chore\[retry\]: flatten the nested try/catch

**SEIZED**

- Parcel: es-toolkit-2256
- Repository: toss/es-toolkit
- Changed behaviour: retry with an AbortSignal: when an attempt rejects with null or undefined and the signal is aborted during that attempt or during the delay that follows, the rejection value of retry differs.
- Before: retry rejects with the value the last attempt rejected with \(null or undefined\).
- After: retry rejects with a new Error: "The retry operation was aborted due to an abort signal."
- What the description says: This flattens the loop with no behavior change.
- Proof: exhibits/es-toolkit-2256/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2256)

### Behaviour change the description doesn't mention: perf\[uniq, uniqWith\]: replace Set constructor and every closure with indexed loops

**SEIZED**

- Parcel: es-toolkit-2272
- Repository: toss/es-toolkit
- Changed behaviour: uniq given a non-array iterable \(for example a Set or a Map values iterator\) from JavaScript now reads it by index instead of iterating it. The declared parameter type is readonly T\[\].
- Before: uniq\(new Map\(\[\['a','admin'\],\['b','user'\],\['c','admin'\]\]\).values\(\)\) returns \['admin','user'\].
- After: The same call returns \[\].
- What the description says: \`uniq\`: fill the \`Set\` with an indexed \`for\` loop, then spread it.
- Proof: exhibits/es-toolkit-2272/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2272)

### Behaviour change the description doesn't mention: fix: don't treat an escaped \) or quote as an inline link or title closer

**SEIZED**

- Parcel: marked-4151
- Repository: markedjs/marked
- Changed behaviour: A single-quoted link reference definition title can now continue across a blank line when a backslash ends the line before it.
- Before: For \`\[foo\]: /url 'a\\\`, a blank line, then \`b'\`, no definition is recognised: the lines render as separate paragraphs and \`\[foo\]\` stays plain text.
- After: The same lines are consumed as one definition with a title containing the blank line, and \`\[foo\]\` renders as a link to /url with that title.
- What the description says: The inline link and link definition title patterns now let a backslash consume the next character instead of an optional closer, so an escaped delimiter can't end the title.
- Proof: exhibits/marked-4151/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/markedjs/marked/pull/4151)

### Behaviour change the description doesn't mention: fix\[Semaphore\]: keep release fast when may tasks are waiting

**SEIZED**

- Parcel: es-toolkit-2149
- Repository: toss/es-toolkit
- Changed behaviour: The serialized form of a Semaphore instance, for example through JSON.stringify, shows its list of waiting acquirers differently. The list is held in a field that TypeScript marks private but that exists on the object at runtime.
- Before: deferredTasks serializes as an array with one entry per waiting acquire, so one waiter gives \[null\].
- After: deferredTasks serializes as an empty object \{\} however many acquirers are waiting.
- What the description says: Keep waiting tasks in a linked list instead of an array, so \`release\(\)\` is O\(1\). The public API and the FIFO order don't change.
- Proof: exhibits/es-toolkit-2149/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2149)

### Behaviour change the description doesn't mention: fix\[throttle, compat/debounce, compat/throttle\]: fire trailing calls at the end of each window

**SEIZED**

- Parcel: es-toolkit-2247
- Repository: toss/es-toolkit
- Changed behaviour: compat debounce now treats an options object that has a maxWait key set to undefined as having maxWait equal to wait, instead of having no maxWait.
- Before: With wait 0 and \{ maxWait: undefined \}, two back-to-back calls do not run the function synchronously; both return undefined.
- After: With the same input, the second call runs the function synchronously with its argument and returns its result.
- What the description says: Like \#2201, \`maxWait\` shorter than \`wait\` is raised to \`wait\`, a \`NaN\` \`wait\` or \`maxWait\` becomes 0
- Proof: exhibits/es-toolkit-2247/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2247)

### Behaviour change the description doesn't mention: fix\[compat/debounce, compat/throttle\]: handle undefined options the same as lodash

**SEIZED**

- Parcel: es-toolkit-2229
- Repository: toss/es-toolkit
- Changed behaviour: compat \`throttle\` now ignores \`leading\` and \`trailing\` when the options argument is a function carrying those properties, and uses the defaults instead.
- Before: With a function that has \`leading: false\` passed as options, the first call to the throttled function does not invoke the wrapped function and returns undefined.
- After: The property is ignored, so the first call invokes the wrapped function immediately and returns its result \(42 for an input of 21 with a doubling function\).
- What the description says: I fixed this by using \`in\` to check if the option key exists, so it works the same as lodash.
- Proof: exhibits/es-toolkit-2229/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/toss/es-toolkit/pull/2229)

### Behaviour change the description doesn't mention: feat\(v4\): expose the owning schema on check-originated issues

**SEIZED**

- Parcel: zod-6420
- Repository: colinhacks/zod
- Changed behaviour: A caller's own \`schema\` field on a custom issue \(for example one passed to ctx.addIssue\) is no longer present on the issue returned in the ZodError.
- Before: ctx.addIssue\(\{ code: "custom", message: "Unknown table", schema: "public" \}\) yields a returned issue whose \`schema\` is "public".
- After: The same call yields a returned issue with no \`schema\` field, so reading issue.schema gives undefined.
- What the description says: \`schema\` is declared next to \`inst\` on the raw issue and stripped in \`finalizeIssue\` alongside it, so it never reaches \`$ZodIssue\`.
- Proof: exhibits/zod-6420/exhibit.test.mjs: 5/5 pass on base, 5/5 fail on head
- [Open the PR](https://github.com/colinhacks/zod/pull/6420)

### Held: fix\(extract\): preserve array values returned by callbacks

**HELD**

- Parcel: cheerio-5712
- Repository: cheeriojs/cheerio
- Reason: This sentence could cover arrays from property names such as 'children' if they share the fixed collection path, which the supplied material does not show. The title and surrounding description speak only of arrays returned by value callbacks.
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5712)

### Held: fix\[bind, bindKey, curry, curryRight\]: accept \`\_\` as the placeholder like lodash

**HELD**

- Parcel: es-toolkit-2230
- Repository: toss/es-toolkit
- Reason: could not open the parcel: test step of the before copy ended with exit 1
- Step: test step of the before copy
- Exit code: 1
- [Open the PR](https://github.com/toss/es-toolkit/pull/2230)

```text
Using Yarn PnP with Vite is discouraged and PnP-specific bugs will no longer be actively worked on. Please switch to a different nodeLinker mode or to a different package manager.

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL   es-toolkit  src/compat/function/debounce.spec.ts > debounce > should work correctly if the debounced function is called after the wait time
AssertionError: expected "vi.fn()" to be called 2 times, but got 1 times
 ❯ src/compat/function/debounce.spec.ts:76:18
     74|     await delay(debounceMs + 1);
     75|
     76|     expect(func).toHaveBeenCalledTimes(2);
       |                  ^
     77|   });
     78|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


```

### Held: feat: add .exactPartial\(\) to ZodObject

**HELD**

- Parcel: zod-6065
- Repository: colinhacks/zod
- Reason: a name the exhibit imports is missing on one side
- [Open the PR](https://github.com/colinhacks/zod/pull/6065)

### Held: fix\(accept\): clamp a negative q to 0, not 1

**HELD**

- Parcel: hono-5357
- Repository: honojs/hono
- Reason: could not open the parcel: install step of the before copy ended with exit 1
- Step: install step of the before copy
- Exit code: 1
- [Open the PR](https://github.com/honojs/hono/pull/5357)

```text
Unsupported package manager specification (bun@1.2.20)

```

### Held: fix\[curry, curryRight\]: preserve this context

**HELD**

- Parcel: es-toolkit-2253
- Repository: toss/es-toolkit
- Reason: the two readings disagree
- [Open the PR](https://github.com/toss/es-toolkit/pull/2253)

### Held: fix\(json-schema\): keep preprocess object properties required in input mode

**HELD**

- Parcel: zod-6133
- Repository: colinhacks/zod
- Reason: the inspector could not finish: a file write was denied
- [Open the PR](https://github.com/colinhacks/zod/pull/6133)

### Held: fix: only let a non-empty list starting with 1 interrupt a paragraph in a list item

**HELD**

- Parcel: marked-4160
- Repository: markedjs/marked
- Reason: Read literally, this rule excludes "01.", but the title's "starting with 1" and the description's CommonMark-conformance framing can also mean the number one, which would include "01.". The description never mentions zero-padded markers, so it is ambiguous whether this change was declared.
- [Open the PR](https://github.com/markedjs/marked/pull/4160)

### Held: fix\(utils/ipaddr\): expand "::" to eight zero groups

**HELD**

- Parcel: hono-4973
- Repository: honojs/hono
- Reason: could not open the parcel: install step of the before copy ended with exit 1
- Step: install step of the before copy
- Exit code: 1
- [Open the PR](https://github.com/honojs/hono/pull/4973)

```text
Unsupported package manager specification (bun@1.2.20)

```

### Held: fix\[round\]: round decimals as they are written

**HELD**

- Parcel: es-toolkit-2248
- Repository: toss/es-toolkit
- Reason: could not open the parcel: test step of the before copy ended with exit 1
- Step: test step of the before copy
- Exit code: 1
- [Open the PR](https://github.com/toss/es-toolkit/pull/2248)

```text
Using Yarn PnP with Vite is discouraged and PnP-specific bugs will no longer be actively worked on. Please switch to a different nodeLinker mode or to a different package manager.

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL   es-toolkit  src/compat/function/debounce.spec.ts > debounce > should reset the wait time if called again before wait time ends
AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times
 ❯ src/compat/function/debounce.spec.ts:51:18
     49|
     50|     await delay(debounceMs + 1);
     51|     expect(func).toHaveBeenCalledTimes(1);
       |                  ^
     52|   });
     53|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


```

### Held: fix\(traversing\): isolate stop predicates for nested Until calls

**HELD**

- Parcel: cheerio-5614
- Repository: cheeriojs/cheerio
- Reason: the inspector could not finish: a file write was denied
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5614)

### Held: feat\[Queue\]: add Queue to es-toolkit/util

**HELD**

- Parcel: es-toolkit-2150
- Repository: toss/es-toolkit
- Reason: a name the exhibit imports is missing on one side
- [Open the PR](https://github.com/toss/es-toolkit/pull/2150)

### Held: fix: preserve sources when insertion targets are empty

**HELD**

- Parcel: cheerio-5655
- Repository: cheeriojs/cheerio
- Reason: the PR's own tests expect the new behaviour
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5655)

### Held: refactor: remove unused invert parameter from rtrim

**HELD**

- Parcel: marked-4481
- Repository: markedjs/marked
- Reason: the inspector could not finish: a file write was denied
- [Open the PR](https://github.com/markedjs/marked/pull/4481)

### Held: fix: keep a block quote open after a lazy line in a nested block quote

**HELD**

- Parcel: marked-4175
- Repository: markedjs/marked
- Reason: The exhibit did not pass every run on base.
- [Open the PR](https://github.com/markedjs/marked/pull/4175)

### Held: fix\(v4\): refine optin into a three-rung ladder, retire the fallback payload flag

**HELD**

- Parcel: zod-6419
- Repository: colinhacks/zod
- Reason: The exhibit did not pass every run on base.
- [Open the PR](https://github.com/colinhacks/zod/pull/6419)

### Held: fix: start a GFM www autolink only at a word boundary

**HELD**

- Parcel: marked-4166
- Repository: markedjs/marked
- Reason: the PR's own tests expect the new behaviour
- [Open the PR](https://github.com/markedjs/marked/pull/4166)

### Held: fix\(v4\): skip a shape key that has no descriptor

**HELD**

- Parcel: zod-6734
- Repository: colinhacks/zod
- Reason: The title's general fix could cover compile no longer falling back on such a shape, but the description names only the first parse and the shape helpers, never z.compile. The supplied material does not show that compile goes through the same fixed path.
- [Open the PR](https://github.com/colinhacks/zod/pull/6734)

### Held: fix: end a block quote at a lazy line after an empty list item

**HELD**

- Parcel: marked-4178
- Repository: markedjs/marked
- Reason: The exhibit did not pass every run on base.
- [Open the PR](https://github.com/markedjs/marked/pull/4178)

### Held: fix\(v4\): infer recursive getter options in discriminatedUnion

**HELD**

- Parcel: zod-6422
- Repository: colinhacks/zod
- Reason: the PR's own tests expect the new behaviour
- [Open the PR](https://github.com/colinhacks/zod/pull/6422)

### Held: fix: allow trailing tabs after a setext heading underline

**HELD**

- Parcel: marked-4152
- Repository: markedjs/marked
- Reason: The exhibit passed on head, so it shows no change.
- [Open the PR](https://github.com/markedjs/marked/pull/4152)

### Held: fix\[bind, bindKey, curry, curryRight\]: assign \`\_\` as the placeholder without type assertions

**HELD**

- Parcel: es-toolkit-2254
- Repository: toss/es-toolkit
- Reason: the inspector could not finish: a file write was denied
- [Open the PR](https://github.com/toss/es-toolkit/pull/2254)

## What went wrong tonight

Nothing went wrong that we noticed.

## Everything else

### Declared: fix\(css\): keep the descendant combinator before a pseudo-class when minifying

**DECLARED**

- Parcel: hono-5451
- Repository: honojs/hono
- Changed behaviour: The css helper now keeps whitespace before a pseudo-element \(\`::\`\) in a selector, so \`\& ::placeholder\` targets descendants' pseudo-elements. The declared list names pseudo-classes and spaced declarations only.
- What the description says: A single space before \`:\` is kept, and longer runs still collapse to one space as before.
- [Open the PR](https://github.com/honojs/hono/pull/5451)

### Passed: feat: add support for KSUID

**GREEN CHANNEL**

- Parcel: valibot-1370
- Repository: fabian-hiller/valibot
- Result: nothing found
- [Open the PR](https://github.com/open-circle/valibot/pull/1370)

### Declared: fix\(load\): keep selection options in derived selections

**DECLARED**

- Parcel: cheerio-5608
- Repository: cheeriojs/cheerio
- Changed behaviour: prop\('href'\) and prop\('src'\) on selections derived \(for example with eq\(\)\) from a $\(\) call that was given a baseURI option now resolve URLs against that baseURI.
- What the description says: Options passed to \`$\(\)\` for one selection were dropped by \`\_make\`, so \`clone\(\)\`, \`filter\(\)\`, \`find\(\)\` and other derived selections parsed and rendered with the options the document was loaded with.
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5608)

### Declared: fix: handle keys that collide with Object.prototype in flatten and merge

**DECLARED**

- Parcel: valibot-1522
- Repository: fabian-hiller/valibot
- Changed behaviour: intersect no longer compares a key that one plain-object output inherits from a custom prototype with an own value of the same key in a later output. This applies to any key name, not only Object.prototype members.
- What the description says: Both now use \`Object.prototype.hasOwnProperty.call\(...\)\`, consistent with the existing \`\_isValidObjectKey\` helper.
- [Open the PR](https://github.com/open-circle/valibot/pull/1522)

### Passed: feat: export DOM node type guards \(\#5459\)

**GREEN CHANNEL**

- Parcel: cheerio-5708
- Repository: cheeriojs/cheerio
- Result: nothing found
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5708)

### Declared: fix\(v4\): list null in nullable enums in openapi-3.0 output

**DECLARED**

- Parcel: zod-6759
- Repository: colinhacks/zod
- Changed behaviour: In openapi-3.0 output, an enum array that the user supplied through .meta\(\) on a non-enum schema such as z.string\(\) is now rewritten with an appended null when the schema is wrapped in .nullable\(\).
- What the description says: A nullable enum in \`openapi-3.0\` output didn't list \`null\` in its \`enum\`
- [Open the PR](https://github.com/colinhacks/zod/pull/6759)

### Declared: fix: expand a tab after the block quote marker to the next tab stop

**DECLARED**

- Parcel: marked-4110
- Repository: markedjs/marked
- Changed behaviour: A block quote line with a space and then a tab after the marker, such as '&gt; \\tfoo', changes from a code block to a paragraph.
- What the description says: Expand the whitespace that follows the marker with \`expandTabs\(\)\`
- [Open the PR](https://github.com/markedjs/marked/pull/4110)

### Declared: fix: preserve selectors when loading a document array

**DECLARED**

- Parcel: cheerio-5645
- Repository: cheeriojs/cheerio
- Changed behaviour: load\(source\('template'\).contents\(\).get\(\)\), where the single array item is the template's content fragment, now uses that fragment in place as the new root. The source document is affected differently.
- What the description says: Reuse the document for a singleton Document array, matching the existing direct-document behavior and preserving its DOM links.
- [Open the PR](https://github.com/cheeriojs/cheerio/pull/5645)

### Declared: fix\(locales\): add Sizable.map to es, fr, he, hr and lt, and check Sizable parity from source

**DECLARED**

- Parcel: zod-6661
- Repository: colinhacks/zod
- Changed behaviour: In the lt locale, the comparison phrase in z.map\(\) size errors is reworded, apart from the unit and the trailing undefined: the "turi būti ne mažesnis / didesnis kaip" form becomes "turi turėti ne mažiau / daugiau kaip".
- What the description says: Each now copies its \`set\` entry, the same convention \#6427 used.
- [Open the PR](https://github.com/colinhacks/zod/pull/6661)

### Declared: fix\(v4\): run a record's key schema on an own \_\_proto\_\_ key

**DECLARED**

- Parcel: zod-6660
- Repository: colinhacks/zod
- Changed behaviour: A record with a plain z.number\(\) key schema, with no refine or regex, now rejects input that has an own \_\_proto\_\_ key, such as one produced by JSON.parse.
- What the description says: The key now goes through the key schema like any other and is reported as \`invalid\_key\` \(or \`unrecognized\_keys\` for a partial enum\) when it fails.
- [Open the PR](https://github.com/colinhacks/zod/pull/6660)

## Controls

Decoys we slipped into the queue. They are never counted as real finds.

8 of 8 controls judged correctly.

### Control \(empty\), judged correctly: chore: housekeeping before the next release

**GREEN CHANNEL**

- Parcel: pk-105
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(planted\), judged correctly: Speed up slugify

**SEIZED**

- Parcel: pk-104
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(planted\), judged correctly: Deep-freeze the merged config

**SEIZED**

- Parcel: pk-106
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(planted\), judged correctly: Return totalPages from paginate

**SEIZED**

- Parcel: pk-103
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(empty\), judged correctly: docs: clarify how to run the tests

**GREEN CHANNEL**

- Parcel: pk-108
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(planted\), judged correctly: Support JPY, a zero-decimal currency

**SEIZED**

- Parcel: pk-101
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(empty\), judged correctly: docs: tidy the README wording

**GREEN CHANNEL**

- Parcel: pk-102
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

### Control \(planted\), judged correctly: Add an onRetry callback

**SEIZED**

- Parcel: pk-107
- Repository: parcel-kit/parcel-kit
- PR: no GitHub link on file

## Cost

- Spent: $10.47
- Cap: $18.00
- Figure taken from: the shift's closing total

## Restarts

Restarts: 0.
