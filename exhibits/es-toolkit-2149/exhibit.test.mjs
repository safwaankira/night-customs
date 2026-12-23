import { test, expect } from "vitest";
import { Semaphore } from "./promise/index.ts";

test("serialized form of a Semaphore with one waiting acquire", () => {
  const semaphore = new Semaphore(1);

  semaphore.acquire();
  semaphore.acquire();

  const data = JSON.parse(JSON.stringify(semaphore));

  expect(data).toEqual({ capacity: 1, available: 0, deferredTasks: [null] });
});
