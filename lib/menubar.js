// @ts-check
// The padlock in the menu bar, present only while locking is on.

const ICONS = {
  searching: "NSRefreshTemplate",
  present: "NSLockUnlockedTemplate",
  away: "NSLockLockedTemplate",
};

const STATUS = {
  searching: "looking for the device",
  present: "device near",
  away: "device away, lock sent",
};

/**
 * @param {() => HSMenuItem[]} menu built each time it is opened
 */
function createMenubar(menu) {
  /** @type {HSMenuBarItem | null} */
  let item = null;
  let shown = "";

  return {
    /** @param {keyof typeof STATUS} status */
    show(status) {
      if (!item) {
        item = hs.menubar.create();
        item.setMenu(menu);
        shown = "";
      }
      if (status === shown) return;
      shown = status;
      const icon =
        HSImage.fromName(ICONS[status]) ?? HSImage.fromName(ICONS.present);
      if (icon) icon.template = true;
      item.setIcon(icon);
      item.setTooltip(`ProximityLock: ${STATUS[status]}`);
    },
    remove() {
      item?.destroy();
      item = null;
    },
  };
}

module.exports = { createMenubar, STATUS };
