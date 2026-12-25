# TDTU Schedule Exporter

<p align="center">
  <img src="docs/images/miku-helper-logo.png" alt="Miku Helper sticker logo with a sleeping Miku mascot and calendar sync panel" width="560">
</p>

**English** · [Tiếng Việt](README.vn.md)

A Chrome, Edge, and Firefox extension for TDTU schedules (**v2.1.13**). Sign in directly with your TDTU Student ID via the official TDTU Student Mobile API (`mobile-api.tdtu.edu.vn`)—with no background tabs or HTML scraping—then export your timetable as a 2x HiDPI printable PNG, ICS calendar file, or CSV spreadsheet, or sync classes (including dual-major curricula) and exams to Google Calendar with subject colors, custom templates, smart reminders, silent change monitoring, and conflict detection.

[Install](#install) · [Get your schedule](#get-your-schedule) · [Sync exams](#sync-exams) · [Google Calendar setup](#connect-google-calendar)

This is a personal project, not affiliated with TDTU or Google. Originally inspired by [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions).

## Preview

Example with sample timetable data. Switch to Vietnamese in Settings.

<img src="docs/images/popup-en.png" alt="English Miku popup with the selected week, Google Calendar sync and file export controls" width="320">

<details>
<summary>View Collection Workspace</summary>

<img src="docs/images/collection-en.png" alt="English Collection Workspace showing collected weeks, chronological day agenda, diff preview, and Google Calendar sync" width="960">

</details>

<details>
<summary>View Settings</summary>

<img src="docs/images/settings-en.png" alt="English Settings page with language, animation, subject colors, filters and Google Calendar fields" width="960">

</details>

## Install

Download the browser ZIP from [GitHub Releases](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/releases/latest) and extract it to a folder you can keep.

### Chrome / Edge 123+

1. Download the **chrome.zip** package, then open `chrome://extensions` or `edge://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Pin the extension to your browser toolbar if you want quick access.

After updating the files, use **Reload** on the extension card.

### Firefox 140+

1. Download and extract the **firefox.zip** package.
2. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select the extracted `manifest.json`.

The Firefox package is unsigned and the temporary installation lasts until Firefox restarts. A permanent installation requires Mozilla signing.

## Get your schedule

Open the toolbar popup anywhere in the browser—or press **`Alt+Shift+S`** to open or focus the full-tab **Collection Workspace** directly. No TDTU website tab is required.

### Sign in once per browser session

1. Enter your **TDTU Student ID (MSSV)** and **password** right inside the popup (or in the Collection Workspace / Settings sign-in modal).
2. Optionally check **Remember login on this device** (or configure a PIN-protected vault in Settings) for automatic re-sign-in when tokens expire or during silent background checks.
3. Your API session token (`id_token`) is kept strictly in browser RAM (`chrome.storage.session`) and cleared automatically when you click **Sign out** or close the browser.
4. Dual-major students (`LopCN2` detected automatically from your student profile) display a **Dual major** badge and have both primary and secondary timetables merged and deduplicated automatically.

### Full workspace (1–20 weeks & all exams)

Click **Open full workspace →** in the popup (or press `Alt+Shift+S`) to launch the full-tab workspace. From there you can:
- Switch between **Classes** (**1–20 weeks**, automatically scanning forward across finished or break semesters in chronological TDTU order `HK1 → HK2 → HK hè → next year HK1` and continuing into the next published semester to reach your selected count) and **Exam schedule** (Midterms, Finals, Second finals), with a **Semester & Start-Week Picker** (`Auto` / `Auto · {term}` or explicit semester) right in the rail.
- Enable optional **Silent background auto-recheck** (every 6 / 12 / 24 hours) under **Settings → Collection & TDTU Account** to re-fetch up to 4 upcoming weeks silently via the Mobile API and alert on room moves, cancellations, or makeup classes without opening any tabs.
- Customize **Dark / Light / Follow system** themes, **Minimal mode** (hide mascot & decorative accents), and **Custom event title/description templates** with live preview under **Settings → Appearance**.
- Use the interactive 4-step **Google OAuth setup wizard** and **Test connection** button under **Settings → Google Calendar** to verify write access before your first sync.
- Toggle between **Agenda** and **Grid** timetable views (shortcut `G`, or `[` / `]` to step between weeks/exam periods)—including a dedicated minute-accurate **Exam Clock-Time Grid** (hourly axis, no Period/Shift rows) in Exam mode.
- **Click any block in Grid view** to open the **Inspect Popover** with full class times/periods/shifts (or pure date/clock-time, seat, note, and countdown for exams), room & bilingual TDTU building/floor hint, group, personal subject note, conflict/diff chips, and inline **Change color** or **Skip this session** actions (classes).
- Filter instantly with diacritic-insensitive **Quick Search** (by subject name, English name, code, room, or note), **Conflicts only**, or jump straight to the current week with **Today**.
- Review the **Weekly Workload Summary** (total hours, periods, active days, busiest day, long breaks), **Free-Slot Finder** (Mon–Sat free days & open daytime blocks >= 90m), and automatic **Exam vs Class clash detection**.
- Click any subject color dot inline to recolor a course (changes repaint immediately and mark only affected weeks for re-sync) or use **Auto-assign colors** for unassigned courses.
- Skip individual class sessions (**Skip this session**) and restore them anytime from the week bar or Settings.
- Choose **Preview changes** to inspect created, updated, deleted, and unchanged counts plus a **field-level diff breakdown** (`time`, `room`, `title`, `note`, `color`, `reminder`) and inline diff chips (`New`, `Room: A → B`, `Time moved`, etc.) before touching Google Calendar. When re-collecting classes, schedule changes (room moves, `GV báo vắng`, `GV dạy bù`) are also detected and summarized automatically.
- Choose **Sync all weeks** (with **Cancel sync** available mid-run) or **Download all weeks…** / **Download exams…** to export `.ics`, `.csv`, or a **2x HiDPI printable PNG** (`Dark` or `Light` theme, dynamically sized for `P1–P12` or evening `P1–P16` rows).
- Reload the workspace safely within the same browser session (1-hour RAM cache) without re-fetching, or click **Re-collect** to refresh.

### Popup quick view & insights

From the 320px toolbar popup you can switch between **Classes** (current week) and **Exams** directly, and pick a semester via the compact **Semester** selector (`Auto · {term}` by default, automatically scanning forward in `HK1 → HK2 → HK hè → next year HK1` order and respecting **Show past semesters**):
- **Up Next** card highlights your live ongoing or next upcoming class/exam within 7 days (Vietnam time), an expandable **Today's remaining classes** list, and your next exam's **`D-N` countdown** (`Today`, `Tomorrow`, `D-3`, etc.).
- **D-1 Exam Alarm Alert** (`!` toolbar badge and popup banner when an exam is today or tomorrow), **Background Change Alert** (`!`), and **Schedule Freshness Alert** (`•` toolbar badge and refresh prompt when cached data gets older than 3 or 7 days).
- Click **Get this week** or **Get exams** to inspect, recolor inline, filter by day, export `.ics`/`.csv`/`.png`, or sync directly to Google Calendar.

**Only include today and later** is enabled by default. It applies to classes and exams using the date in Vietnam. Older Calendar events stay intact. Turn the setting off to include earlier sessions.

| Option | What you get | Google setup needed? |
|---|---|---|
| **Calendar file (.ics)** | A file you can import into Google Calendar, Apple Calendar, or Outlook (includes timezone & custom reminders) | No |
| **Spreadsheet (.csv)** | A UTF-8 CSV file for Excel or Google Sheets (classes and exams) | No |
| **Timetable image (.png)** | A 2x HiDPI printable weekly timetable (`2880×1920`, Dark/Light, dynamic P1–P12/P16 rows) | No |
| **Sync to Google Calendar** | Calendar events with your chosen subject colors, custom reminders, notes, and room hints | Yes, once; follow the guide below |

Click a day in the popup week strip to review only its classes, or choose **All week** to see every class. This view filter does not change exports or sync: both still include the full week after your subject, skip, and absence filters. Google Calendar ignores subject colors when importing ICS files; use direct sync if you want colors.

The interface starts in English. Change it under **Settings → Appearance → Interface language**.

## Sync exams

Switch to **Exams** in the popup or **Exam schedule** in the Collection Workspace to fetch all available exam periods (**Midterms**, **Finals**, **Second finals**) in one direct API call:

1. Select the semester in the popup or Collection Workspace rail (by default, **Auto** scans upcoming semesters in `HK1 → HK2 → HK hè → next year HK1` order first and falls back to the latest active exam semester).
2. Review dated exams with `D-N` countdowns, exam seat/note badges, and automatic **exam-vs-exam** and **exam-vs-class** clash warnings in both **Agenda** and **Exam Clock-Time Grid** views.
3. Choose **Sync exam schedule** (or **Sync to Google Calendar** in the popup), or choose **Download exams…** to export `.ics` or `.csv`.

Each exam event uses the API's date, start time, duration, and room. Subject colors, custom event titles, per-subject or global exam reminders, personal notes, TDTU room hints, and hidden-subject filters all apply. You can also route exams to a **dedicated Exam Calendar ID** in Settings.

Syncing the same semester and exam period again updates changed exams in place and automatically removes exams that disappeared from that period without touching other exam periods or semesters.

## Connect Google Calendar

Allow about 10–15 minutes for the first setup. You only need to do this if you want direct sync; downloading PNG, ICS, or CSV works without it.

### First: which “key” do you need?

You need a **Google OAuth Client ID**, not an API key. It looks like:

```text
123456789-example.apps.googleusercontent.com
```

You will copy two things between the extension and Google Cloud:

| Value | Copy from | Paste into |
|---|---|---|
| **Redirect URI** | Extension Settings → Google Calendar | Google Cloud → OAuth client → Authorized redirect URIs |
| **Client ID** | Google Cloud → OAuth client | Extension Settings → Google OAuth Client ID |

The Client ID identifies your app and is not a password. The extension does **not** need a Client secret. Leave **Calendar ID** as `primary` for now, or use **Create TDTU calendar** / **Browse calendars** once connected.

### 1. Copy the extension's Redirect URI

Open the extension's gear button, scroll to **Connect Google Calendar**, and copy the **Redirect URI** using its copy button. Keep Settings open.

The address usually ends in `.chromiumapp.org/` on Chrome/Edge or `.extensions.allizom.org/` on Firefox. **Copy the actual address from your Settings; do not type one from an example.**

<img src="docs/images/calendar-setup-en.png" alt="Google Calendar settings showing the masked Client ID, Calendar ID and a sample Redirect URI with its Copy button" width="760">

*Example only: copy the Redirect URI from your own installation.*

### 2. Create a Google Cloud project and enable Calendar

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in with the Google account you want to use for your calendar.
2. Open the project selector at the top → **New project**. Name it `TDTU Calendar`, then choose **Create**.
3. Select that project. Keep it selected for every Google Cloud step below.
4. Go to **APIs & Services → Library**. Search for **Google Calendar API**, open it, and choose **Enable**.

### 3. Let your Google account test the app

Open **Google Auth Platform**. If you see **Get started**, complete the setup:

- **App name:** `TDTU Calendar`.
- **User support email / Contact information:** your email.
- **Audience:** **External** for a personal Google account.

Then open **Audience → Test users → Add users**, add the exact Google email you will use to sync, and save. Leave the app in **Testing**; you do not need to publish the OAuth app for your own testing account.

Under **Data Access → Add or remove scopes**, add:

```text
https://www.googleapis.com/auth/calendar.events
```

If you plan to use the optional **Browse calendars** picker or one-click **Create TDTU calendar** button in Settings, those features request `calendar.calendarlist.readonly` / `calendar.calendars` on demand when clicked. None of these scopes request Gmail or Contacts access.

> [!NOTE]
> Google's menus can vary. Older pages call this **APIs & Services → OAuth consent screen**. Look for the same Audience, Test users, and Scopes settings.

### 4. Create the Client ID

1. Go to **Google Auth Platform → Clients → Create client**. On the older interface, use **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. For **Application type**, choose **Web application**. Use this even though you are setting up a browser extension.
3. Give it a name, such as `TDTU browser`.
4. Find **Authorized redirect URIs** → **Add URI**. Paste the Redirect URI you copied in step 1, including the final `/`.
5. Leave **Authorized JavaScript origins** empty; this extension does not require an entry there.
6. Choose **Create**, then copy the **Client ID** ending in `.apps.googleusercontent.com`. You can also find it later by opening this client in the Clients list.

If Google also shows a **Client secret**, ignore it. Do not paste it into the extension.

### 5. Paste it into the extension

Return to extension **Settings → Connect Google Calendar**:

- Paste the copied value into **Google OAuth Client ID**. The eye button shows or hides the field.
- Leave **Calendar ID** as `primary`, click **Create TDTU calendar** to create a dedicated `TDTU Schedule` calendar in one click, or pick an existing calendar via **Browse calendars**.
- Optionally configure a separate **Exam Calendar ID** if you want exam events isolated from regular classes.
- Wait for **Saved**. Changes save automatically.

**Using several browsers?** Copy the Redirect URI from each installation and add each one to the same OAuth client's **Authorized redirect URIs**. You can then use that Client ID in each installation. If you move the Chrome/Edge extension folder, re-copy its Redirect URI and update Google Cloud if it changed.

### 6. Sync for the first time

1. Sign in to TDTU inside the popup or **Collection Workspace** (`Alt+Shift+S`).
2. Review your schedule, then choose **Sync all weeks** / **Sync to Google Calendar**.
3. In the Google window, choose the account you added to **Test users**, review the requested access, and allow it.
4. If Google shows **“Google hasn't verified this app”**, check that the app name and account match the project you just created. For your own test app, the continuation is usually **Advanced → Go to [your app name] (unsafe)**.
5. The popup may close during sign-in. Sync continues in the background; reopen the extension to see its status.

If a new Google Cloud setting has not taken effect yet, wait a few minutes and retry.

## Settings and sync behavior

Open the gear button in the popup or workspace. Settings uses **Schema v6** and saves automatically across 6 sections:

- **Appearance:** English/Vietnamese interface language, **Interface theme** (`Dark`, `Light`, `Follow system`), **event title format** (Vietnamese name, English name when available, `Code · Name`, or custom template with live preview), global **class and exam reminders** (Calendar default, none, or 10/15/30/60 minutes before), **default collection view** (`Agenda` or `Grid`), **PNG export theme** (`Dark` or `Light`), **TDTU building & floor hints** (`Bldg F · Fl 3`, `Online`), **Minimal mode**, and mascot animations (respecting system reduced-motion).
- **Subject colors:** Assign a Google Calendar color (11 colors) by subject code (case-insensitive), add **personal subject notes** (max 160 chars, synced to calendar descriptions) and **per-subject custom reminders** overriding the global default, search/filter subjects (when > 4), **Import from schedule** to pull subjects from your cached schedule, and recolor quickly with **Auto-assign colors** and **Palette presets** (`Distinct`, `Vibrant`, `Calm`). You can also click any color dot inline in the popup or collection workspace.
- **Collection & TDTU Account:** View signed-in TDTU account status (with **Sign in** / **Sign out** and Dual major badge), choose your **Default semester** (`Auto`, `HK1`, `HK2`, `HK Hè` — year-stripped), toggle **Show past semesters** in the semester picker, set **Weeks to collect** (`1–20`), configure the **TDTU Auto Re-Sign-In Vault** (off by default — see security details below), set the **Schedule freshness alert** (`Off`, `After 3 days`, or `After 7 days`), and configure **Silent background auto-recheck** (`Off` / `6` / `12` / `24` hours, optional desktop notifications, or **Check now**).
- **Filters:** Hide classes marked `GV báo vắng` (on by default), toggle **Only include today and later** (Vietnam date), review or restore individual **Skipped sessions**, and manage **Subjects to hide** rules (`Code or keyword`, `Subject code`, `Name contains`; `000000` is hidden by default).
- **Google Calendar:** Manage OAuth Client ID, main **Calendar ID** (`Browse calendars` & one-click **Create TDTU calendar**), optional **Exam Calendar ID**, installation-specific Redirect URI, 4-step **OAuth setup wizard** with live **Test connection**, **Manage synced events** (scan & safely remove only events created by this extension without touching personal events or ICS imports), and **Sync history** (last 10 sync and purge runs).
- **Backup & reset:** Export or import your settings as `.json` (automatically strips `clientId` and forces `autoPortalLogin: false` on both export and import), **Download diagnostic log** (sanitized local event timestamps/counts without URLs or credentials), or restore defaults (also wipes saved encrypted vault credentials).

Sync uses non-destructive `PATCH` updates so any manual notes or reminders you added on Google Calendar stay intact when reminders are set to Calendar default. When a class moves to another slot in the same week, sync updates the existing event in place instead of deleting and recreating it. Overlapping classes produce a warning and remain eligible for export and sync.

## Optional encrypted TDTU auto re-sign-in vault

Automatic re-sign-in is **opt-in and off by default**. When enabled in **Settings → Collection & TDTU Account**, it only runs inside the MV3 background worker when an API session token expires (`401`) or during silent background rechecks:

- **Local AES-GCM-256 encryption (`lib/portal-vault.mjs`):** Your Student ID and password are encrypted locally with Web Crypto AES-GCM-256 using a random 96-bit IV per write. Ciphertext is stored in `chrome.storage.local.portalVault` and is **never** included in JSON backups or synced to any cloud.
- **Two key modes:**
  - **Vault PIN (recommended on shared computers):** Derives the 256-bit key with **PBKDF2-SHA256 (310,000 iterations)** and a random 16-byte salt. Once unlocked, the raw session key lives solely in RAM (`chrome.storage.session`) until the browser closes or you click **Lock now**. Collecting while locked prompts for your PIN in an accessible dialog with a **Sign in manually** fallback.
  - **Auto-unlock (no PIN):** Generates a **non-extractable** (`extractable: false`) AES-GCM-256 `CryptoKey` stored in extension IndexedDB (`tdtu-portal-vault`).
- **Single-flight 401 coalescing & anti-lockout fuse:** Concurrent `401` responses (e.g., dual-major `cn=1`/`cn=2` requests) coalesce onto a single serialized login request guarded by `navigator.locks`. If TDTU rejects the saved password (`login: false`), the anti-lockout fuse pauses auto re-sign-in immediately until you update your credentials or click **Resume auto sign-in** in Settings.
- **Local-profile threat model:** Local encryption protects stored credentials against casual inspection of `storage.local` or exported settings files, and PIN mode protects credentials at rest while locked. However, once unlocked (or in device auto-unlock mode), any software with full access to your unlocked OS user session or browser profile could access session memory or the browser context. Always set a Vault PIN on shared machines and delete saved credentials when no longer needed.

## Troubleshooting

| What you see | What to check |
|---|---|
| `redirect_uri_mismatch` | Copy Redirect URI from this installation's Settings into **Authorized redirect URIs**, not JavaScript origins. Include the final `/`. |
| `access_denied` or app not verified | Use the exact account listed under **Audience → Test users**. Check that the client and consent screen belong to the same project. |
| Calendar API not enabled / HTTP 403 | Enable **Google Calendar API** in the project that owns your Client ID. Wait a few minutes, then retry. |
| Missing or invalid Client ID | Use the value ending in `.apps.googleusercontent.com`, not an API key, Client secret, project ID, or Calendar ID. |
| HTTP 404 | Check the destination Calendar ID (or Exam Calendar ID) and edit access. Try `primary` to check your main calendar. |
| HTTP 401 (Google Calendar) | Start sync again and complete Google sign-in. |
| Invalid Student ID or password / Auto sign-in paused | Verify your TDTU MSSV and password, click **Resume auto sign-in** in **Settings → Collection & TDTU Account**, or sign in manually. |
| Could not reach TDTU server | Check your internet connection and verify `mobile-api.tdtu.edu.vn` is reachable, then retry. |
| Subject or class missing | Check **Subjects to hide**, **Skipped sessions**, and the absent-lecturer filter. Remove `000000` from Hidden subjects if you want the English-class placeholder. |
| Colors missing after ICS import | Use direct Calendar sync; Google does not keep per-event colors from ICS. |
| No classes / exams found | Confirm the selected semester has published classes or exams, then click **Refresh** or **Re-collect**. |

## Permissions, data, and limitations

The extension talks directly from your browser to `https://mobile-api.tdtu.edu.vn` (TDTU official Mobile API) and `https://www.googleapis.com` (Google Calendar API) and has **no third-party application server**. Preferences, cached schedule snapshots, sync history (last 10 runs), a random non-secret `deviceid`, and optional encrypted vault ciphertext live locally in `chrome.storage.local`. Your TDTU `id_token`, Google OAuth access tokens, unlocked PIN session keys, and temporary multi-week collection snapshots live **strictly in RAM** (`chrome.storage.session`, cleared on Sign Out or browser exit) and are never written to disk. You can revoke Google Calendar access anytime from [your Google account's connections](https://myaccount.google.com/permissions).

Manifest permissions used (zero webpage DOM injection—no `activeTab` or `scripting`):
- `storage`: persist preferences, schedule cache, and sync history locally (`storage.local` + RAM-only `storage.session`).
- `identity`: run Google OAuth2 via `launchWebAuthFlow`.
- `alarms` (silent MV3 permission): runs periodic local checks (`tdtu-freshness-check` every 6 hours, and `tdtu-auto-recheck` when enabled) to update the toolbar badge when your cached timetable is stale (`•`), an exam is due today/tomorrow (`!`), or background recheck finds changes.
- `notifications` (`optional_permissions`): requested only when you opt in to **Desktop change notifications** for silent background auto-recheck.
- `host_permissions`: `https://mobile-api.tdtu.edu.vn/*` and `https://www.googleapis.com/*` only.

If TDTU changes its Mobile API payload structure, schedule parsing may need an update. By default, synced events inherit the destination calendar's default reminders unless you configure global or per-subject reminder overrides in Settings.

## Build and release

Run `node build.js` from a source checkout to build and statically verify `dist/chrome` and `dist/firefox` (including HTML/CSS/ESM asset integrity, strict MV3 CSP inline-script/inline-handler checks, and version badge verification). To customize the Firefox add-on ID before configuring Google Calendar (since it determines the Redirect URI), set the `TDTU_GECKO_ID` environment variable or edit `GECKO_ID` in `build.js`.

For internal architecture, Mobile API protocol, Schema v6 storage, sync engine mechanics, vault security design, and local test commands, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

GitHub Actions tests and builds both packages for pull requests and pushes to `main` or `dev`. To release, update the version in `manifest.json`, `package.json`, the HTML `.version` badges (`popup.html`, `collection.html` — verified by `build.js`), and current version references in `README.md`, `README.vn.md`, `PRODUCT.md`, `DESIGN.md`, and `docs/ARCHITECTURE.md` (verified by `npm test`), then push a matching annotated tag such as `v2.1.13` from `main`. The workflow uses the tag message as release notes and publishes both ZIPs and `SHA256SUMS.txt`.

## License

[MIT](LICENSE). Early versions were based on [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions) (MIT).
