const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHs, loadSpoon } = require("hs2-mock");

const SAVED = "ProximityLock.devices";
const LOCKED = "com.apple.screenIsLocked";
const UNLOCKED = "com.apple.screenIsUnlocked";

function setup(t, { devices = ["Phone"], ...settings } = {}) {
  const { hs, ctl } = createHs();
  for (const name of [
    "NSLockLockedTemplate",
    "NSLockUnlockedTemplate",
    "NSRefreshTemplate",
  ])
    ctl.images.add(name);
  const console_ = {};
  for (const level of ["debug", "info", "warn", "error"]) {
    console_[level] = t.mock.method(console, level, () => {});
  }
  const logged = (level) =>
    console_[level].mock.calls.map((call) => call.arguments.join(" "));

  // Lets a test jump the clock, as sleeping does, without firing timers.
  let slept = 0;
  const { secondsSinceEpoch } = hs.timer;
  hs.timer.secondsSinceEpoch = () => secondsSinceEpoch() + slept;
  const sleep = (seconds) => {
    slept += seconds;
  };

  const spoon = loadSpoon(path.join(__dirname, ".."), hs);
  t.after(() => spoon.stop());
  spoon.configure({ devices, ...settings });

  const phone = (rssi, extra = {}) =>
    ctl.discover({ identifier: "AAAA-1", name: "Phone", rssi, ...extra });
  const other = () =>
    ctl.discover({ identifier: "ZZZZ-9", name: "Speaker", rssi: -50 });
  /** Advances a second at a time, with an advertisement before each. */
  const hear = async (seconds, rssi, extra) => {
    for (let i = 0; i < seconds; i++) {
      phone(rssi, extra);
      await ctl.advance(1);
    }
  };
  const goAway = async () => {
    await hear(20, -60);
    for (
      let i = 0;
      i < 40 && !logged("info").some((l) => /Away/.test(l));
      i++
    ) {
      await hear(1, -95);
    }
  };
  const bar = () => ctl.menubarItems.find((record) => !record.destroyed);
  const restarts = () =>
    logged("warn").filter((line) => line.includes("restarting the scan"));

  return {
    hs,
    ctl,
    spoon,
    logged,
    sleep,
    phone,
    other,
    hear,
    goAway,
    bar,
    restarts,
  };
}

test("scans back to back while running, and not once stopped", async (t) => {
  const { ctl, spoon, hs, hear } = setup(t);
  assert.equal(spoon.isRunning(), false);
  assert.equal(spoon.start(), spoon);
  assert.deepEqual(
    [ctl.scans[0].allowDuplicates, hs.bluetooth.isScanning],
    [true, true],
  );
  await hear(130, -60);
  assert.equal(ctl.scans.length, 3);
  spoon.stop();
  assert.equal(hs.bluetooth.isScanning, false);
  await ctl.advance(100);
  assert.equal(ctl.scans.length, 3);
});

test("locks after the countdown once the signal stays weak", async (t) => {
  const s = setup(t);
  s.spoon.start();
  await s.goAway();
  assert.equal(s.ctl.locks, 0);
  assert.equal(
    s.ctl.alerts.at(-1),
    "⚠️ ProximityLock: locking in 3… (Esc to cancel)",
  );
  await s.hear(3, -95);
  assert.equal(s.ctl.locks, 1);
  assert.deepEqual(s.ctl.alerts.slice(-2), [
    "⚠️ ProximityLock: locking in 2… (Esc to cancel)",
    "⚠️ ProximityLock: locking in 1… (Esc to cancel)",
  ]);
  assert.ok(s.ctl.shownAlerts.every((alert) => alert.closed));
  assert.equal(s.ctl.hotkeys.length, 0);
});

test("Esc cancels the countdown, and the assessment starts over", async (t) => {
  const s = setup(t);
  s.spoon.start();
  assert.equal(s.spoon.cancelLock(), false);
  await s.goAway();
  assert.equal(s.ctl.hotkeys[0].key, "escape");
  assert.equal(s.ctl.hotkeys[0].isEnabled(), true);
  s.ctl.hotkeys[0].onPressed();
  assert.equal(s.ctl.hotkeys.length, 0);
  await s.ctl.advance(5);
  assert.equal(s.ctl.locks, 0);
  await s.hear(20, -95);
  assert.equal(s.ctl.locks, 1);
});

