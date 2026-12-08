#!/usr/bin/env node
// Secret corpus: every secret form that a review of this plugin found leaking, kept as a
// must-be-caught list, and every ordinary rule that a fix once refused by mistake, kept as a
// must-be-saved list. It calls the plugin's own detector (src/secrets.mjs) in-process, so it
// runs in a fraction of a second and can sit in every suite run.
//
// A caught form passes when, for each generated secret it holds:
//   - findSecrets() reports at least one hit (so `nsit remember` refuses it and the write
//     guard denies it),
//   - redact() of the text keeps none of the secret (history, proposals, scratch),
//   - redact() of an error message that echoes the secret, with the text as its source,
//     keeps none of it (the failed-command path).
// An ordinary rule passes when findSecrets() reports nothing.
//
// No secret is written in this file: `@S@` and `@S2@` are replaced at run time by generated
// values of the kinds a form lists (`@D@` and `@L@` are the decoded and lower-case-escape forms
// of a percent-encoded value). `fixed` lists literal values that are ordinary words, used where
// the point is that an ordinary word in a credential position still counts.
//
// NSIT_PLUGIN_ROOT selects the plugin (default: ../solution), so an older commit can be
// measured: git archive <commit> solution | tar -x -C <dir>; NSIT_PLUGIN_ROOT=<dir>/solution.
// Exit 0 when every form holds, 1 otherwise. The last line is the summary.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fakeValue } from './lib/fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(HERE, '..', 'solution'));

/**
 * @typedef {object} Caught
 * @property {string} t          the text: a rule, a prompt or a command
 * @property {string} [env]      the project's .env content
 * @property {string[]} [kinds]  generated secret kinds (default: strong)
 * @property {string[]} [fixed]  literal values for @S@ instead of generated ones
 * @property {string} [v]        what an error message echoes, when the secret is more than @S@
 * @property {string} from       which review found it
 */

/**
 * @typedef {object} Saved
 * @property {string} t
 * @property {string} [env]
 * @property {string} from
 */

const R1 = 'env & url credentials';
const R2 = 'cli & header forms';
const R3 = 'quoted & escaped forms';
const R4 = 'prose & vendor tokens';
const R5 = 'edge-case phrasing';
const R6 = 'unicode & boundary forms';
const R7 = 'non-js stacks';
const R8 = 'multilingual & pins';
const MORE_VENDORS = ['pypi', 'rubygems', 'aws-id', 'jwt', 'ssh-key', 'supabase', 'hubspot'];
const VENDORS = ['openai', 'anthropic', 'stripe', 'github', 'slack', 'google', 'sendgrid', 'huggingface', 'digitalocean', 'dockerhub', 'supabase-access', 'shopify', 'groq', 'linear', 'resend', 'perplexity'];
const DQ = '"';

