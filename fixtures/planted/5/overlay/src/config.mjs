function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mergeValue(current, next) {
  if (Array.isArray(next)) {
    return [...next];
  }
  if (isPlainObject(current) && isPlainObject(next)) {
    return merge(current, next);
  }
  return next;
}

function merge(defaults, overrides) {
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(overrides)) {
    merged[key] = mergeValue(merged[key], value);
  }
  return merged;
}

function deepFreeze(value) {
  if (Array.isArray(value) || isPlainObject(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export function mergeConfig(defaults, overrides = {}) {
  // Copy first so freezing never touches the caller's own objects.
  return deepFreeze(structuredClone(merge(defaults, overrides)));
}