test("skips the lock if the device is back by the end of the countdown", async (t) => {
  const s = setup(t, { lockWarning: 20 });
  s.spoon.start();
  await s.goAway();
  await s.hear(25, -45);
  assert.equal(s.ctl.locks, 0);
});

test("stop() mid-countdown cancels it and frees Esc", async (t) => {
  const s = setup(t);
  s.spoon.start();
  await s.goAway();
  s.spoon.stop();
  await s.ctl.advance(10);
  assert.equal(s.ctl.locks, 0);
  assert.equal(s.ctl.hotkeys.length, 0);
});

for (const [why, settings, prepare] of [
  ["the warning is off", { lockWarning: 0 }, () => {}],
  ["the screen is already locked", {}, (s) => s.ctl.notify(LOCKED)],
]) {
  test(`locks at once when ${why}`, async (t) => {
    const s = setup(t, settings);
    prepare(s);
    s.spoon.start();
    await s.goAway();
    assert.equal(s.ctl.locks, 1);
    assert.equal(s.ctl.hotkeys.length, 0);
  });
}

test("warns again once the screen has been unlocked", async (t) => {
  const s = setup(t);
  s.ctl.notify(LOCKED);
  s.ctl.notify(UNLOCKED);
  s.spoon.start();
  await s.goAway();
  assert.equal(s.ctl.locks, 0);
});

test("tries again when locking throws", async (t) => {
  let attempts = 0;
  const s = setup(t, {
    lockWarning: 0,
    onAway: () => {
      attempts++;
      throw new Error("boom");
    },
  });
  s.spoon.start();
  await s.goAway();
  assert.match(s.logged("error")[0], /boom/);
  await s.hear(20, -95);
  assert.ok(attempts > 1);
});

test("locks anyway when Esc cannot be set up", async (t) => {
  const s = setup(t);
  s.hs.hotkey.create = () => null;
  s.spoon.start();
  await s.goAway();
  assert.equal(s.ctl.locks, 1);
});

test("keeps matching advertisements that have no name", async (t) => {
  const s = setup(t);
  s.spoon.start();
  s.phone(-60);
  await s.hear(100, -60, { name: null });
  assert.equal(s.ctl.locks, 0);
  assert.match(s.bar().menu()[1].title, /^Phone: ≈-60 dBm, seen 1s ago/);
});

test("ignores an advertisement without a usable signal", (t) => {
  const s = setup(t);
  s.spoon.start();
  s.phone(127);
  s.phone(20);
  assert.equal(s.bar().menu()[1].title, "Phone: searching");
});

test("restarts a scan that goes quiet, once, while others are heard", async (t) => {
  const s = setup(t, { missTimeout: 1000, strongMissTimeout: 1000 });
  s.spoon.start();
  await s.hear(5, -60);
  for (let i = 0; i < 200; i++) {
    s.other();
    await s.ctl.advance(1);
  }
  assert.equal(s.restarts().length, 1);
  await s.hear(1, -60);
  assert.match(s.logged("info").join("\n"), /Readings resumed/);
});

test("keeps restarting a deaf scan, less and less often", async (t) => {
  const s = setup(t, { missTimeout: 2000, strongMissTimeout: 2000 });
  s.spoon.start();
  await s.ctl.advance(31);
  assert.equal(s.restarts().length, 1);
  await s.ctl.advance(900);
  const count = s.restarts().length;
  assert.ok(count >= 4 && count <= 7, String(count));
});

test("retries while Bluetooth is unavailable, saying so once", async (t) => {
  const s = setup(t, { missTimeout: 1000 });
  s.ctl.setBluetooth(false);
  s.spoon.start();
  await s.ctl.advance(20);
  const unavailable = s.logged("warn").filter((l) => /turned off/.test(l));
  assert.equal(unavailable.length, 1);
  s.ctl.setBluetooth(true);
  await s.ctl.advance(5);
  assert.equal(s.hs.bluetooth.isScanning, true);
});

test("asks for Bluetooth permission when it is missing", (t) => {
  const s = setup(t);
  s.ctl.bluetoothPermission = false;
  let asked = 0;
  s.hs.permissions.requestBluetooth = async () => {
    asked++;
    return false;
  };
  s.spoon.start();
  assert.equal(asked, 1);
});

