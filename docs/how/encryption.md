# How your chats are encrypted

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-encryption-dark.webp"><img width="164" alt="Encryption" src="../images/pages/how-encryption-light.webp"></picture>

Your device encrypts a chat before it is saved. Your key opens it.

1. **Your login opens your key** With a passkey or password. The password is not sent. <!-- passkey -->
2. **Each chat has its own key** Your key opens it. <!-- secret -->
3. **The text is encrypted** With AES-256, on your device. <!-- lock -->
4. **The server saves it** It cannot read the saved chat. <!-- server -->

> **Note:** This is **not** end-to-end encryption. While it answers, the server can read your message, and it keeps the last 3 chats for up to 72 hours in a form it can open.

## Read on <!-- book -->

- [What happens to your message](message.md)

## In the code <!-- github -->

- [What must be true](../../specifications/features/chats/specification.yml)
- [Encryption on your device](../../frontend/packages/ui/src/services/encryption/MessageEncryptor.ts)
- [What the server can open](../../backend/core/api/app/utils/encryption.py)
- [3 chats, 72 hours](../../backend/core/api/app/services/cache_config.py)

Last checked against the code: 26 December 2026
