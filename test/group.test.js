const test = require("node:test");
const assert = require("node:assert/strict");
const presence = require("../lib/presence.js");

function group(devices, options = {}) {
  const events = { away: 0, back: 0, reason: "" };
  const logs = [];
  const g = presence.createGroup(
    {
      ...options,
      log: (message) => logs.push(message),
      onAway: (reason) => {
        events.away++;
        events.reason = reason;
      },
      onReturn: () => events.back++,
    },
    devices,
    0,
  );
  const step = (from, to, readings) => {
    for (let t = from; t < to; t++) {
      for (const [name, rssi] of Object.entries(readings)) {
        g.feedReading(t, `id-${name}`, name, rssi);
      }
      g.tick(t);
    }
  };
  return { g, events, logs, step };
}

const BOTH = ["Phone", "Watch"];
const NEAR = { Phone: -60, Watch: -60 };

test("matches() finds the needle in the name or identifier, ignoring case", () => {
  assert.equal(presence.matches("phone", "AAAA-1", "My Phone"), true);
  assert.equal(presence.matches("aaaa", "AAAA-1", "Other"), true);
  assert.equal(presence.matches("watch", "AAAA-1", "My Phone"), false);
  assert.equal(presence.matches("", "AAAA-1", "My Phone"), false);
});

test("feeds only the device that matches, and says when it is first", () => {
  const { g } = group(BOTH);
  assert.deepEqual(g.feedReading(0, "id-1", "My Phone", -60), {
    first: true,
    silent: 0,
  });
  assert.deepEqual(g.feedReading(1, "id-1", "My Phone", -61), {
    first: false,
    silent: 1,
  });
  assert.equal(g.feedReading(1, "id-2", "Speaker", -40), null);
  assert.equal(g.devices[1].engine.estimate, null);
});

test("labels a device from its list entry, then from what it advertises", () => {
  const { g } = group([{ needle: "AAAA", label: "Old name" }]);
  assert.equal(g.devices[0].label, "Old name");
  g.feedReading(0, "AAAA-1", "New name", -60);
  assert.equal(g.devices[0].label, "New name");
});

test("locks as soon as any device is away by default, once", () => {
  const { g, events, step } = group(BOTH);
  step(0, 20, NEAR);
  step(20, 60, { Phone: -60, Watch: -95 });
  assert.equal(events.away, 1);
  assert.match(events.reason, /^Watch away:/);
  step(60, 100, { Phone: -95, Watch: -95 });
  assert.equal(events.away, 1);
  assert.equal(g.status(), "away");
});

test("with any, stays away until every device is back", () => {
  const { g, events, step } = group(BOTH);
  step(0, 20, NEAR);
  step(20, 100, { Phone: -95, Watch: -95 });
  step(100, 130, { Watch: -55 });
  assert.equal(events.back, 0);
  step(130, 150, { Phone: -55, Watch: -55 });
  assert.equal(events.back, 1);
  assert.equal(g.status(), "present");
});

test("with all, locks only when the last near device goes, naming each", () => {
  const { g, events, step } = group(BOTH, { lockWhen: "all" });
  step(0, 20, NEAR);
  step(20, 60, { Phone: -95, Watch: -60 });
  assert.equal(events.away, 0);
  assert.equal(g.status(), "present");
  step(60, 100, { Phone: -95, Watch: -95 });
  assert.equal(events.away, 1);
  assert.match(events.reason, /all devices away: Phone .*Watch/);
  step(100, 120, { Watch: -55 });
  assert.equal(events.back, 1);
  assert.equal(g.status(), "present");
});

test("does not count a device never heard as away", () => {
  const { events, step } = group(BOTH, { missTimeout: 30 });
  step(0, 40, { Phone: -60 });
  assert.equal(events.away, 0);
});

test("is searching until what it needs has been heard", () => {
  const any = group(BOTH);
  any.g.feedReading(0, "id-1", "Phone", -60);
  assert.equal(any.g.status(), "searching");
  const all = group(BOTH, { lockWhen: "all" });
  assert.equal(all.g.status(), "searching");
  all.g.feedReading(0, "id-1", "Phone", -60);
  assert.equal(all.g.status(), "present");
});

test("rearm() restarts every device's assessment", () => {
  const { g, events, step } = group(BOTH);
  step(0, 20, NEAR);
  step(20, 60, { Phone: -95, Watch: -60 });
  g.rearm(100);
  assert.equal(g.status(), "searching");
  step(100, 160, { Phone: -95, Watch: -60 });
  assert.equal(events.away, 2);
});

