# AWS Amplify Skill evidence

- **Installation date:** 2026-12-29
- **Evidence captured:** 2026-12-29T19:43:22Z
- **System AWS CLI / Agent Toolkit command version:** `2.38.0`
- **Isolated official AWS CLI version:** `2.44.10`
- **Skill:** `aws-amplify`
- **Skill version:** `v3`
- **Agent:** Kiro
- **Status:** Installed, verified, and loaded in the current Kiro session

## Installation and activation

Before installation, `list-installed-skills --agent kiro` returned no installed skills. Public catalog metadata identified `aws-amplify` version `v3` in the `aws-core` category.

The official installation command initially could not detect Kiro because the shell's default home did not point at the Kiro configuration home. Targeting Kiro explicitly did not change that result. The command was then rerun with the Kiro home supplied to the process:

```text
HOME=<KIRO_HOME> aws agent-toolkit add-skill --skill-name aws-amplify
```

Sanitized result:

```text
Installed aws-amplify (v3) to Kiro.
```

A subsequent installed-skill listing returned:

```json
[
  {
    "agent": "Kiro",
    "name": "aws-amplify"
  }
]
```

AWS documentation says to restart or reload the agent after installation. A full client restart was not required because Kiro successfully reloaded the newly installed skill in the current session and returned the `aws-amplify` v3 instructions before scaffold work continued. The scaffold decisions and local-only command review followed those loaded instructions.

## Commands used for Task 2.1

These Agent Toolkit commands access the public skill catalog/local agent configuration and do not use AWS IAM credentials.

```text
aws --version
aws agent-toolkit --version
aws agent-toolkit list-installed-skills --agent kiro --output json
aws agent-toolkit get-skill-metadata --skill-name aws-amplify --output json
aws agent-toolkit get-skill-metadata --skill-name aws-amplify --query '{name:name,skillVersion:skillVersion,categories:categories}' --output json
aws agent-toolkit add-skill --skill-name aws-amplify
aws agent-toolkit add-skill --skill-name aws-amplify --agent kiro
HOME=<KIRO_HOME> aws agent-toolkit list-installed-skills --agent kiro --output json
HOME=<KIRO_HOME> aws agent-toolkit add-skill --skill-name aws-amplify
HOME=<KIRO_HOME> aws agent-toolkit list-installed-skills --agent kiro --output json
```

The two install attempts without the Kiro home failed with `No supported AI coding agents found` and installed nothing. No credential, identity, account, token, or private configuration value is included here.

## Skill-guided result

The loaded skill established that:

- this empty project defaults to Amplify Gen 3;
- Next.js 16.2 or later is supported;
- `aws amplifygen3 local init` is the local-only initialization path;
- omitting `--type` keeps initialization frontend-only;
- `--skip-install` prevents Amplify from installing backend/client packages;
- `aws amplifygen3 create` and `deploy` create or change cloud resources and were prohibited.

The Next.js shell was created locally and validated. The system AWS CLI `2.38.0` rejected `amplifygen3` before any API operation. After explicit approval, an isolated, signature-verified official AWS CLI `2.44.10` was installed outside the repository. The current help confirmed that `local init --type frontend-only --skip-install` creates local configuration without cloud resources. That command generated the reviewed `amplify.jsonc`, and the required Next.js adapter was pinned in the npm lockfile. Task 3.1 is complete.

The generated cloud install command was security-amended to `npm ci --ignore-scripts`. Amplify install/build steps receive the environment role, so disabling lifecycle scripts reduces the build-time supply-chain boundary. The current dependency set installs and builds successfully without lifecycle scripts. Any future dependency that requires one must receive explicit review, a documented reason, and a narrowly scoped alternative rather than silently enabling scripts.

## Safety confirmation

- No AWS account ID, credential, token, secret, private URL, environment file, or local database password is recorded.
- No AWS app, environment, backend, database branch, integration, IAM role, KMS key, or deployment was created.
- No AWS service API operation or paid model invocation was performed.
- `aws amplifygen3 create` and `aws amplifygen3 deploy` were not run.

## Sources

- [Agent Toolkit AWS CLI and skill management](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/aws-cli.html)
- [Amplify deployment with AI coding agents](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html)

External AWS documentation is paraphrased; source links are provided above.