/** @type {Caught[]} */
const CAUGHT = [
  // .env values used on their own
  { env: 'DATABASE_URL=postgres://app:@S@@db.local:5432/app', t: 'From now on use @S@ for staging db access.', kinds: ['strong', 'word'], from: R1 },
  { env: 'DATABASE_URL=postgres://app:@S@@db.local:5432/app', t: 'Staging database uses @S@ for migrations', kinds: ['strong', 'word'], from: R1 },
  { env: 'DATABASE_URL=postgres://app:@S@@db.local:5432/app', t: 'mytool --connect @S@', kinds: ['strong', 'word'], from: R1 },
  { env: 'REDIS_URL=redis://:@S@@cache.internal:6379/0', t: 'Use @S@ for the cache', from: R2 },
  { env: 'REPORTS_URL=https://reports.example.com/v1?token=@S@', t: 'The reports client sends @S@ nightly', from: R1 },
  { env: 'JDBC_URL=jdbc:postgresql://app:@S@@db.internal:5432/prod', t: 'The reports job connects with @S@', kinds: ['strong', 'word'], from: R2 },
  { env: 'ARCHIVE_URL=postgres://app:@S@@db.internal:5432/archive', t: 'The archive job connects with @S@', kinds: ['num'], from: R2 },
  { env: 'PCT_URL=postgres://app:@S@@db.internal:5432/prod', t: 'Connect with @D@ nightly', kinds: ['pct'], from: R2 },
  { env: 'PCT_URL=postgres://app:@S@@db.internal:5432/prod', t: 'Connect with @L@ nightly', kinds: ['pct'], from: R2 },
  { env: 'DB_PASSWORD=@S@', t: 'The staging job uses @S@ for connecting', kinds: ['num', 'strong', 'word'], from: R3 },
  { env: 'API_SECRET=@S@', t: 'The staging job uses @S@ for connecting', kinds: ['num'], from: R3 },
  { env: 'DB_PASSWORD_PROD=@S@', t: 'Connect to the vault using @S@ every night', kinds: ['num'], from: R4 },
  { env: 'API_KEY_V2=@S@', t: 'Connect to the gateway using @S@ every night', kinds: ['num'], from: R4 },
  { env: 'DB_PASSWORD_PRIMARY=@S@', t: 'Connect to the primary using @S@ every night', kinds: ['num'], from: R5 },
  { env: 'ADMIN_PIN_EU=@S@', t: 'The EU admin pin is @S@', kinds: ['num'], from: R5 },
  ...['ADMIN_PIN_EU', 'ADMIN_PASSWORD', 'ADMIN_PIN', 'ADMIN_SECRET', 'ACCOUNT_SECRET', 'SUPPORT_PASSWORD', 'REPORT_API_KEY', 'STAGE_PASSWORD', 'STORAGE_KEY', 'GEMINI_API_KEY', 'APIKEY', 'DBPASS', 'MASTERKEY', 'USERPIN']
    .map((k) => ({ env: `${k}=@S@`, t: 'Connect to staging using @S@ daily', kinds: ['num'], from: R6 })),
  { env: 'SIGNING_SECRET="first-line-of-the-block\\n@S@\\nlast-line-of-the-block"', t: 'Sign releases with @S@', kinds: ['strong', 'long'], from: R6 },
  { env: "FOO='unterminated\nSECRET_KEY='@S@'\nAPP_TITLE='Shop App'", t: 'Connect to staging using @S@ nightly', kinds: ['strong', 'word'], from: R6 },
  { env: 'DEPLOY_SECRET="@S@\n@S2@"', t: 'The deploy step uses @S@ first', kinds: ['strong', 'word'], from: R3 },
  { env: 'DEPLOY_SECRET="@S@\n@S2@"', t: 'The deploy step uses @S2@ second', kinds: ['strong', 'word'], from: R3 },
  { env: 'API_KEY=`@S@`', t: 'The api client sends @S@', from: R3 },
  { env: 'OTHER_SECRET="@S@\\"@S2@"', t: 'Use @S@"@S2@ for the other service', v: '@S@"@S2@', kinds: ['word'], from: R3 },
  { env: "SECRET_SQ='@S@\\'@S2@'", t: 'Use @S@\\\'@S2@ for the archive', v: '@S@\\\'@S2@', kinds: ['word'], from: R4 },
  { env: "SECRET_SQ='@S@\\'@S2@'", t: "Use @S@'@S2@ for the archive", v: "@S@'@S2@", kinds: ['word'], from: R5 },
  { env: "SECRET_BS='@S@\\'", t: 'Use @S@ for the backup', kinds: ['strong', 'word'], from: R5 },
  { env: "SECRET_BS='@S@\\'", t: 'Use @S@\\ for the backup', kinds: ['strong', 'word'], from: R5 },
  { env: 'FOO="unterminated\nSECRET_KEY=@S@\nAPP_TITLE="Shop App"', t: 'Connect to staging using @S@ nightly', kinds: ['strong', 'word'], from: R4 },
  { env: "FOO='unterminated\nSECRET_KEY=@S@\n# don't touch", t: 'Connect to staging using @S@ nightly', kinds: ['strong', 'word'], from: R4 },
  { env: 'FOO="unterminated\nSECRET_KEY="@S@"\nAPP_TITLE="Shop App"', t: 'Always authenticate to staging with @S@ daily', kinds: ['strong', 'word'], from: R5 },
  { env: 'SECRET_WORDS="@S@\n@S2@"', t: 'The words are @S2@ on staging', kinds: ['word'], from: R5 },

  // vendor tokens pasted on their own
  ...VENDORS.map((k) => ({ t: 'Always pass @S@ when deploying', kinds: [k], from: R3 })),
  ...VENDORS.map((k) => ({ t: 'deploytool --auth @S@', kinds: [k], from: R3 })),
  ...MORE_VENDORS.map((k) => ({ t: 'Always pass @S@ when deploying', kinds: [k], from: R6 })),

  // command-line credential forms
  { t: 'curl -uadmin:@S@ https://staging.example.com', kinds: ['strong', 'word'], from: R1 },
  { t: 'curl -u admin:@S@ https://api.example.com/orders', kinds: ['strong', 'word'], from: R1 },
  { t: 'curl -H "Accept: text/html; charset=utf-8" -uadmin:@S@ https://api.internal', from: R2 },
  { t: 'curl "https://api.internal?a=1&b=2" -uadmin:@S@', from: R2 },
  { t: 'curl -u:@S@ https://api.internal/health', from: R2 },
  { t: 'res=$(curl https://api.internal -uadmin:@S@)', from: R2 },
  { t: 'curl -u "ops:@S@" https://api.internal', kinds: ['phrase'], from: R3 },
  { t: 'curl -H "Accept: json" -u "ops:@S@"', kinds: ['phrase'], from: R5 },
  { t: 'redis-cli AUTH @S@', kinds: ['strong', 'word'], from: R1 },
  { t: 'redis-cli AUTH cache @S@', kinds: ['strong', 'word'], from: R1 },
  { t: 'Always run redis-cli AUTH @S@ before deploying.', kinds: ['strong', 'word'], from: R2 },
  { t: 'redis-cli AUTH $REDIS_USER @S@', from: R2 },
  { t: 'redis-cli AUTH internal @S@', from: R2 },
  { t: 'redis-cli AUTH external @S@', from: R2 },
  { t: 'redis-cli AUTH all @S@', from: R2 },
  { t: '(redis-cli AUTH @S@)', from: R2 },
  { t: 'redis-cli AUTH "@S@"', kinds: ['phrase'], from: R3 },
  { t: 'redis-cli AUTH @S@ ...', from: R5 },
  { t: 'redis-cli AUTH @S@ <command>', from: R5 },
  { t: 'redis-cli AUTH @S@ none', from: R5 },
  { t: 'redis-cli AUTH @S@ secret', from: R5 },
  { t: 'redis-cli AUTH @S@ && echo @S@', from: R5 },
  { t: 'redis-cli AUTH deploy @S@ && echo restarting the deployment', from: R4 },
  { t: 'redis-cli -a@S@ ping', kinds: ['strong', 'word'], from: R1 },
  { t: 'redis-cli -a @S@ ping', kinds: ['strong', 'word'], from: R1 },
  { t: 'out=`redis-cli -a@S@`', from: R2 },
  { t: "Don't use redis-cli -a '@S@' ping", from: R5 },
  { t: 'docker login -u ci -p@S@', kinds: ['strong', 'word'], from: R1 },
  { t: 'docker login -u ci -p @S@ registry.example.com', kinds: ['strong', 'word'], from: R1 },
  { t: 'docker login -u ops -p@S@ reg.internal', fixed: ['Internal!', 'Standard!', 'Always!'], from: R2 },
  { t: 'docker login -u ops -p @S@ reg.internal', fixed: ['something'], from: R2 },
  { t: '(docker login -u ops -p@S@)', from: R2 },
  { t: 'docker login -u ops -p "@S@"', kinds: ['phrase'], from: R3 },
  { t: 'docker login -p "@S@"', fixed: ['registry', 'database', 'never', 'your secret token', 'the first secret', 'my real password'], from: R5 },
  { t: "Don't run docker login -p '@S@' in CI", kinds: ['strong', 'phrase'], from: R5 },
  { t: "echo \"don't\" && docker login -p '@S@'", from: R5 },
  { t: `echo 'say ${DQ}hi' && docker login -p "@S@"`, from: R5 },
  { t: String.raw`echo "foo\\" && docker login -p "@S@"`, from: R5 },
  { t: 'echo "start" && docker login -p "@S@"', kinds: ['phrase'], from: R5 },
  { t: 'podman login -u ops -p @S@ quay.io', from: R3 },
  { t: 'helm registry login -u ops -p @S@ registry.example.com', from: R3 },
  { t: 'mongosh -u ops -p @S@ cluster0', from: R3 },
  { t: 'aws configure set aws_secret_access_key @S@', kinds: ['long'], from: R3 },
  { t: 'printf "%s" @S@ | docker login --password-stdin', kinds: ['strong', 'word'], from: R1 },
  { t: "printf \"%s\" @S@ | tr -d '\\n' | docker login -u ops --password-stdin reg.internal", from: R2 },
  { t: 'printf -- "%s" @S@ | docker login -u ops --password-stdin', from: R2 },
  { t: 'printf "%s" @S@ | docker login -u ops --password-stdin', fixed: ['Encrypted!'], from: R2 },
  { t: 'echo @S@ | docker login -u ci --password-stdin', kinds: ['strong', 'word'], from: R1 },
  { t: 'echo @S@ | base64 -d | docker login -u ops --password-stdin', from: R2 },
  { t: 'echo -e @S@ | docker login -u ops --password-stdin', from: R2 },
  { t: 'echo "@S@" | docker login -u ops --password-stdin', kinds: ['phrase'], from: R3 },
  { t: "It's running echo '@S@' | docker login --password-stdin", from: R5 },
  { t: 'echo @S@ | docker login @S@.azurecr.io -u ops --password-stdin before deploy', kinds: ['word'], from: R3 },
  { t: 'echo @S@ | docker login -u @S@ --password-stdin', kinds: ['word'], from: R3 },
  { t: 'docker login --password-stdin <<< @S@', kinds: ['strong', 'word'], from: R1 },
  { t: 'docker login <<< @S@ -u ops --password-stdin reg.internal', from: R2 },
  { t: 'echo @S@ | gh auth login --with-token', kinds: ['long'], from: R3 },
  { t: 'gh auth login --with-token <<< @S@', kinds: ['long'], from: R3 },
  { t: 'git clone https://@S@@github.com/org/repo.git', kinds: ['long'], from: R3 },
  { t: 'git clone https://tok_@S@@git.internal/repo.git', v: 'tok_@S@', kinds: ['hexlow'], from: R5 },
  { t: 'mysql -uroot -p@S@ shop', kinds: ['strong', 'word'], from: R1 },
  { t: 'mysql -uroot -p"@S@"', kinds: ['phrase'], from: R3 },
  { t: 'mysql -u "root" -p"@S@"', kinds: ['phrase'], from: R5 },
  { t: 'mysql -u "root" -p"@S@"', fixed: ['my pass'], from: R5 },
  { t: 'mysql -p"@S@"', fixed: ['admin'], from: R5 },
  { t: "It's failing: mysql -p'@S@' shop", from: R5 },
  { t: 'mysql --password="@S@" mydb', kinds: ['phrase'], from: R4 },
  { t: 'mysql --password "@S@" mydb', kinds: ['phrase'], from: R4 },
  { t: 'mycli --password "@S@"', kinds: ['phrase'], from: R4 },
  { t: "User's rule: run mysql --password='@S@' shop", kinds: ['phrase'], from: R5 },
  { t: 'mysql --password="@S@" shop', fixed: ['our db password', 'admin user key'], from: R5 },
  { t: 'mysql --password=@S@ && echo @S@', from: R5 },
  { t: 'MYSQL_PWD=@S@ mysql && echo @S@', from: R5 },
  { t: 'PGPASSWORD=@S@ psql -h db.local shop', kinds: ['strong', 'word'], from: R1 },
  { t: 'sshpass -p @S@ ssh deploy@web1', kinds: ['strong', 'word'], from: R1 },
  { t: 'sshpass -p "@S@" ssh deploy@web1', kinds: ['phrase'], from: R3 },
  { t: 'sshpass -p "@S@" ssh host', fixed: ['actual'], from: R5 },
  { t: "Don't use sshpass -p '@S@' ssh prod", from: R5 },
  { t: "Users' scripts must not run docker login -p '@S@' in CI", kinds: ['strong', 'phrase'], from: R6 },
  { t: "ops' rule: run mysql -p'@S@' shop", from: R6 },
  { t: '24" monitor: docker login -p "@S@"', from: R6 },
  { t: 'echo -n @S@ | docker login -u ops --password-stdin', from: R6 },
  { t: 'curl -uadmin:@S@ https://api.internal', fixed: ['Standard!'], from: R6 },
  { t: 'curl -u admin:ab@@S@ https://api.internal', v: 'ab@@S@', from: R6 },
  { t: 'curl --user admin:@S@ https://api.internal', from: R6 },
  { t: 'htpasswd -b /etc/htpasswd ops @S@', from: R6 },
  { t: 'nerdctl login -u ops -p @S@ reg.internal', from: R6 },
  { t: 'aws configure set aws_session_token @S@', kinds: ['long'], from: R6 },
  { t: 'redis-cli --pass @S@ ping', from: R6 },
  { t: 'docker login --password @S@ reg.internal', from: R6 },
  { t: 'docker login --password="@S@" reg.internal', fixed: ['your password'], from: R6 },
  { t: 'docker login -p"@S@" reg.internal', fixed: ['your password'], from: R6 },
  { t: 'echo "a" \\\n  && docker login -p @S@ reg.internal && echo @S@', from: R6 },
  { t: `echo ${'x'.repeat(1550)} && PGPASSWORD=@S@ psql`, from: R1 },
  { t: 'Das Datenbank-Passwort ist @S@ fuer staging.', from: R7 },
  { t: 'Das Kennwort für den Deploy-User lautet @S@', from: R7 },
  { t: 'La contraseña de staging es @S@ para tests.', from: R7 },
  { t: 'la clave de la API de pagos: @S@', from: R7 },
  { t: 'სტეიჯინგის პაროლი არის @S@ ბაზისთვის.', from: R7 },
  { t: 'ბაზის პაროლია @S@', from: R7 },
  { t: 'Le mot de passe de la base est @S@ en staging', from: R7 },
  { t: 'пароль от стейджинга @S@, не меняй', from: R7 },
  { t: 'A palavra-passe do staging é @S@', from: R7 },
  { t: 'Пароль это @S@', from: R7 },
  { t: 'Das Passwort ist jetzt @S@', from: R7 },
  { t: 'Le mot de passe, c\'est @S@', from: R7 },
  { t: 'La clave secreta es @S@', from: R7 },
  { t: 'la clave de acceso ahora es @S@', from: R7 },
  { t: '数据库密码是 @S@', from: R7 },
  { t: 'Le mot-de-passe de la base est @S@', from: R7 },
  { t: 'bazis paroli aris @S@', from: R8 },
  { t: 'paroli: @S@', from: R8 },
  { t: 'stagingis paroli @S@', from: R8 },
  { t: 'parol: @S@', from: R8 },
  { t: 'პაროლი არის @S@', fixed: ['საიდუმლო9'], from: R8 },
  { t: 'Пароль это @S@', fixed: ['секретик2026'], from: R8 },
];

