# Scope justification (for Google OAuth verification)

Japanese original: `scope-justification-ja.md`. Paste the sections below into the verification form.

- App name: verEve File History (Japanese: verEve ファイル履歴)
- Type: Chrome extension (Manifest V3). No backend server.
- Home page: https://kotobabench.com/vereve/drive/
- Privacy policy: https://kotobabench.com/vereve/drive/privacy/ (English summary at the bottom of the page)
- Requested scope: `https://www.googleapis.com/auth/drive` (restricted). No other scopes.

## What the app does

verEve File History keeps versions and branches of a Google Drive file (mainly Excel, Word, PowerPoint, audio and video files) without renaming the file to "report_v2_final.xlsx". It shows what changed between two versions at the level users think in (spreadsheet cells, document paragraphs, slides, seconds of audio/video), and lets the user restore an earlier version. All processing happens inside the user's browser; the extension has no server and sends no data anywhere except to Google APIs.

## Why `drive.file` is not enough

1. **Reading history written by collaborators.** The history (an index file `repo.json` and content-addressed layer files) is stored in a `.vereve` folder next to the file, so that everyone who shares the folder sees the same history. Many of these files are created by *other* users through their own copy of the extension. With `drive.file`, the app can only see files it created or that the user opened with it, so a collaborator's history would be invisible.
2. **No way to let the user pick a file under `drive.file` from an extension.** Granting per-file access under `drive.file` requires either the Drive UI integration ("Open with", whose target must be a web URL; this app has no web server or hosted page) or Google Picker. Google Picker loads its script from Google's servers, which Manifest V3 forbids (no remotely hosted code).
3. **Importing the file's existing Drive revisions** (`revisions.list` / `revisions.get`) for the file the user opened.

`drive.readonly` is not enough because the app must write: it saves versions into the `.vereve` folder and replaces the file content when the user restores an earlier version.

## How the data is used

- The app reads and writes only the file the user opened in the extension, that file's revisions, and the `.vereve` folder in the same parent folder. It does not crawl the user's Drive; searches are limited to that folder.
- Nothing leaves the user's browser except requests to Google APIs. There is no developer server, no analytics, no ads.
- The access token is kept only in `chrome.storage.session` (memory, cleared when the browser closes) and is revoked on sign-out.
- Use of data received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.
- The source code of the extension is public (https://github.com/usudonsdev/microgit/tree/master/drive-web) and matches the package submitted to the Chrome Web Store (no obfuscation, no remote code).

## Demo video

See `demo-video-script-ja.md` for the shot list. The video shows: the OAuth consent screen with the requested scope and the client ID in the address bar, opening history from the Drive UI, importing revisions (the `.vereve` folder appears), a second account that shares the folder seeing the same history (reason 1 above), a cell-level diff, and restoring an earlier version.
