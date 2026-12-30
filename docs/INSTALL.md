# Installing Carma (Mac)

For Macs on macOS 12 or newer. There are two files, and only the one for your Mac opens. Apple menu → **About This Mac** says which you have:

- **Chip: Apple M1** or later: `Carma_x.y.z_aarch64.dmg`
- **Processor: Intel**: `Carma_x.y.z_x64.dmg`

## 1. Install

1. Double-click the `.dmg` file for your Mac.
2. Drag **Carma** onto the **Applications** folder.

If you had "Mat Agent Team": Carma is its new name. Move the old app to the Trash once Carma is installed; your tasks and settings stay.

## 2. The first open

The app is not signed with an Apple developer certificate yet, so macOS stops it the first time. You do this once:

1. Double-click **Carma** in Applications.
2. When macOS says it cannot verify the app, click **Done** (not "Move to Trash").
3. Open **System Settings → Privacy & Security** and scroll down to "Security".
4. Next to "Carma was blocked…", click **Open Anyway** and confirm with your password.

From then on it opens with a double-click.

If that button does not appear, run this in Terminal and open the app again:

```bash
xattr -dr com.apple.quarantine "/Applications/Carma.app"
```

## 3. The first start takes a moment

The first time, the window says "Getting things ready": the app is downloading Python and the libraries it needs.

- It needs an internet connection and takes about 1–2 minutes.
- Only the first time. After that it opens in a few seconds.

If it fails, the window says why. Click **Try again**.

## 4. Follow the welcome

The first time, the app asks whether you want English or Chinese, then shows what it does, lets you click through a practice run, and helps you connect an AI and choose a folder. You can start reading while step 3 is still downloading. The question mark at the bottom left opens it again; the language can be changed in Settings.

If you skipped it, this is how to give the app a model yourself. Either:

- **A cloud model**: click the gear at the bottom left, paste your key under API keys, and close Settings. The first key is put to use right away; with several providers, choose one in the status bar at the bottom of the window.
- **A local model**: install and open [Ollama](https://ollama.com), then download a model in Terminal (about 4.7 GB):

```bash
ollama pull qwen2.5-coder:7b
```

One model is enough; every agent uses it. If Ollama already has another chat model, the app uses that. A local model is slower and weaker than the cloud ones.

Until one of these is in place, a line at the top of the window says what is missing.

## 5. Git, if your project is a Git repository

A task changes code on a branch of its own and you review it afterwards, which takes Git. Without Git the app does not start a task that writes code in a repository. Run this in Terminal and follow the prompt to install Apple's command line tools, which include Git:

```bash
xcode-select --install
```

An ordinary folder does not need Git, but tasks write into it directly and there is no review step.

## If something goes wrong

| Problem | What to do |
|---|---|
| "…is damaged and can't be opened" | Run the `xattr` command from step 2 |
| Stuck on "Getting things ready" | Check your connection; quitting and reopening starts it again |
| "… did not accept the API key" | Enter it again in Settings, without extra spaces |
| "… does not have this model" | Set the model in the status bar back to "Matched to each agent", or pick another |
| You want the full log | `~/Library/Logs/dev.matagent.desktop/backend.log` |
| Where the data is | `~/Library/Application Support/dev.matagent.desktop/` |
| Updating | Install the newer dmg over the old app. Your data stays |
| Removing it completely | Delete the app, then the data folder and the log folder above |
