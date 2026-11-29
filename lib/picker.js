// @ts-check
// Choosing which devices to track.
const { pickerChoices, toggleDevice } = require("./presence.js");

const LISTEN_SECONDS = 6;
/** Selecting a row hides the chooser before it is shown again. */
const DISMISS_DELAY = 0.3;

/**
 * @param {object} options
 * @param {() => {needle: string, label: string}[]} options.tracked
 * @param {(tracked: {needle: string, label: string}[]) => void} options.save
 * @param {(seconds: number) => Promise<{id: string, name: string, rssi: number}[]>} options.listen
 * @param {(message: string, seconds: number) => void} options.notify
 */
function createPicker(options) {
  let open = false;

  /** @param {(changed: boolean) => void} closed */
  async function choose(closed) {
    if (open) return;
    open = true;
    options.notify(
      `Listening for nearby devices (${LISTEN_SECONDS}s)…`,
      LISTEN_SECONDS,
    );
    let nearby;
    try {
      nearby = await options.listen(LISTEN_SECONDS);
    } catch (error) {
      open = false;
      options.notify(`ProximityLock: cannot list devices. ${error}`, 8);
      return;
    }

    let tracked = options.tracked();
    let changed = false;
    const chooser = hs.chooser.create();
    const refresh = () => chooser.setChoices(pickerChoices(tracked, nearby));
    chooser.placeholder = "Select to track, ✓ to stop";
    chooser.searchSubText = true;
    chooser.onSelect = (choice) => {
      if (!choice) return;
      tracked = toggleDevice(tracked, /** @type {any} */ (choice));
      options.save(tracked);
      changed = true;
      refresh();
      chooser.show();
    };
    chooser.onHide = () => {
      hs.timer.doAfter(DISMISS_DELAY, () => {
        if (!open || chooser.isVisible) return;
        open = false;
        closed(changed);
      });
    };
    refresh();
    chooser.show();
  }

  return { choose };
}

module.exports = { createPicker };
