# Agent drivers and turn checkpoints

`workspaceKind` selects the Direct API workspace (`api`) or the external coding workspace (`acp`). A legacy or cleared setting selects `api`. Each thread selects an engine independently with `engineId`. Existing threads use `direct`, and a new thread can select a registered external engine through `POST /api/threads`. External engines are available to Kode threads with a usable working directory.

## Implementing a driver

Register an `AgentDriver` with `app.drivers`. The Direct API registration reports capabilities and models. The in-process runner still executes Direct API turns.

An external driver's `startTurn` receives the project or worktree directory, selected model and reasoning, plan and permission modes, prompt and attachments, prior messages, and the last external session ID. Use `onExternalSessionId` as soon as the peer assigns an ID so it can be picked up by a later turn. A fork starts a new external session and gets the copied local history.

- Emit text, thinking, tool, plan and usage updates through `DriverEventSink`. Tool IDs are scoped to the turn. Usage is incremental except for context size. The runner stores the events and broadcasts them to thread subscribers.
- Await the approval, question and secret methods before continuing with an interaction. Approvals returned by the bridge are per call. Secret requests return temporary file paths valid during the turn. Drivers implement the external engine's permission and isolation policy.
- Observe the turn's abort signal and settle `startTurn` once the peer has stopped the turn. Implement `cancel` when the protocol offers an explicit stop command. Implement `steer` and advertise the capability if the peer accepts a prompt during a turn. A rejected steering attempt keeps the message in the queue.
- `discoverAll` shares probes in progress, runs at most four at a time, and caches results for 30 seconds. `activeRunsForDriver` includes the work around the protocol call and remains nonzero until the run finishes. The app closes all registered drivers on shutdown.

`JsonRpcStdioTransport` sends one JSON-RPC object per LF-delimited line. Register inbound handlers before calling `start()`. Pass the app's known credential names and values in `scrub` when setting up the child. Use `close()` to release its pipes and process group.

## HTTP and WebSocket

| Endpoint | Result |
|---|---|
| `GET /api/drivers` | Registered drivers with cached `availability` or `null` |
| `POST /api/drivers/discover` | Fresh availability and a `drivers.changed` broadcast |
| `GET /api/threads/:id/checkpoints` | Pre-turn snapshots, newest first |
| `POST /api/threads/:id/checkpoints/:turnId/rewind` | Paths restored and removed, relative to the selected workspace |

## Checkpoint scope

For a Kode turn in a Git project, the normal ref stores the tree before the turn and its `-after` companion stores the tree when the turn finishes. The runner broadcasts `checkpoint.created` for the pre-turn snapshot. Rewind restores that snapshot while leaving the conversation history in place.

Snapshots include tracked and non-ignored untracked files in the selected workspace, including shell edits. Nested Git worktrees are opaque. Rewind stages raw Git blobs so the original bytes survive even when the repo has line-ending rules or clean/smudge filters. It backs up displaced files on the worktree's filesystem for rollback if a restore step fails. The Git index, branches, HEAD and stash are outside the restore operation. Rewind returns a conflict if the workspace is busy, a nested worktree changed, or an ignored file would be displaced. Checkpoint refs are local to the repository and are pruned with the thread.
