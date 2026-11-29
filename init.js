// @ts-check
const { name } = require("./spoon.json");
const { createMenubar, STATUS } = require("./lib/menubar.js");
const { createPicker } = require("./lib/picker.js");
const { createGroup } = require("./lib/presence.js");
const { createScanner } = require("./lib/scanner.js");
const { createWarning } = require("./lib/warning.js");

const SAVED = `${name}.devices`;
const SETTINGS = [
  "devices",
  "lockThreshold",
  "lockDelay",
  "missTimeout",
  "strongMissTimeout",
  "lockWhen",
  "lockWarning",
  "onAway",
  "showMenubar",
  "verbose",
];
/** A gap this long between one-second ticks means the Mac slept. */
const SUSPEND_GAP = 10;
/** The wake event and the gap seen by the ticker report the same sleep. */
const WAKE_DEDUPE = 5;
const LONG_GAP = 10;
// From hs.distributednotifications, not hs.power, whose lock events macOS holds
// back while Hammerspoon is inactive.
const SCREEN_LOCKED = "com.apple.screenIsLocked";
const SCREEN_UNLOCKED = "com.apple.screenIsUnlocked";

const log = {
  debug: (/** @type {string} */ text) => {
    if (ProximityLock.verbose) console.debug(`[${name}] ${text}`);
  },
  info: (/** @type {string} */ text) => console.info(`[${name}] ${text}`),
  warn: (/** @type {string} */ text) => console.warn(`[${name}] ${text}`),
  error: (/** @type {string} */ text) => console.error(`[${name}] ${text}`),
};
const now = () => hs.timer.secondsSinceEpoch();

/** @type {ProximityGroup | null} set while locking is on */
let group = null;
/** @type {HSTimer | null} */
let ticker = null;
let lastTick = 0;
let wokeAt = 0;
let restartedAt = 0;
let screenLocked = false;

const onScreenLocked = () => {
  screenLocked = true;
};
const onScreenUnlocked = () => {
  screenLocked = false;
};

/** @param {string} message @param {number} seconds */
const notify = (message, seconds) => {
  hs.ui.alert(message).duration(seconds).show();
};

/**
 * Locks the Mac when your Bluetooth LE devices go out of range.
 * @namespace ProximityLock
 */
const ProximityLock = {
  /**
   * Devices to track, as text matched against each one's advertised name or
   * identifier, ignoring case. A list chosen with `chooseDevices()` takes over.
   * @type {string[]}
   */
  devices: [],
  /** Smoothed RSSI in dBm under which a device counts as far away. */
  lockThreshold: -75,
  /** Seconds under `lockThreshold` before a device counts as away. */
  lockDelay: 10,
  /** Seconds without an advertisement before a device counts as away. */
  missTimeout: 60,
  /** The same, for a device last heard at or above `lockThreshold`. */
  strongMissTimeout: 180,
  /** "any" locks when one device is away; "all" only when every one is. */
  lockWhen: "any",
  /** Seconds of countdown, during which Esc cancels the lock; 0 for none. */
  lockWarning: 3,
  /** Locks the Mac; replace to do something else. */
  onAway: () => hs.power.lockScreen(),
  /** Show a padlock with the status while locking is on. */
  showMenubar: true,
  /** Log every sample. */
  verbose: false,

  /** What `bindHotkeys()` can bind. */
  bindings: {
    toggle: () => void ProximityLock.toggle(),
    cancelLock: () => void ProximityLock.cancelLock(),
  },

  /**
   * Sets any of the properties above.
   * @param {object} options
   */
  configure(options) {
    for (const [key, value] of Object.entries(options)) {
      if (!SETTINGS.includes(key)) {
        throw new Error(`${name}: unknown setting '${key}'`);
      }
      Object.assign(ProximityLock, { [key]: value });
    }
    return ProximityLock;
  },

  /** Called by `hs.spoons.load()`: follows whether the screen is locked. */
  init() {
    // Run again on every load, so leave before joining.
    hs.distributednotifications.off(SCREEN_LOCKED, onScreenLocked);
    hs.distributednotifications.off(SCREEN_UNLOCKED, onScreenUnlocked);
    hs.distributednotifications.on(SCREEN_LOCKED, onScreenLocked);
    hs.distributednotifications.on(SCREEN_UNLOCKED, onScreenUnlocked);
  },

  /** The devices tracked: those last chosen, or else `devices`. */
  deviceList() {
    /** @type {TrackedDevices} */
    const list =
      hs.userdefaults.get(SAVED) ??
      ProximityLock.devices.map((needle) => ({ needle, label: needle }));
    return list;
  },

  /**
   * Listens for a few seconds, then shows the named devices in range. Selecting
   * one tracks it, or stops tracking it. Locking restarts with the new list when
   * the chooser is dismissed.
   * @param {Function} [onClose]
   */
  chooseDevices(onClose) {
    void picker.choose((changed) => {
      if (changed) devicesChanged();
      onClose?.();
    });
    return ProximityLock;
  },

  /** Whether locking is on. */
  isRunning: () => group !== null,

  /** Starts locking; with no devices, asks you to choose some first. */
  start() {
    const tracked = ProximityLock.deviceList();
    if (!tracked.length) {
      log.warn("no devices to track; opening the device picker");
      return ProximityLock.chooseDevices(() => {
        if (ProximityLock.deviceList().length) ProximityLock.start();
      });
    }
    ProximityLock.stop();
    const { lockThreshold, lockDelay, missTimeout } = ProximityLock;
    group = createGroup(
      {
        lockThreshold,
        lockDelay,
        missTimeout,
        strongMissTimeout: ProximityLock.strongMissTimeout,
        lockWhen: ProximityLock.lockWhen,
        log: log.debug,
        onAway: (reason) => {
          log.info(`Away: ${reason}`);
          warning.begin();
        },
        onReturn: (reason) => log.info(`Back: ${reason}`),
      },
      tracked,
      now(),
    );
    if (!hs.permissions.checkBluetooth()) {
      log.warn("Bluetooth is not allowed yet; asking");
      void hs.permissions.requestBluetooth();
    }
    lastTick = now();
    wokeAt = restartedAt = 0;
    ticker = hs.timer.doEvery(1, tick);
    hs.power.on("systemDidWake", onWake);
    scanner.start();
    refreshMenubar();
    log.info(
      `started: tracking ${tracked.map((d) => d.label).join(", ")} (lock when ${ProximityLock.lockWhen} is away); locks under ${lockThreshold} dBm for ${lockDelay}s or after ${missTimeout}s of silence`,
    );
    return ProximityLock;
  },

  /** Stops locking, and scanning with it. */
  stop() {
    warning.end();
    if (group) {
      log.info("stopped");
      hs.power.off("systemDidWake", onWake);
    }
    ticker?.stop();
    ticker = null;
    scanner.stop();
    group = null;
    menubar.remove();
    return ProximityLock;
  },

  /**
   * Turns locking on or off, doing nothing if it is already so. For automation,
   * such as a MacWatcher Wi-Fi hook that turns it off at home.
   * @param {boolean} on
   */
  setRunning(on) {
    if (on && !group) ProximityLock.start();
    else if (!on && group) ProximityLock.stop();
    return ProximityLock;
  },

  /** Flips locking on or off, with an alert. */
  toggle() {
    ProximityLock.setRunning(!group);
    notify(`ProximityLock ${group ? "on" : "off"}`, 2);
    return ProximityLock;
  },

  /**
   * Cancels a lock that is counting down, and reassesses from scratch.
   * @returns {boolean} true if there was a countdown
   */
  cancelLock: () => warning.cancel(),
};

