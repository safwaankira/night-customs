#!/usr/bin/env node
const COMMANDS = {
  shift: "../src/shift.mjs",
  watch: "../src/watchman.mjs",
  unplug: "../src/unplug.mjs",
  report: "../src/report.mjs",
};

const [name, ...args] = process.argv.slice(2);
if (Object.hasOwn(COMMANDS, name ?? "")) {
  const { main } = await import(COMMANDS[name]);
  process.exitCode = await main(args);
} else {
  console.error(`usage: night-customs <${Object.keys(COMMANDS).join("|")}> [flags]`);
  process.exitCode = 1;
}
