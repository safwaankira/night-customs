// A pull request whose own tests expect the new value meant to change it, so it is not seized.
const TEST_FOLDER = /(?:^|\/)(?:test|tests|spec|__tests__)\//;
const TEST_FILE = /\.(?:test|spec)\.[^/]*$/;
const PLAIN_VALUES = new Set(["true", "false", "null", "undefined", "{}", "[]"]);
const MIN_LENGTH = 3;

const isTestPath = (path) => TEST_FOLDER.test(path) || TEST_FILE.test(path);

function isTestSection(section) {
  const header = section.split("\n", 1)[0];
  if (!header.startsWith("diff --git ")) return false;
  return header.slice("diff --git ".length).replaceAll('"', "").split(" ").some(isTestPath);
}

export function testDiffOf(diff) {
  return String(diff ?? "").split(/^(?=diff --git )/m).filter(isTestSection).join("");
}

function normalise(text) {
  return text
    .replaceAll(/['`]/g, '"')
    .replaceAll(/\s+/g, "")
    .replaceAll("Object{", "{")
    .replaceAll("Array[", "[")
    .replaceAll(/"(\w+)":/g, "$1:")
    .replaceAll(",]", "]")
    .replaceAll(",}", "}");
}

export function contradictsOwnTests({ testDiff = "", failures = [] } = {}) {
  const added = normalise(String(testDiff)
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1))
    .join("\n"));
  const expected = failures.find(({ actual }) => {
    // A long value was cut short by the reporter; what is left of it is still compared.
    const value = normalise(String(actual ?? "").split("…", 1)[0]);
    return value.length >= MIN_LENGTH && !PLAIN_VALUES.has(value) && added.includes(value);
  });
  return expected
    ? { contradicts: true, reason: "the PR's own tests expect the new behaviour" }
    : { contradicts: false, reason: null };
}
