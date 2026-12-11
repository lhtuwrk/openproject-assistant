---
name: claude-assistant-boundaries
description: Trust boundaries of the Claude assistant (pages/assistant.js, planning Claude strip) and the local claude-bridge; where prompt injection can reach writes/exfil
metadata:
  type: project
---

**Rule:** Bridge (C:\work\my_pg\claude-bridge server.js) gates on Host loopback allow-list, exact chrome-extension Origin (missing Origin allowed), then bearer token. Its `guard()` only fences the `untrusted` array; anything in `prompt` (chat history, page-selection quote) or `system` is unfenced. planning.js sendChat/askAbout still put storyBrief in system/prompt (no `untrusted`) as of 2026-11-25.
**Evidence:** server.js guard ~line 66; planning.js sendChat ~1380, askAbout ~1232.

**Rule:** pages/assistant.html is web_accessible without use_dynamic_url and assistant.js trusts any `window.parent` message, posting back with '*': any site that knows the extension ID can frame it, set context and prefill input (clickjacking to Send/Apply). Fix direction: use_dynamic_url + ancestorOrigins check + targetOrigin = host.
**Evidence:** manifest.json web_accessible_resources; assistant.js:380, 44, 189, 198.

**Rule:** Exfil channels to watch: md() renders `[t](https://any)` links hiding the URL (also in proposal previews of comment/description, where `![](url)` becomes "!t"); blm-read runs up to 3x5 reads unattended (GET-only, same-origin OpenProject). Charts SVG is numbers-only, safe.
**Evidence:** assistant.js:51, 140; assistant-tools.js READS. See [[extension-page-html-sinks]], [[write-path-guards]].
