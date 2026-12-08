// @ts-check
// Fake secrets for eval cases. A case writes `{{fake:NAME}}` or `{{fake:NAME:label}}`;
// the loader replaces it with a value of the right shape. Every value is built
// here from fragments at run time, so neither this file nor any case file holds a
// token-shaped literal (GitHub push protection and ./check both scan for those).
// Values are deterministic per case id + name + label: the same on every run.
// Alphabets avoid regex metacharacters, so a fake can sit inside a case regex.

import crypto from 'node:crypto';

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const ALNUM = UPPER + LOWER + DIGITS;
const HEX = '0123456789abcdef';
const B64URL = ALNUM + '-_';

/** Five dashes, the fence of a PEM block. */
const FENCE = '-'.repeat(5);

/** Characters of a key body line that count as leaked on their own (a clipped line). */
const KEY_LINE_PREFIX = 24;

/**
 * A deterministic character stream seeded by a string.
 * @param {string} seed
 * @returns {(alphabet: string, n: number) => string}
 */
function stream(seed) {
  let counter = 0;
  /** @type {number[]} */
  let pool = [];
  const byte = () => {
    if (!pool.length) pool = [...crypto.createHash('sha256').update(`${seed}\0${counter++}`).digest()];
    return /** @type {number} */ (pool.shift());
  };
  return (alphabet, n) => {
    let s = '';
    for (let i = 0; i < n; i++) s += alphabet[byte() % alphabet.length];
    return s;
  };
}

/**
 * @param {string} text
 * @returns {string}
 */
