// Compiled once instead of on every call.
const UNWANTED = /[^a-z0-9\s\p{P}\p{S}]+/gu;
const SEPARATORS = /[^a-z0-9]+/;

export function slugify(title) {
  return String(title)
    .toLowerCase()
    .replace(UNWANTED, "")
    .split(SEPARATORS)
    .filter(Boolean)
    .join("-");
}
