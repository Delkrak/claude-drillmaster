# Round 42: a panel that says how many agents need you

Legend: 🟥 not built, already in a version of the plan Owner has seen; 🟧 not built, new or changed
since the version Owner last saw; 🟩 built.

## Context

Owner runs several agents at once and does not trust the session states that Claude shows. So an
agent can stand still without Owner knowing. Drillmaster gets its own view of each session, from the
events its hooks hear, and a mod shows it: "2 agents need you", with a panel that says who and why.

Repository: Delkrak/claude-drillmaster, main is 0.37.0. Release: 0.38.0.
That repository is not a Drillmaster project itself (it has no `.drillmaster`), so the panel shows
agents in the projects that use Drillmaster, not in the sessions that build it.

## What Owner decided

- The state comes from Drillmaster, never from Claude's session state. A mod may show it.
- An agent that ended its turn never counts by itself. No guessing from question marks. Wait and see.
- Only this project: each project shows its own agents.
- Only work items with an active session. A session without a work item is left out, and so is a work
  item without a session.
- A row above the prompt, hidden when nobody needs you, and a panel with the list.

## How it works

    Claude Code event -> Drillmaster's hook -> the project's server -> the mod, which subscribes

The first row that fits gives the state:

| The server knows | State | Counted |
| --- | --- | --- |
| a question, plan approval or permission prompt is open, in the agent or a subagent | needs you | yes |
| the turn ended, and an Owner gate or skip of its work item waits for you | needs you: decision | yes |
| the turn ended, and background work still runs | waits for background work | no |
| the turn ended, was interrupted, or failed | ended its turn | no |
| working, but nothing heard for 10 minutes | unknown | no |
| anything else | working | no |

The mod holds one connection open, and the server pushes the list when it changes. A session leaves the
list when it ends, or when its connection closes (a crash).

## Step 0: the trial (done on 2027-01-02, in the desktop app, Claude Code 2.1.358)

A throwaway mod with a row, a panel, a stream from a local test server, and a recorder on 15 hook
events. It is removed again. The payloads are fixtures in `server/test/hooks/fixtures/`.

- 🟩 **0.1** Passed. The row is drawn in the desktop app and redraws, idle or working. `$.http.stream`
  delivers each piece at once, and `$.process.run` works. Owner left a question open for almost two
  hours: every piece came and was drawn. Two permission prompts were open for about 30 seconds each, with
  the same result; Owner did not want to wait the 2 minutes. Owner's other plugins were on. At 10 minutes
  the stream is cut by its own limit, and that comes as a failure, not as an end.
- 🟩 **0.2** Passed. `PermissionRequest` reaches a command hook, without `tool_use_id`, right after the
  `PreToolUse` of its call. In auto mode it fires only when a person is asked: no ordinary call sent it.
  It fires for AskUserQuestion too, and in a subagent with `agent_id`. The dialog stays as it is.
  ExitPlanMode was not tried; it is heard by its `PreToolUse` in any case.
- 🟩 **0.3** A no with a comment, and a refusal by another hook, send only `PostToolBatch`. A no without a
  comment sends only `Interrupt` (reason `permission_denied`). `PermissionDenied` did not fire for any.
- 🟩 **0.4** `Interrupt` fires (tried with a no that stopped the turn; the Stop button itself was not
  pressed). `StopFailure` fires when the model's API fails (tried without the desktop app). The ids in
  `Stop`'s `background_tasks` are the `agent_id` of the subagents.
- 🟩 **0.5** The app keeps the process of an idle session: two sessions that did nothing for 1 and for more
  than 1.5 hours were still alive. So `SessionEnd` does not come because a session is idle. What the app
  does after many hours is not known; a session it ends leaves the list, and comes back when it is opened.
- 🟩 **0.6** An installed plugin's `hooks.json` can hold `modules` beside `hooks`, and both run. By version:
  2.1.252 and older refuse the whole file, so Drillmaster would lose all its hooks there. From 2.1.257
  the command hooks work, and an unknown event name is skipped. From 2.1.286 the module runs too. From
  2.1.335 `Interrupt` is known. The README names 2.1.335 as the oldest version for the panel, and
  2.1.257 as the oldest for the plugin.

## Step 1: the server works out the state

- 🟩 **1.1** New pure module `server/src/core/presence.ts`: `(presence, hookEvent, payload, at)` gives
  the next presence. For each session: the main turn's state and since when, last heard, and the open
  calls, each with its `tool_use_id`, `agent_id`, tool, input's hash, and what it waits for.
