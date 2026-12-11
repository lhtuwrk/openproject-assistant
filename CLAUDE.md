# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A plain-JavaScript Chrome MV3 extension (no bundler, no npm, no package.json) that snapshots OpenProject backlog data from a user-chosen OpenProject host and reskins that site. The host is entered on `pages/setup.html` (opened on install), stored as an origin in `chrome.storage.local.__blm_host` and read through `shared/config.js`; never hard-code a host. The repo root **is** the extension root. The user-global/parent Java "banking system" instructions (`cb`, checkstyle, Javadoc rules) do not apply here.

## Commands

There is no build or test suite. `.github/workflows/pr-review.yml` runs the two checks below on every pull request, plus a Claude review that follows `.claude/agents/` (tech-lead, security-reviewer, ui-reviewer) and their `.claude/agent-memory/` (needs a `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` repo secret; skipped without one). Still run them by hand:

```bash
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'))"   # manifest is valid JSON
tmp=$(mktemp -d); for f in $(git ls-files '*.js'); do cp "$f" "$tmp/t.mjs"; node --check "$tmp/t.mjs" || echo "FAIL $f"; done; rm -rf "$tmp"
```

**Check the syntax through a `.mjs` copy, not `node --check <file>.js` directly.** On a `.js`
file V8 parses function bodies lazily, so an error inside a function — a duplicate `const`,
say — passes the check and only blows up in Chrome. Module mode parses eagerly and catches it.
Every file in this repo passes module-mode parsing, Chrome-API globals and all, because the
check never runs the code.

Run those before pushing. To try changes: `chrome://extensions` → Developer mode → **Load unpacked** on the repo root, then reload the extension.

Release: `.github/workflows/release.yml`, run manually (`workflow_dispatch`). It reads `version` from `manifest.json` (bump it yourself), fails unless `CHANGELOG.md` has a non-empty `[<version>]` section, stamps that section's date, zips `manifest.json background content pages shared icons fonts`, verifies the zip against `git ls-files`, and publishes a GitHub release `v<version>`. Its own syntax check uses plain `node --check` (weaker than the `.mjs` check above).

## Architecture

