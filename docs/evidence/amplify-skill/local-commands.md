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
```

The final install/audit result reported zero vulnerabilities. ESLint was pinned to the current Next.js plugin-compatible major version after the initially generated ESLint 10 dependency produced peer warnings.

## Amplify local initialization

The loaded skill documented the following as frontend-only and local when `--type` is omitted. `--skip-install` avoids adding backend/client packages, and telemetry was disabled for the attempt:

```text
AWS_AMPLIFY_TELEMETRY=0 aws amplifygen3 local init --app sovereignty-receipt --skip-install --output json
```

The installed AWS CLI rejected `amplifygen3` as an unknown command group before any API operation. No `amplify.jsonc`, local state, AWS app, environment, or backend was created.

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