for (const [how, wake] of [
  ["the wake event", (s) => s.ctl.power("systemDidWake")],
  [
    "a gap between ticks",
    async (s) => {
      s.sleep(3600);
      await s.ctl.advance(1);
    },
  ],
]) {
  test(`starts over after sleep, seen through ${how}`, async (t) => {
    const s = setup(t);
    s.spoon.start();
    await s.hear(10, -60);
    const scans = s.ctl.scans.length;
    await wake(s);
    assert.equal(s.ctl.scans.length, scans + 1);
    assert.equal(s.ctl.locks, 0);
    assert.equal(s.bar().menu()[1].title, "Phone: searching");
  });
}

test("keeps ticking when a tick fails", async (t) => {
  const s = setup(t, { lockWarning: 0 });
  s.spoon.start();
  const { create } = s.hs.menubar;
  s.hs.menubar.create = () => {
    throw new Error("menu bar full");
  };
  s.spoon.stop();
  assert.throws(() => s.spoon.start(), /menu bar full/);
  s.hs.menubar.create = create;
  s.spoon.stop().start();
  await s.goAway();
  assert.equal(s.ctl.locks, 1);
});

test("shows an open padlock while near, a closed one once away", async (t) => {
  const s = setup(t, { lockWarning: 0 });
  s.spoon.start();
  assert.equal(s.bar().icon.name, "NSRefreshTemplate");
  assert.equal(s.bar().tooltip, "ProximityLock: looking for the device");
  await s.hear(2, -60);
  assert.equal(s.bar().icon.name, "NSLockUnlockedTemplate");
  assert.equal(s.bar().tooltip, "ProximityLock: device near");
  await s.goAway();
  assert.equal(s.bar().icon.name, "NSLockLockedTemplate");
  assert.equal(s.bar().tooltip, "ProximityLock: device away, lock sent");
  const titles = s
    .bar()
    .menu()
    .map((item) => item.title);
  assert.equal(titles[0], "Status: device away, lock sent");
  assert.deepEqual(titles.slice(-3), [
    "-",
    "Add or remove devices…",
    "Turn off",
  ]);
});

test("Turn off in the menu stops locking and removes the item", (t) => {
  const s = setup(t);
  s.spoon.start();
  s.bar().menu().at(-1).fn();
  assert.equal(s.spoon.isRunning(), false);
  assert.equal(s.bar(), undefined);
  assert.equal(s.ctl.alerts.at(-1), "ProximityLock off");
});

test("showMenubar false shows no item", (t) => {
  const s = setup(t, { showMenubar: false });
  s.spoon.start();
  assert.equal(s.bar(), undefined);
});

test("setRunning() does nothing when already so, and toggle is bindable", (t) => {
  const s = setup(t);
  s.spoon.setRunning(true).setRunning(true);
  assert.equal(s.ctl.scans.length, 1);
  s.spoon.setRunning(false);
  assert.equal(s.spoon.isRunning(), false);
  s.spoon.bindHotkeys({ toggle: [["ctrl"], "l"] });
  s.ctl.hotkeys[0].onPressed();
  assert.equal(s.spoon.isRunning(), true);
  assert.equal(s.ctl.alerts.at(-1), "ProximityLock on");
});

test("configure() rejects unknown settings", (t) => {
  const { spoon } = setup(t);
  assert.throws(
    () => spoon.configure({ scannerLog: true }),
    /unknown setting 'scannerLog'/,
  );
});

test("with no devices, picks some first and then starts", async (t) => {
  const s = setup(t, { devices: [] });
  s.spoon.setRunning(true).setRunning(true);
  assert.equal(s.spoon.isRunning(), false);
  assert.equal(s.ctl.scans.length, 1);
  s.ctl.discover({ identifier: "BBBB-2", name: "Watch", rssi: -70 });
  s.phone(-40);
  s.ctl.discover({ identifier: "CCCC-3", rssi: -30 });
  await s.ctl.advance(6);
  assert.equal(s.ctl.choosers.length, 1);
  const [picker] = s.ctl.choosers;
  assert.deepEqual(
    picker.choices.map((c) => c.text),
    ["CCCC-3", "Phone", "Watch"],
  );
  picker.choose("Phone");
  assert.deepEqual(s.ctl.defaults.get(SAVED), [
    { needle: "AAAA-1", label: "Phone" },
  ]);
  assert.equal(picker.visible, true);
  assert.equal(picker.choices[1].text, "✓ Phone");
  await s.ctl.advance(1);
  assert.equal(s.spoon.isRunning(), false);
  picker.dismiss();
  await s.ctl.advance(1);
  assert.equal(s.spoon.isRunning(), true);
});

