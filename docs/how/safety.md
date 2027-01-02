# How answers stay safe

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/how-safety-dark.webp"><img width="164" alt="Safety" src="../images/pages/how-safety-light.webp"></picture>

Websites, mails and files can contain hidden orders for an AI. OpenMates looks for them first.

1. **Hidden signs are removed** Text you cannot see is taken out. <!-- hidden -->
2. **Text from outside is checked** Suspicious parts that are found are cut out. <!-- safety -->
3. **Links are checked** A link that does not open is replaced by a search link. <!-- web -->

> **Note:** No check finds everything, and an AI can be wrong. Check what matters.

## In the code <!-- github -->

- [What must be true](../../specifications/features/answer-safety-check/specification.yml)
- [Hidden signs](../../backend/core/api/app/utils/text_sanitization.py)
- [Checking links](../../backend/apps/ai/processing/url_validator.py)

Last checked against the code: 26 December 2026
