# Installing Mat Agent Team (Mac)

For Apple-silicon Macs (M1 and later) on macOS 12 or newer.

## 1. Install

1. Double-click `Mat Agent Team_x.y.z_aarch64.dmg`.
2. Drag **Mat Agent Team** onto the **Applications** folder.

## 2. The first open

The app is not signed with an Apple developer certificate yet, so macOS stops it the first time. You do this once:

1. Double-click **Mat Agent Team** in Applications.
2. When macOS says it cannot verify the app, click **Done** (not "Move to Trash").
3. Open **System Settings → Privacy & Security** and scroll down to "Security".
4. Next to "Mat Agent Team was blocked…", click **Open Anyway** and confirm with your password.

From then on it opens with a double-click.

If that button does not appear, run this in Terminal and open the app again:

```bash
xattr -dr com.apple.quarantine "/Applications/Mat Agent Team.app"
```

## 3. The first start takes a moment

The first time, the window says "Getting things ready": the app is downloading Python and the libraries it needs.

- It needs an internet connection and takes about 1–2 minutes.
- Only the first time. After that it opens in a few seconds.

If it fails, the window says why. Click **Try again**.

## 4. Give it a model

The app needs a model to work with. Either:

- **A cloud model**: click the gear at the top right, paste your key under API keys, close Settings, then pick that provider in the status bar at the bottom of the window.
- **A local model**: install and start [Ollama](https://ollama.com).

Until one of these is in place, a line at the top of the window says what is missing.

## If something goes wrong

| Problem | What to do |
|---|---|
| "…is damaged and can't be opened" | Run the `xattr` command from step 2 |
| Stuck on "Getting things ready" | Check your connection; quitting and reopening starts it again |
| You want the full log | `~/Library/Logs/dev.matagent.desktop/backend.log` |
| Where the data is | `~/Library/Application Support/dev.matagent.desktop/` |
| Updating | Install the newer dmg over the old app. Your data stays |
| Removing it completely | Delete the app, then the data folder and the log folder above |
