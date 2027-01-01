/**
 * @typedef {{ type: 'named', name: string } | { type: 'char', char: string }} BindKey
 * @typedef {Map<number, BindKey>} Bindings
 * @typedef {{ offset: number, token: string, message: string }} BindError
 * @typedef {{ ok: true, bindings: Bindings } | { ok: false, errors: BindError[] }} BindParseResult
 */

export const KEYBIND_HINT = `Lane number + key, once per lane
1a 2b 3- 4lshift

Characters: a, ä, #, - and * are literal keys.
Named keys: lshift, space, enter, …
No digits or uppercase letters as keys.`;

export const NAMED_CODES = /** @type {Record<string, string>} */ ({
  lshift: 'ShiftLeft',
  rshift: 'ShiftRight',
  lctrl: 'ControlLeft',
  rctrl: 'ControlRight',
  lalt: 'AltLeft',
  ralt: 'AltRight',
  space: 'Space',
  enter: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  backspace: 'Backspace',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
});

const BIND_RE = /(\d+)([a-z]+|[^\s0-9A-Z])/y;

const DEAD_CODES = /** @type {Record<string, string[]>} */ ({
  Backquote: ['^', '~', '`'],
  Equal: ['´'],
});

/** @param {string} text @returns {BindParseResult} */
export function parseKeybinds(text) {
  /** @type {BindError[]} */
  const errors = [];
  /** @type {Bindings} */
  const bindings = new Map();
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    BIND_RE.lastIndex = i;
    const match = BIND_RE.exec(text);
    if (match === null) {
      const token = text.slice(i).split(/\s/)[0];
      errors.push({ offset: i, token, message: `\`${token}\`: expected \`<line><key>\`` });
      break;
    }
    const line = Number(match[1]);
    const keyToken = match[2];
    if (!Number.isSafeInteger(line) || line < 1) {
      errors.push({ offset: i, token: match[0], message: 'expected a positive lane number' });
    } else if (keyToken.length !== 1 && !Object.hasOwn(NAMED_CODES, keyToken)) {
      errors.push({ offset: i, token: match[0], message: `\`${keyToken}\`: unknown named key` });
    } else if (/\p{Lu}/u.test(keyToken)) {
      errors.push({ offset: i, token: match[0], message: 'expected a lowercase key' });
    } else if (bindings.has(line)) {
      errors.push({ offset: i, token: match[0], message: `line ${line} bound twice` });
    } else {
      bindings.set(line, keyToken.length === 1 ? { type: 'char', char: keyToken } : { type: 'named', name: keyToken });
    }
    i = BIND_RE.lastIndex;
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, bindings };
}

/** @param {KeyboardEvent} event @param {Bindings} bindings @returns {number | null} */
export function matchPressEvent(event, bindings) {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  for (const [line, bind] of bindings) {
    if (bind.type === 'named') {
      if (event.code === NAMED_CODES[bind.name]) return line;
    } else if (key === bind.char) {
      return line;
    } else if (event.key === 'Dead' && (DEAD_CODES[event.code] ?? []).includes(bind.char)) {
      return line;
    }
  }
  return null;
}

/** @typedef {{ kind: 'settings' } | { kind: 'song', delta: -1 | 1 } | { kind: 'track', delta: -1 | 1 } | { kind: 'difficulty', delta: -1 | 1 } | { kind: 'seek' }} Shortcut */

/** @param {KeyboardEvent} event @param {Bindings} bindings @returns {Shortcut | null} */
export function matchShortcutEvent(event, bindings) {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return null;
  if (matchPressEvent(event, bindings) !== null) return null;
  switch (event.key) {
    case 'Escape':
      return { kind: 'settings' };
    case ' ':
      return { kind: 'seek' };
    case 'ArrowLeft':
      return event.shiftKey ? { kind: 'track', delta: -1 } : { kind: 'song', delta: -1 };
    case 'ArrowRight':
      return event.shiftKey ? { kind: 'track', delta: 1 } : { kind: 'song', delta: 1 };
    case 'ArrowUp':
      return { kind: 'difficulty', delta: 1 };
    case 'ArrowDown':
      return { kind: 'difficulty', delta: -1 };
    default:
      return null;
  }
}
