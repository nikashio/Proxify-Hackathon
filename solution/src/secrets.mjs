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
 * @property {boolean} [repeat] found by its position on a command line: hidden wherever the text repeats it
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
  /(?<![A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}/g, // SendGrid
  /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{25,}/g, // Hugging Face
  /(?<![A-Za-z0-9])do[por]_v1_[0-9a-f]{64}/g, // DigitalOcean
  /(?<![A-Za-z0-9])dckr_pat_[A-Za-z0-9_-]{20,}/g, // Docker Hub
  /(?<![A-Za-z0-9])sbp_[0-9a-f]{40}/g, // Supabase access token
  /(?<![A-Za-z0-9])shp(?:at|ss|ca|pa)_[0-9a-f]{32}/g, // Shopify
  /(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{30,}/g, // Groq
  /(?<![A-Za-z0-9])lin_api_[A-Za-z0-9]{25,}/g, // Linear
  /(?<![A-Za-z0-9])re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{20,}/g, // Resend
  /(?<![A-Za-z0-9])pplx-[A-Za-z0-9]{40,}/g, // Perplexity
  /(?<![A-Za-z0-9])hvs\.[A-Za-z0-9_-]{24,}/g, // Vault service token
  /(?<![A-Za-z0-9])xai-[A-Za-z0-9]{40,}/g,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /(?<![A-Za-z0-9])sb_secret_[A-Za-z0-9_-]{10,}/g, // Supabase secret key
  /(?<![A-Za-z0-9])pat-[a-z]{2,4}\d?-[A-Za-z0-9-]{20,}/g, // regional private app tokens
];

/** A command-line value: "quoted words", 'quoted words' or one bare word. Three groups. */
const V = String.raw`(?:"([^"\n]{1,200})"|'([^'\n]{1,200})'|([^\s'"]+))`;
/** The same, where a pipe ends a bare word. */
const VP = String.raw`(?:"([^"\n]{1,200})"|'([^'\n]{1,200})'|([^\s'"|]+))`;
/** A value glued to its flag: at least three characters when bare (two letters are more flags). */
const VG = String.raw`(?:"([^"\n]{1,200})"|'([^'\n]{1,200})'|([^\s'"=-][^\s'"]{2,}))`;
/** `docker login` and the tools that take the same flags. */
const LOGIN = String.raw`\b(?:docker|podman|nerdctl|buildah|skopeo|oras|helm(?:\s+registry)?)\s+login\b`;
/** The end of a pipeline that reads a credential from stdin. */
const STDIN_LOGIN = String.raw`\blogin\b[^\n|;&]{0,200}?--(?:password-stdin|with-token)\b`;
const cli = (/** @type {string} */ src) => new RegExp(src, 'gd');

/**
 * Command-line credentials. The secret value is the one capture group that matched
 * (the `d` flag gives its exact position, so a word that also occurs elsewhere in the
 * command is not mistaken for it).
 */
const CLI_CREDENTIALS = [
  cli(String.raw`\b(?:mysql|mariadb|mysqldump|mysqladmin)\b[^\n|;&]*?\s-p${V}`), // -pVALUE glued
  cli(String.raw`\bsshpass\s+-p\s*${V}`),
  cli(String.raw`(?:\s-u|\s--user)(?:\s+|=)(?:"[^\s:"]{0,128}:([^"\n]{1,200})"|'[^\s:']{0,128}:([^'\n]{1,200})'|[^\s:'"]{0,128}:([^\s'"]+))`), // curl -u user:VALUE (the password may hold an @)
  cli(String.raw`\bcurl\b(?:[^'"\n|;&]|'[^'\n]*'|"[^"\n]*"){0,300}?\s-u(?:"[^\s:"]{0,128}:([^"\n]{3,200})"|'[^\s:']{0,128}:([^'\n]{3,200})'|(?:[^\s:'"-][^\s:'"]{0,127})?:([^\s'"]{3,}))`), // curl -uuser:VALUE glued (quoted ; and & before it, the user may be empty)
  cli(String.raw`${LOGIN}[^\n|;&]{0,300}?\s(?:-p|--password)(?:\s+|=)${V}`),
  cli(String.raw`${LOGIN}[^\n|;&]{0,300}?\s-p${VG}`), // docker login -pVALUE glued
  cli(String.raw`\bredis-cli\b[^\n|;&]{0,300}?\s(?:-a|--pass)(?:\s+|=)${V}`),
  cli(String.raw`\bredis-cli\b[^\n|;&]{0,300}?\s-a${VG}`), // redis-cli -aVALUE glued
  cli(String.raw`\b(?:mongosh|mongo|mongodump|mongorestore|mongoexport|mongoimport)\b[^\n|;&]{0,300}?\s(?:-p|--password)(?:\s+|=)${V}`),
  cli(String.raw`\baws\s+configure\s+set\s+aws_(?:secret_access_key|session_token)\s+${V}`),
  cli(String.raw`\bprintf\s+(?:--\s+)?(?:'[^'\n]*%s[^'\n]*'|"[^"\n]*%s[^"\n]*"|%s)\s+${VP}\s*\|[^\n;&]{0,300}?${STDIN_LOGIN}`), // printf "%s" VALUE | ... | docker login --password-stdin
  cli(String.raw`--(?:password-stdin|with-token)\b[^\n|;&]{0,200}?<<<\s*${V}`), // ... --password-stdin <<< VALUE
  cli(String.raw`<<<\s*${V}[^\n|;&]{0,200}?--(?:password-stdin|with-token)\b`), // ... <<< VALUE ... --password-stdin
  cli(String.raw`\bhtpasswd\s+-[a-zA-Z]*b[a-zA-Z]*\s+\S+\s+\S+\s+${V}`), // htpasswd -b file user VALUE
  cli(String.raw`\b(?:echo|printf)\s+(?:(?:-[neE]{1,3}|--)\s+)*${VP}\s*\|[^\n;&]{0,300}?${STDIN_LOGIN}`), // echo VALUE | ... | docker login --password-stdin
];

/** `redis-cli AUTH VALUE` and `redis-cli AUTH user VALUE`. Groups 1 to 3: the first word, 4 to 6: the second. */
const REDIS_AUTH = cli(String.raw`\bredis-cli\b[^\n|;&]{0,300}?\s(?:AUTH|auth)[ \t]+(?:"([^"\n]{1,200})"|'([^'\n]{1,200})'|([^\s'"|;&]+))(?:[ \t]+(?:"([^"\n]{1,200})"|'([^'\n]{1,200})'|([^\s'"|;&]+)))?`);

/** A token as the whole user part of a web URL (`https://TOKEN@host/...`). Group 1 is the token. */
const URL_TOKEN = /\bhttps?:\/\/([A-Za-z0-9_-]{20,})@/g;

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
/** The word for password in other languages. Spanish "clave" alone is any key (a cache key, a primary key): only "clave secreta", "clave de acceso", "clave de API" count. */
const CRED_INTL = String.raw`(?:passwort(?:e|es|s)?|passwörter[n]?|kennwort(?:e|es|s)?|kennwörter[n]?|contraseñas?|contrasenas?|clave[ \t]+(?:secreta|privada|maestra|de[ \t]+acceso|(?:de[ \t]+(?:la[ \t]+)?)?api\b)|mot[- \t]+de[- \t]+passe|mots[- \t]+de[- \t]+passe|palavra[- \t]+passe|palavras[- \t]+passe|senhas?|парол[ьяюеи]|паролем|parol(?:i|is|ya|em)?|პაროლ[ა-ჰ]{0,8}|wachtwoord|has[łl]o|[şs]ifre|lösenord|heslo|salasana|密码|密碼|パスワード|비밀번호)`;
/** After a credential word these make it something else ("token lifetime", "password field"). */
const NOT_A_CREDENTIAL = String.raw`(?![ \t]+(?:fields?|hash|hashes|hasher|hashing|policy|length|format|prompt|input|column|param|parameter|manager|file|path|name|variable|var|header|type|lifetime|expiry|expiration|ttl|limit|count|budget|rotation|strength|rules?|requirements?|validation|encoding|algorithm|scheme|endpoint|url|page|form|screen|dialog|reset|store|vault)\b)`;
/** A strong word (8+ characters with a letter and a digit), so the pattern itself moves on past a weak one. */
const STRONG = String.raw`(?=[^\s'"]{0,199}[A-Za-z])(?=[^\s'"]{0,199}\d)[^\s'"]{8,200}`;
/** The same in any script: "პაროლი არის საიდუმლო9" holds no Latin letter. Only for patterns with the u flag. */
const STRONG_U = String.raw`(?=[^\s'"]{0,199}\p{L})(?=[^\s'"]{0,199}\d)[^\s'"]{8,200}`;
/** "is" after the word for password in other languages, or = : or a dash. */
const INTL_IS = String.raw`(?:[ \t]*[=:：]|,?[ \t]+(?:ist|lautet|war|hei(?:ß|ss)t|es|ser[áa]|era|est|c'est|é|is|jest|to|är|je|on|это|არის|იყო|aris|iyo|eto|[-–—]{1,2}>?)(?=[ \t]))(?:[ \t]+(?:jetzt|nun|maintenant|ahora|agora|теперь|сейчас|now))?`;
/** A code setting with a short value (minLength=12, maxLength=64) is not a password. */
const NOT_A_SETTING = String.raw`(?![A-Za-z_][\w.-]{0,40}=[^\s'"]{0,7}(?![^\s'"]))`;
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
  // the same said in another language: the word for password (German, Spanish, French, Portuguese,
  // Russian, Georgian, Dutch, Polish, Turkish, Swedish, Czech, Finnish, Chinese, Japanese, Korean),
  // up to six words, then is/=/:/a dash in that language and the value; or the value right after the word;
  // or Russian "пароль от <something> <value>". A setting such as minLength=12 is never the value.
  new RegExp(String.raw`(?<![\p{L}\p{N}_])${CRED_INTL}(?![\p{L}\p{N}_])${words(6)}${INTL_IS}[ \t]*['"(«„“]?[ \t]?${NOT_A_SETTING}(${STRONG_U})`, 'giu'),
  new RegExp(String.raw`(?:密码|密碼|パスワード|비밀번호)[ \t]*(?:是|は|는|은|[:：=])?[ \t]*['"「『]?${NOT_A_SETTING}(${STRONG_U})`, 'gu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}_])${CRED_INTL}(?![\p{L}\p{N}_])[ \t]+['"(«„“]?${NOT_A_SETTING}(${STRONG_U})`, 'giu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}_])парол[\p{L}]{0,3}[ \t]+(?:от|для|к|на)(?:[ \t]+[^\s.,!?;:=()]{1,40}){1,3}?[ \t]+['"(«]?${NOT_A_SETTING}(${STRONG_U})`, 'giu'),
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

/** The same flags with a quoted value. Groups: 1 flag name, 2 `=` or the space, 3 and 4 the value. */
const FLAG_QUOTED = /(?:^|\s)--?([A-Za-z0-9-]{0,40}(?:password|passwd|passphrase|token|secret|api-key|apikey)|(?:[A-Za-z0-9-]{0,40}-)?(?:pass|pwd))(=|(?:\s|\\\r?\n)+)(?:"([^"\n]{1,200})"|'([^'\n]{1,200})')/dgi;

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
 * a backtick, a parenthesis or bracket, the punctuation of the sentence.
 * @param {string} value
 * @returns {string}
 */
function bareValue(value) {
  return value.replace(/[`).,;!?:\]]+$/, '');
}

