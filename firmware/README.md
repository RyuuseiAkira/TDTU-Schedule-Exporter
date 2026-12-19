# TDTU E-Ink Firmware (Standalone ESP32-S3)

Standalone ESP32-S3 firmware for a 4.2" 400 × 300 monochrome E-Ink display that pulls classes and exams directly over HTTPS from the TDTU Student Mobile API (`https://mobile-api.tdtu.edu.vn/TDT/`) — no Docker container or companion server required.

## Hardware

- ESP32-S3 N16R8 (16 MB Quad SPI flash, 8 MB Octal SPI PSRAM)
- Waveshare 4.2" Rev2.2 / Good Display `GDEY042T81` (`GxEPD2_420_GDEY042T81`) or Rev2.1 (`GxEPD2_420`)
- Default SPI pins are in `src/config.example.h` (`SCK=12`, `MOSI=11`, `CS=10`, `DC=9`, `RST=8`, `BUSY=7`)

## Setup & Flash

1. **PlatformIO:** Copy `firmware/src/config.example.h` to `firmware/src/config.h` and set your SPI pins, optional Wi-Fi defaults, and optional initial TDTU credentials. Build and upload with `pio run -d firmware -t upload`.
2. **Arduino IDE:** Open `firmware/tdtu_eink/tdtu_eink.ino`, copy `firmware/src/config.example.h` into `firmware/tdtu_eink/config.h`, and select **QIO flash**, **16 MB flash**, **OPI PSRAM**, and a **16 MB partition scheme** (with SPIFFS/LittleFS partition).

## First-Run Configuration

- If Wi-Fi isn't configured (or when holding **`BOOT` for 5s** until the LED turns **red**), the board starts the `TDTU-EInk-Setup` hotspot. Join it, open `http://192.168.1.1/`, and sign in as `admin` with the password shown on the E-Ink screen.
- On your LAN, open the address printed as `[web] http://...` in the 115200 baud serial console and sign in as `admin` with the printed password.
- Enter your **TDTU Student ID (MSSV)** and **Password** in the web UI. Passwords are stored in ESP32 NVS on the device and are never echoed back or logged to Serial.
- TLS certificate verification is **on by default**: Arduino Core ≥ 3.1 uses the built-in Mozilla CA bundle, and older cores (e.g., PlatformIO `espressif32` 6.x) verify against the embedded **DigiCert Global Root G2** certificate. Set `TDTU_API_ROOT_CA` in `config.h` to override.
- **Anti-lockout fuse:** If the TDTU API rejects your credentials (`login: false` or HTTP `401` on login), automatic login pauses immediately so your account cannot be locked out. Re-enter your credentials (or click **Refresh now** once) to resume.

## Controls & Behavior

- **Tap `BOOT`:** Switch instantly between **Agenda** and **Weekly calendar** from the cached schedule (no HTTP request needed).
- **Hold `BOOT` (~1s, blue LED):** Open the on-device **Settings Menu** (`Display view`, `Calendar week`, `Sync interval`, `Switch refresh`, `Clock format`, `Theme`, `Orientation`, `Deep sleep`, `Refresh schedule`, `Clean screen`, `Setup Wi-Fi AP`, `Save & Exit`).
- **Hold `BOOT` (~5s, red LED):** Start the Wi-Fi Setup AP.
- **Smart wake & caching:** The schedule is cached on `LittleFS` (`/schedule.json`). API sync runs every `API_SYNC_INTERVAL_MIN` minutes (default `180`, configurable `15–720`). Between syncs, the ESP32 redraws from cache at class/exam/session/midnight boundaries — skipping Wi-Fi entirely on deep-sleep wakeups when the cache is fresh, and skipping the E-Ink refresh when the rendered frame matches flash.
- **Error overlays:** Three red blinks and a centered pill overlay indicate Wi-Fi, NTP, TLS, login, or API errors while keeping the cached schedule underneath.

## Native Host Tests

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

## License & Third-Party Notices

- **First-party source code:** All original firmware source code in `firmware/` is licensed under the repository's [MIT License](../LICENSE) (`Copyright (c) 2026 akira`).
- **Compiled binaries:** Compiled firmware images link against **GxEPD2** (GNU GPL v3), so any distributed compiled binary is governed by **GPL-3.0** (the MIT-licensed first-party source code is GPL-3.0-compatible).
- **Removed companion server:** The former Docker companion server (`eink/`, its Chromium seccomp profile, and bundled OFL web fonts) has been removed; the firmware now communicates directly with the TDTU Student Mobile API.

| Component | Author / Source | License |
| --- | --- | --- |
| `GxEPD2` | Jean-Marc Zingg (`zinggjm/GxEPD2`) | GNU GPL v3 |
| `Adafruit GFX Library` | Adafruit (`adafruit/Adafruit GFX Library`) | BSD 3-Clause |
| `Adafruit BusIO` | Adafruit (transitive via Adafruit GFX) | MIT |
| `U8g2_for_Adafruit_GFX` | olikraus (`olikraus/U8g2_for_Adafruit_GFX`) | BSD 2-Clause (plus bundled U8g2 font notices) |
| `cJSON` | Dave Gamble (via ESP-IDF / host tests) | MIT |
| `Arduino-ESP32` / `ESP-IDF` | Espressif Systems | LGPL-2.1 / Apache-2.0 |

