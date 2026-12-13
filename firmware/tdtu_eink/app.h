// firmware/tdtu_eink/app.h — C++ / Arduino ESP32-S3 / GxEPD2 4.2" 400x300 thin client (Setup AP 192.168.1.1, ETag 304, NVS, deep sleep, OTA).
#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <esp_random.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Update.h>
#include <Preferences.h>
#include <SPI.h>
#include <GxEPD2_BW.h>
#include <Fonts/FreeMonoBold9pt7b.h>
#include <memory>
#include <time.h>
#include "schedule_view.h"

#ifndef SERVER_ROOT_CA
#define SERVER_ROOT_CA nullptr
#endif
#ifndef SERVER_TLS_INSECURE
#define SERVER_TLS_INSECURE 0
#endif
#ifndef SETUP_AP_SSID
#define SETUP_AP_SSID "TDTU-EInk-Setup"
#endif
#ifndef SETUP_AP_TIMEOUT_MS
#define SETUP_AP_TIMEOUT_MS 300000
#endif
#ifndef BOOT_BUTTON_PIN
#define BOOT_BUTTON_PIN 0
#endif
#ifndef RGB_LED_PIN
#define RGB_LED_PIN 48
#endif

static GxEPD2_BW<EPD_DRIVER_CLASS, EPD_DRIVER_CLASS::HEIGHT> display(
  EPD_DRIVER_CLASS(EPD_PIN_CS, EPD_PIN_DC, EPD_PIN_RST, EPD_PIN_BUSY)
);

static uint8_t frameBuffer[EPD_BUF_SIZE];
static Preferences prefs;
static bool hasFullRefreshed = false;
static RTC_DATA_ATTR uint8_t panelView = 255;
static RTC_DATA_ATTR uint8_t panelWeek = 255;
static_assert(EPD_BUF_SIZE > ScheduleView::MaxPayload, "Schedule JSON must fit in the receive buffer");

static uint32_t clampSleepSec(long raw) {
  if (raw < MIN_SLEEP_SEC) return MIN_SLEEP_SEC;
  if (raw > MAX_SLEEP_SEC) return MAX_SLEEP_SEC;
  return static_cast<uint32_t>(raw);
}

static bool startsWithIgnoreCase(const String& str, const char* prefix) {
  size_t prefixLen = strlen(prefix);
  if (str.length() < prefixLen) return false;
  for (size_t i = 0; i < prefixLen; ++i) {
    char a = str[i];
    char b = prefix[i];
    if (a >= 'A' && a <= 'Z') a = static_cast<char>(a - 'A' + 'a');
    if (b >= 'A' && b <= 'Z') b = static_cast<char>(b - 'A' + 'a');
    if (a != b) return false;
  }
  return true;
}

static bool hasVerifiedServerTls(const String& url) {
  const char* rootCa = SERVER_ROOT_CA;
  return startsWithIgnoreCase(url, "https://") && rootCa != nullptr && rootCa[0] != '\0';
}

static void invalidatePanelSchedule() {
  panelView = 255;
  panelWeek = 255;
}

static void setRgbLed(uint8_t r, uint8_t g, uint8_t b) {
  neopixelWrite(RGB_LED_PIN, r, g, b);
}

#include "settings.h"
#include "settings_menu.h"

struct ScopedGreenLed {
  bool on;
  explicit ScopedGreenLed(bool enable) : on(enable) {
    if (on) setRgbLed(0, 24, 0);
  }
  ~ScopedGreenLed() {
    if (on) setRgbLed(0, 0, 0);
  }
};

static void enterDeepSleep(uint32_t seconds) {
  uint32_t bounded = clampSleepSec(seconds);
  Serial.printf("[sleep] entering deep sleep for %lu s\n", static_cast<unsigned long>(bounded));
  Serial.flush();
  setRgbLed(0, 0, 0);
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  esp_sleep_enable_timer_wakeup(static_cast<uint64_t>(bounded) * 1000000ULL);
  esp_deep_sleep_start();
}

static bool connectWifi() {
  if (cfgWifiSsid.length() == 0) return false;
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(cfgWifiSsid.c_str(), cfgWifiPass.c_str());
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED) {
    if (millis() - start >= WIFI_TIMEOUT_MS) {
      Serial.println("[wifi] connect timeout");
      return false;
    }
    delay(150);
  }
  Serial.printf("[wifi] connected ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  return true;
}