/**
 * Does the quote at this offset close a quoted stretch that opened earlier on the same line?
 * When in doubt it says no, so the value after it is still treated as a secret.
 * @param {string} text
 * @param {number} at     offset of a quote character
 * @param {number} start  where the match (the command) starts
 * @returns {boolean}
 */
function closesAQuote(text, at, start) {
  // walk the line as a shell reads it: an apostrophe after a letter or digit opens nothing, a
  // quote inside the other kind of quote is a plain character, a backslash escapes the next
  // character except inside single quotes. The quote closes a fragment only when that fragment
  // opened right before the command the match starts with (`"docker login -p" or ...`); an
  // unrelated quote earlier on the line (`24" monitor`) does not count.
  let open = '';
  let from = -1;
  for (let i = text.lastIndexOf('\n', at - 1) + 1; i < at; i++) {
    const ch = text[i];
    if (open === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') { open = ''; from = -1; }
    } else if (open === "'") {
      if (ch === "'") { open = ''; from = -1; }
    } else if (ch === '\\') {
      i++;
    } else if (ch === '"') {
      open = '"';
      from = i;
    } else if (ch === "'" && !/[A-Za-z0-9]/.test(text[i - 1] ?? '')) {
      // after a letter or digit it is an apostrophe (Don't, users', ops'), not a quote
      open = "'";
      from = i;
    }
  }
  return open !== '' && open === text[at] && from >= 0 && /^\s*$/.test(text.slice(from + 1, start));
}

