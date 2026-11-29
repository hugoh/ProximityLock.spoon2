// @ts-check
// Smooths noisy BLE RSSI with a Kalman filter, then decides away or present with
// dwell timers and hysteresis. Time is passed in; nothing here touches `hs`.

// Kalman filter noise, chosen for a phone at a desk (readings every 1-3 s, about
// ±5 dB of jitter) rather than tuned against recorded data:
//   q, process variance in dB² per second: how fast the real signal may drift.
//      Raise it to follow movement faster, lower it to smooth more.
//   r, measurement variance in dB²: how noisy one reading is.
// Mostly q/r matters. 4/25 and 0.25/25 settle in about 3 s and 10 s, against
// about 5 s for 1/25.
const NOISE = { q: 1, r: 25 };

const DEFAULTS = {
  lockThreshold: -75,
  returnHysteresis: 8,
  lockDelay: 10,
  returnDelay: 3,
  missTimeout: 60,
  strongMissTimeout: 180,
  lockWhen: "any",
};

// CoreBluetooth often reports one advertisement twice in the same instant;
// counting both would double its weight.
const DUPLICATE_WINDOW = 0.1;

/**
 * @typedef {Partial<typeof DEFAULTS> & {
 *   log?: (message: string) => void,
 *   onAway?: (reason: string) => void,
 *   onReturn?: (reason: string) => void,
 * }} Options
 */
/** @typedef {{needle: string, label: string}} Tracked */
/** @typedef {{id: string, name: string, rssi: number}} Nearby */

const round = (/** @type {number} */ value) => Math.round(value);

/**
 * One device's state.
 * @param {Options} options
 * @param {number} now
 */
function createEngine(options, now) {
  const settings = { ...DEFAULTS, ...options };
  const log = settings.log ?? (() => {});
  /** @type {"present" | "away"} */
  let state = "present";
  /** @type {number | null} */
  let estimate = null;
  let variance = 0;
  let lastSeen = now;
  /** @type {number | null} */
  let lastSample = null;
  /** @type {number | null} */
  let weakSince = null;
  /** @type {number | null} */
  let strongSince = null;
  let silenceBucket = 0;

  const smoothed = () => (estimate ?? 0).toFixed(1);

  // For when nothing was listening: the silence says nothing about the device,
  // and the old estimate is stale, so both start over.
  /** @param {number} at */
  function resetSilence(at) {
    lastSeen = at;
    lastSample = estimate = weakSince = strongSince = null;
    silenceBucket = 0;
    log("silence clock and estimate reset");
  }

  // A device last heard strong may just have stopped advertising while close,
  // so it gets longer than one that was fading out, or never heard.
  const silenceLimit = () =>
    estimate !== null && estimate >= settings.lockThreshold
      ? settings.strongMissTimeout
      : settings.missTimeout;

  /**
   * Whether a condition has held for `delay`, logging when it begins and ends.
   * @param {number | null} since @param {boolean} holds @param {number} at
   * @param {number} delay @param {string} what
   * @returns {[number | null, boolean]} since when it holds, and long enough
   */
  function dwell(since, holds, at, delay, what) {
    if (!holds) {
      if (since !== null) {
        log(`${what} ended after ${round(at - since)}s (est=${smoothed()})`);
      }
      return [null, false];
    }
    if (since === null) {
      log(
        `${what} began (est=${smoothed()}); acts in ${delay}s unless it ends`,
      );
    }
    const start = since ?? at;
    return [start, at - start >= delay];
  }

  /**
   * @param {"present" | "away"} next
   * @param {((reason: string) => void) | undefined} callback
   * @param {string} reason
   */
  function transition(next, callback, reason) {
    state = next;
    weakSince = strongSince = null;
    log(`${next}: ${reason}`);
    callback?.(reason);
  }

  return {
    get state() {
      return state;
    },
    get estimate() {
      return estimate;
    },
    get lastSeen() {
      return lastSeen;
    },

    // Variance grows with the time since the last sample, so the first reading
    // after a gap is trusted more than one in a steady stream.
    /** @param {number} at @param {number} rssi */
    feed(at, rssi) {
      if (lastSample !== null && at - lastSample < DUPLICATE_WINDOW) {
        log(`sample rssi=${rssi} ignored (duplicate)`);
        lastSeen = at;
        return;
      }
      if (estimate === null || lastSample === null) {
        estimate = rssi;
        variance = NOISE.r;
        log(`sample rssi=${rssi} est=${smoothed()} (first sample)`);
      } else {
        const gap = at - lastSample;
        const predicted = variance + NOISE.q * gap;
        const gain = predicted / (predicted + NOISE.r);
        estimate += gain * (rssi - estimate);
        variance = (1 - gain) * predicted;
        log(
          `sample rssi=${rssi} est=${smoothed()} gain=${gain.toFixed(2)} gap=${gap.toFixed(1)}s`,
        );
      }
      lastSample = lastSeen = at;
    },

    /** @param {number} at */
    tick(at) {
      const fresh = at - lastSeen < silenceLimit();
      if (state === "present") {
        const bucket = Math.floor((at - lastSeen) / 5);
        if (bucket > 0 && bucket !== silenceBucket) {
          log(`no sample for ${bucket * 5}s (locks at ${silenceLimit()}s)`);
        }
        silenceBucket = bucket;
        const weak = estimate !== null && estimate < settings.lockThreshold;
        if (!fresh) {
          transition(
            "away",
            settings.onAway,
            `no sample for ${round(at - lastSeen)}s`,
          );
          return;
        }
        const [since, due] = dwell(
          weakSince,
          weak,
          at,
          settings.lockDelay,
          "weak signal",
        );
        weakSince = since;
        if (due) {
          transition(
            "away",
            settings.onAway,
            `weak signal: est ${smoothed()} under ${settings.lockThreshold} for ${settings.lockDelay}s`,
          );
        }
        return;
      }
      const back = settings.lockThreshold + settings.returnHysteresis;
      const strong = fresh && estimate !== null && estimate > back;
      const [since, due] = dwell(
        strongSince,
        strong,
        at,
        settings.returnDelay,
        "strong signal",
      );
      strongSince = since;
      if (due) {
        transition(
          "present",
          settings.onReturn,
          `strong signal: est ${smoothed()} over ${back} for ${settings.returnDelay}s`,
        );
      }
    },

    resetSilence,

    /** Starts over, as if just switched on. Used after a cancelled lock. */
    rearm(/** @type {number} */ at) {
      resetSilence(at);
      state = "present";
    },

    /** @returns {"searching" | "present" | "away"} */
    status: () =>
      state === "present" && estimate === null ? "searching" : state,

    /** The signal for the menu, or why there is none. */
    signalText(/** @type {number} */ at) {
      if (estimate === null) {
        return state === "away" ? "away, no readings" : "searching";
      }
      const text = `≈${round(estimate)} dBm, seen ${round(at - lastSeen)}s ago`;
      return state === "away" ? `${text}, away` : text;
    },
  };
}

