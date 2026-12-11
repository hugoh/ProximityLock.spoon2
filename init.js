// @ts-check
const { name } = require("./spoon.json");
const { applySettings, createLog, every } = require("./lib/vendor/hs2-kit.js");
const { createMenubar, STATUS } = require("./lib/menubar.js");
const { createPicker } = require("./lib/picker.js");
const { idleSeconds } = require("./lib/activity.js");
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
  "lockIdle",
  "lockWarning",
  "scanPause",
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

const log = createLog(name, { debug: () => RangeLock.verbose });
const now = () => hs.timer.secondsSinceEpoch();

/** @type {ProximityGroup | null} set while locking is on */
let group = null;
/** @type {HSTimer | null} */
let ticker = null;
let lastTick = 0;
let wokeAt = 0;
let restartedAt = 0;
let screenLocked = false;

// The spoon never unlocks, so nothing it hears while the screen is locked can
// matter: scanning pauses until it is unlocked, then starts over as after sleep.
const onScreenLocked = () => {
  screenLocked = true;
  if (group && ticker) {
    log.info("screen locked; scanning paused");
    pause();
  }
};
const onScreenUnlocked = () => {
  screenLocked = false;
  if (group && !ticker) {
    log.info("screen unlocked; scanning resumed");
    group.rearm(now());
    listen();
  }
};

/** @param {string} message @param {number} seconds */
const notify = (message, seconds) => {
  hs.ui.alert(message).duration(seconds).show();
};

/**
 * Locks the Mac when your Bluetooth LE devices go out of range.
 * @namespace RangeLock
 */
const RangeLock = {
  /**
   * Devices to track, as text matched against each one's advertised name or
   * identifier, ignoring case. Devices chosen with `chooseDevices()` are tracked too.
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
  /** Seconds without keyboard or mouse activity required before locking; 0 ignores activity. */
  lockIdle: 20,
  /** Seconds of countdown, during which Esc cancels the lock; 0 for none. */
  lockWarning: 3,
  /**
   * Seconds to rest between readings. 0 listens continuously; with 3, say, the
   * scan stops once a device is heard and starts again 3 seconds later, which
   * roughly halves the CPU time used, but gives a reading every few seconds instead
   * of every second. Locking takes a little longer to notice.
   */
  scanPause: 0,
  /** Show a padlock with the status while locking is on. */
  showMenubar: true,
  /** Log every sample. */
  verbose: false,

  /** What `bindHotkeys()` can bind. */
  bindings: {
    toggle: () => void RangeLock.toggle(),
    cancelLock: () => void RangeLock.cancelLock(),
  },

  /**
   * Sets any of the properties above.
   * @param {object} options
   */
  configure(options) {
    return applySettings(RangeLock, SETTINGS, options, name);
  },

  /**
   * Called by `hs.spoons.load()`: follows whether the screen is locked, as
   * scanning pauses while it is.
   */
  init() {
    // Run again on every load, so leave before joining.
    hs.distributednotifications.off(SCREEN_LOCKED, onScreenLocked);
    hs.distributednotifications.off(SCREEN_UNLOCKED, onScreenUnlocked);
    hs.distributednotifications.on(SCREEN_LOCKED, onScreenLocked);
    hs.distributednotifications.on(SCREEN_UNLOCKED, onScreenUnlocked);
  },

  /** The devices tracked: those in `devices`, then those chosen with the picker. */
  deviceList() {
    /** @type {TrackedDevices} */
    const list = RangeLock.devices.map((needle) => ({
      needle,
      label: needle,
    }));
    /** @type {TrackedDevices} */
    const saved = hs.userdefaults.get(SAVED) ?? [];
    for (const entry of saved) {
      const known = list.some(
        (d) => d.needle.toLowerCase() === entry.needle.toLowerCase(),
      );
      if (!known) list.push(entry);
    }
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
    return RangeLock;
  },

  /** Whether locking is on. */
  isRunning: () => group !== null,

  /** Starts locking; with no devices, asks you to choose some first. */
  start() {
    const tracked = RangeLock.deviceList();
    if (!tracked.length) {
      log.warn("no devices to track; opening the device picker");
      return RangeLock.chooseDevices(() => {
        if (RangeLock.deviceList().length) RangeLock.start();
      });
    }
    RangeLock.stop();
    const { lockThreshold, lockDelay, missTimeout } = RangeLock;
    group = createGroup(
      {
        lockThreshold,
        lockDelay,
        missTimeout,
        strongMissTimeout: RangeLock.strongMissTimeout,
        lockWhen: RangeLock.lockWhen,
        log: log.debug,
        onAway: (reason) => {
          log.info(`Away: ${reason}`);
          if (group) retryLock(group);
        },
        onReturn: (reason) => {
          holding = false;
          cancelIdleWait();
          log.info(`Back: ${reason}`);
        },
      },
      tracked,
      now(),
    );
    if (!hs.permissions.checkBluetooth()) {
      log.warn("Bluetooth is not allowed yet; asking");
      void hs.permissions.requestBluetooth();
    }
    wokeAt = restartedAt = 0;
    holding = false;
    cancelIdleWait();
    hs.power.on("systemDidWake", onWake);
    if (screenLocked) log.info("screen locked; scanning paused");
    else listen();
    refreshMenubar();
    log.info(
      `started: tracking ${tracked.map((d) => d.label).join(", ")} (lock when ${RangeLock.lockWhen} is away); locks under ${lockThreshold} dBm for ${lockDelay}s or after ${missTimeout}s of silence`,
    );
    return RangeLock;
  },

  /** Stops locking, and scanning with it. */
  stop() {
    pause();
    if (group) {
      log.info("stopped");
      hs.power.off("systemDidWake", onWake);
    }
    group = null;
    menubar.remove();
    return RangeLock;
  },

  /**
   * Turns locking on or off, doing nothing if it is already so. For automation,
   * such as a MacWatcher Wi-Fi hook that turns it off at home.
   * @param {boolean} on
   */
  setRunning(on) {
    if (on && !group) RangeLock.start();
    else if (!on && group) RangeLock.stop();
    return RangeLock;
  },

  /** Flips locking on or off, with an alert. */
  toggle() {
    RangeLock.setRunning(!group);
    notify(`RangeLock ${group ? "on" : "off"}`, 2);
    return RangeLock;
  },

  /**
   * Cancels a lock that is counting down, and reassesses from scratch.
   * @returns {boolean} true if there was a countdown
   */
  cancelLock: () => warning.cancel(),
};