/**
 * A service account name: three or more lower-case parts, each a word with at most two digits
 * in it (`k8s`, `s3`, `oauth2`) or a number of up to 4 digits.
 * @param {string} value
 * @returns {boolean}
 */
function serviceAccount(value) {
  const parts = value.split(/[-_.]/);
  return parts.length >= 3 && parts.every((p) => /^\d{1,4}$/.test(p) || (/^[a-z][a-z0-9]{0,9}$/.test(p) && (p.match(/\d/g) ?? []).length <= 2));
}

/**
 * A user name rather than a password: a word, or words and short numbers (`default`,
 * `appUser`, `app-user-01`), not a mix of letters and digits that looks generated.
 * @param {string} value
 * @returns {boolean}
 */
function userName(value) {
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value) && (!strongWord(value) || /^(?:[A-Za-z]+|\d{1,4})(?:[-_.](?:[A-Za-z]+|\d{1,4}))+$/.test(value));
}

/**
 * Quoted words that stand for a value instead of being one ("the token", "your password").
 * Only asked after a spaced flag; a quoted value glued to its flag is always a value.
 * @param {string} value
 * @returns {boolean}
 */
function placeholderPhrase(value) {
  // two or three words: "your password", "the token", "your registry password". Anything else,
  // a single word included, is taken as the value itself.
  const w = value.trim().toLowerCase().split(/\s+/);
  if (w.length < 2 || w.length > 3) return false;
  if (!/^(?:your|the)$/.test(w[0]) || !/^(?:password|passwd|passphrase|token|secret|key|credentials?|value)$/.test(w[w.length - 1])) return false;
  return w.length === 2 || /^(?:registry|db|database|api|admin|user|access|own|github|docker|redis|mysql|deploy|ci)$/.test(w[1]);
}

