# Agentic Desktop

[Norsk versjon (README.nb.md)](README.nb.md) · [Download latest release](https://github.com/bejulian1/agentic-desktop/releases/latest) · [Changelog](CHANGELOG.md) · [Credits](CREDITS.md)

> Norwegian Bokmål is the source language. Settings → General → Language switches the translated screens live. All eleven translation catalogs cover the UI; user content stays in its original language.

Agentic Desktop is a local-first Linux desktop application (Electron + Node.js + SolidJS) for chatting and coding with large language models using **your own API keys** or local model servers. It has **two focused modes**:

- **Chat:** Talk to models with streaming Markdown, KaTeX math, Mermaid diagrams, inline charts, sandboxed HTML/React artifacts, downloadable Office/data files, and Chat projects with memories.
- **Code (`Kode`):** Hand a folder (or your home directory) to the built-in Direct API coding agent to read and edit files, run terminal commands, review diffs, open pull requests, and inspect web apps in an embedded Chromium browser.

*(Looking to run external CLI/ACP coding agents like Claude Code, Codex CLI, Antigravity, Gemini CLI, OpenCode, or Pi with OAuth? See the companion open-source repo [bejulian1/agentic-code](https://github.com/bejulian1/agentic-code).)*

Conversations, projects, and settings are stored locally in SQLite—no Agentic Desktop account, no telemetry, and a built-in demo model lets you explore the interface and tools without an API key.

Agentic Desktop is open source under the [MIT License](LICENSE). The current release is **v1.6.0 (build 88)**.

| T3-style Inbox & Open a surface | Mermaid, LaTeX & file-type icons | 2-column model picker |
| --- | --- | --- |
| [![T3-style Inbox sidebar and Open a surface panel](docs/bilder/t3-innboks-flate.png)](docs/bilder/t3-innboks-flate.png) | [![Mermaid flowchart, TypeScript chip, and KaTeX math](docs/bilder/flate-mermaid.png)](docs/bilder/flate-mermaid.png) | [![Two-column model picker with official brand SVGs and effort rail](docs/bilder/modellvelger-t3.png)](docs/bilder/modellvelger-t3.png) |
| **55 official provider brand SVGs** | **Compact 4-icon Permissions popover** | **Commit, review, and PR** |
| [![Providers catalog with official brand icons](docs/bilder/leverandorer-ikoner.png)](docs/bilder/leverandorer-ikoner.png) | [![Compact four-segment Permissions popover and composer](docs/bilder/tillatelser-t3.png)](docs/bilder/tillatelser-t3.png) | [![Diff panel with an inline review comment and the Git commit bar](docs/bilder/en/diff-commit.png)](docs/bilder/en/diff-commit.png) |

*Click a screenshot for full size. All screenshots use temporary demo projects and a local demo model.*

## What's New in 1.6.0

- **Focused Direct API app with 2 modes (`Chat | Code`).** Studio file editing is folded directly into Code, and ACP/CLI orchestration now lives in the companion repo [bejulian1/agentic-code](https://github.com/bejulian1/agentic-code). The built-in Direct API harness is tightened with per-project fallback models, structured tool error recovery, and smart title regeneration.
- **T3-style Inbox sidebar with `Working` and `Settled`.** A calm, flat chronological inbox across projects by default, with collapsible bottom drawers for **Working** (`Arbeider`, live elapsed timer) and **Settled** (`Ferdig`, compact archived rows). Toggle **Group threads by project** and **Move active threads to "Working"** live in **Settings → Appearance → Inbox & tidying** (persisted in SQLite).
- **55 official provider logos + 7 Git host logos.** Hand-drawn placeholder icons are replaced with official MIT/CC0 SVGs from `@lobehub/icons-static-svg` and `simple-icons`, bundled 100% locally offline—covering Anthropic, OpenAI, Google Gemini, OpenRouter, xAI (Grok), Ollama, DeepSeek, Mistral, Kimi, Qwen, Meta, Perplexity, Groq, Together, Fireworks, HuggingFace, Azure, Bedrock, Vertex, Cloudflare, Vercel, GitHub, GitLab, Bitbucket, Codeberg, Gitea, and Gerrit. Supports a 6+disclosure 70-provider catalog and 9 Git hosts.
- **1-to-1 prompt box, 2-column model picker & compact Permissions popover.** Clean bottom composer bar with paperclip, model + effort, inline permission chip, dictation, and circular send button. The model picker pairs a vertical `★` Favorites + provider icon rail with `Alt+1…8` shortcuts and a dedicated Thinking Level column; permissions open in a compact 4-segment icon popover (Ask, Plan, Accept edits, Full access).
- **`Open a surface` panel home & calmer sidebar.** The side panel home is a single centered list with crisp 16 px icons and single-key shortcuts (`S/O/F/D/T/B/C/M/P/A/L`).
- **Mermaid diagrams, live LaTeX math toggle & file-type icons.** Lazy-loaded Mermaid flowcharts/diagrams render directly in theme colors with a `Diagram | Code` switch and strict SVG sanitization; **Settings → Appearance → Render math (LaTeX)** toggles formulas live; Files, Diff, and code blocks show contrast-checked file-type icons across all 34 themes.
- **Usage view (`Cost | Tokens | Limits`).** Segmented Profile/Usage dashboard with KPI strip and per-model breakdown.

## What's New in 1.5.0

- **Two workspaces.** A two-card start screen lets you choose **Direct API** (Code, Chat, and Studio) or the **Agent control plane (ACP & Pi)**, and the workspace switcher at the bottom of the sidebar moves between them at any time. ACP & Pi has its own threads, pane layouts, settings, and a three-column agent and model picker. Existing users stay in Direct API.
- **Three-step agent setup.** Under **Settings → Agents & engines**, Claude Code, Codex, Gemini CLI, OpenCode, and Pi each walk through **Install CLI**, **Sign in / authenticate**, and **Test and activate**. Install into the app's own folder or copy the command, sign in in a terminal inside Settings, and test the agent without starting a conversation. The model picker shows which step an agent is missing.
- **Usage and API-equivalent value.** The **Usage** tab shows tokens, sessions, and messages for external agents today, for 7 or 30 days, or in total, by agent or by model. The API-equivalent value is what the same tokens would cost at standard API prices, with the price list date and how many tokens had a known price. Cost reported by the agent itself is shown separately.
- **Updates in one place.** **Settings → General** checks app releases and the installed ACP and Pi harnesses together and updates up to three harnesses at once. Agents with an active run are skipped, and a turn cannot start while its agent is updating.
- **Turn checkpoints.** Code snapshots the Git tree before and after every turn, including edits made from the shell. **Rewind** in Diff restores the working tree from before the turn, in both workspaces.
- **Diff, inline review, and one-click Git.** Compare a turn, the working tree, or the branch, stacked or side by side. Comment on a line or a Shift-clicked range and send the comments to the agent. Stage, unstage, or discard files, switch or create branches, **Commit** or **Commit and push**, generate a commit message with your model, and **Create PR…** (or a draft) that is linked to the thread.
- **PR watch and review guide.** The app server can watch a linked pull request and notify the thread or start a run when it needs attention. Review guides include a risk assessment, a file-by-file tour, and a checklist, cached by commit.
- **Supercharged `Ctrl+K`.** Fuzzy-search threads across workspaces, open project files with `@`, run and stop project scripts, switch workspace, and repeat your five most recent actions.
- **Worktree handoff.** Move a project thread to a new branch in its own Git worktree from the palette or the thread menu, with or without uncommitted changes. The thread keeps its ID, history, and session, and setup scripts can run in the new worktree.
- **Calmer live turns.** Reading, searching, and listing in a row become one **Explored** line. A status strip shows what the agent is doing with an `m:ss` clock, thinking opens as a short preview and folds away when the answer starts, `src/app.ts:42` in an answer opens Filer at that line, and every queued message has **Send now**, **Move up**, **Edit**, and **Remove**.
- **Model picker and comparison.** A three-column picker (effort and permissions, search and models, favorites and providers). Shift-click 2–4 models to send one message to all of them in parallel, each answering in its own pane. [Screenshot](docs/bilder/en/modellvelger.png)
- **Agent tools.** `request_secret` asks for keys, tokens, or passwords in a masked form and hands them to the run as temporary files; 13 built-in GitHub tools for repositories, PRs, issues, and CI; read-only research and review helpers or helpers in their own Git worktree; a rewritten default harness (17.0) with web search and `web_fetch` for every model in Code; and optional sound notifications.

See the [full changelog](docs/PATCHLOG.md) (Norwegian) for every change, including 1.2.0–1.4.0: prefix permission rules, project settings and scripts, typography, colored model marks, the thread inbox, the terminal drawer, and the Simple (Code focus) workspace.

## Features

- **Welcome and history import.** Set up models and bring local projects and conversations from Claude Code, Codex CLI, Gemini CLI, and Pi. [Norwegian guide](docs/VELKOMST-OG-IMPORT.md)
- **Direct API and ACP & Pi workspaces.** Use the workspace switcher to open the start screen or choose a workspace. The agent control plane runs Claude Code, Codex, Gemini CLI, OpenCode, custom ACP commands, and Pi through registered drivers (JSON-RPC over stdio), with a three-step setup (install CLI, sign in, test and activate) and a Usage tab with tokens and API-equivalent value. Both coding workspaces support Git checkpoint rewind in the Diff panel. [Agent drivers and turn checkpoints](docs/AGENT-DRIVERS.md)
- **[Kode Studio](docs/KODE-STUDIO.md):** Edit project files in tabs alongside the existing Code conversation, terminal, browser and diff. Studio keeps unsaved drafts when switching views and flags conflicting changes on disk.
- **Model questions:** Chat and Code can ask for single or multiple selections and free-text answers using [question cards](docs/USER-QUESTIONS.md).
- **Chat:** Streaming Markdown with code blocks, tables, and math; 8 personalities and 4 style controls ([Chat personalities](docs/CHAT-PERSONALITIES.md)); Chat projects with custom instructions and isolated or shared memories ([Chat projects](docs/CHAT-PROJECTS.md)); HTML and React (JSX/TSX) artifacts rendered in an isolated local sandbox with version history; downloadable documents (`.docx`, `.xlsx`, `.pptx`, Markdown, text, CSV, JSON) and optional sandboxed Python analysis via `bubblewrap` ([Files & Python in Chat](docs/CHAT-FILES.md)); plus `/btw` side questions, `/background` parallel sessions, and `/queue` / `/steer` delivery overrides ([Side questions & background sessions](docs/SIDE-QUESTIONS.md)).
- **Code agent (`Kode`) with tools and approvals:** Works inside a project folder with tools for reading, editing, creating, and deleting files, searching (`ripgrep`), running shell commands, web search/fetch, and browser automation. Includes three permission modes (**Ask**, **Accept edits**, **Full access**), read-only **Plan mode** (`/plan`), turn-level undo, local Git branch and worktree management (`/worktree`, [Git & tools](docs/GIT-AND-TOOLS.md)), bidirectional sub-agent instances with read receipts, and shortcuts `/agents`, `/diff`, `/context`, and `/stop` ([Instances & read receipts](docs/AGENT-COLLABORATION.md)).
- **This machine (`Denne datamaskinen`):** Work in Code without selecting a project—the agent uses your home directory as its workspace with standard approvals, per-rule "Allow always", and turn undo, while sensitive paths under your home directory always prompt and are excluded from search.
- **Private credential prompts:** When Code needs an API key, token, or password, it can open a masked form in the thread. The model receives temporary file paths for the current run. Submitted values stay out of the chat transcript.
- **Side panels:** A shared tab bar for **Files** (with a mini-editor in projects and read-only browsing without a project), **Diff** (turn, working tree, or branch; stacked or side-by-side line diffs with word highlights, whitespace toggle, colour-blind-friendly palette, inline review comments, checkpoints, and the Git commit and PR bar), **Pull requests**, **Agents**, **Linked pull requests**, **Terminal**, **Browser** (configurable search engine, agent access toggle with per-project overrides, link routing, default zoom, and appearance), **Session**, **Team**, and **GitHub**. The Browser supports element annotations and can open the active page in the system browser ([Side panel workspace](docs/SIDEPANEL-WORKSPACE.md)).
- **Terminal drawer.** In Code, press **Ctrl+J** (**⌘J** on Mac) to open a resizable terminal below the composer. Tabs start in the current project or worktree, or in your home directory on This machine. Hiding the drawer keeps its shells running.
- **Review and ship local changes.** In **Diffs**, compare a turn, the Git working tree, or the current branch. Use **+** beside a diff line, or Shift-click a second line for a range, and send your comments to the active agent or add them to the composer. Stage files, write or generate a commit message, commit or commit and push, and open a pull request linked to the thread.
- **Command palette (`Ctrl+K`).** Search threads across both workspaces, open files with `@`, run or stop project scripts, move the current thread to a new Git worktree, and repeat recent actions.
- **GitHub:** Connect with GitHub CLI or a personal access token and browse pull requests and issues across projects—or across your whole account with **Mine on GitHub**—with details, checks, and diffs. The app server can watch PRs, notify the linked thread, or start a run when an idle thread needs attention. PR review guides include a risk assessment, a file-by-file tour, and a checklist, cached by commit. Code can use GitHub tools according to the configured access level, thread permissions, and account permissions. [GitHub guide in Norwegian](docs/GITHUB.md)
- **MCP servers:** Built-in Model Context Protocol client supporting **stdio** and **Streamable HTTP** (`2025-11-25` and earlier), presets for GitHub and Playwright, secrets stored in the system keyring, per-tool approval, and up to 60 MCP tools per turn ([MCP servers](docs/MCP.md)).
- **Hooks:** Run your own shell commands on `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, and `Stop` using a Claude Code-compatible JSON stdin/stdout contract, managed globally in Settings ([Hooks](docs/HOOKS.md)).
- **Commands and skills:** Type `/` for the active mode's commands and skills, `$` for skills only, or `/help` (alias `/commands`) for a searchable guide. Chat and Code share commands such as `/new`, `/sessions`, `/find`, and `/fork`. Code also has `/worktree` and project panel commands. Eight of the 25 built-in skills work in both modes, including `/grill-me` for working through a plan or design one decision at a time. Code-only examples include `/debug`, `/benchmark`, and `/ci-triage`. Add custom skills in a Code project's `.agentic/skills/` or in `~/.config/agentic-desktop/skills/` for Code and ordinary Chat. [Command and skill guide](docs/SLASH-SKILLS.md)
- **Thread inbox:** Choose a flat inbox under **Settings → Appearance** or keep your existing grouping. Snooze a thread to a preset or a custom time, settle it with `/settle`, or enable automatic archiving for inactive threads and linked pull requests that close or merge.
- **Inline charts:** Request a bar or line chart in Chat or Code. Charts render locally and do not require enabling Python or Artifacts.
- **Languages:** Norwegian Bokmål (source) plus 11 complete translations: English, Swedish, Danish, German, Dutch, French, Italian, Spanish, Brazilian Portuguese, Japanese, and Simplified Chinese, switchable live under **Settings → General**. CI rejects a pull request with a missing translation.
- **Providers including local models:** Built-in presets for **OpenRouter**, **abliteration.ai**, **Anthropic**, **OpenAI**, and any **OpenAI-compatible** endpoint (Base URL plus your own model ID)—including local models via **Ollama** and **LM Studio** without an API key—plus the built-in **Demo model** (no network or API key required).
- **Themes & visual mods:** 11 color themes and 6 accent colors in 34 light and dark variants checked against WCAG AA, custom global wallpaper with opacity/blur and three glass styles, and per-conversation declarative visual mods (built-in Aurora, Starry Sky, and Ocean presets, or model-authored pixel-art and color themes with per-conversation consent and WCAG contrast validation) ([Themes & visual mods](docs/UI-MODS.md)).

More feature screenshots are available in the [Norwegian gallery](README.nb.md).

## Install

### AppImage and `.deb` (Linux x86_64)

Download prebuilt packages from [GitHub Releases](https://github.com/bejulian1/agentic-desktop/releases)—no GitHub account needed. Each release includes an **AppImage**, a **`.deb`**, `SHA256SUMS`, the full changelog (`VERSJONSLOGG.md`), and `RELEASEINFO.json` with version, build number, platform, and source commit. Builds are tested on Ubuntu 26.04.

```bash
sha256sum -c SHA256SUMS --ignore-missing   # verify the files you downloaded
chmod +x Agentic-Desktop-*-x86_64.AppImage && ./Agentic-Desktop-*-x86_64.AppImage
# or: sudo apt install ./agentic-desktop_*_amd64.deb
```

### Build and Install from Source

Requirements:
- Linux with GNOME (developed and tested on Ubuntu 26.04 on Wayland)
- **Node.js 26+** and npm
- Native build tools for `node-pty`: `sudo apt install build-essential python3`
- Recommended:
  - `ripgrep` (`rg`) for fast search and `@` file mentions
  - Google Chrome for web search and the browser panel when the Chromium sandbox is disabled
  - `bubblewrap` (`bwrap`) for optional isolated Python analysis in Chat

```bash
git clone https://github.com/bejulian1/agentic-desktop.git
cd agentic-desktop
./install.sh
```

`install.sh` checks prerequisites, runs `npm ci`, builds the frontend, packages the Electron app, and installs it for your user in `~/.local/opt/agentic-desktop` with a desktop entry and icon (no `sudo` required).

- **Update:** `git pull && ./install.sh` (your threads and settings in `~/.local/share/agentic-desktop` and `~/.config/agentic-desktop` are preserved).
- **Uninstall:** `./install.sh --uninstall` (user data is kept).

#### Optional: Chromium Sandbox Profile (Ubuntu 24.04+)

On Ubuntu systems that restrict unprivileged user namespaces, the launcher can fall back to starting Electron without its Chromium sandbox. In that mode the Browser panel uses separately sandboxed Google Chrome instead of an embedded Electron view. For a source install, you can load the bundled AppArmor profile to allow the Electron sandbox:

```bash
sudo install -m 644 ~/.local/opt/agentic-desktop/resources/apparmor/agentic-desktop /etc/apparmor.d/agentic-desktop
sudo apparmor_parser -r /etc/apparmor.d/agentic-desktop
```

## Quick Start

### Try Without an API Key (Demo Model)

The built-in **Demo-modell (uten API)** is selected by default. It does not call a model provider and exercises the real tools, diffs, approvals, and browser panel. Pick an empty folder in **Kode** and try prompts such as:

- `lag en side` — creates `index.html`, runs a command, opens it in the browser panel, and takes a screenshot
- `rediger` — edits `index.html` and shows a diff in Changes
- `godkjenning` — attempts to write `.env.demo` (always prompts for approval)
- `samarbeid` / `team` — demonstrates sub-agent threads and the team task list
- `/plan` then `lag en side` — runs in read-only Plan mode
- `react-artifact` / `html-spill` — creates interactive sandboxed artifacts
- `hjelp` — lists all demo prompts

### Connect a Real Provider or Local Model

1. Open **Innstillinger → Modeller og leverandører** (Settings → Models & Providers).
2. Choose **Koble til leverandør** to search the catalog or set up a custom endpoint. **Finn lokale servere** checks known local endpoints; **Anbefal modell** estimates which models fit your hardware. See the [provider guide](docs/PROVIDERS.md).
3. Enter a key if the provider needs one. The app uses the system keyring when available. Use **Test tilkobling** (Test connection), then select your model in the composer.

## Development

### Requirements

- Linux, **Node.js 26+** (`engines.node: >=26`), npm
- `build-essential` (`g++`, `make`) and `python3`
- Server and UI integration tests require `ripgrep`, working `bubblewrap` user namespaces, and Google Chrome. The Electron test runner also needs `xvfb-run` and `xauth`. See [the contributing guide](CONTRIBUTING.md#running-checks-and-tests) for build and test setup.

### Commands

| Command | Description |
| --- | --- |
| `npm ci` | Install dependencies |
| `npm start` | Build the UI if needed, then start the local server on port `4317` by default |
| `npm run typecheck` | Type-check `server/`, `web/`, and `desktop/` |
| `npm run test:server` | Run server unit and integration tests (`server/test/*.test.ts`) |
| `npm run test:ui` | Run UI end-to-end tests (`web/test/*.test.ts`) |
| `npm run test:desktop` | Run Electron desktop tests (`desktop/test/*.test.ts`) |
| `npm run build` | Build the web frontend and bump the build number in `version.json` |
| `npm run dist` | Package the Electron app to `dist-desktop/` (unpacked, `.deb`, AppImage) |
| `npm run install-local` | After `npm run dist`, install the package to `~/.local/opt/agentic-desktop` |

The server reserves its data directory until shutdown. Follow the [isolated development example](CONTRIBUTING.md#setup-and-run) to run alongside the installed app without sharing its data, configuration, keyring, or port.

### Tech Stack

- **Desktop:** Electron 45
- **Server:** Node.js 26+ running TypeScript directly (`node:sqlite`, `node-pty`, `playwright-core`, `ws`)
- **Frontend:** SolidJS + Vite, CodeMirror 6, xterm.js, React 19 (isolated artifact sandbox)

## Project Layout

```text
server/   Local Node.js server (HTTP/WebSocket API, SQLite store, agent runner, tools, providers, MCP, hooks)
web/      SolidJS + Vite frontend (Chat, Code, side panels, settings, artifact sandbox)
shared/   Shared TypeScript protocol and schema definitions (protocol, MCP, hooks, UI mods)
desktop/  Electron main/preload processes, native browser views, tray icon, AppArmor profile
skills/   Built-in slash-skills (skills/<name>/SKILL.md)
docs/     Architecture specs, feature guides, changelog (PATCHLOG.md), status notes, and screenshots
scripts/  Start, build, packaging (dist), local install, and test runner scripts
```

## Privacy and Security Model

- **Local storage, no telemetry:** Threads, projects, settings, and wallpapers stay on your machine (`~/.local/share/agentic-desktop` and `~/.config/agentic-desktop`). There is no Agentic Desktop account and no telemetry.
- **Network use:** The selected provider receives the prompt and any conversation context, attachments, and tool results needed for its response. Web tools, GitHub, and remote MCP servers make their own requests when used. Wallpapers are not sent to model providers.
- **Keys in the system keyring:** API keys, GitHub tokens, and secret MCP headers/environment variables are stored in the Linux Secret Service (GNOME Keyring via `libsecret`) when available, or in session memory only. Keys are never returned to the frontend UI, excluded from spawned shell/hook/browser environments, and redacted if echoed by an MCP server.
- **Approvals and protected paths:** Agent file modifications, commands, and MCP tool calls follow your chosen permission mode (**Ask**, **Accept edits**, or **Full access**). Protected paths—`.env*`, `.git/hooks`, `.git/config`, the app's own data/config directories, and sensitive home locations (`.ssh`, `.gnupg`, `.aws`, `.kube`, browser profiles, keyrings, shell history, etc.)—always require explicit approval and cannot be permanently auto-approved.
- **Important limitation:** Shell commands run by the coding agent execute as your Linux user. Command-line checks for protected paths are a best-effort text check, **not an OS sandbox**. Review requests carefully in untrusted repositories. Optional Chat Python uses `bubblewrap` without network or home directory access and with system libraries read-only.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and full details.

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions, coding conventions, how to write skills, and the pull request workflow, and follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Credits

**[bejulian1](https://github.com/bejulian1)** is the project owner and maintainer, responsible for product direction, design references, testing, and releases.

The project owner credits the following AI models for development assistance (see [CREDITS.md](CREDITS.md) for version-by-version details):

- **Anthropic Claude Opus 5.5** — used with Claude Code for the initial implementation through v0.11.0, sub-agent implementation, independent code reviews, and UI test maintenance. Coordinated the 1.0.0 and 1.1.0 releases, built PR #4 for 1.2.0 (prefix permissions, same-provider subagents, Base URL and model ID setup, context handoff indicator, pasted-image defaults, automatic `gh` detection), PR #7 and #8 for 1.3.0 (complete Projects settings, Actions, Typography, colored model marks, Mine on GitHub), and PR #9 for 1.3.1 (clickable file/thread links, web-link marks, `$skill` chips), plus a separate read-only `$review` and `$frontend-design` critique of 1.3.0 that led to the 1.3.1 fixes. Also updated this README, the Norwegian README, and CREDITS.md for 1.3.1. For 1.5.0 it built the neutral composer (PR #14) and the three-step agent setup with the Usage tab and API-equivalent value (PR #30), reviewed and hardened the secret prompts, project scripts, driver seam, ACP and Pi drivers, wired PR #25–#29 together, and merged PR #30–#33 with fresh screenshots and documentation.
- **Anthropic Claude Sonnet 5.5** — built PR #6 for 1.2.0: the Ocean, Pink, Forest, Ember, and Iris themes, contrast/width/math controls, the first Projects settings page, monogram and uploaded project icons, expanded favicons, smart link/file chips, inline GitHub detail view, and the floating Thread details panel.
- **Anthropic Claude Fable 5.2** — used with Claude Code from v0.24.1 onward (glass backgrounds, MCP servers, hooks, the v0.26.0 harness, built-in skills, Chat personalities, "This machine" mode without a project, and release packaging). For 1.5.0 it built the stable-scale browser panel (PR #19) and calmer live turns in Code (PR #33: grouped exploration, status strip, self-folding thinking, file jumps into Files, and queue quick actions), and reviewed and polished the inline diff review, PR watches and review guides, harness updates, and the Direct API and ACP & Pi workspace split.
- **OpenAI GPT 6.1 Sol** — used with Codex and sub-agents for ongoing feature development, reviews, and fixes (including v0.11.0–v0.24.0, v0.27.0–v0.29.0, agent communication, and parent chains).
- **OpenAI GPT 6.2 Sol and GPT 6.2 Astra** — used with Codex for the command guide, skills, and conversation and project commands. Codex also implemented inline charts and reviewed and hardened the data-directory lock, reconnect behavior, and system-browser handoff. GPT 6.2 Sol built the 1.1.0 GitHub CLI integration, the welcome screen with project and conversation import, and the terminal drawer in Code. GPT 6.2 Sol also implemented the 1.5.0 model and project pickers, hostname display, and side-panel tools. It also implemented the Git diff views with inline review comments, project scripts, worktree lifecycle hooks, the extensible update checker, persistent PR watches, and cached PR review guides. GPT 6.2 Sol also built the workspace switcher, dedicated ACP and Pi settings, and checkpoint rewind UI. Its work on external driver integration, JSON-RPC and Git checkpoints is documented in [Agent drivers and turn checkpoints](docs/AGENT-DRIVERS.md). Codex also built the agent-loop guards, GitHub tools in Code, Shift-click model comparison, isolated subagents, the unified harness updater, the Pi and ACP drivers, the `Ctrl+K` command palette with worktree handoff and sound notifications (PR #31), and the commit, push, and PR flow in Diff (PR #32).
- **Google Gemini** — contributed the initial data-directory reservation, history-reconnect fix, and system-browser action. **Gemini 4 Neon** finished Kode Studio, built the 1.1.0 diff, browser, notification, and sidebar settings, built the lighter Ocean theme and colored favicons in 1.2.1, rewrote the default Code and Chat harness (17.0) with more reliable web search for 1.5.0, and, working in Google Antigravity, coordinated 1.2.0–1.3.1: merging PRs, translating new text into all 11 locales, fixes and design polish after the 1.3.1 review, testing, release, and packaging.

GPT 6.2 Sol and GPT 6.2 Astra also contributed provider catalog entries, API compatibility, setup, and local model discovery and recommendations.

GPT 6.2 Astra implemented [dictation](docs/diktering.md) and [scheduled tasks](docs/planlagte-oppgaver.md) and removed nonfunctional controls.

Translations for 1.0.0: GPT 6.2 Sol translated English, Swedish, Danish, Japanese, and Simplified Chinese; Claude Fable 5.2 translated German, Dutch, French, Italian, Spanish, and Brazilian Portuguese. Claude Fable 5.2 also made the settings, Git, and GitHub views translatable. Codex converted the composer, agent views, side panels, and shell, tested English rendering and responsive controls, and updated the eleven catalogs for whole-sentence translations.

Codex also contributed the [i18n foundation and contributor guide](docs/I18N.md), inline charts, [model selection for Code helpers](docs/MODELLDELEGERING.md), and [reviewable memory and skill suggestions](docs/MINNEFORSLAG.md).

GPT 6.2 Sol implemented Code's private credential prompts, temporary file delivery, and redaction of command output.

Crediting AI models describes development assistance only and implies no official endorsement or affiliation with Anthropic, OpenAI, or Google.

## License

Agentic Desktop is licensed under the [MIT License](LICENSE).