const warning = createWarning(log, {
  seconds: () => RangeLock.lockWarning,
  lock: () => hs.power.lockScreen(),
  stillAway: () => group?.status() === "away",
  rearm: () => group?.rearm(now()),
});

/** Whether activity has been holding a lock the devices call for. */
let holding = false;
/** @type {HSTimer | null} the wait until the idle time may reach `lockIdle` */
let idleWait = null;

function cancelIdleWait() {
  idleWait?.stop();
  idleWait = null;
}

/** @param {ProximityGroup} current */
async function lockUnlessActive(current) {
  idleWait = null;
  const required = RangeLock.lockIdle;
  if (required > 0) {
    let idle = Infinity;
    try {
      idle = await idleSeconds();
    } catch (error) {
      log.error(`cannot read idle time, locking anyway: ${error}`);
    }
    if (!ticker || group !== current || current.status() !== "away") return;
    if (idle < required) {
      const message = `Away but active (${Math.round(idle)}s ago): holding the lock`;
      if (holding) log.debug(message);
      else log.info(message);
      holding = true;
      idleWait = hs.timer.doAfter(Math.max(1, Math.ceil(required - idle)), () =>
        retryLock(current),
      );
      return;
    }
    if (idle !== Infinity) {
      log.info(`Idle ${Math.round(idle)}s (${required}s needed): locking`);
    }
  }
  holding = false;
  warning.begin();
}

/** @param {ProximityGroup} current */
function retryLock(current) {
  lockUnlessActive(current).catch((error) =>
    log.error(`locking failed: ${error}`),
  );
}

const scanner = createScanner(
  log,
  ({ id, name: heardName, rssi }) => {
    if (!group) return false;
    const at = now();
    const matched = group.feedReading(at, id, heardName, rssi);
    if (!matched) return false;
    const { silent } = matched;
    if (restartedAt) {
      log.info(
        `Readings resumed ${Math.round(at - restartedAt)}s after restart`,
      );
      restartedAt = 0;
    } else if (silent >= LONG_GAP) {
      log.info(`Readings resumed after ${Math.round(silent)}s of silence`);
    }
    if (matched.first)
      log.info(`Device found: ${heardName || id} (${rssi} dBm)`);
    return true;
  },
  () => RangeLock.scanPause,
);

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
      fn: () => void RangeLock.chooseDevices(),
    },
    { title: "Turn off", fn: RangeLock.bindings.toggle },
  ];
});

const picker = createPicker({
  tracked: () => RangeLock.deviceList(),
  save: (tracked) => hs.userdefaults.set(SAVED, tracked),
  listen: (seconds) => scanner.listen(seconds),
  notify,
});

function refreshMenubar() {
  if (group && RangeLock.showMenubar) menubar.show(group.status());
}

/** Starts the ticker and the scan, which run while locking is on and the screen unlocked. */
function listen() {
  lastTick = now();
  ticker = every(1, tick, (error) => log.error(`tick failed: ${error}`));
  scanner.start();
}

/** Stops the ticker and the scan, and any lock under way. */
function pause() {
  warning.end();
  cancelIdleWait();
  holding = false;
  ticker?.stop();
  ticker = null;
  scanner.stop();
}

function devicesChanged() {
  const labels = RangeLock.deviceList().map((d) => d.label);
  log.info(`tracked devices: ${labels.join(", ") || "none"}`);
  if (!labels.length) RangeLock.stop();
  else if (group) RangeLock.start();
}

// Scanning goes quiet across sleep, and silence during sleep says nothing about
// the device, so neither does a verdict reached from it: start over.
function onWake() {
  const at = now();
  if (!group || !ticker || at - wokeAt < WAKE_DEDUPE) return;
  wokeAt = at;
  log.info("woke from sleep; restarting the scan");
  warning.end();
  cancelIdleWait();
  group.rearm(at);
  scanner.restart();
}

// A timer stops for good when its callback throws, which would end all locking.
function tick() {
  const at = now();
  const gap = at - lastTick;
  lastTick = at;
  if (gap > SUSPEND_GAP) return onWake();
  if (!group) return;
  group.tick(at);
  if (scanner.checkStall(group.lastSeen())) restartedAt = at;
  refreshMenubar();
}

module.exports = RangeLock;
