// @ts-check
// Secret detection and redaction. Nothing the plugin keeps or emits may hold a secret.
// Three sources (docs/CONTRACT.md section 5): known token shapes, KEY=value pairs
// whose key looks secret, and any non-trivial value found in the project's .env* files.
// The patterns below describe shapes only; no example token is written anywhere.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
  /(?<![A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, // payment provider keys
  /(?<![A-Za-z0-9])whsec_[A-Za-z0-9]{16,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g, // sk- style API keys
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g,
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g, // AWS access key id
  /(?<![A-Za-z0-9])pypi-AgE[A-Za-z0-9_-]{50,}/g, // PyPI upload token
  /(?<![A-Za-z0-9])rubygems_[0-9a-f]{48}(?![A-Za-z0-9])/g, // RubyGems key
  /(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /(?<![A-Za-z0-9])xapp-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{30,}/g,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /(?<![A-Za-z0-9])sb_secret_[A-Za-z0-9_-]{10,}/g, // Supabase secret key
  /(?<![A-Za-z0-9])pat-[a-z]{2,4}\d?-[A-Za-z0-9-]{20,}/g, // regional private app tokens
];

/** Command-line credentials. Group 1 is the secret value. */
const CLI_CREDENTIALS = [
  /\b(?:mysql|mariadb|mysqldump|mysqladmin)\b[^\n|;&]*?\s-p['"]?([^\s'"]+)/g, // -pVALUE glued
  /\bsshpass\s+-p\s*['"]?([^\s'"]+)/g,
  /(?:\s-u|\s--user)(?:\s+|=)['"]?[^\s:'"]{0,128}:([^\s'"]+)/g, // curl -u user:VALUE (the password may hold an @)
  /\bcurl\b(?:[^'"\n|;&]|'[^'\n]*'|"[^"\n]*"){0,300}?\s-u['"]?(?:[^\s:'"-][^\s:'"]{0,127})?:([^\s'"]{3,})/g, // curl -uuser:VALUE glued (quoted ; and & before it, the user may be empty)
  /\bdocker\s+login\b[^\n|;&]{0,300}?\s(?:-p|--password)(?:\s+|=)['"]?([^\s'"]+)/g,
  /\bdocker\s+login\b[^\n|;&]{0,300}?\s-p['"]?([^\s'"=-][^\s'"]{2,})/g, // docker login -pVALUE glued (two letters are not a password)
  /\bredis-cli\b[^\n|;&]{0,300}?\s(?:-a|--pass)(?:\s+|=)['"]?([^\s'"]+)/g,
  /\bredis-cli\b[^\n|;&]{0,300}?\s-a['"]?([^\s'"=-][^\s'"]{2,})/g, // redis-cli -aVALUE glued
  /\bprintf\s+(?:--\s+)?(?:'[^'\n]*%s[^'\n]*'|"[^"\n]*%s[^"\n]*"|%s)\s+['"]?([^\s'"|]+)['"]?\s*\|[^\n;&]{0,300}--password-stdin\b/g, // printf "%s" VALUE | ... | ... --password-stdin
  /--password-stdin\b[^\n|;&]{0,200}?<<<\s*['"]?([^\s'"]+)/g, // ... --password-stdin <<< VALUE
  /<<<\s*['"]?([^\s'"]+)['"]?[^\n|;&]{0,200}--password-stdin\b/g, // ... <<< VALUE ... --password-stdin
  /\bhtpasswd\s+-[a-zA-Z]*b[a-zA-Z]*\s+\S+\s+\S+\s+['"]?([^\s'"]+)/g, // htpasswd -b file user VALUE
  /\b(?:echo|printf)\s+(?:(?:-[neE]{1,3}|--)\s+)*['"]?([^\s'"|]+)['"]?\s*\|[^\n;&]{0,300}--password-stdin\b/g, // echo VALUE | ... | docker login --password-stdin
];

/** `redis-cli AUTH VALUE` and `redis-cli AUTH user VALUE`. Groups: 1 the first word, 2 the second. */
const REDIS_AUTH = /\bredis-cli\b[^\n|;&]{0,300}?\s(?:AUTH|auth)[ \t]+['"]?([^\s'"|;&]+)['"]?(?:[ \t]+['"]?([^\s'"|;&]+))?/g;

/** Ordinary words that follow a flag or AUTH in a sentence about a command ("never -p on the command line"). */
const SENTENCE_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'be', 'been', 'must', 'should', 'shall', 'will', 'can', 'may',
  'need', 'needs', 'needed', 'require', 'requires', 'use', 'uses', 'used', 'using', 'with', 'without',
  'from', 'to', 'for', 'of', 'on', 'in', 'at', 'by', 'as', 'and', 'or', 'not', 'no', 'never', 'always',
  'only', 'if', 'when', 'then', 'before', 'after', 'instead', 'flag', 'flags', 'option', 'options',
  'value', 'command', 'commands', 'line', 'it', 'this', 'that', 'these', 'those', 'which', 'here',
  'there', 'first', 'last', 'every', 'any', 'all', 'fails', 'failed', 'works', 'worked',
  'directly', 'manually', 'interactively', 'inline', 'locally', 'remotely', 'anywhere', 'plain',
  'raw', 'alone', 'again', 'anymore', 'because', 'since', 'but', 'so', 'unless', 'until', 'while',
  'where', 'how', 'what', 'itself', 'explicitly', 'yourself', 'ourselves', 'already', 'also',
]);
/** A header or `name: value` line whose name looks secret. Groups: 1 name, 2 value. */
const COLON_PAIR = /(?<![\w-])([A-Za-z][\w-]{0,63})[ \t]*:[ \t]*['"]?([^\s'",;}]+)/g;
/** Credential words for the prose forms. */
const CRED = String.raw`(?:passwords?|passwd|passphrase|passcode|pwd|pw|secrets?|tokens?|creds|credentials|apikeys?|(?:api|access|secret|private|auth|encryption|signing|license|master|deploy)[ _-]?keys?)`;
/** After a credential word these make it something else ("token lifetime", "password field"). */
const NOT_A_CREDENTIAL = String.raw`(?![ \t]+(?:fields?|hash|hashes|hasher|hashing|policy|length|format|prompt|input|column|param|parameter|manager|file|path|name|variable|var|header|type|lifetime|expiry|expiration|ttl|limit|count|budget|rotation|strength|rules?|requirements?|validation|encoding|algorithm|scheme|endpoint|url|page|form|screen|dialog|reset|store|vault)\b)`;
/** A strong word (8+ characters with a letter and a digit), so the pattern itself moves on past a weak one. */
const STRONG = String.raw`(?=[^\s'"]{0,199}[A-Za-z])(?=[^\s'"]{0,199}\d)[^\s'"]{8,200}`;
/** Up to n plain words of one clause. */
const words = (/** @type {number} */ n) => String.raw`(?:[ \t]+[^\s.,!?;:=()]{1,40}){0,${n}}?`;
/** What may sit between "is" and the value: a colon, a filler word, an opening quote. */
const LEAD = String.raw`(?:[ \t]*:)?(?:[ \t]+(?:now|still|just|currently|definitely|actually|probably|simply|set to|changed to))?[ \t]*`;
/**
 * Credentials said in prose (section 5). Group 1 is the value, always one strong word:
 * a credential word, up to twelve words, then is/are/was/were/be/'s/=/:/a dash and the value;
 * set/change/rotate/update/reset/switch, a credential word, then "to" and the value (either order); a credential word and the
 * value right after it; an upper-case secret name then is/to/as and the value; the value then
 * is/as/for and a credential word that ends the clause; login/user/username/credentials/creds,
 * a name, then / or : and the value.
 */
const PROSE = [
  new RegExp(String.raw`\b${CRED}\b${NOT_A_CREDENTIAL}${words(12)}(?:'s\b|[ \t]*(?:\bis\b|\bare\b|\bwas\b|\bwere\b|\bbe\b|=|:)|[ \t]+[-–—]{1,2}>?(?=[ \t]))${LEAD}(${STRONG})`, 'gi'),
  new RegExp(String.raw`\b(?:set|sets|setting|change[sd]?|changing|rotate[sd]?|rotating|update[sd]?|updating|reset|resets|resetting|switch(?:ed|es|ing)?)\b${words(4)}[ \t]+${CRED}\b${NOT_A_CREDENTIAL}${words(3)}[ \t]+to[ \t]+['"]?(${STRONG})`, 'gi'),
  new RegExp(String.raw`\b${CRED}\b${NOT_A_CREDENTIAL}${words(3)}[ \t]+(?:set|changed|rotated|updated|reset|switched)[ \t]+to[ \t]+['"]?(${STRONG})`, 'gi'),
  new RegExp(String.raw`\b${CRED}\b[ \t]+['"(]?(${STRONG})`, 'gi'),
  new RegExp(String.raw`\b[A-Z][A-Z0-9_]{0,63}(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE)[A-Z0-9_]{0,63}\s+(?:is|to|as)\s+['"]?(${STRONG})`, 'g'),
  new RegExp(String.raw`(?<![^\s'"(])(${STRONG})['")]?\s+(?:is|as|for)\s+(?:(?:the|our|my|your|a)\s+)?(?:[^\s.,!?;:=()]{1,40}\s+){0,3}?${CRED}\b(?=[ \t]*(?:$|[.,;:!?)\n]|[ \t](?:for|on|in|to|of|when|if|and|we|you|i|here|there|now)\b))`, 'gim'),
  new RegExp(String.raw`\b(?:login|user|username|credentials|creds)\b(?:\s+(?:is|are|with)|\s*[:=])?\s+[^\s/:]{1,64}\s*[/:]\s*['"]?(${STRONG})`, 'gi'),
];

/** Plain-word passwords or passphrases (8+ letters, no digit required) after explicit prose assignment (`is`/`was`/`:`/`->`). */
const PROSE_PLAIN_PASS = new RegExp(
  String.raw`\b(?:passwords?|passwd|passphrase|passcode|pwd|pw)\b${NOT_A_CREDENTIAL}${words(6)}(?:'s\b|[ \t]*(?:\bis\b|\bwas\b|:)|[ \t]+[-–—]{1,2}>?(?=[ \t]))${LEAD}(['"]?)([A-Za-z][A-Za-z0-9_!@#$%^&*.-]{7,200})\1(?=[ \t]*(?:$|[.,;:!?)\n]|[ \t]+(?:for|on|in|to|until|before|after|so|but|and)\b))`,
  'gi',
);

/** Numeric PINs and access codes (4-12 digits) after explicit assignment, excluding lengths/durations. */
const PROSE_PIN = new RegExp(
  String.raw`\b(?:pin|pin[ _-]?code|passcode|access[ _-]?code|door[ _-]?code|alarm[ _-]?code|unlock[ _-]?code)\b${NOT_A_CREDENTIAL}${words(4)}(?:'s\b|[ \t]*(?:\bis\b|\bwas\b|=|:))[ \t]*['"]?(\d{4,12})\b(?![ \t]*(?:digits?|chars?|characters?|bytes?|bits?|ms|s|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\b)`,
  'gi',
);

/** Ordinary English predicates that follow "password is ..." without being a password value. */
const PROSE_PREDICATES = new Set([
  'required', 'optional', 'encrypted', 'hashed', 'salted', 'rotated', 'generated', 'injected',
  'provided', 'configured', 'managed', 'protected', 'sensitive', 'case-sensitive', 'case-insensitive',
  'mandatory', 'disabled', 'enabled', 'expired', 'unknown', 'missing', 'different', 'unchanged',
  'available', 'validated', 'enforced', 'expected', 'accepted', 'rejected', 'forbidden', 'ignored',
  'excluded', 'included', 'automatic', 'randomly', 'dynamically', 'externally', 'somewhere',
  'anywhere', 'everyone', 'standard', 'separate', 'specific', 'personal', 'internal', 'external',
  'anything', 'something', 'plaintext', 'documented', 'specified', 'described', 'referenced',
  'mentioned', 'inherited', 'overridden', 'everything', 'remembered', 'hardcoded', 'committed',
  'checked', 'verified', 'imported', 'exported', 'readable', 'writable',
]);

/** URL userinfo password (the part between the colon and the at sign). Group 1 is the password. */
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@'"]{0,128}:([^\s/@'"]+)@/gi;
/** Authorization headers: group 1 is the credential. */
const BEARER = /\b(?:(Bearer)(?:\s|\\\r?\n)+([A-Za-z0-9._~+/=-]{12,})|(Basic)(?:\s|\\\r?\n)+([A-Za-z0-9+/=._-]{8,}))/gi;

/** Key names that make the assigned value a secret. */
const SECRET_KEY = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL)/i;
/** Upper-case names that end in _PWD (`MYSQL_PWD`) or are AUTH or end in _AUTH (`BASIC_AUTH`). */
const SECRET_KEY_UPPER = /[A-Z0-9]_PWD$|^AUTH$|[A-Z0-9]_AUTH$/;
/** KEY=value (also `export KEY=value`, `KEY="value"`). Groups: 1 key, 2 quoted value, 3 bare value. */
const ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_.-]{0,63})([ \t]*)(?<![=!<>])=(?!=)((?:[ \t]|\\\r?\n)*)(?:"((?:[^"\\\n]|\\.)*)"|\$?'((?:[^'\\\n]|\\.)*)'|([^\s'"`;,)]+))/g;
/** "key": "value" in JSON/YAML. Groups: 1 key, 2 value. */
const JSON_PAIR = /\\?["']([A-Za-z_][A-Za-z0-9_.-]{0,63})\\?["']\s*:\s*(?:\\?"([^"\\\n]+)\\?"|'([^'\n]+)')/g;
/** --password value / --token=value style flags. Groups: 1 flag name, 2 `=` or the space, 3 value. */
const FLAG_PAIR = /(?:^|\s)--?([A-Za-z0-9-]{0,40}(?:password|passwd|passphrase|token|secret|api-key|apikey)|(?:[A-Za-z0-9-]{0,40}-)?(?:pass|pwd))(=|(?:\s|\\\r?\n)+)['"]?([^\s'"\\-][^\s'"]*)/gi;

/** Values too common to be a secret even when they sit in .env. */
const COMMON_VALUES = new Set([
  'true', 'false', 'yes', 'no', 'on', 'off', 'null', 'none', 'nil', 'undefined',
  'development', 'production', 'staging', 'test', 'testing', 'local', 'dev', 'prod',
  'debug', 'info', 'warn', 'warning', 'error', 'localhost', 'example', 'changeme',
  'default', 'enabled', 'disabled', 'redacted',
]);

/**
 * An ordinary sentence word, not a value: what follows a spaced flag in prose about a command.
 * @param {string} value
 * @returns {boolean}
 */
function sentenceWord(value) {
  return SENTENCE_WORDS.has(value.replace(/[.,;:?]+$/, '').toLowerCase());
}

/**
 * A captured command-line value without the punctuation that closes what it stood in:
 * a backtick, a parenthesis, the comma or full stop of the sentence.
 * @param {string} value
 * @returns {string}
 */
function bareValue(value) {
  return value.replace(/[`).,;]+$/, '');
}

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
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) || /^sha(?:256|384|512)-/.test(value)
    || /^[A-Za-z_$][\w$.]*\(/.test(value); // a call expression: code (`key = idOf(x)`), not a value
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
 * A strong-looking word that prose uses for something else: an algorithm or encoding
 * name (`argon2id`, `pbkdf2_sha256`, `base64url`) or a number with its unit (`30minutes`).
 * Only the prose forms skip these; after `KEY=` nothing is exempt.
 * @param {string} value
 * @returns {boolean}
 */
function proseTerm(value) {
  return /^(?:argon2|pbkdf2|bcrypt|scrypt|sha-?\d|md5|hmac|hs\d|rs\d|es\d|ed25519|base(?:32|58|64)|utf-?(?:8|16)|oauth|aes-?\d|x509|pkcs|rfc\d|iso-?\d)/i.test(value)
    || /^\d+(?:\.\d+)?(?:ms|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?|d|days?|weeks?|months?|years?|b|kb|mb|gb|tb|bytes?|chars?|characters?|digits?|bits?|words?|lines?|tokens?|requests?)$/i.test(value);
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
const LOCATION_KEY = /_(?:FILE|PATH|DIR|NAME|HINT|HEADER)$/i;

/** Key names in `.env*` files whose values are always treated as secrets (even plain words). */
const ENV_SECRET_KEY = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|SALT|HMAC|SIGNING|PRIVATE|CERT|COOKIE|SESSION|JWT|OAUTH|WEBHOOK|DSN|DATABASE_URL|REDIS_URL|MONGO|AUTH$|(?:^|_)PWD$)/i;

/** Standard cloud region identifiers (not secrets even though they contain letters and a digit). */
const CLOUD_REGION = /^(?:us|eu|ap|ca|sa|me|af|il|cn)-(?:north|south|east|west|central|northeast|northwest|southeast|southwest)-\d$/i;

/**
 * A file path rather than a credential (a key's location is not a secret).
 * @param {string} value
 * @returns {boolean}
 */
function looksLikePath(value) {
  return /^(?:~|\$HOME|\.{1,2})?\/[^\s]*$/.test(value) || /^[\w.-]+(?:\/[\w.-]+)*\.(?:pem|key|p12|pfx|crt|cer|pub|json|txt)$/i.test(value);
}

/**
 * Is this .env value worth treating as a secret, and why?
 * Values under secret-looking keys always count (length >= 4): 'secret-key'. Values under
 * ordinary config keys (DB_USER=postgres, AWS_REGION=eu-west-1, APP_NAME=orderflow) count
 * only when the value itself has credential shape (URL credentials, strong word, or long
 * mixed-case/encoded token): 'shape'; envValues then drops those the repo already commits.
 * @param {string} value
 * @param {string} key
 * @returns {'secret-key' | 'shape' | null}
 */
function envValueShape(value, key) {
  const v = value.trim();
  if (isPlaceholder(v) || looksLikePath(v)) return null;
  if (COMMON_VALUES.has(v.toLowerCase())) return null;
  if (/^\d+(?:\.\d+)*$/.test(v)) return null; // ports, versions, counts
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?$/i.test(v)) return null;
  if (ENV_SECRET_KEY.test(key) && !LOCATION_KEY.test(key)) return v.length >= 4 ? 'secret-key' : null;
  if (/:\/\/[^\s/:@'"]+:[^\s/@'"]+@/.test(v)) return 'shape';
  if (CLOUD_REGION.test(v) || proseTerm(v)) return null;
  if (strongWord(v)) return 'shape';
  if (v.length >= 16 && !/\s/.test(v) && (/[A-Z]/.test(v) && /[a-z]/.test(v) || /[+/=]/.test(v))) return 'shape';
  return null;
}

/** A credential in a URL's query string. Group 1 is the value. */
const QUERY_CREDENTIAL = /[?&](?:password|passwd|pass|pwd|token|access_token|apikey|api_key|api-key|secret|key)=([^&#\s'"]+)/gi;

/**
 * The secret parts of a URL value from a `.env` file: the userinfo password and query-string
 * credentials, each at least 4 characters and not a placeholder, a common value or a number.
 * @param {string} value
 * @returns {string[]}
 */
function urlSecrets(value) {
  if (!/^(?:[a-z][a-z0-9+.-]{0,31}:){1,2}\/\//i.test(value)) return [];
  /** @type {string[]} */
  const out = [];
  const add = (/** @type {string} */ raw) => {
    const hex = (/** @type {(h: string) => string} */ f) => raw.replace(/%[0-9a-f]{2}/gi, f);
    for (const v of new Set([raw, decode(raw), hex((h) => h.toUpperCase()), hex((h) => h.toLowerCase())])) {
      // a short number is a port or a count, not a password
      if (v.length >= 4 && !isPlaceholder(v) && !COMMON_VALUES.has(v.toLowerCase()) && !/^\d{1,5}$/.test(v)) out.push(v);
    }
  };
  const user = /^(?:[a-z][a-z0-9+.-]{0,31}:){1,2}\/\/[^\s/:@'"]{0,128}:([^\s/@'"]+)@/i.exec(value);
  if (user) add(user[1]);
  for (const m of value.matchAll(QUERY_CREDENTIAL)) add(m[1]);
  return out;
}

/**
 * @param {string} s
 * @returns {string}
 */
function decode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Most values sent to one `git grep` (a .env rarely has more ordinary keys than this). */
const MAX_PUBLIC_CHECK = 200;

/**
 * The values that already appear in the repository's tracked files, other than the
 * .env files themselves: public configuration (an app id in app.json, a site URL in
 * the README), not a secret. One `git grep` over the tracked files; outside git, or
 * when git fails or is slow, nothing counts as public.
 * @param {string} projectDir
 * @param {string[]} values
 * @param {string[]} envFiles absolute paths of the .env files read
 * @returns {Set<string>}
 */
function publicInRepo(projectDir, values, envFiles) {
  /** @type {Set<string>} */
  const found = new Set();
  if (!values.length) return found;
  const args = ['grep', '-F', '-I', '-o', '-h', '--no-color'];
  for (const v of values.slice(0, MAX_PUBLIC_CHECK)) args.push('-e', v);
  args.push('--', '.');
  for (const f of envFiles) {
    const rel = path.relative(projectDir, f);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) args.push(`:(exclude,literal)${rel.split(path.sep).join('/')}`);
  }
  try {
    const r = spawnSync('git', args, { cwd: projectDir, encoding: 'utf8', timeout: 2000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || typeof r.stdout !== 'string') return found; // 1 = no match; anything else: not a repo, or git failed
    const wanted = new Set(values);
    for (const line of r.stdout.split('\n')) if (wanted.has(line)) found.add(line);
  } catch {
    // no git: nothing is public
  }
  return found;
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
  /** @type {Set<string>} */
  const secretKeyed = new Set();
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
      const how = envValueShape(v, m[1]);
      if (how === 'secret-key') secretKeyed.add(v);
      else if (how === 'shape') values.add(v);
      // a URL's password (and a credential in its query string) is a secret value of its own
      for (const part of urlSecrets(v)) secretKeyed.add(part);
    }
  }
  // an ordinary key's value that the repo already commits elsewhere is public config;
  // a value under a secret-looking key stays a secret even when it was committed by mistake
  for (const v of publicInRepo(projectDir, [...values].filter((v) => !secretKeyed.has(v)), files)) values.delete(v);
  for (const v of secretKeyed) values.add(v);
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
      const v = bareValue(m[1] ?? '');
      if (!v || isPlaceholder(v) || looksLikePath(v)) continue;
      const at = m[0].lastIndexOf(m[1]);
      // prose about a flag ("never -p on the command line", "-p --username") has a space before
      // the word; a glued value, a `user:value` pair and a value piped to stdin are never prose
      const spaced = /\s['"]?$/.test(m[0].slice(0, at)) && !/\||<<</.test(m[0]);
      if (spaced && (sentenceWord(v) || v.startsWith('-'))) continue;
      hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + at, length: v.length });
    }
  }
  for (const m of text.matchAll(REDIS_AUTH)) {
    // `AUTH VALUE` or `AUTH USER VALUE`. Both words count, since a sentence may go on after the
    // password; a word of the sentence itself ("auth is required") does not.
    const first = bareValue(m[1]);
    const second = bareValue(m[2] ?? '');
    const secondAt = m[2] ? m[0].lastIndexOf(m[2]) : m[0].length;
    const firstSkipped = !first || isPlaceholder(first) || sentenceWord(first);
    if (!firstSkipped) hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(m[1], secondAt - 1), length: first.length });
    if (!second || isPlaceholder(second) || sentenceWord(second)) continue;
    // after a sentence word only a credential-looking word counts ("auth is required" is prose)
    if (first && sentenceWord(first) && !strongWord(second)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + secondAt, length: second.length });
  }
  for (const m of text.matchAll(COLON_PAIR)) {
    if (!SECRET_KEY.test(m[1]) || LOCATION_KEY.test(m[1]) || /^https?$/i.test(m[1])) continue;
    const v = m[2];
    if (!strongWord(v) || isPlaceholder(v) || looksLikePath(v) || lookalike(v)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
  }
  for (const re of PROSE) {
    for (const m of text.matchAll(re)) {
      const v = m[1].replace(/^[`*(]+/, '').replace(/[.,;:!?)`*]+$/, '');
      if (!strongWord(v) || isPlaceholder(v) || looksLikePath(v) || lookalike(v) || proseTerm(v)) continue;
      const at = (m.index ?? 0) + m[0].lastIndexOf(m[1]) + m[1].indexOf(v);
      hits.push({ kind: 'secret assignment', index: at, length: v.length });
    }
  }
  for (const m of text.matchAll(PROSE_PLAIN_PASS)) {
    const raw = m[2];
    const v = raw.replace(/^[`*(]+/, '').replace(/[.,;:!?)`*]+$/, '');
    if (v.length < 8 || isPlaceholder(v) || looksLikePath(v) || lookalike(v) || proseTerm(v) || PROSE_PREDICATES.has(v.toLowerCase())) continue;
    if (!m[1] && /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)+$/.test(v)) continue; // dotted code identifier (req.body.password)
    const at = (m.index ?? 0) + m[0].lastIndexOf(raw) + raw.indexOf(v);
    hits.push({ kind: 'secret assignment', index: at, length: v.length });
  }
  for (const m of text.matchAll(PROSE_PIN)) {
    const v = m[1];
    const at = (m.index ?? 0) + m[0].lastIndexOf(v);
    hits.push({ kind: 'secret assignment', index: at, length: v.length });
  }
  for (const m of text.matchAll(ASSIGNMENT)) {
    const key = m[1];
    const value = m[4] ?? m[5] ?? m[6] ?? '';
    const auth = !SECRET_KEY.test(key) && SECRET_KEY_UPPER.test(key);
    if ((!SECRET_KEY.test(key) && !auth) || LOCATION_KEY.test(key) || isPlaceholder(value) || looksLikePath(value) || lookalike(value)) continue;
    if (everyday(value)) continue;
    const prose = /[a-z]/.test(key) || m[2] !== '' || /[ \t]/.test(m[3]);
    if ((prose || /AUTH$/.test(key)) && !strongWord(value) && !(auth && value.includes(':'))) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(value), length: value.length });
  }
  for (const m of text.matchAll(JSON_PAIR)) {
    const v = m[2] ?? m[3] ?? '';
    if (!SECRET_KEY.test(m[1]) || LOCATION_KEY.test(m[1]) || isPlaceholder(v) || looksLikePath(v) || lookalike(v) || everyday(v)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
  }
  for (const m of text.matchAll(FLAG_PAIR)) {
    const v = m[3];
    if (isPlaceholder(v) || looksLikePath(v) || lookalike(v)) continue;
    // glued with `=` it is a command line, where any value counts; after a space it may be prose
    if (m[2] === '=' ? everyday(v) || /^[A-Z_]+$/.test(v) : !strongWord(v)) continue;
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length });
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
 * Replace every secret in text with `[redacted]`. With `source` (a command whose error is
 * `text`), every secret value found in `source` is also replaced wherever it reappears in
 * `text`, even where `text` alone gives no sign it is a secret ("Invalid key <value>").
 * @param {string} text
 * @param {string} projectDir
 * @param {string} [source]
 * @returns {string}
 */
export function redact(text, projectDir, source = '') {
  if (!text) return text;
  const hits = findSecrets(text, projectDir);
  for (const h of source ? findSecrets(source, projectDir) : []) {
    const value = source.slice(h.index, h.index + h.length);
    for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + value.length)) hits.push({ kind: h.kind, index: i, length: value.length });
  }
  if (!hits.length) return text;
  hits.sort((a, b) => a.index - b.index);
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
