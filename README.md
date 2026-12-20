# TDTU Schedule Exporter

<p align="center">
  <img src="docs/images/miku-helper-logo.png" alt="Miku Helper sticker logo with a sleeping Miku mascot and calendar sync panel" width="560">
</p>

**English** · [Tiếng Việt](README.vn.md)

A Chrome, Edge, and Firefox extension for TDTU schedules (**v2.1.0**). Export your timetable as a 2x HiDPI printable PNG, ICS calendar file, or CSV spreadsheet, or sync classes and exams to Google Calendar with subject colors, custom templates, smart reminders, silent change monitoring, and conflict detection.

[Install](#install) · [Get your schedule](#get-your-schedule) · [Sync exams](#sync-exams) · [Google Calendar setup](#connect-google-calendar) · [ESP32-S3 E-Ink Display](#esp32-s3-e-ink-display)

This is a personal project, not affiliated with TDTU or Google. Originally inspired by [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions).

## Preview

Example with sample timetable data. Switch to Vietnamese in Settings.

<img src="docs/images/popup-en.png" alt="English Miku popup with the selected week, Google Calendar sync and file export controls" width="320">

<details>
<summary>View Automatic Collection workspace</summary>

<img src="docs/images/collection-en.png" alt="English Automatic Collection workspace showing collected weeks, chronological day agenda, diff preview, and Google Calendar sync" width="960">

</details>

<details>
<summary>View Settings</summary>

<img src="docs/images/settings-en.png" alt="English Settings page with language, animation, subject colors, filters and Google Calendar fields" width="960">

</details>

## Install

Download the browser ZIP from [GitHub Releases](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/releases/latest) and extract it to a folder you can keep.

### Chrome / Edge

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

Use the **Auto / Manual** mode toggle right inside the popup (or press **`Alt+Shift+S`** anywhere in the browser to open or focus the **Automatic Collection** workspace directly).

### Automatic mode (1–20 weeks & exams)

With **Auto** selected, choose **Start** (or press `Alt+Shift+S`) to open the full-tab **Automatic Collection** workspace. If you already have an active TDTU session, the extension reads your schedule in the background right away; otherwise it opens the Student Portal for sign-in (or uses optional encrypted auto sign-in if configured) and continues automatically afterward, including waiting cleanly if a TDTU teaching-quality survey appears.

From the workspace you can:
- Switch between **Classes** (**1–20 consecutive weeks**, covering a full semester) and **Exam schedule** (Midterms, Finals, Second finals), with a **Semester & Start-Week Picker** right in the rail.
- Enable optional **Silent background auto-recheck** (every 6 / 12 / 24 hours) under **Settings → Collection & Portal** to detect room moves, cancellations, and makeup classes quietly without interrupting your active tab.
- Customize **Dark / Light / Follow system** themes, **Minimal mode** (hide mascot & decorative accents), and **Custom event title/description templates** with live preview under **Settings → Appearance**.
- Use the interactive 4-step **Google OAuth setup wizard** and **Test connection** button under **Settings → Google Calendar** to verify write access before your first sync.
- Toggle between **Agenda** and **Grid** timetable views (shortcut `G`, or `[` / `]` to step between weeks).
- **Click any block in Grid view** to open the **Inspect Popover** with full class times, periods, room & TDTU building/floor hint, group, personal subject note, conflict/diff chips, and inline **Change color** or **Skip this session** actions.
- Filter instantly with **Quick Search** (by subject name, English name, code, or room), **Conflicts only**, or jump straight to the current week with **Today**.
- Review the **Weekly Workload Summary** (total hours, periods, active days, busiest day, long breaks), **Free-Slot Finder** (Mon–Sat free days & open daytime blocks >= 90m), and automatic **Exam vs Class clash detection**.
- Click any subject color dot inline to recolor a course (changes repaint immediately and mark only affected weeks for re-sync) or use **Auto-assign colors** for unassigned courses.
- Skip individual class sessions (**Skip this session**) and restore them anytime from the week bar or Settings.
- Choose **Preview changes** to inspect created, updated, deleted, and unchanged counts plus a **field-level diff breakdown** (`time`, `room`, `title`, `note`, `color`, `reminder`) and inline diff chips (`New`, `Room: A → B`, `Time moved`, etc.) before touching Google Calendar. When re-collecting classes, schedule changes (room moves, `GV báo vắng`, `GV dạy bù`) are also detected and summarized automatically.
- Choose **Sync all weeks** (with **Cancel sync** available mid-run) or **Download all weeks…** / **Download exams…** to export `.ics`, `.csv`, or a **2x HiDPI printable PNG** (`Dark` or `Light` theme, dynamically sized for `P1–P12` or evening `P1–P16` rows).
- Reload the tab safely within the same browser session (1-hour RAM cache) without re-scraping TDTU, or click **Re-collect** to refresh.

### Popup quick insights

Whenever cached schedule data exists on the browser, the popup shows:
- **Up Next** card highlighting your live ongoing or next upcoming class/exam within 7 days (Vietnam time), an expandable **Today's remaining classes** list, and your next exam's **`D-N` countdown** (`Today`, `Tomorrow`, `D-3`, etc.).
- **D-1 Exam Alarm Alert** (`!` toolbar badge and popup banner when an exam is today or tomorrow) and **Schedule Freshness Alert** (`•` toolbar badge and refresh prompt when cached data gets older than 3 or 7 days).

### Manual mode (single week / exam tab)

Switch the popup toggle to **Manual** (or turn automatic collection off under **Settings → Collection & Portal**) to read one page at a time:

**Only include today and later** is enabled by default. It applies to classes and exams using the date in Vietnam. Older Calendar events stay intact. Turn the setting off to include earlier sessions on the pages you read.

1. Sign in to [Student Portal](https://stdportal.tdtu.edu.vn) and open **Timetable / Thời khoá biểu**.
2. Select the week you want on the TDTU page.
3. Open the extension and choose **Get schedule**.
4. Expand **Schedule** to review the classes (you can also click any subject color dot inline to change its color). Choose **Download schedule…** and select **ICS**, **CSV**, or **PNG**, or sync directly to Google Calendar.

| Option | What you get | Google setup needed? |
|---|---|---|
| **Calendar file (.ics)** | A file you can import into Google Calendar, Apple Calendar, or Outlook (includes timezone & custom reminders) | No |
| **Spreadsheet (.csv)** | A UTF-8 CSV file for Excel or Google Sheets (classes and exams) | No |
| **Timetable image (.png)** | A 2x HiDPI printable weekly timetable (`2880×1920`, Dark/Light, dynamic P1–P12/P16 rows) | No |
| **Sync to Google Calendar** | Calendar events with your chosen subject colors, custom reminders, notes, and room hints | Yes, once; follow the guide below |

Click a day in the week strip to review only its classes, or choose **All week** to see every class. This view filter does not change exports or sync: both still include the full week after your subject, skip, and absence filters.

Only the week displayed on the TDTU page is read. To get another week, change it on the page and choose **Refresh**. Google Calendar ignores subject colors when importing ICS files; use direct sync if you want colors.

The interface starts in English. Change it under **Settings → Appearance → Interface language**.

## Sync exams

You can collect every exam tab automatically from the **Exam schedule** tab in the Automatic Collection workspace, or sync a single tab manually from the popup:

1. Open **Exam Schedule / Lịch thi** from the TDTU Student Portal.
2. Select the semester and exam tab you want to read.
3. Open the extension, choose **Get exam schedule**, and review the dated exams (including `D-N` countdowns and any clashes with your cached classes).
4. Choose **Sync to Google Calendar**, or choose **Download exam schedule…** to export `.ics` or `.csv`.

Each exam event uses the portal’s date, start time, duration, and room. Exams need a valid date, start time, and duration to appear in the review. Subject colors, custom event titles, per-subject or global exam reminders, personal notes, TDTU room hints, and hidden-subject filters all apply. You can also route exams to a **dedicated Exam Calendar ID** in Settings.

Syncing the same semester and exam tab again updates changed exams in place and automatically removes exams that disappeared from that tab without touching other exam tabs or semesters.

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

1. Open the TDTU timetable and choose your week (or use **Automatic Collection** via **Start** / `Alt+Shift+S`).
2. Review your schedule, then choose **Sync all weeks** / **Sync to Google Calendar**.
3. In the Google window, choose the account you added to **Test users**, review the requested access, and allow it.
4. If Google shows **“Google hasn't verified this app”**, check that the app name and account match the project you just created. For your own test app, the continuation is usually **Advanced → Go to [your app name] (unsafe)**.
5. The popup may close during sign-in. Sync continues in the background; reopen the extension to see its status.

If a new Google Cloud setting has not taken effect yet, wait a few minutes and retry.

## Settings and sync behavior

Open the gear button in the popup or workspace. Settings uses **Schema v5** and saves automatically across 6 sections:

- **Appearance:** English/Vietnamese interface language, **event title format** (Vietnamese name, English name when available, or `Code · Name`), global **class and exam reminders** (Calendar default, none, or 10/15/30/60 minutes before), **default collection view** (`Agenda` or `Grid`), **PNG export theme** (`Dark` or `Light`), **TDTU building & floor hints** (`Bldg F · Fl 3`, `Online`), and mascot animations (respecting system reduced-motion).
- **Subject colors:** Assign a Google Calendar color (11 colors) by subject code (case-insensitive), add **personal subject notes** (max 160 chars, synced to calendar descriptions) and **per-subject custom reminders** overriding the global default, search/filter subjects (when > 4), **Import from schedule** to pull subjects from your cached schedule, and recolor quickly with **Auto-assign colors** and **Palette presets** (`Distinct`, `Vibrant`, `Calm`). You can also click any color dot inline in the popup or collection workspace.
- **Collection & Portal:** Enable/disable automatic collection (`Alt+Shift+S`), set **Weeks to collect** (`1–20`), configure **Optional Encrypted Student Portal Auto Sign-In** (off by default — see security details below), and set the **Schedule freshness alert** (`Off`, `After 3 days`, or `After 7 days`).
- **Filters:** Hide classes marked `GV báo vắng` (on by default), toggle **Only include today and later** (Vietnam date), review or restore individual **Skipped sessions**, and manage **Subjects to hide** rules (`Code or keyword`, `Subject code`, `Name contains`; `000000` is hidden by default).
- **Google Calendar:** Manage OAuth Client ID, main **Calendar ID** (`Browse calendars` & one-click **Create TDTU calendar**), optional **Exam Calendar ID**, installation-specific Redirect URI, **Manage synced events** (scan & safely remove only events created by this extension without touching personal events or ICS imports), and **Sync history** (last 10 sync and purge runs).
- **Backup & reset:** Export or import your settings as `.json` (automatically strips `clientId` and forces `autoPortalLogin: false` on both export and import) or restore defaults (also wipes saved portal vault credentials).

Sync uses non-destructive `PATCH` updates so any manual notes or reminders you added on Google Calendar stay intact when reminders are set to Calendar default. When a class moves to another slot in the same week, sync updates the existing event in place instead of deleting and recreating it. Overlapping classes produce a warning and remain eligible for export and sync.

## Optional encrypted Student Portal auto sign-in

Student Portal auto sign-in is **opt-in and off by default**. When enabled in **Settings → Collection & Portal**, it only runs when Automatic Collection detects a TDTU login page (`https://stdportal.tdtu.edu.vn/login*`) and no active session exists:

- **Local AES-GCM-256 encryption (`lib/portal-vault.mjs`):** Your Student ID and password are encrypted locally with Web Crypto AES-GCM-256 using a random 96-bit IV per write. Ciphertext is stored in `chrome.storage.local.portalVault` and is **never** included in JSON backups or synced to any cloud.
- **Two key modes:**
  - **Vault PIN (recommended on shared computers):** Derives the 256-bit key with **PBKDF2-SHA256 (310,000 iterations)** and a random 16-byte salt. Once unlocked, the raw session key lives solely in RAM (`chrome.storage.session`) until the browser closes or you click **Lock now**. Re-running collection while locked prompts for your PIN in an accessible dialog with a **Sign in manually** fallback.
  - **Auto-unlock (no PIN):** Generates a **non-extractable** (`extractable: false`) AES-GCM-256 `CryptoKey` stored in extension IndexedDB (`tdtu-portal-vault`).
- **Origin pinning, CAPTCHA bail-out & anti-lockout fuse:** Auto-fill injects only into top-level `https://stdportal.tdtu.edu.vn/login*` pages whose `<form>` action resolves strictly to `https://stdportal.tdtu.edu.vn`. If any visible CAPTCHA (reCAPTCHA, hCaptcha, Turnstile, image CAPTCHA) or OTP/MFA input appears, auto-fill aborts immediately and brings the tab forward for manual completion. If a single submission fails or times out (`10s`), an anti-lockout fuse pauses auto sign-in automatically until you click **Resume auto sign-in** in Settings or sign in manually.
- **Local-profile threat model:** Local encryption protects stored credentials against casual inspection of `storage.local` or exported settings files, and PIN mode protects credentials at rest while locked. However, once unlocked (or in device auto-unlock mode), any software with full access to your unlocked OS user session or browser profile could access session memory or the browser context. Always set a Vault PIN on shared machines and delete saved credentials when no longer needed.

## Troubleshooting

| What you see | What to check |
|---|---|
| `redirect_uri_mismatch` | Copy Redirect URI from this installation's Settings into **Authorized redirect URIs**, not JavaScript origins. Include the final `/`. |
| `access_denied` or app not verified | Use the exact account listed under **Audience → Test users**. Check that the client and consent screen belong to the same project. |
| Calendar API not enabled / HTTP 403 | Enable **Google Calendar API** in the project that owns your Client ID. Wait a few minutes, then retry. |
| Missing or invalid Client ID | Use the value ending in `.apps.googleusercontent.com`, not an API key, Client secret, project ID, or Calendar ID. |
| HTTP 404 | Check the destination Calendar ID (or Exam Calendar ID) and edit access. Try `primary` to check your main calendar. |
| HTTP 401 | Start sync again and complete Google sign-in. |
| Auto sign-in paused / failed | Check your Student ID and password in **Settings → Collection & Portal**, click **Resume auto sign-in**, or sign in manually in the portal tab. |
| Subject or class missing | Check **Subjects to hide**, **Skipped sessions**, and the absent-lecturer filter. Remove `000000` from Hidden subjects if you want the English-class placeholder. |
| Colors missing after ICS import | Use direct Calendar sync; Google does not keep per-event colors from ICS. |
| No classes found | Wait for the TDTU timetable to finish loading, then retry on its weekly schedule page. |
| No exams found | Confirm the selected semester and exam tab show exams with a date, start time, and duration, then choose **Refresh**. |

## Permissions, data, and limitations

The extension stores preferences, cached schedule snapshots, sync history (last 10 runs), and optional encrypted portal vault ciphertext locally in your browser (`chrome.storage.local`) and has no application server. OAuth access tokens, unlocked PIN session keys, and temporary multi-week collection snapshots are kept only in RAM (`chrome.storage.session`, cleared when the browser closes) and never written to disk. You can revoke Google Calendar access anytime from [your Google account's connections](https://myaccount.google.com/permissions).

Manifest permissions used:
- `activeTab` & `scripting`: read timetable/exam DOM or submit portal login strictly on user-initiated actions on TDTU pages.
- `storage`: persist preferences, schedule cache, and sync history locally (`storage.local` + RAM-only `storage.session`).
- `identity`: run Google OAuth2 via `launchWebAuthFlow`.
- `alarms` (silent MV3 permission): runs a periodic local check every 6 hours (`tdtu-freshness-check`) to update the toolbar badge when your cached timetable is stale (`•`) or an exam is due today/tomorrow (`!`). Makes zero network requests.

If TDTU changes its page structure, schedule reading may need an update. By default, synced events inherit the destination calendar's default reminders unless you configure global or per-subject reminder overrides in Settings.

## Build and release

Run `node build.js` from a source checkout to build and statically verify `dist/chrome` and `dist/firefox` (including HTML/CSS/ESM asset integrity, strict MV3 CSP inline-script/inline-handler checks, and version badge verification). To customize the Firefox add-on ID before configuring Google Calendar (since it determines the Redirect URI), set the `TDTU_GECKO_ID` environment variable or edit `GECKO_ID` in `build.js`.

For internal architecture, Schema v5 storage, sync engine mechanics, vault security design, and local test commands, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

GitHub Actions tests and builds both packages for pull requests and pushes to `main` or `dev`. To release, update the version in `manifest.json` and the HTML `.version` badges (`popup.html`, `collection.html` — verified by `build.js`), then push a matching annotated tag such as `v2.0.0` from `main`. The workflow uses the tag message as release notes and publishes both ZIPs and `SHA256SUMS.txt`.

## ESP32-S3 E-Ink Display

A standalone companion firmware (`v2.1.0`, under [`firmware/`](firmware/)) that displays your TDTU classes and exams on a 4.2" monochrome E-Paper screen. It pulls directly from `mobile-api.tdtu.edu.vn` over verified HTTPS — no Docker or companion server needed.

<p align="center">
  <img src="docs/agenda-preview.png" alt="400x300 monochrome ESP32-S3 E-Ink Agenda view showing today's TDTU classes and exam summary" width="400">
</p>

- **Parts:** ESP32-S3-N16R8 board (`esp32-s3-devkitc-1`, 16 MB QIO flash / 8 MB OPI PSRAM), 4.2" 400×300 SPI E-Paper module (`GDEY042T81` / SSD1683 default via `GxEPD2_420_GDEY042T81`, or older Rev2.1 via `GxEPD2_420`), 8 Dupont wires, and a USB-C data cable.
- **Default SPI wiring:** `SCK=12`, `MOSI=11`, `CS=10`, `DC=9`, `RST=8`, `BUSY=7`, `VCC=3.3V`, `GND=GND`. Uses onboard `BOOT` (`GPIO 0`) and WS2812 RGB LED (`GPIO 48`, or `38` on some v1.1 boards).
- **Quick start:**
  1. Copy `firmware/src/config.example.h` to `firmware/src/config.h` (for Arduino IDE: `firmware/tdtu_eink/config.h`).
  2. Flash with `pio run -d firmware -t upload`.
  3. Join the WPA2 hotspot `TDTU-EInk-Setup` (password shown on screen), open `http://192.168.1.1/`, and sign in with `admin` and that same 8-character password.
  4. Tap `BOOT` to switch between **Agenda** and **Weekly** views, hold `BOOT` (`>= 800 ms`, blue LED) for the 12-item Settings Menu, or hold `>= 5 s` to reopen Setup AP.

Full wiring, configuration, Web UI, Settings Menu, native host tests, and Arduino IDE instructions live in **[firmware/README.md](firmware/README.md)**.

## License

[MIT](LICENSE) for the extension and first-party `firmware/` source. Early extension versions were based on [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions) (MIT). Compiled ESP32 firmware binaries link `GxEPD2` (GPL-3.0); see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#third-party-licensing) for the full dependency license table.
