# RangeLock

A [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2) Spoon. Lock the Mac when your Bluetooth devices go out of range.

## Install

Download `RangeLock.spoon2.zip` from the
[latest release](https://github.com/hugoh/RangeLock.spoon2/releases/latest), unzip it, and double-click
`RangeLock.spoon2`.

## Configure

```js
hs.spoons
  .load("RangeLock")
  .configure({ lockWarning: 5 })
  .start()
  .bindHotkeys({ toggle: [["ctrl", "alt", "cmd"], "l"] });
```

It locks the Mac when your Bluetooth LE devices (phone, watch) go out of range, and never unlocks. With no
`devices` set and none chosen, `start()` opens a chooser of the devices nearby; **Add or remove devices…** in the
padlock menu opens it again. Chosen devices are remembered, by identifiers that are stable on one Mac only, and tracked in addition to `devices`;
a device in `devices` can only be removed by editing the config.
See the [API reference](https://rangelock-spoon2.larve.net/) for every setting.

## Tracking an iPhone

An iPhone that Hammerspoon has never been paired with advertises anonymously: no name and an identifier that
changes every few minutes. It is missing from the chooser, a name in `devices` never matches, and the menu shows
`away, no readings`. To make it trackable:

1. Sign in to the same Apple ID on the Mac and the iPhone.
2. Pair the iPhone with the Mac over Bluetooth, and keep it unlocked while you do.
3. Add it in the padlock menu (**Add or remove devices…**), or put its name in `devices`:
   `.configure({ devices: ["Your iPhone"] })`. The name must match exactly, including the curly apostrophe in
   `Alice’s iPhone`; a straight `'` does not match. A fragment such as `"iPhone"` also works.

It was tested this way with Hammerspoon 2 on macOS, where the paired phone appeared by name. A locked, idle phone
advertises less often, so if the Mac locks while you sit next to it, raise `missTimeout`.

To see what Hammerspoon hears, run this in its console. A paired iPhone shows up by name:

```js
{
  const seen = new Map();
  const on = (p) => seen.set(p.identifier, { name: p.name || "(no name)", rssi: p.rssi });
  hs.bluetooth.on("discovered", on);
  hs.bluetooth.scan({ seconds: 15, allowDuplicates: true }).then(() => {
    hs.bluetooth.off("discovered", on);
    [...seen].sort((a, b) => b[1].rssi - a[1].rssi).forEach(([id, d]) => console.log(d.rssi, d.name, id));
  });
}
```

## How it decides

1. Hammerspoon listens for advertisements, one Bluetooth scan after another.
2. A Kalman filter smooths each device's RSSI. The two noise numbers at the top of `lib/presence.js` set how
   much; see the comment there.
3. A device is **away** when its smoothed signal stays under `lockThreshold` for `lockDelay` seconds, or when it
   is silent for `missTimeout` seconds (`strongMissTimeout` if it was last heard at or above the threshold).
4. `lockWhen` is `"any"` (lock when one device is away) or `"all"` (only when every one is).

With `lockIdle` set to a number of seconds, it does not lock while you used the keyboard or mouse within that long, and locks as soon as it has been idle that long. The default is `20`; `0` ignores activity.

To use less CPU, set `scanPause` to a number of seconds, such as `3`. The scan then stops as soon as a tracked
device has been heard, and starts again after that pause, instead of listening all the time. The radio is on about
a third of the time and far fewer advertisements are processed, but there is a reading every few seconds rather
than every second, so locking may take a little longer to notice. The default, `0`, listens continuously.

Before locking, a countdown of `lockWarning` seconds runs; Esc cancels it and starts the assessment over. A scan
that stops delivering is restarted, and everything starts over after sleep. Scanning pauses while the screen is
locked, since there is nothing left to lock, and starts over once it is unlocked. A device never heard since locking was
turned on does not lock; it is only locked on once it has been heard.

To turn it off at home, use a [MacWatcher](https://github.com/hugoh/MacWatcher.spoon2) Wi-Fi hook:

```js
macWatcher.onWifiChange((ssid) =>
  rangeLock.setRunning(ssid !== "HomeSSID"),
);
```

Hammerspoon needs Bluetooth permission. Devices chosen in the Hammerspoon 1 spoon have to be chosen again.

## Develop

`mise run test` type-checks and tests against [hs2-mock](https://github.com/hugoh/hs2-mock). To run the
working copy: `hs.spoons.load("RangeLock", { path: "~/Code/hugoh/RangeLock.spoon2" })`.