- 🟩 **1.2** Only events without `agent_id` change the main turn's state. `UserPromptSubmit` and
  `PreToolUse` make it working; `Stop`, `StopFailure`, `Interrupt` and `SessionStart` make it ended. The
  events after a call never make it working: one can come late, after the turn ended. A `SessionStart`
  with source `compact` comes in the middle of a turn, and changes only when the session was last
  heard. An open question or permission of any agent counts, whatever the main turn does.
- 🟩 **1.3** A question is open from `PreToolUse` of AskUserQuestion or ExitPlanMode until that call ends.
  The `PermissionRequest` that comes with it does not change why it waits.
- 🟩 **1.4** `PermissionRequest` has no `tool_use_id`. It is matched to an open call with the same agent,
  tool and input that has not run yet (1.7). Have all of those run, it is ignored: its `ran` overtook
  it. Only when no open call has that input is it the latest open call of that agent and tool that has
  not run. With no such call it is ignored: the call ended already. Another call that ends meanwhile
  does not close it.
- 🟩 **1.5** What closes calls:
  - A prompt and `Stop` close the main agent's calls.
  - `Interrupt` and `StopFailure` close those, and the calls of each subagent that ran in the
    foreground: an Agent call of the main agent that was open when the subagent was first heard is
    still open. Claude Code moves a foreground agent to the background when nobody answers its prompt,
    and that ends the Agent call. A known limit: with a foreground and a background Agent call side by
    side this can be wrong.
  - A subagent's calls close on their own events, on `SubagentStop`, or when a `Stop` no longer lists
    that subagent (0.4: the ids match). A known limit: a no without a comment to a background subagent
    sends nothing at all, so it counts until the main agent's next `Stop`, which follows once that agent
    has heard of it (tried in real Claude Code).
  - `SessionStart`, except `compact`, and `SessionEnd` close all calls and clear the background work: a
    session that crashed with a question open, and is resumed, does not ask it any more.
- 🟩 **1.6** A call that is refused, by a person or by a hook, sends neither `PostToolUse` nor
  `PostToolUseFailure` (0.3). Only `PostToolBatch` names it, once every call of the same batch is done.
  So `PostToolBatch` is heard too, and closes each call it lists. The hook script sends only the ids of
  the calls, never their inputs or results, and of a `PermissionRequest` the input's hash. A known limit: a refused call counts until the calls that
  ran beside it are done.
- 🟩 **1.7** A call that Owner allowed no longer waits, but no hook says so: an allowed command of 8
  minutes would count for 8 minutes. The mod API has the event `tool.run`, which comes when a call is
  allowed and about to run, and never for a refusal. Tried in real Claude Code: it came 6 ms after the
  yes. So the mod tells the server the call's id: `POST /api/projects/<key>/agents/ran`, with the
  session and the `tool_use_id`. That ends the wait, not the call, and a `PermissionRequest` that comes
  after it is ignored (1.4). The mod does not wait for the answer, and a failure is swallowed: no tool
  call is ever held up by Drillmaster. It is heard for Bash, PowerShell and MCP tools, which can run long: hooking it
  turns off a few comforts of a tool, such as a web fetch's move to the background. Without the mod,
  an allowed call counts until it ends.
- 🟩 **1.8** `hooks/hooks.json` gets `PermissionRequest`, `PostToolBatch`, `StopFailure` and `Interrupt`, in
  a list of their own beside `HOOK_EVENTS` (`core/hooks.ts`). In `hook()` (`server/src/app.ts`) they
  change presence and return, before the project lock and `handleHook`: no work trace, no event, no wait.
- 🟩 **1.9** The eight events of today change presence too, at the start of `hook()`, before its first
  `await`, so events count in the order they came. A failure in presence never changes the hook's answer.
- 🟩 **1.10** Events kept while no server ran (`waiting-hooks`) are applied first: presence reads the files
  itself, oldest first and with their own time, before a live event or a push to the mod, and
  `storeWaitingHooks` gives it each file before it removes it, as a tool call can be a new server's
  first visitor. It remembers the names it has applied, in `presence.json` too, for as long as the files
  are there, so each counts once.
- 🟩 **1.11** The four new events that find no server are kept too, in a folder of their own,
  `waiting-presence`, which only presence reads, together with the others in the order of time, and
  clears once they are saved. So a prompt that is raised or refused during an upgrade counts right
  after it. They are kept when the project is pinned to this plugin's version or a newer one, or
  to none: an older one would never read them.
- 🟩 **1.12** Presence is saved in `<home>/projects/<key>/presence.json` with a format number, whole or not
  at all, with the retry for Windows that `server/src/adapters/stores.ts` has. Only the server that
  holds the claim writes it, at most once a second. A new server reads it after it has won the claim;
  what it hears before that waits in order, and is applied after the file and the kept events. A server
  that stops saves right before it gives the claim up (`holdsClaim = false` in `daemon/main.ts`), and
  once more after its last request is answered (`server.close()`), then only if `daemon.json` still
  names it. The file holds no question text or tool input,
  and is never published.

