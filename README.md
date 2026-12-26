# TDTU E-Ink Firmware (ESP32-C3 SuperMini)

**English** · [Tiếng Việt](README.vn.md)

**Branches:** [`main`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/main) (browser extension) · [`esp32_api_integration`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/esp32_api_integration) (ESP32-S3) · **`esp32c3_supermini`** (ESP32-C3 SuperMini, this branch)

Standalone ESP32-C3 SuperMini firmware (`v2.1.0`) for a 4.2" 400×300 monochrome E-Ink desk display. It fetches your TDTU classes and exam schedule directly from `https://mobile-api.tdtu.edu.vn/TDT/` over verified HTTPS, tuned for 400 KB SRAM (no PSRAM).

<p align="center">
  <img src="docs/agenda-preview.png" alt="400x300 monochrome E-Ink Agenda view showing TDTU classes and exam summary" width="400">
</p>

## Parts List

| Part | Specification |
| --- | --- |
| Microcontroller | **ESP32-C3 SuperMini** (4 MB flash, 400 KB SRAM, no PSRAM). **Tip:** buy one with pre-soldered header pins so Dupont wires plug straight in — no breadboard needed. |
| E-Ink Display | **4.2" 400×300 SPI monochrome module** (`GxEPD2_420_GDEY042T81` default for SSD1683 / Rev2.2 / `GDEY042T81`, or `GxEPD2_420` for older Rev2.1) |
| Wiring | 8× female-to-female Dupont jumper wires |
| Cable | USB-C data cable (charge-only cables cannot flash or show serial logs) |

## Wiring

Default pins from [`firmware/src/config.example.h`](firmware/src/config.example.h):

| E-Ink Pin | ESP32-C3 SuperMini Pin | Purpose |
| --- | --- | --- |
| `VCC` | `3V3` | Panel power (**3.3V only**) |
| `GND` | `GND` | Common ground |
| `SCL` / `CLK` | `GPIO 4` | SPI clock (`EPD_PIN_SCK`) |
| `SDA` / `DIN` | `GPIO 6` | SPI data (`EPD_PIN_MOSI`) |
| `CS` | `GPIO 7` | Chip select (`EPD_PIN_CS`) |
| `D/C` | `GPIO 5` | Data / Command (`EPD_PIN_DC`) |
| `RES` / `RST` | `GPIO 10` | Display reset (`EPD_PIN_RST`) |
| `BUSY` | `GPIO 3` | Busy status input (`EPD_PIN_BUSY`) |

Onboard peripherals used by the firmware: **`BOOT` button** (`GPIO 9`) and **blue status LED** (`GPIO 8`, active-low).

> **3.3V warning:** Never connect the E-Ink panel's `VCC` to `5V`—always power it from the board's `3V3` pin. Follow the printed silkscreen labels rather than wire colors.
>
> **Strapping pins warning:** Do **not** wire E-Ink display pins to ESP32-C3 strapping pins **`GPIO 2`**, **`GPIO 8`**, or **`GPIO 9`**—doing so can prevent booting, break flashing, or conflict with the onboard LED and `BOOT` button.

## Build & Flash

### PlatformIO (Recommended)

1. Copy [`firmware/src/config.example.h`](firmware/src/config.example.h) to `firmware/src/config.h` (gitignored) and verify `EPD_DRIVER_CLASS`, SPI pins, and `WIFI_TX_POWER_DBM`.
2. Build, upload, and monitor using [`firmware/platformio.ini`](firmware/platformio.ini) (`[env:esp32-c3-supermini]`):

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Arduino IDE

1. Install the **ESP32** board package (Espressif Systems) and these libraries: `GxEPD2`, `Adafruit GFX Library`, and `U8g2_for_Adafruit_GFX`.
2. Copy [`firmware/src/config.example.h`](firmware/src/config.example.h) to `firmware/tdtu_eink/config.h` (gitignored) and open `firmware/tdtu_eink/tdtu_eink.ino`.
3. Under **Tools**, select:
   - **Board:** `Nologo ESP32C3 Super Mini`
   - **USB CDC On Boot:** `Enabled`
   - **Flash Mode:** `DIO`
   - **Partition Scheme:** `No OTA (2MB APP/2MB SPIFFS)`
