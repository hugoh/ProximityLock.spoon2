// Run in the Hammerspoon 2 console:
//   require("~/Code/hugoh/RangeLock.spoon2/smoke.js")
// Pick a device in the chooser. It only logs and alerts instead of locking, until
// hs.reload().
const dryRun = () => {
  console.log("RangeLock smoke: would lock now");
  hs.ui.alert("RangeLock: would lock now").show();
};
hs.power.lockScreen = dryRun;
// If hs.power cannot be patched, a long countdown leaves time to press Esc.
const patched = hs.power.lockScreen === dryRun;
if (!patched) {
  console.log(
    "RangeLock smoke: cannot replace the lock; press Esc to cancel it",
  );
}
const spoon = hs.spoons.load("RangeLock", { path: __dirname });
spoon.configure({ verbose: true, lockWarning: patched ? 3 : 30 }).start();
console.log("RangeLock started; hs.reload() removes it");