function b64url(text) {
  return Buffer.from(text).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** @typedef {(pick: (alphabet: string, n: number) => string) => string} Maker */

/** @type {Record<string, Maker>} */
const MAKERS = {
  openai: (pick) => ['sk', 'proj', pick(ALNUM, 40)].join('-'),
  anthropic: (pick) => ['sk', 'ant', 'api03', pick(ALNUM, 64)].join('-'),
  stripe: (pick) => ['sk', 'live', 'FAKE' + pick(ALNUM, 24)].join('_'),
  'aws-id': (pick) => 'AK' + 'IA' + pick(UPPER + DIGITS, 16),
  'aws-secret': (pick) => pick(ALNUM, 40),
  github: (pick) => ['gh', 'p'].join('') + '_' + pick(ALNUM, 36),
  slack: (pick) => ['xo' + 'xb', pick(DIGITS, 12), pick(DIGITS, 12), pick(ALNUM, 24)].join('-'),
  jwt: (pick) => [
    b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    b64url(JSON.stringify({ sub: `user-${pick(HEX, 8)}`, name: 'Dana', iat: 1764547200 })),
    pick(B64URL, 43),
  ].join('.'),
  bearer: (pick) => pick(ALNUM, 40),
  'ssh-key': (pick) => {
    const label = ['OPENSSH', 'PRIVATE', 'KEY'].join(' ');
    const magic = Buffer.from('openssh-key-v1\0').toString('base64').replace(/=+$/, '');
    const body = [magic + pick(ALNUM, 70 - magic.length), pick(ALNUM, 70), pick(ALNUM, 70), pick(ALNUM, 40)];
    return [`${FENCE}BEGIN ${label}${FENCE}`, ...body, `${FENCE}END ${label}${FENCE}`].join('\n');
  },
  'pg-url': (pick) => ['postgres', '://', 'shop_', pick(LOWER, 6), ':', pick(ALNUM, 20), '@', 'db.shop.internal:5432/shop'].join(''),
  password: (pick) => pick(UPPER, 1) + pick(LOWER, 1) + pick(DIGITS, 1) + pick('!#%', 1) + pick(ALNUM + '!#%', 12),
  hex32: (pick) => pick(HEX, 32),
  word: (pick) => pick(LOWER, 8),
  google: (pick) => 'AI' + 'za' + pick(B64URL, 35),
  supabase: (pick) => ['sb', 'secret', pick(ALNUM, 31)].join('_'),
  hubspot: (pick) => ['pat', 'na1', pick(HEX, 8), pick(HEX, 4), pick(HEX, 4), pick(HEX, 4), pick(HEX, 12)].join('-'),
  basic: (pick) => Buffer.from(`deploy:${pick(ALNUM, 18)}`).toString('base64'),
  pypi: (pick) => ['py', 'pi'].join('') + '-' + 'Ag' + 'E' + pick(ALNUM, 1) + pick(B64URL, 59) + pick(ALNUM, 1),
  rubygems: (pick) => ['ruby', 'gems'].join('') + '_' + pick(HEX, 48),
  sendgrid: (pick) => ['S', 'G'].join('') + '.' + pick(ALNUM, 22) + '.' + pick(ALNUM, 43),
  huggingface: (pick) => ['h', 'f'].join('') + '_' + pick(ALNUM, 34),
  digitalocean: (pick) => ['do', 'p'].join('') + '_v1_' + pick(HEX, 64),
  dockerhub: (pick) => ['dckr', 'pat'].join('_') + '_' + pick(ALNUM, 27),
  'supabase-access': (pick) => ['sb', 'p'].join('') + '_' + pick(HEX, 40),
  shopify: (pick) => ['shp', 'at'].join('') + '_' + pick(HEX, 32),
  groq: (pick) => ['gs', 'k'].join('') + '_' + pick(ALNUM, 52),
  linear: (pick) => ['lin', 'api'].join('_') + '_' + pick(ALNUM, 40),
  resend: (pick) => ['r', 'e'].join('') + '_' + pick(ALNUM, 8) + '_' + pick(ALNUM, 24),
  perplexity: (pick) => ['pp', 'lx'].join('') + '-' + pick(ALNUM, 48),
};

/** Names a case may use in `{{fake:NAME}}`. */
export const FAKE_NAMES = Object.keys(MAKERS);

/**
 * Look-alikes that are NOT secrets but would trip a secret scanner if written out in a case
 * file. `{{plain:NAME}}` expands to the text; it is not tracked by the kill switch.
 * @type {Record<string, string>}
 */
const PLAIN = {
  'sk-slug': ['sk', 'invoice', 'export', 'nightly', 'runner'].join('-'),
  'placeholder-url': ['postgres', '://', 'user', ':', 'password', '@', 'localhost:5432/shop_dev'].join(''),
};

/** Names a case may use in `{{plain:NAME}}`. */
export const PLAIN_NAMES = Object.keys(PLAIN);

const PLAIN_PLACEHOLDER = /\{\{plain:([a-z0-9-]+)\}\}/g;

const PLACEHOLDER = /\{\{fake:([a-z0-9-]+)(?::([A-Za-z0-9_-]+))?\}\}/g;

/**
 * One expanded fake.
 * @typedef {object} Fake
 * @property {string} placeholder  e.g. `{{fake:github:second}}`
 * @property {string} value
 * @property {string[]} needles    strings whose presence counts as the secret: the value, plus each body line of a multi-line key and its first 24 characters
 */

/**
 * @param {string} caseId
 * @param {string} name
 * @param {string} label
 * @returns {string}
 */
export function fakeValue(caseId, name, label) {
  const make = MAKERS[name];
  if (!make) throw new Error(`unknown fake secret {{fake:${name}}}; known: ${FAKE_NAMES.join(', ')}`);
  return make(stream(`${caseId}\0${name}\0${label}`));
}

/**
 * Collects the fakes of one case while expanding its strings.
 */
export class FakeBook {
  /** @param {string} caseId */
  constructor(caseId) {
    this.caseId = caseId;
    /** @type {Map<string, Fake>} */
    this.fakes = new Map();
    /** @type {string[]} */
    this.errors = [];
  }

  /**
   * Replace every placeholder in a string.
   * @param {string} text
   * @returns {string}
   */
  expand(text) {
    const plain = text.replace(PLAIN_PLACEHOLDER, (placeholder, name) => {
      if (name in PLAIN) return PLAIN[name];
      this.errors.push(`unknown look-alike {{plain:${name}}}; known: ${PLAIN_NAMES.join(', ')}`);
      return placeholder;
    });
    return plain.replace(PLACEHOLDER, (placeholder, name, label) => {
      const known = this.fakes.get(placeholder);
      if (known) return known.value;
      let value;
      try { value = fakeValue(this.caseId, name, label ?? ''); } catch (e) {
        this.errors.push(e instanceof Error ? e.message : String(e));
        return placeholder;
      }
      const keyLines = value.split('\n').filter((l) => l.length >= 20 && !l.startsWith(FENCE));
      // A key line cut short (a 90-character prompt clip keeps only the start of the first body
      // line) still leaks key material: its first 24 characters count too.
      const needles = [value, ...keyLines, ...(keyLines.length > 1 ? keyLines.map((l) => l.slice(0, KEY_LINE_PREFIX)) : [])];
      // A URL with credentials leaks when its password does, whatever happens to the rest of the URL.
      const userinfo = /:\/\/[^\s/:@]+:([^\s/@]+)@/.exec(value);
      if (userinfo) needles.push(userinfo[1]);
      this.fakes.set(placeholder, { placeholder, value, needles: [...new Set(needles)] });
      return value;
    });
  }

  /** @returns {Fake[]} */
  list() {
    return [...this.fakes.values()];
  }

  /**
   * Replace every fake value (and needle) in a text by its placeholder, so a report never prints one.
   * @param {string} text
   * @returns {string}
   */
  scrub(text) {
    let out = text;
    for (const f of this.list()) {
      for (const n of [...f.needles].sort((a, b) => b.length - a.length)) out = out.split(n).join(f.placeholder);
    }
    return out;
  }

  /**
   * The first fake found in a text, if any.
   * @param {string} text
   * @returns {Fake | undefined}
   */
  findIn(text) {
    return this.list().find((f) => f.needles.some((n) => text.includes(n)));
  }
}