/**
 * Whether a needle is part of a device's identifier or name, ignoring case.
 * @param {string} needle @param {string} id @param {string} [name]
 */
function matches(needle, id, name = "") {
  const lower = needle.toLowerCase();
  return (
    lower !== "" &&
    (id.toLowerCase().includes(lower) || name.toLowerCase().includes(lower))
  );
}

/** How many identifiers a group remembers having matched. */
const MAX_BOUND = 200;

/**
 * Several devices, one decision, set by `lockWhen`: "any" locks as soon as one
 * is away and re-arms once all are back; "all" locks only when every one is away
 * and re-arms as soon as one is back.
 * @param {Options} options
 * @param {(string | Tracked)[]} tracked
 * @param {number} now
 */
function createGroup(options, tracked, now) {
  const settings = { ...DEFAULTS, ...options };
  const { lockWhen } = settings;
  if (lockWhen !== "any" && lockWhen !== "all") {
    throw new Error(`lockWhen must be "any" or "all", not ${lockWhen}`);
  }
  /** @type {"present" | "away"} */
  let state = "present";

  const devices = tracked.map((entry) => {
    const needle = typeof entry === "string" ? entry : entry.needle;
    const device = {
      needle,
      lowerNeedle: needle.toLowerCase(),
      label: typeof entry === "string" ? needle : entry.label,
      lastReason: "",
      engine: createEngine(
        {
          ...options,
          log: options.log && ((m) => options.log?.(`${device.label}: ${m}`)),
          onAway: (reason) => deviceAway(device, reason),
          onReturn: (reason) => deviceBack(device, reason),
        },
        now,
      ),
    };
    return device;
  });

  /** @param {(typeof devices)[number]} device @param {string} reason */
  function deviceAway(device, reason) {
    device.lastReason = reason;
    if (state !== "present") return;
    if (lockWhen === "all" && devices.some((d) => d.engine.state !== "away")) {
      return;
    }
    state = "away";
    let why = reason;
    if (devices.length > 1) {
      why =
        lockWhen === "all"
          ? `all devices away: ${devices.map((d) => `${d.label} (${d.lastReason})`).join("; ")}`
          : `${device.label} away: ${reason}`;
    }
    options.onAway?.(why);
  }

  /** @param {(typeof devices)[number]} device @param {string} reason */
  function deviceBack(device, reason) {
    if (state !== "away") return;
    if (
      lockWhen === "any" &&
      devices.some((d) => d.engine.state !== "present")
    ) {
      return;
    }
    state = "present";
    options.onReturn?.(`${device.label}: ${reason}`);
  }

  // Many devices advertise a name only now and then. Once an identifier has
  // matched, its readings keep going to that device without one.
  /** @type {Map<string, (typeof devices)[number]>} */
  const bound = new Map();
  const lastSeen = () => Math.max(0, ...devices.map((d) => d.engine.lastSeen));

  /** @param {string} id @param {string} name */
  function find(id, name) {
    const known = bound.get(id);
    if (known) return known;
    const lowerID = id.toLowerCase();
    const lowerName = name.toLowerCase();
    const found = devices.find(
      (d) =>
        d.lowerNeedle !== "" &&
        (lowerID.includes(d.lowerNeedle) || lowerName.includes(d.lowerNeedle)),
    );
    if (found) {
      if (bound.size >= MAX_BOUND)
        bound.delete(bound.keys().next().value ?? "");
      bound.set(id, found);
    }
    return found;
  }

  return {
    devices,

    /**
     * Gives a reading to the first device it matches.
     * @param {number} at @param {string} id @param {string} name
     * @param {number} rssi
     * @returns {{first: boolean, silent: number} | null} null when no device
     *   matches; `first` for a device's first reading since it was last reset;
     *   `silent` the seconds since any device was last heard
     */
    feedReading(at, id, name, rssi) {
      const device = find(id, name);
      if (!device) return null;
      const silent = at - lastSeen();
      if (name) device.label = name;
      const first = device.engine.estimate === null;
      device.engine.feed(at, rssi);
      return { first, silent };
    },

    tick(/** @type {number} */ at) {
      for (const device of devices) device.engine.tick(at);
    },
    resetSilence(/** @type {number} */ at) {
      for (const device of devices) device.engine.resetSilence(at);
    },
    rearm(/** @type {number} */ at) {
      state = "present";
      for (const device of devices) device.engine.rearm(at);
    },
    lastSeen,

    /** @returns {"searching" | "present" | "away"} */
    status() {
      if (state === "away") return "away";
      const present = devices.filter((d) => d.engine.status() === "present");
      const enough =
        lockWhen === "all"
          ? present.length > 0
          : present.length === devices.length;
      return enough ? "present" : "searching";
    },

    /** Menu lines: each device's signal, then the limits. */
    describe(/** @type {number} */ at) {
      const lines = devices.map(
        (d) => `${d.label}: ${d.engine.signalText(at)}`,
      );
      if (devices.length > 1) {
        lines.push(
          lockWhen === "all"
            ? "Locks only when every device is away"
            : "Locks as soon as any device is away",
        );
      }
      lines.push(
        `Locks under ${settings.lockThreshold} dBm for ${settings.lockDelay}s, or after ${settings.missTimeout}s of silence (${settings.strongMissTimeout}s if last heard strong)`,
        `Back over ${settings.lockThreshold + settings.returnHysteresis} dBm for ${settings.returnDelay}s`,
      );
      return lines;
    },
  };
}