static String buildServerUrl(const char* path) {
  String base = cfgServerUrl;
  while (base.endsWith("/")) {
    base.remove(base.length() - 1);
  }
  return base + path;
}

struct HttpTransport {
  std::unique_ptr<WiFiClient> plainClient;
  std::unique_ptr<WiFiClientSecure> secureClient;
  HTTPClient http;
  bool active = false;

  HttpTransport() = default;
  HttpTransport(const HttpTransport&) = delete;
  HttpTransport& operator=(const HttpTransport&) = delete;

  ~HttpTransport() {
    end();
  }

  void end() {
    if (active) {
      http.end();
      active = false;
    }
    secureClient.reset();
    plainClient.reset();
  }

  bool begin(const String& url) {
    end();

    if (startsWithIgnoreCase(url, "https://")) {
      const char* rootCa = SERVER_ROOT_CA;
      const bool hasRootCa = (rootCa != nullptr && rootCa[0] != '\0');
      const bool allowInsecure = (SERVER_TLS_INSECURE) != 0;

      if (!hasRootCa && !allowInsecure) {
        Serial.println("[tls] refusing https:// connection: set SERVER_ROOT_CA or explicitly set SERVER_TLS_INSECURE=1");
        return false;
      }

      secureClient.reset(new WiFiClientSecure());
      if (!secureClient) {
        Serial.println("[tls] failed to allocate WiFiClientSecure");
        return false;
      }

      if (hasRootCa) {
        secureClient->setCACert(rootCa);
      } else {
        Serial.println("[tls] WARNING: SERVER_TLS_INSECURE=1; TLS certificate verification disabled");
        secureClient->setInsecure();
      }

      if (!http.begin(*secureClient, url)) {
        Serial.printf("[http] begin failed for %s\n", url.c_str());
        secureClient.reset();
        return false;
      }

      active = true;
      return true;
    }

    if (startsWithIgnoreCase(url, "http://")) {
      plainClient.reset(new WiFiClient());
      if (!plainClient) {
        Serial.println("[http] failed to allocate WiFiClient");
        return false;
      }

      if (!http.begin(*plainClient, url)) {
        Serial.printf("[http] begin failed for %s\n", url.c_str());
        plainClient.reset();
        return false;
      }

      active = true;
      return true;
    }

    Serial.printf("[http] unsupported URL scheme (expected http:// or https://): %s\n", url.c_str());
    return false;
  }
};

static bool readExactBytes(WiFiClient& stream, uint8_t* dst, size_t expectedLen, uint32_t timeoutMs) {
  size_t got = 0;
  uint32_t lastActivity = millis();
  while (got < expectedLen && (millis() - lastActivity) < timeoutMs) {
    int avail = stream.available();
    if (avail > 0) {
      size_t want = expectedLen - got;
      size_t toRead = static_cast<size_t>(avail) < want ? static_cast<size_t>(avail) : want;
      size_t n = stream.readBytes(dst + got, toRead);
      if (n > 0) {
        got += n;
        lastActivity = millis();
      }
    } else if (!stream.connected()) {
      break;
    } else {
      delay(5);
    }
  }
  return got == expectedLen;
}

static size_t readBoundedBytes(WiFiClient& stream, uint8_t* dst, size_t maxLen, uint32_t timeoutMs) {
  size_t got = 0;
  uint32_t lastActivity = millis();
  while ((millis() - lastActivity) < timeoutMs) {
    int avail = stream.available();
    if (avail > 0) {
      if (got >= maxLen) return 0;
      size_t want = maxLen - got;
      size_t toRead = static_cast<size_t>(avail) < want ? static_cast<size_t>(avail) : want;
      size_t n = stream.readBytes(dst + got, toRead);
      if (n > 0) {
        got += n;
        lastActivity = millis();
      }
    } else if (!stream.connected()) {
      break;
    } else {
      delay(5);
    }
  }
  if (got == maxLen && stream.available() > 0) return 0;
  return got;
}

