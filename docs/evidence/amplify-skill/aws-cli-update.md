# Isolated AWS CLI update evidence

- **Date:** 2026-12-29
- **Architecture:** `x86_64`
- **System CLI:** AWS CLI `2.38.0`, installed by the Amazon Linux RPM at `/usr/bin/aws`
- **Isolated CLI:** AWS CLI `2.44.10`
- **Installation scope:** Dedicated user-writable sandbox directories outside the repository

## Why the isolated CLI was required

The system CLI remained functional for the Agent Toolkit but returned `Found invalid choice 'amplifygen3'` for `aws amplifygen3 help`.

The [official Amplify agent deployment guide](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-with-ai-agents.html) requires the latest AWS CLI v2 and says to verify it with `aws amplifygen3 help`. The official [AWS CLI v2 changelog](https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst) first records the `amplifygen3` feature in release `2.43.0`. The current official installer delivered `2.44.10`, whose command help was verified directly. Therefore `2.43.0` is the minimum official changelog release that exposes this command group, while the installed isolated distribution is newer.

## Official source and architecture selection

The installer and detached signature were downloaded only from the AWS-owned host documented by the [AWS CLI installation guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html):

```text
https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip
https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip.sig
```

`x86_64` was selected from `uname -m`. No third-party package, plugin, repository, or binary was used.

## Integrity verification

The AWS CLI Team public key was extracted from the official installation guide. Its fingerprint matched the value published there:

```text
FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C
```

The detached installer signature verified successfully:

```text
Good signature from "AWS CLI Team <aws-cli@amazon.com>"
Signing key: FB5DB77FD5C118B80511ADA8A6310ACC4672475C
```

The downloaded archive's locally calculated SHA-256 digest was:

```text
63c906355a263ac275dad2bc812e2c22652822575b72ee521c3771a6b7c15765
```

The SHA-256 value is recorded for reproducibility; authenticity was established by the AWS detached OpenPGP signature and verified key fingerprint.

## Isolated installation

The official installer was run without `sudo` using separate locations represented here as:

```text
install directory: <SANDBOX_TOOLS>/aws-cli-v2
binary directory:  <SANDBOX_TOOLS>/bin
binary:            <SANDBOX_TOOLS>/bin/aws
```

The system `/usr/bin/aws` was not overwritten, removed, or modified. No persistent shell configuration was changed. The isolated binary was invoked explicitly or placed first only in a command-local `PATH`.

Temporary ZIP, signature, extracted installer, and temporary OpenPGP keyring files were removed after successful installation and validation. The installed CLI directory is outside the Git repository and is not committed.

## Command verification

The isolated CLI returned:

```text
aws-cli/2.44.10 Python/3.14.11 Linux/... exe/x86_64.amzn.2023
```

All required local help commands exited successfully:

```text
<ISOLATED_AWS> amplifygen3 help
<ISOLATED_AWS> amplifygen3 local help
<ISOLATED_AWS> amplifygen3 local init help
<ISOLATED_AWS> agent-toolkit help
```

The current `local init` help explicitly states:

- no cloud resources are created;
- `--type frontend-only` keeps the backend disabled;
- `--skip-install` leaves package metadata unchanged and prints the required adapter install command.

After generation, `deploy.install` was deliberately tightened to `npm ci --ignore-scripts`. This is a repository security policy rather than an installer behavior: Amplify cloud build steps receive the environment role, so dependencies may not run lifecycle scripts automatically. The current lockfile installs and builds successfully with scripts disabled; future exceptions require explicit review and a narrowly scoped documented alternative.

## Skill verification

Using the isolated CLI with the Kiro home, the installed-skill listing still returned `aws-amplify`, and public metadata still reported skill version `v3`. No reinstall or credential change was needed.

## Safety confirmation

- No `sudo` was used.
- The system CLI was not replaced, deleted, or modified.
- No AWS credential or authentication configuration was read or changed.
- No AWS service API call was made by installation, help, skill-list, or local initialization commands.
- No AWS resource was created or modified.
- No application or backend was deployed.
- No installer, archive, signature, keyring, binary, or installation directory is inside the repository or commit.
