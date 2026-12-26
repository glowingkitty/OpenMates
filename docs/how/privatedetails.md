# How private details are found

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-privatedetails-dark.webp"><img width="164" alt="Private details" src="../images/pages/how-privatedetails-light.webp"></picture>

Your device looks for details before a message is sent, and puts placeholders in their place.

## Two checks, both on your device <!-- phone -->

- **Patterns** Email addresses, phone and card numbers, access keys <!-- search -->
- **A small AI model** Names and addresses in sentences. On openmates.org, not on your own server <!-- ai -->

## What you see <!-- visible -->

1. **You see what was found** And can keep any of it. <!-- visible show:input -->
2. **The placeholder is sent** The original stays with you. <!-- share show:placeholder -->
3. **You see the original** Your device puts it back. <!-- check show:mail -->

> **Note:** It does not find everything, it does not look into your pictures, and it can be switched off. In a call, the speech service and the fast first model get your words as you said them.

## In the code <!-- github -->

- [What must be true](../../specifications/features/pii-protection/specification.yml)
- [The patterns](../../packages/openmates-rust/src/web_composer/pii_detect.rs)
- [Before sending](../../frontend/packages/ui/src/components/enter_message/handlers/sendHandlers.ts)

Last checked against the code: 26 December 2026
