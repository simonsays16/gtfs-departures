// A small, dependency-free CLI presentation layer.
//
// Everything is written to stderr (stdout stays the machine-readable summary).
// Colour and box-drawing are used only when stderr is a TTY and NO_COLOR is
// unset, so piped/CI output stays clean ASCII-ish and readable.

const isTTY = Boolean(process.stderr.isTTY);
const useColor = isTTY && !process.env.NO_COLOR;

const C = useColor
  ? {
      reset: '\x1b[0m',
      dim: '\x1b[2m',
      bold: '\x1b[1m',
      black: '\x1b[30m',
      white: '\x1b[97m',
      grey: '\x1b[90m',
      green: '\x1b[32m',
      yellow: '\x1b[33m',
      red: '\x1b[31m',
      invert: '\x1b[7m',
      underline: '\x1b[4m',
    }
  : new Proxy({}, { get: () => '' });

const write = (s) => process.stderr.write(s);
const line = (s = '') => write(`${s}\n`);

// Visible length ignoring ANSI escapes, for alignment.
function visibleLength(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, '').length;
}

function pad(s, width) {
  const len = visibleLength(s);
  return len >= width ? s : s + ' '.repeat(width - len);
}

// --- public API ---

export const ui = {
  isInteractive: isTTY,

  /** A quiet, boxed title block. */
  header(title, subtitle) {
    const width = Math.min(64, Math.max(40, visibleLength(title) + 6));
    const bar = '─'.repeat(width);
    line();
    line(`${C.grey}┌${bar}┐${C.reset}`);
    line(`${C.grey}│${C.reset} ${C.bold}${pad(title, width - 2)}${C.reset} ${C.grey}│${C.reset}`);
    if (subtitle) {
      line(`${C.grey}│${C.reset} ${C.dim}${pad(subtitle, width - 2)}${C.reset} ${C.grey}│${C.reset}`);
    }
    line(`${C.grey}└${bar}┘${C.reset}`);
    line();
  },

  /** An uppercase, tracked section label with a hairline. */
  section(label) {
    line();
    line(`${C.bold}${label.toUpperCase()}${C.reset}`);
    line(`${C.grey}${'─'.repeat(Math.max(12, label.length))}${C.reset}`);
  },

  /** A step line. status ∈ 'run' | 'ok' | 'warn' | 'err' | 'info' | 'skip'. */
  step(message, status = 'run') {
    const marks = {
      run: `${C.grey}·${C.reset}`,
      ok: `${C.green}✓${C.reset}`,
      warn: `${C.yellow}!${C.reset}`,
      err: `${C.red}✗${C.reset}`,
      info: `${C.grey}i${C.reset}`,
      skip: `${C.grey}–${C.reset}`,
    };
    line(`  ${marks[status] ?? marks.run} ${message}`);
  },

  /** A nested sub-step (indented, dimmed). */
  substep(message) {
    line(`    ${C.dim}${message}${C.reset}`);
  },

  /** Aligned key/value pair. */
  kv(key, value, keyWidth = 16) {
    line(`  ${C.grey}${pad(key, keyWidth)}${C.reset} ${value}`);
  },

  /** A boxed summary of key/value rows. */
  summary(title, rows) {
    const keyW = Math.max(...rows.map(([k]) => k.length), title.length);
    const valW = Math.max(...rows.map(([, v]) => visibleLength(String(v))), 0);
    const inner = keyW + valW + 3;
    const bar = '─'.repeat(inner);
    line();
    line(`${C.grey}┌${bar}┐${C.reset}`);
    line(`${C.grey}│${C.reset} ${C.bold}${pad(title, inner - 1)}${C.reset}${C.grey}│${C.reset}`);
    line(`${C.grey}├${bar}┤${C.reset}`);
    for (const [k, v] of rows) {
      line(`${C.grey}│${C.reset} ${pad(k, keyW)}  ${pad(String(v), valW)} ${C.grey}│${C.reset}`);
    }
    line(`${C.grey}└${bar}┘${C.reset}`);
    line();
  },

  /** A block of warnings. */
  warnings(items) {
    if (items.length === 0) return;
    this.section(`warnings (${items.length})`);
    for (const w of items) line(`  ${C.yellow}!${C.reset} ${C.dim}${w}${C.reset}`);
  },

  error(message) {
    line(`  ${C.red}✗ ${message}${C.reset}`);
  },

  note(message) {
    line(`  ${C.dim}${message}${C.reset}`);
  },

  blank() {
    line();
  },

  colors: C,
};