static void tryOtaUpdate(const String& expectedVersion) {
  String otaUrl = buildServerUrl("/api/firmware.bin");
  if (!hasVerifiedServerTls(otaUrl)) {
    Serial.println("[ota] certificate-verified HTTPS required; update skipped");
    return;
  }
  Serial.printf("[ota] pulling firmware from %s\n", otaUrl.c_str());

  HttpTransport transport;
  if (!transport.begin(otaUrl)) {
    return;
  }

  transport.http.setTimeout(HTTP_TIMEOUT_MS);
  const char* headerKeys[] = { "ETag", "X-Firmware-Version" };
  transport.http.collectHeaders(headerKeys, 2);
  if (cfgDeviceToken.length() > 0) {
    transport.http.addHeader("X-Device-Token", cfgDeviceToken);
  }

  int code = transport.http.GET();
  if (code != HTTP_CODE_OK) {
    Serial.printf("[ota] GET /api/firmware.bin failed code=%d err=%s\n",
      code, transport.http.errorToString(code).c_str());
    transport.end();
    return;
  }

  String artifactTag = transport.http.header("ETag");
  if (transport.http.header("X-Firmware-Version") != expectedVersion || artifactTag.length() == 0) {
    Serial.println("[ota] firmware version or image identifier mismatch; update skipped");
    return;
  }
  String lastArtifactTag = prefs.getString("otaImage", "");
  if (artifactTag == lastArtifactTag) {
    Serial.println("[ota] this image was already installed; check the staged firmware version");
    return;
  }

  int contentLen = transport.http.getSize();
  if (contentLen <= 0) {
    Serial.printf("[ota] invalid Content-Length=%d\n", contentLen);
    transport.end();
    return;
  }

  size_t expectedLen = static_cast<size_t>(contentLen);
  if (!Update.begin(expectedLen)) {
    Serial.printf("[ota] Update.begin(%u) failed (%u): %s\n",
      static_cast<unsigned>(expectedLen),
      static_cast<unsigned>(Update.getError()),
      Update.errorString());
    Update.abort();
    transport.end();
    return;
  }

  WiFiClient* stream = transport.http.getStreamPtr();
  if (stream == nullptr) {
    Serial.println("[ota] null HTTP response stream");
    Update.abort();
    transport.end();
    return;
  }

  size_t written = Update.writeStream(*stream);
  if (written != expectedLen) {
    Serial.printf("[ota] short write %u/%u (%u): %s\n",
      static_cast<unsigned>(written),
      static_cast<unsigned>(expectedLen),
      static_cast<unsigned>(Update.getError()),
      Update.errorString());
    Update.abort();
    transport.end();
    return;
  }

  if (!Update.end()) {
    Serial.printf("[ota] Update.end failed (%u): %s\n",
      static_cast<unsigned>(Update.getError()),
      Update.errorString());
    Update.abort();
    transport.end();
    return;
  }
  if (!prefs.putString("otaImage", artifactTag)) Serial.println("[ota] failed to record installed image");

  Serial.printf("[ota] update succeeded (%u bytes), restarting...\n",
    static_cast<unsigned>(written));
  Serial.flush();
  transport.end();
  prefs.end();
  ESP.restart();
}

static void rotate180InPlace(uint8_t* buf, size_t len) {
  static constexpr uint8_t nibbleRev[16] = {
    0x0, 0x8, 0x4, 0xC, 0x2, 0xA, 0x6, 0xE,
    0x1, 0x9, 0x5, 0xD, 0x3, 0xB, 0x7, 0xF
  };
  auto revByte = [&](uint8_t b) -> uint8_t {
    return static_cast<uint8_t>((nibbleRev[b & 0x0F] << 4) | nibbleRev[b >> 4]);
  };
  for (size_t i = 0, j = len - 1; i <= j; ++i, --j) {
    uint8_t a = revByte(buf[i]);
    buf[i] = revByte(buf[j]);
    buf[j] = a;
  }
}

