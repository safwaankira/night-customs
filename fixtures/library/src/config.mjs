function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mergeValue(current, next) {
  if (Array.isArray(current) && Array.isArray(next)) {
    return [...current, ...next];
  }
  if (isPlainObject(current) && isPlainObject(next)) {
    return mergeConfig(current, next);
  }
  return next;
}

export function mergeConfig(defaults, overrides = {}) {
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(overrides)) {
    merged[key] = mergeValue(merged[key], value);
  }
  return merged;
}