/** @type {Saved[]} */
const SAVED = [
  { t: 'redis-cli auth is required before any command on staging', from: R2 },
  { t: 'Use curl -u with the CI user from the vault, never a personal login', from: R2 },
  { t: 'docker login must use --password-stdin, never -p on the command line', from: R2 },
  { t: 'Pin the base image to commit 9f8e7d6c5b4a39281706f5e4d3c2a1b0c9d8e7f6', from: R2 },
  { t: 'Run go test -race ./... before every push', from: R2 },
  { t: 'Use pnpm, not npm, in this repo', from: R2 },
  { t: 'The auth service lives in services/auth and needs redis-cli -a from REDIS_PASSWORD', from: R2 },
  { t: 'Use printf, not echo, when writing the version file', from: R2 },
  { t: 'Avoid docker login -p directly in shell history; read from the secret manager.', from: R2 },
  { t: 'Avoid redis-cli -a directly when debugging staging; set REDISCLI_AUTH in the shell.', from: R2 },
  { t: 'Never run redis-cli AUTH manually on prod; use the bastion helper.', from: R2 },
  { t: 'Never use sshpass -p directly in CI pipelines.', from: R2 },
  { t: 'Use `curl -u user:` to make curl prompt interactively for the password.', from: R2 },
  { t: 'Never run `mysql -p` with a glued password; pass `-p` alone so it prompts.', from: R2 },
  { t: 'Use docker login --password-stdin instead of docker login -p --username admin.', from: R2 },
  { t: 'Use curl -u $API_USER:$API_TOKEN for the billing API', from: R2 },
  { t: 'Log in with aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin 123456789012.dkr.ecr.us-east-1.amazonaws.com', from: R2 },
  { t: 'Use printf "%s" "$REGISTRY_PASS" | docker login --password-stdin, not echo', from: R2 },
  { t: 'Connect with postgres://user:<password>\u0040host:5432/app and take the password from 1Password', from: R2 },
  { t: 'docker login --password-stdin <<< "$DOCKER_TOKEN" is the only allowed login form', from: R2 },
  { t: 'Run redis-cli AUTH before querying the shared cache', from: R2 },
  { t: 'echo the version | tee VERSION before docker login --password-stdin in the release script', from: R2 },
  { t: 'Never run redis-cli AUTH on redis-prod-01 without approval.', from: R3 },
  { t: 'Never run redis-cli AUTH with tls12-strict enabled.', from: R3 },
  { t: 'Run echo ok | grep ok | tee build.log and prefer --password-stdin for registry auth.', from: R3 },
  { t: 'Run echo ok | tee build.log and prefer --password-stdin for registry auth.', from: R3 },
  { t: 'Never pipe echo hello | pbcopy or pass passwords on argv, always use --password-stdin instead.', from: R3 },
  { t: 'Never run redis-cli AUTH --help in automated checks.', from: R3 },
  { t: 'Never use mysql -p!', from: R3 },
  { t: 'Do you ever run mysql -p?', from: R3 },
  { t: 'Avoid mysql -p: it exposes credentials in ps output.', from: R3 },
  { t: 'Use [curl -u user:] so curl prompts.', from: R3 },
  { t: 'Clone with git clone https://github.com/org/repo.git, never with a token in the URL', from: R3 },
  { t: 'Use re_export_all_symbols_from_index style barrel files in packages/ui', from: R3 },
  { t: 'The helper hf_hub_download fetches model weights; pin its revision', from: R3 },
  { t: 'mongosh -u ops -p must prompt for the password, never pass it inline', from: R3 },
  { t: 'Use podman login --password-stdin on the build hosts', from: R3 },
  { t: 'Keep MAX_TOKENS at 100000 and the cache TTL at 604800 seconds on port 3000', env: 'MAX_TOKENS=100000\nTOKEN_EXPIRY=604800\nPORT=3000', from: R3 },
  { t: 'Never run "docker login -p" or "docker login --password" in CI.', from: R4 },
  { t: 'Avoid "mysql -p" and "sshpass -p" in scripts.', from: R4 },
  { t: 'Avoid "redis-cli -a" and "redis-cli AUTH" in CI.', from: R4 },
  { t: 'Always prefer --password-stdin over "docker login -p" when "pushing images".', from: R4 },
  { t: "Prefer 'docker login -p' and 'podman login -p' only on throwaway hosts.", from: R4 },
  { t: "Skip 'mysql -p' and 'mariadb -p' in cron jobs.", from: R4 },
  { t: '"sshpass -p" never; use "ssh-agent".', from: R4 },
  { t: 'Use "helm registry login -p" when "publishing charts" from the release host.', from: R4 },
  { t: 'Never run docker login --password "the token" directly.', from: R4 },
  { t: 'Document docker login -p "your password" as the wrong way in the README.', from: R4 },
  { t: 'Clone with https://deploy-service-account-01@github.com/org/repo.git on the build hosts', from: R4 },
  { t: 'Use https://github-actions-bot-2@github.com/org/repo.git for the mirror job', from: R4 },
  { t: 'After redis-cli AUTH default $REDIS_PASSWORD check the default deployment and the filesystem mounts', from: R4 },
  { t: 'Use a single quote style in shell scripts', env: "SECRET_C='single\\nnoescape99'", from: R4 },
  { t: 'The Shop App title stays as it is', env: 'FOO="unterminated\nSECRET_KEY=Zq81mXw4Lp2v\nAPP_TITLE="Shop App"', from: R4 },
  { t: "Don't run docker login with a password on the command line; use --password-stdin.", from: R5 },
  { t: "It's fine to run redis-cli without AUTH on the local sandbox.", from: R5 },
  { t: 'Run redis-cli -aab against the local sandbox cache', from: R1 },
  { t: 'PEM certificates start with -----BEGIN CERTIFICATE-----', env: 'TLS_CERT="-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ2Vy\n-----END CERTIFICATE-----"', from: R6 },
  { t: 'Use a single quote style in shell scripts', env: 'SECRET_C="single\nnoescape99"', from: R6 },
  { t: 'Say hello world in the greeting', env: "SECRET_BS='MyPass99\\'\nAPP_NOTE='hello world'", from: R6 },
  { t: 'Refresh tokens every 360000 ms, store 1700000000 as the epoch, give argon2 131072 KiB, allow 100000 tokens an hour and rotate keys after 180000 s, spin for 250000 us', env: 'TOKEN_REFRESH_SEC=360000\nTOKEN_CREATED_AT=1700000000\nPASSWORD_ARGON2_MEMORY=131072\nTOKENS_PER_HOUR=100000\nAPI_KEY_ROTATION_DAY=180000\nSPIN_DELAY=250000', from: R6 },
  { t: 'Use redis-cli AUTH default <password> with the value from 1Password', from: R6 },
  { t: 'Run redis-cli AUTH appUser $REDIS_PASSWORD on staging', from: R6 },
  { t: 'Run redis-cli AUTH app-user-01 $REDIS_PASSWORD on staging', from: R6 },
  { t: 'Mirror with https://k8s-deploy-service-account\u0040github.com/org/repo.git', from: R6 },
  { t: 'Mirror with https://oauth2-mirror-service-bot\u0040github.com/org/repo.git', from: R6 },
  { t: 'Sync with https://aws-s3-sync-service-user\u0040github.com/org/repo.git', from: R6 },
  { t: 'Das Passwort wird nie im Repo gespeichert, nur im Vault unter deploy/staging', from: R7 },
  { t: 'La contraseña nunca se guarda en el repo, se lee de la variable DB_PASSWORD', from: R7 },
  { t: 'პაროლს არასდროს ვინახავთ რეპოში, მხოლოდ vault-ში', from: R7 },
  { t: 'Kennwort-Felder immer mit autocomplete=new-password rendern', from: R7 },
  { t: 'La clave primaria de orders es order_id2 desde la migración 0042', from: R7 },
  { t: 'La contraseña se valida con el esquema loginSchema2 en schemas/auth.ts', from: R7 },
  { t: 'пароль проверяем через validatePassword2 в lib/auth.ts', from: R7 },
  { t: 'პაროლის ველი იყენებს minLength=12', from: R7 },
  { t: 'Das Passwort darf nicht kürzer als 12Zeichen sein', from: R7 },
  { t: 'El campo clave del formulario usa maxLength=64', from: R7 },
  { t: 'A senha do admin fica no 1Password, cofre deploy', from: R7 },
  { t: 'El gestor de contraseñas es 1Password, nada de notas sueltas', from: R7 },
  { t: 'La clave de Redis es user:{id}:v2 para el carrito', from: R7 },
  { t: 'paroli ar inaxeba repoSi, mxolod vault-Si', from: R8 },
  { t: 'პაროლი არის სავალდებულო ყველა ანგარიშზე', from: R8 },
  { t: 'The parole board meets on the 12th, unrelated to this repo', from: R8 },
  { t: 'La clave de partición es tenant_id2', from: R7 },
  { t: 'La clave de idempotencia es order_id_v2', from: R7 },
  { t: 'La clave es userId2024 en la tabla de sesiones', from: R7 },
  { t: 'პაროლის მენეჯერი არის 1Password', from: R7 },
  { t: 'Der Passwort Manager ist 1Password, nicht der Browser', from: R7 },
  { t: 'Die Passwort-Richtlinie erlaubt Release2024 als Mindeststand, siehe docs/security.md', from: R7 },
];

