# TDTU E-Ink Firmware (Standalone ESP32-S3)

**English** · [Tiếng Việt](README.vn.md) · [← Main Repository](../README.md)

[Parts List](#parts-list) · [Wiring](#how-to-connect) · [Build & Flash](#build-and-flash) · [First-Run Setup](#first-run-setup) · [Controls & Menu](#controls-led-and-settings-menu) · [Config Reference](#configuration-reference) · [Troubleshooting](#troubleshooting) · [Host Tests](#native-host-tests) · [License](#license-and-third-party-notices)

Standalone ESP32-S3 firmware (`FW_VERSION "2.1.0"`) for a 4.2" 400 × 300 monochrome E-Ink desk display. It fetches your classes and exam schedule directly over verified HTTPS from the TDTU Student Mobile API (`https://mobile-api.tdtu.edu.vn/TDT/`) — no Docker container or companion server required.

![TDTU E-Ink 4.2-inch Agenda preview](../docs/agenda-preview.png)

> Architecture deep dive: [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)

## Parts List

### Required Core Hardware

| Part | Specification | Notes |
| --- | --- | --- |
| Microcontroller | **ESP32-S3 N16R8** (`esp32-s3-devkitc-1`) | 16 MB Quad SPI (QIO) flash, 8 MB Octal SPI (OPI) PSRAM |
| E-Ink Display | **4.2" 400 × 300 monochrome SPI module** (15,000 B 1-bit framebuffer) | **Recommended / Default:** Waveshare 4.2" Rev2.2, Good Display `GDEY042T81`, or WeAct Studio 4.2" (SSD1683 → `GxEPD2_420_GDEY042T81`)<br>**Older revision:** Waveshare 4.2" Rev2.1 (UC8176 / IL0398 → `GxEPD2_420`) |

Both supported panel revisions communicate over 4-wire SPI plus `RST` and `BUSY`. Check the controller/revision label printed on the back of your display PCB before choosing `EPD_DRIVER_CLASS`.

### Recommended Accessories (Assembly)

These items are standard assembly recommendations (not fixed in source code):

- **8-pin female-to-female Dupont jumper wires** (or the matching 8-pin SPI harness included with your display module)
- **USB-C data cable** (must carry data lines — charge-only cables cannot flash or show serial logs)
- **5V USB power adapter** (for standalone desk power once flashed)
- **Optional:** Half-size breadboard, acrylic enclosure, or 3D-printed desk stand

## How to Connect

### Pin-to-Pin Wiring Table

Default pins are defined in [`src/config.example.h`](src/config.example.h). `MISO` is unused (`SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS)`).

| E-Ink Pin | Macro | ESP32-S3 Pin | Purpose |
| --- | --- | --- | --- |
| `VCC` | — | `3.3V` | Panel power (**3.3V only**) |
| `GND` | — | `GND` | Common ground |
| `SCL` / `CLK` | `EPD_PIN_SCK` | `GPIO 12` | SPI clock |
| `SDA` / `DIN` | `EPD_PIN_MOSI` | `GPIO 11` | SPI data (MOSI) |
| `CS` | `EPD_PIN_CS` | `GPIO 10` | SPI chip select |
| `D/C` | `EPD_PIN_DC` | `GPIO 9` | Data / Command select |
| `RES` / `RST` | `EPD_PIN_RST` | `GPIO 8` | Display reset |
| `BUSY` | `EPD_PIN_BUSY` | `GPIO 7` | Display busy status input |

**Onboard ESP32-S3 Peripherals:**

| Peripheral | Macro | Default GPIO | Notes |
| --- | --- | --- | --- |
| `BOOT` button | `BOOT_BUTTON_PIN` | `GPIO 0` | `INPUT_PULLUP`, `CHANGE` interrupt |
| WS2812 RGB LED | `RGB_LED_PIN` | `GPIO 48` | Change to `38` on some ESP32-S3 v1.1 boards |

### Wiring Diagram

```text
  ESP32-S3-DevKitC-1 (N16R8)            4.2" E-Ink Display (SPI)
  +------------------------+            +----------------------+
  |                   3.3V +----------->+ VCC (3.3V only!)     |
  |                    GND +----------->+ GND                  |
  |                GPIO 12 +----------->+ SCL / CLK            |
  |                GPIO 11 +----------->+ SDA / DIN            |
  |                GPIO 10 +----------->+ CS                   |
  |                 GPIO 9 +----------->+ D/C                  |
  |                 GPIO 8 +----------->+ RES / RST            |
  |                 GPIO 7 +<-----------+ BUSY                 |
  |                        |            +----------------------+
  |  GPIO 0  : BOOT button |
  |  GPIO 48 : WS2812 LED  |  (use 38 on some v1.1 boards)
  |  USB-C (UART) -> PC    |
  +------------------------+
```

> **3.3V Power Warning:** Never feed `5V` directly to a raw 3.3V e-paper panel — doing so can permanently damage the display driver. Power the ESP32-S3 over USB-C and feed the panel's `VCC` pin from the board's `3.3V` (`3V3`) output.

- **Wire colors vary by batch:** On Waveshare HATs and bundled 8-pin cables, wire colors are not standardized. Always follow the printed silkscreen labels on both boards.
- **Remapping pins:** If your board layout uses different GPIOs, edit `EPD_PIN_SCK`, `EPD_PIN_MOSI`, `EPD_PIN_CS`, `EPD_PIN_DC`, `EPD_PIN_RST`, and `EPD_PIN_BUSY` in your `config.h` before flashing.

## Build and Flash

### Option 1: PlatformIO (Recommended)

1. Copy the template config file:
   - `firmware/src/config.example.h` → `firmware/src/config.h` (gitignored)
2. Edit `firmware/src/config.h` to verify your SPI pins (`EPD_PIN_*`), panel driver (`EPD_DRIVER_CLASS`), and `RGB_LED_PIN`. Wi-Fi and TDTU credentials can be left at defaults and entered later via the Setup AP web UI.
3. [`firmware/platformio.ini`](platformio.ini) is pre-configured for ESP32-S3 N16R8:
   - Environment: `[env:esp32-s3]`
   - Platform / board / framework: `espressif32`, `esp32-s3-devkitc-1`, `arduino`
   - Flash / partitions / memory: `16MB`, `default_16MB.csv`, `qio_opi`
   - Build flags: `-DBOARD_HAS_PSRAM`, `-DCORE_DEBUG_LEVEL=1`
   - Serial monitor speed: `115200`
   - Libraries (`lib_deps`):
     - `zinggjm/GxEPD2@^1.6.2`
     - `adafruit/Adafruit GFX Library@^1.11.11`
     - `olikraus/U8g2_for_Adafruit_GFX@^1.8.0`
4. Build, upload, and open the serial monitor from the repository root:

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Option 2: Arduino IDE

1. Install the **ESP32** board package (Espressif Systems) in Boards Manager.
2. Install these three libraries in Library Manager matching `platformio.ini`:
   - `GxEPD2` (`^1.6.2`)
   - `Adafruit GFX Library` (`^1.11.11`)
   - `U8g2_for_Adafruit_GFX` (`^1.8.0`)
3. Copy `firmware/src/config.example.h` → `firmware/tdtu_eink/config.h` (gitignored) and adjust pins / `EPD_DRIVER_CLASS` if needed.
4. Open `firmware/tdtu_eink/tdtu_eink.ino`.
5. Configure the **Tools** menu for ESP32-S3 N16R8:
   - **Flash Mode:** `QIO 80MHz` (QIO flash)
   - **Flash Size:** `16MB`
   - **PSRAM:** `OPI PSRAM`
   - **Partition Scheme:** a **16MB** scheme that includes a **SPIFFS / LittleFS** partition
   - **Serial Monitor Baud:** `115200`
6. Click **Upload**.

### USB-C Flashing Note (Standard ESP32-S3-DevKitC-1 Guidance)

- Most ESP32-S3-DevKitC-1 boards have two USB-C ports (`UART`/`COM` and `USB`/`OTG`). Because `platformio.ini` does not enable `ARDUINO_USB_CDC_ON_BOOT`, plug your data cable into the **UART / COM** port for reliable flashing and `115200` baud serial logs.
- If the uploader stalls at `Connecting...`, hold **`BOOT`**, tap **`RST`**, then release **`BOOT`** to enter bootloader download mode manually.

## First-Run Setup

### 1. Built-In Setup AP (`TDTU-EInk-Setup`)

The device automatically starts a captive-portal hotspot when Wi-Fi is not configured yet (or if NVS `setupAp` is set, you hold `BOOT` for `5s`, pick **Setup Wi-Fi AP** in the Settings Menu, or trigger `POST /ap`):

- **SSID:** `TDTU-EInk-Setup` (`SETUP_AP_SSID`)
- **Wi-Fi security:** **WPA2** using an 8-hex-character random password displayed directly on the E-Ink screen
- **Portal URL:** `http://192.168.1.1/` (DNS wildcard redirects captive portal checks automatically; non-matching paths return `302` to `http://192.168.1.1/`)
- **Web login:** **`BASIC_AUTH`** (realm `"TDTU E-Ink Setup"`) — username `admin`, password = the same 8-character password shown on screen
- **Timeout:** `5 minutes` (`SETUP_AP_TIMEOUT_MS = 300000`), refreshed on page load or save; on timeout it clears `setupAp` and reboots

On the setup page, enter your **2.4 GHz Wi-Fi SSID & password**, your **TDTU Student ID (MSSV)** & **password**, and any display preferences, then click **Save** (the board reboots to connect).

### 2. LAN Web UI

After connecting to Wi-Fi, the board serves the settings web UI on port `80` on your local network:

- On a non-timer boot, open the `115200` baud serial monitor and look for:
  ```text
  [web] http://<ip>/ login=admin password=<32-hex-chars>
  ```
- **Authentication:** **`DIGEST_AUTH`** (realm `"TDTU E-Ink"`), username `admin`, persisted 32-hex-character password stored in NVS key `webPassword`. Responses send `Cache-Control: no-store` and `X-Frame-Options: DENY`.
- **Awake window:** On non-timer boot or page/POST activity, the board stays awake for **60 seconds** (`settingsUntil = millis() + 60000`) when **Deep sleep** is enabled.
- **CSRF protection:** Every form submission includes a hidden 32-hex-character `token` regenerated on boot and save.
- **HTTP routes:**
  - `GET /` — settings HTML form
  - `POST /settings` — actions `save` (validates and persists to NVS; reboots if AP mode or Wi-Fi changed, otherwise `303 → /`) or `refresh` (non-AP only; triggers immediate API sync, `303 → /`). Returns `403` bad CSRF token, `409` if the on-device menu is active, `400` invalid input, `500` NVS write error.
  - `POST /ap` — non-AP & menu-inactive; validates CSRF token and switches into Setup AP (`409` if already active or menu open).
  - `GET /favicon.ico` — `204`.
- **Key form fields (`POST /settings`):** `ssid` (1–32 B), `wifiPass` (≤64 B; blank keeps saved if SSID unchanged), `tdtuUser` (≤32 chars), `tdtuPass` (≤96 chars; blank keeps saved if user unchanged), `clearCreds` (`1`; calls `Login/Logout` when token + Wi-Fi exist and clears creds/cache/token), `view` (`agenda`|`weekly`), `week` (`0`|`1`|`2`; `>0` forces `weekly`), `invert` (`0`|`1`), `rotation` (`0`|`1`), `clock` (`24`|`12`), `minutes` (`0` = Auto 180m, or `15–720`), `ignoreAbsent` (`1`), `sleep` (`1`), `fullSwitch` (`1`), `action` (`save`|`refresh`).

### 3. Credential Storage & TLS Security

- **NVS storage:** All settings, Wi-Fi credentials, TDTU credentials, Bearer token (`apiToken`), generated UUID v4 `deviceId`, `webPassword`, `setupAp`, `fwVer`, and display fingerprint (`panel-frame-v1`) live in ESP32 NVS namespace **`"eink"`**. TDTU passwords are never echoed back in the web UI or printed to Serial.
- **TLS verification (enabled by default):**
  1. If `TDTU_API_ROOT_CA` is non-empty, verifies against your custom PEM root CA.
  2. Else if `API_TLS_INSECURE != 0`, disables verification (`setInsecure()`, logs a warning — **never set `1` in normal use**).
  3. Else on **Arduino Core ≥ 3.1.0**, uses the built-in **Mozilla CA bundle** (`useBuiltinCACertBundle()`).
  4. Else (e.g., PlatformIO `espressif32` 6.x), verifies against the embedded **DigiCert Global Root G2** certificate (valid until `2038-01-15`, SHA-1 `DF3C24F9BFD666761B268073FE06D1CC8D4F82A4`).
- **Transport:** HTTPS-only `POST` requests (`application/x-www-form-urlencoded`, redirects disabled, `API_TIMEOUT_MS = 15000 ms`, PSRAM-preferred buffer capped at `512 KB`).
- **Endpoints:** `login/checklogin`, `StudentInfo/GetInfo`, `ThoiKhoaBieu/GetListTerm`, `ThoiKhoaBieu/GetThoiKhoaBieuV2` (`cn=1`, optional `cn=2`), `LichThi/GetListTerm`, `LichThi/GetLichThi`, and `Login/Logout`.

### 4. Anti-Lockout Fuse

To protect your TDTU account from repeated bad-password lockouts:

- If `login/checklogin` returns **`login: false`** or **HTTP `401`** (or no `id_token` when not `login: true`/malformed), the firmware persists `cfgLoginFailed = 1` in NVS and pauses automatic logins (`retry` backs off to `MAX_SLEEP_SEC = 28800s`).
- If a mid-sync `401` triggers one automatic re-login that *succeeds* with a fresh token, and that new token still gets `401` on retry, the firmware clears `apiToken` and returns `AuthFailed` **without** tripping `cfgLoginFailed`.
- Automatic login resumes once you update credentials in the web UI or a forced **Refresh now** / menu **Refresh schedule** succeeds.

## Controls, LED and Settings Menu

### `BOOT` Button Gestures (`GPIO 0`)

Debounce ignores edges within `25 ms` and presses shorter than `20 ms` (ISR queue depth `20`). Note that the on-screen menu hint reads `"hold 1s (blue)"`, while the exact firmware hold thresholds are `800 ms` outside the menu and `700 ms` inside the menu.

| Context | Gesture | Duration | Action |
| --- | --- | --- | --- |
| Outside menu | Tap | `20–799 ms` | Toggle **Agenda** / **Weekly** from cache (resets `weekOffset = 0`, saves NVS; `partial = !cfgFullOnSwitch`) |
| Outside menu | Hold | `800–4999 ms` | LED turns blue while held; release opens the **Settings Menu** (full refresh) |
| Outside menu | Long hold | `≥ 5000 ms` | Immediately clears LED and starts the **Wi-Fi Setup AP** |
| Inside menu | Tap | `20–699 ms` | Move to next item (`35 ms` green ack, debounced partial redraw after `180 ms`) |
| Inside menu | Hold | `700–4999 ms` | LED turns blue while held; activates or cycles the selected item |
| Inside menu | Long hold | `≥ 5000 ms` | Exits menu and starts the **Wi-Fi Setup AP** |
| Inside menu | Idle | `30 s` | Auto-saves dirty changes and exits menu |

### Onboard RGB LED Status (`GPIO 48` / `38`)

| Color / Pattern | Meaning |
| --- | --- |
| Off | Idle, boot, deep sleep, or button released |
| Solid **Amber / Yellow** | E-Ink display refresh (outside menu) or **Clean screen** wipe |
| Solid **Green** | Forced TDTU API sync in progress |
| Brief **Green** flash (`35 ms`) | Menu tap acknowledged |
| Solid **Blue** | `BOOT` held past hold threshold (`800 ms` outside / `700 ms` inside menu) |
| Solid **Red** | Wi-Fi Setup AP (`TDTU-EInk-Setup`) is active |
| **Red** 3 blinks (`150 ms` on / `150 ms` off) | Fetch / sync error occurred |

### On-Device Settings Menu

Header: `SETTINGS` · Hint: `BOOT tap: Next   |   hold 1s (blue): Select   |   30s: Exit`

| # | Label (verbatim) | Values / Action |
| --- | --- | --- |
| 1 | `Display view` | `Agenda` / `Weekly` (clears `weekOffset` when switching to Agenda) |
| 2 | `Calendar week` | `This week` / `Next week` / `+2 weeks` (`>0` forces `Weekly`) |
| 3 | `Sync interval` | `Auto` (`0`, uses `API_SYNC_INTERVAL_MIN = 180m`), `30m`, `1h`, `2h`, `4h` *(Web UI accepts `0` or any `15–720` min)* |
| 4 | `Switch refresh` | `Partial` / `Full` |
| 5 | `Clock format` | `24h` / `12h` |
| 6 | `Theme` | `Light` / `Dark` (full redraw) |
| 7 | `Orientation` | `0 deg` / `180 deg` (full redraw) |
| 8 | `Deep sleep` | `Off` / `On` (**default: `Off`**) |
| 9 | `Refresh schedule` | `>` — closes menu, forces API sync, full redraw |
| 10 | `Clean screen` | `>` — closes menu, black+white full wipe, forced refresh |
| 11 | `Setup Wi-Fi AP` | `>` — saves dirty settings, starts Setup AP |
| 12 | `Save & Exit` | `Save >` (if dirty) / `>` — closes menu, saves dirty settings, full redraw |

### Caching, Smart Wakeups, Refresh & Error Overlays

- **LittleFS cache:** Schedule data is saved atomically to `/schedule.json` (via `/schedule.tmp` → rename), schema `"v": 2`, read cap `256 KB`. Data older than `mondayOfIso(now) - 7 days` is pruned. Caps: `600` classes, `150` exams, `500` weeks, `1500` expanded classes, `1000` raw items, `200` terms.
- **NTP time:** `UTC+7` (no DST) via `time.nist.gov`, `pool.ntp.org`, and `time.google.com` (`20s` timeout, valid epoch `≥ 1700000000`).
- **Smart wakeups:** Between API syncs, the firmware wakes at the next class start/end, session boundary (`06:50`, `09:30`, `12:45`, `15:25`, `18:05`), exam start/end (interrupts the `23:00–06:00` night quiet window), midnight + `5s`, or `lastSyncEpoch + effectiveApiSyncIntervalSec()`, clamped to `[MIN_SLEEP_SEC, MAX_SLEEP_SEC]` (`60–28800 s`). Defaults: `1800 s` daytime, `900 s` exam days.
- **Deep sleep (`Off` by default):** When enabled in Settings (`deepSleep = 1`), the board sleeps between wakeups and **skips Wi-Fi entirely** on timer wakes when RTC time is valid, cache is fresh, and firmware version has not changed (`!fwUpgraded`).
- **Partial vs full refresh & hibernation:** Frames are compared against RAM and NVS `panel-frame-v1` (FNV-1a 64-bit hash); identical frames skip redraw. Up to `MaxPartialStreak = 8` partial refreshes run before a forced full refresh. After every update, the panel runs `display.hibernate(); SPI.end();`. On wake from hibernate, the previous frame is written back to controller RAM (`0x26`, `writeImageToPrevious`) for clean partial updates.
- **Error overlays:** Shown as a centered dark pill (`184–336 px`) over the cached schedule (or blank paper if none). Duplicate timer-wake redraws are suppressed via `RTC_DATA_ATTR uint32_t lastErrorSig`. Default retry is `FAIL_SLEEP_SEC = 300 s` (clamped `15–28800 s`), except `AuthFailed` (`28800 s`).

| Condition | Pill Title | Detail Text |
| --- | --- | --- |
| Wi-Fi unreachable | `WIFI OFFLINE` | `Press RST to retry. Hold BOOT 5s for Wi-Fi setup.` |
| Missing MSSV / pass | `SETUP REQUIRED` | `Open ESP web UI to enter TDTU ID` (or `Open http://<ip>/ to sign in`) |
| Rejected login / 401 | `LOGIN FAILED` | `Update TDTU ID/pass in web UI` (or API/paused detail; retry `28800s`) |
| Non-HTTPS base URL | `HTTPS REQUIRED` | `API URL must use verified HTTPS` |
| NTP failure | `TIME SYNC FAILED` | `NTP clock sync needed for HTTPS` |
| Request timeout (`-11`) | `API TIMEOUT` | `TDTU API did not reply in time` |
| Connect failure (`-1`) | `API UNREACHABLE` | `Check Wi-Fi or TDTU API status` |
| Other transport error | `CONNECTION ERROR` | `HTTP error %d` |
| HTTP `4xx` / `5xx` | `API HTTP ERROR` / `API SERVER ERROR` | `HTTP status %d` (or API detail) |
| Payload `> 512 KB` | `RESPONSE TOO LARGE` | `TDTU API payload exceeded cap` (or `Response exceeded 512 KB`) |
| Unexpected API / OOM | `API ERROR` | `Unexpected TDTU API response` (or detail; `-102` = OOM) |
| Unsupported JSON | `INVALID SCHEDULE` | `API returned unsupported JSON` (or detail) |
| NVS clear failure | `DISPLAY STORAGE ERROR` | `Could not clear the saved display state` |

## Configuration Reference

All 32 `#define` macros in [`src/config.example.h`](src/config.example.h). **14 macros** have `#ifndef` fallbacks in `app.h` or `tdtu_api_client.h`; the other **18 macros are mandatory** and must stay defined in your `config.h`.

| Macro | Default | `#ifndef` Fallback | Purpose |
| --- | --- | --- | --- |
| `FW_VERSION` | `"2.1.0"` | Mandatory | Firmware version string (serial log + NVS `fwVer`) |
| `WIFI_SSID` | `"YOUR_WIFI_SSID"` | Mandatory | Initial Wi-Fi SSID (placeholder ignored) |
| `WIFI_PASS` | `"YOUR_WIFI_PASSWORD"` | Mandatory | Initial Wi-Fi password (placeholder ignored) |
| `WIFI_TIMEOUT_MS` | `12000` | Mandatory | Wi-Fi association timeout (ms) |
| `SETUP_AP_SSID` | `"TDTU-EInk-Setup"` | Yes (`app.h`) | Captive portal SoftAP SSID |
| `SETUP_AP_TIMEOUT_MS` | `300000` | Yes (`app.h`) | Setup AP inactivity timeout (ms) |
| `BOOT_BUTTON_PIN` | `0` | Yes (`app.h`) | Onboard `BOOT` button GPIO |
| `RGB_LED_PIN` | `48` | Yes (`app.h`) | Onboard WS2812 RGB LED GPIO (`38` on some v1.1 boards) |
| `TDTU_STUDENT_ID` | `""` | Yes (`app.h`) | Optional initial MSSV |
| `TDTU_PASSWORD` | `""` | Yes (`app.h`) | Optional initial TDTU password |
| `TDTU_API_BASE_URL` | `"https://mobile-api.tdtu.edu.vn/TDT/"` | Yes (`tdtu_api_client.h`) | TDTU Mobile API base URL (must be HTTPS) |
| `TDTU_API_ROOT_CA` | `nullptr` | Yes (`tdtu_api_client.h`) | Optional custom PEM root CA override |
| `API_TLS_INSECURE` | `0` | Yes (`tdtu_api_client.h`) | `0` = verify TLS; `1` = disable (**never use normally**) |
| `API_SYNC_INTERVAL_MIN` | `180` | Yes (`app.h`) | Default Auto API sync interval (minutes) |
| `API_WEEKS_TO_COLLECT` | `4` | Yes (`app.h`) | Upcoming weeks fetched from API (`1–12`) |
| `API_TIMEOUT_MS` | `15000` | Yes (`tdtu_api_client.h`) | HTTPS connect/read timeout (ms) |
| `IGNORE_ABSENT_DEFAULT` | `1` | Yes (`app.h`) | `1` = hide `GV bao vang` classes by default |
| `HIDE_CODES_DEFAULT` | `"000000"` | Yes (`app.h`) | Comma-separated course codes to hide |
| `FAIL_SLEEP_SEC` | `300` | Mandatory | Default retry delay after fetch error (s) |
| `DEFAULT_SLEEP_SEC` | `1800` | Mandatory | Default sleep / redraw interval (s) |
| `MIN_SLEEP_SEC` | `60` | Mandatory | Lower bound on sleep / wake delay (s) |
| `MAX_SLEEP_SEC` | `28800` | Mandatory | Upper bound on sleep / wake delay (s) |
| `EPD_WIDTH` | `400` | Mandatory | Panel width (px) |
| `EPD_HEIGHT` | `300` | Mandatory | Panel height (px) |
| `EPD_BUF_SIZE` | `((EPD_WIDTH * EPD_HEIGHT) / 8)` | Mandatory | 1-bit framebuffer size (`15,000` B) |
| `EPD_PIN_SCK` | `12` | Mandatory | SPI clock GPIO |
| `EPD_PIN_MOSI` | `11` | Mandatory | SPI MOSI GPIO |
| `EPD_PIN_CS` | `10` | Mandatory | SPI chip select GPIO |
| `EPD_PIN_DC` | `9` | Mandatory | Data/Command GPIO |
| `EPD_PIN_RST` | `8` | Mandatory | Panel reset GPIO |
| `EPD_PIN_BUSY` | `7` | Mandatory | Panel busy input GPIO |
| `EPD_DRIVER_CLASS` | `GxEPD2_420_GDEY042T81` | Mandatory | GxEPD2 panel driver class |

## Troubleshooting

- **Blank or garbled screen:** Confirm `EPD_DRIVER_CLASS` matches your panel revision (`GxEPD2_420_GDEY042T81` for Waveshare Rev2.2 / `GDEY042T81` / WeAct SSD1683, or `GxEPD2_420` for Rev2.1 UC8176 / IL0398). Double-check every SPI pin label (not wire color) and verify `VCC` is connected to **`3.3V`**.
- **Upload / COM port fails:** Use a **USB-C data cable** plugged into the **UART / COM** port (not OTG). If flashing hangs at `Connecting...`, hold **`BOOT`**, tap **`RST`**, then release **`BOOT`**.
- **Won't join Wi-Fi:** ESP32-S3 supports **2.4 GHz Wi-Fi only** (5 GHz networks will not connect). Check for special characters or passwords over 64 bytes, and verify the network isn't timing out past `WIFI_TIMEOUT_MS` (`12000 ms`).
- **RGB LED never lights:** Some ESP32-S3-DevKitC-1 v1.1 boards wire the WS2812 LED to `GPIO 38` instead of `GPIO 48`. Change `RGB_LED_PIN` to `38` in `config.h` and reflash.
- **`TIME SYNC FAILED` or TLS errors:** HTTPS requires valid NTP time (`UTC+7`) from `time.nist.gov`, `pool.ntp.org`, or `time.google.com`. Make sure your router/firewall allows outbound UDP `123` and there is no captive portal intercepting traffic. If a corporate/campus proxy inspects HTTPS, set `TDTU_API_ROOT_CA` in `config.h` instead of disabling TLS.
- **`LOGIN FAILED` / anti-lockout fuse paused:** Automatic login stops after the API rejects your credentials (`login: false` or HTTP `401` on login). Open the web UI, re-enter your MSSV and password (or click **Refresh now** once if the account is valid again) to clear the fuse.
- **`WIFI OFFLINE`:** Press **`RST`** to retry connecting, or hold **`BOOT` for 5 seconds** (until the LED turns solid red) to launch `TDTU-EInk-Setup` and update Wi-Fi credentials.

## Native Host Tests

Run the 16 native host unit tests (`firmware/tests/native.cpp`) on Linux/WSL/macOS with `libcjson` installed:

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

## License and Third-Party Notices

- **First-party source code:** All original firmware source code in `firmware/` is licensed under the repository's [MIT License](../LICENSE) (`Copyright (c) 2026 akira`).
- **Compiled binaries:** Compiled firmware images link against **GxEPD2** (GNU GPL v3), so any distributed compiled binary is governed by **GPL-3.0** (the MIT-licensed first-party source code is GPL-3.0-compatible).
- **Removed companion server:** If upgrading from an older version, note that the former Docker companion server (`eink/`, its Chromium seccomp profile, and bundled OFL web fonts) has been removed; the firmware now communicates directly with the TDTU Student Mobile API.

| Component | `platformio.ini` spec | Author / Source | License |
| --- | --- | --- | --- |
| `GxEPD2` | `zinggjm/GxEPD2@^1.6.2` | Jean-Marc Zingg | GNU GPL v3 |
| `Adafruit GFX Library` | `adafruit/Adafruit GFX Library@^1.11.11` | Adafruit | BSD 3-Clause |
| `Adafruit BusIO` | transitive via Adafruit GFX | Adafruit | MIT |
| `U8g2_for_Adafruit_GFX` | `olikraus/U8g2_for_Adafruit_GFX@^1.8.0` | olikraus | BSD 2-Clause (plus bundled U8g2 font notices) |
| `cJSON` | ESP-IDF / host `-lcjson` | Dave Gamble | MIT |
| `Arduino-ESP32` / `ESP-IDF` | `espressif32` / `framework = arduino` | Espressif Systems | LGPL-2.1 / Apache-2.0 |