const warning = createWarning(log, {
  seconds: () => ProximityLock.lockWarning,
  lock: () => ProximityLock.onAway(),
  stillAway: () => group?.status() === "away",
  screenLocked: () => screenLocked,
  rearm: () => group?.rearm(now()),
});

const scanner = createScanner(log, ({ id, name: heardName, rssi }) => {
  if (!group) return;
  const at = now();
  const matched = group.feedReading(at, id, heardName, rssi);
  if (!matched) return;
  const { silent } = matched;
  if (restartedAt) {
    log.info(`Readings resumed ${Math.round(at - restartedAt)}s after restart`);
    restartedAt = 0;
  } else if (silent >= LONG_GAP) {
    log.info(`Readings resumed after ${Math.round(silent)}s of silence`);
  }
  if (matched.first) log.info(`Device found: ${heardName || id} (${rssi} dBm)`);
});

const menubar = createMenubar(() => {
  const status = group ? group.status() : "searching";
  return [
    { title: `Status: ${STATUS[status]}`, disabled: true },
    ...(group?.describe(now()) ?? []).map((title) => ({
      title,
      disabled: true,
    })),
    { title: "-" },
    {
      title: "Add or remove devices…",
      fn: () => void ProximityLock.chooseDevices(),
    },
    { title: "Turn off", fn: ProximityLock.bindings.toggle },
  ];
});

const picker = createPicker({
  tracked: () => ProximityLock.deviceList(),
  save: (tracked) => hs.userdefaults.set(SAVED, tracked),
  listen: (seconds) => scanner.listen(seconds),
  notify,
});

function refreshMenubar() {
  if (group && ProximityLock.showMenubar) menubar.show(group.status());
}

function devicesChanged() {
  const labels = ProximityLock.deviceList().map((d) => d.label);
  log.info(`tracked devices: ${labels.join(", ") || "none"}`);
  if (!labels.length) ProximityLock.stop();
  else if (group) ProximityLock.start();
}

// Scanning goes quiet across sleep, and silence during sleep says nothing about
// the device, so neither does a verdict reached from it: start over.
function onWake() {
  const at = now();
  if (!group || at - wokeAt < WAKE_DEDUPE) return;
  wokeAt = at;
  log.info("woke from sleep; restarting the scan");
  warning.end();
  group.rearm(at);
  scanner.restart();
}

// A timer stops for good when its callback throws, which would end all locking.
function tick() {
  try {
    const at = now();
    const gap = at - lastTick;
    lastTick = at;
    if (gap > SUSPEND_GAP) return onWake();
    if (!group) return;
    group.tick(at);
    if (scanner.checkStall(group.lastSeen())) restartedAt = at;
    refreshMenubar();
  } catch (error) {
    log.error(`tick failed: ${error}`);
  }
}

module.exports = ProximityLock;
