# Chrome Web Store listing (English)

Text to paste into the Chrome Web Store Developer Dashboard. Japanese: [listing-ja.md](./listing-ja.md). Release steps: [docs/drive-extension-release.md](../../docs/drive-extension-release.md).

The name and short description are read from the zip (`static/_locales/en/messages.json`) and match the text below.

---

## Name (from the manifest, max 75 chars)

verEve Folder History

## Short description (from the manifest, max 132 chars)

Keeps versions of files in a folder you pick, on your PC (checked about every minute). Share history via Google Drive™ for desktop.

## Category

Productivity > Tools (choose from the dashboard list).

## Detailed description

```
"I want the version from this morning back." "Who changed this, and when?" verEve Folder History answers these questions for an ordinary folder, without changing how you work.

WHAT IT DOES
- While Chrome is running, it checks the folder you choose about once a minute and keeps a copy of each file whose content changed, on your PC. Works with text, CSV, Office documents (Word, Excel, PowerPoint), PDF, images and more.
- See every recorded version of each file. For plain-text files (text, CSV, Markdown, ...) it shows what changed, line by line.
- Download any version, or put an older version back in one click. The current state is recorded first, so you can undo the restore.
- Work with a team: history is written to the shared folder only when you click "Share" (共有に出す). Teammates click "Get from shared folder" (共有から取り込む) to see it. Each computer's history is shown as its own lane.

HOW IT WORKS
- Everything is recorded on your PC, in this extension's own storage in Chrome. Nothing is sent to the developer or anyone else. It does not connect to your Google account.
- Team sharing uses Google Drive™ for desktop (Google's desktop sync app). The extension writes history into a ".microgit-history" folder inside the shared folder, and Drive for desktop syncs it like any other file.
- Identical content is stored only once (files are split into content-defined chunks).

GETTING STARTED
1. After installing, the setup page opens.
2. Enter a name for this PC (teammates will see it).
3. Choose the folder to record. For team sharing, choose the shared folder that Google Drive for desktop shows on your computer.
4. The first person clicks "Create team"; everyone else clicks "Join this team".

GOOD TO KNOW
- Versions are recorded only while Chrome is running. The folder is checked about once a minute (30 seconds to 60 minutes in settings); several saves within one interval become one version.
- Works in desktop Chrome (Windows, macOS, Linux). Not available on phones, Chromebooks, Firefox or Safari.
- Chrome may ask you to allow access to the folder again, for example after a restart. If the toolbar icon shows "!", click it and choose "Allow".
- Removing the extension deletes the history kept on this PC (history you shared stays in the shared folder). You can export the history from Settings.
- When you share, all intermediate versions since your last share (including deleted text) become readable by everyone who can open the shared folder.
- History recorded before you joined a team (for example, from a folder you chose earlier) stays on this PC and is never shared.
- If two people edit the same file separately, the extension does not merge them; it shows both histories side by side.
- The user interface is in Japanese.

PERMISSIONS
- storage: saves settings and status.
- unlimitedStorage: keeps all versions on your PC.
- alarms: checks the folder at regular intervals.
No access to web pages.

OPEN SOURCE
Source code: https://github.com/usudonsdev/microgit (drive-extension folder)
Privacy policy: https://github.com/usudonsdev/microgit/blob/master/drive-extension/store/privacy-policy.md

Google Drive is a trademark of Google LLC. This extension is not made, provided or endorsed by Google.
```

## Single purpose

```
Periodically (about once a minute) check a folder the user chooses and record versions of files whose content changed, on the user's own computer, and let the user view, compare and restore those versions, and, only when the user asks, share that history with a team through a shared folder synced by Google Drive for desktop (or any folder the user chooses).
```

## Permission justifications

| Permission | Text |
|---|---|
| storage | Stores the user's settings (check interval, excluded files, size limit) and the status shown in the extension pages and the toolbar badge (such as the number of versions not yet shared), and shares them between the extension pages and the background service worker. |
| unlimitedStorage | Keeps every version of the files in the folder the user chose on the user's own computer (the extension's OPFS and IndexedDB storage). The history can exceed the default quota, and it must not be evicted by the browser. Nothing is sent anywhere. |
| alarms | Wakes the background service worker at a fixed interval (1 minute by default, 30 seconds minimum) to check whether files in the chosen folder were saved (their content changed) and record new versions. |
| Host permissions | None. |
| Remote code | None. All code is included in the package. |

## Privacy practices (data usage)

See [listing-ja.md](./listing-ja.md) "データの使用" for the reasoning. Expected answers (the operator makes the final call):

- Data types collected: none. The extension reads files in a folder the user chooses and stores versions only on the user's own computer, and, when the user clicks "Share", in the folder the user chose. It makes no network requests and sends nothing to the developer or third parties.
- Certify all three: not sold to third parties outside approved use cases; not used or transferred for purposes unrelated to the single purpose; not used or transferred to determine creditworthiness or for lending.
- Privacy policy URL: `https://github.com/usudonsdev/microgit/blob/master/drive-extension/store/privacy-policy.md` (valid after this is merged into master).
