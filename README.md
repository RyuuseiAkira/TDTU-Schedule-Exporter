# TDTU Schedule Exporter

<p align="center">
  <img src="docs/images/miku-helper-logo.png" alt="Miku Helper sticker logo with a sleeping Miku mascot and calendar sync panel" width="560">
</p>

**English** · [Tiếng Việt](README.vn.md)

A Chrome, Edge, and Firefox extension for TDTU schedules. Download your weekly timetable as an ICS calendar file or CSV spreadsheet, or sync classes and exams to Google Calendar with subject colors.

[Install](#install) · [Get your schedule](#get-your-schedule) · [Sync exams](#sync-exams) · [Google Calendar setup](#connect-google-calendar)

This is a personal project, not affiliated with TDTU or Google. Based on [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions).

## Preview

Example with sample timetable data. Switch to Vietnamese in Settings.

<img src="docs/images/popup-en.png" alt="English Miku popup with the selected week, Google Calendar sync and file export controls" width="320">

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

With automatic collection enabled, choose **Start**. The Student Portal opens for sign-in. Once signed in, the extension automatically opens the weekly timetable and reads two weeks starting with the current week in Vietnam. Review the dates and class counts, then choose **Sync**. Under **Settings → Filters**, you can choose 1–8 weeks or turn automatic collection off to use the manual workflow below.

**Only include today and later** is enabled by default. It applies to classes and exams using the date in Vietnam. Older Calendar events stay intact. Turn the setting off to include earlier sessions on the pages you read.

1. Sign in to [Student Portal](https://stdportal.tdtu.edu.vn) and open **Timetable / Thời khoá biểu**.
2. Select the week you want on the TDTU page.
3. Open the extension and choose **Get schedule**.
4. Expand **Schedule** to review the classes. Choose **Download schedule…** and select a file format, or sync directly to Google Calendar.

| Option | What you get | Google setup needed? |
|---|---|---|
| **Calendar file (.ics)** | A file you can import into Google Calendar, Apple Calendar, or Outlook | No |
| **Spreadsheet (.csv)** | A UTF-8 CSV file for Excel or Google Sheets | No |
| **Sync to Google Calendar** | Calendar events with your chosen subject colors | Yes, once; follow the guide below |

Click a day in the week strip to review only its classes, or choose **All week** to see every class. This view filter does not change exports or sync: both still include the full week after your subject and absence filters.

Only the week displayed on the TDTU page is read. To get another week, change it on the page and choose **Refresh**. Google Calendar ignores subject colors when importing ICS files; use direct sync if you want colors.

The interface starts in English. Change it under **Settings → Appearance → Interface language**.

## Sync exams

1. Open **Exam Schedule / Lịch thi** from the TDTU Student Portal.
2. Select the semester and exam tab you want to sync.
3. Open the extension, choose **Get exam schedule**, and review the dated exams.
4. Choose **Sync to Google Calendar**. Use the same Calendar setup as for classes.

Each exam event uses the portal’s date, start time, duration, and room. Exams need a valid date, start time, and duration to appear in the review. Subject colors and hidden-subject filters also apply.

To sync another exam tab, select it on the portal and choose **Refresh** in the extension. Syncing the same tab again updates matching exams. If an exam disappears from the portal, remove its old event from Google Calendar manually.

## Connect Google Calendar

Allow about 10–15 minutes for the first setup. You only need to do this if you want direct sync; downloading ICS or CSV works without it.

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

The Client ID identifies your app and is not a password. The extension does **not** need a Client secret. Leave **Calendar ID** as `primary` for now; it means your main calendar.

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

If Google shows a list of scopes, search for `calendar.events` and select it. If needed, paste the full address under **Manually add scopes**, then choose **Update / Save**.

This lets the extension manage calendar events. It does not request Gmail or Contacts access.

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
- Leave **Calendar ID** as `primary`, or choose a separate calendar using the instructions below.
- Wait for **Saved**. There is no Save button.

**Using several browsers?** Copy the Redirect URI from each installation and add each one to the same OAuth client's **Authorized redirect URIs**. You can then use that Client ID in each installation. If you move the Chrome/Edge extension folder, re-copy its Redirect URI and update Google Cloud if it changed.

### 6. Sync for the first time

1. Open the TDTU timetable and choose your week, or open **Exam Schedule** and choose the semester and exam tab.
2. Open the extension and choose **Get schedule** or **Get exam schedule**, then choose **Sync to Google Calendar**.
3. In the Google window, choose the account you added to **Test users**, review the requested access, and allow it.
4. If Google shows **“Google hasn't verified this app”**, check that the app name and account match the project you just created. For your own test app, the continuation is usually **Advanced → Go to [your app name] (unsafe)**.
5. The popup may close during sign-in. Sync continues in the background; reopen the extension to see its status.

If a new Google Cloud setting has not taken effect yet, wait a few minutes and retry.

### Optional: keep school events in a separate calendar

A separate calendar makes it easier to hide or remove a semester without affecting your personal events.

1. Open [Google Calendar](https://calendar.google.com/) on a computer.
2. Next to **Other calendars**, choose **+ → Create new calendar**. Name it `TDTU Schedule`.
3. Open that calendar's **Settings and sharing → Integrate calendar**.
4. Copy its **Calendar ID** and paste it into the extension's **Calendar ID** field, replacing `primary`.

Do not paste the calendar's public URL or an ICS subscription link into this field. The calendar must belong to your signed-in account or allow that account to edit events.

## Settings and sync behavior

Open the gear button in the popup. Changes save automatically.

- **Appearance:** English/Vietnamese and animation preferences. System reduced-motion preferences are respected.
- **Subject colors:** assign a Google Calendar color by subject code, or choose a default for unassigned subjects. Google supports 11 event colors.
- **Filters:** hide classes marked `GV báo vắng` (enabled by default), or add a rule using **Subject code** for an exact match and **Name contains** for a name keyword. Choose **Hide subject** to apply it and **Restore** to include that subject again. The placeholder subject `000000` is hidden by default.
- **Google Calendar:** your OAuth Client ID, destination Calendar ID, and installation-specific Redirect URI.

You can also choose **Hide subject** beside a subject color. Hiding keeps its assigned color; restoring brings it back with that color.

Sync updates existing extension events and skips unchanged ones. Weekly timetable sync removes stale class events that the extension created within the fetched week, for example after a class becomes hidden, absent, or rescheduled. Exam events, manually created events, and ICS imports stay outside weekly cleanup. Overlapping classes produce a warning and remain eligible for export and sync.

If you already imported an ICS file into the same calendar, those imported events are separate from synced events. Remove the old imported copies or use a separate calendar to avoid seeing both.

## Troubleshooting

| What you see | What to check |
|---|---|
| `redirect_uri_mismatch` | Copy Redirect URI from this installation's Settings into **Authorized redirect URIs**, not JavaScript origins. Include the final `/`. |
| `access_denied` or app not verified | Use the exact account listed under **Audience → Test users**. Check that the client and consent screen belong to the same project. |
| Calendar API not enabled / HTTP 403 | Enable **Google Calendar API** in the project that owns your Client ID. Wait a few minutes, then retry. |
| Missing or invalid Client ID | Use the value ending in `.apps.googleusercontent.com`, not an API key, Client secret, project ID, or Calendar ID. |
| HTTP 404 | Check the destination Calendar ID and the account's edit access. Try `primary` to check your main calendar. |
| HTTP 401 | Start sync again and complete Google sign-in. |
| HTTP 400 / Invalid resource ID during exam sync | Update and reload the extension, then sync the exam tab again. |
| Subject or class missing | Check Hidden subjects and the absent-lecturer filter. Remove `000000` from Hidden subjects if you want the English-class placeholder. |
| Colors missing after ICS import | Use direct Calendar sync; Google does not keep per-event colors from ICS. |
| No classes found | Wait for the TDTU timetable to finish loading, then retry on its weekly schedule page. |
| No exams found | Confirm the selected semester and exam tab show exams with a date, start time, and duration, then choose **Refresh**. |

## Data and limitations

The extension stores preferences locally in your browser and has no application server. It uses Google sign-in and Calendar requests when you start sync and keeps the access token in memory. You can revoke access from [your Google account's connections](https://myaccount.google.com/permissions).

The extension reads the displayed timetable week or the selected exam tab. If TDTU changes its page structure, schedule reading may need an update. Events use the destination calendar's default reminders.

## Build and release

Run `node build.js` from a source checkout to build into `dist/chrome` and `dist/firefox`. If you customize the Firefox add-on ID (`GECKO_ID` in `build.js`), set it before configuring Google Calendar because it determines the Redirect URI.

GitHub Actions tests and builds both packages for pull requests and pushes to `main` or `dev`. To release, update the version in `manifest.json` and the popup badge, then push a matching annotated tag such as `v1.10.0` from `main`. The workflow uses the tag message as release notes and publishes both ZIPs and `SHA256SUMS.txt`.

## License

[MIT](LICENSE). Based on [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions).
