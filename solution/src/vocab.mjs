// @ts-check
// The fixed words a learned shape may hold without being checked against the repository
// (docs/CONTRACT.md section 3, "What failures teach"). A word of a command, a tool name or
// an error reaches a file the plugin keeps only when it is in one of these sets, or names
// something that exists in the repository at write time (learned.mjs). Every set is frozen
// and lower case unless noted; nothing here is ever built from input.

/**
 * @param {string} words  space-separated
 * @returns {ReadonlySet<string>}
 */
const set = (words) => Object.freeze(new Set(words.trim().split(/\s+/)));

/** Subcommand words of the usual CLIs: package managers, git, containers, build, test and lint tools, cloud and database CLIs. */
export const SUBCOMMANDS = set(`
test tests build run install ci add remove rm uninstall update upgrade up down lint format fmt check start stop restart
dev serve server deploy publish release init create new delete del get list ls show describe apply plan destroy
migrate migration migrations seed exec push pull fetch clone commit merge rebase checkout switch status diff log logs
tag stash login logout auth config set unset ps compose image images container containers volume volumes network
networks sync connect ping query import export backup restore generate gen clean watch bench doc docs audit outdated
why link unlink pack version help info validate verify sign task do open close edit view tree prune reset revert
cherry-pick bisect blame branch remote worktree submodule grep am inspect kill cp top stats system builder buildx
context manifest save load rmi port-forward rollout scale expose patch label explain wait proxy events cluster-info
use-context pods pod services service svc deployments deployment nodes node namespaces namespace ns configmaps
ingress jobs job cronjobs clippy doc vet mod tidy work env tool download vendor restore assemble compile package
verify site all default shell console runner routes credentials assets lock self pip venv python tree freeze wheel
cache dedupe whoami fund doctor dlx why workspace workspaces upgrade-interactive binstubs repo history
dependency template rollback rollouts output state workspace providers refresh fix metadata pr issue issues run-script
workflow workflows api gist browse codespace secret secrets search checks s3 ec2 iam lambda ecs ecr sts
cloudformation ssm functions app apps projects project account group vm webapp storage functionapp aks acr
keyvault launch machines releases tail kv d1 r2 db dump format-check typecheck type-check e2e unit integration
coverage preview storybook nextest deny ef analyze serve-static start-dev test-watch lint-fix fmt-check ci-test smoke
`);

/** Programs, binaries and modules a runner runs (npx, poetry run, bundle exec, python -m) that are well known. */
export const KNOWN_BINS = set(`
pytest jest vitest mocha ava tap jasmine karma nyc c8 eslint prettier tsc ruff mypy black flake8 pylint isort rspec
rubocop rake rails playwright cypress webpack vite next nuxt astro remix tsx ts-node nodemon alembic django-admin
django flask uvicorn gunicorn hypercorn celery pip pipx tox nox coverage pre-commit sphinx-build mkdocs hatch twine
build ipython jupyter streamlit prisma drizzle-kit knex sequelize typeorm turbo nx lerna changeset biome oxlint
stylelint storybook expo react-native ng serve http-server concurrently cross-env dotenv rimraf husky lint-staged
semantic-release standard xo tailwindcss postcss esbuild rollup parcel swc babel wrangler vercel netlify firebase
supabase cdk serverless sls pulumi cucumber behave locust sqlfluff dbt unittest venv http.server pydoc json.tool
pyright basedpyright bandit golangci-lint sqlx diesel buf sqlc cmake ctest
`);

/** Programs whose shape is kept without looking for them on PATH. */
export const KNOWN_PROGRAMS = set(`
node npm npx pnpm pnpx yarn bun bunx deno tsx ts-node python python3 py pip pip3 pipx poetry uv uvx pipenv pdm hatch
conda mamba ruby gem bundle bundler rake rails rspec rubocop irb perl php composer go gofmt cargo rustc rustup
rustfmt dotnet java javac kotlin gradle gradlew mvn mvnw sbt make cmake ninja bazel just task meson git gh glab
docker docker-compose podman kubectl helm minikube kind terraform tofu terragrunt ansible ansible-playbook packer
vagrant aws gcloud gsutil az fly flyctl vercel netlify heroku wrangler firebase supabase doctl psql pg_dump
pg_restore createdb dropdb mysql mysqldump mariadb sqlite3 redis-cli mongosh mongo curl wget ssh scp rsync sftp tar
zip unzip gzip ls cat cp mv rm mkdir rmdir touch chmod chown ln find grep rg sed awk jq yq xargs diff patch open
code vim nano less head tail wc sort uniq tee kill pkill ps top lsof which brew apt apt-get yum dnf apk pacman nvm
volta fnm asdf mise direnv shellcheck shfmt swift swiftc xcodebuild xcrun pod flutter dart elixir mix iex erl
rebar3 ghc cabal stack lua luarocks Rscript julia clang gcc g++ openssl gpg base64 shasum nc dig nslookup ping
systemctl journalctl launchctl crontab tmux watch du df uname bash sh zsh fish dash ksh pwsh
golangci-lint pyright basedpyright ctest pre-commit sqlx diesel buf sqlc bandit
`);

