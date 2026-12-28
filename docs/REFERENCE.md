# Reference

Everything the [README](../README.md) leaves out.

- [Usage](#usage)
- [Agent Pipeline](#agent-pipeline)
- [Modes](#modes)
- [LLM Providers](#llm-providers)
- [Recommended Models](#recommended-models)
- [Projects: rules, documents, artifacts, discussions](#projects-rules-documents-artifacts-discussions)
- [Tasks API (background runs)](#tasks-api-background-runs)
- [MCP Integration (External Tools)](#mcp-integration-external-tools)
- [Customization](#customization)
- [Installation](#installation)
- [Project Structure](#project-structure)
- [Sharing / Distribution](#sharing--distribution)
- [Version History & Accuracy Progress](#version-history--accuracy-progress)

## Usage

### Desktop UI (tasks, live agent output)

```bash
bin/mat-agent-desktop
```

Opens the desktop app if you have built it; otherwise builds the browser version on first run (needs Node.js 20+), starts the backend and opens `http://localhost:8000/app/`. You can run several tasks at once, watch each agent write, answer its questions, switch model, and manage API keys in Settings. Chinese and English; light and dark follow the system. The first time, a welcome asks for the language, shows what the app does with a practice run, connects a model (a key is checked with the provider before it is kept) and picks a folder; then a tour points at each part of the window. The question mark at the bottom left, or Settings, shows it again.

A task's page shows one stage at a time. The stages (analysis, plan, build, review, result) are tabs across the top; the page follows the one being worked on until you pick another, and turns to the result when the run ends. Above them, one line says what the team understood you to want, and opens to the full account. When the team needs a decision it asks once, in a window of its own, as choices: pick one, pick several, write your own, or leave it to the agents. You can put the window aside and come back to it. The result page is written for someone who will not read the code: whether the changes can be used and what speaks against it, how large they are, what changed and why, what may behave differently, how the tests went and what to try, with the merge, keep and discard choices underneath. The code of each change is one click away. A task that only plans has the plan itself, in full, as its result.

When the project folder is a git repository, each task works on its own branch in its own worktree, so your files are untouched until you say so. The Changes panel, opened from "See the code" or the top bar, shows the code the task changed. On the result page or there you accept (merge into the branch you were on), keep the branch for later, or discard. Changes you have not committed are not seen by the task. A folder that is not a git repository is written to directly and has no review step. A repository on a computer where git cannot run is not treated as such a folder: the app says what is missing and does not start a task there. ⌘K jumps to a task by name.

A plus beside Discussions and Tasks in the list starts one in that project; the new-task form otherwise stays on the project you last worked in. The window is laid out like an editor. The bar along the top is the git status of what you are looking at: the project, the branch the task started from and the task's own branch, how many files the task has changed with lines added and removed (click it to open Changes), and your own checkout, either clean or with its count of uncommitted files. The strip of icons at the far left shows and hides the task list and the Changes panel. In the task list, clicking a project's name folds its tasks away and clicking it again brings them back; a folded project still shows a dot when a task inside is waiting for you, has changes to review, or is running. The task list, the conversation and Changes can each be dragged wider or narrower. Text is small by default; Settings has three text sizes.

To try the app without a model or a key, run `uv run python demo/desktop/serve.py` and open `http://127.0.0.1:8765/app/`. It serves the real UI and backend with scripted agents and a small sample repository in a temporary folder.

To work on the UI itself, run the backend and `npm --prefix desktop run dev` (hot reload at `http://localhost:5173`). Tests: `npm --prefix desktop test`.

**Desktop app.** Build it once (needs [Rust](https://rustup.rs) as well as Node.js):

```bash
npm --prefix desktop install
npm --prefix desktop run tauri build
```

The app lands in `desktop/src-tauri/target/release/bundle/macos/`. It starts the backend itself when it opens and stops it when it quits, so there is nothing else to run. It is unsigned and uses this checkout and `uv`; set `AGENT_TEAM_HOME` if you move the checkout. If the backend fails to start, the window shows the reason; the full output is in `~/Library/Logs/dev.matagent.desktop/backend.log`. `npm --prefix desktop run tauri dev` runs the app with hot reload.

**An app you can give to someone else** (Apple-silicon Macs):

```bash
npm --prefix desktop run bundle
```

This makes `desktop/src-tauri/target/release/bundle/dmg/Carma_<version>_aarch64.dmg` (about 22 MB). That app carries the backend and its own `uv`, so the other person needs neither this repository nor Python. The program is built without the paths of the machine that made it, so your home folder and user name do not travel with it. The first time it opens it downloads Python and the libraries (a minute or two, needs the internet); after that it opens in a second or two. Everything it writes (API keys, `mcp.json`, databases, the Python environment) goes to `~/Library/Application Support/dev.matagent.desktop/`, never into the app. They still need an API key or a running Ollama; the app says so until one is there. The app is not signed by Apple, so macOS asks before the first open: see [docs/INSTALL.md](INSTALL.md) ([中文](INSTALL.zh.md)). Updating means installing a newer dmg over the old app; the data stays.

A bundled app opened from `bin/mat-agent-desktop` still runs this checkout with your own keys and data, because the script sets `AGENT_TEAM_HOME`.

**The team.** Settings → Team lists the agents of the five steps. Each can be renamed, given another persona (who it is and what it looks after) and turned off; "Reset" brings back the default. Every step keeps at least one agent. Most tasks use only the first agent of a step that is on, and the others join on large tasks, so turning those off makes large tasks quicker and cheaper. The fixed instructions (how files are written, when to ask you, how a review ends) are not editable. Changes apply from the next task on and are kept in `data/team.json`.

**Notifications.** The desktop app posts a system notification when an agent is waiting for your answer, when a task ends with changes to review, and when a task fails, unless you are looking at that task. The Dock icon shows how many tasks are waiting on you. Switches and a test button are in Settings.

The backend only accepts browser requests from `localhost`. Phone access is planned.

### Interactive CLI

![CLI demo](../demo/cli-demo.gif)

```bash
mat-agent-cli
```

Features:
- Bottom status bar showing LLM, model, and mode
- Token usage tracking per agent
- Slash commands (`/help`, `/model`, `/mode`, `/tokens`, etc.)
- Auto mode detection from your input
- Plan confirmation before execution
- Follow-up questions after each task

### Full Stack (backend + web UI)

```bash
mat-agent
```

Starts:
- **Backend API** at `http://localhost:8000`
- **Gradio UI** at `http://127.0.0.1:7860`

### CLI Commands

| Command | Description |
|---|---|
| `/help` | Show all commands |
| `/llm [provider]` | Switch LLM provider or list all 10 providers |
| `/key [set\|remove\|urls]` | Manage API keys (masked display, `.env` storage) |
| `/model [name]` | Switch model or list available models |
| `/mode <mode>` | Switch mode (thinking/coding/brainstorming/architecture/execution) |
| `/status` | Connection and model info |
| `/tokens` | Token usage for current session |
| `/mcp` | List MCP servers, status, and tools |
| `/mcp connect` | Connect to all configured MCP servers |
| `/mcp add <name>` | Add a new MCP server (interactive) |
| `/mcp search <query>` | Search for MCP servers by domain |
| `/skills` | List installed skills |
| `/ask <question>` | Ask a single question (direct LLM, no agents) |
| `/chat` | Enter chat mode (direct LLM conversation, stateless) |
| `/scan [path]` | Scan a repo/directory (structure, functions, patterns) |
| `/plan <task>` | Plan-only mode (no execution) |
| `/exec <task>` | Plan + execute with directory selection |
| `/clear` | Clear screen |
| `/exit` | Exit |

## Agent Pipeline

Tasks are automatically classified by complexity (simple/medium/complex) and routed to the appropriate pipeline tier.

### Simple Tasks (4 LLM calls)
Legacy single-agent pipeline for quick, focused tasks.

| Phase | Agent | Role |
|---|---|---|
| 01 Intake | ORCHESTRATOR | Parse request, ask clarifying questions |
| 02 Plan | PLANNER | Execution plan, file tree |
| 03 Execute | EXECUTOR | Write code, generate output |
| 04 Verify | REVIEWER | Quality review, fix loops (up to 3) |

### Medium Tasks (5 or 6 LLM calls)
One named agent per stage.

| Phase | Agents | Role |
|---|---|---|
| 01 Intake | Lumusi | Engineering manager — what is wanted, what for, and what is unclear. In `thinking` and `brainstorming` mode Ivor (product manager) joins the discussion |
| 02 Think | Soren | Systems architect — deep analysis |
| 03 Plan | Atlas | Project lead — execution plan |
| 04 Execute | Kai | Senior implementer — write code |
| 05 Review | Quinn | QA lead; is given the result of the project's own tests |

### Complex Tasks (10+ LLM calls)
Full 12-agent pipeline with parallel groups and synthesis.

| Phase | Agents | Role |
|---|---|---|
| 01 Intake | Lumusi → Ivor | Dual orchestrator with discussion + synthesis |
| 02 Think | Soren → Mika | Architect + domain expert analysis |
| 02b Challenge | Vera | Devil's advocate — find gaps and risks |
| 03 Plan | Atlas → Nora | Project lead + dependency mapper |
| 04 Execute | Kai → Dev | Implementer + artifact builder |
| 04b Integrate | Sage | Integration specialist — merge outputs |
| 05 Review | Quinn | QA lead; is given the result of the project's own tests |

Each multi-agent stage uses **sequential discussion**: Agent 1 produces output, Agent 2 reviews it and adds their perspective, then the lead agent synthesizes both into a single canonical output for downstream stages. Stages communicate via structured `---HANDOFF---` blocks with pass/blocked status.

## Modes

| Mode | Best for |
|---|---|
| `thinking` | Logical analysis, step-by-step reasoning, problem decomposition |
| `coding` | Code generation, implementation, bug fixes |
| `brainstorming` | Idea generation, creative exploration, SCAMPER |
| `architecture` | System design, database schemas, deployment planning |
| `execution` | Build + run code, with sandboxed command execution |

## LLM Providers

The system supports **10 LLM providers** (2 local + 8 frontier), all switchable at runtime in the app's status bar or with `/llm` and `/key`.

### Supported Providers

| Provider | Light agents | Analysis, planning, code, review | Key |
|---|---|---|---|
| **Anthropic** | `claude-haiku-5-5` | `claude-sonnet-5-6` | `ANTHROPIC_API_KEY` |
| **OpenAI** | `gpt-6-luna` | `gpt-6.2-sol` | `OPENAI_API_KEY` |
| **Google** | `gemini-3.5-flash-lite` | `gemini-3.8-flash` | `GOOGLE_API_KEY` |
| **DeepSeek** | `deepseek-flash` | `deepseek-flash` | `DEEPSEEK_API_KEY` |
| **Mistral** | `mistral-small-latest` | `mistral-large-latest` | `MISTRAL_API_KEY` |
| **Groq** | `openai/gpt-oss-20b` | `openai/gpt-oss-120b` | `GROQ_API_KEY` |
| **Together** | `deepseek-ai/DeepSeek-V4.1-Flash` | the same | `TOGETHER_API_KEY` |
| **Cohere** | `command-a-plus-05-2026` | the same | `COHERE_API_KEY` |
| **Hugging Face** | `deepseek-ai/DeepSeek-V4.1-Flash` | the same | `HF_TOKEN` |
| **OpenRouter** | free models, read live | free models, read live | `OPENROUTER_API_KEY` |
| **Ollama** (local) | `qwen2.5-coder:7b` | `qwen3:14b` if installed, otherwise the model you have | none |

These are the defaults: `tier_models` in `src/agent_team/llm/providers.py`, and `PROVIDER_MODELS` in `src/agent_team/config.py` for Ollama. Providers retire models: when one of these is gone, the app looks at the provider's own list, moves on to another one named in the code, and says so on the task's page. A model you picked yourself is never replaced.

### API Key Management

API keys are stored locally in a `.env` file (gitignored) and masked on display.

```
/key                        # Show all key status (masked)
/key set openai sk-abc...   # Store a key
/key remove openai          # Remove a key
/key urls                   # Show signup URLs for all providers
```

You can also set keys via environment variables directly:
```bash
export OPENAI_API_KEY="sk-..."
export ANTHROPIC_API_KEY="sk-ant-..."
```

### Switching Providers

```
/llm                    # List all providers
/llm anthropic          # Switch to Anthropic
/llm openai             # Switch to OpenAI
/llm ollama             # Switch back to local Ollama
/model claude-opus-5-6  # Use one model for every agent
```

In the app, both are in the status bar. **Matched to each agent** uses the two models of the table above; picking a model uses it for every agent, until you go back. The provider and the model you chose are remembered the next time the app starts. With nothing chosen, the app starts on the first provider that has a key, in the order OpenRouter, Anthropic, OpenAI, Google, DeepSeek, Mistral, Groq, Together, Cohere, Hugging Face, and on Ollama when there is none.

### Which model to use

A task makes 4 to 13 model calls with long prompts, so the model matters
more than anything else you configure.

| Source | Cost | What to expect |
|---|---|---|
| A paid key (Anthropic, OpenAI, Google…) | Per token | The best results. Add the key in Settings or with `/key set`. |
| OpenRouter free models | Free (needs a free OpenRouter key) | Good enough for small tasks. They are rate limited often and are retired without notice; the app moves to another free model when that happens. |
| Groq, Google free tiers | Free (needs their key) | Fast, with daily request and token caps that a few tasks can use up. Check the provider's page for the current limits. |
| Ollama (local) | Free, offline | Depends on your machine. On 16 GB of memory, one model of about 9B parameters fits (for example `ollama pull qwen3.5:9b`, a 6.6 GB download); expect it to be slower and weaker than the cloud models. |

To run a local model: install [Ollama](https://ollama.com), pull one
model, start Ollama, then pick `ollama` as the provider. One model is
enough: an agent whose usual model is not installed uses one that is, and
the task's page says so. On a machine with little memory that is also the
better choice, since Ollama does not have to swap two models in and out.

### Auto: use what is available, in order

The provider `auto` does not call a model itself. For each agent call it
hands the work to the first source that can answer and moves on when
that one fails: rate limited, out of quota, not running, or cut off
partway. Each switch leaves one line in the task's timeline.

- Default order: your own sources (below), then every provider that has a key, then Ollama.
- Sources that cannot be used right now (no key, Ollama not running) are skipped.
- A source that failed before producing any text is tried last for the next 10 minutes.
- To change the order, add `"auto_order": ["openrouter", "groq", "ollama"]` to `agent_team.config.json`.

Pick **Auto** in the desktop app's status bar, or `POST /providers/switch`
with `{"provider": "auto"}`.

### Your own model source

Anything that can turn a prompt into text can be a source. Put a Python
file in `local_providers/` (next to `.env`; in the installed app, in its
data folder) that sets `PROVIDER` to an `LLMProvider`
(see `src/agent_team/llm/base.py`):

```python
# local_providers/my_source.py
from agent_team.llm.base import LLMProvider

class MySource(LLMProvider):
    name = "my-source"                 # what /providers/switch takes
    label = "My source"                # what the app shows
    tier_models = {"fast": "small", "reasoning": "large"}   # optional

    async def stream(self, system_prompt, messages, emitter, agent_name, **kwargs):
        ...   # emit agent_start, token, agent_done; on failure emit error and return ""
    async def call(self, system_prompt, messages, **kwargs): ...
    async def list_models(self): return ["small", "large"]
    def get_active_model(self): return "small"
    def set_active_model(self, model): ...
    async def health_check(self): return {"status": "ok"}

PROVIDER = MySource()
```

The folder is loaded when the backend starts and is ignored by git, so
what you put there stays on your machine and is never part of a packaged
app. When it holds at least one source, the backend starts on `auto`
with your sources first. A file that fails to load is logged and
skipped. `AGENT_TEAM_LOCAL_PROVIDERS=off` turns the folder off.

### Ollama (local, offline)

```bash
ollama pull qwen2.5-coder:7b
mat-agent-cli
```

### HuggingFace (cloud API or local TGI)

```bash
/key set huggingface hf_...
/llm huggingface
```

**Local TGI server** (fully offline):
```bash
docker run --gpus all -p 8080:80 \
  ghcr.io/huggingface/text-generation-inference:latest \
  --model-id Qwen/Qwen2.5-Coder-7B-Instruct

export HF_API_URL="http://localhost:8080"
```

## Recommended Models

### Ollama (local)

| Model | VRAM | Code Quality | Reasoning |
|---|---|---|---|
| `qwen2.5-coder:32b` | 20 GB | ★★★★★ | ★★★★ |
| `qwen2.5-coder:14b` | 10 GB | ★★★★ | ★★★ |
| `deepseek-r1:14b` | 10 GB | ★★★ | ★★★★★ |
| `qwen2.5-coder:7b` | 5 GB | ★★★ | ★★★ |

### Cloud

The defaults are in [Supported Providers](#supported-providers). For harder work pick a stronger model for every agent, for example `claude-opus-5-6` or `gpt-6.3-astra`; it costs more per task.

## Projects: rules, documents, artifacts, discussions

A folder you work in is a project. A task started anywhere inside a git repository joins the project of that repository; a plain folder is a project of its own. What a project keeps is stored in `data/projects.db`, never in your repository.

**Rules** are what the agents are told about working in the project. They come from six places:

| From | Starts as | Example |
|---|---|---|
| Rule files in the repository (`CLAUDE.md`, `AGENTS.md`, `.claude/rules/*.md`) | active, read-only | your own conventions |
| The project's configuration, read when it is added (no model, under a second) | active | "Run the tests with `uv run pytest`", "Do not edit `uv.lock` by hand" |
| Analysis, written by the model | suggested | "Round money once, at the end of checkout" |
| A discussion, when you state a standing rule in it | suggested | "Every new string goes through `t()`" |
| A meeting you approved | active | "A refund over 500 needs a person's approval" |
| You | active | anything |

Rules read from configuration files are read again whenever the rules are listed and before each task, so they follow the files; a rule you reworded keeps your wording. A suggested rule does nothing until you accept it; removing one marks it ignored, so the next analysis does not suggest it again. Active rules are added to the instructions of the planner, executor and reviewer; a rule with `paths` is given only when the work touches matching files. Rules use at most about 1,200 tokens (400 with a local model), taken out of the allowance for project files rather than added to it. Each task reports which rules it carried in a `project_context` event. Export writes the active rules to `.claude/rules/agent-team.md` in your folder, uncommitted, for you to review.

**Documents** are written on request (`POST /projects/{id}/analysis`, or "Understand this project" when importing): a brief, an overview, setup, development, modules, data flow and two Mermaid diagrams, plus suggested rules. They are written from the committed files (`HEAD`), not from what you are in the middle of editing, by the model you have configured. About ten model calls. What the model writes is checked against the files: a document naming a file that does not exist gets a warning, a diagram that is not a flowchart is dropped, and a suggested rule must point at files that exist. Documents are marked stale when `HEAD` moves on; refreshing is always a button, never automatic.

**Artifacts** are what the project's tasks produced besides code: plans, answers from tasks that only answer, documents and queries.

**Meetings** turn notes into decisions the agents keep to. Paste the notes or a transcript (up to 50,000 characters; they are sent to the model you have connected) and one model call picks out the decisions, the to-dos and the open questions, each with the words it rests on. The program looks those words up in the notes and says so when they are not there. You agree or disagree with every decision, and may reword it; only then can the meeting be approved. Approving saves the result among the Artifacts, and each agreed decision marked "make it a rule" becomes an active rule, given to the planner, executor and reviewer like any other. A to-do can be opened as a new task. A later decision does not switch off an earlier rule that says the opposite: do that on the Rules page. Deleting the notes leaves the rules and the artifact.

**Discussions** are for talking work through before anyone writes code. One agent (Atlas) answers each message, having read the project's rules, brief and the files the message is about; it changes nothing. "Ask the team" runs one round of the brainstorming pipeline instead. Once it is clear what to build, the discussion carries a plan, and "Implement this plan" starts a coding task that builds that plan as it stands, skipping the planning stage.

**Chats** are discussions that belong to no project, for ideas and questions that need no repository. Nothing is read and nothing is changed. If a chat does arrive at a plan, it can be built in a project you pick, or in a new one made from there. Each reply shows the tokens it took, when the model source reports them.

| Method | Path | Purpose |
|---|---|---|
| POST | `/projects` | Add a project: `{source: "local", path}` or `{source: "git", url, dest}`, or `{source: "new", path}` for an empty folder to make; the first two with `analyze: true` to write its documents straight away |
| GET | `/projects`, `/projects/{id}` | Projects with their analysis state and counts (poll while `analysis.status` is `queued` or `running`) |
| DELETE | `/projects/{id}` | Remove a project from Carma with its tasks, discussions, rules, docs and artifacts. Its folder is untouched. Unmerged changes are first committed on their task's branch; if that fails it answers 409 `unsaved_changes`, and `?discard=true` deletes them |
| POST | `/projects/{id}/analysis` | Write or refresh the documents |
| GET | `/projects/{id}/docs` | Sections, diagrams, warnings |
| GET, POST | `/projects/{id}/rules` | List (reads the configuration files again first), add |
| PATCH, DELETE | `/projects/{id}/rules/{rule}` | `{status: active\|off\|ignored\|proposed, text, paths}`; deleting a suggestion marks it ignored |
| POST | `/projects/{id}/rules/accept-all`, `/rules/export` | Accept every suggestion; write the rule file |
| GET | `/projects/{id}/artifacts`, `/artifacts/{id}` | What tasks produced |
| POST | `/projects/{id}/artifacts/{a}/build` | Build a plan a task stopped at, in a new coding task |
| GET, POST | `/projects/{id}/meetings` | List; add `{notes, title}` and have the notes read |
| GET, DELETE | `/projects/{id}/meetings/{m}` | One meeting (poll while `status` is `reading`); forget its notes |
| PATCH | `/projects/{id}/meetings/{m}/items/{i}` | `{status: accepted\|rejected\|proposed, standing, text, who, due}` |
| POST | `/projects/{id}/meetings/{m}/retry` | Read the notes again after a failure |
| POST | `/projects/{id}/meetings/{m}/approve` | Keep it: an artifact, and rules. 409 while a decision has no answer |
| POST | `/projects/{id}/discussions` | Start a discussion: `{content}` |
| POST | `/discussions` | Start a chat that belongs to no project: `{content}` |
| GET | `/discussions`, `/discussions/{id}` | Discussions and chats (a chat has `project_id: null`; poll while `pending`) |
| POST | `/discussions/{id}/messages` | `{content}`, or `{team: true}` for a round by the whole team |
| POST | `/discussions/{id}/implement` | Start the coding task; returns `{task, discussion}`. A chat names where: `{project_id}` |

Error details and the documents are written in the language of the request's `Accept-Language` (`zh` or English).

The analysis is a small in-repo implementation behind one function (`projects/analysis.py: analyse`), so a dedicated analyser can replace it without touching the rest.

## Tasks API (background runs)

A task is a pipeline run that keeps going when the client disconnects. Events are stored in `data/tasks.db`, so a client can reconnect and resume. Several tasks can run at once.

### What the agents see of your project

When a task has a folder (`execution_path`), the folder is read once as the task starts and every agent is given:

- the list of its files (in a git repository, the files git would track: `.gitignore` is honoured);
- the full text of the files that matter most for the request, up to about 8,000 tokens (`PROJECT_CONTEXT_MAX_TOKENS` in `config.py`). Files named in the request come first, then files whose name or contents match its words;
- the names of the files it was not shown, each with the reason.

A file is shown whole or not at all, so an agent never edits from a partial view. These are never shown: files that may hold secrets (`.env`, keys, files containing something that looks like a credential), files that are not text, files over 60 KB, and lock files. If a task replaces a file the agents did not see in full, the timeline says so. In a large project only part of the code fits, so name the files you mean in the request.

Agents can write only inside the task's folder: a path that climbs out of it is skipped.

| Method | Path | Purpose |
|---|---|---|
| POST | `/tasks` | Create a task: `{prompt, mode, execution_path, plan_only}`. A task needs a folder (`execution_path`) unless it only plans (`plan_only`); without either the answer is 422 |
| GET | `/tasks` | List tasks with status and any pending question |
| GET | `/tasks/{id}` | One task |
| GET | `/tasks/{id}/events?after=N` | Stored events after sequence `N` |
| WS | `/tasks/{id}/stream?after=N` | Replay, then live events until the task ends |
| POST | `/tasks/{id}/reply` | Answer an agent's question: `{content}`, optionally with `answers: [{question, answer}]` |
| POST | `/tasks/{id}/cancel` | Cancel |
| GET | `/tasks/{id}/changes` | Files an isolated task changed, with diffs |
| GET | `/tasks/{id}/change-stats` | Just the totals: `{files, additions, deletions}` |
| POST | `/tasks/{id}/accept` | `{mode}`: `merge` into the starting branch, or `keep` the task's branch |
| POST | `/tasks/{id}/discard` | Delete the task's changes, worktree and branch |
| GET | `/repo-status?path=` | Whether a folder can be isolated, its branch, uncommitted file count |

```bash
curl -X POST localhost:8000/tasks -H 'Content-Type: application/json' \
  -d '{"prompt": "Write a function that reverses a string", "plan_only": true}'
```

- **Statuses**: `queued`, `running`, `waiting_for_user`, `completed`, `failed`, `cancelled`, `interrupted`.
- **Resuming**: every stored event has an increasing `seq`. Reconnect with `?after=<last seq you saw>`. Live-only events (`token`, `agent_partial`) have `seq: null`.
- **Replying over the stream**: send `{"type": "reply", "content": "..."}` on the WebSocket.
- **Questions**: a `waiting_for_user` event has the whole ask as text in `question` and, question by question, in `questions`: `[{id, text, multi, options}]` (no options means a typed answer). A client that shows them one by one can send `answers: [{question, answer}]` with its reply; `content` is still required and is what the agents read. Understanding and planning are the only stages that ask, each at most once.
- **The plan**: before a task builds, it sends a `waiting_for_user` event with `"about": "plan"`. Reply `Build it` to go on; any other reply is taken as a change, and the plan is written and shown again. A task made from a discussion's plan does not ask.
- **The project's tests**: before each review the backend runs the project's own tests on what was written, and gives the reviewer the result. It asks first, once per project, with a `waiting_for_user` event whose `about` is `"tests"`: reply `Run them` to allow it, anything else refuses. The answer is kept as the project's `run_tests` (`""`, `"yes"`, `"no"`) and changed with `PATCH /projects/{id}` `{"run_tests": true}`, or on the project's Rules page. A `tests` event carries `status` (`running`, `passed`, `failed`, `not_run`), `command`, `passed`, `failed`, the end of the `output`, `failed_before` (they failed without this work too), and a `reason` when nothing was run. The tests run in a throwaway copy of the folder, without its `.env` files, inside macOS's `sandbox-exec`: they can write only there, reach only this computer's own address, and cannot read `~/.ssh`, the keychain and the like, or the app's own data. They still run code nobody has read, which is why you are asked. pytest, unittest, `npm test` and `node --test` are recognised; packages are taken from the project's own `.venv` or `node_modules` and never installed. They are stopped after 120 seconds. On other systems nothing is run. The command line does not run them.
- **Stages**: a `stages` event lists the stages this run goes through, in order (`orchestrator`, `thinker`, `planner`, `executor`, `reviewer`), so a client can show progress.
- **Outcome**: a run that was reviewed sends an `outcome` event before `complete`: `{summary, verdict}`, read from the two lines every review now closes with. `summary` is one or two sentences on what was done, in the user's language; `verdict` is `approved`, `needs_work` or empty. Either may be empty when the reviewer left its line out.
- **Change report**: a run that wrote files also sends `change_report`. The reviewer writes `changes` (`what`, `why`, `places`), `affects` and `try`; the backend counts the rest: `files` with lines added, removed and where, `size` (`level`, `percent` of the code without tests, `new_project`), `used_by` (files that import a changed one, found by searching their text, so a guide and not a proof), `tests_added` and `tests_changed` (earlier test files that lost or changed lines). A place the reviewer names counts only if the run really changed that file.
- **Isolation**: a task that writes into a git repository with at least one commit gets a branch (`task/<title>-<id>`) and a worktree under `data/worktrees/` (`AGENT_TEAM_WORKTREES_DIR`), cut from `HEAD`. When it ends with changes its `review` is `pending` until you accept or discard. A merge that would conflict or overwrite uncommitted changes is refused with 409 `{code, message, files}` and leaves the repository as it was.
- **Concurrency**: `AGENT_TEAM_MAX_CONCURRENT_TASKS` (default 2). Isolated tasks can share a repository; two tasks cannot write into the same non-git `execution_path` at once (HTTP 409).
- **Where files are written**: API keys (`.env`), `mcp.json`, `data/`, `plans/` and learned skills live in the checkout. Set `AGENT_TEAM_DATA_HOME` to keep them somewhere else; the packaged desktop app does.
- **Access token** (optional): set `AGENT_TEAM_API_TOKEN` to require `Authorization: Bearer <token>` on every endpoint that changes something or runs a model: `/tasks`, the keys, switching source or model, and the older `/ask`, `/chat` and `/ws`. A WebSocket client that cannot set headers sends `{"type": "auth", "token": "..."}` as its first message. The command line and the Gradio page read the same variable and send it, so set it for them as well as for the backend.
- **Limits**: tasks that were active when the backend stopped are marked `interrupted`, not resumed.

## MCP Integration (External Tools)

The agent team supports [MCP (Model Context Protocol)](https://modelcontextprotocol.io/) for connecting external tools and services. MCP servers give agents access to databases, file systems, APIs, and more.

### Quick Start

```bash
# 1. Copy the example config
cp mcp.json.example mcp.json

# 2. Edit to enable the servers you need
# 3. In the CLI:
/mcp connect      # Connect to configured servers
/mcp tools        # See available tools
```

### Adding MCP Servers

**Interactive:**
```
/mcp add sqlite
  Type: stdio
  Command: uvx
  Arguments: mcp-server-sqlite --db-path data/db.sqlite
  Description: SQLite database management
  Triggers: database, sql, query
```

**Manual** — edit `mcp.json`:
```json
{
  "mcpServers": {
    "sqlite": {
      "type": "stdio",
      "command": "uvx",
      "args": ["mcp-server-sqlite", "--db-path", "data/db.sqlite"],
      "triggers": ["database", "sql", "query"],
      "enabled": true
    }
  }
}
```

### Auto-Execute Database Queries

When a database MCP server is connected, the pipeline automatically:
1. **Discovers schema** — calls `db_list_tables` and `db_describe_table` before the pipeline starts
2. **Injects context** — agents see full table/column definitions in their prompts
3. **Extracts SQL** — parses SQL from planner output (supports multiple formats)
4. **Executes queries** — runs SQL via MCP `db_query` and displays results inline
5. **Skips confirmation** — bypasses "Execute this plan?" when data is already returned

No special prompting needed — just ask natural language questions like "show me all patients with active prescriptions".

**Setup (per machine):** `mcp.json` is gitignored — each machine needs its own copy with correct local paths. Copy `mcp.json.example` to `mcp.json` and update the `local-db` entry with your MCP server path and `DB_CONFIG_PATH`. The pipeline reads `DB_CONFIG_PATH` from `mcp.json` env to find your database connection profile.

### Keyword Triggers

When your request mentions domains like "database", "git", "web", etc., the CLI automatically suggests relevant MCP servers or skills. Search for servers:

```
/mcp search database
/mcp search git
/mcp search web
```

### Local vs Remote MCP

| MCP Type | Local LLM | Frontier LLM |
|---|---|---|
| **stdio** (local subprocess) | Supported | Supported |
| **SSE** (remote server) | Not supported | Supported |

Local LLMs (Ollama/HuggingFace) can only use local stdio MCP servers. For remote SSE servers, switch to a frontier LLM (`/llm openai`) or download the server source code to run locally.

## Customization

**Switch provider/model at runtime:**
```
/llm anthropic
/model claude-opus-5-6
```

**Change the default models**: edit `PROVIDER_MODELS` in `src/agent_team/config.py`:
```python
"ollama": {"fast": "qwen2.5-coder:7b", "reasoning": "qwen2.5-coder:14b"},
```

**Store plans elsewhere:**
```bash
export AGENT_TEAM_PLAN_DIR="~/Documents/agent-plans"
```

## Installation

```bash
cd AI-Agent-Team
chmod +x setup.sh && ./setup.sh
```

`setup.sh` will:
1. Install Python dependencies via `uv sync`
2. Create `mat-agent` and `mat-agent-cli` symlinks in `~/bin`
3. Add `~/bin` to your PATH (if not already there)
4. Check Ollama installation and available models

After setup, open a new terminal (or `source ~/.zshrc`) and you're ready.

## Project Structure

| Directory | Purpose |
|---|---|
| `bin/` | Entry point scripts (`mat-agent-cli`, `mat-agent`, `mat-agent-desktop`, `start.sh`) |
| `desktop/` | Desktop UI (React + TypeScript) for the Tasks API |
| `src/agent_team/` | Main Python package |
| `src/agent_team/cli/` | Rich interactive REPL + classic CLI |
| `src/agent_team/server/` | FastAPI backend (REST + WebSocket) |
| `src/agent_team/ui/` | Gradio web UI + standalone HTML |
| `src/agent_team/agents/` | Agent definitions, prompts, pipeline orchestrator, debate |
| `src/agent_team/llm/` | LLM provider abstraction (10 providers, runtime switching) |
| `src/agent_team/mcp/` | MCP integration (JSON-RPC 2.0 stdio client, tool registry) |
| `src/agent_team/memory/` | SQLite + vector storage, hybrid search, session indexing |
| `src/agent_team/learning/` | Self-learning (knowledge extraction, pattern recognition) |
| `src/agent_team/files/` | Code file writer + directory scaffolding |
| `src/agent_team/security/` | Command sandbox, input validation, workspace isolation |
| `src/agent_team/skills/` | Skill registry + SKILL.md loader |
| `src/agent_team/tasks/` | Background tasks — persisted, resumable pipeline runs |
| `src/agent_team/projects/` | Projects — rules, documents, artifacts and discussions for a folder |
| `skills/` | Skill definitions (thinking, coding, brainstorming, architecture, execution) |
| `data/` | Runtime data — SQLite, sessions (gitignored) |
| `plans/` | Generated plans (gitignored) |

## Sharing / Distribution

**The app:** `npm --prefix desktop run bundle` makes a `.dmg` for other Macs; see [Desktop UI](#desktop-ui-tasks-live-agent-output) and [docs/INSTALL.md](INSTALL.md).

**Zip:**
```bash
# .gitignore is respected — runtime data, venv, caches excluded
zip -r agent-team.zip . -x '.venv/*' '__pycache__/*' 'data/*' 'plans/*' '.idea/*' '.DS_Store' 'mcp.json'
```

The `.gitignore` excludes: `.venv/`, `__pycache__/`, `data/` (runtime SQLite + sessions), `plans/` (generated plans), `mcp.json` (user-specific MCP config), `.idea/`, `.DS_Store`, and secrets.

Recipients just run:
```bash
unzip agent-team.zip -d "AI Agent Team"
cd "AI Agent Team"
./setup.sh
```

## Version History & Accuracy Progress

Each version improved the agent team's output quality, measured against frontier LLM (Claude Opus) on identical complex tasks.

| Version | Score | Gap | Key Changes |
|---|---|---|---|
| **v2.0** | — | — | File creation, plan storage, execution path fixes |
| **v2.1** | — | — | Rich interactive CLI, token tracking, slash commands |
| **v2.3** | — | — | 10 LLM providers, API key management |
| **v2.5** | — | — | MCP integration, /ask & /chat commands |
| **v3.0** | 57/100 | 40 pts | Agent debate, session context, /scan, chain-of-thought, thinking model |
| **v3.0 r2** | 71/100 | 26 pts | Prompt optimization (specificity rules, stronger challenger) |
| **v3.0 r3** | 70/100 | 27 pts | RAG file reading (top 5 files), few-shot examples in THINKER |
| **v3.1** | 76/100 | 21 pts | PLANNER few-shot, REVIEWER rules, larger RAG budget (8000 chars) |
| **v4.0** | — | — | Pipeline fixes, plan reuse, 3-tier model routing, scan security, path auto-detect, file traceability |
| **v5.0** | 85/100 | 3 pts | Task complexity routing, color-coded file diffs, autonomous error learning |
| **v6.0** | — | — | 12-agent collaborative pipeline, sequential discussion, stage synthesis, structured handoffs |
| **v6.1** | — | — | Claude Code-style CLI redesign, plan-execute fix |
| **v6.2** | — | — | MCP auto-execute SQL, auto schema discovery, loading spinner, multi-pattern SQL extraction |

For detailed changelogs per version, see [CHANGES.md](../CHANGES.md).
