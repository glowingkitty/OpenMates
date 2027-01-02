# Keys, limits and errors

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-keys-dark.webp"><img width="164" alt="Keys and limits" src="../images/pages/dev-keys-light.webp"></picture>

A key can be small: only one skill, only 500 credits a month.

1. **Make a key** Settings, Developers, API keys. <!-- secret -->
2. **Limit it** Choose skills, credits and an end date. <!-- filter -->
3. **Confirm the device** New devices wait for your yes. <!-- phone -->

## When it does not work <!-- warning -->

- **Key ended or was removed** Make a new one <!-- secret -->
- **Device not confirmed** Settings, Developers, Devices <!-- phone -->
- **Limit reached** Raise it, or wait <!-- coins -->

> **Note:** By default a key may do everything, without a limit. Set one.

## In the code <!-- github -->

- [What must be true](../../specifications/features/auth/specification.yml)
- [Errors and limits](../../frontend/packages/openmates-cli/src/sdk.ts)

Last checked against the code: 26 December 2026
