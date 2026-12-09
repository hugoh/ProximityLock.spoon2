// @ts-check
// Seconds since the last keyboard or mouse event, as macOS reports it.

const IDLE_TIME = /"HIDIdleTime"\s*=\s*(\d+)/;
const NANOSECONDS = 1e9;

/** @returns {Promise<number>} rejects if the time cannot be read */
async function idleSeconds() {
  const { stdout } = await hs.task.runAsync("/usr/sbin/ioreg", [
    "-c",
    "IOHIDSystem",
  ]);
  const found = IDLE_TIME.exec(stdout);
  if (!found) throw new Error("no HIDIdleTime in ioreg output");
  return Number(found[1]) / NANOSECONDS;
}

module.exports = { idleSeconds };
