// Run in the Hammerspoon 2 console:
//   require("~/Code/hugoh/RangeLock.spoon2/smoke.js")
// Pick a device in the chooser. It only logs and alerts instead of locking.
const spoon = hs.spoons.load("RangeLock", { path: __dirname });
spoon
  .configure({
    verbose: true,
    onAway: () => {
      console.log("RangeLock smoke: would lock now");
      hs.ui.alert("RangeLock: would lock now").show();
    },
  })
  .start();
console.log("RangeLock started; hs.reload() removes it");
