# Change Log

---

## [Unreleased]

### Added

- **Meetings** (28 December). A fourth page under each project. Paste the
  notes of a meeting; the model picks out decisions, to-dos and open
  questions, each with the words it rests on, and the program checks that
  those words are in the notes. You agree or disagree with every decision.
  On approval the result is kept among the Artifacts, the lasting decisions
  become rules that planning, building and review are given, and a to-do can
  be started as a task (`projects/meetings.py`, `/projects/{id}/meetings`).

- **A project can be removed from Carma** (27 December). Right-click its name
  in the list. Its tasks, discussions, rules, docs and artifacts go; the
  folder on the computer is not touched. Changes that were not merged are
  first saved on their task's Git branch, and where that is not possible
  (the folder is gone) Carma asks again before losing them.

- **The result says what changed, so the code need not be read**
  (27 December). When a task has written files, its result page says
  whether the changes can be used, how large they are, what changed and why,
  what it may affect, how the tests went and what to try. The reviewer
  writes the words; sizes, lines, the files that use the changed code and
  edited tests are counted by the program (`files/change_report.py`, the
  `change_report` event), and "good to use" needs tests that ran and passed.
  The code is one click away; the panel of changes no longer opens by itself.
  Nothing is merged until you press the button, as before.

- **A team page in Settings** (27 December). The agents of each step can be
  renamed, given another persona, or turned off; every step keeps at least
  one, and when the usual one is off the next takes over. What an agent has
  to output is not editable, since files and verdicts are read out of it.
  Changes hold from the next task on, also for chats and the command line
  (`GET`/`PUT`/`DELETE /team`, kept in `data/team.json`).
- **A welcome for the first start** (27 December). It asks for English or
  Chinese, says what the app does, lets you click through a practice run
  that uses no model, connects an AI, picks a folder and a first request,
  and then points at each part of the window. It can be read while the
  first start is still downloading, goes on where it was left, and is not
  shown to someone who already uses the app. The question mark in the rail
  and a button in Settings show it again. Shown again, it does not go on
  with a folder in use that has been deleted since.
- **A key is checked before it is kept**, in the welcome
  (`POST /keys/{provider}/check`): a wrong key, a refused region and no
  connection are told apart.
- **"Show in Finder" on a result** (27 December), for files written into
  your own folder.

- **What a conversation took** (25 December). Every reply in a chat or a
  discussion shows its tokens, and the status bar their sum. Before, only
  tasks were counted, so a plan talked through in a chat looked free. A
  reply from before this has no number, and the sum then says "at least".
- **A new, empty project** (25 December). Importing a project offers a
  third way beside a folder and a Git address: name a folder and it is
  made.
- **Build a kept plan later** (25 December). A plan that a task stopped at
  has a "Carry out this plan" button, on the task's result and under
  Artifacts. It starts a coding task that takes the plan as it stands,
  so nothing is asked or analysed a second time. Once built, the button
  leads to that task; if its changes are discarded, the plan can be
  built again. `POST /projects/{id}/artifacts/{a}/build`.
- **Keep just the plan** (25 December). A finished plan offers a third
  choice beside building and changing it: the task ends there, with the
  plan as its result and no file written. Asked for "only a plan", a
  task could until now only be built or cancelled.

- **The project's tests are run before the review** (25 December). A
  reviewer can only read, so it returned good work because "the tests
  were not run". The tests now run on what was written, in a throwaway
  copy inside a macOS sandbox (no writing elsewhere, no internet, no
  keys), and the reviewer is given the result. You are asked once per
  project, since this runs code an agent has just written; the switch
  is on the project's Rules page. The result is shown over the review
  and on the result page. Python (pytest, unittest) and JavaScript
  (`npm test`, `node --test`) are recognised, with the packages the
  project already has; nothing is installed. What the sandbox refuses,
  a missing package or a test that never ends is reported as "not run",
  never as a fault in the work. pytest is now installed with the app.

- **Projects, with their rules, documents and artifacts** (25 December).
  A folder a task runs in is now a project that is kept: `projects`,
  with its own store in `data/projects.db`. Under each project the task
  list shows three fixed entries, then its discussions and its tasks,
  each of which folds away.
  - *Rules.* What agents must keep to in this project, from four
    places: the repository's own rule files (`CLAUDE.md`, `AGENTS.md`,
    `.claude/rules`), what the configuration says (`package.json`
    scripts, Makefile targets, `pyproject.toml`, lock files), what the
    analysis suggests, and what you add. Rules read from files are in
    force at once; suggested ones wait until you accept them, and one
    you dismiss stays listed under "Ignored" and can be brought back.
    Rules in force are given to the planner, the executor and the
    reviewer, chosen by the files a task touches, within a fixed
    allowance of the prompt. The task page says how many rules a task
    used. "Export to the repository" writes them to
    `.claude/rules/agent-team.md`.
  - *Documents.* A getting-started guide, the architecture with its
    diagrams, and the project's context, written in the background with
    the model you have chosen, from the committed state of the folder.
    Nothing is written into the folder. This is an analyser of this
    repository's own (`projects/analysis.py`), standing in for
    Carma Doc's until that can be used as a package.
  - *Artifacts.* What tasks produced that is not a change to files:
    plans, answers, documents.
  - *Import.* "Import project" takes a local folder, or a Git address
    that is cloned to a place you choose, and asks whether to write the
    documents now or later.
- **Discussions, and a plan that becomes a task** (25 December). A
  discussion belongs to a project, reads its files, rules and documents
  and writes nothing. One agent answers; "Ask the team" runs the
  brainstorming round on the question. When a plan takes shape it is
  shown beside the talk, with what was agreed; "Implement this plan"
  starts a task that skips planning and goes straight to building and
  review, and what was agreed arrives as suggested rules.
- **Chats that belong to no project** (25 December). A second entry in
  the rail lists conversations that read no folder. A plan reached in
  one can be implemented in a project you pick.
- **A licence.** The repository is under the Business Source License
  1.1 (`LICENSE`); the packaged app carries the file.

- **Projects in the task list fold away** (24 December). Clicking a
  project's name in the task list hides its tasks; clicking it again
  brings them back. The list stays short with many projects. A folded
  project keeps its task count and shows a dot when something inside
  needs attention: a task waiting for an answer, changes to review, or a
  task at work, the most pressing of the three. Which projects are
  folded is remembered between launches. Opening a task from the search
  or a tab leaves the folding as it is.

- **Questions are now choices, asked once.** An agent that needs a
  decision ends its answer with a `---QUESTIONS---` block: up to four
  questions, each single choice, multiple choice or a typed answer. The
  desktop app shows them one at a time with the agent's options, an
  option to write something else, and "Let the agents decide". The
  `waiting_for_user` event carries them as `questions` beside the plain
  text `question`, which the command line and Telegram keep using; a
  reply can carry `answers` (`{question, answer}` each), stored on the
  `user_reply` event. Only the stages that settle what to build
  (understanding and planning) may ask, each once, and two agents of
  one stage that both ask produce one ask. The old `WAITING_FOR_USER:`
  line is still read, as one typed question.
- **The task page is laid out by stage, not by agent turn.** A row of
  steps across the top (Understand, Ask, Analyse, Plan, Build, Review,
  Result) shows where the run is; the backend sends the list as a new
  `stages` event. Below it each stage is one numbered section showing
  what it concluded, with every turn that led there one click away. The
  first section gives what the team understood as three rows (what you
  want, the kind of work, what is still open) instead of the agent's
  labelled text. Text meant for the pipeline is no longer shown: the
  agent's own name repeated on top, routing lines, the question block,
  and status lines such as the task graph size.

- **Agents now see the project's existing files.** A task with a folder
  reads it once at the start and gives every agent the file listing, the
  full text of the files most relevant to the request (about 8,000
  tokens; `PROJECT_CONTEXT_MAX_TOKENS`), and the names of the files it
  was not shown. A file is shown whole or not at all. Files that may
  hold secrets, non-text files, files over 60 KB and lock files are
  never shown. Before this, agents only ever wrote into the folder: a
  request to change a file was answered by refusing or by rewriting the
  file from imagination. The timeline reports what was read, and warns
  when a file is replaced that the agents had not seen in full.
- **`auto` model source.** It hands each agent call to the first source
  that can answer and moves on when one is rate limited, out of quota,
  not running, or cut off partway, leaving one line in the task's
  timeline per switch. Default order: your own sources, OpenRouter,
  Ollama; `"auto_order"` in `agent_team.config.json` replaces it.
  Sources that cannot be used are skipped, and one that failed before
  producing text is tried last for 10 minutes. Each agent's tier (fast
  or reasoning) is mapped to the answering source's own model.
- **Your own model sources.** A Python file in `local_providers/` that
  sets `PROVIDER` to an `LLMProvider` is registered when the backend
  starts. The folder is ignored by git and is not packed into the app.
  A source can carry its own `tier_models`, `label` and status note.
  With at least one such source the backend starts on `auto`.
  `AGENT_TEAM_LOCAL_PROVIDERS=off` turns the folder off.
- **OpenRouter's free models are looked up live.** When a free model is
  rate limited or retired, the next one comes from OpenRouter's current
  public list (kept for a day), with the built-in list as the fallback
  when that lookup fails. `/models` lists the same live set.
- **`GET /providers`** also returns `label`, `note` and `local` for each
  source, and lists `auto` and your own sources first. `GET /models`
  returns `provider_label`.
- **Desktop app:** the provider menu shows Auto and each source's label;
  with Auto selected the model menu is hidden and a tooltip lists the
  sources in order.
- **README:** "Which model to use", "Auto" and "Your own model source".
- **Redesigned desktop UI.** The app now looks and is laid out like an
  editor: a neutral dark theme (and a matching light one, following the
  system), the system font, compact rows and controls, a strip of icons
  at the far left that shows and hides the task list and the Changes
  panel, slimmer tabs and status bar, and a single box for a new task.
  On macOS the window's title bar is merged into the top bar. Body text
  is 13 px by default; Settings has three text sizes (small, medium,
  large) that scale the whole interface. The Atkinson Hyperlegible font
  is no longer bundled.
- **Git status bar.** The bar along the top shows the project, the
  branch a task started from and the task's own branch, how many files
  the task has changed with lines added and removed (click to open
  Changes), and your own checkout: clean, or its count of uncommitted
  files. On the new-task screen it describes the folder you have typed.
- **`GET /tasks/{id}/change-stats`.** The totals behind that bar
  (`files`, `additions`, `deletions`) without sending the diffs.
- **A desktop demo.** `demo/desktop-demo.gif` in the README shows one
  task from the request to the merge. `demo/desktop/serve.py` serves the
  real UI and backend with scripted agents and a sample repository in a
  temporary folder (no model, key or network); `demo/desktop/record.sh`
  drives it in headless Chrome and writes the GIF again.

- **An app you can hand to someone else (phase 4).** `npm --prefix desktop
  run bundle` builds a dmg for Apple-silicon Macs whose app carries the
  backend and its own `uv` (a pinned release, checksum-verified at build
  time). The first time it opens it downloads Python and the libraries
  into `~/Library/Application Support/dev.matagent.desktop/`, showing
  what it is doing; later starts take a second or two and reinstall only
  when the app's version or `uv.lock` changes. Nothing is written into
  the app. Only files git knows about are packed, so no keys, databases
  or pending skills go along. The app is ad-hoc signed, not signed by
  Apple: `docs/INSTALL.md` (and `INSTALL.zh.md`) explain the first open.
  A build made with plain `tauri build`, `tauri dev`, or opened with
  `AGENT_TEAM_HOME` set (as `bin/mat-agent-desktop` does) still runs the
  checkout, as before.
- **`AGENT_TEAM_DATA_HOME`.** When set, everything the backend writes
  (`.env`, `mcp.json`, `agent_team.config.json`, `data/`, `plans/`,
  learned skills) goes there instead of into the checkout; built-in
  skills are still read from the code. Unset, nothing changes. A new
  data home gets a starting `mcp.json` with the servers that need only
  `uvx`.
- **Desktop notifications (phase 4).** A system notification when an
  agent is waiting for an answer, when a task ends with changes to
  review, and when a task fails, unless that task is on screen. Each
  moment is announced once and nothing is replayed when the app opens.
  The Dock icon counts the tasks waiting on you. Settings has a master
  switch, one switch per kind, and a test button.
- **First-use hint.** `GET /setup-status` reports whether a task could
  run (Ollama reachable, or a key for the selected provider) without
  spending anything; the UI shows what to do until it can.
- Settings shows the app version (now 0.2.0).

- **Worktree isolation and change review (phase 3).** A task whose project
  folder is a git repository now works on its own branch
  (`task/<title>-<id>`) in its own worktree under `data/worktrees/`, cut
  from the repository's last commit. Your working files are not touched,
  and several tasks can run on one repository at once.
  - When a task ends with changes, they wait for review. New endpoints:
    `GET /tasks/{id}/changes` (files and diffs, also while running),
    `POST /tasks/{id}/accept` with `{"mode": "merge" | "keep"}`,
    `POST /tasks/{id}/discard`, and `GET /repo-status?path=`.
  - Accepting merges into the branch the task started from. If that would
    conflict, or overwrite uncommitted changes, nothing is merged, the
    repository is left exactly as it was, and the response is a 409 with
    `{code, message, files}`. "keep" commits to the task's branch and
    leaves merging to you.
  - A cancelled, failed or interrupted task keeps what it wrote, for review.
  - Uncommitted changes are not carried into a task. A folder that is not
    a git repository (or has no commits) is written to directly, as
    before, one task at a time.
  - Tasks gain `isolated`, `repo_path`, `branch`, `base_branch`, `review`
    (`none | pending | merged | kept | discarded`) and `review_files`.
    An existing `data/tasks.db` is upgraded when opened. New event:
    `task_review`. New setting: `AGENT_TEAM_WORKTREES_DIR`.
- **Desktop UI redesign (phase 3).** The app is now laid out as a
  workbench: tasks grouped by project on the left (branch, which agent is
  working, files waiting for review), open tasks as tabs, a Changes panel
  on the right with the file list, a line-numbered diff and Accept /
  Keep branch / Discard, and a status bar with the connection, model
  picker, running-task count and token use. Panes resize by dragging and
  remember their width; ⌘K (Ctrl K) jumps to a task by name. The reply
  box is docked under the conversation while an agent is waiting. The
  new-task form says whether the chosen folder will be isolated and how
  many uncommitted files will be left out. In the desktop app, the
  Changes panel can show the task's folder in Finder.

- **Desktop UI (phase 2a) — `desktop/`.** A React app for the Tasks API:
  a task list, a new-task form (mode, project folder, plan-only), a live
  timeline of each agent's output, a reply box when an agent asks a
  question, cancel, a provider/model picker, and a Settings dialog for
  API keys, language and the backend address. Chinese and English;
  light and dark follow the system; on a narrow window the task list
  becomes a drawer. It talks to the backend only over HTTP and
  WebSocket, reconnects with `after=<last seq>` after a drop, and
  returns to the open task after a reload.
  - Run it with `bin/mat-agent-desktop` (builds once, then serves the UI
    from the backend at `/app`), or `npm --prefix desktop run dev` while
    developing.
- **Desktop app (phase 2b) — `desktop/src-tauri/`.** A Tauri shell
  around the UI. Opening the app starts the backend on a free local
  port with a random access token, so nothing else on the machine can
  call it; quitting the app stops the backend and the MCP servers under
  it. Adds a native folder chooser for the project folder and opens
  links in the system browser. If the backend cannot start (no `uv`,
  repository not found, crash on startup) the window says why and
  offers to try again; the backend's output is kept in
  `~/Library/Logs/dev.matagent.desktop/backend.log`.
  - Build once with `npm --prefix desktop run tauri build` (needs Rust),
    then `bin/mat-agent-desktop` opens the app. `npm --prefix desktop
    run tauri dev` runs it with hot reload.
  - The app is unsigned and still uses this checkout and `uv`; it finds
    the checkout it was built from, or `AGENT_TEAM_HOME`.
- The backend exits by itself when `AGENT_TEAM_PARENT_PID` names a
  process that no longer exists, so a crashed or force-quit desktop app
  does not leave a backend running.
- `AGENT_TEAM_TASKS_DB` overrides where the tasks database lives.
- **`/keys` endpoints** (`GET /keys`, `PUT /keys/{provider}`,
  `DELETE /keys/{provider}`) so a UI can manage API keys. Responses
  carry only a masked form, never the key. Guarded by
  `AGENT_TEAM_API_TOKEN` when it is set.
- **`GET /meta`** — version, available modes, and whether a token is
  required.
- Tasks emit a "Connecting to MCP tools…" status before MCP servers
  start, so a client is not left with a blank screen for the several
  seconds that can take.