static void drawFrameAndHibernate(uint8_t* bitmap, bool partial = false, bool invert = false, bool flip180 = false) {
  invalidatePanelSchedule();
  const bool usePartial = partial && hasFullRefreshed;
  if (flip180) rotate180InPlace(bitmap, EPD_BUF_SIZE);
  SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);
  display.init(115200, !usePartial, 2, false);
  display.setRotation(0);
  display.setFullWindow();
  // Both frame sources use 1=WHITE, 0=BLACK and are stored in RAM.
  display.writeImage(bitmap, 0, 0, EPD_WIDTH, EPD_HEIGHT, invert, false, false);
  display.refresh(usePartial);
  // Sync SSD1683 previous-frame RAM so subsequent partial updates stay ghost-free.
  display.epd2.writeImageAgain(bitmap, 0, 0, EPD_WIDTH, EPD_HEIGHT, invert, false, false);
  if (!usePartial) hasFullRefreshed = true;
  display.hibernate();
  SPI.end();
}

static void cleanScreen() {
  invalidatePanelSchedule();
  SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);
  display.init(115200, true, 2, false);
  display.setRotation(0);
  display.epd2.writeScreenBuffer(0x00);
  display.refresh(false);
  display.epd2.writeScreenBuffer(0xFF);
  display.refresh(false);
  hasFullRefreshed = false;
  display.hibernate();
  SPI.end();
}

static bool fetchErrorBlink = false;
static uint32_t fetchErrorBlinkAt = 0;

static uint32_t failedFetch() {
  fetchErrorBlinkAt = millis();
  fetchErrorBlink = true;
  return FAIL_SLEEP_SEC;
}

static uint32_t refreshFrame(bool force = false, bool partial = false) {
  ScopedGreenLed greenLed(force);
  refreshStatus = "Schedule refresh failed. The panel keeps its previous frame.";
  if (WiFi.status() != WL_CONNECTED) return failedFetch();

  const bool verifiedTls = hasVerifiedServerTls(cfgServerUrl);
  if (cfgDeviceToken.length() && !verifiedTls) {
    refreshStatus = "The device token requires HTTPS with SERVER_ROOT_CA.";
    Serial.println("[tls] device token requires certificate-verified HTTPS");
    return failedFetch();
  }
  if (verifiedTls) {
    struct tm clockTime;
    if (!getLocalTime(&clockTime, 0)) {
      configTime(0, 0, "time.nist.gov", "pool.ntp.org");
      // Allow the fallback server to reply after SNTP's 15-second receive timeout.
      if (!getLocalTime(&clockTime, 20000)) {
        Serial.println("[tls] time sync failed");
        return failedFetch();
      }
    }
  }

  const bool native = settings.view != 2;
  const char* route = native ? "/api/schedule.json" : "/api/schedule.bin";
  const char* etagKey = native ? "jsonEtag" : "etag";
  String lastEtag = panelView == settings.view && panelWeek == cfgWeekOffset
    ? prefs.getString(etagKey, "") : String();
  uint32_t nextSleepSec = DEFAULT_SLEEP_SEC;

  HttpTransport transport;
  String url = buildServerUrl(route);
  if (native) {
    url += "?view=";
    url += views[settings.view];
    if (settings.view == 1 && cfgWeekOffset > 0) {
      url += "&week=";
      url += cfgWeekOffset;
    }
  }

  if (!transport.begin(url)) {
    return failedFetch();
  }

  const char* headerKeys[] = { "ETag", "X-Refresh-After", "X-Firmware-Version", "X-Display-Mode" };
  transport.http.collectHeaders(headerKeys, 4);
  transport.http.setTimeout(HTTP_TIMEOUT_MS);
  transport.http.useHTTP10(true);
  transport.http.addHeader("Accept-Encoding", "identity");
  if (cfgDeviceToken.length() > 0) transport.http.addHeader("X-Device-Token", cfgDeviceToken);
  if (!force && lastEtag.length() > 0) transport.http.addHeader("If-None-Match", lastEtag);

  int code = transport.http.GET();
  Serial.printf("[http] GET %s -> %d\n", route, code);

  if (code == HTTP_CODE_NOT_MODIFIED || code == HTTP_CODE_OK) {
    bool frameOk = false;
    String refreshHdr = transport.http.header("X-Refresh-After");
    if (refreshHdr.length() > 0) nextSleepSec = clampSleepSec(refreshHdr.toInt());

    String serverFw = transport.http.header("X-Firmware-Version");
    String newEtag = transport.http.header("ETag");

    if (code == HTTP_CODE_OK) {
      int contentLen = transport.http.getSize();
      const bool knownSize = contentLen > 0;
      const bool validSize = native
        ? (contentLen < 0 || (contentLen > 0 && contentLen <= static_cast<int>(ScheduleView::MaxPayload)))
        : contentLen == EPD_BUF_SIZE;
      if (!validSize) {
        Serial.printf("[http] unexpected payload size=%d\n", contentLen);
      } else {
        WiFiClient* stream = transport.http.getStreamPtr();
        size_t payloadLen = 0;
        bool readOk = false;
        if (stream != nullptr) {
          if (knownSize) {
            payloadLen = static_cast<size_t>(contentLen);
            readOk = readExactBytes(*stream, frameBuffer, payloadLen, HTTP_TIMEOUT_MS);
          } else if (native) {
            payloadLen = readBoundedBytes(*stream, frameBuffer, ScheduleView::MaxPayload, HTTP_TIMEOUT_MS);
            readOk = payloadLen > 0;
          }
        }
        if (readOk) {
          if (native) {
            frameBuffer[payloadLen] = '\0';
            GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
            frameOk = ScheduleView::draw(canvas, reinterpret_cast<const char*>(frameBuffer), payloadLen, settings.view == 1);
            if (frameOk) drawFrameAndHibernate(canvas.getBuffer(), partial, settings.invert != 0, settings.rotation != 0);
            else Serial.println("[http] invalid schedule JSON or could not allocate render buffer");
          } else {
            drawFrameAndHibernate(frameBuffer, partial, settings.invert != 0, settings.rotation != 0);
            frameOk = true;
          }
          if (frameOk) {
            Serial.printf("[epd] drew %s mode=%s\n", native ? "native frame" : "server bitmap",
              transport.http.header("X-Display-Mode").c_str());
            panelView = newEtag.length() && (newEtag == lastEtag || prefs.putString(etagKey, newEtag))
              ? settings.view : 255;
            panelWeek = panelView == settings.view ? cfgWeekOffset : 255;
          }
        } else {
          Serial.println("[http] short read or oversized schedule stream");
        }
      }
    } else {
      frameOk = !force && lastEtag.length() > 0 && newEtag == lastEtag;
      if (frameOk) Serial.printf("[epd] 304 Not Modified (etag=%s), skipping refresh\n", lastEtag.c_str());
      else Serial.println("[http] unexpected 304");
    }

    transport.end();

    if (serverFw.length() > 0 && serverFw != FW_VERSION) {
      Serial.printf("[ota] server fw=%s local=%s -> updating\n", serverFw.c_str(), FW_VERSION);
      tryOtaUpdate(serverFw);
    }

    if (!frameOk) return failedFetch();
    if (fetchErrorBlink) {
      fetchErrorBlink = false;
      setRgbLed(0, 0, 0);
    }
    refreshStatus = "Display is up to date.";
    return settings.intervalSec ? clampSleepSec(settings.intervalSec) : nextSleepSec;
  }

  Serial.printf("[http] request failed code=%d err=%s\n", code, transport.http.errorToString(code).c_str());
  transport.end();
  return failedFetch();
}