test("saved devices add to the devices setting", (t) => {
  const { ctl, spoon } = setup(t);
  assert.deepEqual(spoon.deviceList(), [{ needle: "Phone", label: "Phone" }]);
  ctl.defaults.set(SAVED, [{ needle: "X", label: "Mine" }]);
  assert.deepEqual(spoon.deviceList(), [
    { needle: "Phone", label: "Phone" },
    { needle: "X", label: "Mine" },
  ]);
});

test("a saved device the setting already names is listed once", (t) => {
  const { ctl, spoon } = setup(t);
  ctl.defaults.set(SAVED, [{ needle: "phone", label: "My phone" }]);
  assert.deepEqual(spoon.deviceList(), [{ needle: "Phone", label: "Phone" }]);
});

test("picks while running without interrupting the scan", async (t) => {
  const s = setup(t, { devices: [] });
  s.ctl.defaults.set(SAVED, [{ needle: "AAAA-1", label: "Phone" }]);
  s.spoon.start();
  s.bar().menu().at(-2).fn();
  s.phone(-40);
  await s.ctl.advance(6);
  assert.equal(s.ctl.scans.length, 1);
  const [picker] = s.ctl.choosers;
  picker.choose("✓ Phone");
  picker.dismiss();
  await s.ctl.advance(1);
  assert.deepEqual(s.ctl.defaults.get(SAVED), []);
  assert.equal(s.spoon.isRunning(), false);
});

test("says so when it cannot listen for devices", async (t) => {
  const s = setup(t, { devices: [] });
  s.ctl.setBluetooth(false);
  s.spoon.start();
  await s.ctl.flush();
  assert.equal(s.ctl.choosers.length, 0);
  assert.match(s.ctl.alerts.at(-1), /cannot list devices.*turned off/);
  s.ctl.setBluetooth(true);
  s.spoon.chooseDevices();
  await s.ctl.advance(6);
  assert.equal(s.ctl.choosers.length, 1);
});

test("logs samples only when verbose", async (t) => {
  const s = setup(t);
  s.spoon.start();
  await s.hear(2, -60);
  assert.deepEqual(s.logged("debug"), []);
  s.spoon.verbose = true;
  await s.hear(1, -60);
  assert.match(s.logged("debug").join("\n"), /sample rssi=-60/);
});

test("asking again while the chooser is open loses no change", async (t) => {
  const s = setup(t, { devices: [] });
  s.ctl.defaults.set(SAVED, [{ needle: "AAAA-1", label: "Phone" }]);
  s.spoon.start();
  s.spoon.chooseDevices();
  s.phone(-40);
  await s.ctl.advance(6);
  s.spoon.chooseDevices();
  const [picker] = s.ctl.choosers;
  picker.choose("✓ Phone");
  picker.dismiss();
  await s.ctl.advance(1);
  assert.equal(s.ctl.choosers.length, 1);
  assert.equal(s.spoon.isRunning(), false);
});

test("a tracked phone is not lost among a thousand other named devices", async (t) => {
  const s = setup(t, { lockWarning: 0 });
  s.spoon.start();
  s.phone(-50);
  for (let i = 0; i < 1000; i++) {
    s.ctl.discover({ identifier: `X-${i}`, name: `Device ${i}`, rssi: -60 });
  }
  await s.hear(400, -50, { name: null });
  assert.equal(s.ctl.locks, 0);
});

test("init() twice listens for the screen lock once", (t) => {
  const s = setup(t);
  /** Listeners added since here and not yet removed, per event. */
  const active = [];
  const { on, off } = s.hs.distributednotifications;
  s.hs.distributednotifications.on = (event, listener) => {
    active.push([event, listener]);
    return on(event, listener);
  };
  s.hs.distributednotifications.off = (event, listener) => {
    const at = active.findIndex(([e, l]) => e === event && l === listener);
    if (at >= 0) active.splice(at, 1);
    return off(event, listener);
  };
  s.spoon.init();
  s.spoon.init();
  const count = (event) => active.filter(([e]) => e === event).length;
  assert.equal(count(LOCKED), 1);
  assert.equal(count(UNLOCKED), 1);
});

test("falls back to the open padlock when the searching icon is missing", (t) => {
  const s = setup(t);
  s.ctl.images.delete("NSRefreshTemplate");
  s.spoon.start();
  assert.equal(s.bar().icon.name, "NSLockUnlockedTemplate");
});