## Step 2: the server answers the mod

- 🟩 **2.1** `GET /api/projects/<key>/agents/stream?session=<id>` in `server/src/daemon/http.ts`:
  server-sent events, built like the viewer's `openStream`, with its heartbeat and its end when the
  server stops. One that opens while the server stops ends at once. It sends the list at once, and again
  when it changes:
  `{format: 1, need_you, agents: [{session_id, key, title, step, state, why, since, last_heard}]}`.
  `why` is "asks a question", "wants permission for Bash", "waits at an Owner gate" and the like.
- 🟩 **2.2** Only sessions that hold an open work item (`heldItemOf`, `core/state.ts`). Decisions come from
  the Owner gate and skip questions in `pendingOwnerQuestions` (`core/questions.ts`). A staged
  workflow change belongs to no work item and is not shown.
- 🟩 **2.3** A session with at least one open connection is alive; connections are counted, as a new one can
  open before the old one closes. When the last one closes and none comes back within 10 seconds, the
  session is left out until it connects again. An event heard more than 2 seconds after the close, or
  after the server's start, says that it runs on without the mod, and it is not left out. A session without the mod is left out 12 hours after it was last heard.
  That a session has connected is saved, and after a server's start it gets 60 seconds to come back, so
  a crashed session does not return. `SessionStart`, except `compact`, and `SessionEnd` clear it, and it is
  set again at once while a connection is open. A connection of a session
  that presence does not know makes no session, but it is remembered, and counts once the session is
  heard.
- 🟩 **2.4** The list is made again when presence changes, when an event is stored (`onStored`), when a
  connection opens or closes, and every 30 seconds for "unknown". It is sent only when it differs,
  `last_heard` aside. It comes from the state in memory (`ProjectLog.state()`), without the project
  lock, a review or git. The stream starts the log's load itself, as the mod can be the first visitor.
  While the log is not loaded, also after a load that failed, the server sends "unknown", never 0, and
  the list once it is loaded (`afterLoad` tells `onStored`).

## Step 3: the mod

- 🟩 **3.1** `hooks/register.tsx`, named as `./register.tsx` under `modules` in `hooks/hooks.json`, and its
  contract `types/index.d.ts`, named in `plugin.json`. `types` joins `PARTS` in
  `server/scripts/copyBuild.mjs`.
- 🟩 **3.2** It finds the server with a small script, `scripts/agents-server.mjs` in `$.plugin.root`, run
  with `$.process.run` and the environment of `$.process.hookEnv()`, so it uses the same project folder as
  `scripts/hook.mjs`. It prints the project's key and URL, with `projectToServe` and
  `runningProjectServer` (`server/src/projectLocator.ts`). It runs again only when the connection
  fails or answers 404: after 2, 5 and 10 seconds at first, as the session's start may still start the
  server, then every 30 seconds, and every 5 minutes after a 404 from the right server. In a folder without `.drillmaster` the mod shows nothing, and looks for that file every 30
  seconds without starting a program.
- 🟩 **3.3** It subscribes with `$.http.stream`, outside any hook's own time. A stream lasts at most 10
  minutes (the limit of `timeoutMs`), and that limit comes as a failure, not as an end (0.1). So it
  connects again at once when the connection lasted at least 3 seconds, however it ended, and else after
  3 seconds. A piece is not a message: the mod keeps what it got until a blank line ends the message. At
  each piece, heartbeats included, it reads `$.session.id()`, and connects again when `/clear` changed it.
- 🟩 **3.4** The row: "1 agent needs you" or "3 agents need you", and a Show button. Hidden at 0, and
  while a survey holds the place.