static SettingsMenu::State menuState;
static uint32_t bootLowSince = 0;
static bool menuPendingRedraw = false;
static uint32_t menuDrawDueAt = 0;
static uint32_t tapAckUntil = 0;
static volatile bool menuDrawBusy = false;
static volatile bool isrBtnDown = false;
static volatile uint32_t isrDownAtMs = 0;
static volatile uint32_t isrLastEdgeMs = 0;
static volatile SettingsMenu::PressQueue menuPresses;

static void ARDUINO_ISR_ATTR onBootButtonChange() {
  if (!menuDrawBusy) return;
  const uint32_t now = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
  const bool low = digitalRead(BOOT_BUTTON_PIN) == LOW;
  if (low && !isrBtnDown && static_cast<uint32_t>(now - isrLastEdgeMs) >= 25) {
    isrBtnDown = true;
    isrDownAtMs = now;
    isrLastEdgeMs = now;
  } else if (!low && isrBtnDown) {
    isrBtnDown = false;
    isrLastEdgeMs = now;
    menuPresses.push(now - isrDownAtMs);
  }
}

static void drawSettingsMenu(bool partial) {
  GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
  if (!canvas.getBuffer()) {
    Serial.println("[menu] could not allocate render buffer");
    return;
  }
  char statusRight[32];
  if (WiFi.status() == WL_CONNECTED) {
    snprintf(statusRight, sizeof(statusRight), "%s", WiFi.localIP().toString().c_str());
  } else {
    snprintf(statusRight, sizeof(statusRight), "Offline");
  }
  SettingsMenu::draw(canvas, menuState, statusRight);

  noInterrupts();
  isrBtnDown = digitalRead(BOOT_BUTTON_PIN) == LOW;
  isrDownAtMs = isrBtnDown && bootLowSince ? bootLowSince : millis();
  isrLastEdgeMs = isrDownAtMs - 25;
  menuDrawBusy = true;
  interrupts();

  drawFrameAndHibernate(canvas.getBuffer(), partial, menuState.draft.invert != 0, menuState.draft.rotation != 0);

  noInterrupts();
  menuDrawBusy = false;
  const bool stillDown = isrBtnDown;
  const uint32_t downAt = isrDownAtMs;
  interrupts();

  bootLowSince = stillDown ? downAt : 0;
}

