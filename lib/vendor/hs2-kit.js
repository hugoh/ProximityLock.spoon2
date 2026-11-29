// Vendored by `hs2-spoon vendor` from hs2-tools. Do not edit: run it again.
// @ts-check
// Small helpers that Hammerspoon 2 Spoons share. A Spoon carries its own copy in
// lib/vendor/hs2-kit.js, made by `hs2-spoon vendor`: do not edit that copy.

/**
 * @typedef {object} Log
 * @property {(text: string) => void} debug
 * @property {(text: string) => void} info
 * @property {(text: string) => void} warn
 * @property {(text: string) => void} error
 */

/**
 * A logger that prefixes each message with `[name]`. It looks `console` up at
 * each call, so a test may mock it after the Spoon has loaded.
 * @param {string} name
 * @param {{ debug?: () => boolean }} [options] `debug` says whether to log debug messages; by default they always are
 * @returns {Log}
 */
function createLog(name, { debug = () => true } = {}) {
  return {
    debug: (text) => {
      if (debug()) console.debug(`[${name}] ${text}`);
    },
    info: (text) => console.info(`[${name}] ${text}`),
    warn: (text) => console.warn(`[${name}] ${text}`),
    error: (text) => console.error(`[${name}] ${text}`),
  };
}

/**
 * Sets the settings in `options` on `target`, for a Spoon's `configure()`. An
 * unknown name throws, and nothing is set, so a typo is not half applied.
 * @template {object} T
 * @param {T} target
 * @param {readonly string[]} allowed the names of the settings
 * @param {object} options
 * @param {string} name the Spoon's name, for the error
 * @returns {T} `target`
 */
function applySettings(target, allowed, options, name) {
  const entries = Object.entries(options);
  for (const [key] of entries) {
    if (!allowed.includes(key))
      throw new Error(`${name}: unknown setting '${key}'`);
  }
  Object.assign(target, Object.fromEntries(entries));
  return target;
}

/**
 * A function that reports a throw to `onError` instead of throwing, for a timer
 * or event callback: Hammerspoon 2 stops a repeating timer for good when its
 * callback throws.
 * @template {unknown[]} A
 * @template R
 * @param {(...args: A) => R} fn
 * @param {(error: unknown) => void} onError
 * @returns {(...args: A) => R | undefined}
 */
function guard(fn, onError) {
  return (...args) => {
    try {
      return fn(...args);
    } catch (error) {
      onError(error);
      return undefined;
    }
  };
}

/**
 * A repeating timer that survives its function throwing.
 * @param {number} interval seconds
 * @param {() => void} fn
 * @param {(error: unknown) => void} onError
 */
function every(interval, fn, onError) {
  return hs.timer.doEvery(interval, guard(fn, onError));
}

module.exports = { createLog, applySettings, every, guard };