- **`background/`** — ES-module service worker (`background.js` imports `../shared/api.js` and `./reminder.js`). Two alarms: hourly `syncTracked()` (today's snapshot for each tracked version) and just-after-midnight-ICT `reconstructMissingDays()` (replays activity feeds to lock each finished day at 23:59:59 ICT and refresh today with its burn detail; days are ICT days, there are no cutoff times). `reminder.js` handles the log-time deadline badge/notifications.
- **`shared/api.js`** — OpenProject REST client; authenticates with the browser's session cookies (`credentials: 'include'`), no API key. `me.js` caches the signed-in profile; `shell.js/css` is the dashboard side rail; `tokens.css` + `theme.js` are the design tokens and light/dark switch.
- **`pages/`** — extension pages. `dashboard.html` (Settings, also the `options_page`), `viewer` (Burndown, `viewer.js` is ~2900 lines with canvas charts), `timelog`, `planning` (sprint planning game: deals the chosen sprint version's open work packages level by level by label `customField6` and priority, the story detail panel reads description/subtasks/relations/attachments and writes status, assignee, new subtasks and a subtask's own title/type (edited in place via `startKidEdit`/`saveKidEdit`) via `patchWorkPackage` / `createWorkPackage` in `shared/api.js`, edits own comments via `updateComment`, and writes whole stories — a clone of one, or a new one — from one dialog (`openStoryDialog`, which reads the project's create form via `fetchCreateForm` for the priority and label choices a new story needs, since those decide its level); a level's share of the session comes from its `rate` (minutes one of its stories is worth) in the grouping rules, never from story points, which planning is what produces; suggested subtasks come from `pages/subtask-templates.js`, with per-project edits in `__blm_subtask_templates`; Planned/Defer write nothing; session in `__blm_planning_session`), `popup`, `import`. Dashboard pages share the rail from `shared/shell.*`.
- **`content/`** — registered at runtime by `background.js` (`chrome.scripting.registerContentScripts`) for the configured host, since it isn't known at build time. Only the chosen skin (`SKIN_PARTS`: iOS split by route, UI 2.0) is registered, because unused rules still cost style time on every element; a skin switch re-registers and injects it into open tabs (`injectSkin`), and each skin script guards against loading twice. `jira-skin.js` always runs (shared features) but disables its skin-only and motion `<style>` chunks while they are off. Scripts: `content.js` (reads live data on work-package pages), `jira-skin.js` (Jira-style reskin), `progress-hook.js` (runs in `world: "MAIN"` to hook page requests) with `progress-hook-relay.js` (isolated world) mirroring the toggles onto `<html data-blm-*>` attributes because MAIN-world scripts can't read `chrome.storage`. `content/ui2/` (UI 2.0 "liquid glass", behind `__blm_ui2`, mutually exclusive with the Jira skin; background.js flips the other switch off) is registered only on work-package routes and is plain CSS files scoped under `html.blm-ui2`; its dark mode uses its own `data-blm-ui2-theme` attribute because `jira-skin.js` deletes `data-blm-theme` when it switches off. `reminder-banner.js` runs on **all** http(s) sites and may only read extension storage.
- **State** lives in `chrome.storage.local` under `__blm_*` keys (`__blm_tracked`, `__blm_sync_meta`, `__blm_ss__<date>__<version>` (every story's status and points at the end of that day, for the Burndown Progress tab; dropped wherever `__blm_sc__` is), `__blm_members__*`, `__blm_flow__*`, feature toggles such as `__blm_sync_burndown`, which defaults ON, `__blm_dev_unlocked` (set by tapping the rail avatar seven times; shows Settings → Experimental, whose switch `__blm_smart_log` turns on Smart log time on the Time log page), and `__blm_burndown_button`, the toolbar button that opens `pages/viewer.html?embedded=1` in the `quick-settings-host.js` drawer via its isolated-world `globalThis.blmOpenDrawer`). Member groups use `chrome.storage.sync`. Snapshot history cannot be rebuilt from OpenProject beyond activity replay, so treat storage keys/shape as a compatibility contract.
- **Theme**: the Dark/Light choice is stored in `localStorage` (`blm-theme`) for extension pages; `shared/theme.js` mirrors it to `chrome.storage.local.__blm_theme` so the `jira-skin.js` content script (which cannot read that localStorage) can apply the Catppuccin Mocha dark skin via `html[data-blm-theme]`. The skin only themes the backlog while Jira style is on.
- **`design.md`** is the locked design system (graphite + cobalt, Geist fonts, token names). Read it before touching any page. Canvas charts (`getChartColors()` in `viewer.js`) and `reminder-banner.js` can't read CSS variables and duplicate token values — keep them in step with `tokens.css`.

## Gotchas

- **`pages/viewer.html` must stay web-accessible without `use_dynamic_url`**: the Burndown drawer embeds it on the backlog, but with `use_dynamic_url: true` Chrome blocks its static URL (`ERR_BLOCKED_BY_CLIENT`) whenever the page is opened in a tab from the popup or the address bar. Pages only shown inside the extension don't belong in `web_accessible_resources` at all.

- **Don't move the extension root or add a manifest `key`-less relocation**: the unpacked extension ID derives from the load folder path, so moving it wipes users' stored snapshots. `manifest.json` stays at the repo root.
- **Path resolution differs by context**: markup injected by `shell.js` resolves URLs against the host *page*, ES imports against the importing module, `chrome.runtime.getURL` and manifest paths against the extension root, CSS `url()` against the stylesheet. When moving files, check each class; `popup.html` `data-open="…"` values are coupled to selectors in `popup.js`.
- **New top-level folder** → add it to the zip list in `release.yml` by hand. The release workflow's `git ls-files` comparison only covers the listed folders.
- `README.md`'s feature list names pages without the `pages/` prefix; they all live in `pages/`.
- `.claude/agents/` holds a project-tuned agent team (po, ba, architect, developer, investigator, qa, tech-lead, security-reviewer, ui-reviewer); prefer those over generic ones.
