const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

function clamp(value, low, high) {
  return Math.min(Math.max(Math.trunc(value) || low, low), high);
}

export function paginate(items, { page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  const size = clamp(pageSize, 1, MAX_PAGE_SIZE);
  const current = clamp(page, 1, Number.MAX_SAFE_INTEGER);
  const start = (current - 1) * size;
  return {
    items: items.slice(start, start + size),
    page: current,
    pageSize: size,
    total: items.length,
    totalPages: Math.ceil(items.length / size),
  };
}
