# Local scaffold command record

## Next.js scaffold

The current `create-next-app` options were inspected locally:

```text
node --version
npm --version
npx --yes create-next-app@latest --help
```

The scaffold was generated in a temporary directory and only selected source/configuration files were copied into the repository. Dependency installation was skipped during generation:

```text
npx --yes create-next-app@latest <TEMP>/scaffold --ts --eslint --app --empty --use-npm --no-tailwind --no-src-dir --import-alias '@/*' --skip-install --disable-git --no-agent-feedback --yes
```

The first attempts failed because the shell home/cache directories were unavailable. The successful command used temporary writable `HOME`, `XDG_CONFIG_HOME`, and npm-cache directories. Those paths and files were not committed.

## Dependency installation

```text
npm install --ignore-scripts
npm ci --ignore-scripts
npm install --save-dev --save-exact --ignore-scripts eslint@9.39.5
npm install --save-dev --save-exact --ignore-scripts @aws-amplifygen3/adapter-nextjs@1.1.1
```

The final install/audit result reported zero vulnerabilities. ESLint was pinned to the current Next.js plugin-compatible major version after the initially generated ESLint 10 dependency produced peer warnings. The official Amplify Next.js adapter was installed at the exact version required by the generated build command and pinned in `package-lock.json`.

## Amplify local initialization

The initial system AWS CLI `2.38.0` rejected `amplifygen3` before any API operation. After explicit approval, an isolated official CLI `2.44.10` was installed and verified. Its current help states that `local init` creates no cloud resources, `frontend-only` is the default local type, and `--skip-install` leaves package metadata unchanged while printing the required adapter command.

The exact successful local-only command was:

```text
AWS_AMPLIFY_TELEMETRY=0 <ISOLATED_AWS> amplifygen3 local init --app sovereignty-receipt --type frontend-only --skip-install --output json
```

Sanitized result:

```text
ok: true
app: sovereignty-receipt
type: frontend-only
config: amplify.jsonc created
```

The generated `amplify.jsonc` contains only the application name, empty preview/production environment blocks, and local build settings. Its backend/auth example is commented out. It contains no credential, account ID, secret, private URL, or environment-specific value. No `amplify.local.json`, `.secrets/`, backend, app, or environment was created.

The command printed the required local adapter installation step, which was executed with an exact version and `--ignore-scripts` as recorded above.

The generated `deploy.install` value was amended from `npm ci` to:

```text
npm ci --ignore-scripts
```

This keeps dependency lifecycle scripts disabled in the Amplify cloud build, where install/build steps receive the environment execution role. The current dependency set passes clean installation and production build with scripts disabled. A future dependency requiring a lifecycle script must be reviewed explicitly, documented, and handled through a narrowly scoped alternative; scripts must not be enabled globally or silently.

The following prohibited commands were not run:

```text
aws amplifygen3 create
aws amplifygen3 deploy
aws amplifygen3 deploy --env production
```

## Local validation

```text
npm run format
npm run format:check
npm run lint
npm run typecheck
npm run build
```

The format check, lint, type-check, and production build passed. The build produced only ignored local output and identified these routes:

```text
/
/api/health
/receipts
/signin
/verify
```

No development or public server was started.