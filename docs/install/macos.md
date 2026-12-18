# macOS: build and install

Email Blast for macOS is a DMG per processor type. It is **ad-hoc signed and not notarized**, so macOS
asks for one confirmation the first time it opens. Requires macOS 13 or later.

| Mac | File |
|---|---|
| Apple silicon (Apple menu → About This Mac → Chip: Apple M…) | `email-blast-<version>-mac-arm64.dmg` |
| Intel (Processor: Intel…) | `email-blast-<version>-mac-x64.dmg` |

## Build from source

Needs Node.js 22 or later (see `.nvmrc`) with Corepack, and internet access to
the npm registry and GitHub (Electron downloads). No Apple Developer account or certificate.

```sh
git clone <repository> email-blast && cd email-blast
corepack enable          # once; or prefix every pnpm command with `corepack`
pnpm install
pnpm release:mac
```

Output in `release/macos/`: the two DMGs only (the unpacked apps are removed, so Spotlight does not list
extra copies of the app). Check a build from the mounted DMG:

```sh
codesign -dv "/Volumes/Email Blast <version>-arm64/Email Blast.app"      # Signature=adhoc
```

The version is the root `package.json` `"version"`.

## Install

1. Open the DMG and drag **Email Blast** onto **Applications**. Eject the DMG.
2. Double-click **Email Blast** in Applications. macOS shows “Email Blast” Not Opened (Apple could not
   verify it is free of malware). Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll to **Security**, and click **Open Anyway** next
   to the message about Email Blast. The button stays for about an hour after step 2.
4. Click **Open Anyway** in the next dialog and enter your login password (or use Touch ID).

From then on it opens normally. On macOS 13 and 14, Control-click the app → **Open** → **Open** also works;
macOS 15 (Sequoia) and later removed that shortcut, so use the steps above. On a Mac managed by an
organization, **Open Anyway** may be hidden by policy.

### Fallback: Terminal

If macOS says the app “is damaged and can't be opened”, or **Open Anyway** never appears:

```sh
xattr -dr com.apple.quarantine "/Applications/Email Blast.app"
```

This removes the download quarantine flag, which also skips macOS's first-launch malware check. Use it
only for a DMG you built yourself or received from a source you trust.

## Keychain prompt after updates

Saved keys are encrypted with a key stored in your login keychain as **Email Blast Safe Storage**. Because
the app is ad-hoc signed, each new version looks like a different app to the keychain, so after an update
macOS may ask to let Email Blast use “Email Blast Safe Storage”. Enter your login password and click
**Always Allow**. If you click **Deny**, the app cannot read its saved keys.

## Data and removal

- App data: `~/Library/Application Support/Email Blast`
- Remove: delete `/Applications/Email Blast.app`, that folder, and the **Email Blast Safe Storage** item
  in Keychain Access.

## Testing the first-launch flow

A DMG built on the same Mac is not quarantined, so it opens without any warning. To see what a person who
downloaded it sees, mark the installed app as downloaded, then open it:

```sh
xattr -w com.apple.quarantine "0081;$(printf %x "$(date +%s)");Safari;" "/Applications/Email Blast.app"
```