/**
 * Rows for the device picker. Unnamed devices, mostly beacons, are hidden unless
 * tracked, and tracked devices that were not heard are kept so they can be
 * removed.
 * @param {Tracked[]} tracked
 * @param {Nearby[]} nearby strongest first
 */
function pickerChoices(tracked, nearby) {
  const rows = [];
  for (const { id, name, rssi } of nearby) {
    const isTracked = tracked.some((entry) => matches(entry.needle, id, name));
    if (!name && !isTracked) continue;
    rows.push({
      kind: "device",
      id,
      name,
      needle: id,
      tracked: isTracked,
      text: `${isTracked ? "✓ " : ""}${name || id}`,
      subText: `${rssi} dBm · ${id}`,
    });
  }
  for (const entry of tracked) {
    if (nearby.some((d) => matches(entry.needle, d.id, d.name))) continue;
    rows.push({
      kind: "saved",
      id: "",
      name: "",
      needle: entry.needle,
      tracked: true,
      text: `✓ ${entry.label}`,
      subText: "not nearby",
    });
  }
  return rows;
}

/**
 * The tracked list after selecting a row: a tracked row is removed, any other is
 * added by identifier, which unlike a name is stable on one Mac.
 * @param {Tracked[]} tracked
 * @param {{kind: string, id: string, name: string, needle?: string, tracked: boolean}} choice
 * @returns {Tracked[]}
 */
function toggleDevice(tracked, choice) {
  if (!choice.tracked) {
    return [...tracked, { needle: choice.id, label: choice.name || choice.id }];
  }
  return tracked.filter((entry) =>
    choice.kind === "saved"
      ? entry.needle !== choice.needle
      : !matches(entry.needle, choice.id, choice.name),
  );
}

module.exports = {
  createEngine,
  createGroup,
  matches,
  pickerChoices,
  toggleDevice,
};
