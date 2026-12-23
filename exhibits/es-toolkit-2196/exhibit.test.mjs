import { describe, expect, it } from "vitest";
import * as sets from "./set/index.ts";
import * as maps from "./map/index.ts";

class SortedSet extends Set {
  *[Symbol.iterator]() {
    yield* Array.from(super.values()).sort();
  }
}

class SortedMap extends Map {
  *[Symbol.iterator]() {
    yield* Array.from(super.entries()).sort();
  }
}

describe("reduce on collections with their own iteration order", () => {
  it("visits a Set subclass in the order of its iterator", () => {
    const set = new SortedSet(["c", "a", "b"]);

    expect(sets.reduce(set, (acc, value) => acc + value, "")).toBe("abc");
  });

  it("visits a Map subclass in the order of its iterator", () => {
    const map = new SortedMap([["b", 2], ["a", 1]]);

    expect(maps.reduce(map, (acc, value, key) => acc + key, "")).toBe("ab");
  });
});