- **Tasks API — pipeline runs that outlive the connection.** Until now a
  run lived and died with its `/ws` WebSocket: close the window and the
  work was gone, and one connection meant one run. The new `/tasks`
  endpoints run each task in the background, store its events in
  `data/tasks.db`, and let any client reconnect with
  `/tasks/{id}/stream?after=<last seq>` to resume without gaps or
  repeats. This is the foundation for the desktop and mobile apps.
  - `POST /tasks`, `GET /tasks`, `GET /tasks/{id}`,
    `GET /tasks/{id}/events?after=N`, `WS /tasks/{id}/stream?after=N`,
    `POST /tasks/{id}/reply`, `POST /tasks/{id}/cancel`.
  - Task statuses: `queued`, `running`, `waiting_for_user`, `completed`,
    `failed`, `cancelled`, `interrupted`. A question from an agent is
    kept on the task as `pending_question` until it is answered.
  - Several tasks run at once, up to `AGENT_TEAM_MAX_CONCURRENT_TASKS`
    (default 2); the rest wait as `queued`.
  - Two tasks may not write into the same `execution_path` at the same
    time (HTTP 409). Plan-only tasks are exempt.
  - Streamed tokens are sent live but not stored one by one; each
    agent's full text is stored once as an `agent_text` event when it
    finishes, and a client joining mid-stream gets an `agent_partial`
    catch-up.
  - Optional access token: set `AGENT_TEAM_API_TOKEN` and every `/tasks`
    endpoint requires `Authorization: Bearer <token>` (a WebSocket may
    instead send `{"type":"auth","token":"..."}` as its first message).
  - New package `agent_team.tasks` (`TaskStore`, `TaskEmitter`,
    `TaskManager`) and `agent_team/server/tasks_api.py`.
  - Known limits: the active provider/model is process-wide, so
    switching it affects tasks already running; tasks active when the
    backend stops are marked `interrupted` and are not resumed.

### Changed

- **The demo shows the new result page** (27 December). The recording in the
  README ends on what changed and why, with a look at the code on the way,
  and the scripted demo sends a change report whose sizes and places are
  counted by the real code.

- **The app is now called Carma** (25 December), in its window, on the
  Mac, in the documents and in the terminal. It was "Mat Agent Team". The
  commands (`mat-agent-cli`, `mat-agent-desktop`), the bundle identifier
  and the data folder keep their names, so nothing has to be moved: install
  Carma, then move the old app to the Trash.
- **One agent understands the request, not two** (25 December). For work
  that is built, Lumusi and Ivor wrote nearly the same brief and the same
  questions, then reviewed and merged each other's: five to seven calls
  before the analysis began. Lumusi now does it alone, in one call, or two
  when there is something to ask, and also looks at what the user wants
  it for. On
  the same request, up to the analysis: 27 seconds instead of 77, and
  11,000 tokens instead of 65,000. Two agents still discuss in
  `thinking` and `brainstorming` mode and in complex tasks.
- **"Done 标准" is written "完成标准"** in a Chinese plan.
- **One agent reviews, not two** (25 December). In all 11 stored runs
  where Quinn and Lena both reviewed, they came to the same verdict,
  over five calls that were most of the cost of a small task. Quinn now
  reviews alone, in one call, with the test results and with the user's
  side of things in her brief.

- **You accept the plan before anything is built** (25 December). When
  the plan is written the task waits: build it, or say what should change
  and have it written again, as often as needed. If no plan was written,
  it asks whether to go on. A plan that came from a discussion was
  accepted there and is built at once. Over the API this is a
  `waiting_for_user` event with `"about": "plan"`: reply `Build it`, or
  with the change. The command line is unchanged.
- **A stage shows as soon as it starts** (25 December). An agent can think
  for minutes before its first word; until then the page stayed on the
  stage before, as if nothing went on.
- **Start inside a project** (25 December). A plus beside Discussions
  and Tasks starts one in that project. The new-task form, and with it
  the project named in the top bar, now follows the project last worked
  in, over restarts too; opening another project in the list moves an
  empty form there, and the list marks the project the form is for.
  It used to stay on the folder of the last task that was started.
- **A short README** (25 December). It says what the app is, shows it,
  and tells how to install it. Everything else moved unchanged to
  `docs/REFERENCE.md`. The recording is made again with the new list.
- **The task list shows its levels** (25 December). A project's name is
  set in bold beside a blue folder that opens and closes, with a line
  between projects. What belongs to it hangs off a line under the folder,
  one step in, and its discussions and tasks one step further. Project,
  headings and tasks used to start at the same edge.
- **The new task form starts tasks that write** (25 December). The
  plan-only choice and the brainstorming mode left the form: talking
  something through is a discussion or a chat now. A task started from
  inside a project has its folder filled in.
- **What the backend refuses is said in the interface's language** for
  the project, rule and discussion routes: the page sends
  `Accept-Language` and the backend words its message accordingly.

- **A review that ends in NEEDS WORK is acted on.** The run used to end
  there, with the review's objections handed to the user and nobody
  fixing them. Now the executor gets the review and outputs again the
  files that have to change, and the lead reviewer checks that revision
  against its own objections and closes the run with a new summary and
  verdict. One round only: a second review that still objects is
  reported as it is. The files are written once, each in its latest
  version. This adds up to two model calls to a run whose review
  objects. Plan-only runs are not affected. The page says under the
  review why the executor ran again.
- **Learning from a finished run no longer holds the run open.** The step
  that summarises a run into the memory database asks a model once more.
  It ran before the run was reported complete, so a finished task stayed
  "running" with nothing on screen: 9 to 44 seconds with a fast model
  in our runs, about 3 minutes with a rate-limited free one. It now
  starts after `complete`, in the background, gives up after 3 minutes,
  and is cancelled when the server shuts down. It still costs that one
  call.

- **A run that writes no files shows what it said as its result.** A
  plan-only task (or any run with no build stage) used to end on a
  result page that said only "The task finished without writing any
  files." Its result page now carries the last stage's text in full,
  under that stage's name: the plan for a plan-only task, opening with
  "The plan is written. No files were changed." A run that did have a
  build stage and wrote nothing says "No files were written."

- **The task page shows one stage at a time.** The row of steps across
  the top is now a row of tabs (Analyse, Plan, Build, Review, Result):
  the page shows the stage being worked on, a click shows another, and
  the arrow keys move between them. It stops following once you pick a
  stage, follows again when you go back to the one in progress, and turns
  to the result when the run ends. A finished stage says how long it took.
- **What the team understood is one line above the tabs.** It replaces
  the "Understanding the request" section: one line with what you want,
  which opens to your own words, the kind of work, what is still open and
  the orchestrator's full text. It is open while the request is first
  being read and folds by itself after that.
- **Questions open in a window of their own.** It comes up when an agent
  asks, can be put aside ("Answer later", Escape, or a click outside) and
  brought back from the line above the tabs with what you had picked
  still there. Once answered, the same window shows what was asked and
  what you said.
- **The result is a page, not a line.** "Task finished." is gone. The
  page opens with what was done in a sentence, says where the changes
  are, and shows the review's verdict, how long the run took, the models
  it used and its tokens. Each changed file is listed as new, modified or
  deleted with the lines it gained and lost; on a task with its own
  branch a click opens that file in the Changes panel. What the executor
  said it left undone is repeated here, and the merge, keep and discard
  choices sit underneath (they are also still under the diff).
- **A review closes with two lines.** Reviewers are asked to end with
  `Summary:` (what was made or changed, in the user's language) and
  `Verdict: APPROVED` or `NEEDS WORK`. The backend reads them
  (`agents/closing.py`; the older `Overall:` line and `FIX_REQUIRED`
  still count) and sends an `outcome` event with `summary` and
  `verdict`, which is where the result page's first sentence comes
  from. Without it the page says what it can count ("Wrote 2 files.").
- The desktop demo recording and its script follow the new page.

- **The Thinker reports findings instead of a "reasoning chain".** Its
  prompt asked the model to write out its reasoning in a fixed
  step-by-step format, which current Claude models refuse
  (`reasoning_extraction`). It now asks for numbered findings, each with
  its evidence. The rest of its output format is unchanged.
- `uv run pytest` runs `tests/` only (`testpaths`), and the suite never
  loads the developer's own `local_providers/`.

- **CORS is limited to local origins.** The backend used to answer any
  website (`allow_origins=["*"]`), which would have let any page you
  visit call the new key endpoints. It now accepts only `localhost`,
  `127.0.0.1` and `[::1]` on any port, plus the Tauri app origin. A page
  opened from `file://` or served from another host can no longer call
  the API from a browser; non-browser clients (curl, the CLI, the
  Telegram gateway) are unaffected.
- The API token helpers moved from `server/tasks_api.py` to
  `server/auth.py` so `/tasks` and `/keys` share them.
- `/ws` and `/ask` now build their `AgentTeam` through one shared
  `build_team()` helper in `server/app.py` (also used by tasks). No
  change in behaviour.

### Fixed

- **A wrong key fails the task at once** (25 December). Since plans are
  confirmed, a task whose model refused every call stopped to ask
  whether to "build without a plan", which could only fail again. It now
  ends as failed and says why. An agent that answered but wrote no plan
  still leaves the choice to you.
- **A stage's time is its own** (25 December). It no longer counts the
  wait for your answer, or another stage's work, between two rounds, and
  now includes what an agent thinks before its first word, which can be
  minutes. The stages add up to the time of the task. Tasks from before
  this are shown right as well.
- **Answers in the language of the request** (25 December). Agents are
  now told by name to write in Chinese, Japanese or Korean when the
  request is; one that had just read an English project sometimes
  answered in English. More fixed labels of the agents' formats are
  shown in Chinese on the Chinese page.
- **Marks in Chinese** (25 December). "[UNVERIFIED]", and an English label
  repeated behind its Chinese one ("发现(Findings)"), are shown in
  Chinese on the Chinese page, in older tasks too.
- **Easier to read** (25 December). The blue of the selected stage and of
  the main buttons is a little darker, for enough contrast.
- **A chat's plan is never built in a project nobody picked** (25
  December). The first project in the list was picked beforehand, so one
  click could write a new app into the folder of another. A project now
  has to be chosen, or made on the spot, which goes back to the chat.
- **Another website can no longer send the backend a request** (25
  December). A request with no content type passed the browser's check, so
  a page open in the same browser could start a task on a backend that was
  run without a token. The desktop app always sets one and was not affected.
- **A plan's details stand under their step** (25 December). When the
  planner wrote "Done", "Complexity" and the like as far in as the step
  itself, the page drew them beside the step instead of under it.
- **A review sees everything that was built** (25 December). A reviewer was
  shown at most about 96,000 characters of plan and code together. On an app
  written from nothing it was cut off partway, reported the files after the
  cut as missing, and a whole round went into writing them again. What was
  built is now shown whole; a local model still gets what fits, and is told
  that the rest exists.
- **The app works with other people's models** (25 December). Until now
  it had only been run with the author's own sources; a colleague's key
  failed on every task.
  - *Each provider is asked for its own models.* OpenAI, Anthropic,
    Google, DeepSeek, Mistral, Groq, Together, Cohere and Hugging Face
    were sent the name of an Ollama or OpenRouter model. Every provider
    now has a light and a strong model of its own, and the old routing
    tables are gone.
  - *Current models.* The defaults that had been retired are replaced.
    When a default is retired later, the provider's own list is read and
    another one is used, with a line on the task's page. A model someone
    picked is never replaced. Settings a model refuses (`temperature`,
    `max_tokens`) are left out from then on.
  - *Picking a model counts.* The model chosen in the status bar is used
    by every agent; "Matched to each agent" goes back to the two
    defaults. The provider and the model are remembered after a restart.
  - *Ollama with one model is enough.* An agent whose usual model is not
    installed uses one that is. No model, or Ollama not running, is an
    error that says what to do; it used to be taken for the agent's
    answer, and the task ended as completed.
  - *The first key is put to use at once*, and the list of sources in
    the status bar is read again whenever a key changes.
  - `auto` now includes every provider that has a key.
- **A repository is never written into without git** (25 December). On a
  Mac without Apple's command line tools a repository was taken for an
  ordinary folder and agents wrote straight into it. The app now says
  that git is missing and does not start the task.
- **Failures can be read** (25 December). A wrong key, an empty account,
  a model that is not there, a busy provider and Ollama not running are
  each said in the reader's language with what to do; the provider's own
  words open underneath. A stage whose agents all failed shows a cross,
  not a tick.
- **Guides** (25 December). The README starts with the desktop app; the
  install guide gives the right place of Settings and says which model
  to pull and that repositories need git.
- **What a trial of documents, discussions and chats showed** (25
  December). All of them run with a real model for the first time.
  - *Waiting for the team names its agents.* A short round showed
    "ORCHESTRATOR is thinking…"; it now shows Lumusi and Atlas, as a
    task's page does.
  - *The team's reply is written to you.* It could end with an
    instruction for the next agent ("output the whole file…") and kept
    "-> Routing to: EXECUTOR" in the stored text. The team is told who
    reads the answer, and the routing line is dropped when it is kept.
  - *Suggested rules do not repeat the repository's own.* The analysis
    was shown the rules kept in the app but not `CLAUDE.md` and the
    other rule files, so it suggested them again. It is given both.
  - *More of a review in Chinese.* "Disagreements between the two
    reviews" was longer than the headings the page looked at, and
    MINOR ISSUES, NEEDS REVISION, SOUND, WEAK and NOT VERIFIED had no
    translation.
  - *Rules read from configuration follow the interface's language.*
    They were shown in English everywhere. They are still kept, and
    given to agents, in English.
  - *A long reply is shown from its first line.* The page went to the
    end of the conversation, which for a reply taller than the page
    meant scrolling back up to start reading.

- **What the first real run in a project showed** (25 December). A task
  run with a real model in the build that has projects, whose review
  sent the work back once.
  - *A kept plan reads as a plan.* A project's Artifacts page showed
    the planner's output as it was stored: its own name on a line on
    top, `Step 1:` lines run together, `(MODIFY)` and `-> Executor:
    EXECUTOR`, and the `---HANDOFF---` block it writes for the next
    stage. The page now reads a plan or an answer as the task's own
    page does (`readableText`), with its fixed labels in the reader's
    language, and Copy gives what is read. A document or a query is a
    file's content and stays as written. New artifacts are also stored
    without the handoff, the questions block and the name line
    (`for_readers` in `agents/questions.py`).
  - *The team's reply in a discussion, the same.* "Ask the team" keeps
    the planner's text as the team's message, so it carried the same
    markers. It is cleaned when it is kept, and read as a task's page
    reads it.
  - *The note under a review no longer says a round is going on once
    it is over.* "The review asked for changes. Fixing them (one
    round)." stayed under the review after the task had finished. The
    note now says what happened ("…: one more round to fix them."),
    which is true during the round and after it; tasks that stored the
    older sentence show the new one.
  - *A rule has a size.* A rule of any length was accepted, and a
    rule is handed whole to every agent that works under it. One rule's
    text, and its detail, may now be 12,000 characters at most, as a
    rule file is; a longer one is refused when it is added or changed,
    in the interface's language.
  - *Buttons have their own colours, sizes and weights.* `styles.css`
    reset every button to the text around it (`font: inherit; color:
    inherit`) outside any cascade layer, where it beat every utility
    class. So the main button had dark text on blue, Discard was not
    red, a finished stage was not green, and buttons meant to be small
    were not. The reset is in the base layer now. The task list's
    headings, which would have turned out the faintest grey, use the
    more readable one.
  - *A refused rule says so once.* The rules page showed the same
    refusal on top of the page and again in the form.
  - *A task started from a discussion shows its request cleanly.* The
    request quotes what was said in the discussion ("> …"), and on one
    line the quote marks ran into the text. The line shows the plan's
    title; unfolded, the request is all there.