test("reports the latest reading, and resets every device", () => {
  const { g } = group(BOTH);
  g.feedReading(5, "id-1", "Phone", -60);
  g.feedReading(9, "id-2", "Watch", -60);
  assert.equal(g.lastSeen(), 9);
  g.resetSilence(100);
  assert.equal(g.lastSeen(), 100);
  assert.equal(g.status(), "searching");
});

test("describes each device's signal, then the limits", () => {
  const { g } = group(BOTH, { lockWhen: "all" });
  g.feedReading(0.4, "id-1", "Phone", -60);
  assert.deepEqual(g.describe(5.7), [
    "Phone: ≈-60 dBm, seen 5s ago",
    "Watch: searching",
    "Locks only when every device is away",
    "Locks under -75 dBm for 10s, or after 60s of silence (180s if last heard strong)",
    "Back over -67 dBm for 3s",
  ]);
  assert.equal(group(["Phone"]).g.describe(1).length, 3);
  assert.equal(
    group(BOTH).g.describe(1)[2],
    "Locks as soon as any device is away",
  );
});

test("prefixes debug lines with the device's label", () => {
  const { g, logs } = group(["Phone"]);
  g.feedReading(0, "id-1", "Phone", -60);
  assert.match(logs[0], /^Phone: sample rssi=-60/);
});

test("rejects an unknown lockWhen", () => {
  assert.throws(() => group(BOTH, { lockWhen: "some" }), /lockWhen must be/);
});

const PHONE = { id: "AAAA-1111", name: "Alex's iPhone", rssi: -50 };
const WATCH = { id: "BBBB-2222", name: "Alex's Watch", rssi: -60 };
const BEACON = { id: "CCCC-3333", name: "", rssi: -40 };

test("offers every nearby device, named or not, and tracked ones even if away", () => {
  const choices = presence.pickerChoices([], [BEACON, PHONE, WATCH]);
  assert.deepEqual(
    choices.map((c) => [c.text, c.subText]),
    [
      ["CCCC-3333", "-40 dBm · CCCC-3333"],
      ["Alex's iPhone", "-50 dBm · AAAA-1111"],
      ["Alex's Watch", "-60 dBm · BBBB-2222"],
    ],
  );
  const tracked = [
    { needle: "iphone", label: "iphone" },
    { needle: "CCCC-3333", label: "CCCC-3333" },
    { needle: "OLD-ID", label: "Old tablet" },
  ];
  assert.deepEqual(
    presence
      .pickerChoices(tracked, [BEACON, PHONE])
      .map((c) => [c.text, c.tracked]),
    [
      ["✓ CCCC-3333", true],
      ["✓ Alex's iPhone", true],
      ["✓ Old tablet", true],
    ],
  );
});

test("toggleDevice() adds by identifier and removes whatever matched", () => {
  const [add] = presence.pickerChoices([], [PHONE]);
  assert.deepEqual(presence.toggleDevice([], add), [
    { needle: "AAAA-1111", label: "Alex's iPhone" },
  ]);
  const unnamed = { kind: "device", id: BEACON.id, name: "", tracked: false };
  assert.deepEqual(presence.toggleDevice([], unnamed), [
    { needle: "CCCC-3333", label: "CCCC-3333" },
  ]);
  const list = [
    { needle: "iphone", label: "iphone" },
    { needle: "OLD-ID", label: "Old tablet" },
  ];
  const [phone, old] = presence.pickerChoices(list, [PHONE]);
  assert.deepEqual(presence.toggleDevice(list, phone), [list[1]]);
  assert.deepEqual(presence.toggleDevice(list, old), [list[0]]);
  assert.equal(list.length, 2);
});

test("a device matched once by name keeps matching its identifier without one", () => {
  const { g } = group(["Phone"]);
  assert.ok(g.feedReading(1, "id-1", "Phone", -60));
  assert.ok(g.feedReading(2, "id-1", "", -60));
  assert.equal(g.feedReading(2, "id-2", "", -60), null);
});

test("feedReading() says how long the tracked devices had been silent", () => {
  const { g } = group(["Phone"]);
  assert.equal(g.feedReading(30, "id-1", "Phone", -60)?.silent, 30);
  assert.equal(g.feedReading(32, "id-1", "Phone", -60)?.silent, 2);
});

test("an unrelated advertisement does not cost a scan of the devices", () => {
  const { g } = group(["Phone"]);
  assert.equal(g.feedReading(1, "id-9", "Speaker", -50), null);
});
