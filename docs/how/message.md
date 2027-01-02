# What happens to your message

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-message-dark.webp"><img width="164" alt="Your message" src="../images/pages/how-message-light.webp"></picture>

Your device looks for private details and replaces them before anything is sent. The server reads your message to answer it. Your chat is stored encrypted.

1. **Your device finds private details** You see each one before you send. <!-- phone show:input -->
2. **OpenMates gets a placeholder** The address stays on your device. <!-- server show:placeholder -->
3. **The AI model writes the answer** It also sees only the placeholder. <!-- ai -->
4. **Your device puts the address back** Then it encrypts the chat and stores it. <!-- visible show:mail -->

## Who can read it <!-- visible -->

- **You** Everything <!-- user lock -->
- **OpenMates server** With placeholders, while it answers <!-- server visible -->
- **AI model** With placeholders <!-- ai visible -->
- **Stored chat** Nobody without your key <!-- lock lock -->

> **Note:** This is **not** end-to-end encryption. The server has to read a message to answer it.

## How long it is kept <!-- time -->

For quick follow-up questions, the server keeps an encrypted copy that it can open.

<!-- auto: kept -->
- **3 chats** the last ones <!-- chat -->
- **72 hours** at most <!-- time -->
<!-- /auto -->

Longer tasks can use helper chats. While a chat waits for them, its messages can lie readable in the memory of the server, up to 24 hours.

## In the code <!-- github -->

- [What must be true](../../specifications/features/pii-protection/specification.yml)
- [Finding private details](../../packages/openmates-rust/src/web_composer/pii_detect.rs)
- [3 chats, 72 hours](../../backend/core/api/app/services/cache_config.py)

Last checked against the code: 26 December 2026
