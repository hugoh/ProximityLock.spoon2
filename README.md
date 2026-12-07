# ProximityLock

A [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2) Spoon. Lock the Mac when your Bluetooth devices go out of range.

## Install

Download `ProximityLock.spoon2.zip` from the
[latest release](https://github.com/hugoh/ProximityLock.spoon2/releases/latest), unzip it, and double-click
`ProximityLock.spoon2`.

## Configure

```js
hs.spoons
  .load("ProximityLock")
  .configure({ lockWarning: 5 })
  .start()
  .bindHotkeys({ toggle: [["ctrl", "alt", "cmd"], "l"] });
```

It locks the Mac when your Bluetooth LE devices (phone, watch) go out of range, and never unlocks. With no
`devices` set and none chosen, `start()` opens a chooser of the devices nearby; **Add or remove devices…** in the
padlock menu opens it again. Chosen devices are remembered, by identifiers that are stable on one Mac only, and tracked in addition to `devices`;
a device in `devices` can only be removed by editing the config.
See the [API reference](https://proximitylock-spoon2.larve.net/) for every setting.

## How it decides

1. Hammerspoon listens for advertisements, one Bluetooth scan after another.
2. A Kalman filter smooths each device's RSSI. The two noise numbers at the top of `lib/presence.js` set how
   much; see the comment there.
3. A device is **away** when its smoothed signal stays under `lockThreshold` for `lockDelay` seconds, or when it
   is silent for `missTimeout` seconds (`strongMissTimeout` if it was last heard at or above the threshold).
4. `lockWhen` is `"any"` (lock when one device is away) or `"all"` (only when every one is).

Before locking, a countdown of `lockWarning` seconds runs; Esc cancels it and starts the assessment over. A scan
that stops delivering is restarted, and everything starts over after sleep. A device never heard since locking was
turned on does not lock; it is only locked on once it has been heard.

To turn it off at home, use a [MacWatcher](https://github.com/hugoh/MacWatcher.spoon2) Wi-Fi hook:

```js
macWatcher.onWifiChange((ssid) =>
  proximityLock.setRunning(ssid !== "HomeSSID"),
);
```

Hammerspoon needs Bluetooth permission. Devices chosen in the Hammerspoon 1 spoon have to be chosen again.

## Develop

`mise run test` type-checks and tests against [hs2-mock](https://github.com/hugoh/hs2-mock). To run the
working copy: `hs.spoons.load("ProximityLock", { path: "~/Code/hugoh/ProximityLock.spoon2" })`.
