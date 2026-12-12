// firmware/src/config.example.h — copy to firmware/src/config.h (gitignored) and fill your Wi-Fi, server, and SPI pins.
#pragma once

// Firmware version string matched against X-Firmware-Version header for pull OTA.
#define FW_VERSION "1.0.0"

// Wi-Fi credentials (used as initial defaults; editable anytime via the http://192.168.1.1 Setup AP)
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASS "YOUR_WIFI_PASSWORD"
#define WIFI_TIMEOUT_MS 12000

// Built-in Setup AP + Captive Portal (connect to this Wi-Fi and open http://192.168.1.1)
#define SETUP_AP_SSID "TDTU-EInk-Setup"
#define SETUP_AP_TIMEOUT_MS 300000
#define BOOT_BUTTON_PIN 0
// Onboard WS2812 RGB LED: 48 on most ESP32-S3-N16R8, 38 on some v1.1 boards
#define RGB_LED_PIN 48

// Public HTTPS URL of the reverse proxy, without a trailing slash.
#define SERVER_BASE_URL "https://eink.yourdomain.com"

// TLS settings (used automatically when SERVER_BASE_URL starts with "https://"):
// Paste your PEM-encoded Root CA (e.g. ISRG Root X1 for Let's Encrypt / Caddy) using a raw string literal:
//   #define SERVER_ROOT_CA R"EOF(
//   -----BEGIN CERTIFICATE-----
//   ...
//   -----END CERTIFICATE-----
//   )EOF"
#define SERVER_ROOT_CA nullptr

// Explicit opt-in for self-signed HTTPS certificates without SERVER_ROOT_CA (1 = skip verification, 0 = require SERVER_ROOT_CA).
// When SERVER_BASE_URL is "https://", connections are refused if SERVER_ROOT_CA is nullptr and SERVER_TLS_INSECURE is 0.
// A device token and pull OTA require HTTPS with SERVER_ROOT_CA.
#define SERVER_TLS_INSECURE 0

// Must match DEVICE_TOKEN in eink/.env.
#define DEVICE_TOKEN ""

// HTTP timeouts & fallback deep-sleep bounds (seconds)
#define HTTP_TIMEOUT_MS 10000
#define FAIL_SLEEP_SEC 300
#define DEFAULT_SLEEP_SEC 1800
#define MIN_SLEEP_SEC 60
#define MAX_SLEEP_SEC 28800

// 4.2" E-Ink panel geometry (400x300 monochrome = 15,000 bytes)
#define EPD_WIDTH 400
#define EPD_HEIGHT 300
#define EPD_BUF_SIZE ((EPD_WIDTH * EPD_HEIGHT) / 8)

// SPI pins for ESP32-S3 -> Waveshare / Good Display 4.2" E-Paper module (adjust to match your wiring)
// FILL: verify against your ESP32-S3 board pinout before flashing
#define EPD_PIN_SCK  12
#define EPD_PIN_MOSI 11
#define EPD_PIN_CS   10
#define EPD_PIN_DC   9
#define EPD_PIN_RST  8
#define EPD_PIN_BUSY 7

// Panel driver class:
// - Waveshare 4.2" Rev2.2 / Good Display GDEY042T81 (SSD1683): GxEPD2_420_GDEY042T81
// - Older Waveshare 4.2" Rev2.1 (UC8176 / IL0398):             GxEPD2_420
#define EPD_DRIVER_CLASS GxEPD2_420_GDEY042T81
