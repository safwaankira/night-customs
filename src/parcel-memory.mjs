// What the shift learns about a repository, as short code-made sentences.
import { rename } from "node:fs/promises";
import { FileMemoryStore, createMemoryRecord } from "@future-agi/omega-memory";
import { withoutMentions } from "./neutral.mjs";

const KINDS = new Set(["void", "convention"]);
const MAX_TEXT = 200;
const MAX_NOTES = 6;
const LINE_BREAK = /[\r\n\u2028\u2029]/;

// Backticks are removed first: in memory there is no code span that excuses a mention.
function isNote(text) {
  if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT || LINE_BREAK.test(text)) return false;
  const bare = text.replaceAll("`", "");
  return withoutMentions(bare) === bare;
}

const openStore = (file) => new FileMemoryStore(file, { encryption: false, readLog: false });

/** A damaged file is set aside for a person to look at, and the shift starts with an empty memory. */
async function load(file, warn) {
  const store = openStore(file);
  try {
    await store.list("workspace");
    return { store, warning: null };
  } catch (error) {
    const aside = `${file}.damaged-${Date.now()}`;
    await rename(file, aside);
    const warning = `the parcel memory was damaged and starts empty; the old file is ${aside} (${error.message})`;
    warn(warning);
    return { store: openStore(file), warning };
  }
}

export function openParcelMemory(file, { warn = console.warn } = {}) {
  let opened;
  const open = () => {
    opened ??= load(file, warn);
    return opened;
  };

  async function remember({ repo, kind, text }) {
    if (typeof repo !== "string" || repo === "") throw new TypeError("a note needs a repository");
    if (!KINDS.has(kind)) throw new TypeError(`unknown note kind: ${kind}`);
    if (!isNote(text)) throw new TypeError(`a note is one line of at most ${MAX_TEXT} characters with no mention`);
    const { store } = await open();
    const { id, createdAt, updatedAt, ...record } = createMemoryRecord({
      scope: "workspace", workspaceId: repo, content: text, tags: [kind], importance: 0.5,
    });
    await store.put(record);
  }

  async function notesFor(repo) {
    const { store } = await open();
    const records = await store.list("workspace");
    const newestFirst = records
      .filter((record) => record.workspaceId === repo && isNote(record.content))
      .reverse()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return [...new Set(newestFirst.map((record) => record.content))].slice(0, MAX_NOTES);
  }

  return { remember, notesFor, warning: async () => (await open()).warning };
}
