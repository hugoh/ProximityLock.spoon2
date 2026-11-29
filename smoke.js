// Run in the Hammerspoon 2 console:
//   require("~/Code/hugoh/ProximityLock.spoon2/smoke.js")
// Pick a device in the chooser. It only logs and alerts instead of locking.
const spoon = hs.spoons.load("ProximityLock", { path: __dirname });
spoon
  .configure({
    verbose: true,
    onAway: () => {
      console.log("ProximityLock smoke: would lock now");
      hs.ui.alert("ProximityLock: would lock now").show();
    },
  })
  .start();
console.log("ProximityLock started; hs.reload() removes it");