4. Click **Upload**.

> **Bootloader entry:** If the USB serial port does not respond or uploads stall at `Connecting...`, hold **`BOOT`**, tap **`RST`**, then release **`BOOT`** to enter download mode.

## First-Run Setup

1. **Setup AP:** On first boot (or after holding `BOOT` for 5 seconds), join the WPA2 hotspot **`TDTU-EInk-Setup`** using the 8-character password displayed on the E-Ink screen. Open **`http://192.168.1.1/`**, sign in with username `admin` and that same password, enter your 2.4 GHz Wi-Fi and TDTU Student ID/password, and click **Save** (times out after 5 minutes).
2. **LAN Web UI:** After connecting to Wi-Fi, open the serial monitor (`115200` baud) on a non-timer boot to read the URL and generated Digest Auth password (`[web] http://<ip>/ login=admin password=<32-hex-chars>`). Changes saved there persist on the device, and passwords are never echoed back or logged.

## Controls & Menu

### `BOOT` Button (`GPIO 9`)

| Context | Gesture | Duration | Action |
| --- | --- | --- | --- |
| Outside menu | Tap | `< 800 ms` | Toggle **Agenda** / **Weekly** view |
| Outside menu | Hold | `~1 s` (`0.8–5 s`) | Blue LED lights; release opens **Settings Menu** |
| Outside menu / menu | Long hold | `≥ 5 s` | Start **`TDTU-EInk-Setup`** Wi-Fi hotspot |
| Inside menu | Tap | `< 700 ms` | Move to next item (brief LED flash) |
| Inside menu | Hold | `~1 s` (`0.7–5 s`) | Activate or cycle selected item |
| Inside menu | Idle | `30 s` | Auto-save changes and exit |

### Onboard Blue LED (`GPIO 8`, active-low)

- **Off:** Idle or deep sleep
- **Solid:** Active redraw/wipe, forced TDTU API sync, `BOOT` held past the select/menu threshold, or Setup AP active
- **Brief flash:** Acknowledges a `BOOT` tap inside the Settings Menu
- **3 blinks:** Sync or fetch error

### Settings Menu

`Display view` · `Calendar week` · `Sync interval` · `Switch refresh` · `Clock format` · `Theme` (`Light` / `Dark`) · `Orientation` (`0°` / `180°`) · `Deep sleep` (default `Off`) · `Refresh schedule` · `Clean screen` · `Setup Wi-Fi AP` · `Save & Exit`

## Troubleshooting

- **Blank or garbled screen:** Check `EPD_DRIVER_CLASS` (`GxEPD2_420_GDEY042T81` for Rev2.2 / `GDEY042T81` / SSD1683, `GxEPD2_420` for Rev2.1), verify SPI pin labels (not wire colors), and confirm `VCC` is on `3V3`.
- **No serial output / COM port missing:** Enable **USB CDC On Boot** (`Enabled` in Arduino IDE; `-DARDUINO_USB_CDC_ON_BOOT=1` in PlatformIO) and use a USB-C data cable. If flashing fails, hold `BOOT`, tap `RST`, then release `BOOT`.
- **Wi-Fi connect issues on clones:** Many ESP32-C3 SuperMini clones struggle at full TX power due to their compact ceramic antenna. The default `WIFI_TX_POWER_DBM 8` (~8.5 dBm) improves stability; set it to `0` in `config.h` for full power if your router is far away.
- **Won't connect to Wi-Fi:** ESP32-C3 supports **2.4 GHz Wi-Fi only** (5 GHz networks are unsupported). Hold `BOOT` for 5 seconds to reopen `TDTU-EInk-Setup` and re-enter credentials.
- **Login paused / `LOGIN FAILED`:** An anti-lockout fuse pauses automatic logins after rejected credentials (`401` / `login: false`). Re-enter your MSSV and password in the Web UI (or trigger **Refresh now**) to resume.

## Tests & License

Run the host C++17 native unit tests (`libcjson` required):

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

First-party firmware source is licensed under [MIT](LICENSE). Compiled binaries link against `GxEPD2` (**GPL-3.0**).
