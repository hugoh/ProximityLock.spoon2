// @ts-check
// The padlock in the menu bar, present only while locking is on.

const { createMenuBarItem } = require("./vendor/hs2-kit.js");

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
  const slot = createMenuBarItem((item) => item.setMenu(menu));
  let shown = "";

  return {
    /** @param {keyof typeof STATUS} status */
    show(status) {
      const item = slot.item();
      slot.show();
      if (status === shown) return;
      shown = status;
      const icon =
        HSImage.fromName(ICONS[status]) ?? HSImage.fromName(ICONS.present);
      if (icon) icon.template = true;
      item.setIcon(icon);
      item.setTooltip(`RangeLock: ${STATUS[status]}`);
    },
    remove() {
      slot.hide();
    },
  };
}

module.exports = { createMenubar, STATUS };