static void closeSettingsMenu(bool runClean) {
  menuPendingRedraw = false;
  tapAckUntil = 0;
  const bool viewChanged = menuState.draft.view != settings.view;
  const bool weekChanged = menuState.weekOffset != cfgWeekOffset;
  const bool themeOrRotChanged = (menuState.draft.invert != settings.invert) || (menuState.draft.rotation != settings.rotation);
  if (menuState.dirty) {
    if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken, menuState.draft, menuState.weekOffset)) {
      settings = menuState.draft;
      cfgWeekOffset = menuState.weekOffset;
      if (viewChanged || weekChanged || themeOrRotChanged) invalidatePanelSchedule();
      if (themeOrRotChanged) hasFullRefreshed = false;
      Serial.println("[menu] settings saved");
    } else {
      refreshStatus = "Could not save menu settings.";
      Serial.println("[menu] could not save settings");
    }
  }
  menuState.active = false;
  if (runClean) cleanScreen();
  if (WiFi.status() != WL_CONNECTED && !connectWifi()) {
    startSetupPortal();
    return;
  }
  const uint32_t delaySec = refreshFrame(true, false);
  nextRefreshAt = millis() + delaySec * 1000;
}

void setup() {
  Serial.begin(115200);
  delay(80);
  Serial.printf("\n[boot] tdtu-eink fw=%s\n", FW_VERSION);
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(BOOT_BUTTON_PIN), onBootButtonChange, CHANGE);
  setRgbLed(0, 0, 0);
  if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER) invalidatePanelSchedule();
  if (!prefs.begin("eink", false)) {
    Serial.println("[nvs] prefs.begin failed");
  }
  loadRuntimeConfig();

  if (cfgWifiSsid.length() == 0 || !connectWifi()) {
    startSetupPortal();
    return;
  }

  startSettingsServer();
  nextRefreshAt = millis();
}