/** Programs that do many unrelated things: a failure signature needs more than their name (a subcommand, a verified script or target). */
export const MULTI_PURPOSE = set(`
node deno bun tsx ts-node python python3 py ruby perl php bash sh zsh fish dash ksh pwsh curl wget http npm npx pnpm
pnpx yarn bunx uv uvx pip pip3 pipx poetry pipenv pdm hatch conda gem bundle bundler git gh glab docker
docker-compose podman kubectl helm make cmake just task cargo go dotnet gradle gradlew mvn mvnw sbt aws gcloud az
terraform tofu ansible ssh xargs env sudo java swift mix
`);

/** Interpreters and shells whose first plain argument is a script file. */
export const INTERPRETERS = set('node deno bun tsx ts-node ruby perl php bash sh zsh dash ksh fish');

/** Long flag names (without the dashes) kept in a shape. Any other long flag is dropped. */
export const FLAG_NAMES = set(`
force verbose quiet silent help version dry-run no-verify url api-key token fill web draft watch fix check all save save-dev save-exact
save-optional global frozen-lockfile immutable production prod dev development legacy-peer-deps force-with-lease
set-upstream rebase amend no-edit hard soft mixed staged cached recursive rm detach build no-cache pull tag name
file config env env-file port host output format json yaml debug release target features all-features
no-default-features workspace workspaces filter parallel coverage ci run update update-snapshot max-warnings cache
strict project set values namespace context kubeconfig region profile password password-stdin username user
insecure location include exclude ignore-scripts offline prefer-offline no-audit no-fund lockfile-only locked
frozen no-deps upgrade editable requirement no-interaction no-ansi sync extra all-extras group with without python
reload headless headed grep bail fail-fast no-color color interactive tty privileged volume publish network
entrypoint workdir platform push load progress no-pager oneline graph stat patch name-only follow prune tags depth
single-branch branch origin squash ff-only no-ff abort continue skip theirs ours init remote local system list
delete unset get add edit show yes no-input assume-yes non-interactive local-only open sort reverse limit since
until author message signoff no-gpg-sign allow-empty fixup autosquash keep-index include-untracked inspect
inspect-brk require loader experimental-vm-modules runtime reporter reporters ui browser shard retries workers
repeat-each trace video screenshot timeout seed config-file manifest-path lib bins examples tests benches jobs
keep-going no-run nocapture show-output test-threads ignored exact include-ignored race cover covermode
coverprofile count short failfast mod trimpath diff select ignore statistics show-source show-fixes unsafe-fixes
preview exit-zero all-targets no-root all-files no-restore output-on-failure noEmit cov cov-report maxfail lf ff last-failed failed-first capture tb durations no-header
disable-warnings strict-markers pdb exitfirst rootdir junitxml html log-level fix-dry-run cache-location ext
no-eslintrc report-unused-disable-directives write list-different ignore-path no-error-on-unmatched-pattern pretty
incremental composite declaration skip-lib-check no-emit sourcemap minify bundle outdir outfile watch-all
only changed related silent-errors detect-open-handles force-exit clear-cache
`);

/** Values kept after `=` in a long flag (`--set=sslmode=no-verify`): each `=` part must be one of these. */
export const OPTION_VALUES = set(`
true false yes no on off none auto always never require required disable disabled enable enabled prefer allow
verify-ca verify-full no-verify sslmode debug info warn warning error json yaml text html dev development prod
production staging test local all minimal verbose quiet silent strict loose latest stable beta canary nightly major
minor patch esm cjs commonjs module node browser
`);

/** Agent types Claude Code brings itself (case as Claude Code writes them). */
export const BUILTIN_AGENTS = Object.freeze(new Set(['general-purpose', 'Explore', 'Plan', 'statusline-setup', 'output-style-setup', 'claude-code-guide']));

/** Well-known MCP server names, kept without a `.mcp.json` entry. */
export const MCP_SERVERS = set(`
github gitlab slack linear notion jira confluence sentry playwright puppeteer filesystem memory postgres postgresql
sqlite mysql redis context7 fetch git time brave-search figma stripe supabase vercel cloudflare docker kubernetes aws
`);

/** Words an MCP tool name may be made of (with SUBCOMMANDS). */
export const MCP_WORDS = set(`
issue issues file files project projects page pages user users comment comments message messages channel channels
repo repos repository pull request requests branch branches table tables row rows record records document documents
doc docs item items task tasks event events calendar email emails thread threads note notes database schema schemas
object objects resource resources library id ids text content contents url web navigate click type screenshot
evaluate console network fill select hover tab tabs wait take read write search fetch query run list get create
update delete add remove send post put patch open close find lookup resolve upload download execute sql
`);
