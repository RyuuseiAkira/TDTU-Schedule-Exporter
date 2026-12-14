# TDTU e-paper display

From this directory on the server, copy `.env.example` to `.env`. Set your portal credentials, a unique admin token, and a device token. Build and start the service with `docker compose up --build -d`, then check `http://127.0.0.1:8787/api/health` from the VM.

Docker requires `DEVICE_TOKEN` at startup. Set the same value on the ESP32. Private LAN deployments can explicitly set `ALLOW_UNAUTHENTICATED_DEVICE=1` to serve devices without a token. The Docker health check uses `/api/ready`, which requires a valid schedule payload build and a recent successful scrape or import (without launching Chromium). If the portal is blocked or the schedule is stale, the container still serves the last saved schedule. Check `/api/status` with your token for the sync error. The Compose service enables the Chromium sandbox with the [Playwright seccomp profile](https://github.com/microsoft/playwright/blob/471930b1ceae03c9e66e0eb80c1364a1a788e7db/utils/docker/seccomp_profile.json).

Standalone Node startup listens on `127.0.0.1` by default. A network-facing bind requires a device token or the explicit private-LAN setting. The ESP32 requires certificate-verified HTTPS when a device token is set.

Point a reverse proxy on the VM at `127.0.0.1:8787` and give it an HTTPS hostname. To change the proxy’s upstream port, set `EINK_HOST_PORT` in `.env` and update the proxy. The container always listens on port 8787.

The firmware targets the ESP32-S3 N16R8 with 16 MB Quad SPI flash and 8 MB Octal SPI PSRAM. PlatformIO sets the memory options in `firmware/platformio.ini`. In Arduino IDE, select QIO flash mode, 16 MB flash, OPI PSRAM, and a 16 MB partition scheme with OTA slots.

For PlatformIO, copy `../firmware/src/config.example.h` to `../firmware/src/config.h`. For Arduino IDE, open `../firmware/tdtu_eink/tdtu_eink.ino` and put the copy in that sketch folder as `config.h`. Both builds use the same firmware source. Set the panel pins, the proxy’s HTTPS hostname in `SERVER_BASE_URL`, and the CA certificate that verifies it in `SERVER_ROOT_CA`. You can set Wi-Fi and the device token in the configuration file or from the setup hotspot after flashing over USB. Later firmware updates require certificate-verified HTTPS.

## On-device settings

On the same Wi-Fi network, open the ESP32 address printed as `[web] http://...` in the 115200 baud serial console after resetting the board. Sign in as `admin` with the generated password printed on the same line. Keep the settings page on your trusted LAN.

The Setup AP starts automatically when Wi-Fi isn’t configured (or on demand by holding `BOOT` 5s, from the Settings Menu, or via the Web UI), showing the setup network and a fresh password; transient Wi-Fi drops with saved credentials keep the last schedule frame and retry. Join that network, open `http://192.168.1.1/`, and sign in as `admin` with the same password.

- **Single `BOOT` button controls:** tap once to toggle **Agenda ↔ Weekly calendar** (instant partial update when cached, or a full clean switch when **Switch refresh** is set to **Full**; unchanged frames skip refreshing and every 8 partial draws do one full clean); hold until the LED turns **blue** (~1s) to open the on-device **Settings Menu**; keep holding until **red** (~5s) for the Wi-Fi setup hotspot. Inside the Settings Menu, tap to move to the next item and hold (~1s, blue LED) to toggle or run it (**Display view**, **Calendar week**, **Refresh interval**, **Switch refresh**, **Light/Dark theme**, **Flip 180° orientation**, **Deep sleep**, **Refresh schedule**, **Clean screen**, **Setup Wi-Fi AP**, or **Save & Exit**; exits and saves automatically after 30s idle).
- **Agenda** and **Weekly calendar** draw the 400 × 300 schedule on the ESP32 from the server's schedule data. Use **Calendar week** (`This week` / `Next week` / `+2 weeks`) in the menu or web UI (or `?week=1..11` on `/api/schedule.json`, `/api/schedule.bin`, or `/api/preview.png`) to peek ahead at upcoming weeks. **Server default** downloads a bitmap for the server's auto, classes, exams, or note mode.
- **Agenda** fills the screen dynamically with up to 7 upcoming classes or exams across up to 5 days, automatically switching between roomy 2-line cards and compact 1-line rows to use the available space. The active event comes first, followed by upcoming events in date order. It skips finished events and empty days beyond tomorrow. [See the 400 × 300 preview](../docs/agenda-preview.png).
- Agenda and Weekly prefer the English names supplied by the portal. The weekly grid uses short names like OOP for Object-Oriented Programming. If an English name is missing, the display uses the course code or the original name with accents removed.
- Set the refresh interval to **0** (or **Auto** in the menu) to follow the server's timing, or choose a fixed interval from 1 to 480 minutes (or cycle `Auto` / `15m` / `30m` / `1h` / `2h` on-device). **Refresh now** checks for a new frame without saving web form changes.
- Three red blinks and a centered black-and-white pill overlay show when Wi-Fi, TLS, auth, or server sync fails. The panel keeps the underlying frame when available and clears the error as soon as the schedule fetch succeeds. If Wi-Fi is offline, press **RST** to retry or hold **BOOT** for **5 seconds** to open Wi-Fi setup.
- After RST or a power cycle, the board fetches the latest schedule. It skips the display refresh if the saved frame matches, including the sync time.
- The ESP32 stays on Wi-Fi by default. If you turn on **Deep sleep**, the web settings page is unavailable while the device sleeps. Reset the board for a 60-second web settings window, or hold `BOOT` (~1s, blue) while awake to use the on-device menu. Saved preferences survive a reset.
- **Clock format** in the BOOT menu and web settings defaults to **24h**. Choose **12h** to display times like `3:25` without AM or PM. To match it in a server preview, add `clock=12` to the preview URL.

Rebuild Docker with `docker compose up -d --build` before flashing the updated ESP32 firmware. The server still handles portal sign-in and sync. Older firmware can continue using `/api/schedule.bin`.

With the configured device token in the `X-Device-Token` header, use `/api/schedule.json?view=agenda&days=dynamic` or `?view=weekly` to inspect the versioned schedule data. Agenda requests with `days=4` cap at 4 days/4 rows, and requests without `days` keep the legacy two-section layout for older firmware. Error responses include `{ ok: false, code, error }` plus `X-Error-Code`, `X-Error-Message`, and `Retry-After` headers, while cached `200`/`304` schedule responses include `X-Sync-Status` (and `X-Sync-Error` if the latest scrape failed). The existing `/api/preview.png` route with the same view parameter shows the server-rendered reference layout.

For each update, build with a new `FW_VERSION`, copy the binary into the data volume under a versioned filename, and set `firmware.version` and `firmware.binPath` together in `config.json`. The device remembers the last image it installed, so it skips that image if its advertised version still disagrees after reboot.

Reflash over USB if a previous PlatformIO build installed an 8 MiB bootloader with the 16 MiB partition table. This writes the corrected bootloader, partition table, and application together.

Compose stores the schedule, config, and portal session in the `eink-data` named volume. If you have data from the old `./data` bind mount, stop the service and copy it into the volume before starting the new deployment:

```sh
docker compose stop
docker compose build
docker compose run --rm --no-deps --user root --volume "$PWD/data:/old-data:ro" --entrypoint sh tdtu-eink -c 'cp -a /old-data/. /data/ && chown -R node:node /data'
docker compose up -d
```

Use the running server’s sync endpoint for manual refreshes during deployment. The standalone `sync` command is intended for use with the service stopped.

Custom `scrape.loginSelectors` use browser CSS selectors. Use a button ID or attribute selector for custom submit controls.

The authenticated `/api/status` response lists upcoming weeks with class counts and coverage. `verified` and `empty` are confirmed weeks, `cached` is saved data and `missing` has no saved week or classes.

If scheduled portal sync is blocked, collect the timetable or exams in the extension and choose **Download for e-ink**. Upload the JSON from a trusted admin machine with the configured API token:

```sh
curl --fail-with-body -H "X-Api-Token: $API_TOKEN" -H "Content-Type: application/json" \
  --data-binary @tdtu-eink-schedule.json https://eink.example.com/api/ingest
```

A timetable upload replaces the listed weeks and keeps classes outside them. An exam upload replaces the saved exam snapshot. With deep sleep off, the ESP32 prefetches Next Week and can display it from the in-memory cache while the entry is fresh.
