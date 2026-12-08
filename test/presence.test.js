const test = require("node:test");
const assert = require("node:assert/strict");
const presence = require("../lib/presence.js");

function engine(options = {}) {
  const events = { away: 0, back: 0, reason: "" };
  const logs = [];
  const e = presence.createEngine(
    {
      ...options,
      log: (message) => logs.push(message),
      onAway: (reason) => {
        events.away++;
        events.reason = reason;
      },
      onReturn: () => events.back++,
    },
    0,
  );
  /** Feeds `rssi` every second over [from, to), ticking after each sample. */
  const hold = (from, to, rssi, offset = 0) => {
    for (let t = from; t < to; t++) {
      e.feed(t + offset, rssi);
      e.tick(t + offset);
    }
  };
  const silence = (from, to) => {
    for (let t = from; t < to; t++) e.tick(t);
  };
  const logged = (pattern) => logs.some((line) => pattern.test(line));
  return { e, events, hold, silence, logged };
}

/** An engine that has been near, then weak long enough to be away. */
function away(options) {
  const s = engine(options);
  s.hold(0, 20, -60);
  s.hold(20, 60, -95);
  assert.equal(s.e.status(), "away");
  return s;
}

test("adopts the first sample as the estimate", () => {
  const { e } = engine();
  e.feed(0, -55);
  assert.equal(e.estimate, -55);
});

test("barely moves for a single spike", () => {
  const { e, hold } = engine();
  hold(0, 20, -60);
  e.feed(20, -95);
  assert.ok(e.estimate > -70);
});

test("trusts a sample more after a long gap", () => {
  const short = engine();
  short.hold(0, 20, -60);
  short.e.feed(21, -80);
  const long = engine();
  long.hold(0, 20, -60);
  long.e.feed(60, -80);
  assert.ok(long.e.estimate < short.e.estimate);
});

test("counts a duplicate report of one advertisement once", () => {
  const once = engine();
  once.hold(0, 20, -60);
  once.e.feed(20, -80);
  const twice = engine();
  twice.hold(0, 20, -60);
  twice.e.feed(20, -80);
  twice.e.feed(20, -80);
  assert.equal(twice.e.estimate, once.e.estimate);
});

test("logs samples, dips, silences and why it locks", () => {
  const s = engine({ lockDelay: 10 });
  s.hold(0, 20, -60);
  s.hold(20, 28, -90);
  s.hold(28, 40, -60);
  assert.ok(s.logged(/rssi=-60 est=-60\.0/));
  assert.ok(s.logged(/weak signal began/));
  assert.ok(s.logged(/weak signal ended/));
  s.silence(40, 55);
  assert.ok(s.logged(/no sample for 10s/));
  assert.match(away().events.reason, /weak signal/);
});

test("stays quiet about ordinary dips with no weak signal", () => {
  const s = engine();
  s.hold(0, 20, -60);
  assert.equal(s.logged(/weak signal/), false);
});

test("locks under -75 dBm by default, once", () => {
  const s = engine();
  s.hold(0, 20, -60);
  s.hold(20, 60, -78);
  assert.equal(s.events.away, 1);
});

test("ignores a weak dip shorter than lockDelay", () => {
  const s = engine({ lockDelay: 10 });
  s.hold(0, 20, -60);
  s.hold(20, 28, -90);
  s.hold(28, 60, -60);
  assert.equal(s.events.away, 0);
});

test("waits strongMissTimeout for a device last heard strong", () => {
  const s = engine({ missTimeout: 30, strongMissTimeout: 100 });
  s.hold(0, 10, -60);
  s.silence(10, 109);
  assert.equal(s.events.away, 0);
  s.silence(109, 110);
  assert.equal(s.events.away, 1);
  assert.match(s.events.reason, /no sample for 100s/);
});

test("waits missTimeout for a device last heard weak", () => {
  const weak = engine({
    missTimeout: 30,
    strongMissTimeout: 100,
    lockDelay: 100,
  });
  weak.hold(0, 5, -90);
  weak.silence(5, 34);
  assert.equal(weak.events.away, 0);
  weak.silence(34, 35);
  assert.equal(weak.events.away, 1);
});

test("never locks for a device that was never heard", () => {
  const s = engine({ missTimeout: 30, strongMissTimeout: 100 });
  s.silence(0, 500);
  assert.equal(s.events.away, 0);
  assert.equal(s.e.status(), "searching");
});

test("returns only once the signal is well over the threshold for a while", () => {
  const between = away();
  between.hold(60, 120, -70);
  assert.equal(between.events.back, 0);
  const strong = away();
  strong.hold(60, 120, -55);
  assert.equal(strong.events.back, 1);
  assert.equal(strong.e.status(), "present");
  strong.hold(120, 200, -95);
  assert.equal(strong.events.away, 2);
});

test("does not return on a brief strong burst", () => {
  const s = away({ returnDelay: 10 });
  s.hold(60, 63, -40);
  s.hold(63, 120, -95);
  assert.equal(s.events.back, 0);
});

test("resetSilence() restarts the clock and drops the estimate", () => {
  const s = engine({ missTimeout: 30 });
  s.hold(0, 10, -60);
  s.e.resetSilence(100);
  assert.equal(s.e.status(), "searching");
  s.silence(100, 129);
  assert.equal(s.events.away, 0);
  s.silence(129, 131);
  assert.equal(s.events.away, 1);
});

test("after resetSilence() only fresh samples bring a device back", () => {
  const s = away();
  s.e.resetSilence(100);
  s.silence(100, 120);
  assert.equal(s.events.back, 0);
  assert.equal(s.e.status(), "away");
  s.hold(120, 140, -55);
  assert.equal(s.events.back, 1);
});

test("rearm() starts over without reporting a return", () => {
  const s = away({ missTimeout: 30 });
  s.e.rearm(100);
  assert.equal(s.e.status(), "searching");
  assert.equal(s.e.estimate, null);
  assert.equal(s.events.back, 0);
  s.silence(100, 131);
  assert.equal(s.events.away, 2);
});

test("copes with fractional times", () => {
  const s = engine();
  s.hold(0, 20, -60, 0.4);
  s.hold(20, 60, -95, 0.4);
  s.hold(60, 90, -55, 0.4);
  assert.deepEqual([s.events.away, s.events.back], [1, 1]);
});
