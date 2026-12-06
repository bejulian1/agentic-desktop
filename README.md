# Agentic Desktop

**A calm, local-first Linux desktop app for chatting and coding with language models through your own API keys.**

[![License: MIT](https://img.shields.io/badge/license-MIT-6366f1.svg)](LICENSE)
![Platform: Linux / Ubuntu](https://img.shields.io/badge/platform-Linux%20%C2%B7%20Ubuntu-e95420.svg)
![Electron 45 + Node.js 26](https://img.shields.io/badge/Electron%2045-Node.js%2026-47848f.svg)
[![Release v1.6.2](https://img.shields.io/badge/release-v1.6.2-0ea5e9.svg)](https://github.com/bejulian1/agentic-desktop/releases/latest)

[Norsk (README.nb.md)](README.nb.md) · [Download](https://github.com/bejulian1/agentic-desktop/releases/latest) · [Changelog](CHANGELOG.md) · [Credits](CREDITS.md)

Agentic Desktop is a **Direct API** app: it talks to Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, Ollama and any OpenAI-compatible endpoint with keys you bring, or to a model server on your own machine. Everything happens in two workspaces:

- **Chat & Kode** — one inbox for conversations and coding threads. Chat answers with rich Markdown, Mermaid diagrams, LaTeX, charts and sandboxed artifacts. Kode hands a project folder to the built-in coding agent, which reads and edits files, runs commands, reviews diffs and tests web apps in an embedded browser.
- **Studio** — a VS Code-like file tree and editor tabs with the coding agent side by side, plus Terminal, Preview and Changes one click away.

Threads, projects and settings stay on your machine in SQLite. There is no Agentic Desktop account and no telemetry, and a built-in demo model lets you try the interface and tools without a key.

> **Looking for CLI and ACP agents?** Claude Code, Codex, Gemini CLI, OpenCode, Cursor, Copilot and others run in the companion open-source app **[Agentic Code](https://github.com/bejulian1/agentic-code)**. Agentic Desktop stays focused on direct API access.

> The interface is in Norwegian Bokmål, with eleven complete translations under *Innstillinger → Generelt → Språk*. The screenshots show the Norwegian UI.

![Agentic Desktop in dark mode: the Chat & Kode | Studio switch at the top left, one inbox with Kode and Chat threads, the Arbeider and Ferdig docks, a Kode thread answering with file chips, a Mermaid diagram, LaTeX and linked sources, the floating composer with Claude Opus 5.5, and the Åpne en flate panel on the right](docs/bilder/hero-chat-kode-dark.png)

## Highlights

### Chat & Kode with one inbox

- **One switch, two workspaces.** `Chat & Kode | Studio` sits at the top left and stays in place whether a start page, a project or a thread is open.
- **One inbox across modes.** Chat and Kode threads share a single list, newest first, with project, branch and the model's mark on each row. Running threads move to the **Arbeider** dock with a live timer; settled threads collect under **Ferdig**. Prefer folders? *Group threads by project* keeps every Kode project and Chat thread reachable.
- **Åpne en flate.** The side panel opens on a calm launcher with one key per surface: Session, Overview, Files, Diff, Terminal, Browser, Side chat, Team, Pull requests, Agents and Linked PRs.

### Studio — files and agent side by side

![Studio in dark mode: the nordlys-web project toolbar with Terminal, Forhåndsvisning, Endringer and Agent, a file tree with colored file-type icons, two open tabs with syntax-highlighted TypeScript, and the coding agent's answer on the right](docs/bilder/studio-dark.png)

- **A real editor next to the conversation.** Browse the project tree, open files in tabs with syntax colors and line numbers, and keep the coding agent beside them. Drafts survive switching workspaces, and changes on disk are flagged before they overwrite your edits.
- **Project toolbar.** *Terminal*, *Forhåndsvisning* (preview), *Endringer* (changes) and *Agent* open in place, and the project name is always visible. Studio opens from Chat & Kode, the menu bar or the command palette. [Studio guide](docs/KODE-STUDIO.md)

![Studio in light mode with ThemeToggle.tsx open next to the coding agent](docs/bilder/studio-light.png)

### Two-column model picker and 55 official brand marks

![Two-column model picker: a rail with ★ favorites and official provider marks plus an AB badge for abliteration.ai, a search field with a blue focus line, Alt+1 to Alt+4 shortcuts, and the Tenkeinnsats column on the right](docs/bilder/modellvelger-t3.png)

- **Rail, list, effort.** `★` favorites and one icon per provider on the left, search and models in the middle, *Tenkeinnsats* (reasoning effort) on the right. `Alt+1…8` picks a favorite while you search. The rail scrolls vertically only.
- **Marks you recognize.** 55 official provider logos and 7 Git host logos from `@lobehub/icons-static-svg` (MIT) and `simple-icons` (CC0), bundled offline. Models behind a gateway show their family's mark (`kimi-k2`, `deepseek-r1`). A custom provider gets one stable colored monogram — `abliteration.ai` is **AB** — in the rail, the composer chip, the sidebar, the top bar, hover cards, thread details, the profile page and project settings.

### Compact permissions and rich answers

![The compact Tillatelser popover above the composer in a Kode thread, with four icons for asking, planning, accepting edits and full access](docs/bilder/tillatelser-t3.png)

- **Four modes, one popover.** *Be om godkjenning* (ask), *Planmodus* (plan), *Godkjenn for meg* (accept edits) and *Full tilgang* (full access) as a compact icon row above the composer, with a one-line explanation. Protected paths such as `.env*`, `.git/hooks` and `~/.ssh` always ask.
- **Answers that read well.** Streaming Markdown with tables, KaTeX maths (toggle under *Utseende → Vis matematikk*), ` ```mermaid ` diagrams with a `Diagram | Kode` switch and strict SVG sanitizing, file chips with type icons that open in Files, and links with their site's mark.

### Providers and nine Git hosts

![Innstillinger → Modeller og leverandører in light mode: the six primary providers Anthropic, OpenAI, Google Gemini, OpenRouter, xAI and Ollama with their official marks, the connected abliteration.ai with its AB badge, and Flere leverandører (62) below](docs/bilder/leverandorer-ikoner.png)

- **Six first, 69 in total.** Anthropic, OpenAI, Google Gemini, OpenRouter, xAI and Ollama lead the catalog; the rest sit behind *Flere leverandører*, and search finds any of them at once. *Egendefinert oppsett* takes any OpenAI-compatible Base URL and model ID. *Finn lokale servere* checks Ollama, LM Studio, llama.cpp and vLLM on this machine. [Provider guide](docs/PROVIDERS.md)
- **Git where your code lives.** GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps and Gitea/Forgejo, plus GitHub Enterprise, GitLab Self-Managed and Gerrit. Review diffs by turn, working tree or branch, comment on lines, commit, push and open a pull request linked to the thread. [Git and tools](docs/GIT-AND-TOOLS.md) · [GitHub](docs/GITHUB.md)

### Also in the box

- **Coding agent tools:** files, `ripgrep` search, shell, web search and fetch, browser automation, plan mode (`/plan`), turn undo, Git checkpoints with rewind, worktrees (`/worktree`), helper threads and private credential prompts (`request_secret`).
- **Chat extras:** eight personalities, Chat projects with memories, HTML and React artifacts in an isolated sandbox, downloadable `.docx`, `.xlsx`, `.pptx`, CSV and JSON files, optional sandboxed Python, `/btw` side questions and background sessions.
- **Extensible:** [MCP servers](docs/MCP.md) (stdio and Streamable HTTP), Claude Code-compatible [hooks](docs/HOOKS.md), 25 built-in [skills](docs/SLASH-SKILLS.md) plus your own, and a `Ctrl+K` command palette.
- **Yours to style:** 11 color themes and 6 accents in 34 light and dark variants checked against WCAG AA, wallpapers with glass styles, and per-thread [visual mods](docs/UI-MODS.md).

See the [full changelog](docs/PATCHLOG.md) (Norwegian) for every version.

## Install

### AppImage or `.deb` (Linux x86_64)

Download from [GitHub Releases](https://github.com/bejulian1/agentic-desktop/releases/latest); no GitHub account needed. Each release has an AppImage, a `.deb`, `SHA256SUMS`, the full changelog (`VERSJONSLOGG.md`) and `RELEASEINFO.json` with version, build, platform and source commit. Builds are tested on Ubuntu 26.04.

```bash
sha256sum -c SHA256SUMS --ignore-missing   # verify what you downloaded
chmod +x Agentic-Desktop-*-x86_64.AppImage && ./Agentic-Desktop-*-x86_64.AppImage
# or: sudo apt install ./agentic-desktop_*_amd64.deb
```

### Build from source

You need Linux with GNOME (developed on Ubuntu 26.04, Wayland), **Node.js 26+** with npm, and `build-essential` and `python3` for `node-pty`. `ripgrep`, Google Chrome and `bubblewrap` are recommended.

```bash
git clone https://github.com/bejulian1/agentic-desktop.git
cd agentic-desktop
./install.sh
```

`install.sh` checks the prerequisites, runs `npm ci`, builds the UI, packages Electron and installs the app for your user in `~/.local/opt/agentic-desktop` with a desktop entry; no `sudo`. Update with `git pull && ./install.sh`; remove with `./install.sh --uninstall` (your data in `~/.local/share/agentic-desktop` and `~/.config/agentic-desktop` is kept).

<details>
<summary>Optional: Chromium sandbox profile (Ubuntu 24.04+)</summary>

On systems that restrict unprivileged user namespaces, the launcher can start Electron without its Chromium sandbox, and the Browser panel then uses a separately sandboxed Google Chrome. To keep the sandbox in the app, load the bundled AppArmor profile once:

```bash
sudo install -m 644 ~/.local/opt/agentic-desktop/resources/apparmor/agentic-desktop /etc/apparmor.d/agentic-desktop
sudo apparmor_parser -r /etc/apparmor.d/agentic-desktop
```
</details>

## Quick start

**Without a key.** The built-in *Demo-modell (uten API)* is selected by default. It makes no network calls but drives the real tools, diffs and approvals. Open an empty folder in Kode and try `lag en side` (build a page and open it in the browser panel), `rediger` (edit it and show the diff), `godkjenning` (an approval prompt), `/plan` or `hjelp` for the full list.

**With a provider.** Open *Innstillinger → Modeller og leverandører*, pick a provider or *Egendefinert oppsett*, paste a key (stored in the GNOME keyring when available), press *Test tilkobling* and choose the model in the composer. Local Ollama and LM Studio models need no key.

## Development

| Command | What it does |
| --- | --- |
| `npm ci` | Install dependencies |
| `npm start` | Build the UI if needed and serve the app on `http://127.0.0.1:4317` |
| `npm run typecheck` | Type-check `server/`, `web/` and `desktop/` |
| `npm run test:server` | Server unit and integration tests |
| `npm run test:ui` | UI end-to-end tests in headless Chrome |
| `npm run test:desktop` | Packaged Electron tests |
| `npm run build` | Build the web UI and bump the build number in `version.json` |
| `npm run dist` | Package to `dist-desktop/` (unpacked, `.deb`, AppImage) |

The server locks its data folder while it runs; follow the [isolated setup](CONTRIBUTING.md#setup-and-run) to work next to an installed copy. Tests need `ripgrep`, working `bubblewrap` user namespaces and Google Chrome; see [running checks](CONTRIBUTING.md#running-checks-and-tests).

```text
server/   Local Node.js server: HTTP/WebSocket API, SQLite store, agent runner, tools, providers, MCP, hooks
web/      SolidJS + Vite UI: Chat & Kode, Studio, side panels, settings, artifact sandbox
shared/   Protocol and schema types shared by server and UI
desktop/  Electron main and preload, native browser views, tray icon, AppArmor profile
skills/   Built-in skills (skills/<name>/SKILL.md)
docs/     Feature guides, specs, changelog (PATCHLOG.md), status and screenshots
scripts/  Start, build, packaging, local install and test runners
```

**Stack:** Electron 45 · Node.js 26 running TypeScript directly (`node:sqlite`, `node-pty`, `playwright-core`, `ws`) · SolidJS + Vite, CodeMirror 6, xterm.js · React 19 inside the isolated artifact sandbox.

## Privacy and security

- **Local by default.** Threads, projects, settings and wallpapers stay in `~/.local/share/agentic-desktop` and `~/.config/agentic-desktop`. No account, no telemetry.
- **What leaves your machine.** The provider you pick receives the prompt and the context, attachments and tool results it needs. Web tools, GitHub and remote MCP servers make their own requests when used.
- **Keys in the keyring.** API keys, GitHub tokens and secret MCP values go to the Linux Secret Service when available, otherwise to session memory. They are never sent to the UI, are kept out of spawned shells, hooks and browsers, and are redacted if a server echoes them.
- **Approvals.** File edits, commands and MCP calls follow your permission mode. Protected paths (`.env*`, `.git/hooks`, `.git/config`, the app's own folders, `.ssh`, `.gnupg`, `.aws`, browser profiles, keyrings, shell history and more) always ask and cannot be auto-approved.
- **Limits.** The coding agent's shell commands run as your user; the protected-path check on command lines is best effort, **not an OS sandbox**. Review requests carefully in untrusted repositories. Optional Chat Python runs in `bubblewrap` without network or home access.

See [SECURITY.md](SECURITY.md) for reporting a vulnerability.

## Status

Agentic Desktop is developed and tested on Ubuntu 26.04 with GNOME on Wayland. The current release is **v1.6.1 (build 89)**; see [docs/STATUS.md](docs/STATUS.md) for what works and known gaps.

The screenshots use a temporary data folder, a sample project called `nordlys-web` and a local stand-in for the model APIs, so the names, threads and answers in them are made up.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, conventions, skills and the pull request flow, and follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Credits

**[bejulian1](https://github.com/bejulian1)** owns and maintains the project: product direction, design references, testing and releases. The owner credits these AI models for development assistance; [CREDITS.md](CREDITS.md) has the version-by-version detail.

- **Anthropic Claude Opus 5.5** (Claude Code) — the initial implementation through v0.11.0; coordination of 1.0.0, 1.1.0 and the 1.5.0 merge; PR #4, #7, #8, #9, #14 and #30. In 1.6.0 the T3 Inbox, official brand SVGs, the 1-to-1 composer with the Permissions popover, *Åpne en flate*, Mermaid, the LaTeX toggle and file-type icons. In 1.6.1 an independent live QA review and the fixes for its findings, the catalog monogram fix, this README and the 2× screenshots.
- **Anthropic Claude Fable 5.2** (Claude Code) — glass backgrounds, MCP servers, hooks, the v0.26.0 harness, built-in skills, Chat personalities, *This machine* mode, PR #19 and #33, reviews of PR #22, #25, #26 and #29, translations, and a blind design review and visual QA.
- **Anthropic Claude Sonnet 5.5** — PR #6 for 1.2.0: five themes, contrast and width controls, the first Projects settings page, project icons, smart link and file chips, the inline GitHub view and Thread details.
- **OpenAI GPT 6.2 Astra** (Codex) — in 1.6.1 the unified `Chat & Kode | Studio` workspaces with the fixed switch, the unified inbox, the sidebar type scale, the model rail and the custom-provider monograms. The thread overview, split-pane controls, and labelled prompt commands are also Codex contributions. Astra also implemented provider credential isolation, private history replay checks, and thread event recovery. Earlier: language support and the i18n foundation, dictation, scheduled tasks, the provider catalog UI and conversation and project commands.
- **OpenAI GPT 6.2 Sol** (Codex) — in 1.6.0 the ACP removal, the two modes, the settings API, fallback models, the 6 + expandable provider catalog and 9 Git hosts. Earlier: the GitHub CLI integration, welcome and import, the terminal drawer, project scripts, Diff with inline review, PR watches and review guides, the driver seam and checkpoints, `request_secret`, and translations.
- **OpenAI GPT 6.1 Sol** (Codex) — feature development, reviews and fixes from v0.11.0 to v0.29.0, including agent communication and parent chains.
- **Google Gemini 4 Neon** — coordinated 1.2.0–1.3.1 and 1.6.0 in Google Antigravity and orchestrated 1.6.1 (integration and release verification); finished Kode Studio, built the 1.1.0 diff, browser, notification and sidebar settings, the brighter Ocean theme and colored favicons, and the 17.0 harness with web search. **Google Gemini** also wrote the first data-folder lock, reconnect fix and system-browser action.

Claude Fable 5.2 independently reviewed the credential isolation and thread recovery changes. GPT 6.2 Sol implemented the review fixes and added regression tests.

Crediting AI models describes development assistance only and implies no endorsement by or affiliation with Anthropic, OpenAI or Google. Provider and Git host marks belong to their owners.

## License

[MIT](LICENSE).