void loop() {
  if (!setupApMode) {
    const uint32_t holdMs = SettingsMenu::holdMs(menuState.active);
    const uint32_t queued = menuPresses.pop();
    const bool down = !queued && digitalRead(BOOT_BUTTON_PIN) == LOW;
    if (down && bootLowSince == 0) bootLowSince = millis();
    const uint32_t held = queued ? queued : (bootLowSince ? millis() - bootLowSince : 0);
    if (held >= SettingsMenu::SetupMs) {
      bootLowSince = 0;
      menuState.active = false;
      menuPendingRedraw = false;
      tapAckUntil = 0;
      setRgbLed(0, 0, 0);
      startSetupPortal();
      return;
    }
    if (down) {
      if (held >= holdMs) {
        tapAckUntil = 0;
        setRgbLed(0, 0, 20);
      }
    } else if (queued || bootLowSince != 0) {
      if (!queued) bootLowSince = 0;
      setRgbLed(0, 0, 0);
      if (held >= 20) {
        if (!menuState.active) {
          if (held >= holdMs) {
            menuPendingRedraw = false;
            tapAckUntil = 0;
            SettingsMenu::open(menuState, settings, cfgWeekOffset, millis());
            drawSettingsMenu(false);
          } else {
            DisplaySettings updated = settings;
            updated.view = settings.view == 0 ? 1 : 0;
            if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken, updated, 0)) {
              settings = updated;
              cfgWeekOffset = 0;
              invalidatePanelSchedule();
            } else {
              refreshStatus = "Could not save the display view.";
              Serial.println("[nvs] could not save display view");
              return;
            }
            if (WiFi.status() != WL_CONNECTED && !connectWifi()) {
              startSetupPortal();
              return;
            }
            const uint32_t delaySec = refreshFrame(true, false);
            nextRefreshAt = millis() + delaySec * 1000;
          }
        } else {
          const bool isHold = held >= holdMs;
          const SettingsMenu::Action act = isHold
            ? SettingsMenu::onHold(menuState, millis())
            : SettingsMenu::onTap(menuState, millis());
          switch (act) {
            case SettingsMenu::Action::RedrawPartial:
              if (isHold) {
                menuPendingRedraw = false;
                drawSettingsMenu(true);
              } else {
                const uint32_t nowMs = millis();
                menuPendingRedraw = true;
                menuDrawDueAt = nowMs + 180;
                tapAckUntil = nowMs + 35;
                setRgbLed(0, 16, 0);
              }
              break;
            case SettingsMenu::Action::RedrawFull:
              menuPendingRedraw = false;
              hasFullRefreshed = false;
              drawSettingsMenu(false);
              break;
            case SettingsMenu::Action::RefreshNow:
              closeSettingsMenu(false);
              break;
            case SettingsMenu::Action::CleanScreen:
              closeSettingsMenu(true);
              break;
            case SettingsMenu::Action::StartAp:
              menuPendingRedraw = false;
              tapAckUntil = 0;
              if (menuState.dirty && saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken, menuState.draft, menuState.weekOffset)) {
                settings = menuState.draft;
                cfgWeekOffset = menuState.weekOffset;
              }
              menuState.active = false;
              startSetupPortal();
              return;
            case SettingsMenu::Action::Exit:
              closeSettingsMenu(false);
              break;
            default:
              break;
          }
        }
      }
    }
  }

  if (setupApMode) {
    dnsServer.processNextRequest();
    settingsServer.handleClient();
    if (static_cast<int32_t>(millis() - setupApDeadline) >= 0) {
      Serial.println("[ap] setup portal timed out, rebooting to retry Wi-Fi");
      Serial.flush();
      prefs.end();
      ESP.restart();
    }
    delay(5);
    return;
  }

  settingsServer.handleClient();
  if (tapAckUntil != 0 && bootLowSince == 0 && static_cast<int32_t>(millis() - tapAckUntil) >= 0) {
    tapAckUntil = 0;
    setRgbLed(0, 0, 0);
  }
  if (menuState.active && menuPendingRedraw && bootLowSince == 0 && static_cast<int32_t>(millis() - menuDrawDueAt) >= 0) {
    menuPendingRedraw = false;
    drawSettingsMenu(true);
  }
  if (menuState.active && bootLowSince == 0 && SettingsMenu::isTimedOut(menuState, millis())) {
    closeSettingsMenu(false);
  }
  if (!menuState.active && bootLowSince == 0 && static_cast<int32_t>(millis() - nextRefreshAt) >= 0) {
    if (WiFi.status() != WL_CONNECTED && !connectWifi()) {
      startSetupPortal();
      return;
    }
    const bool forced = forceNextRefresh;
    forceNextRefresh = false;
    const uint32_t delaySec = refreshFrame(forced, false);
    nextRefreshAt = millis() + delaySec * 1000;
  }
  if (fetchErrorBlink && !menuState.active && bootLowSince == 0 && tapAckUntil == 0) {
    const uint32_t phase = (millis() - fetchErrorBlinkAt) / 150;
    fetchErrorBlink = phase < 6;
    setRgbLed(fetchErrorBlink && phase % 2 == 0 ? 24 : 0, 0, 0);
  }
  if (!menuState.active && settings.deepSleep && !fetchErrorBlink && bootLowSince == 0 && static_cast<int32_t>(millis() - settingsUntil) >= 0) {
    const int32_t remainingMs = static_cast<int32_t>(nextRefreshAt - millis());
    if (remainingMs > 0) enterDeepSleep((remainingMs + 999) / 1000);
  }
  delay(menuState.active ? 2 : 5);
}