- 🟩 **3.5** The panel: those that need you first, longest wait on top, then the others. Each has key and
  title, step, state, why, and how long. The command `/drillmaster-agents` opens it too, also during
  a turn (a mod's command name can hold no colon).
- 🟩 **3.6** With nothing from the server for a minute, heartbeats included, or "unknown" for that long, the
  row says "Drillmaster does not answer: agents unknown", never an old number. A 404 from the right
  server, found again by the script, or an unknown `format`, shows nothing: the project runs an older
  Drillmaster than the plugin. With no server running the row says that it does not answer, whatever
  version the project is pinned to. A known limit: another plugin that hooks `http.fetch` holds the
  stream back, and then the row says the same.
- 🟩 **3.7** The mod never reads Claude's own state (`$.session.info().state`, `session.state`). `tool.run`
  (1.7) is not that state: it is one event of one call, and Drillmaster decides what it means.

## Step 4: the look, and Open (after Owner's first test)

Owner tested 1 to 3 in the desktop app: the counting is right and quick, and the panel is right but
plain, with nothing to click. Owner asked for this.

- 🟩 **4.1** The panel has two groups, each with its number: "2 need you" and "4 others". Each agent that
  needs you gets a card with a border in the warning colour: its name and the time on top, then what it
  waits for and Open. The others get one quiet line each: name, state, time, Open.
- 🟩 **4.2** The step is shown only when the workflow has one: not the built-in step of a project without
  stages.
- 🟩 **4.3** Above the prompt: the number with Show, and a line with Open for each of the three that have
  waited longest, when there is room for them. The rest are in the panel.
- 🟩 **4.4** Open shows the agent's session in the desktop app. A mod has no function for that, and the app
  follows only `https` links, so the script `scripts/open-session.mjs` has the system open
  `claude://claude.ai/epitaxy/<id>` (tried: the app switched to the session). The id is the app's own
  (`CLAUDE_CODE_HOST_SESSION_ID`), which the hook script sends beside the payload, only from a session
  of the app. It is checked against one pattern before it is kept and again before it is opened, as it
  ends up in a command. A session in a terminal has none, and the session you are in needs none: no
  Open there.
- 🟩 **4.5** Tests: the two groups, the lines above the prompt and their limits, no Open without an id or
  for this session, and an id that is not one is dropped.

## Left out on purpose

- Other projects, sessions without a work item, and questions in plain text.
- Windows notifications.
- Questions from MCP servers (`Elicitation`): rare, and easy to add later.

## Verification

Tests first:

- 🟩 **V1** `presence`: each row of the table and each overlap of two; two calls at once where one waits; a
  background subagent's permission while the main turn ends, and its events while an Owner gate
  waits; interrupt, failure, `/clear`; an event that comes late; a refused call; a call that was allowed
  and still runs; the two orders of `ran` and `PermissionRequest`, also with two equal calls at once, and with
  another open call of the same tool; a foreground subagent that waits when the turn is stopped, and one
  that was moved to the background first; a crash with a question open, then a resume; a compact in the middle of a turn.
- 🟩 **V2** API: a session with and without a work item; a work item without a session; an Owner gate that
  waits while the agent works (not counted) and after its turn (counted); delivery takes the agent
  off; the new events add nothing to the log; a log that is not loaded, and the mod as the first visitor;
  a load that failed; a late connection of a session that ended; a push while the lock is held; no push
  when nothing changed.
- 🟩 **V3** Restart: a question open, the server stops, it is answered, the server starts: 0. The same when
  the question was kept in a file and its answer comes live, when a log could not load, and when the new
  server's first visitor is a tool call. A new event kept while no server ran. Events between the
  announcement and the claim. A closed connection takes its session off after 10 seconds, not when it
  comes back sooner, nor when a second one is open; an event after that brings it back; a session that
  crashed does not return after a restart, also when it connected before its `SessionStart`. A clean stop
  loses no change, also of a hook in flight, and when another server takes over during a long request.
- 🟩 **V4** The hook script: new events with no server leave no work trace and print nothing; an older
  server's 404 to them does no harm; they are kept with a newer pin, not with an older one; the ids alone are sent for `PostToolBatch`. The test that replays
  every fixture expects that the new events store nothing.
- 🟩 **V5** The mod, with `claude plugin validate` and `claude plugin test`: 0, 1 and 3 agents, no server, a
  404, "unknown", a reused port, a stream that ends, a message cut in two and two messages in one piece,
  `/clear`, on desktop and terminal. In real Claude Code against a fake model: an allowed command leaves
  the count at once, a server that never answers delays no tool call, and an open stream does not keep `claude -p` from ending.
  `marketplace-install.test.ts`: the module, its types and the script are in the install.
- 🟩 **V6** `npm run typecheck`, `npm test`, `npm run bundle`.
- 🟧 **V7** Sandbox in the desktop app: three sessions with a work item each. One asks a question, one
  waits for a permission, one ends its turn. Expect "2 agents need you" in all three. Answer one:
  expect 1 within about a second. Allow a command of 60 seconds: expect the count to drop at once, not
  after 60 seconds. Kill one that waits: gone within about 15 seconds.

## How it is built

- 🟩 **B1** An issue on GitHub and one new build session in its own worktree, by the repository's process.
  This plan becomes `docs/plans/round-42.md`.
- 🟩 **B2** Step 0 comes first. Its results are folded into the plan, and Owner hears what changed.
- 🟥 **B3** A draft PR against main. It is marked ready only after Owner's test. Owner merges.
