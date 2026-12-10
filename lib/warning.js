// @ts-check
// The countdown before a lock. Esc cancels it, and is captured only while it
// runs. The lock happens at the end only if the devices are still away.

/** @typedef {{timer?: HSTimer, escape?: HSHotkey, notice?: HSUIAlert}} Countdown */

/**
 * @param {import("./types").Log} log
 * @param {object} options
 * @param {() => number} options.seconds
 * @param {() => void} options.lock
 * @param {() => boolean} options.stillAway
 * @param {() => boolean} options.screenLocked
 * @param {() => void} options.rearm starts the assessment over
 */
function createWarning(log, options) {
  /** @type {Countdown | null} */
  let countdown = null;

  function end() {
    const ending = countdown;
    countdown = null;
    ending?.timer?.stop();
    ending?.escape?.destroy();
    ending?.notice?.close();
  }

  function cancel() {
    if (!countdown) return false;
    end();
    options.rearm();
    log.info("lock cancelled; reassessing from scratch");
    return true;
  }

  // A failed lock starts the assessment over, so that it is tried again: the
  // devices are already judged away and would not be judged so twice.
  function lock() {
    try {
      options.lock();
      log.info("locked");
    } catch (error) {
      log.error(`locking failed: ${error}`);
      options.rearm();
    }
  }

  function begin() {
    if (countdown) return;
    const seconds = options.seconds();
    if (seconds <= 0 || options.screenLocked()) {
      log.info("locking now");
      return lock();
    }
    log.info(`locking in ${seconds}s unless cancelled`);
    let remaining = seconds;
    /** @type {Countdown} */
    const current = {};
    countdown = current;

    const show = () => {
      current.notice?.close();
      current.notice = hs.ui
        .alert(
          `⚠️ RangeLock: locking in ${Math.ceil(remaining)}… (Esc to cancel)`,
        )
        .duration(remaining + 1)
        .show();
    };
    const tick = () => {
      remaining -= 1;
      if (remaining > 0) return show();
      const away = options.stillAway();
      end();
      if (away) lock();
      else log.info("lock skipped: the devices are no longer away");
    };
    // If the countdown cannot run, lock now rather than leave Esc captured and
    // every later lock blocked.
    const fail = (/** @type {unknown} */ error) => {
      end();
      log.error(`warning failed: ${error}`);
      lock();
    };

    try {
      const esc = hs.hotkey.create([], "escape", cancel, null, null);
      if (!esc) throw new Error("cannot bind Esc");
      current.escape = esc;
      esc.enable();
      show();
      current.timer = hs.timer.doEvery(1, () => {
        try {
          tick();
        } catch (error) {
          fail(error);
        }
      });
    } catch (error) {
      fail(error);
    }
  }

  return { begin, cancel, end };
}

module.exports = { createWarning };
