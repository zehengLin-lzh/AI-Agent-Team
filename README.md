# Carma

A desktop app for the Mac in which a team of AI agents plans, writes and reviews code in your projects.

![One task, from the request to the merge](demo/desktop-demo.gif)

*The real app with scripted agents, so the recording needs no model. `bash demo/desktop/record.sh` makes it again.*

- **You decide.** Nothing is built until you accept the plan, and you can stop there and keep just the plan. In a Git repository each task works on its own branch. Nothing reaches your files until you accept it. (A folder without Git is written to directly.)
- **Tests, not promises.** With your permission, your project's own tests run on the new code in a sealed copy before it is reviewed.
- **It asks first.** When something is unclear, you get a few choices to pick from.
- **Projects.** Each folder keeps its own rules, documents, meetings, discussions and tasks.
- **Meetings become rules.** Paste the notes, agree to what was decided, and the agents keep to it from then on.
- **Your model.** Bring a key for Anthropic, OpenAI, Google and seven more, or run a local model with Ollama.

## Install

You need a Mac with Apple silicon. Someone gives you the `.dmg`, or you build it with [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs) and [uv](https://docs.astral.sh/uv/):

```bash
git clone https://github.com/zehengLin-lzh/AI-Agent-Team.git
cd AI-Agent-Team
npm --prefix desktop install
npm --prefix desktop run bundle   # the .dmg is in desktop/src-tauri/target/release/bundle/dmg/
```

1. Drag the app to Applications and open it. macOS asks once, because it is not signed by Apple: [how to allow it](docs/INSTALL.md) ([中文](docs/INSTALL.zh.md)).
2. Choose English or Chinese and follow the welcome. It shows what the app does with a practice run, connects an AI (an API key, or [Ollama](https://ollama.com) on your Mac), and picks a folder.
3. Say what you want, press Start. The question mark at the bottom left shows the welcome again.

Git repositories need Git: `xcode-select --install`.

## Try it without a model

```bash
npm --prefix desktop install && npm --prefix desktop run build
uv run python demo/desktop/serve.py
```

Then open <http://127.0.0.1:8765/app/>. The agents are scripted; everything else is the real app.

## Command line

```bash
./setup.sh        # once
mat-agent-cli
```

## Develop

```bash
uv run pytest
npm --prefix desktop test
```

## More

- [Reference](docs/REFERENCE.md): every feature, the providers and their models, the API, MCP, the CLI commands
- [Changes](CHANGES.md)

| Problem | Fix |
|---|---|
| "did not accept the API key" | Enter the key again in Settings |
| "Git is not installed" | `xcode-select --install` |
| Ollama has no model | `ollama pull qwen2.5-coder:7b` |
| `mat-agent-cli: command not found` | Run `./setup.sh`, then open a new terminal |

## License

[Business Source License 1.1](LICENSE). Free to use, except to offer it to others as a hosted or embedded product that competes with the paid version. Each version becomes Apache 2.0 on 2030-12-25, or four years after it is first published, whichever comes first.

Copyright (c) 2026 Zeheng Lin.
