# Windows: build and install

Email Blast for Windows is one installer for both x64 and Arm64 PCs (it installs the matching one).
It is **not code-signed**, so Windows SmartScreen warns before the first run. Windows 10 or 11.

## Build from source

On macOS or Windows, with Node.js 22 or later, Corepack, and internet access (npm registry, GitHub):

```sh
corepack enable
pnpm install
pnpm release:win
```

Output: `release/windows/email-blast-<version>-win-setup.exe` (about 220 MB: both architectures), plus the
unpacked apps (`win-unpacked/`, `win-arm64-unpacked/`). Building on a Mac needs neither Wine nor Rosetta:
electron-builder 26 edits the executable resources in JavaScript, and the NSIS 3.12 toolset it downloads
has native macOS binaries. No certificate is configured, so signing is skipped.

## Install

1. Run `email-blast-<version>-win-setup.exe`.
2. If **Windows protected your PC** appears, click **More info**, then **Run anyway**.
3. The installer needs no administrator rights. It installs for the current user into
   `%LOCALAPPDATA%\Programs\email-blast`, adds **Email Blast** to the Start menu and the desktop, and opens
   the app.

If Microsoft Edge flags the download first, open the downloads list, choose **…** next to the file →
**Keep** → **Show more** → **Keep anyway** (wording can differ between Edge versions).

Each new version starts again without SmartScreen reputation, so expect the warning after every update.

### Smart App Control (Windows 11)

When Smart App Control is **On**, Windows blocks unsigned apps that have no reputation, and there is no
way to allow a single app. The only options are turning Smart App Control off (Windows Security →
App & browser control → Smart App Control settings) or waiting for a signed build. On many Windows 11
versions Smart App Control cannot be turned back on without reinstalling Windows, so check that page
before you change it.

## Data and removal

- App data: `%APPDATA%\Email Blast`. Saved keys are encrypted with Windows DPAPI for the current user.
- Remove: Settings → Apps → Installed apps → **Email Blast** → Uninstall. The app data folder is kept;
  delete it to remove everything.
