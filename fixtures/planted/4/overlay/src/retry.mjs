const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retry(fn, { attempts = 3, delayMs = 0, sleep = wait, onRetry } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt < attempts) {
        onRetry?.(error, attempt);
        await sleep(delayMs * attempt);
      }
    }
  }
  return undefined;
}
