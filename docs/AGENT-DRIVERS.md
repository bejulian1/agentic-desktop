# Agent drivers and turn checkpoints

`workspaceKind` selects the Direct API workspace (`api`) or the external coding workspace (`acp`). A legacy or cleared setting selects `api`. Each thread selects an engine independently with `engineId`. Existing threads use `direct`, and a new thread can select a registered external engine through `POST /api/threads`. External engines are available to Kode threads with a usable working directory.

## Using the workspaces

Use the workspace button in the sidebar footer to open the start screen or switch workspaces. Direct API contains Code, Chat, and Studio. ACP & Pi opens the coding control plane with its own thread list and pane layouts. Projects and worktrees are shared.

In ACP & Pi, open **Settings → Agents & engines** and choose **Discover agents**. Choose **Set up** on a built-in agent (Claude Code, Codex, Gemini CLI, OpenCode, Pi) to go through its three steps, or add a custom ACP command and its arguments. Select a project, agent, and optional model to start a thread. A thread keeps the engine it was created with.

### Setup steps

1. **Install CLI** shows each required binary, its version and whether it comes from the app's managed install or `PATH`. **Install in Agentic Desktop** runs the fixed npm plan into the app's own prefix for that harness (`~/.local/share/agentic-desktop/harnesses/<adapter>`), the same prefix the updater uses. **Open in terminal** runs the copyable `npm install -g …` command instead.
2. **Sign in / authenticate** reads the login state without changing it: `claude auth status`, `codex login status`, `opencode auth list`, Gemini's `~/.gemini` settings (the OAuth token is never read), or Pi's offline model listing. **Sign in in terminal** runs the CLI's own login (`claude auth login`, `codex login`, `gemini`, `opencode auth login`, `pi`) in a private terminal inside Settings. That terminal belongs to no project and is not visible to project terminals, the server list or other observers.
3. **Test and activate** starts the agent in a neutral temporary folder with no MCP servers, sends `initialize` and, where it cannot open a login, `session/new`, and reads the models it offers. It never sends a prompt or calls `authenticate`. Gemini is only initialized; its models come from `gemini models list`. Pi lists its models offline and through RPC `get_available_models` without a saved session. A passing test activates the agent.

Each check is a fixed argv with closed stdin and a timeout that kills its process group. The model picker lists agents that are not set up with the step they need, and choosing one opens its setup at that step. The server refuses a turn on a built-in agent whose CLI is missing or that needs a login (409 with `nextStep`), and leaves queued messages in the queue until setup passes. An agent that was enabled before these steps existed stays ready until a test fails. After «Update» replaces a harness, its idle sessions are closed so the next turn runs the new files.

### Usage

**Settings → Usage** in ACP & Pi counts tokens, sessions and messages of the external agents for today, 7 days, 30 days or all time, by agent or by model. Drivers report each step's split (uncached input, output including reasoning, cache read and write, model, and any cost the agent reported) with `onUsage(usage, delta)`. Older usage events without a split count as the difference to the previous event, with the model and cache write unknown. Events a fork copied from its source count only once.

The API-equivalent value prices the tokens at the providers' standard text API rates from `server/src/pricing.ts`, whose version is shown. It is a comparison value, not a bill: external agents often run on a subscription. Tokens without a known rate are left out of the value, and the page shows the share that has a price. A cost the agent reported itself (a CLI estimate or a provider amount) is shown apart; a reported `0` is kept apart from no report.

In a Git project, open **Changes → Checkpoints** and choose **Rewind** on a pre-turn snapshot. The confirmation describes what can be overwritten or removed. Rewind is available when the thread is idle and keeps the conversation history and Git index.

## Implementing a driver

Register an `AgentDriver` with `app.drivers`. The Direct API registration reports capabilities and models. The in-process runner still executes Direct API turns.

