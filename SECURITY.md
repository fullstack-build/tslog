# Security Policy

## Supported versions

| Version | Fixes |
| --- | --- |
| 5.x (latest release) | All fixes |
| 4.x (latest release) | Security fixes only, until 2027-12-31 |
| 3.x and older | None |

Fixes ship in a new release of each supported line, so please update to the latest version before reporting.

## Reporting a vulnerability

Please don't open a public issue. Report it privately on GitHub: **[Report a vulnerability](https://github.com/fullstack-build/tslog/security/advisories/new)**. If that form isn't available to you, write to the author's address in [package.json](./package.json).

Helpful details are the tslog version, the runtime and its version, your logger settings, and a short script that shows the problem. Replace real secrets with made-up ones.

Once a fix is released, we publish an advisory with the affected versions, and credit you if you like.

## What counts

- A value that the `mask` settings should hide shows up in console output, in a record handed to a transport, or in a preset's output.
- An error is printed with more of its properties than the `errors.fields` setting allows.
- Data from a log call can run code, change unrelated state, or crash the process.

Apart from that, tslog hides nothing until you configure it, so a secret that your own code logs without `mask` settings is not a vulnerability. The same goes for a secret in an error's message or in a simple property such as `code`, and for your own objects that tslog passes on unchanged: to the browser console, or as fields of the raw record a transport receives. See [Masking secrets](./README.md#masking-secrets).