/**
 * The capture group that matched, where it starts in the scanned text, and whether it
 * stood in quotes.
 * @param {RegExpMatchArray} m  a match of a regex with the `d` flag
 * @param {number} from  first group to look at
 * @param {number} to    last group to look at
 * @returns {{ value: string, at: number, quoted: boolean } | null}
 */
function captured(m, from, to) {
  for (let k = from; k <= to; k++) {
    if (m[k] === undefined) continue;
    const at = /** @type {RegExpIndicesArray} */ (m.indices)[k][0];
    const before = (m.input ?? '')[at - 1] ?? '';
    const quoted = (before === '"' || before === "'") && (m.input ?? '')[at + m[k].length] === before;
    // `"docker login -p" or "docker login --password"`: the quote after -p closes the first
    // fragment, so what follows is not a quoted value
    if (quoted && closesAQuote(m.input ?? '', at - 1, m.index ?? 0)) return null;
    return { value: quoted ? m[k] : bareValue(m[k]), at, quoted };
  }
  return null;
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
  return value.length >= 8 && /\p{L}/u.test(value) && /\d/.test(value);
}

/**
 * A strong-looking word that prose uses for something else: an algorithm or encoding
 * name (`argon2id`, `pbkdf2_sha256`, `base64url`) or a number with its unit (`30minutes`).
 * Only the prose forms skip these; after `KEY=` nothing is exempt.
 * @param {string} value
 * @returns {boolean}
 */
function proseTerm(value) {
  return /^(?:1password\b|argon2|pbkdf2|bcrypt|scrypt|sha-?\d|md5|hmac|hs\d|rs\d|es\d|ed25519|base(?:32|58|64)|utf-?(?:8|16)|oauth|aes-?\d|x509|pkcs|rfc\d|iso-?\d)/i.test(value)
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

/** Keys whose number is a secret: a password, PIN, passcode, OTP, secret, token or key. */
const NUMBER_SECRET_KEY = /(?:^|_)[A-Z]*(?:PASSWORD|PASSWD|PASSCODE|SECRET|TOKEN|PWD)|(?:^|_)[A-Z]*(?:PIN|KEY|PASS|OTP)(?:_|$)/i;
/** Keys whose number is a setting: a size, a time, a count, a limit, a port, an id or a version. */
// (whole words of the key only: the MIN of ADMIN or the AGE of STORAGE say nothing)
const NUMBER_SETTING_KEY = /(?:^|_)(?:MAX|MIN|LIMIT|COUNT|TTL|EXPIRY|EXPIRES|EXPIRE|EXPIRATION|TIMEOUT|LENGTH|LEN|SIZE|AGE|LIFETIME|DURATION|INTERVAL|PORT|SECONDS?|SECS?|MS|US|MINUTES?|MINS?|HOURS?|DAYS?|RETRY|RETRIES|BATCH|BUDGET|RATE|WINDOW|NUM|NUMBER|ID|VERSION|CHUNK|BYTES|BITS|ROUNDS|ITERATIONS|COST|WORKERS|THREADS|POOL|PER|CREATED|UPDATED|AT|TIMESTAMP|EPOCH|MEMORY|QUOTA|CAP|REFRESH|DELAY|WAIT|SLEEP|ROTATION)(?:_|$)/i;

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
  // ports, versions, counts; but six or more digits under PASSWORD, PIN, SECRET, TOKEN or KEY is a secret
  if (/^\d+(?:\.\d+)*$/.test(v)) return /^\d{6,}$/.test(v) && NUMBER_SECRET_KEY.test(key) && !NUMBER_SETTING_KEY.test(key) && !LOCATION_KEY.test(key) ? 'secret-key' : null;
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

/** One `.env` entry: group 1 the key, then the value in double quotes, single quotes, backticks or bare. */
const ENV_ENTRY = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*[=:][ \t]*(?:"((?:\\[\s\S]|[^"\\]){0,8192})"|'((?:\\[\s\S]|[^'\\]){0,8192})'|`([^`]{0,8192})`|([^\r\n]*))/gm;