An external driver's `startTurn` receives the project or worktree directory, selected model and reasoning, plan and permission modes, prompt and attachments, prior messages, and the last external session ID. Use `onExternalSessionId` as soon as the peer assigns an ID so it can be picked up by a later turn. A fork starts a new external session and gets the copied local history.

- Emit text, thinking, tool, plan and usage updates through `DriverEventSink`. Tool IDs are scoped to the turn. Usage is incremental except for context size. The runner stores the events and broadcasts them to thread subscribers.
- Await the approval, question and secret methods before continuing with an interaction. Approvals returned by the bridge are per call. Secret requests return temporary file paths valid during the turn. Drivers implement the external engine's permission and isolation policy.
- Observe the turn's abort signal and settle `startTurn` once the peer has stopped the turn. Implement `cancel` when the protocol offers an explicit stop command. Implement `steer` and advertise the capability if the peer accepts a prompt during a turn. A rejected steering attempt keeps the message in the queue.
- `discoverAll` shares probes in progress, runs at most four at a time, and caches results for 30 seconds. `activeRunsForDriver` includes the work around the protocol call and remains nonzero until the run finishes. The app closes all registered drivers on shutdown.

`JsonRpcStdioTransport` sends one JSON-RPC object per LF-delimited line. Register inbound handlers before calling `start()`. Inbound requests without a handler get `-32601`. A handler that throws a `JsonRpcError` sends that error, and any other failure is sent as `-32603` without its message. Pass the app's known credential names and values in `scrub` when setting up the child. Use `close()` to release its pipes and process group. Pending requests are rejected when the child exits or the transport closes, and `signal` is aborted with the reason.

For a peer that sends newline-delimited JSON without JSON-RPC 2.0, such as an RPC mode with its own command and event shapes, use `JsonLinesStdio`. It gives the same framing, environment scrubbing, stderr tail and process-group shutdown, and passes each parsed line to `onMessage`.

Startup discovery runs in the background and broadcasts `drivers.changed` when it finishes, so a slow probe never delays the app.

## HTTP and WebSocket

| Endpoint | Result |
|---|---|
| `GET /api/drivers` | Registered drivers with cached `availability` or `null` |
| `POST /api/drivers/discover` | Fresh availability and a `drivers.changed` broadcast |
| `POST /api/drivers/:id/probe` | Runs setup stage `cli`, `auth` or `ready` (and the stages before it), returns the listing with `setup` |
| `POST /api/drivers/:id/install` | Managed install of a built-in agent's CLI; returns `{ ok, logs, error?, driver }` |
| `POST /api/drivers/:id/setup-terminal` | `{ action: "login" \| "install" }` opens the fixed command in a private terminal; returns `{ terminalId, projectId }` |
| `POST /api/drivers/:id/activate` | Uses or runs a passing step 3 test and enables the agent; 409 with `nextStep` otherwise |
| `GET /api/drivers/usage?range=today\|7d\|30d\|all` | Usage of external agents: `summary`, `byDriver`, `byModel` and `pricingVersion` |
| `GET /api/threads/:id/checkpoints` | Pre-turn snapshots, newest first |
| `POST /api/threads/:id/checkpoints/:turnId/rewind` | Paths restored and removed, relative to the selected workspace |

## Checkpoint scope

For a Kode turn in a Git project, the normal ref stores the tree before the turn and its `-after` companion stores the tree when the turn finishes. The runner broadcasts `checkpoint.created` for the pre-turn snapshot. Rewind restores that snapshot while leaving the conversation history in place.

Snapshots include tracked and non-ignored untracked files in the selected workspace, including shell edits. Nested Git worktrees are opaque. Rewind stages raw Git blobs so the original bytes survive even when the repo has line-ending rules or clean/smudge filters. It backs up displaced files on the worktree's filesystem for rollback if a restore step fails. The Git index, branches, HEAD and stash are outside the restore operation. Rewind returns a conflict if the workspace is busy, a nested worktree changed, or an ignored file would be displaced. Checkpoint refs are local to the repository and are pruned with the thread.