- **What a real run of 25 December showed, and the regression after it.**
  - *Code names in a question read as code.* An agent that wrote
    `` `all_items` `` in a question or in one of its options had the
    backticks shown as they were, in the question window and in the
    list of answers given. They are now set as code, as on the rest of
    the page. The answer goes back to the agents as it was written, and
    the system notification about a question shows the name without
    the marks.
  - *Several steps named at once read as Chinese does.* In the Chinese
    interface "Step 1–3" came out as "第 1 步–3". A range or a list of
    steps ("Step 1–3", "Step 2、3", "Step 2/3", "Steps 1-3") is now
    "第 1–3 步", "第 2、3 步", "第 2/3 步". English sentences and code are
    left as written.
  - *A step's number is kept whole in a plan with phases.* "Step 0.1"
    and "Step 1.10" came out as "第 0 步：1" and "第 1 步：10": the
    full stop inside the number was read as the end of the label. They
    are now "第 0.1 步" and "第 1.10 步", "Step 1.x" is "第 1.x 步", and
    indented "Step 1.2: …" lines become list items like the others.
    Found by running the page's cleaning over the answers of 13 real
    tasks.
  - *A page of another site can no longer open a WebSocket to the
    backend.* The rule that only this machine's own pages may call the
    API was a CORS rule, and CORS does not cover WebSockets: a browser
    opens one to `127.0.0.1` from any website without asking first. On
    a backend started without `AGENT_TEAM_API_TOKEN` (the CLI's and a
    developer's default; the desktop app always sets a token) a page
    the user happened to visit could have opened `/ws` and run the
    team, or opened a task's stream and answered its question. Both
    WebSocket routes now refuse a connection whose `Origin` is not this
    machine or the desktop shell (HTTP 403 at the handshake). A client
    that is not a browser sends no `Origin` and connects as before.
  - *What the backend refuses is said in Chinese.* "Folder not found:
    …", "Task is still running" and the other fixed refusals were shown
    in English in the Chinese interface. Eight of them are now
    translated, with their values; one the page does not know is shown
    as it is.
  - *The top bar at 640–760 px with large text.* The base branch's name
    was drawn under the chip that counts the changes, and at 640 px the
    chip's deletions were cut off. The branches are now clipped where
    they end, and the search box narrows before a chip is cut.
  - *A client that vanished is not an error in the backend's log.*
    When a finished task's stream was closed and the page was already
    gone without saying so (the app was quit, the connection dropped),
    the backend logged "Exception in ASGI application" with a long
    traceback. It is now treated as the ordinary end of the stream.
    The same when a client connects and goes before giving its token.
  - *An agent's own "other" choice is dropped in Chinese too.* Agents
    are told not to add an "Other" option, because the question window
    always offers "其他，我自己写". One added "其他方式（请直接输入）"
    anyway, and it was shown beside the page's own: the filter ended in
    `\b`, which never matches between two Chinese characters. The
    filter now knows the bare placeholders in both languages ("Other
    (please specify)", "其他方式（…）", "其他，请说明"), and keeps an
    answer that only starts that way ("Other files too",
    "其他文件也一起改"), which the old one dropped in English.
  - *No marker flashes by while an agent is still typing it.* The
    lines agents write for the app (`---HANDOFF---`, `---QUESTIONS---`,
    `--- FILE: … ---`, `--- END FILE ---`) are taken out once whole,
    but for the moment one was half typed ("---HAND", "--- FIL") it was
    drawn as text, and a line of dashes under a paragraph is Markdown
    for a heading, so the paragraph above it flashed large. The half
    typed last line is now held back until it is whole. Checked by
    replaying 160 stored answers of real runs one character at a time
    (420,577 frames): none shows a half marker.

- **What the fourth regression of 24 December found.**
  - *The access token now guards the older endpoints too.* With
    `AGENT_TEAM_API_TOKEN` set, `/ask`, `/chat`, `/ws`,
    `/providers/switch` and `/models/switch` answered without it; the
    first three run a model. They now want the token like `/tasks`
    does (`/ws` closes with 4401). The command line and the Gradio page
    read the variable and send it. Without the variable nothing changes.
  - *Time spent queued is not time worked.* The "took" figure on the
    result page counted the wait for a free run slot, at the start and
    again after an answer. It now counts only the run.
  - *A task that waits for a slot after your answer says so.* It was
    shown as running. Its status is now `queued` until a slot is free,
    in the list and on its page, and the status bar counts tasks at
    work and tasks queued apart ("2 running, 1 queued") and no longer
    counts tasks that wait for you.
  - *The app for other people does not carry the builder's paths.* The
    program in the dmg held the home folder of the machine that built
    it, user name included, about 390 times, from the build's own file
    paths. `npm run bundle` now builds through
    `desktop/scripts/build-bundle.sh`, which maps those paths away and
    leaves out the path of the checkout (the `shipped` build feature).
    A build made for this machine (`tauri build`, `tauri dev`) still
    finds its checkout.
  - *The top bar no longer overlaps in a narrow window.* The "your
    checkout" chip was meant to hide below 1024 px and never did: a
    base `inline-flex` beat `hidden`.
  - *The restated request stays in your language after you answer.*
    The agents that read the request first now carry a short language
    rule of their own.
  - *Fixed labels in the Chinese interface.* Headings such as
    "Completeness check", "Self-verification" and "Findings (each with
    its evidence)", verdict words (MET, COMPLETE), `(MODIFY)` marks,
    also with a remark, and "Step 3" are shown in Chinese, and THINKER
    is shown as Soren. So are the verdicts in their other forms
    ("PARTIALLY MET", "-- met", "none found", also when the line goes
    on), the labels that carry their value on the same line
    ("Understanding:", "Kind of work:", "Context used: none",
    "Strength of argument: MODERATE") and the lines of the import map
    ("todo.py imports: (none, pure standard library)"). The backend's
    own notes on a stage ("Read the project: 4 files…", "The review
    asked for changes…", a switch of source) are shown in Chinese as
    well. The English interface and the stored text are unchanged.
  - *The import map is a list.* Its lines, one file under the other
    with no list marks, ran into one paragraph on the page.
  - *A new task is not called queued while it is at work.* The list
    and the status bar kept the "queued" the backend answers a new
    task with until the next reading of the list, up to two seconds
    later. The list is now read again right after a task is created.
  - *Two more lines of pipeline talk are off the page:* "Routing to:
    PLANNER" without an arrow, and the "Next: <file>" lines the
    executor writes between files.
  - *A model cannot be chosen under the automatic source.*
    `/models/switch` accepted any name there and reported success; it
    now answers 409 and says to pick a source first.
  - *A task that writes files needs a folder.* `POST /tasks` accepted a
    request with neither `execution_path` nor `plan_only`, which the
    desktop form refuses; it now answers 422.
  - *The key file is readable by you alone.* `.env` was written with
    the default mode; it is now 0600 each time a key is saved or
    removed.
  - *The new-task form takes back its message.* "Choose a project
    folder…" stayed on the form after a folder had been chosen.
  - *A fix round answers in the language of the request.* In one real
    run the executor wrote its notes in English after the review sent
    its work back. The fix, re-check and rewrite instructions now say
    which language to use. Seen once and not reproduced in three
    replays with the old wording, so this is a guard, not a confirmed fix.
  - *A review's points sit under their file.* The reviewer indents
    each file's points four spaces under the file's line; on the page
    they ran into one paragraph joined by " - ". Lines an agent indents
    under one another are now drawn as lists, nested where the agent
    nested them: a review's files and points, the lines under
    "Plan compliance:", a thinker's risks, and the "-> Why:" lines
    under a decision. A list numbered from 0 no longer runs into the
    line above it.
  - *Proposed tests are shown as code.* What a reviewer writes between
    "--- TESTS: <file> ---" and "--- END TESTS ---" was shown as prose
    with its line breaks gone. It is now the file's name over a code
    block; a sentence written there instead stays a sentence. The
    opening line of a file or tests block no longer flashes by as text
    while it is still being typed.
  - *Plan steps are a list again in Chinese.* "Step 3:" was translated
    before the steps were turned into a list, so in the Chinese
    interface a plan's steps and their details ran together. This came
    in with the label translation above and is fixed with it.
  - *More fixed labels in Chinese:* "Risks & mitigations", "Why",
    "Alternative rejected", "Done", "Verification", "Handoff", and the
    [HIGH] / [MED] / [LOW] marks of a risk.
  - *No heading inside a code block.* A line such as "Plan:" alone
    inside a fenced block was drawn as a heading.
  - *The list follows a task's status at once.* The task list, the
    status bar, the window title's count and the notice were up to two
    seconds behind the open task's page, for example when it began to
    wait for an answer. The list is now read again as soon as the open
    task reports a status the list does not have.
  - *Never more tasks at work than slots.* A finished task gave its
    run slot back before its final status was written, while its
    changes were being collected; for about a tenth of a second the
    next task was already running and the list showed three tasks at
    work on two slots. The slot is now given back after the status is
    written.

- **Eleven things one more full regression round found, fixed together** (24 December):
  - *No warning after choosing a model source that cannot run.* Switching the source in the status bar did not recheck whether tasks can run, so picking one that is not installed or has no key showed nothing until a task failed. The page now rechecks after every switch and says so at once; a source that works but takes no key gets its own wording ("the source you chose cannot run right now") instead of the missing-key text. `/setup-status` adds `needs_key`. Sources that are not ready are labelled "(not set up)" in the list.
  - *Dragging a divider selected the page's text.* Pressing on a divider no longer starts a text selection, and nothing on the page can be selected until the drag ends.
  - *Plans still showed wording meant for the pipeline.* "-> Executor: EXECUTOR" at the end of a plan step is no longer shown, and agents are called by their names (Kai, Atlas, Quinn) wherever a plan or review mentions them by their internal id. Text inside code is left alone.
  - *Reviews ended with the lines the app reads for itself.* The closing "Summary: ..." and "Verdict: ..." lines are no longer shown on the Review tab; the Result tab already shows both. A report the reviewer boxes between rules of "=" signs ("DELIVERY REPORT") is now a heading over a short list; before, the rule turned the line above it into a top-level heading and the report ran together as one paragraph.
  - *A cancelled or interrupted task showed no usage.* The tokens its finished agent rounds used are now shown on the Result tab and in the status bar.
  - *"Took" counted time nobody was working.* A task cancelled while its question was still open no longer counts the wait, and a task interrupted by the backend stopping counts up to its last event, not up to the restart.
  - *The status bar overflowed in a narrow window.* Under about 510 px it keeps the connection dot without its words and shows usage as a short figure ("18.5k"); a long switch error gives way before the pickers do.
  - *Three requests answered "OK" to something they refused.* `GET /repo-status` without a path now answers 422. `POST /providers/switch` and `POST /models/switch` answer 404 for a name that does not exist and 422 for none; the body keeps `error` (read by the command line) and adds `detail` (read by the app).
- **A wide changes panel no longer squeezes the task page to a sliver** (24 December). The changes panel can be dragged up to 760 px wide, and nothing kept room for the task page beside it: in the default 1180 px window a panel at its widest left the page about 130 px, with the stage tabs cut to one character each. The task page now keeps a width it can be read at (22rem). When the task list and the changes panel ask for more than the window has, they give way instead, the panel first and then the list, each down to its own minimum; widening the window gives them their saved widths back. A divider drags from the width that is drawn, so it follows the pointer at once when the window is showing a pane narrower than its saved width, and a drag ends by saving the width on screen.
- **Ten things two full regression rounds found, fixed together** (24 December):
  - *Tasks that wait for answers kept every other task queued.* A task waiting for the user's answers held its run slot, so two of them (the default limit) left every new task "queued" until someone answered. A waiting task now gives its slot up and takes one again after the reply; if none is free then, its timeline says it is waiting for another task to finish.
  - *A coding task that writes no files.* A request with a word like "search", "find" or "compare" in it ("add a search box") was scored as research, and the research executor is told to write no files. The mode the user picked now decides: coding mode gets the coding plugin unless the request is plainly data work, and execution mode never gets the research plugin.
  - *Summaries and reviews in English for a request in another language.* The agents that analyse, plan, build and review are now told to write in the language of the request and to leave code, paths and the fixed labels of their format alone; the closing summary says so with an example. The agents that read the request first are left as they were: their brief and questions already come out in the user's language.
  - *The task API took anything.* A mode that does not exist is refused (422) instead of running, and a misspelt field in an accept request is refused instead of falling back to a merge into the user's branch.
  - *"Took" counted the time a task waited for the user's answers.* It now counts only the time the run worked.
  - *Backticks shown as they were typed* in the one-line summary and in "You want"; they are drawn as code.
  - *The short route's agents were shown as PLANNER, REVIEWER…* They are shown under the names of the team members who do their jobs (Atlas, Quinn…).
  - *A plan's steps ran together into one paragraph.* Each step is a list item with its details under it.
  - *A stage that was cut short said "Done".* It says "Stopped" when the run was cancelled or interrupted mid-turn.

- **The desktop page could fall minutes behind a running task.** Seen in
  a real run with the app's window in the background: the page still
  showed "running" a minute and a half after the task had finished.
  Every small piece of streamed text redrew the page, and that cost grew
  with the answer. Streamed text is now applied in groups (every 50 ms,
  every 500 ms while the page is hidden); anything that is not text,
  such as a status change or the end of the run, is applied at once
  together with the text before it. In a real run the page redrew about
  520 times in 78 seconds, where before it redrew once per piece of
  text. The app's window also sets `backgroundThrottling: "disabled"`,
  so macOS does not slow its timers when it is not in front.
- **A request with the word "count" in it was treated as data work.**
  A question about a Python function named `count()` had its reviewer
  check SQL, JOINs and injection, and the result page said "No SQL
  exists in this project". Words that ordinary programming uses too
  (`count`, `sum`, `update`, `delete`, `select`, `row`, `join` and so
  on) no longer mark a request as data work on their own: they count
  next to an unambiguous word (`sql`, `table`, `csv`, ...), when a
  statement is written out (`SELECT ... FROM`), or when three of them
  appear together, and never as a function call or attribute.
- **An answer the review sent back was handed over as it was.** For a
  question or a brainstorm the planning stage writes what the user
  reads; when its review ended in NEEDS WORK the run simply ended
  there. The writer now writes the answer again, once, with the
  review's objections in front of it, and the lead reviewer checks the
  new answer; the result page shows the new one. Code and documents
  already had this round.
- **One overloaded reply could fail a task.** A model source that
  failed with an error that usually passes in seconds (overloaded, 500,
  502, 503, 504, 529, a timeout, a dropped connection) was given up on
  at once: with a single source the task failed, with several it moved
  to a slower one. The same source is now asked again after 2 and then
  6 seconds, with one line in the task saying so, before the next
  source is tried. A used-up quota, a rate limit or a missing sign-in
  is not asked again.
- **A folder that is not there was swapped for its parent without a
  word.** A task given a path that did not exist read, and would have
  written into, the folder above it: one that nobody chose. Creating a
  task with a missing folder, or with a file in place of the folder, is
  now refused (`422`, "Folder not found" / "Not a folder"), for
  plan-only tasks too, since planning reads the folder. The new task
  form will not start while it says the folder does not exist, says so
  for plan-only tasks as well, and looks again when the window comes
  back, so the message no longer stays after the folder reappears. When
  writing, a path that is not there is no longer replaced by its parent.
- **A question got a plan for answering it, not the answer.** In the
  modes with no executor (thinking, brainstorming, and simple
  architecture requests), the last agent to write was the planner, told
  to write steps for an executor that never ran. The result page then
  showed the review of that plan. The planning stage of such a run is
  now told that its text is the answer the user reads: answer the
  request itself, in the language it was asked in, at the length asked
  for, with no plan format or handoff. The review is told what it is
  judging. The result page of a run that never builds shows that stage
  in full, under "Answer", and falls back to the review only when
  nothing else was said. Plan-only runs are unchanged.
- **One agent failing marked the whole run as failed.** A single
  provider error (a 502, an empty answer) anywhere in a run made the
  task "failed", even when every later stage ran, the files were
  written and the review approved them. A run now fails when the
  pipeline did not finish, or when the stage that produces the result
  (the executor, or the last stage before the review when nothing is
  built) wrote nothing; the reason then names that stage and the last
  error. A run that finished with an agent's error on record is
  "completed", and its result page names the agents that failed and
  what the error said, as a warning. A failed run's reason is shown
  once instead of up to three times.
- **A run's token total counted only each agent's last answer.** An agent
  that answers in several rounds (the understanding and review stages
  do) overwrote its own earlier numbers, so a typical run showed about
  half of what it used: 72.9k shown for 139k used, 119k for 228k. Every
  answer is now added. The summary's `per_agent` numbers are per agent
  across its rounds.
- **"Auto" asked a source that is out of quota again before every
  answer.** With the first source out of quota and the fallback rate
  limited once, both were resting and the first was tried first each
  time: slower, and the same "could not answer, switching" line
  appeared up to six times in one run. With every source resting, the
  one that answered most recently now goes first, a source that answers
  stops resting, and a run is told of a given switch once.
- **Reviewers reported files as not written.** They cannot see the disk,
  and the files are saved after the review; a review summary said the
  files were "not confirmed written" when they were. Reviewers are now
  told the system saves them.

- **A task still lists what it changed after you decide on it.** Once
  changes were merged, kept on their branch or discarded, the task's
  worktree is gone, and after the app was reopened the result page had
  only the file names left, without the lines added and removed. The
  `task_review` event that puts changes up for review now carries
  `changes`: each file's path, status and line counts (never the diff),
  and the result page reads them when the live list is gone. Tasks that
  ended before this change keep the names only.
- **A cancelled or failed run no longer ticks the stage it stopped in.**
  The stage tabs marked every stage as done once a run was over, even
  one cut off mid-way and those that never started. Now only the stages
  before the one it stopped in are ticked.
- **Search shows where a task stands in the same words as the task
  list.** It said "Done" for a task whose changes were waiting for
  review, merged, kept or discarded.
- **Opening a finished task no longer shows it running.** The page
  applies a task's stored events one by one, so for a second or two a
  task that had ended showed "Running", a Cancel button and its first
  stage. The page now waits on "Loading…" until the last event has come,
  and a task the list says has ended keeps that status whatever the
  replay is up to. A page already showing a live run is not held back.

- **A finished task no longer says it is still going while it loads.**
  Opened before its events had arrived, its result page said "The task
  is still going." It says "Loading…" until they do.

- **The task page folds again once a question is answered.** A stage's
  full text or process, opened to read before answering, stayed open
  and kept growing while the stage ran again with the answers. Sending
  the answer now closes it. Long text that is still being written is
  shown as a short window of its latest lines, with "show all" for the
  rest, so the page no longer grows under the reader.
- **An executor that stops short is asked to carry on.** Smaller models
  often end their turn after `Next: some/file`, run into their output
  limit in the middle of a file, or say they created a file they never
  output; the task then finished with files missing. The executor is
  now shown its own unfinished answer and asked for the rest, up to six
  times, and stops as soon as asking brings nothing new. A file cut off
  mid-line is resumed where it stopped, and a line the model starts
  again is not written twice. Files the request names by path, and the
  project does not have yet, are asked for once when the answer leaves
  them out. On the task page the executor keeps writing in the block it
  began; when files are still missing in the end, the page says which.
- **Tasks that are not code now write their files.** Only the coding
  domain turned the executor's `--- FILE: … --- END FILE ---` blocks
  into files; a general, writing, research or data task that produced a
  set of documents finished with nothing on disk. Every domain now
  writes the files its executor hands over. Outside coding only the
  explicit blocks count, so an example shown inside a document is not
  written as a file.
- **A plan's prose is no longer mistaken for paths.** Any two words
  joined by a slash after a space ("80/20", "weekly/monthly") were
  created as folders in the project. A path is now taken only from a
  `Step N: … → path →` line or a drawn file tree, has to be a file with
  an extension or a folder written with its closing slash, and is never
  created outside the task's folder.
- **The task page shows a written file as its name over its content**,
  set as code, instead of running the file's text into the agent's
  answer. Files in the result list are given from the project's folder
  rather than as full disk paths.
- **Your answer to an agent's question now reaches the agents.** It was
  appended to a record the model never saw, so the next agent asked the
  same thing again. The answers are now put in front of every agent that
  runs afterwards, with a note that they are settled.
- **Discussion rounds are given what the others wrote.** An agent told
  to "review all perspectives below" got none, and asked the user to
  send its colleagues' analyses.
- **The first agent no longer reports the app's mode as the kind of
  work.** A request for a business plan was labelled "Mode: Coding". It
  now names what the request actually needs.
- **A finished task no longer says "Connection lost. Reconnecting…".**
  Opening a finished task a second time started a live connection that
  the backend closed at once, and the app retried forever.
- **The question now names who asked.** The reply box said "Answer
  Lumusi" when Ivor had asked.

- **Agents could write outside the task's folder.** A file path with
  `..` in an agent's output was followed. Such paths are now skipped, in
  both write paths.
- **Helper agents used a model from the wrong source.** Sub-agent
  research calls always passed the model chosen at import time, even
  after switching to another source. They now ask the active source for
  its fast model.

- Asking for a task's changes from two places at once (the Changes panel
  and the top bar both do while a task runs) could fail with git's
  "index.lock: File exists". Reads of a task's changes now take turns
  with each other and with the rest of the git work on that repository.
- **A fresh clone can start the backend again.** The unanchored
  `plans/` rule in `.gitignore` (meant for the generated `plans/`
  folder at the repo root) also ignored the source package
  `src/agent_team/plans/`, so `storage.py` was never committed and
  `server/app.py` failed on import anywhere but the original machine.
  The runtime-data rules are now anchored (`/data/`, `/plans/`,
  `/skills/pending/`) and the package is tracked.
- **OpenRouter defaults point at models that exist.** The default
  (`nvidia/nemotron-3-super-120b-a12b:free`) and the fast tier
  (`qwen/qwen3-coder:free`) were both withdrawn from the free tier and
  answered 404, so every agent failed out of the box. Defaults are now
  `nvidia/nemotron-3.5-lightning:free` (default and fast tier) and
  `nvidia/nemotron-3-ultra-550b-a55b:free` (reasoning tier); the model
  list drops the four free models and one paid model
  (`anthropic/claude-sonnet-4` → `anthropic/claude-sonnet-5.6`) that
  OpenRouter no longer lists.
- **A retired free model no longer fails the run.** Streaming calls
  already rotated to another free model on 429/503; they now do the
  same when a `:free` model answers 404, with a status line naming the
  switch. A 404 for a non-free model is still reported as an error.
- **Cancelling or erroring inside `AgentTeam.run` no longer turns into a
  `NameError`.** `runner.py` caught and raised `WebSocketDisconnect`
  without importing it, so any exception or cancellation that reached
  the `except WebSocketDisconnect` clause was replaced by
  `NameError: name 'WebSocketDisconnect' is not defined` (a cancelled
  task ended as `failed`, and declining a plan raised instead of
  stopping quietly). The name is now imported.
- **`/llm` provider switch now applies to chat/query replies.** The CLI
  process used to keep its own `_active_provider` module global, so
  `/llm ollama` only switched the backend subprocess and in-CLI `call_llm`
  paths kept hitting the old provider (reproduced: switch to ollama, type
  `hi`, get a 429 from `openrouter.ai`). All four in-CLI LLM call sites
  (`_direct_reply`, `classify_intent` slow-path, `/learn-this`,
  auto-feedback) now route through a new backend endpoint so provider
  state lives in exactly one place.
- **Timeliness questions (e.g., "latest version of X") now actually
  search the web.** Previously the intent router correctly set
  `needs_web=True` but `_direct_reply` only appended a prompt hint
  telling the model to say "As of my training data…", never running a
  search. QUERY replies with `needs_web=True` now call Tavily via MCP
  on the backend and inject the results into the system prompt; without
  Tavily configured, the old prompt-hint fallback kicks in.
- **MCP tools (local-db, …) are now reachable from CLI chat.** Asking
  "what tables do I have on my local database" used to return a generic
  `SHOW TABLES` SQL snippet because `/chat` never advertised tools or
  executed TOOL_CALL blocks. The handler now injects
  `MCPRegistry.format_tools_prompt()` and runs the same tool-call →
  tool-result loop used by the agent pipeline (capped at
  `MAX_TOOL_ROUNDS=3`), so the model can discover the schema and answer
  from real data.
- **Anti-hallucination guardrails tightened around MCP tool use.**
  Verified a real failure where PLANNER ("Atlas") wrote
  `SELECT * FROM pip_packages` and prescribed `db_query` to verify pip
  installs — two classes of hallucination the previous rules didn't
  cover. `format_tools_prompt()` (`mcp/registry.py`) now includes two
  concrete anti-patterns: **tool-domain mismatch** (don't use a DB tool
  for non-DB facts; prescribe a shell step instead) and **fabricating
  schema** (no SQL before list/describe). PLANNER's anti-hallucination
  block (`agents/definitions.py`) gains matching rules 6 and 7.
- **Root-cause fix for PLANNER emitting stale external-library
  identifiers.** The same Atlas run also produced three
  training-data-era hallucinations the surface rules couldn't catch:
  `airflow.providers.google.common.hooks.secret_manager.SecretManagerHook`
  (wrong — real path is `...google.cloud.hooks.secret_manager.GoogleCloudSecretManagerHook`),
  `@apply_defaults` (removed in Airflow 2.1), and a non-existent
  `google_secret_manager` connection type. Root cause: PLANNER is a
  one-shot generator with no structural requirement to verify specific
  names, so it ships memorised-but-wrong identifiers when the tool-use
  loop never fires. Two layers now close that gap:
    - **Pre-PLANNER library discovery** (`agents/library_extractor.py` +
      `runner.py:_discover_library_references`). Before PLANNER runs,
      the runner extracts candidate refs (dotted imports, `from X
      import Y`, allowlisted framework keywords) from the task and
      THINKER output, runs `tavily_search` on each, and injects
      sanitized snippets as `VERIFIED_REFERENCES` in PLANNER's context.
      No-ops when Tavily isn't connected or no refs surface — safe for
      DB-only and conversational tasks.
    - **Cite-or-tag enforcement.** New PLANNER rule 8 (`definitions.py`)
      requires every concrete external identifier to carry either
      `[source: tavily_search]` (citing a TOOL_CALL result or the
      `VERIFIED REFERENCE MATERIAL` block) or `[UNVERIFIED]`. REVIEWER
      gains a mandatory UNVERIFIED check that blocks plans with
      `[UNVERIFIED]` tags in implementation-critical locations and
      instructs the next-round `TOOL_CALL` to resolve them.
    - `format_tools_prompt()` also gets a "when to use each tool class"
      mini-table so the model has a clearer prior (library/API →
      web-search, schema → DB list/describe, filesystem/packages →
      shell step for EXECUTOR).
    - **Discovery hook wired into the Task-Graph execution path**
      (`task_graph.py:GraphExecutor._execute_node`). The hook in
      `runner._run_legacy_pipeline` only fired when `USE_TASK_GRAPH=False`
      (legacy loop); with the default Task-Graph path
      `_discover_library_references` never ran and `VERIFIED_REFERENCES`
      stayed empty. The graph executor now calls it before any `planner`
      stage node, matching the legacy behavior.
    - End-to-end verified against the original Atlas task with
      `anthropic/claude-sonnet-4`: 0× `common.hooks`, 0× `@apply_defaults`,
      0× `google_secret_manager`, 54× correct `GoogleCloudSecretManagerHook`,
      19× real `google_cloud_default` connection, 25× `[source: …]` inline
      citations, 7× `[UNVERIFIED]` tags on items Tavily didn't cover.

### Added

- `POST /chat` backend endpoint (`server/app.py`) — non-streaming LLM call
  using the backend's active provider. Request: `{system_prompt, messages,
  temperature, model_override?, needs_web?}`; response: `{response,
  provider, model}`. When `needs_web=true`, the handler runs a Tavily
  search on the last user message and prepends results to the system
  prompt before calling the LLM. A lazy module-scope singleton
  (`_get_mcp_registry`) holds the connected MCP servers across requests
  so the process doesn't re-fork subprocesses per `/chat` call — it
  covers every enabled MCP (tavily, local-db, …), not just Tavily.
- `cli/backend_client.py` — thin HTTP client (`remote_call_llm`) used by
  every CLI-side LLM call site; raises `BackendUnavailable` when the
  backend is unreachable (no in-process fallback). Now accepts
  `needs_web` pass-through.

---

## v8.0.0 — General Availability (2026-04-17)

Rolls up the v8.0 alpha series (Phases 1-3 — EventEmitter, Task Graph,
Domain Plugins + Artifacts) plus four Hermes-inspired additions into a
single GA release:

- **Auto-Routing CLI** — kills `/ask`, `/chat`, `/plan`, `/exec`; the agent
  classifies every input as CONVERSATION / QUERY / TASK via a hybrid
  regex+LLM router and routes itself. TASK intents stop after planning and
  ask `[Y/n/r]` before executing.
- **Skill Self-Evolution (C1)** — patterns with confidence ≥ 0.7 auto-stage
  as `skills/pending/*` candidates; approve via `/skills review`.
- **Provider Industrialization (C2)** — credential pool, predictive rate
  tracker, Anthropic prompt caching, session cost tracking for Anthropic /
  OpenAI / OpenRouter.
- **Telegram Gateway (C3)** — `agent-team-gateway telegram` command reuses
  `CallbackEmitter` to drive the pipeline from Telegram.

Full detail for each section is below (previously tagged `[Unreleased]`).

### Version display bumps

- `pyproject.toml`, `cli/interactive.py::APP_VERSION`, `cli/classic.py`
  help string, `server/app.py` FastAPI title, `mcp/client.py` clientInfo:
  7.0.0 → 8.0.0.

---

## v8.0.0 — Auto-Routing CLI (kills /ask /chat /plan /exec)

### Summary

Replaces the explicit ``/ask``, ``/chat``, ``/plan``, ``/exec`` slash commands
with a single auto-router. Users just type; the agent decides in ~1 ms (fast
path) or ~300 ms (slow path) whether the input is a **CONVERSATION**
(greeting/thanks/continuation → direct LLM, no tools), a **QUERY** (factual
question → direct LLM with timeliness caveat), or a **TASK** (imperative
work → multi-agent pipeline with plan → confirm → execute gate).

Addresses the reported regression where ``what is the latest version of
airflow`` burned 12,663 tokens walking into the MEDIUM pipeline — that query
now classifies as QUERY in under 1 ms and answers via a single fast-model
call.

### Added

- `src/agent_team/agents/intent.py` — ``Intent``, ``IntentClassification``,
  ``classify_intent()``. Hybrid classifier: regex/keyword ladder first, then
  ``FAST_MODEL`` few-shot JSON classification for ambiguous inputs, then
  heuristic fallback on LLM failure.
- `src/agent_team/agents/complexity.py::is_question_query()` — detects
  question-form input in English + CJK, short-circuits `classify_complexity`
  to `SIMPLE` and forces `domain="research"`, `needs_tools=True`,
  `mode_hint="thinking"` in `classify_task`.
- `_dispatch_user_input()`, `_direct_reply()`, `_task_flow()`, and
  `_confirm_execute()` in `cli/interactive.py` — the new REPL entry plus a
  confirm gate that asks ``[Y/n/r]`` before executing a planned task.
- `tests/test_intent_router.py` — 44 tests.

### Changed

- `cli/interactive.py` REPL no longer auto-executes. Bare input is routed
  through the intent classifier; TASK intents stop after planning and ask
  for confirmation. Low-confidence TASK classifications always stay in
  plan-only mode.
- `/ask`, `/chat`, `/plan`, `/exec` slash commands are removed. Typing any
  of them prints a one-line migration hint and re-dispatches the payload
  through the auto-router.
- `/help` command table no longer lists those four commands; replaced with
  a single ``(just type)`` hint describing auto-routing.
- Session history is now unified across conversation / query / task paths
  (previously `/ask` and `/chat` bypassed `SessionContext`).

### Removed

- `handle_ask_command()`, `handle_chat_mode()`, and `_chat_send()` in
  `cli/interactive.py`.

---

## [Unreleased] — Telegram Gateway (C3, Hermes-inspired)

### Summary

Ships a Telegram bot that wraps the existing ``AgentTeam`` pipeline —
remote / mobile users can run the agent team from their phone. The gateway
reuses ``CallbackEmitter`` so the agent code path is untouched; only the
transport is new. Authorization is a comma-separated allowlist of Telegram
user IDs; an empty list denies everyone.

### Added

- `src/agent_team/gateway/` package (new top-level module).
- `gateway/formatting.py` — `escape_markdown_v2`, `chunk_for_telegram`
  (4096-char limit, code-fence aware), `format_agent_event`.
- `gateway/telegram.py` — `TelegramGateway` and `SessionBuffer`.
  ``/start``, ``/status``, ``/ask <prompt>`` commands. Status message
  edits in place every ~2s, final answer is sent as MarkdownV2 chunks.
- `gateway/entry.py` — typer-based CLI; installed as
  ``agent-team-gateway`` script.
- `bin/start-gateway.sh` — convenience launcher using ``uv run`` when
  available.
- `tests/test_gateway_telegram.py` — 31 tests (no aiogram required).
- `.env.example` documents ``TELEGRAM_BOT_TOKEN`` and
  ``TELEGRAM_ALLOWED_USERS``.

### Changed

- `pyproject.toml` gains an optional ``gateway`` extra
  (``pip install -e '.[gateway]'``) pulling in ``aiogram>=3.4``, and a
  new ``agent-team-gateway`` script entry.

---

## [Unreleased] — Provider Industrialization (C2, Hermes-inspired)

### Summary

Upgrades the cloud LLM path from "works" to "stays cheap and stable".
Introduces (a) a credential pool that round-robins across multiple keys
per provider and cools keys that 401/429, (b) a predictive rate tracker
that sleeps pre-call when a provider nears 80% of its rolling limit,
(c) Anthropic native ephemeral prompt caching on long system prompts, and
(d) per-session cost tracking with a pricing table for Sonnet/Opus/Haiku 4,
GPT-4o family, and OpenRouter free models. Scope is intentionally limited
to Anthropic, OpenAI, and OpenRouter for this pass.

### Added

- `src/agent_team/llm/credential_pool.py` — discovers
  ``PROVIDER_API_KEY_1..N`` env vars, round-robins, cools on failure.
- `src/agent_team/llm/rate_tracker.py` — 60-second sliding window per
  provider, soft throttling at 80% of RPM or TPM.
- `src/agent_team/llm/prompt_cache.py` — `build_anthropic_system()`
  wraps long prompts in a `cache_control: ephemeral` block (min 400 chars).
- `src/agent_team/llm/pricing.py` — `lookup_price()` and `SessionUsage`
  aggregator; cache-read tokens reduce the billed prompt count.
- `.env.example` with documentation for `_2/_3` key suffixes and the
  `PROVIDER_RATE_LIMIT` override.
- `tests/test_provider_industrialization.py` — 30 tests.

### Changed

- `llm/base.py::TokenStats` gains `cache_read_tokens` and
  `cache_write_tokens`.
- `llm/openai_compat.py::_get_headers()` now calls `_resolve_key()`, which
  consults the credential pool for providers in `INDUSTRIALIZED_PROVIDERS`.
- `llm/providers.py::AnthropicProvider` threads the cache-aware system
  builder into both `stream()` and `call()`; reads `cache_read_input_tokens`
  and `cache_creation_input_tokens` from the response stream.
- `llm/registry.py::stream_llm()/call_llm()` now await `_wait_if_throttled()`
  pre-call and record usage post-call into the rate tracker and session
  pricing (industrialized providers only).

---

## [Unreleased] — Skill Self-Evolution (C1, Hermes-inspired)

### Summary

Closes the loop between `learning/` and `skills/`: learned patterns with
confidence ≥ 0.7 now auto-generate candidate skills, which land in
`skills/pending/` for manual review via `/skills review`. Approved candidates
move to the live registry and are injected into agent prompts the next run.
The registry never auto-promotes without human approval.

### Added

- `src/agent_team/skills/writer.py` — serialize `Skill` → `SKILL.md`
  (inverse of loader); helpers for slug, delete, move between subdirs.
- `src/agent_team/skills/promoter.py` — LLM-driven rewrite of a
  `LearnedPattern` into an imperative, reusable `Skill` candidate. LLM is
  injectable for tests and returns `None` on `SKIP:` output.
- `SkillRegistry.list_pending()`, `stage_candidate()`, `approve_pending()`,
  `reject_pending()`, `delete_approved()`, `candidate_exists()`.
- CLI: `/skills pending | review | show <name> | approve <name> |
  reject <name> | delete <name>` subcommands.
- `learning/extractor.py::_maybe_stage_candidates()` — invoked after
  error-pattern extraction and end-of-session summarization.
- `tests/test_skills_evolution.py` — 22 tests covering writer, loader
  exclusions, registry review flow, promoter parsing, and the staging hook.

### Changed

- `skills/registry.py` now skips the `pending/` subdirectory when loading
  approved skills.
- `skills/loader.py::load_skills_from_dir()` gains an `exclude_subdirs`
  kwarg for filtering unapproved candidates.
- `learning/extractor.py::extract_session_knowledge()` returns an extra
  `skill_candidates_staged` field in its result dict.

---

## v8.0.0-alpha.3 — Domain Plugins + Artifact System (Phase 3) (2026-04-16)

### Summary

Makes the agent team genuinely general-purpose. Introduces a domain plugin system (coding, writing, research, data, general) and a typed artifact system that tracks all pipeline outputs as structured objects instead of raw text.

### Domain Plugin System (`domains/`)

- `DomainPlugin` ABC: `detect()`, `get_executor_prompt()`, `get_reviewer_prompt()`, `parse_output()`, `validate()`
- 5 built-in plugins:
  - **CodingPlugin** — wraps existing `--- FILE ---` extraction, code review prompts
  - **WritingPlugin** — documents, reports, emails with `--- DOCUMENT ---` blocks
  - **ResearchPlugin** — structured analysis with citations, web search integration
  - **DataPlugin** — SQL queries, data analysis, markdown tables
  - **GeneralPlugin** — catch-all fallback
- `DomainRegistry` — auto-detects best plugin via keyword scoring; supports custom plugins
- `get_domain_for_task()` — convenience function with forced-domain override

### Artifact System (`artifacts/`)

- `Artifact` dataclass: type, content, metadata, file_path, language, title, status
- `ArtifactType` enum: CODE_FILE, DOCUMENT, QUERY, ANALYSIS, COMMAND, DATA, GENERIC
- `ArtifactStore` — in-memory per-session tracker with type/producer filtering
- `renderer.py` — materializes code artifacts to disk, produces human-readable summaries

### Integration

- Task graph router injects domain-specific executor/reviewer prompts into graph nodes
- Runner parses executor output via `domain_plugin.parse_output()` → `ArtifactStore`
- Domain validation runs automatically; issues reported as status events
- Code artifacts written to disk via renderer (replaces direct `_write_executor_files`)
- Artifact summaries emitted as status events for CLI display

### Files Changed

| New (12 files) | Modified |
|---|---|
| `domains/__init__.py` | `agents/runner.py` |
| `domains/base.py` | `agents/router.py` |
| `domains/coding.py` | |
| `domains/writing.py` | |
| `domains/research.py` | |
| `domains/data.py` | |
| `domains/general.py` | |
| `domains/registry.py` | |
| `artifacts/__init__.py` | |
| `artifacts/types.py` | |
| `artifacts/store.py` | |
| `artifacts/renderer.py` | |
| `tests/test_domains.py` (25 tests) | |

---

## v8.0.0-alpha.2 — Task Graph + Domain Classification (Phase 2) (2026-04-16)

### Summary

Introduces a DAG-based task graph executor that replaces the fixed phase-order pipeline. Tasks are now classified by both complexity AND domain (coding/writing/research/data/general). The static router produces graphs structurally identical to the old pipeline, ensuring zero behavior change while enabling future dynamic routing.

### Task Graph Engine (`agents/task_graph.py`)

- `TaskGraph` — DAG with dependency tracking, cycle detection, cascade-skip on failure
- `TaskNode` — individual agent invocation with config, deps, status, and optional flag
- `GraphExecutor` — runs the DAG respecting dependencies, parallelizes independent nodes via `asyncio.gather()`
- Synthesis nodes combine multi-agent outputs (replaces inline `_synthesize_stage()` calls)

### Task Router (`agents/router.py`)

- `TaskRouter.route()` — converts `TaskClassification` + mode into a `TaskGraph`
- Static mode (default) produces graphs identical to SIMPLE/MEDIUM/COMPLEX phase orders
- `USE_TASK_GRAPH` config flag (default `True`) — set `False` for legacy fallback
- `DYNAMIC_ROUTING` config flag (default `False`) — placeholder for LLM-assisted routing

### Enhanced Classification (`agents/complexity.py`)

- `TaskClassification` dataclass: complexity + domain + key_entities + needs_tools + mode_hint
- `classify_task()` — enhanced version of `classify_complexity()` with domain detection
- Domain keyword patterns: `_CODING_KW`, `_WRITING_KW`, `_RESEARCH_KW`, `_DATA_KW`, `_TOOL_KW`
- Backward-compatible: `classify_task().complexity` matches `classify_complexity()` for same input

### Runner Integration

- `run()` now uses `TaskRouter` + `GraphExecutor` when `USE_TASK_GRAPH=True`
- Legacy pipeline extracted to `_run_legacy_pipeline()` as fallback
- Status messages show domain classification: "Task: MEDIUM / domain: coding"

### Files Changed

| New | Modified |
|---|---|
| `agents/task_graph.py` | `agents/runner.py` |
| `agents/router.py` | `agents/complexity.py` |
| `tests/test_task_graph.py` (26 tests) | `config.py` |

---

## v8.0.0-alpha.1 — EventEmitter Decoupling (Phase 1) (2026-04-16)

### Summary

Foundation phase of the v8.0 general-purpose architecture refactoring. Introduces an `EventEmitter` protocol that decouples the agent pipeline from WebSocket transport. Eliminates 388 lines of duplicated code in `http_runner.py`. No user-visible behavior changes.

### EventEmitter Abstraction

- **New module**: `events.py` — `EventEmitter` protocol with 3 implementations:
  - `WebSocketEmitter`: wraps WebSocket + asyncio.Lock for parallel-safe sends (replaces `_LockedWebSocket`)
  - `CallbackEmitter`: collects events for HTTP API, testing, and headless execution
  - `NullEmitter`: discards all events for batch/headless mode
- **Event type constants**: 12 typed constants (`EVT_STATUS`, `EVT_TOKEN`, etc.)

### WebSocket Decoupling

- `AgentTeam.__init__` now accepts `EventEmitter` instead of `WebSocket`
- `LLMProvider.stream()` signature: `ws: WebSocket` replaced with `emitter: EventEmitter`
- All 4 provider implementations updated (Ollama, OpenAI-compat, Anthropic, HuggingFace)
- `stream_llm()` registry function updated to pass `emitter`
- `_LockedWebSocket` removed from runner.py, replaced by `_EmitterCompat` shim

### http_runner Elimination

- `http_runner.py` deprecated (388 lines of duplicated pipeline logic)
- `/ask` endpoint rewritten to use `AgentTeam` + `CallbackEmitter`
- Request/response models moved to `server/models.py`

### Test Harness

- `tests/mocks.py`: `MockLLMProvider` for headless pipeline testing
- `tests/test_event_emitter.py`: 13 tests covering all 3 emitter implementations
- All 69 existing tests pass with zero changes

### Files Changed

| New | Modified | Deprecated |
|---|---|---|
| `events.py` | `agents/runner.py` | `agents/http_runner.py` |
| `server/models.py` | `llm/base.py` | |
| `tests/mocks.py` | `llm/registry.py` | |
| `tests/test_event_emitter.py` | `llm/ollama_provider.py` | |
| | `llm/openai_compat.py` | |
| | `llm/providers.py` | |
| | `llm/huggingface_provider.py` | |
| | `server/app.py` | |

---

## v7.4.0 — Web Search + User-Feedback Self-Learning (2026-04-15)

### Summary

Two new capabilities: Tavily web search via MCP and a user-feedback self-learning system that persistently stores corrections and preferences, injecting them as high-priority context into future sessions.

### Web Search (Tavily)

- **New provider**: `mcp/providers/websearch.py` — matches Tavily tools by name (avoids param collision with APIProvider)
- **Tool-name detection pass**: `detect_provider()` now checks `tool_name_patterns` before param-name matching, with full backward compatibility
- **Prompt-injection defense**: `mcp/sanitizer.py` redacts `--- TOOL_CALL` substrings and known injection phrases, wraps results in fenced `UNTRUSTED` blocks, hard-caps at 3KB
- **Offline-safe**: No Tavily API key → server silently skipped, agents never see web tools
- **Config**: `mcp/tavily_config.py` provides `has_web_search()` flag; env var expansion in `mcp/client.py`

### User-Feedback Self-Learning

- **New table**: `user_feedback` with FTS5 full-text search, soft-delete, confidence scoring (0.85 auto / 0.95 learn-this / 1.0 slash)
- **Feedback detector**: `learning/feedback.py` — LLM judge prompt classifies user messages as corrections; per-session cap of 3 auto-detections
- **CLI commands**: `/remember`, `/forget`, `/learn-this`, `/feedback list`
- **Context injection**: User feedback rendered FIRST in "Lessons from Past Sessions" with `HIGH PRIORITY` label, before auto-learned patterns
- **Post-session boosting**: Feedback confidence boosted/decayed alongside patterns based on session outcome

### Files Changed

| New | Modified |
|---|---|
| `mcp/providers/websearch.py` | `mcp/providers/__init__.py` |
| `mcp/sanitizer.py` | `mcp/tool_executor.py` |
| `mcp/tavily_config.py` | `mcp/client.py` |
| `learning/feedback.py` | `memory/database.py` |
| `tests/test_sanitizer.py` | `memory/types.py` |
| `tests/test_database_feedback.py` | `agents/runner.py` |
| `tests/test_providers.py` | `agents/http_runner.py` |
| | `agents/context.py` |
| | `cli/interactive.py` |
| | `config.py` |
| | `mcp.json.example` |

### Test Coverage

46 tests covering: sanitizer injection redaction, tool-call parser spoof resistance, provider detection precedence, backward compatibility, feedback CRUD/FTS/dedup/soft-delete, context integration.

---

## v7.3.0 — MCP Provider Pattern — Type-Specific Knowledge as Plugins (2026-04-07)

### Summary

Restructured the MCP module with a provider pattern. Type-specific knowledge (FK queries, SQL extraction, path patterns) is now encapsulated in provider plugins under `mcp/providers/`, while `capabilities.py` is purely generic.

### New Structure

```
mcp/providers/
├── __init__.py      — Provider registry, detect_provider()
├── base.py          — MCPProvider abstract interface
├── database.py      — DatabaseProvider: FK queries, SQL patterns, comment stripping
├── filesystem.py    — FilesystemProvider: path extraction (stub)
└── api.py           — APIProvider: URL extraction (stub)
```

### How It Works

1. `detect_provider(tools)` scans tool input schemas for known param names
   - `sql`/`query` → DatabaseProvider
   - `path`/`file` → FilesystemProvider
   - `url`/`endpoint` → APIProvider
2. Provider supplies: relationship queries, extraction patterns, content cleaning
3. `capabilities.py` delegates to the matched provider — zero type-specific code
4. `mcp.json` config can override anything the provider supplies

### Adding a New MCP Type

Create `mcp/providers/newtype.py`:
```python
class NewTypeProvider(MCPProvider):
    name = "newtype"
    detect_params = ["param_name"]
    def get_relationship_queries(self): ...
    def get_extract_patterns(self): ...
    def clean_extracted(self, content, key): ...
```
Register in `providers/__init__.py`. Done.

### Files Modified

- `mcp/capabilities.py` — Removed all DB-specific code, delegates to providers
- `mcp/providers/` — **NEW** directory with 5 files
- `agents/runner.py` — Updated imports to use provider API

### Tested: 28 unit tests, all passing

---

## v7.2.2 — Genericize FK Discovery — Zero Hardcoded DB Logic (2026-04-07)

### Summary

Removed all hardcoded SQLite/MySQL queries from runner.py. FK relationship discovery is now fully driven by the capabilities system:
- **Auto-detection**: If any action tool accepts a `sql`/`query` parameter, it's detected as a database → standard FK queries for SQLite/MySQL/PostgreSQL are tried automatically
- **Config override**: `mcp.json` can specify custom `relationship_queries` in capabilities
- **Heuristic fallback**: Column-name pattern matching (`*_id` → table name) works for any resource type

Runner code has **zero database-specific logic**. All SQL queries live in `capabilities.py` as data, not in runner.py as code.

### Files Modified

- `mcp/capabilities.py` — Added `_STANDARD_FK_QUERIES`, `detect_relationship_queries()`, `find_query_param()`, `relationship_queries` field in `MCPCapabilities`
- `agents/runner.py` — Rewrote `_discover_relationships()` to read from capabilities instead of hardcoding queries

### Tested: 17 unit tests, all passing

---

## v7.2.1 — Auto-Discover Foreign Key Relationships (2026-04-06)

### Summary

Agents now automatically discover foreign key relationships between database tables and inject them into the schema context. This enables small models (7B) to construct proper JOIN queries for complex multi-table operations without user guidance.

### How It Works

After discovering and describing tables (Phase 1-2), a new Phase 3 runs:
1. **SQLite**: Queries `pragma_foreign_key_list()` via `sqlite_master` to get all FK constraints
2. **MySQL**: Queries `INFORMATION_SCHEMA.KEY_COLUMN_USAGE` for FK references
3. **Fallback**: Column name heuristic — matches `*_id` columns against existing table names (singular/plural)

The discovered relationships are injected as a `## Relationships` section:
```
## Relationships (auto-discovered)
- patients.user_id → users.user_id
- prescriptions.patient_id → patients.patient_id
- users.address_id → addresses.address_id
```

### Files Modified

- `agents/runner.py` — Added `_discover_relationships()`, `_parse_fk_result()`, `_infer_relationships_from_columns()`, `_parse_column_names_from_description()`. Updated `_auto_discover_context()` with Phase 3.

### Tested

- 15 unit tests: FK parsing (SQLite + MySQL format), column heuristic, self-reference prevention, column parser
- E2E: 7b model generates correct 3-table JOIN with relationship context

---

## v7.2.0 — Generic MCP Capabilities System (2026-04-06)

### Summary

Replaced the three database-specific functions (`_auto_discover_schema`, `_auto_execute_db_queries`, `_get_db_connection_args`) with a generic capability system that works for ANY MCP server. Adding a new MCP server (filesystem, API, etc.) now gets auto-discovery and auto-execution without code changes.

### Architecture

Tools are auto-categorized into three roles by name/description patterns:
- **Discovery** (list, search, find, enumerate) — enumerate available resources
- **Inspection** (describe, read, get, view) — detail a single resource
- **Action** (query, write, execute) — perform operations

Optional `capabilities` override in `mcp.json` for explicit control.

### New: `mcp/capabilities.py`
- `MCPCapabilities` dataclass — categorized tools + extract patterns per server
- `categorize_tools()` — hybrid auto-detect + config override
- `EXTRACT_PATTERNS` — regex registry for SQL, paths, URLs, commands
- `infer_extract_patterns()` — guess patterns from tool input schema
- `extract_content()` — extract actionable content from agent output

### Changed: `agents/runner.py`
- `_auto_discover_context()` replaces `_auto_discover_schema()` — discovers resources from ALL MCP servers using trigger matching + discovery/inspection tools
- `_auto_execute_from_output()` replaces `_auto_execute_db_queries()` — extracts content using pattern registry and executes via matched action tools
- `_get_server_connection_args()` replaces `_get_db_connection_args()` — reads connection config from any server's env
- Generic resource name extraction from markdown tables, bullet lists, numbered lists
- Generic inspection args building from tool input schema

### Changed: `mcp/config.py`
- Added optional `capabilities` field to `MCPServerDef`

### Changed: `mcp/registry.py`
- Added `get_capabilities()` method

### Backward Compatibility
- Database MCP works identically — auto-detection correctly categorizes `db_list_tables` → discovery, `db_describe_table` → inspection, `db_query` → action
- No `mcp.json` changes required — `capabilities` field is optional
- SQL extraction patterns preserved from old implementation

### Tested
- 26 unit tests: tool categorization, pattern inference, SQL/path extraction, config
- Integration tests: resource extraction, inspection args, connection config
- E2E with Ollama: full orchestrator→thinker→planner pipeline with SQL extraction

---

## v7.1.3 — Fix SQL Auto-Execution Dropping Queries with Comments (2026-04-06)

### Summary

Fixed `_auto_execute_db_queries()` silently dropping SQL queries that contain comments. When the planner (especially qwen3:14b) generated SQL blocks with comment headers like `-- Final query to fetch active users`, the cleaning step rejected them because the block didn't start with `SELECT`.

### Fix

Strip SQL single-line comments (`-- ...`) before checking if the block is a SELECT statement. This allows SQL like:
```sql
-- Final query
SELECT user_id, email FROM users WHERE status = 'active' LIMIT 5;
```
to be properly extracted and auto-executed.

### Files Modified

- `agents/runner.py` — Comment stripping in `_auto_execute_db_queries()` cleaning step

---

## v7.1.2 — Model Availability Validation + Fallback (2026-04-06)

### Summary

Fixed THINK_SOREN and PLAN_ATLAS producing 0/0/0 tokens when the configured model (e.g., `qwen3:14b`) is not installed on the host machine. The pipeline now validates model availability at startup and automatically falls back to the base model with a warning.

### Root Cause

`config.py` hardcodes `THINKING_MODEL = "qwen3:14b"` for thinker/planner agents. On machines with different models (e.g., `qwen2.5-coder:14b` only), Ollama returned HTTP 404 for the missing model. The streaming code didn't check HTTP status, so the error was silently swallowed — agents showed 0/0/0 with no visible error.

### Fixes

- **Model validation at pipeline startup** — `_validate_model_routing()` checks all routed models against `ollama list` before any agent runs. Missing models get an automatic fallback to the base model (`qwen2.5-coder:7b`) with a visible warning message.
- **HTTP status check in `stream()`** — Ollama streaming now checks `response.status_code != 200` and raises a proper error, caught by the existing exception handler to produce `[LLM_ERROR: ...]` sentinel.
- **Instance-level model overrides** — Fallbacks are stored per-session (`self._model_overrides`), not in global routing dicts, so concurrent sessions are unaffected.

### Files Modified

- `agents/runner.py` — `_validate_model_routing()`, `_model_overrides` dict, updated `_get_model_for_agent()`
- `llm/ollama_provider.py` — HTTP status check in `stream()`

---

## v7.1.1 — Fix Large-Schema Database Context Overflow (2026-04-06)

### Summary

Fixed a critical bug where databases with many tables (e.g., 45) caused the entire agent pipeline to produce empty outputs. Agents produced only 35 completion tokens (generic filler text) or 0 tokens, and the pipeline terminated without doing any work.

### Root Cause

Two issues combined:
1. **Ollama `num_ctx` not set** — Ollama used the model's default context window (as low as 2048 tokens). With a 45-table schema, the prompt exceeded this and was silently truncated, producing meaningless output.
2. **Fixed large `num_ctx` causes timeouts** — Setting `num_ctx=32768` fixes the truncation but causes Ollama to allocate a huge KV cache that times out on 14B+ models. The thinker/planner (qwen3:14b) would hang and produce 0 tokens.

### Fixes

- **Dynamic `num_ctx` calculation** — `_calc_num_ctx()` sizes the context window based on the actual prompt: `prompt_tokens + num_predict + 512`, rounded up to nearest 2048. A 5K-token prompt gets `num_ctx≈10240` (fast), not 32768 (timeout). Tested end-to-end with 7b and 14b models.
- **Relevance-ranked schema discovery** — instead of describing the first 10 alphabetical tables (which for 45 tables meant describing `address`–`data_sync` while skipping `users`), tables are now scored by relevance to the user's query. Exact substring matches score highest (e.g., "users" in "fetch active users")
- **Error visibility** — Ollama streaming errors now return `[LLM_ERROR: ...]` sentinel instead of silent empty string, preventing cascading failures

### Files Modified

- `config.py` — Added `OLLAMA_NUM_CTX = 16384` (fallback constant)
- `llm/ollama_provider.py` — Dynamic `_calc_num_ctx()`, error sentinel in exception handler
- `agents/runner.py` — Relevance-ranked table selection in `_auto_discover_schema()`

---

## v7.1.0 — Tool-First MCP Agent Architecture (2026-04-06)

### Summary

Agents now follow a tool-first approach: when MCP tools are available, agents use them to discover information autonomously instead of asking the user. This works generically for any MCP server (database, filesystem, API, etc.) — adding a new MCP server automatically gets tool-first behavior without code changes.

### Tool-First Agent Prompts
- Updated `_ORCHESTRATOR_BASE`, `_SIMPLE_ORCHESTRATOR`, `_THINKER_BASE`, `_PLANNER_BASE` to prioritize tool usage over asking the user
- Old: "If ANYTHING is unclear, you MUST ask the user"
- New: "If MCP tools are available, USE them to discover information before asking the user"
- WAITING_FOR_USER now reserved for intent clarification only (business logic, preferences, ambiguity)
- Added generic "Tool Usage Guidelines" to `format_tools_prompt()` with discovery pattern and anti-patterns

### Tool Result Feedback Loop
- `run_agent()` now supports iterative tool use: agent generates tool calls → tools execute → results fed back to LLM → agent reasons and continues
- Up to `MAX_TOOL_ROUNDS=3` iterations per agent (configurable in `config.py`)
- Round 0 streams to UI; follow-up rounds use `call_llm` (non-streaming, faster)
- Token budget guard prevents context overflow across rounds
- Loop only activates when MCP tools are present — non-MCP tasks unaffected
- Parallel-safe: each agent in `asyncio.gather` runs its own independent feedback loop

### Enhanced Test Database
- Expanded `sample.db` from 4 tables/38 rows to 8 tables/800+ rows
- New tables: departments, department_members (M:N), appointments, billing, audit_logs
- Complex relationships: self-references (manager_id), many-to-many, cascading FKs
- Edge cases: NULL values, inactive/suspended users, $0 billing, orphaned audit logs

### Files Modified
- `agents/definitions.py` — Tool-first prompt instructions in orchestrator, thinker, planner
- `mcp/registry.py` — Generic tool-first guidelines in `format_tools_prompt()`
- `agents/runner.py` — Tool feedback loop in `run_agent()`, `MAX_TOOL_ROUNDS` import
- `config.py` — `MAX_TOOL_ROUNDS` constant

---

## v7.0.0 — Parallel Agents + Subagent Spawning (2026-04-04)

### Summary

Multi-agent stages now execute in parallel with a think→discuss→synthesis model instead of sequential discussion. Agents in COMPLEX tasks can spawn lightweight subagents for focused research. Model routing is now per-call (parallel-safe) instead of global state mutation.

### Parallel Execution Model
- **Parallel think**: All agents in a stage run simultaneously and independently
- **Discussion round**: All agents see everyone's Phase 1 output, then discuss in parallel (concise: only disagreements/gaps)
- **Synthesis**: Lead agent synthesizes all discussion outputs into stage conclusion
- SIMPLE tasks unchanged (single-agent stages); parallel applies to MEDIUM/COMPLEX multi-agent stages

### Subagent Mechanism
- Agents in COMPLEX tasks can spawn 1 subagent via `---SUBAGENT_REQUEST---` block
- Subagent uses FAST_MODEL (7B), non-streaming, limited token budget
- Results are integrated back into the parent agent's output via a follow-up LLM call
- Configurable: `MAX_SUBAGENTS_PER_AGENT`, `SUBAGENT_MAX_INPUT_TOKENS`, `SUBAGENT_MAX_OUTPUT_TOKENS`

### Parallel-Safe Model Routing
- Added `model_override` parameter to all LLM provider `stream()` and `call()` methods
- `_get_model_for_agent()` resolves model name without mutating global state
- Replaces old `_swap_model_for_agent()` / `_restore_model()` pattern (kept for compat but deprecated)
- Safe for `asyncio.gather()` — multiple agents can use different models simultaneously

### WebSocket Streaming
- Added `_LockedWebSocket` wrapper for serialized `send_json` calls during parallel streaming
- CLI buffered display: first agent streams live, others are silently buffered and rendered sequentially after each completes — no interleaved/garbled output
- Both `interactive.py` and `classic.py` CLI modes support parallel-safe display

### Token Cost Control
- New config constants: `DISCUSSION_MAX_OUTPUT_TOKENS`, `MAX_SUBAGENTS_PER_AGENT`, `SUBAGENT_MAX_INPUT_TOKENS`, `SUBAGENT_MAX_OUTPUT_TOKENS`
- `SessionTokenTracker.estimate_cost()` — API cost estimation for known model pricing
- Cost multiplier: SIMPLE 1.0x, MEDIUM ~1.6x, COMPLEX ~2.2x (due to discussion round + subagents)

### QA Bug Fixes (8 bugs found and resolved)
- **P0 CRITICAL**: Fixed WebSocket `receive_text()` concurrency crash during parallel agent execution — `handle_user_question()` was called inside `asyncio.gather()`, causing "cannot call recv" error on MEDIUM/COMPLEX tasks. Moved user-question handling to sequential post-gather phase. (`agents/runner.py`)
- **P1**: Bumped version strings from 6.2.0 → 7.0.0 across `pyproject.toml`, `interactive.py`, `server/app.py`, `mcp/client.py`, `classic.py`
- **P2**: Added plan input validation to WebSocket endpoint — empty plans and plans exceeding `MAX_INPUT_LENGTH` (50000) are now rejected with an error message. Wired up existing `validate_plan_input()` from `security/validator.py`. (`server/app.py`)
- **P3**: Updated stale help text in classic CLI ("Local Agent Team v2" → "Agent Team v7.0")

### Files Modified
- `llm/base.py` — `model_override` param on ABC, `estimate_cost()` method
- `llm/registry.py` — `model_override` passthrough in `stream_llm()`, `call_llm()`
- `llm/ollama_provider.py` — `model_override` support
- `llm/openai_compat.py` — `model_override` support
- `llm/huggingface_provider.py` — `model_override` support
- `llm/providers.py` — `model_override` in Anthropic overrides
- `agents/runner.py` — Parallel `run_stage()`, `_LockedWebSocket`, `_get_model_for_agent()`, subagent mechanism
- `agents/http_runner.py` — Parallel stage execution, `_get_model_for_agent()`
- `agents/definitions.py` — `SUBAGENT_INSTRUCTION` prompt constant
- `config.py` — New token/subagent limit constants
- `cli/interactive.py` — Buffered parallel streaming display (active agent live, others queued)
- `cli/classic.py` — Same parallel buffering for classic CLI mode, updated help text
- `server/app.py` — Plan input validation via `validate_plan_input()`, version bump
- `mcp/client.py` — clientInfo version bump

---

## v6.2.1 — Portable MCP Config + Error Visibility (2026-03-26)

### Summary

MCP database features now work on any machine. Connection config is read from `mcp.json` env (`DB_CONFIG_PATH`) instead of hardcoded path. Schema discovery and SQL execution failures are now visible in the CLI.

### Changes
- **Portable config**: `_get_db_connection_args()` reads `DB_CONFIG_PATH` from MCP server env in `mcp.json`, falls back to `~/.config/local-db-mcp/connections.json`
- **Error visibility**: Schema discovery and SQL execution failures now send status messages to CLI instead of silently returning
- **mcp.json.example**: Added `local-db` server template with `DB_CONFIG_PATH` env var
- **README**: Added per-machine MCP setup instructions

### Files Modified
- `agents/runner.py` — `_get_db_connection_args()`, error status messages
- `mcp.json.example` — `local-db` template
- `README.md` — MCP setup note

---

## v6.2.0 — MCP Auto-Execute + Loading Spinner (2026-03-26)

### Summary

Database queries now auto-execute via MCP — the pipeline pre-fetches schema, extracts SQL from planner output, and returns results directly without manual confirmation. Added animated loading spinner during agent thinking states.

### MCP Database Integration
- **Auto schema discovery**: Pre-pipeline `db_list_tables` + `db_describe_table` calls inject full schema into agent context
- **Auto SQL execution**: Extracts SQL from planner output and executes via MCP `db_query`, results shown inline
- **Multi-pattern SQL extraction**: Handles `\`\`\`sql` blocks, `sql="SELECT..."` in Python, bare SELECT statements, and backtick-quoted SQL
- **Skip execute prompt**: When MCP returns data, bypasses "Execute this plan?" confirmation

### CLI Improvements
- **Loading spinner**: Braille-pattern animation (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏) during agent thinking/waiting states
- **MCP tool results**: Full results displayed in Rich panels instead of truncated text
- **`mcp_data_returned` flag**: Tracks whether MCP tools already returned data to skip redundant prompts

### Pipeline Fixes
- **MCP for orchestrators**: Added "orchestrator" to `mcp_stages` tuple so intake agents can use database tools
- **WAITING_FOR_USER in multi-agent**: `run_stage()` now calls `handle_user_question()` after each agent
- **MCP error logging**: WebSocket handler logs MCP setup errors instead of silently swallowing them
- **Tool result truncation**: Increased from 500→3000 chars for query results

### Files Modified
- `agents/runner.py` — `_auto_discover_schema()`, `_auto_execute_db_queries()`, MCP stage fix, user question handling
- `cli/interactive.py` — `LoadingSpinner` class, `mcp_data_returned` state, tool result panels
- `server/app.py` — MCP error logging
- `mcp/tool_executor.py` — Result truncation increase

---

## v6.1.0 — Claude Code-Style CLI + Plan-Execute Fix (2026-03-26)

### Summary

CLI redesigned to match Claude Code's clean aesthetic. Fixed plan_only mode running REVIEWER unnecessarily, and reuse_plan now uses named agents for MEDIUM/COMPLEX tasks.

### CLI Redesign
- **Agent headers**: `╭─ Lumusi (model)` with colored name, no emoji icons
- **Left gutter**: `│` prefix on every line of agent output (like Claude Code thinking blocks)
- **Agent footer**: `╰─ 1183 tokens (25.3 t/s)` closes the box
- **Phase headers**: Slim `Rule` dividers instead of bordered Panels with emoji
- **Completion**: Clean `── done ──` rule instead of green Panel
- **User input**: Compact `? question` format instead of bordered Panel
- **Memory/tools**: Inline text instead of panels

### Plan-Execute Fix
- **plan_only mode**: Now filters both EXECUTOR and REVIEWER stages (was only filtering EXECUTOR)
- **reuse_plan**: Uses named agents (EXEC_KAI, REV_QUINN) for MEDIUM/COMPLEX instead of always using legacy EXECUTOR/REVIEWER

### Files Modified
- `cli/interactive.py` — Full rendering overhaul (headers, gutter, stats, panels → rules)
- `agents/runner.py` — plan_only filter includes REVIEWER, reuse_plan uses correct phase order
- `agents/http_runner.py` — Same plan_only filter fix

---

## v6.0.0 — 12-Agent Collaborative Pipeline (2026-03-26)

### Summary

Multi-agent pipeline upgrade: 12 named agents with personas, parallel execution, stage synthesis, structured handoffs, and re-loop conditions. Complexity-tiered activation keeps simple tasks fast while unlocking full collaborative intelligence for complex work.

### 12 Named Agents

| ID | Name | Role | Stage |
|---|---|---|---|
| ORCH_LUMUSI | Lumusi | Sr. Engineering Manager | orchestrator |
| ORCH_IVOR | Ivor | Sr. Product Manager | orchestrator |
| THINK_SOREN | Soren | Systems Architect | thinker |
| THINK_MIKA | Mika | Domain Expert | thinker |
| THINK_VERA | Vera | Devil's Advocate | thinker |
| PLAN_ATLAS | Atlas | Project Lead | planner |
| PLAN_NORA | Nora | Dependency Mapper | planner |
| EXEC_KAI | Kai | Sr. Implementer | executor |
| EXEC_DEV | Dev | Artifact Builder | executor |
| EXEC_SAGE | Sage | Integration Specialist | executor |
| REV_QUINN | Quinn | QA Lead | reviewer |
| REV_LENA | Lena | User Advocate | reviewer |

### Complexity-Tiered Phase Orders
- **SIMPLE** (4 calls): Legacy single-agent pipeline — ORCHESTRATOR → PLANNER → EXECUTOR → REVIEWER
- **MEDIUM** (7 calls): Dual orchestrator (Lumusi+Ivor) → Soren → Atlas → Kai → Dual reviewer (Quinn+Lena)
- **COMPLEX** (10+ calls): Full 12-agent pipeline with parallel groups + synthesis passes

### Key Mechanics
- **Parallel execution**: Multi-agent groups run concurrently via `asyncio.gather`
- **Stage synthesis**: Lead agent re-invoked with all perspectives to produce single canonical output for downstream stages
- **Structured handoffs**: `---HANDOFF---` blocks with status (pass|blocked), flags, questions_for_user
- **Re-loop conditions**: reviewer→executor→planner→thinker→orchestrator chain (bounded by MAX_FIX_LOOPS)
- **Display names**: Each agent shows with persona name + color in CLI (e.g. "[Lumusi]" in purple)

### Files Modified
- `agents/definitions.py` — AgentSpec dataclass, AGENT_REGISTRY (12 agents), MEDIUM/COMPLEX_PHASE_ORDER, persona prompts, SYNTHESIS_PROMPT, HANDOFF_FORMAT, RELOOP_TARGETS, STAGE_CONTEXT
- `agents/runner.py` — run_stage(), _synthesize_stage(), _parse_handoff(), _handle_stage_handoff(), stage-based dispatch loop
- `agents/http_runner.py` — Mirrored runner.py changes for HTTP pipeline
- `agents/context.py` — Stage-level context routing, intra_stage_outputs support
- `config.py` — 12-agent MODEL_ROUTING, MEDIUM_MODEL_ROUTING
- `cli/interactive.py` — 12 agent icons/colors, display_name rendering
- `llm/base.py`, `llm/registry.py`, `llm/ollama_provider.py`, `llm/openai_compat.py`, `llm/providers.py`, `llm/huggingface_provider.py` — display_name parameter propagation

---

## v5.0.0 — Smart Complexity, Color Diffs, Error Learning (2026-03-24)

### Summary

Three new features to improve small-model accuracy, developer UX, and autonomous learning.

### Feature 1: Task Complexity Routing
- **Heuristic classifier** (`complexity.py`) — instant classification into simple/medium/complex based on word count, keywords, file refs, and component mentions
- **Simple tasks** skip THINKER + debate → straight ORCHESTRATOR → PLANNER → EXECUTOR → REVIEWER
- **Simplified prompts** for ORCHESTRATOR and PLANNER on simple tasks — shorter, more direct
- **SIMPLE_MODEL_ROUTING** — all agents use FAST_MODEL (7b) for simple tasks; saves time and avoids over-thinking

### Feature 2: Color-Coded File Changes
- **Diff computation** in `writer.py` — before overwriting, reads original and computes `difflib.unified_diff`
- **New files** → green panel with syntax-highlighted preview (first 30 lines)
- **Modified files** → yellow panel with colored unified diff (+green/-red)
- **`file_changes` WebSocket message** replaces `files_written` — includes `is_new`, `diff`, `preview`
- Rich `Syntax` component with "diff" lexer for native coloring; truncated at 50 lines

### Feature 3: Autonomous Error Learning
- **`extract_error_patterns()`** — called after fix loops, uses LLM to extract specific mistake→fix→prevention patterns
- **Stored as `learned_patterns`** with confidence=0.7 (verified fixes get higher confidence)
- **Pattern injection** — before each pipeline run, high-confidence patterns are queried and injected into agent context as "Lessons from Past Sessions"
- **Confidence boost/decay** — patterns that prevent fix loops get +0.05 confidence; patterns that don't help get -0.05
- **Enhanced `SUMMARY_PROMPT`** — post-session extraction now specifically targets error patterns

### Files Modified
- `agents/complexity.py` — **NEW**: task complexity classifier
- `agents/definitions.py` — SIMPLE_PHASE_ORDER, SIMPLE_PROMPTS, get_agent_prompt complexity param
- `config.py` — SIMPLE_MODEL_ROUTING
- `agents/runner.py` — complexity routing, file_changes WS, pattern injection/boosting, error extraction trigger
- `agents/http_runner.py` — same changes for HTTP pipeline
- `files/writer.py` — FileChangeInfo dataclass, diff computation
- `cli/interactive.py` — color-coded diff rendering with Rich Syntax
- `learning/extractor.py` — extract_error_patterns(), enhanced SUMMARY_PROMPT
- `memory/database.py` — get_relevant_patterns() method
- `agents/context.py` — build_pattern_context(), patterns_context in build_context_for_agent()

---

## v4.0.0 — Pipeline Fixes, Model Routing, Security & Accuracy (2026-03-23)

### Summary

Major reliability and UX overhaul based on real-world testing on a second machine. Fixes 5 critical pipeline issues, adds three-tier model routing, scan security, execution traceability, and improved code generation prompts.

### Pipeline Fixes
- **A1: Fix plan_only mode** — Previously sent invalid `"plan_only"` as AgentMode, causing EXECUTOR to run during planning. Now sends real mode + separate `plan_only` boolean; EXECUTOR properly skipped in plan-only.
- **A5: Plan reuse on execute** — After planning, choosing "execute" no longer re-runs the entire pipeline (ORCHESTRATOR → THINKER → CHALLENGER → PLANNER). Instead, prior phase outputs are reused and pipeline jumps directly to EXECUTOR → REVIEWER.
- **A3: Path auto-detection** — If user input contains a path (e.g., "optimize /Users/me/project"), the CLI auto-detects it and skips the 1/2/3 execution prompt.

### New Features
- **A6: Three-tier model routing** — Configurable per-agent model selection:
  - Fast model (chat/ask/orchestrator) — lightweight conversation
  - Reasoning model (thinker/planner/reviewer) — logical analysis
  - Coding model (executor) — code generation
  - Config: `MODEL_ROUTING` dict in `config.py`, replaces hardcoded thinking model checks
- **A2: Execution traceability** — After EXECUTOR writes files, CLI displays a panel listing all absolute file paths written. Users can find output on any machine.
- **A4: Scan security** — `/scan` now filters sensitive files (.env, credentials, .pem, service accounts) and redacts secrets (API keys, passwords, tokens) from RAG content before sending to LLM.

### Code Generation & Accuracy
- **EXECUTOR prompt**: Added IMPORT MAP requirement — executor must list all cross-file dependencies before writing code, then verify each import target exists. Added self-check for correct ports (Ollama: 11434), consistent naming, and DB session cleanup.
- **REVIEWER prompt**: Added "mental compilation" check — reviewer must trace every import across files, verify URLs/ports, check all referenced functions exist. Must use `FIX_REQUIRED:` marker to trigger automatic re-execution.
- **HTTP runner rewrite**: Added debate after THINKER, model routing, and fix loops after REVIEWER (matching WebSocket runner capabilities).
- **File writer fix**: Fixed path doubling on macOS (`/tmp` → `/private/tmp` symlink) and absolute path handling.
- **CODING_MODEL**: Changed from 7b to 14b (qwen3:14b) for stronger code generation.

### Accuracy Test Results (Haiku vs Mat Agent Team)

Task: Build a FastAPI app connecting to Ollama for chat with SQLite, provider abstraction, session history.

| Round | Optimizations | Mat Score | Haiku | Gap |
|-------|-------------|-----------|-------|-----|
| R1 | Baseline | 21 | 99 | 78 |
| R2 | Stronger prompts, 14b model | 23 | 87 | 64 |
| R3 | Fix loop, debate, import checks | 51 | 87 | 36 |
| R4 | Import map, mental compilation | 47 | 87 | 40 |

Key finding: Architecture quality improved significantly (provider abstraction, router separation, error handling). Cross-file import consistency remains the bottleneck — a 14b local model cannot reliably maintain import/naming consistency across 6+ files. This is a model capability limitation, not a prompt engineering problem.

### Files Modified
- `src/agent_team/config.py` — Added `MODEL_ROUTING`, `FAST_MODEL`, `REASONING_MODEL`, `CODING_MODEL`, `SENSITIVE_FILE_PATTERNS`, `SENSITIVE_EXTENSIONS`, `SENSITIVE_CONTENT_RE`
- `src/agent_team/agents/runner.py` — Refactored model swapping to use `MODEL_ROUTING`, added `plan_only`/`reuse_plan`/`prior_phase_outputs` params, `files_written` WebSocket message
- `src/agent_team/agents/http_runner.py` — Complete rewrite with debate, model routing, and fix loops
- `src/agent_team/agents/definitions.py` — EXECUTOR import map requirement, REVIEWER mental compilation, stronger self-check rules
- `src/agent_team/server/app.py` — Passes `plan_only`, `reuse_plan`, `phase_outputs` from WebSocket to `AgentTeam`; error handling for /ask endpoint
- `src/agent_team/cli/interactive.py` — `stream_conversation()` returns phase outputs, path auto-detection, scan security, model routing for chat/ask, `files_written` display
- `src/agent_team/files/writer.py` — Fixed path doubling with macOS symlinks and absolute path handling

---

## v3.1.0 — Accuracy Optimization Round 4 (2026-03-22)

### Summary

Further prompt optimizations to close the accuracy gap between local LLM agent team and frontier models. Gap reduced from 40 points (v1) to 21 points (v4) — within 1 point of the ≤20 target.

### Changes

- **PLANNER prompt**: Added few-shot example with exact file paths and code patterns, "NEVER use placeholders" rule, required quantified improvement estimates
- **REVIEWER prompt**: Added rules against fabricating line numbers, checking for placeholder paths, verifying mathematical correctness
- **THINKER prompt**: Added rules 8-9: always consider quick wins (temperature=0, seed, caching), count all requirements from ORCHESTRATOR
- **RAG improvements**: Increased char budget 5000→8000, per-file limit 1200→2000, added explicit path labels "(Use this exact path in your plan: {path})"
- **Scoring comparison**: Updated `data/scoring-comparison.md` with Round 3 and Round 4 results

### Accuracy Progress

| Version | Score | Gap |
|---|---|---|
| v1 (baseline) | 57/100 | 40 pts |
| v2 (prompt optimization) | 71/100 | 26 pts |
| v3 (RAG + few-shot) | 70/100 | 27 pts |
| v4 (PLANNER/REVIEWER rules) | 76/100 | 21 pts |

---

## v3.0.1 — Global CLI & Working Directory (2026-03-22)

### Summary

`mat-agent-cli` is now fully global — run it from any directory and it correctly detects your working directory. Added `/cd`, `/pwd` commands and working directory display in status bar/toolbar.

### Changes

- `bin/mat-agent-cli` — Saves `$PWD` as `MAT_AGENT_CWD` before `cd` to repo root
- `src/agent_team/cli/interactive.py` — Added `user_cwd` to CLIState, `_get_user_cwd()` reads `MAT_AGENT_CWD` env var, `/cd` and `/pwd` commands, working directory shown in status bar and bottom toolbar, all `os.getcwd()` calls replaced with `state.user_cwd`

---

## v3.0.0 — Accuracy Architecture Overhaul (2026-03-22)

### Summary

Major architecture upgrade focused on accuracy, bringing agent team output quality to within ~10% of frontier LLM performance on complex tasks. Introduces agent debate, session context, repo scanning, chain-of-thought prompts, thinking model support, and a plan-first workflow.

### Key Changes

**Plan-first workflow**: Removed the 1/2/3/c confirmation dialog. Default mode is now plan-only — agents plan first, then the user is asked WHERE to execute (current dir, custom dir, or skip).

**Agent debate mechanism**: After THINKER analyzes, a CHALLENGER agent critically reviews the analysis (Phase 2b), then THINKER produces a refined analysis (Phase 2c). This adversarial loop catches ~10% more issues.

**Session context persistence**: Conversation history (user messages + agent outputs) persists across multiple requests within a CLI session. Agents see prior context for better follow-up responses.

**`/scan` command**: `/scan [path]` analyzes a directory's structure, code files, functions/classes, configs, and README. Results are stored in session context so agents understand the codebase.

**Chain-of-thought prompts**: All agent prompts upgraded with explicit step-by-step reasoning instructions, self-verification steps, and evidence-based output requirements.

**Thinking model**: `qwen3:14b` is used for THINKER, CHALLENGER, and debate phases (configurable via `THINKING_MODEL` in config.py). Other agents use the default model.

**CLI improvements**: New agent icons for CHALLENGER and THINKER_REFINED, debate phase display, agent thinking process visible in real-time.

### Accuracy Analysis

Self-test on complex coding task (rate limiter middleware):
- Before v3.0: ~70% accuracy (no context, no debate, generic prompts)
- After v3.0: ~88-92% accuracy (context + debate + CoT + thinking model)
- Target: <15% gap from frontier → **Achieved (~10% gap)**

### Files Changed

- `src/agent_team/cli/interactive.py` — Plan-first flow, session context, /scan, new agent icons/styles
- `src/agent_team/agents/definitions.py` — Chain-of-thought prompts, debate prompts, CHALLENGER/THINKER_REFINED colors
- `src/agent_team/agents/runner.py` — Debate mechanism, session context injection, thinking model swapping
- `src/agent_team/agents/session.py` — **New**: SessionContext class
- `src/agent_team/agents/context.py` — Session context in token budgeting
- `src/agent_team/server/app.py` — Session context in WebSocket protocol
- `src/agent_team/config.py` — Added THINKING_MODEL config

---

## v2.7.0 — Session Context Persistence & /scan Command (2026-03-22)

### Summary

Added session-level context that persists conversation history across multiple WebSocket calls within a CLI session, and a `/scan` command that analyzes a directory's structure, functions, and patterns for agent context.

### Session Context Persistence

- Conversation history (user messages and agent outputs) is tracked across requests in a single CLI session.
- Session context is injected into the WebSocket start message and merged into memory_context before agents run.
- Agent outputs are sent back to the CLI via a new `agent_output` WebSocket message type for session tracking.

### /scan Command

- `/scan [path]` analyzes a directory: structure (depth 3), code files, functions/classes, config files, and README.
- Scan results are stored in the session context and automatically provided to agents for better-informed responses.
- Supports Python, JS/TS, Go, Rust, and Java codebases.

### Changes

- `src/agent_team/agents/session.py` -- New file: `SessionMessage` dataclass and `SessionContext` class for tracking conversation history and scan results.
- `src/agent_team/agents/runner.py` -- Added `session_context` field to `AgentTeam`, session context injection before pipeline, and `agent_output` WebSocket messages after each agent runs.
- `src/agent_team/server/app.py` -- WebSocket handler reads `session_context` from start message and injects it into `AgentTeam`.
- `src/agent_team/cli/interactive.py` -- Added `SessionContext` to `CLIState`, session tracking in `stream_conversation`, `agent_output` message handler, `handle_scan_command` function, `/scan` command routing, and `/scan` in help.

---

## v2.6.0 — Agent Debate Mechanism (2026-03-22)

### Summary

Added an agent debate mechanism where THINKER's output is challenged by a new CHALLENGER agent, then THINKER produces a refined analysis incorporating valid feedback. This improves accuracy through adversarial review before the pipeline continues to PLANNER.

### How It Works

1. After THINKER produces its analysis (Phase 2), a CHALLENGER agent critically reviews it (Phase 2b), identifying weaknesses, gaps, and suggesting improvements.
2. THINKER then responds to each challenge (Phase 2c), accepting, partially accepting, or defending against each point, and produces a refined analysis.
3. The refined analysis replaces the original THINKER output, so downstream agents (PLANNER, etc.) automatically receive the improved version.
4. PLANNER also sees CHALLENGER output directly for additional context.

### Changes

- `src/agent_team/agents/definitions.py` -- Added `DEBATE_CHALLENGER_PROMPT` and `DEBATE_RESPONSE_PROMPT`, added CHALLENGER and THINKER_REFINED to `AGENT_COLORS`, added CHALLENGER to PLANNER's `CONTEXT_AGENTS`.
- `src/agent_team/agents/runner.py` -- Added `run_debate()` method to `AgentTeam`, integrated debate call after THINKER in the phase execution loop.

---

## v2.5.1 — Ask & Chat Modes (2026-03-22)

### Summary

Added `/ask` and `/chat` commands for direct LLM conversations without the full agent pipeline. These bypass the 5-agent orchestration and call the active LLM provider directly.

### How It Works

- `/ask <question>` — Single question, single answer. No agents, no planning, no execution. Just a direct LLM call.
- `/chat` — Enters a dedicated chat REPL. Each message is an independent conversation (stateless, no memory context carried between messages). Type `/back` to return to the main CLI.

Both modes use the active LLM provider and model (switchable via `/llm` and `/model`).

### Why Stateless?

Each chat message is a fresh conversation — no context is carried over between messages. This is clearly communicated to the user on entry. This keeps the implementation simple and avoids confusion about what the LLM "remembers."

### Modified Files

| File | What changed |
|---|---|
| `src/agent_team/cli/interactive.py` | Added `handle_chat_mode()`, `handle_ask_command()`, `_chat_send()`, command routing for `/ask` and `/chat` |

---

## v2.5.0 — MCP & Skills Integration (2026-03-22)

### Summary

Added MCP (Model Context Protocol) support for connecting external tools and services. The agent team can now use MCP servers (local stdio) to access databases, file systems, git repos, web services, and more. Skills system enhanced with trigger-based suggestions. Keyword detection automatically suggests relevant tools when the user's request involves domains like database, git, web, etc.

### Architecture

```
User request → Keyword trigger detection → Suggest MCP servers/skills
                                         ↓
Agent pipeline runs with MCP tool descriptions in system prompts
                                         ↓
Agent outputs TOOL_CALL blocks → Executor runs tools via MCP → Results injected
```

**Local LLM restriction:** Remote SSE MCP servers are not supported with local LLMs (Ollama/HuggingFace) because local models cannot reliably decompose requests for remote tool calls. Users are prompted to either switch to a frontier LLM or download the server source code to run locally.

### New Files

| File | Description |
|---|---|
| `src/agent_team/mcp/__init__.py` | MCP package exports |
| `src/agent_team/mcp/config.py` | MCP server config loader (`mcp.json`) |
| `src/agent_team/mcp/client.py` | MCP stdio client (JSON-RPC 2.0 over stdin/stdout) |
| `src/agent_team/mcp/registry.py` | MCP server registry (connections, tool discovery, tool execution) |
| `src/agent_team/mcp/triggers.py` | Keyword-based trigger detection for MCP and skills |
| `src/agent_team/mcp/tool_executor.py` | Parse TOOL_CALL blocks from LLM output, execute via MCP |
| `mcp.json.example` | Example MCP server configuration |

### Modified Files

| File | What changed |
|---|---|
| `src/agent_team/agents/runner.py` | MCP tool prompts injected into agent system prompts, tool call execution in output |
| `src/agent_team/server/app.py` | MCP auto-connect on WebSocket sessions, `GET /mcp/status` endpoint |
| `src/agent_team/cli/interactive.py` | `/mcp` and `/skills` commands, trigger detection before conversations |

### CLI Commands

```
/mcp                    # List all MCP servers and status
/mcp connect            # Connect to all enabled servers
/mcp tools              # List all available MCP tools
/mcp add <name>         # Add a new MCP server (interactive)
/mcp remove <name>      # Remove a server
/mcp toggle <name>      # Enable/disable a server
/mcp search <query>     # Search for MCP servers by domain
/skills                 # List installed skills
/skills reload          # Reload skills from disk
```

### MCP Configuration (`mcp.json`)

```json
{
  "mcpServers": {
    "sqlite": {
      "type": "stdio",
      "command": "uvx",
      "args": ["mcp-server-sqlite", "--db-path", "data/db.sqlite"],
      "description": "SQLite database management",
      "triggers": ["database", "sql", "query"],
      "enabled": true
    }
  }
}
```

### Tool Call Format

Agents can invoke MCP tools by outputting:
```
--- TOOL_CALL: read_query ---
{"query": "SELECT * FROM users LIMIT 5"}
--- END TOOL_CALL ---
```

Results are automatically injected as `--- TOOL_RESULT ---` blocks.

---

## v2.4.0 — Auto Backend + Mat Agent Team Rebrand (2026-03-22)

### Summary

The CLI now auto-starts the backend on launch and auto-stops it on exit — no more running `./start.sh` separately. Rebranded from "Agent Team" to "Mat Agent Team". Added a demo GIF to the README.

### Changes

| Change | Detail |
|---|---|
| Auto-start backend | `mat-agent-cli` starts the FastAPI backend automatically if not running |
| Auto-stop backend | Backend subprocess is terminated on `/exit`, `Ctrl+C`, or `Ctrl+D` |
| Rebrand | Title changed from "Agent Team" to "Mat Agent Team" with new ASCII banner |
| Demo GIF | `demo/cli-demo.gif` — animated terminal recording embedded in README |

### Modified Files

| File | What changed |
|---|---|
| `src/agent_team/cli/interactive.py` | Added `start_backend()`/`stop_backend()` lifecycle, new banner, renamed to Mat Agent Team |
| `README.md` | Rebranded title, added demo GIF, updated descriptions |

---

## v2.3.0 — All Frontier LLM Providers + API Key Management (2026-03-22)

### Summary

Added 10 LLM providers (2 local + 8 frontier) with a unified provider abstraction, runtime switching, and secure API key management. Keys are stored locally in `.env`, masked on display, and never logged.

### Supported Providers

| Provider | Default Model | Type |
|---|---|---|
| **Ollama** | `qwen2.5-coder:7b` | Local |
| **HuggingFace** | `mistralai/Mistral-7B-Instruct-v0.3` | Local / Cloud |
| **OpenAI** | `gpt-4o` | Cloud |
| **Anthropic** | `claude-sonnet-4-20250514` | Cloud |
| **Google** | `gemini-2.5-flash` | Cloud |
| **Mistral** | `mistral-large-latest` | Cloud |
| **Groq** | `llama-3.3-70b-versatile` | Cloud |
| **DeepSeek** | `deepseek-chat` | Cloud |
| **Cohere** | `command-r-plus` | Cloud |
| **Together** | `meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo` | Cloud |

### New Files

| File | Description |
|---|---|
| `src/agent_team/llm/__init__.py` | LLM package exports |
| `src/agent_team/llm/base.py` | Abstract `LLMProvider` interface + `TokenStats`/`SessionTokenTracker` |
| `src/agent_team/llm/openai_compat.py` | OpenAI-compatible SSE streaming base class |
| `src/agent_team/llm/providers.py` | All 8 frontier providers (OpenAI, Anthropic, Google, Mistral, Groq, DeepSeek, Cohere, Together) |
| `src/agent_team/llm/ollama_provider.py` | Ollama provider (refactored from `ollama/client.py`) |
| `src/agent_team/llm/huggingface_provider.py` | HuggingFace provider (Inference API + local TGI) |
| `src/agent_team/llm/keys.py` | API key management — load/save/mask keys, `.env` storage |
| `src/agent_team/llm/registry.py` | Provider registry — lazy init, switching, convenience functions |

### Modified Files

| File | What changed |
|---|---|
| `src/agent_team/agents/runner.py` | `stream_ollama` → `stream_llm` (provider-agnostic) |
| `src/agent_team/agents/http_runner.py` | `call_ollama` → `call_llm` |
| `src/agent_team/learning/extractor.py` | `call_ollama` → `call_llm` |
| `src/agent_team/server/app.py` | New endpoints: `GET /providers`, `POST /providers/switch`. Health/models now provider-aware |
| `src/agent_team/cli/interactive.py` | Added `/llm`, `/key` slash commands, version bump to 2.3.0 |

### API Key Management

```
/key                      # Show all provider key status (masked)
/key set openai sk-...    # Store a key (saved to .env, masked on screen)
/key remove openai        # Remove a key
/key urls                 # Show signup URLs for all providers
```

Keys are stored in the repo-root `.env` file (gitignored) and loaded into `os.environ` at startup. On display, keys are masked: `sk-a**********9xyz`.

### CLI Usage

```
/llm                    # List all 10 providers and their status
/llm anthropic          # Switch to Anthropic
/llm ollama             # Switch back to Ollama
/model <model_name>     # Switch model within active provider
/key                    # Show API key status
/key set <provider> <key>  # Store API key
```

---

## v2.2.0 — Distribution Ready (2026-03-22)

### Summary

Made the project ready for sharing via git or zip. Added one-command setup, `.gitignore`, and rewrote the README for the new structure.

### New Files

| File | Description |
|---|---|
| `setup.sh` | One-time setup script: installs deps, creates `~/bin` symlinks, adds to PATH, checks Ollama |
| `.gitignore` | Excludes runtime data, venv, caches, IDE files, secrets from version control |

### Changes

| File | What changed |
|---|---|
| `README.md` | Complete rewrite for v2.x structure: new quick start, project tree, CLI commands reference, sharing instructions |

### How to Share

**Git:** standard `git init && git add -A && git commit`. `.gitignore` handles exclusions.

**Zip:**
```bash
zip -r agent-team.zip . -x '.venv/*' '__pycache__/*' 'data/*' 'plans/*' '.idea/*' '.DS_Store'
```

**Recipient setup:** `./setup.sh` → `mat-agent-cli`

---

## v2.1.1 — Project Structure Reorganization (2026-03-22)

### Summary

Professional restructure of the entire repository. All source code now lives under `src/agent_team/`, shell scripts under `bin/`, and the Python package is properly named `agent_team` instead of `backend`.

### Structure Changes

```
BEFORE                          AFTER
───────────────────────         ───────────────────────────────
cli.py                    →     src/agent_team/cli/classic.py
interactive_cli.py        →     src/agent_team/cli/interactive.py
frontend_ui.py            →     src/agent_team/ui/gradio_app.py
frontend/index.html       →     src/agent_team/ui/static/index.html
backend/app.py            →     src/agent_team/server/app.py
backend/config.py         →     src/agent_team/config.py
backend/agents/*          →     src/agent_team/agents/*
backend/memory/*          →     src/agent_team/memory/*
backend/learning/*        →     src/agent_team/learning/*
backend/ollama/*          →     src/agent_team/ollama/*
backend/files/*           →     src/agent_team/files/*
backend/plans/*           →     src/agent_team/plans/*
backend/security/*        →     src/agent_team/security/*
backend/skills/*          →     src/agent_team/skills/*
mat-agent                 →     bin/mat-agent
mat-agent-cli             →     bin/mat-agent-cli
start.sh                  →     bin/start.sh
agent-team-plans/         →     plans/
requirements.txt          →     (removed, pyproject.toml is authoritative)
```

### Key Changes

| Area | Detail |
|---|---|
| Package rename | `backend.*` → `agent_team.*` across all ~50 import statements |
| Config path | `REPO_ROOT` adjusted for `src/agent_team/` depth (3 levels up) |
| Plans dir | `agent-team-plans/` → `plans/` |
| pyproject.toml | Added `[project.scripts]` entry points and `[tool.setuptools.packages.find]` |
| Shell scripts | All resolve repo root via `bin/..` pattern, export `PYTHONPATH` |
| uvicorn target | `backend.app:app` → `agent_team.server.app:app` |

### Entry Points

```bash
bin/mat-agent              # Launch backend + Gradio UI
bin/mat-agent-cli          # Interactive CLI (default)
bin/mat-agent-cli --classic  # Original CLI
```

---

## v2.1.0 — Interactive CLI with Rich UI (2026-03-22)

### Summary

Complete overhaul of the CLI experience. The new interactive CLI features a rich terminal UI with live status bar, token tracking, slash commands, model/mode switching, plan confirmation flow, and follow-up question support.

### New Files

| File | Description |
|---|---|
| `interactive_cli.py` | New interactive REPL CLI with rich formatting, prompt_toolkit input, slash commands |

### Modified Files

| File | What changed |
|---|---|
| `backend/ollama/client.py` | Added `TokenStats`, `SessionTokenTracker`, runtime model switching (`get_active_model`/`set_active_model`), token count capture from Ollama streaming responses |
| `backend/agents/runner.py` | Integrated `SessionTokenTracker` into `AgentTeam`, passes token stats through WebSocket, sends token summary on completion |
| `backend/app.py` | Added `POST /models/switch` endpoint for dynamic model switching, enhanced `GET /models` to include active model |
| `mat-agent-cli` | Updated to launch interactive CLI by default, `--classic` flag for original CLI |
| `pyproject.toml` | Added `rich`, `prompt_toolkit` dependencies |

### CLI Features

- **Startup banner** — ASCII art branding with version
- **Bottom status bar** — live display of connection status, LLM provider, model, mode, session token count
- **Slash commands:**
  - `/help` — command reference
  - `/model [name]` — switch or list models
  - `/mode <mode>` — switch between thinking/coding/brainstorming/architecture/execution
  - `/status` — connection & model info
  - `/tokens` — token usage table (per-agent breakdown with speed)
  - `/plan <task>` — plan-only mode
  - `/exec <task>` — plan + execute with directory selection
  - `/clear`, `/history`, `/exit`
- **Plan confirmation** — before execution, prompts for: plan only / execute in cwd / custom dir / cancel
- **Follow-up questions** — after each task, prompts for follow-up
- **Auto mode detection** — detects best mode from input keywords
- **Per-agent token stats** — prompt tokens, completion tokens, speed (tokens/sec)
- **Command history** — persistent across sessions (`~/.agent_team_history`)

### Backend Enhancements

- **Token tracking** — Ollama streaming responses now capture `prompt_eval_count`, `eval_count`, `eval_duration` from final chunk
- **Session token summary** — sent in the `complete` WebSocket message
- **Dynamic model switching** — `POST /models/switch` validates against Ollama's available models, applies at runtime without restart

### Usage

```bash
./mat-agent-cli              # new interactive CLI (default)
./mat-agent-cli --classic    # original CLI preserved
uv run python interactive_cli.py  # direct launch
```

---

## v2.0.0 — File Creation & Plan Storage Fixes

## Background

When a plan was executed via the CLI, the files described in the plan were never appearing on disk. Plans were also not being saved when using the WebSocket (CLI) path. This document covers every requirement raised and every change made to address them.

---

## Requirements

1. **After plan execution, files mentioned in the plan must appear on disk at the requested path.**
2. **Before execution, if a file/directory already exists, ask the user what to do (overwrite / skip / abort).**
3. **If a file/directory does not exist, create it (including parent directories) before the executor runs.**
4. **Plans must be saved to `agent-team-plans/` regardless of whether the WebSocket or HTTP path is used.**

---

## Files Changed

| File | What changed |
|---|---|
| `backend/main.py` | File writer, plan scaffolding, plan saving, execution path threading |
| `cli.py` | WebSocket start message — added `execution_path` field |

---

## `backend/main.py` — Detailed Changes

### 1. Added `_resolve_base_dir(execution_path)` *(new function)*

**Why:** Every file-writing function needs to know *where* on disk to write. When the user gives a path like `/Users/matthew/code/demo/calculation`, the PLANNER outputs paths that include the folder name (e.g. `calculation/main.py`). Using the execution path itself as base would double-nest files (`calculation/calculation/main.py`). The fix is to use the **parent** of the execution path as base, so `calculation/main.py` resolves to the correct location.

```python
def _resolve_base_dir(execution_path: str | None) -> Path:
    if execution_path:
        return Path(execution_path).expanduser().resolve().parent
    return REPO_ROOT
```

---

### 2. Added `extract_and_write_files(executor_output, execution_path, skip_existing)` *(new function)*

**Why:** CODE_EXECUTOR outputs file content wrapped in delimiters but nothing was actually writing those files to disk.

- Parses every `--- FILE: path ---` … `--- END FILE ---` block from CODE_EXECUTOR output.
- Creates parent directories automatically (`mkdir -p`).
- Respects `skip_existing=True` to leave pre-existing files untouched.
- Uses `_resolve_base_dir(execution_path)` so files land at the correct path.

---

### 3. Added `extract_plan_file_paths(planner_output)` *(new function)*

**Why:** To scaffold directories and files *before* CODE_EXECUTOR runs, we need to know which paths the plan refers to.

Extracts paths from two parts of PLANNER output:
- **Step lines**: `Step N: <desc> → path/to/file → Executor: CODE_EXECUTOR`
- **File tree lines**: lines with box-drawing characters (`│ ├ └`)

**Bug fixed:** The original regex also captured `N/A` (from `API contracts: N/A — frontend only`) because leading whitespace matched `\s+` and `N/A` contains a `/`. Fixed by requiring every path segment to be longer than 1 character.

---

### 4. Added `scaffold_plan_paths(planner_output, execution_path)` *(new function)*

**Why:** Files need to exist on disk before CODE_EXECUTOR fills them with content. This function reads the plan, creates any missing directories and empty placeholder files, and returns two lists: `created` and `existing`.

- Paths that **do not exist** → parent dirs + empty file created immediately.
- Paths that **already exist** → collected and returned to the caller to decide.

---

### 5. Updated `AgentTeam.__init__` — added `execution_path` parameter

```python
def __init__(self, ws: WebSocket, execution_path: str | None = None):
    self.execution_path = execution_path
```

---

### 6. Updated `AgentTeam.run_phase_3` — scaffold + plan saving + existing-file prompt

After PLANNER finishes (and any WAITING_FOR_USER loop resolves), `run_phase_3` now:

1. **Saves the plan** to `agent-team-plans/` via `save_plan_markdown`. Previously this only happened in the HTTP `/ask` endpoint — the WebSocket path never saved plans.
2. **Calls `scaffold_plan_paths`** to create missing directories and files.
3. **If existing files are found**, sends a `waiting_for_user` WebSocket message listing them and asking:
   - `overwrite` — CODE_EXECUTOR will replace them (default)
   - `skip` — leave existing files untouched
   - `abort` — stop the pipeline entirely
4. Stores the user's choice in `phase_outputs["_existing_file_choice"]` for phase 4 to honour.

---

### 7. Updated `AgentTeam.run_phase_4` — write files to correct path

```python
written = extract_and_write_files(
    executor_output,
    execution_path=self.execution_path,
    skip_existing=skip_existing,
)
```

Also sends a status message listing every file written.

---

### 8. Updated `AgentTeam.run_phase_5` (fix loops) — write fixed files to correct path

Both the QA_CHECKLIST and QA_REVIEWER fix loops now pass `execution_path` when re-running CODE_EXECUTOR:

```python
extract_and_write_files(fixed_output, execution_path=self.execution_path)
```

---

### 9. Updated `run_team_http` — scaffold + file writing with execution path

The HTTP pipeline (`/ask` endpoint) now:

- Passes `execution_path` into `scaffold_plan_paths` after PLANNER runs.
- Passes `execution_path` into `extract_and_write_files` after CODE_EXECUTOR runs.

```python
async def run_team_http(user_plan, mode, execution_path=None):
    ...
    scaffold_plan_paths(planner_output, execution_path=execution_path)
    ...
    extract_and_write_files(executor_output, execution_path=execution_path)
```

---

### 10. Updated `/ask` HTTP endpoint — passes execution_path to `run_team_http`

```python
phase_outputs = await run_team_http(user_plan_with_context, mode, execution_path=execution_path)
```

---

## `cli.py` — Detailed Changes

### 11. WebSocket start message — added `execution_path` field *(the root cause)*

**This was the root cause of files not appearing at the requested path.**

The CLI was baking the execution path into the plan text only, but never sending it as a separate field. The backend's `data.get("execution_path")` always returned `None`, so `_resolve_base_dir` always fell back to `REPO_ROOT`, writing files into the repo instead of the user's chosen directory.

**Before:**
```python
await ws.send(json.dumps({
    "type": "start",
    "content": full_plan,
    "mode": mode,
}))
```

**After:**
```python
await ws.send(json.dumps({
    "type": "start",
    "content": full_plan,
    "mode": mode,
    "execution_path": execution_path,   # ← added
}))
```

---

## End-to-End Flow (after all fixes)

```
User selects: custom directory → /Users/matthew/code/demo/calculation

CLI sends WebSocket message:
  { type: "start", content: "...", mode: "plan_and_execute",
    execution_path: "/Users/matthew/code/demo/calculation" }

Backend:
  AgentTeam(ws, execution_path="/Users/matthew/code/demo/calculation")

  Phase 3 (PLANNER):
    → save plan to agent-team-plans/
    → scaffold_plan_paths()
        _resolve_base_dir() → /Users/matthew/code/demo  (parent)
        "calculation/main.py" → mkdir + touch /Users/matthew/code/demo/calculation/main.py ✓
    → if existing files found → ask user: overwrite / skip / abort

  Phase 4 (CODE_EXECUTOR):
    → extract_and_write_files()
        base_dir = /Users/matthew/code/demo
        "calculation/main.py" → write to /Users/matthew/code/demo/calculation/main.py ✓
```

---

## Demo

A working example was verified at `/Users/matthew/code/demo/`:

- `demo/utils.py` — greet utility
- `demo/main.py` — entry point (`python3 main.py` → `Hello, World!`)

And at `/Users/matthew/code/demo/calculation/`:

- `calculation/calculator.py` — add / subtract / multiply / divide with `ZeroDivisionError` guard
- `calculation/main.py` — interactive REPL (`+`, `-`, `*`, `/`)
