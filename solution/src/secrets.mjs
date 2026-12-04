// @ts-check
// Secret detection and redaction. Nothing the plugin keeps may hold a secret.
// Skeleton: detects nothing.

/**
 * @typedef {object} SecretHit
 * @property {string} kind   e.g. "token pattern", "env value", "secret assignment"
 * @property {number} index  offset of the hit in the scanned text
 */

/**
 * Find secrets in text: known token shapes, KEY=VALUE with a secret-looking key,
 * and any value present in the project's `.env*` files.
 * @param {string} text
 * @param {string} projectDir
 * @returns {SecretHit[]}
 */
export function findSecrets(text, projectDir) {
  void text; void projectDir;
  return [];
}

/**
 * Replace every secret in text with `[redacted]`.
 * @param {string} text
 * @param {string} projectDir
 * @returns {string}
 */
export function redact(text, projectDir) {
  void projectDir;
  return text;
}