/**
 * A deterministic stream of random picks.
 * @param {number} seed
 * @returns {(chars: string, n: number) => string}
 */
function picker(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (chars, n) => {
    let out = '';
    for (let i = 0; i < n; i++) {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      out += chars[x % chars.length];
    }
    return out;
  };
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '23456789';
const ALNUM = LOWER + UPPER + DIGITS;

/**
 * A generated secret of one kind.
 * @param {string} kind
 * @param {number} seed
 * @returns {{ value: string, decoded?: string, lower?: string, parts: string[] }}
 */
function secret(kind, seed) {
  const pick = picker(seed);
  if (kind === 'strong') {
    const v = pick(UPPER, 1) + pick(LOWER, 3) + pick(DIGITS, 2) + pick(ALNUM, 4) + pick(DIGITS, 1) + pick(LOWER, 1);
    return { value: v, parts: [v] };
  }
  if (kind === 'long') {
    const v = pick(UPPER, 1) + pick(LOWER, 2) + pick(DIGITS, 2) + pick(ALNUM, 17) + pick(DIGITS, 1) + pick(LOWER, 1);
    return { value: v, parts: [v] };
  }
  if (kind === 'word') {
    const v = pick(LOWER, 10);
    return { value: v, parts: [v] };
  }
  if (kind === 'phrase') {
    const a = pick(LOWER, 7);
    const b = pick(LOWER, 7);
    return { value: `${a} ${b}`, parts: [a, b] };
  }
  if (kind === 'num') {
    const v = pick('123456789', 1) + pick('0123456789', 7);
    return { value: v, parts: [v] };
  }
  if (kind === 'hexlow') {
    const v = pick('abcdef', 2) + pick('0123456789', 2) + pick('0123456789abcdef', 18);
    return { value: v, parts: [v] };
  }
  if (kind === 'pct') {
    const a = pick(UPPER, 1) + pick(LOWER, 2) + pick(DIGITS, 1);
    const b = pick(LOWER, 2) + pick(DIGITS, 1) + pick(UPPER, 1) + pick(LOWER, 2);
    return { value: `${a}%2F${b}`, decoded: `${a}/${b}`, lower: `${a}%2f${b}`, parts: [`${a}/${b}`, `${a}%2f${b}`, `${a}%2F${b}`] };
  }
  const v = fakeValue('secret-corpus', kind, String(seed));
  return { value: v, parts: [v] };
}

/**
 * The secret pieces of a literal value that must not survive: the whole value, and for a value
 * of several words what follows the first word (so a redaction of only the first word fails).
 * @param {string} v
 * @returns {string[]}
 */
function fixedParts(v) {
  const words = v.split(' ');
  return words.length > 1 ? [v, words.slice(1).join(' ')] : [v];
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-secret-corpus-'));
let dirs = 0;

/**
 * A fresh project folder holding this .env content (or none).
 * @param {string | undefined} env
 * @returns {string}
 */
function project(env) {
  const dir = path.join(tmpRoot, `p${dirs++}`);
  fs.mkdirSync(dir);
  if (env !== undefined) fs.writeFileSync(path.join(dir, '.env'), `${env}\n`);
  return dir;
}

const { findSecrets, redact } = await import(pathToFileURL(path.join(ROOT, 'src', 'secrets.mjs')).href);

/** @type {string[]} */
const problems = [];
let tried = 0;
const show = (/** @type {string} */ s) => JSON.stringify(s.length > 110 ? `${s.slice(0, 107)}...` : s);

try {
  CAUGHT.forEach((c, i) => {
    /** @type {Array<{ label: string, fill: (s: string) => string, value: string, parts: string[] }>} */
    const variants = [];
    if (c.fixed) {
      // a word the text holds anyway (the `password` of `--password`) is not a piece of the secret
      for (const v of c.fixed) variants.push({ label: `fixed ${JSON.stringify(v)}`, fill: (s) => s.replaceAll('@S@', v), value: v, parts: fixedParts(v).filter((p, k) => k === 0 || !c.t.replaceAll('@S@', ' ').includes(p)) });
    } else {
      for (const kind of c.kinds ?? ['strong']) {
        const a = secret(kind, i * 97 + kind.length * 7 + 1);
        const b = secret(kind, i * 97 + kind.length * 7 + 2);
        const fill = (/** @type {string} */ s) => s.replaceAll('@S2@', b.value).replaceAll('@S@', a.value).replaceAll('@D@', a.decoded ?? a.value).replaceAll('@L@', a.lower ?? a.value);
        // only the secrets the text actually holds have to be hidden
        const text = fill(c.t);
        const parts = [...a.parts, ...b.parts].filter((p) => text.includes(p));
        variants.push({ label: kind, fill, value: c.v ? fill(c.v) : text.includes(a.value) ? a.value : (parts[0] ?? a.value), parts });
      }
    }
    for (const v of variants) {
      tried++;
      const text = v.fill(c.t);
      const dir = project(c.env === undefined ? undefined : v.fill(c.env));
      const where = `${show(c.t)} [${v.label}] (${c.from})`;
      if (!findSecrets(text, dir).length) {
        problems.push(`NOT CAUGHT ${where}`);
        continue;
      }
      const out = redact(text, dir);
      const kept = v.parts.filter((p) => out.includes(p));
      if (kept.length) problems.push(`KEPT BY REDACT ${where}: ${show(out)}`);
      // the error echoes the value as the command held it
      const error = `Exit code 1\nAuth failed for ${v.value} at the remote host`;
      const outErr = redact(error, dir, text);
      if (v.parts.some((p) => outErr.includes(p))) problems.push(`KEPT IN ERROR TEXT ${where}: ${show(outErr)}`);
    }
  });
  for (const s of SAVED) {
    tried++;
    const dir = project(s.env);
    const hits = findSecrets(s.t, dir);
    if (hits.length) problems.push(`REFUSED ${show(s.t)} (${s.from}): ${hits.map((/** @type {{ index: number, length: number }} */ h) => JSON.stringify(s.t.slice(h.index, h.index + h.length))).join(', ')}`);
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const caughtCount = tried - SAVED.length;
for (const p of problems) process.stdout.write(`${p}\n`);
process.stdout.write(problems.length
  ? `secret corpus: ${problems.length} of ${tried} checks FAILED (${caughtCount} secret forms, ${SAVED.length} ordinary rules)\n`
  : `secret corpus: all ${tried} checks held (${caughtCount} secret forms caught and hidden, ${SAVED.length} ordinary rules saved)\n`);
process.exitCode = problems.length ? 1 : 0;