/**
 * The key and value pairs of a `.env` text. A quoted value may span lines; it is given whole,
 * as written and with its escapes resolved, and line by line.
 * @param {string} text
 * @returns {Array<[string, string]>}
 */
function envEntries(text) {
  /** @type {Array<[string, string]>} */
  const out = [];
  const bare = (/** @type {string} */ v) => v.replace(/\s+#.*$/, '').trim();
  for (const m of text.matchAll(ENV_ENTRY)) {
    const key = m[1];
    if (m[5] !== undefined) {
      out.push([key, bare(m[5])]);
      continue;
    }
    const raw = m[2] ?? m[3] ?? m[4] ?? '';
    /** @type {Set<string>} */
    const forms = new Set([raw]);
    if (m[4] === undefined) forms.add(raw.replace(/\\([\s\S])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c)));
    for (const f of [...forms]) {
      // a value over several lines (a key block, two tokens): a line that looks like a
      // credential counts on its own, an ordinary line of it ("single", a JSON field) does not
      // (under a secret key, any line of 8 or more characters without a space counts)
      const lines = f.split(/\r?\n|\\n/).map((l) => l.trim()).filter(Boolean);
      const secretKey = ENV_SECRET_KEY.test(key) && !LOCATION_KEY.test(key);
      if (lines.length > 1) {
        for (const l of lines) {
          if (/\s/.test(l) || l.startsWith('-----') || COMMON_VALUES.has(l.toLowerCase())) continue;
          if (strongWord(l) || l.length >= 16 || (secretKey && l.length >= 8)) forms.add(l);
        }
      }
    }
    for (const f of forms) out.push([key, f]);
    // an unterminated quote runs on to the next quote in the file: the lines it swallowed
    // are still read as entries of their own, so a KEY=value under it is not lost
    if (/\r?\n/.test(raw)) {
      for (const line of raw.split(/\r?\n/).slice(1)) {
        const e = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*[=:][ \t]*(.*)$/.exec(line);
        if (!e) continue;
        const q = /^(["'`])((?:\\.|(?!\1).)*)\1/.exec(e[2].trim());
        out.push([e[1], q ? q[2] : bare(e[2])]);
      }
    }
  }
  // the plain line reader of earlier versions as well: whatever the entry reader makes of
  // unusual quoting, every KEY=value line is also read on its own, so no value it found is lost
  for (const line of text.split(/\r?\n/)) {
    const e = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/.exec(line);
    if (!e) continue;
    const v = e[2].trim();
    const q = /^(["'`])((?:\\.|(?!\1).)*)\1/.exec(v); // quoted, maybe followed by a # comment
    if (q || !/^["'`]/.test(v)) {
      out.push([e[1], q ? q[2] : bare(v)]);
      continue;
    }
    // a quote that is never closed on its line opens a value over several lines: its first line
    // counts on its own only when it looks like a credential, as each line of such a value does
    const first = bare(v).slice(1);
    const secretKey = ENV_SECRET_KEY.test(e[1]) && !LOCATION_KEY.test(e[1]);
    if (!/\s/.test(first) && !first.startsWith('-----') && !COMMON_VALUES.has(first.toLowerCase()) && (strongWord(first) || first.length >= 16 || (secretKey && first.length >= 8))) out.push([e[1], first]);
  }
  // a value that ends in a backslash ('pass1234\' in single quotes keeps it) counts without it too
  return out.flatMap(([k, v]) => (/\\$/.test(v) && v.replace(/\\+$/, '').length >= 4 ? [[k, v], [k, v.replace(/\\+$/, '')]] : [[k, v]]));
}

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
    for (const [key, v] of envEntries(text)) {
      const how = envValueShape(v, key);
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
      hits.push({ kind: h.kind, index: start, length: end - start, repeat: h.repeat });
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
      const c = captured(m, 1, m.length - 1);
      if (!c || !c.value || isPlaceholder(c.value) || looksLikePath(c.value)) continue;
      // prose about a flag ("never -p on the command line", "-p --username") has a space before
      // the word; a glued value, a `user:value` pair and a value piped to stdin are never prose
      const spaced = /\s['"]?$/.test(text.slice(m.index ?? 0, c.at)) && !/\||<<</.test(m[0]);
      if (spaced && !c.quoted && (sentenceWord(c.value) || c.value.startsWith('-'))) continue;
      if (c.quoted && spaced && placeholderPhrase(c.value)) continue; // -p "your password"
      hits.push({ kind: 'secret assignment', index: c.at, length: c.value.length, repeat: true });
    }
  }
  for (const m of text.matchAll(REDIS_AUTH)) {
    // `AUTH VALUE` or `AUTH USER VALUE`. Both words count, since a sentence may go on after the
    // password; a word of the sentence itself ("auth is required") does not.
    const first = captured(m, 1, 3);
    const second = captured(m, 4, 6);
    if (!first || (!first.quoted && first.value.startsWith('-'))) continue; // AUTH --help
    // AUTH default $REDIS_PASSWORD: a plain user name and a variable, no secret on the line
    if (second && /^(?:\$\{?[A-Za-z_]|<[^>]*>$)/.test(second.value) && !first.quoted && userName(first.value)) continue;
    const prose = !first.quoted && sentenceWord(first.value);
    if (first.value && !prose && !isPlaceholder(first.value)) hits.push({ kind: 'secret assignment', index: first.at, length: first.value.length, repeat: !second });
    if (!second || !second.value || isPlaceholder(second.value) || (!second.quoted && (sentenceWord(second.value) || second.value.startsWith('-')))) continue;
    // after a sentence word only a credential-looking word counts: "auth is required" and
    // "AUTH on redis-prod-01" are prose
    if (prose && !second.quoted && (!strongWord(second.value) || /^[a-z0-9]+(?:[-.][a-z0-9]+)+$/.test(second.value))) continue;
    hits.push({ kind: 'secret assignment', index: second.at, length: second.value.length, repeat: true });
  }
  for (const m of text.matchAll(URL_TOKEN)) {
    // a name made of lower-case words and short numbers is a service account, not a token
    if (!strongWord(m[1]) || lookalike(m[1]) || serviceAccount(m[1])) continue;
    hits.push({ kind: 'token pattern', index: (m.index ?? 0) + m[0].indexOf(m[1]), length: m[1].length });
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
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(value), length: value.length, repeat: true });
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
    hits.push({ kind: 'secret assignment', index: (m.index ?? 0) + m[0].lastIndexOf(v), length: v.length, repeat: true });
  }
  for (const m of text.matchAll(FLAG_QUOTED)) {
    const c = captured(m, 3, 4);
    // one quoted word is covered above; several words are a passphrase unless they stand for one
    if (!c || !/\s/.test(c.value.trim()) || isPlaceholder(c.value) || (m[2] !== '=' && placeholderPhrase(c.value))) continue;
    hits.push({ kind: 'secret assignment', index: c.at, length: c.value.length, repeat: true });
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
  // a value found by its position (after a flag, piped to a login) is a secret wherever else
  // the same text repeats it as a word
  for (const h of [...hits]) {
    if (!h.repeat || h.length < 6) continue;
    const value = text.slice(h.index, h.index + h.length);
    for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + value.length)) {
      // as a word of its own: `deploy` does not hide part of `deployment`
      if (i === h.index || /[A-Za-z0-9]/.test(text[i - 1] ?? '') || /[A-Za-z0-9]/.test(text[i + value.length] ?? '')) continue;
      hits.push({ kind: h.kind, index: i, length: value.length });
    }
  }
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
