// @ts-check
// Secret detection and redaction. Nothing the plugin keeps or emits may hold a secret.
// Three sources (docs/CONTRACT.md section 5): known token shapes, KEY=value pairs
// whose key looks secret, and any non-trivial value found in the project's .env* files.
// The patterns below describe shapes only; no example token is written anywhere.

import fs from 'node:fs';
import { findFiles } from './walk.mjs';

/**
 * @typedef {object} SecretHit
 * @property {string} kind   "token pattern", "env value" or "secret assignment"
 * @property {number} index  offset of the secret value in the scanned text
 * @property {number} length length of the secret value
 */

export const REDACTED = '[redacted]';

/** Token shapes. Each regex matches the secret itself (global flag required). */
const TOKEN_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, // payment provider keys
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g, // sk- style API keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bpypi-AgE[A-Za-z0-9_-]{50,}/g, // PyPI upload token
  /\brubygems_[0-9a-f]{48}\b/g, // RubyGems key
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bxapp-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\bsb_secret_[A-Za-z0-9_-]{10,}/g, // Supabase secret key
  /\bpat-[a-z]{2,4}\d?-[A-Za-z0-9-]{20,}/g, // regional private app tokens
];

/** Command-line credentials. Group 1 is the secret value. */
const CLI_CREDENTIALS = [
  /\b(?:mysql|mariadb|mysqldump|mysqladmin)\b[^\n|;&]*?\s-p['"]?([^\s'"]+)/g, // -pVALUE glued
  /\bsshpass\s+-p\s*['"]?([^\s'"]+)/g,
  /(?:\s-u|\s--user)(?:\s+|=)['"]?[^\s:'"]{0,128}:([^\s'"]+)/g, // curl -u user:VALUE (the password may hold an @)
];
/** A header or `name: value` line whose name looks secret. Groups: 1 name, 2 value. */
const COLON_PAIR = /(?<![\w-])([A-Za-z][\w-]{0,63})[ \t]*:[ \t]*['"]?([^\s'",;}]+)/g;
/** A password said in prose. Group 1 is the value. */
/** Credential words for the prose forms. */
const CRED = String.raw`(?:passwords?|passwd|passphrase|pwd|secrets?|tokens?|api[ _-]?keys?|access[ _-]?keys?|credentials)`;
/**
 * Credentials said in prose (section 5). Group 1 is the value, which counts only when it is a strong word:
 * a credential word, at most six words, then is/are/=/: and the value; an upper-case secret name then is/to/as
 * and the value; the value then "as the/our/my" and a credential word; login/user/username/credentials,
 * a name, then / or : and the value.
 */
const PROSE = [
  new RegExp(String.raw`\b${CRED}\b(?:[ \t]+[^\s.!?;:=]{1,40}){0,6}?[ \t]*(?:\bis\b|\bare\b|=|:)[ \t]*['"]?([^\s'"]{1,200})`, 'gi'),
  /\b[A-Z][A-Z0-9_]{0,63}(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE)[A-Z0-9_]{0,63}\s+(?:is|to|as)\s+['"]?([^\s'"]{1,200})/g,
  new RegExp(String.raw`(?<![^\s'"(])([^\s'"]{8,200})\s+as\s+(?:the|our|my)\s+${CRED}\b`, 'gi'),
  /\b(?:login|user|username|credentials)\b(?:\s+(?:is|are))?\s+[^\s/:]{1,64}\s*[/:]\s*['"]?([^\s'"]{1,200})/gi,
];

/** URL userinfo password (the part between the colon and the at sign). Group 1 is the password. */
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@'"]{0,128}:([^\s/@'"]+)@/gi;
/** Authorization headers: group 1 is the credential. */
const BEARER = /\b(?:(Bearer)(?:\s|\\\r?\n)+([A-Za-z0-9._~+/=-]{12,})|(Basic)(?:\s|\\\r?\n)+([A-Za-z0-9+/=._-]{8,}))/gi;

/** Key names that make the assigned value a secret. */
const SECRET_KEY = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL)/i;
/** KEY=value (also `export KEY=value`, `KEY="value"`). Groups: 1 key, 2 quoted value, 3 bare value. */
const ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_.-]{0,63})([ \t]*)(?<![=!<>])=(?!=)((?:[ \t]|\\\r?\n)*)(?:"((?:[^"\\\n]|\\.)*)"|\$?'((?:[^'\\\n]|\\.)*)'|([^\s'"`;,)]+))/g;
/** "key": "value" in JSON/YAML. Groups: 1 key, 2 value. */
const JSON_PAIR = /\\?["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\?["']\s*:\s*(?:\\?"([^"\\\n]+)\\?"|'([^'\n]+)')/g;
/** --password value / --token=value style flags. Groups: 1 flag name, 2 value. */
const FLAG_PAIR = /(?:^|\s)--?([A-Za-z0-9-]{0,40}(?:password|passwd|token|secret|api-key|apikey))(?:=|(?:\s|\\\r?\n)+)['"]?([^\s'"\\-][^\s'"]*)/gi;

/** Values too common to be a secret even when they sit in .env. */
const COMMON_VALUES = new Set([
  'true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none', 'nil', 'undefined',
  'development', 'production', 'staging', 'test', 'testing', 'local', 'dev', 'prod',
  'debug', 'info', 'warn', 'warning', 'error', 'localhost', 'example', 'changeme',
  'default', 'enabled', 'disabled', 'redacted',
]);

/**
 * A placeholder or reference rather than a real value: $VAR, ${VAR}, <value>, [redacted], ***.
 * @param {string} value
 * @returns {boolean}
 */
function isPlaceholder(value) {
  return /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^>]*>|\[[^\]]*\]|\*+|\.\.\.|…)$/i.test(value) || value === ''
    || /^(?:x{3,}|changeme|change[-_]me|replace[-_]?me|placeholder|dummy|example|todo|tbd|none|null|secret|password|passwd|pass|pwd|redacted)$/i.test(value)
    || /^(?:your|my|insert|enter|put)[-_][a-z_-]*$|^[a-z_-]*[-_]here$/i.test(value); // the whole value is a placeholder word
}

/**
 * Values that only look secret: a git SHA, a UUID, a 64-hex digest, an integrity hash.
 * @param {string} value
 * @returns {boolean}
 */
function lookalike(value) {
  return /^[0-9a-f]{40}$/i.test(value) || /^[0-9a-f]{64}$/i.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) || /^sha(?:256|384|512)-/.test(value);
}

/**
 * The colon and prose forms count only for one word of 8+ characters with a letter and a digit.
 * @param {string} value
 * @returns {boolean}
 */
function strongWord(value) {
  return value.length >= 8 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

/**
 * A number or one of a fixed list of setting words: never a secret value.
 * Nothing else is exempt for being short or word-like (real passwords are often plain words).
 * @param {string} value
 * @returns {boolean}
 */
function everyday(value) {
  return /^-?\d+(?:\.\d+)?$/.test(value) || SETTING_WORDS.has(value.toLowerCase());
}

const SETTING_WORDS = new Set(['true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none', 'development', 'production', 'staging', 'test', 'local', 'debug', 'info', 'localhost']);

/** Key names that say where a secret lives, not what it is. */
const LOCATION_KEY = /_(?:FILE|PATH|DIR|NAME|HINT)$/i;

/**
 * A file path rather than a credential (a key's location is not a secret).
 * @param {string} value
 * @returns {boolean}
 */
function looksLikePath(value) {
  return /^(?:~|\$HOME|\.{1,2})?\/[^\s]*$/.test(value) || /^[\w.-]+(?:\/[\w.-]+)*\.(?:pem|key|p12|pfx|crt|cer|pub|json|txt)$/i.test(value);
}

/**
 * Is this .env value worth treating as a secret?
 * @param {string} value
 * @param {string} key
 * @returns {boolean}
 */
function envValueCounts(value, key) {
  const v = value.trim();
  if (isPlaceholder(v) || looksLikePath(v)) return false;
  if (COMMON_VALUES.has(v.toLowerCase())) return false;
  if (/^\d+(?:\.\d+)*$/.test(v)) return false; // ports, versions, counts
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?$/i.test(v)) return false;
  return v.length >= (SECRET_KEY.test(key) ? 4 : 6);
}

/** @type {Map<string, string[]>} */
const envCache = new Map();

/**
 * Values from the project's `.env*` and `.envrc` files, up to four folders down from the
 * store root (not example/sample/template files, at most 50 files).
 * Read on demand, never stored anywhere.
 * @param {string} projectDir
 * @returns {string[]} longest first
 */
export function envValues(projectDir) {
  const cached = envCache.get(projectDir);
  if (cached) return cached;
  /** @type {Set<string>} */
  const values = new Set();
  const files = findFiles(projectDir, 4, (n) => (n === '.envrc' || /^\.env(?:\..+)?$/.test(n)) && !/\.(?:example|sample|template|dist|defaults)$/i.test(n), 50);
  for (const full of files) {
    let text = '';
    try {
      text = fs.readFileSync(full, 'utf8').slice(0, 64 * 1024);
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/.exec(line);
      if (!m) continue;
      let v = m[2].trim();
      const q = /^(["'])((?:\\.|(?!\1).)*)\1/.exec(v); // quoted, maybe followed by a # comment
      if (q) v = q[2];
      else v = v.replace(/\s+#.*$/, '').trim();
      if (envValueCounts(v, m[1])) values.add(v);
    }
  }
  const list = [...values].sort((a, b) => b.length - a.length);
  envCache.set(projectDir, list);
  return list;
}

/**
 * Find secrets in text: known token shapes, KEY=VALUE with a secret-looking key,
 * and any value present in the project's `.env*` files.
 * @param {string} text
 * @param {string} projectDir
 * @returns {SecretHit[]}
 */
export function findSecrets(text, projectDir) {
  if (!text) return [];
  const hits = scan(text, projectDir);
  // Shell line continuations (backslash, newline, indentation) join two lines into one word
  // for the shell. Scan the joined copy too and map its hits back onto the original text,
  // so every form is covered across a continuation, including a value split in the middle.
  if (/\\\r?\n/.test(text)) {
    /** @type {number[]} */
    const map = [];
    let joined = '';
    const re = /\\\r?\n[ \t]*/g;
    let pos = 0;
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      for (let k = pos; k < at; k++) { map.push(k); joined += text[k]; }
      pos = at + m[0].length;
    }
    for (let k = pos; k < text.length; k++) { map.push(k); joined += text[k]; }
    for (const h of scan(joined, projectDir)) {
      if (h.length <= 0) continue;
      const start = map[h.index];
      const end = map[h.index + h.length - 1] + 1;
      hits.push({ kind: h.kind, index: start, length: end - start });
    }
  }
  return hits.filter((h) => h.length > 0).sort((a, b) => a.index - b.index);
}

/**
 * One pass of every secret form over a text.
 * @param {string} text
 * @param {string} projectDir
 * @returns {SecretHit[]}
 */
function scan(text, projectDir) {
  /** @type {SecretHit[]} */
  const hits = [];
  for (const re of TOKEN_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (/^sk-[a-z]+(?:-[a-z]+)*$/.test(m[0])) continue; // a skill or package slug
      hits.push({ kind: 'token pattern', index: m.index ?? 0, length: m[0].length });
    }
  }
  for (const m of text.matchAll(URL_CREDENTIALS)) {
    const pw = m[1];
    if (isPlaceholder(pw)) continue;
    hits.push({ kind: 'token pattern', index: (m.index ?? 0) + m[0].lastIndexOf(pw + '@'), length: pw.length });
  }
  for (const m of text.matchAll(BEARER)) {
    const word = m[1] ?? m[3] ?? '';
    const v = m[2] ?? m[4] ?? '';
    if (isPlaceholder(v)) continue;
    // exact Bearer/Basic always counts; another letter case needs a credential-looking word, not prose
    if (word !== 'Bearer' && word !== 'Basic' && !strongWord(v) && v.length < 20) continue;
    hits.push({ kind: 'token pattern', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
  }
  for (const re of CLI_CREDENTIALS) {
    for (const m of text.matchAll(re)) {
      const v = m[1];
      if (!v || isPlaceholder(v) || looksLikePath(v)) continue;
      hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
    }
  }
  for (const m of text.matchAll(COLON_PAIR)) {
    if (!SECRET_KEY.test(m[1]) || LOCATION_KEY.test(m[1]) || /^https?$/i.test(m[1])) continue;
    const v = m[2];
    if (!strongWord(v) || isPlaceholder(v) || looksLikePath(v) || lookalike(v)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
  }
  for (const re of PROSE) {
    for (const m of text.matchAll(re)) {
      const v = m[1].replace(/[.,;:!?)]+$/, '');
      if (!strongWord(v) || isPlaceholder(v) || looksLikePath(v) || lookalike(v)) continue;
      const at = (m.index ?? 0) + m[0].lastIndexOf(m[1]);
      hits.push({ kind: 'secret assignment', index: at, length: v.length });
    }
  }
  for (const m of text.matchAll(ASSIGNMENT)) {
    const key = m[1];
    const value = m[4] ?? m[5] ?? m[6] ?? '';
    if (!SECRET_KEY.test(key) || LOCATION_KEY.test(key) || isPlaceholder(value) || looksLikePath(value) || lookalike(value)) continue;
    if (everyday(value)) continue;
    const prose = /[a-z]/.test(key) || m[2] !== '' || /[ \t]/.test(m[3]);
    if (prose && !strongWord(value)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(value), length: value.length });
  }
  for (const m of text.matchAll(JSON_PAIR)) {
    const v = m[2] ?? m[3] ?? '';
    if (!SECRET_KEY.test(m[1]) || LOCATION_KEY.test(m[1]) || isPlaceholder(v) || looksLikePath(v) || lookalike(v) || everyday(v)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
  }
  for (const m of text.matchAll(FLAG_PAIR)) {
    if (isPlaceholder(m[2]) || looksLikePath(m[2]) || lookalike(m[2]) || !strongWord(m[2])) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(m[2]), length: m[2].length });
  }
  for (const value of envValues(projectDir)) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(value, from);
      if (i === -1) break;
      hits.push({ kind: 'env value', index: i, length: value.length });
      from = i + value.length;
    }
  }
  return hits;
}

/**
 * @param {string} text
 * @param {string} projectDir
 * @returns {boolean}
 */
export function hasSecret(text, projectDir) {
  return findSecrets(text, projectDir).length > 0;
}

/**
 * Replace every secret in text with `[redacted]`.
 * @param {string} text
 * @param {string} projectDir
 * @returns {string}
 */
export function redact(text, projectDir) {
  if (!text) return text;
  const hits = findSecrets(text, projectDir);
  if (!hits.length) return text;
  /** @type {{ start: number, end: number }[]} */
  const spans = [];
  for (const h of hits) {
    const last = spans[spans.length - 1];
    const end = h.index + h.length;
    if (last && h.index <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start: h.index, end });
  }
  let out = '';
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.start) + REDACTED;
    pos = s.end;
  }
  return out + text.slice(pos);
}
