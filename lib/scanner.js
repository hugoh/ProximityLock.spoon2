// @ts-check
// Runs BLE scans back to back. A scan in Hammerspoon always ends on a timer, so
// continuous listening means starting the next one as each finishes.

const SCAN_SECONDS = 60;
const RETRY_SECONDS = 5;
// A phone that is fine leaves gaps of up to about 18 s, so restarting any sooner
// would often restart a working scan.
const STALL_SECONDS = 30;
const DEAF_SECONDS = 10;
const MAX_DEAF_BACKOFF = 300;
const MAX_NAME = 64;
const MAX_REMEMBERED = 1000;

/** @typedef {{id: string, name: string, rssi: number}} Advertisement */

// Advertised names are untrusted.
/** @param {string} name */
const clean = (name) => name.replace(/\p{Cc}/gu, " ").slice(0, MAX_NAME);

const now = () => hs.timer.secondsSinceEpoch();

/**
 * @param {import("./types").Log} log
 * @param {(advertisement: Advertisement) => void} onAdvertisement
 */
function createScanner(log, onAdvertisement) {
  // Many devices, iPhones among them, send most advertisements without a name,
  // so the last name heard under an identifier is remembered.
  /** @type {Map<string, string>} */
  const names = new Map();
  let running = false;
  let generation = 0;
  /** @type {HSTimer | null} */
  let retry = null;
  let failure = "";
  let startedAt = 0;
  let heardAt = 0;
  let stalled = false;
  let deafRestarts = 0;

  // Least recently heard goes first, so a device that is still around keeps its name.
  /** @param {string} id @param {string} name */
  function remember(id, name) {
    names.delete(id);
    names.set(id, name);
    if (names.size > MAX_REMEMBERED) {
      names.delete(names.keys().next().value ?? "");
    }
  }

  /** @param {HSBluetoothPeripheral} peripheral */
  function read(peripheral) {
    const id = peripheral.identifier;
    const advertised = clean(
      peripheral.advertisement?.localName || peripheral.name || "",
    );
    const name = advertised || (names.get(id) ?? "");
    if (name) remember(id, name);
    const rssi = peripheral.rssi;
    if (rssi === null || rssi < -127 || rssi > 0) return null;
    return { id, name, rssi };
  }

  /** @param {any} peripheral */
  function onFound(peripheral) {
    heardAt = now();
    failure = "";
    const advertisement = read(peripheral);
    if (advertisement) onAdvertisement(advertisement);
  }

  function scan() {
    const current = ++generation;
    hs.bluetooth
      .scan({ seconds: SCAN_SECONDS, allowDuplicates: true })
      .then(() => {
        if (current !== generation) return;
        failure = "";
        scan();
      })
      .catch((error) => {
        if (current !== generation) return;
        if (String(error) !== failure) {
          failure = String(error);
          log.warn(`cannot scan, retrying: ${failure}`);
        }
        retry = hs.timer.doAfter(RETRY_SECONDS, scan);
      });
  }

  function halt() {
    generation++;
    retry?.stop();
    retry = null;
    if (hs.bluetooth.isScanning) hs.bluetooth.stopScan();
  }

  function restart() {
    halt();
    startedAt = now();
    scan();
  }

  return {
    start() {
      if (running) return;
      running = true;
      failure = "";
      stalled = false;
      deafRestarts = 0;
      heardAt = 0;
      hs.bluetooth.on("discovered", onFound);
      restart();
    },

    stop() {
      if (!running) return;
      running = false;
      hs.bluetooth.off("discovered", onFound);
      halt();
    },

    restart() {
      if (!running) return;
      stalled = false;
      restart();
    },

    /**
     * Restarts a scan that stopped delivering: once per stall, and again, waiting
     * twice as long each time, while it hears nothing at all. One that hears the
     * room but not the tracked device is left alone.
     * @param {number} lastReading when a tracked device was last heard
     * @returns {boolean} true if the scan was restarted
     */
    checkStall(lastReading) {
      if (!running || failure) return false;
      const at = now();
      const silent = at - lastReading;
      if (silent < STALL_SECONDS) {
        stalled = false;
        deafRestarts = 0;
        return false;
      }
      const deaf = at - heardAt >= DEAF_SECONDS;
      const wait = Math.min(
        STALL_SECONDS * 2 ** deafRestarts,
        MAX_DEAF_BACKOFF,
      );
      if (stalled && !(deaf && at - startedAt >= wait)) return false;
      if (stalled) deafRestarts++;
      stalled = true;
      log.warn(
        `no readings for ${Math.round(silent)}s; restarting the scan (${deaf ? "nothing heard at all" : "other devices heard"})`,
      );
      restart();
      return true;
    },

    /**
     * Every device heard over a few seconds, strongest first. Uses the running
     * scan if there is one.
     * @param {number} seconds
     * @returns {Promise<Advertisement[]>}
     */
    async listen(seconds) {
      /** @type {Map<string, Advertisement>} */
      const heard = new Map();
      /** @param {any} peripheral */
      const collect = (peripheral) => {
        const found = read(peripheral);
        if (!found) return;
        const best = Math.max(found.rssi, heard.get(found.id)?.rssi ?? -127);
        heard.set(found.id, { ...found, rssi: best });
      };
      hs.bluetooth.on("discovered", collect);
      try {
        if (running) {
          await new Promise((resolve) =>
            hs.timer.doAfter(seconds, () => resolve(null)),
          );
        } else {
          await hs.bluetooth.scan({ seconds, allowDuplicates: true });
        }
      } finally {
        hs.bluetooth.off("discovered", collect);
      }
      return [...heard.values()].sort((a, b) => b.rssi - a.rssi);
    },
  };
}

module.exports = { createScanner };
