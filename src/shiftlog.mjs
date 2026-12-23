import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const istClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function formatLogLine(date, message) {
  const utc = date.toISOString().slice(0, 19).replace("T", " ");
  const flat = String(message).replaceAll(/\r\n|[\r\n\u2028\u2029]/g, " ");
  return `${utc} UTC | ${istClock.format(date)} IST | ${flat}`;
}

// `echo` may be a function or a writable stream such as process.stdout.
function send(echo, text) {
  if (typeof echo === "function") echo(text);
  else echo?.write(`${text}\n`);
}

export function createShiftLog(file, { now = () => new Date(), echo } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  return {
    line(message) {
      const text = formatLogLine(now(), message);
      appendFileSync(file, `${text}\n`);
      send(echo, text);
    },
  };
}

export function startHeartbeat({
  log,
  describe,
  everyMs = 240000,
  setTimer = setInterval,
  clearTimer = clearInterval,
}) {
  const beat = () => {
    let status;
    try {
      status = describe();
    } catch (error) {
      // A broken status must not take the shift down, but it has to be visible.
      status = `status unavailable (${error?.message ?? error})`;
    }
    log.line(`heartbeat: ${status}`);
  };
  const timer = setTimer(beat, everyMs);
  timer?.unref?.();
  return () => clearTimer(timer);
}
