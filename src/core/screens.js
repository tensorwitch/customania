/**
 * @typedef {'playfield' | 'settings' | 'stats' | 'collection'} ScreenName
 * @typedef {Object} Screens
 * @property {ScreenName} current
 * @property {(name: ScreenName) => void} show
 */

/** @param {Record<ScreenName, HTMLElement>} hosts @returns {Screens} */
export function createScreens(hosts) {
  /** @type {ScreenName} */
  let current = 'playfield';
  /** @param {ScreenName} name */
  function show(name) {
    current = name;
    for (const [screen, host] of Object.entries(hosts)) host.hidden = screen !== name;
  }
  show(current);
  return { get current() { return current; }, show };
}

/**
 * @template {keyof HTMLElementTagNameMap} T
 * @param {T} tag
 * @param {string} className
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[T]}
 */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
