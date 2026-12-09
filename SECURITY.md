# Security policy

## Supported versions

Security fixes land on the latest `2.x` release. Older tags and the `v2/develop`
branch receive fixes only until the next release.

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it through GitHub's private vulnerability reporting:
<https://github.com/lumi-devs/Lumi/security/advisories/new>. Include the
affected version or commit, the deployment mode (Docker Compose or source), and
a reproduction or proof of concept.

Expect an initial response within seven days. Once a fix is available it ships
in a patch release, and the advisory is published with credit unless you ask to
stay anonymous.

## Scope

In scope:

- The bot, its HTTP endpoints, and the dashboard.
- Add-on installation, manifest validation, and path handling.
- Authentication and authorization in the dashboard and RPC API.
- Permission and role-hierarchy enforcement in commands and components.

Out of scope:

- Vulnerabilities in Discord itself or in third-party add-ons that are not
  installed by default.
- Denial of service from an operator misconfiguration, such as exposing the
  bot API publicly.
- Findings that require a compromised host or database.
