# AICH-000: Fix unsupported_envelope 500s on chatbot transport responses

PR: https://github.com/cognoai/ujjivan/pull/85  
Commit: `AICH-000: Fix unsupported_envelope 500s on chatbot transport responses`

Bank security scan package.

| Path | Contents | Deploy to |
|------|----------|-----------|
| `frontend/` | Obfuscated JS (`payload_encryption.js`, `theme1–4_embed.js`) | Frontend / static_obfuscated browser bundle |
| `server/EasyChatApp/static/...` | Clear JS sources | Server store (editable source of truth) |
| `server/EasyChatApp/*.py` | `utils_custom_encryption.py`, `views.py`, `views_bot.py` | Server application code |

## What this fixes (short)
Return plaintext JSON when encrypt has no v2 request context (empty-body APIs), handle unsupported envelopes on bot image/details, and inject the payload public key into deployed embeds so hybrid clients can start cleanly.

## Note
`server/EasyChatApp/views.py` had a **commented-out** historical OpenAI API key string.
It was replaced with `sk-REDACTED-FOR-PUBLIC-SCAN` before upload so this public repo can be pushed.
The PR #85 functional change in that file is only a short comment above an empty-body encrypt response.
