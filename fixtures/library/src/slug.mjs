const SPECIAL = { ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ł: "l" };

export function slugify(title) {
  return String(title)
    .toLowerCase()
    .replace(/[ßæœøđł]/g, (letter) => SPECIAL[letter])
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-");
}
