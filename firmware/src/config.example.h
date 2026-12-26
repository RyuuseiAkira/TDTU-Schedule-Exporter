// firmware/src/config.example.h — copy to firmware/src/config.h (gitignored) and fill your Wi-Fi, TDTU credentials, and SPI pins.
#pragma once

// Firmware version string shown in serial logs
#define FW_VERSION "2.1.0"

// Wi-Fi credentials (initial defaults; editable anytime via Setup AP http://192.168.1.1 or LAN web UI)
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASS "YOUR_WIFI_PASSWORD"
#define WIFI_TIMEOUT_MS 12000

// Built-in Setup AP + Captive Portal (join this Wi-Fi and open http://192.168.1.1)
#define SETUP_AP_SSID "TDTU-EInk-Setup"
#define SETUP_AP_TIMEOUT_MS 300000
#define BOOT_BUTTON_PIN 9
// Onboard active-low blue status LED on ESP32-C3 SuperMini (GPIO8 is a strapping pin)
#define STATUS_LED_PIN 8
#define STATUS_LED_ACTIVE_LOW 1
// Wi-Fi TX power cap in dBm (8 = WIFI_POWER_8_5dBm for C3 SuperMini antenna clones; 0 = default max)
#define WIFI_TX_POWER_DBM 8

// Optional initial TDTU Student Portal credentials (leave as defaults and enter via the ESP32 web UI instead if preferred)
#define TDTU_STUDENT_ID ""
#define TDTU_PASSWORD ""

// Direct TDTU Student Mobile API settings (no Docker server required)
#define TDTU_API_BASE_URL "https://mobile-api.tdtu.edu.vn/TDT/"

// Optional PEM Root CA override (nullptr uses the ESP32 built-in CA bundle on Arduino Core >= 3.1,
// or the embedded DigiCert Global Root G2 certificate on older cores such as PlatformIO espressif32 6.x).
#define TDTU_API_ROOT_CA nullptr

// Explicit opt-in to disable TLS verification (0 = verify certificate, NEVER set 1 in normal use).
#define API_TLS_INSECURE 0

// API sync cadence & schedule filters
#define API_SYNC_INTERVAL_MIN 180   // Default Auto sync interval (minutes)
#define API_WEEKS_TO_COLLECT 4      // Upcoming weeks fetched from TDTU API (1..12)
#define API_TIMEOUT_MS 15000        // HTTPS request timeout (ms)
#define API_MAX_RESPONSE_BYTES (128 * 1024) // Bounded response buffer for 400 KB SRAM (no PSRAM)
#define TDTU_CLIENT_DEVICE_NAME "TDTU E-Ink ESP32-C3"
#define IGNORE_ABSENT_DEFAULT 1     // 1 = hide classes marked GV bao vang
#define HIDE_CODES_DEFAULT "000000" // Comma-separated course codes to hide

// Display redraw / deep-sleep timing bounds (seconds)
#define FAIL_SLEEP_SEC 300
#define DEFAULT_SLEEP_SEC 1800
#define MIN_SLEEP_SEC 60
#define MAX_SLEEP_SEC 28800

// 4.2" E-Ink panel geometry (400x300 monochrome = 15,000 bytes)
#define EPD_WIDTH 400
#define EPD_HEIGHT 300
#define EPD_BUF_SIZE ((EPD_WIDTH * EPD_HEIGHT) / 8)

// SPI pins for ESP32-C3 SuperMini -> Waveshare / Good Display 4.2" E-Paper module (non-strapping pins)
// Avoid strapping pins GPIO2, GPIO8 (onboard LED), and GPIO9 (BOOT button) for display wiring.
#define EPD_PIN_SCK  4
#define EPD_PIN_MOSI 6
#define EPD_PIN_CS   7
#define EPD_PIN_DC   5
#define EPD_PIN_RST  10
#define EPD_PIN_BUSY 3

// Panel driver class:
// - Waveshare 4.2" Rev2.2 / Good Display GDEY042T81 (SSD1683): GxEPD2_420_GDEY042T81
// - Older Waveshare 4.2" Rev2.1 (UC8176 / IL0398):             GxEPD2_420
#define EPD_DRIVER_CLASS GxEPD2_420_GDEY042T81
