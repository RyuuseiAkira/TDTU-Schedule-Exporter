# TDTU E-Ink Display (ESP32-S3)

**English** · [Tiếng Việt](README.vn.md)

**Branches:** [`main`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/main) (browser extension) · **`esp32_api_integration`** (ESP32-S3, this branch) · [`esp32c3_supermini`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/esp32c3_supermini) (budget ESP32-C3 SuperMini)

Standalone ESP32-S3 firmware (`v2.1.0`) for a 4.2" 400×300 monochrome E-Ink desk display. It fetches your TDTU classes and exam schedule directly from `https://mobile-api.tdtu.edu.vn/TDT/` over verified HTTPS.

<p align="center">
  <img src="docs/agenda-preview.png" alt="400x300 monochrome ESP32-S3 E-Ink Agenda view showing TDTU classes and exam summary" width="400">
</p>

## Parts List

| Part | Specification |
| --- | --- |
| Microcontroller | **ESP32-S3 N16R8** (`esp32-s3-devkitc-1`, 16 MB QIO flash, 8 MB OPI PSRAM) |
| E-Ink Display | **4.2" 400×300 SPI monochrome module** (`GxEPD2_420_GDEY042T81` default for SSD1683 / Rev2.2 / `GDEY042T81`, or `GxEPD2_420` for older Rev2.1) |
| Wiring | 8× female-to-female Dupont jumper wires |
| Cable | USB-C data cable (charge-only cables cannot flash or show serial logs) |

## Wiring

Default pins from [`firmware/src/config.example.h`](firmware/src/config.example.h):

| E-Ink Pin | ESP32-S3 Pin | Purpose |
| --- | --- | --- |
| `VCC` | `3.3V` | Panel power (**3.3V only**) |
| `GND` | `GND` | Common ground |
| `SCL` / `CLK` | `GPIO 12` | SPI clock (`EPD_PIN_SCK`) |
| `SDA` / `DIN` | `GPIO 11` | SPI data (`EPD_PIN_MOSI`) |
| `CS` | `GPIO 10` | Chip select (`EPD_PIN_CS`) |
| `D/C` | `GPIO 9` | Data / Command (`EPD_PIN_DC`) |
| `RES` / `RST` | `GPIO 8` | Display reset (`EPD_PIN_RST`) |
| `BUSY` | `GPIO 7` | Busy status input (`EPD_PIN_BUSY`) |

Onboard peripherals used by the firmware: **`BOOT` button** (`GPIO 0`) and **WS2812 RGB LED** (`RGB_LED_PIN = 48`, or `38` on some v1.1 boards).

> **3.3V warning:** Never connect the E-Ink panel's `VCC` to `5V`—always power it from the board's `3.3V` pin. Follow the printed silkscreen labels rather than wire colors.

## Build & Flash

### PlatformIO (Recommended)

1. Copy [`firmware/src/config.example.h`](firmware/src/config.example.h) to `firmware/src/config.h` (gitignored) and verify `EPD_DRIVER_CLASS`, SPI pins, and `RGB_LED_PIN`.
2. Build, upload, and monitor using [`firmware/platformio.ini`](firmware/platformio.ini) (`[env:esp32-s3]`):

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Arduino IDE

1. Install the **ESP32** board package (Espressif Systems) and these libraries: `GxEPD2`, `Adafruit GFX Library`, and `U8g2_for_Adafruit_GFX`.
2. Copy [`firmware/src/config.example.h`](firmware/src/config.example.h) to `firmware/tdtu_eink/config.h` (gitignored) and open `firmware/tdtu_eink/tdtu_eink.ino`.
3. Under **Tools**, select: **Flash Size:** `16MB`, **Flash Mode:** `QIO 80MHz`, **PSRAM:** `OPI PSRAM`, **Partition Scheme:** a **16MB** scheme with SPIFFS/LittleFS, and **Upload**.

> **USB-C port note:** Most ESP32-S3-DevKitC-1 boards have two USB-C ports. Use the **UART / COM** port for flashing and `115200` baud serial logs.

## First-Run Setup

1. **Setup AP:** On first boot (or after holding `BOOT` for 5 seconds), join the WPA2 hotspot **`TDTU-EInk-Setup`** using the 8-character password displayed on the E-Ink screen. Open **`http://192.168.1.1/`**, sign in with username `admin` and that same password, enter your 2.4 GHz Wi-Fi and TDTU Student ID/password, and click **Save** (times out after 5 minutes).
2. **LAN Web UI:** After connecting to Wi-Fi, open the serial monitor (`115200` baud) on a non-timer boot to read the URL and generated Digest Auth password (`[web] http://<ip>/ login=admin password=<32-hex-chars>`). Changes saved there persist on the device, and passwords are never echoed back or logged.

## Controls & Menu

### `BOOT` Button (`GPIO 0`)

| Context | Gesture | Duration | Action |
| --- | --- | --- | --- |
| Outside menu | Tap | `< 800 ms` | Toggle **Agenda** / **Weekly** view |
| Outside menu | Hold | `~1 s` (`0.8–5 s`) | Blue LED lights; release opens **Settings Menu** |
| Outside menu / menu | Long hold | `≥ 5 s` | Start **`TDTU-EInk-Setup`** Wi-Fi hotspot |
| Inside menu | Tap | `< 700 ms` | Move to next item |
| Inside menu | Hold | `~1 s` (`0.7–5 s`) | Activate or cycle selected item |
| Inside menu | Idle | `30 s` | Auto-save changes and exit |

### RGB LED (`GPIO 48` / `38`)

- **Off:** Idle or deep sleep
- **Amber / Yellow:** Refreshing or wiping the E-Ink screen
- **Green:** Forced TDTU API sync (brief flash acknowledges menu tap)
- **Blue:** `BOOT` held past the select/menu threshold
- **Red (solid / 3 blinks):** Setup AP active (solid) or sync/fetch error (3 blinks)

### Settings Menu

`Display view` · `Calendar week` · `Sync interval` · `Switch refresh` · `Clock format` · `Theme` (`Light` / `Dark`) · `Orientation` (`0°` / `180°`) · `Deep sleep` (default `Off`) · `Refresh schedule` · `Clean screen` · `Setup Wi-Fi AP` · `Save & Exit`

## Troubleshooting

- **Blank or garbled screen:** Check `EPD_DRIVER_CLASS` (`GxEPD2_420_GDEY042T81` for Rev2.2 / `GDEY042T81` / SSD1683, `GxEPD2_420` for Rev2.1), verify SPI pin labels (not wire colors), and confirm `VCC` is on `3.3V`.
- **Upload or COM port fails:** Plug your USB-C data cable into the **UART / COM** port (not OTG). If stuck at `Connecting...`, hold `BOOT`, tap `RST`, then release `BOOT`.
- **Won't connect to Wi-Fi:** ESP32-S3 supports **2.4 GHz Wi-Fi only** (5 GHz networks are unsupported). Hold `BOOT` for 5 seconds to reopen `TDTU-EInk-Setup` and re-enter credentials.
- **RGB LED stays off:** Some v1.1 boards wire the WS2812 LED to `GPIO 38`. Change `RGB_LED_PIN` from `48` to `38` in `config.h` and reflash.
- **Login paused / `LOGIN FAILED`:** An anti-lockout fuse pauses automatic logins after rejected credentials (`401` / `login: false`). Re-enter your MSSV and password in the Web UI (or trigger **Refresh now**) to resume.

## Tests & License

Run the host C++17 native unit tests (`libcjson` required):

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

First-party firmware source is licensed under [MIT](LICENSE). Compiled binaries link against `GxEPD2` (**GPL-3.0**).
