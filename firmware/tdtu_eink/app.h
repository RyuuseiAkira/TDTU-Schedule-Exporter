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
#include "frame_cache.h"
#include "error_info.h"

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
static uint8_t preparedFrame[EPD_BUF_SIZE];
static uint8_t baseScheduleFrame[EPD_BUF_SIZE];
static bool hasBaseSchedule = false;
static bool errorOverlayVisible = false;
static char refreshStatusBuf[104] = "Waiting for a schedule frame";
static char serverSyncWarning[104]{};
static ErrorInfo::Message lastFetchError;
static Preferences prefs;
static FrameCache::PanelFrameState<EPD_BUF_SIZE> panelFrame;
static FrameCache::ViewCache viewCache;
static uint8_t pendingPrefetch = 0;
static bool preferCachedView = false;
static uint32_t prefetchDueAt = 0;
static RTC_DATA_ATTR uint8_t panelView = 255;
static RTC_DATA_ATTR uint8_t panelWeek = 255;
static RTC_DATA_ATTR uint32_t lastErrorSig = 0;
static_assert(EPD_BUF_SIZE > ScheduleView::MaxPayload, "Schedule JSON must fit in the receive buffer");

static uint32_t clampSleepSec(long raw) {
  if (raw < MIN_SLEEP_SEC) return MIN_SLEEP_SEC;
  if (raw > MAX_SLEEP_SEC) return MAX_SLEEP_SEC;
  return static_cast<uint32_t>(raw);
}

static uint32_t cacheDeadline(uint32_t ttlSec, long rolloverSec) {
  if (rolloverSec > 0 && static_cast<unsigned long>(rolloverSec) < ttlSec) ttlSec = rolloverSec;
  return millis() + ttlSec * 1000;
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

static void clearPanelFingerprint() {
  if (!panelFrame.saveFingerprint(prefs, 0)) {
    panelFrame.savedFingerprint = 0;
    Serial.println("[nvs] could not clear the saved display state");
  }
}

static void clearBaseSchedule() {
  hasBaseSchedule = false;
  errorOverlayVisible = false;
}

static uint8_t ledR = 0, ledG = 0, ledB = 0;

static void setRgbLed(uint8_t r, uint8_t g, uint8_t b) {
  ledR = r;
  ledG = g;
  ledB = b;
  neopixelWrite(RGB_LED_PIN, r, g, b);
}

#include "settings_menu.h"
static SettingsMenu::State menuState;
static void resetButtonInput();
static void beginButtonCapture();
static void endButtonCapture();

struct ScopedButtonCapture {
  ScopedButtonCapture() { beginButtonCapture(); }
  ~ScopedButtonCapture() { endButtonCapture(); }
};
#include "settings.h"

struct ScopedRgbLed {
  bool on;
  uint8_t prevR, prevG, prevB;
  ScopedRgbLed(bool enable, uint8_t r, uint8_t g, uint8_t b)
    : on(enable), prevR(ledR), prevG(ledG), prevB(ledB) {
    if (on) setRgbLed(r, g, b);
  }
  ~ScopedRgbLed() {
    if (on) setRgbLed(prevR, prevG, prevB);
  }
};

static void enterDeepSleep(uint32_t seconds) {
  Serial.printf("[sleep] entering deep sleep for %lu s\n", static_cast<unsigned long>(seconds));
  Serial.flush();
  setRgbLed(0, 0, 0);
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  esp_sleep_enable_timer_wakeup(static_cast<uint64_t>(seconds) * 1000000ULL);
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

static bool ensureWifi() {
  ScopedButtonCapture capture;
  if (WiFi.status() != WL_CONNECTED && !connectWifi()) return false;
  if (!webServerStarted) startSettingsServer();
  return true;
}

static String buildServerUrl(const char* path) {
  String base = cfgServerUrl;
  while (base.endsWith("/")) {
    base.remove(base.length() - 1);
  }
  return base + path;
}

static String buildNativeScheduleUrl(uint8_t view, uint8_t weekOffset) {
  String url = buildServerUrl("/api/schedule.json");
  url += "?view=";
  url += views[view];
  if (view == 0) url += "&days=dynamic";
  if (view == 1 && weekOffset > 0) {
    url += "&week=";
    url += weekOffset;
  }
  if (cfgClockFormat == 12) url += "&clock=12";
  return url;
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
      return got;
    } else {
      delay(5);
    }
  }
  // A timeout is not an end-of-body marker for close-delimited HTTP.
  return 0;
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
  transport.http.useHTTP10(true);
  transport.http.addHeader("Accept-Encoding", "identity");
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

static void drawFrameAndHibernate(const uint8_t* bitmap, bool partial = true, bool invert = false, bool flip180 = false) {
  FrameCache::prepareFrame(preparedFrame, bitmap, EPD_BUF_SIZE, invert, flip180);
  const FrameCache::RefreshMode mode = panelFrame.decide(preparedFrame, partial);
  if (mode == FrameCache::RefreshMode::Skip) {
    if (!panelFrame.valid) panelFrame.commit(preparedFrame, FrameCache::RefreshMode::Full);
    Serial.println("[epd] frame unchanged, skipping refresh");
    return;
  }
  // A power cut during the refresh must leave an unknown frame in flash.
  clearPanelFingerprint();
  invalidatePanelSchedule();
  ScopedRgbLed epdLed(!menuState.active, 24, 16, 0);
  const bool usePartial = (mode == FrameCache::RefreshMode::Partial);
  SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);
  display.init(115200, !usePartial, 2, false);
  display.setRotation(0);
  display.setFullWindow();
  if (usePartial) {
    // Waking from hibernate() resets controller RAM; restore current glass image to 0x26.
    display.epd2.writeImageToPrevious(panelFrame.frame, 0, 0, EPD_WIDTH, EPD_HEIGHT, false, false, false);
  }
  // Both frame sources use 1=WHITE, 0=BLACK and are stored in RAM.
  display.writeImage(preparedFrame, 0, 0, EPD_WIDTH, EPD_HEIGHT, false, false, false);
  display.refresh(usePartial);
  panelFrame.commit(preparedFrame, mode);
  display.hibernate();
  SPI.end();
  if (!menuState.active &&
      !panelFrame.saveFingerprint(prefs, FrameCache::fingerprint(preparedFrame, EPD_BUF_SIZE))) {
    Serial.println("[nvs] could not save the display state");
  }
}

static void cleanScreen() {
  clearPanelFingerprint();
  invalidatePanelSchedule();
  clearBaseSchedule();
  lastErrorSig = 0;
  ScopedRgbLed epdLed(true, 24, 16, 0);
  SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);
  display.init(115200, true, 2, false);
  display.setRotation(0);
  display.epd2.writeScreenBuffer(0x00);
  display.refresh(false);
  display.epd2.writeScreenBuffer(0xFF);
  display.refresh(false);
  panelFrame.invalidate();
  display.hibernate();
  SPI.end();
}

static bool fetchErrorBlink = false;
static uint32_t fetchErrorBlinkAt = 0;

static ErrorInfo::Message makeError(ErrorInfo::Kind kind, int httpCode = 0,
                                    const char* serverCode = "", const char* serverMsg = "",
                                    long retryAfterSec = 0) {
  return ErrorInfo::classify(kind, httpCode, serverCode, serverMsg, retryAfterSec,
                             static_cast<uint32_t>(FAIL_SLEEP_SEC), 15U,
                             static_cast<uint32_t>(MAX_SLEEP_SEC));
}

static void drawErrorOverlayOnPanel(const ErrorInfo::Message& err) {
  const uint32_t sig = ErrorInfo::signature(err);
  if (!panelFrame.valid && esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER &&
      (sig == lastErrorSig || (!hasBaseSchedule && panelView != 255))) {
    Serial.println("[epd] keeping existing frame after deep sleep");
    return;
  }
  GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
  if (!canvas.getBuffer()) {
    Serial.println("[epd] could not allocate error overlay buffer");
    return;
  }
  if (hasBaseSchedule) {
    memcpy(canvas.getBuffer(), baseScheduleFrame, EPD_BUF_SIZE);
  } else {
    canvas.fillScreen(ScheduleView::Paper);
  }
  ScheduleView::drawErrorOverlay(canvas, err.title, err.detail);
  const uint8_t savedView = panelView;
  const uint8_t savedWeek = panelWeek;
  drawFrameAndHibernate(canvas.getBuffer(), true, settings.invert != 0, settings.rotation != 0);
  if (hasBaseSchedule && savedView != 255) {
    panelView = savedView;
    panelWeek = savedWeek;
  }
  errorOverlayVisible = true;
  lastErrorSig = sig;
}

static uint32_t failedFetch(const ErrorInfo::Message& err) {
  lastFetchError = err;
  if (err.detail[0]) {
    snprintf(refreshStatusBuf, sizeof(refreshStatusBuf), "%s: %s", err.title, err.detail);
  } else {
    snprintf(refreshStatusBuf, sizeof(refreshStatusBuf), "%s", err.title);
  }
  refreshStatus = refreshStatusBuf;
  Serial.printf("[err] %s | %s (retry=%lus)\n", err.title, err.detail, static_cast<unsigned long>(err.retrySec));
  if (!menuState.active && !setupApMode) {
    drawErrorOverlayOnPanel(err);
  }
  fetchErrorBlinkAt = millis();
  fetchErrorBlink = true;
  return err.retrySec;
}

static uint32_t refreshFrame(bool force = false, bool partial = true) {
  const uint8_t cacheKey = FrameCache::ViewCache::key(settings.view, cfgWeekOffset);
  ScopedButtonCapture capture;
  ScopedRgbLed greenLed(force, 0, 24, 0);
  if (WiFi.status() != WL_CONNECTED) return failedFetch(makeError(ErrorInfo::Kind::WifiOffline));

  const bool verifiedTls = hasVerifiedServerTls(cfgServerUrl);
  if (cfgDeviceToken.length() && !verifiedTls) {
    Serial.println("[tls] device token requires certificate-verified HTTPS");
    return failedFetch(makeError(ErrorInfo::Kind::TlsRequired));
  }
  if (verifiedTls) {
    struct tm clockTime;
    if (!getLocalTime(&clockTime, 0)) {
      configTime(0, 0, "time.nist.gov", "pool.ntp.org");
      // Allow the fallback server to reply after SNTP's 15-second receive timeout.
      if (!getLocalTime(&clockTime, 20000)) {
        Serial.println("[tls] time sync failed");
        return failedFetch(makeError(ErrorInfo::Kind::ClockSyncFailed));
      }
    }
  }

  const bool native = settings.view != 2;
  const char* route = native ? "/api/schedule.json" : "/api/schedule.bin";
  const char* etagKey = native ? "jsonEtag" : "etag";
  const String storedEtag = prefs.getString(etagKey, "");
  // After sleep an error overlay can outlive the RAM copy needed to remove it.
  const String lastEtag = panelView == settings.view && panelWeek == cfgWeekOffset &&
      (!lastErrorSig || hasBaseSchedule) ? storedEtag : String();
  uint32_t nextSleepSec = DEFAULT_SLEEP_SEC;

  HttpTransport transport;
  String url = native ? buildNativeScheduleUrl(settings.view, cfgWeekOffset) : buildServerUrl(route);
  if (!native && cfgClockFormat == 12) url += "?clock=12";

  if (!transport.begin(url)) {
    const bool missingTlsCa = startsWithIgnoreCase(url, "https://") &&
      !hasVerifiedServerTls(url) && (SERVER_TLS_INSECURE) == 0;
    return failedFetch(makeError(missingTlsCa ? ErrorInfo::Kind::TlsRequired : ErrorInfo::Kind::BadUrl));
  }

  const char* headerKeys[] = {
    "ETag", "X-Refresh-After", "X-Firmware-Version", "X-Display-Mode",
    "X-Error-Code", "X-Error-Message", "Retry-After", "X-Sync-Status", "X-Sync-Error", "X-Week-Rollover-After"
  };
  transport.http.collectHeaders(headerKeys, sizeof(headerKeys) / sizeof(headerKeys[0]));
  transport.http.setTimeout(HTTP_TIMEOUT_MS);
  transport.http.useHTTP10(true);
  transport.http.addHeader("Accept-Encoding", "identity");
  if (cfgDeviceToken.length() > 0) transport.http.addHeader("X-Device-Token", cfgDeviceToken);
  if (!force && lastEtag.length() > 0) transport.http.addHeader("If-None-Match", lastEtag);

  int code = transport.http.GET();
  Serial.printf("[http] GET %s -> %d\n", route, code);

  if (code == HTTP_CODE_NOT_MODIFIED || code == HTTP_CODE_OK) {
    bool frameOk = false;
    ErrorInfo::Kind failKind = ErrorInfo::Kind::DownloadFailed;
    String refreshHdr = transport.http.header("X-Refresh-After");
    if (refreshHdr.length() > 0) nextSleepSec = clampSleepSec(refreshHdr.toInt());
    const uint32_t ttlSec = settings.intervalSec ? clampSleepSec(settings.intervalSec) : nextSleepSec;
    const uint32_t validUntil = cacheDeadline(ttlSec, transport.http.header("X-Week-Rollover-After").toInt());

    String serverFw = transport.http.header("X-Firmware-Version");
    String newEtag = transport.http.header("ETag");
    String displayModeHdr = transport.http.header("X-Display-Mode");
    String syncStatusHdr = transport.http.header("X-Sync-Status");
    String syncErrorHdr = transport.http.header("X-Sync-Error");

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
            if (frameOk) {
              const auto* cached = viewCache.get(cacheKey);
              if (cfgWeekOffset == 0 && (!cached || newEtag != cached->etag)) {
                viewCache.invalidate(settings.view == 0 ? 1 : 0);
                viewCache.invalidate(FrameCache::ViewCache::NextWeek);
              }
              viewCache.store(cacheKey, reinterpret_cast<const char*>(frameBuffer), payloadLen, newEtag.c_str(), validUntil);
              drawFrameAndHibernate(canvas.getBuffer(), partial, settings.invert != 0, settings.rotation != 0);
              memcpy(baseScheduleFrame, canvas.getBuffer(), EPD_BUF_SIZE);
              hasBaseSchedule = true;
              errorOverlayVisible = false;
              lastErrorSig = 0;
            } else {
              Serial.println("[http] invalid schedule JSON or could not allocate render buffer");
              failKind = ErrorInfo::Kind::InvalidSchedule;
            }
          } else {
            drawFrameAndHibernate(frameBuffer, partial, settings.invert != 0, settings.rotation != 0);
            memcpy(baseScheduleFrame, frameBuffer, EPD_BUF_SIZE);
            hasBaseSchedule = true;
            errorOverlayVisible = false;
            lastErrorSig = 0;
            frameOk = true;
          }
          if (frameOk) {
            Serial.printf("[epd] synced %s mode=%s\n", native ? "native frame" : "server bitmap",
              displayModeHdr.c_str());
            panelView = newEtag.length() && (newEtag == storedEtag || prefs.putString(etagKey, newEtag))
              ? settings.view : 255;
            panelWeek = panelView == settings.view ? cfgWeekOffset : 255;
          }
        } else {
          Serial.println("[http] short read or oversized schedule stream");
        }
      }
    } else {
      frameOk = !force && lastEtag.length() > 0 && newEtag == lastEtag;
      if (frameOk) {
        if (native) viewCache.touch(cacheKey, validUntil);
        if ((errorOverlayVisible || !panelFrame.valid) && hasBaseSchedule) {
          const uint8_t savedView = panelView;
          const uint8_t savedWeek = panelWeek;
          drawFrameAndHibernate(baseScheduleFrame, partial, settings.invert != 0, settings.rotation != 0);
          panelView = savedView;
          panelWeek = savedWeek;
          errorOverlayVisible = false;
          lastErrorSig = 0;
          Serial.println(partial ? "[epd] 304 Not Modified, restored schedule" : "[epd] 304 Not Modified, full restored schedule");
        } else {
          Serial.printf("[epd] 304 Not Modified (etag=%s), skipping refresh\n", lastEtag.c_str());
        }
      } else {
        Serial.println("[http] unexpected 304");
        prefs.remove(etagKey);
        invalidatePanelSchedule();
        failKind = ErrorInfo::Kind::CacheMismatch;
      }
    }

    transport.end();

    if (serverFw.length() > 0 && serverFw != FW_VERSION) {
      Serial.printf("[ota] server fw=%s local=%s -> updating\n", serverFw.c_str(), FW_VERSION);
      tryOtaUpdate(serverFw);
    }

    if (!frameOk) return failedFetch(makeError(failKind, code));
    lastFetchError = {};
    if (native && settings.view <= 1 && cfgWeekOffset == 0 && !settings.deepSleep) {
      pendingPrefetch = (1 << (settings.view == 0 ? 1 : 0)) | (1 << FrameCache::ViewCache::NextWeek);
      prefetchDueAt = millis() + 2000;
    }
    if (fetchErrorBlink) {
      fetchErrorBlink = false;
      setRgbLed(0, 0, 0);
    }
    serverSyncWarning[0] = '\0';
    syncStatusHdr.trim();
    if (syncStatusHdr == "blocked" || syncStatusHdr == "error") {
      char cleanSyncErr[68]{};
      ErrorInfo::sanitizeAscii(cleanSyncErr, sizeof(cleanSyncErr), syncErrorHdr.c_str());
      if (cleanSyncErr[0]) {
        snprintf(serverSyncWarning, sizeof(serverSyncWarning),
                 "Server sync %s: %.64s", syncStatusHdr.c_str(), cleanSyncErr);
      } else {
        snprintf(serverSyncWarning, sizeof(serverSyncWarning), "Server sync %s", syncStatusHdr.c_str());
      }
      Serial.printf("[sync] warning status=%s err=%s\n", syncStatusHdr.c_str(), cleanSyncErr);
    }
    refreshStatus = "Schedule shown.";
    return ttlSec;
  }

  String errCodeHdr = transport.http.header("X-Error-Code");
  String errMsgHdr = transport.http.header("X-Error-Message");
  String retryHdr = transport.http.header("Retry-After");
  Serial.printf("[http] request failed code=%d err=%s serverCode=%s\n",
    code, transport.http.errorToString(code).c_str(), errCodeHdr.c_str());
  transport.end();
  const ErrorInfo::Kind errKind = code > 0
    ? ErrorInfo::Kind::HttpStatus
    : ErrorInfo::Kind::HttpTransport;
  const long retryAfterSec = retryHdr.length() > 0 ? retryHdr.toInt() : 0;
  return failedFetch(makeError(errKind, code, errCodeHdr.c_str(), errMsgHdr.c_str(), retryAfterSec));
}

static bool drawCachedView(uint8_t view, bool partial = true) {
  const uint8_t key = FrameCache::ViewCache::key(view, cfgWeekOffset);
  if (!viewCache.isFresh(key, millis())) return false;
  const auto* slot = viewCache.get(key);
  if (!slot) return false;

  GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
  if (!ScheduleView::draw(canvas, slot->json, slot->len, view == 1)) return false;

  memcpy(baseScheduleFrame, canvas.getBuffer(), EPD_BUF_SIZE);
  hasBaseSchedule = true;
  if (WiFi.status() != WL_CONNECTED) lastFetchError = makeError(ErrorInfo::Kind::WifiOffline);
  errorOverlayVisible = lastFetchError.title[0] != '\0';
  if (errorOverlayVisible) ScheduleView::drawErrorOverlay(canvas, lastFetchError.title, lastFetchError.detail);
  lastErrorSig = errorOverlayVisible ? ErrorInfo::signature(lastFetchError) : 0;
  drawFrameAndHibernate(canvas.getBuffer(), partial, settings.invert != 0, settings.rotation != 0);
  if (slot->etag[0] && (prefs.getString("jsonEtag", "") == slot->etag || prefs.putString("jsonEtag", slot->etag))) {
    panelView = view;
    panelWeek = cfgWeekOffset;
  }
  pendingPrefetch &= ~(1 << key);
  refreshStatus = errorOverlayVisible ? lastFetchError.title : "Cached schedule shown.";
  Serial.printf("[epd] drew cached view=%s\n", views[view]);
  return true;
}

static void prefetchCachedView(uint8_t key) {
  if (WiFi.status() != WL_CONNECTED) return;
  const bool nextWeek = key == FrameCache::ViewCache::NextWeek;
  const uint8_t view = nextWeek ? 1 : key;
  if (cfgDeviceToken.length() && !hasVerifiedServerTls(cfgServerUrl)) return;
  if (hasVerifiedServerTls(cfgServerUrl)) {
    struct tm clockTime;
    if (!getLocalTime(&clockTime, 0)) return;
  }

  ScopedButtonCapture capture;
  HttpTransport transport;
  if (!transport.begin(buildNativeScheduleUrl(view, nextWeek ? 1 : 0))) return;

  const char* headerKeys[] = { "ETag", "X-Refresh-After", "X-Week-Rollover-After" };
  transport.http.collectHeaders(headerKeys, 3);
  transport.http.setTimeout(4000);
  transport.http.useHTTP10(true);
  transport.http.addHeader("Accept-Encoding", "identity");
  if (cfgDeviceToken.length() > 0) transport.http.addHeader("X-Device-Token", cfgDeviceToken);
  const auto* existing = viewCache.get(key);
  if (existing && existing->etag[0]) transport.http.addHeader("If-None-Match", existing->etag);

  const int code = transport.http.GET();
  if (code == HTTP_CODE_OK || code == HTTP_CODE_NOT_MODIFIED) {
    uint32_t nextSleepSec = DEFAULT_SLEEP_SEC;
    const String refreshHdr = transport.http.header("X-Refresh-After");
    if (refreshHdr.length() > 0) nextSleepSec = clampSleepSec(refreshHdr.toInt());
    const uint32_t ttlSec = settings.intervalSec ? clampSleepSec(settings.intervalSec) : nextSleepSec;
    const uint32_t validUntil = cacheDeadline(ttlSec, transport.http.header("X-Week-Rollover-After").toInt());

    if (code == HTTP_CODE_OK) {
      const int contentLen = transport.http.getSize();
      const bool knownSize = contentLen > 0;
      const bool validSize = contentLen < 0 || (knownSize && contentLen <= static_cast<int>(ScheduleView::MaxPayload));
      WiFiClient* stream = transport.http.getStreamPtr();
      if (validSize && stream != nullptr) {
        const size_t payloadLen = knownSize
          ? (readExactBytes(*stream, frameBuffer, static_cast<size_t>(contentLen), HTTP_TIMEOUT_MS) ? static_cast<size_t>(contentLen) : 0)
          : readBoundedBytes(*stream, frameBuffer, ScheduleView::MaxPayload, HTTP_TIMEOUT_MS);
        if (payloadLen > 0) {
          frameBuffer[payloadLen] = '\0';
          const char* json = reinterpret_cast<const char*>(frameBuffer);
          if (ScheduleView::parsePayload(json, payloadLen, view == 1)) {
            const String newEtag = transport.http.header("ETag");
            viewCache.store(key, json, payloadLen, newEtag.c_str(), validUntil);
            Serial.printf("[cache] prefetched view=%s\n", views[view]);
          }
        }
      }
    } else if (existing && existing->etag[0] && transport.http.header("ETag") == existing->etag) {
      viewCache.touch(key, validUntil);
      Serial.printf("[cache] revalidated view=%s\n", views[view]);
    }
  }
  transport.end();
}

static uint32_t bootLowSince = 0;
static bool menuPendingRedraw = false;
static uint32_t menuDrawDueAt = 0;
static uint32_t tapAckUntil = 0;
static volatile bool captureBootEdges = false;
static volatile SettingsMenu::PressTracker menuBtn;
static volatile SettingsMenu::PressQueue menuPresses;

static void resetButtonInput() {
  noInterrupts();
  captureBootEdges = false;
  menuPresses.clear();
  interrupts();
  bootLowSince = 0;
  menuPendingRedraw = false;
  tapAckUntil = 0;
}

static void ARDUINO_ISR_ATTR onBootButtonChange() {
  if (!captureBootEdges) return;
  const uint32_t now = static_cast<uint32_t>(esp_timer_get_time() / 1000ULL);
  menuBtn.onEdge(digitalRead(BOOT_BUTTON_PIN) == LOW, now, menuPresses);
}

static void beginButtonCapture() {
  noInterrupts();
  const bool isLow = digitalRead(BOOT_BUTTON_PIN) == LOW;
  menuBtn.sync(isLow, isLow && bootLowSince ? bootLowSince : millis());
  captureBootEdges = true;
  interrupts();
}

static void endButtonCapture() {
  noInterrupts();
  captureBootEdges = false;
  bootLowSince = menuBtn.down ? menuBtn.downAt : 0;
  interrupts();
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

  ScopedButtonCapture capture;
  drawFrameAndHibernate(canvas.getBuffer(), partial, menuState.draft.invert != 0, menuState.draft.rotation != 0);
  errorOverlayVisible = false;
  lastErrorSig = 0;
}

static void closeSettingsMenu(bool runClean, bool forceRefresh = false) {
  resetButtonInput();
  const bool viewChanged = menuState.draft.view != settings.view;
  const bool weekChanged = menuState.weekOffset != cfgWeekOffset;
  const bool themeOrRotChanged = (menuState.draft.invert != settings.invert) || (menuState.draft.rotation != settings.rotation);
  const uint32_t prevIntervalSec = settings.intervalSec;
  if (menuState.dirty) {
    if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken,
                          menuState.draft, menuState.weekOffset, menuState.fullOnSwitch, menuState.clockFormat)) {
      const bool clockChanged = menuState.clockFormat != cfgClockFormat;
      settings = menuState.draft;
      cfgWeekOffset = menuState.weekOffset;
      cfgFullOnSwitch = menuState.fullOnSwitch;
      cfgClockFormat = menuState.clockFormat;
      if (clockChanged) viewCache.clear();
      if (viewChanged || weekChanged || themeOrRotChanged || clockChanged) invalidatePanelSchedule();
      if (themeOrRotChanged) panelFrame.invalidate();
      Serial.println("[menu] settings saved");
    } else {
      refreshStatus = "Could not save menu settings.";
      Serial.println("[menu] could not save settings");
    }
  }
  const bool intervalChanged = settings.intervalSec != prevIntervalSec;
  menuState.active = false;
  panelFrame.invalidate();
  if (runClean) cleanScreen();
  if (forceRefresh) viewCache.clear();
  if (!runClean && !forceRefresh && !(intervalChanged && settings.intervalSec == 0) &&
      drawCachedView(settings.view, false)) {
    if (intervalChanged) nextRefreshAt = millis() + clampSleepSec(settings.intervalSec) * 1000;
    return;
  }
  const uint32_t delaySec = ensureWifi()
    ? refreshFrame(forceRefresh, false)
    : failedFetch(makeError(ErrorInfo::Kind::WifiOffline));
  nextRefreshAt = millis() + delaySec * 1000;
}

static void handleBootButton() {
  const uint32_t holdMs = SettingsMenu::holdMs(menuState.active);
  const uint32_t queued = menuPresses.pop();
  const bool down = !queued && digitalRead(BOOT_BUTTON_PIN) == LOW;
  if (down && bootLowSince == 0) bootLowSince = millis();
  const uint32_t held = queued ? queued : (bootLowSince ? millis() - bootLowSince : 0);
  if (held >= SettingsMenu::SetupMs) {
    menuState.active = false;
    resetButtonInput();
    setRgbLed(0, 0, 0);
    startSetupPortal();
    return;
  }
  if (down) {
    if (held >= holdMs) {
      tapAckUntil = 0;
      setRgbLed(0, 0, 20);
    }
    return;
  }
  if (!queued && bootLowSince == 0) return;

  if (!queued) bootLowSince = 0;
  setRgbLed(0, 0, 0);
  if (held < 20) return;

  if (!menuState.active) {
    if (held >= holdMs) {
      menuPendingRedraw = false;
      tapAckUntil = 0;
      SettingsMenu::open(menuState, settings, cfgWeekOffset, cfgFullOnSwitch, cfgClockFormat, millis());
      drawSettingsMenu(false);
    } else {
      DisplaySettings updated = settings;
      updated.view = settings.view == 0 ? 1 : 0;
      if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken, updated, 0, cfgFullOnSwitch, cfgClockFormat)) {
        settings = updated;
        cfgWeekOffset = 0;
        invalidatePanelSchedule();
      } else {
        refreshStatus = "Could not save the display view.";
        Serial.println("[nvs] could not save display view");
        return;
      }
      const bool partial = !cfgFullOnSwitch;
      if (!drawCachedView(settings.view, partial)) {
        const uint32_t delaySec = ensureWifi()
          ? refreshFrame(false, partial)
          : failedFetch(makeError(ErrorInfo::Kind::WifiOffline));
        nextRefreshAt = millis() + delaySec * 1000;
      }
    }
    return;
  }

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
      panelFrame.invalidate();
      drawSettingsMenu(false);
      break;
    case SettingsMenu::Action::RefreshNow:
      closeSettingsMenu(false, true);
      break;
    case SettingsMenu::Action::CleanScreen:
      closeSettingsMenu(true);
      break;
    case SettingsMenu::Action::StartAp:
      if (menuState.dirty && saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgServerUrl, cfgDeviceToken,
                                              menuState.draft, menuState.weekOffset, menuState.fullOnSwitch, menuState.clockFormat)) {
        settings = menuState.draft;
        cfgWeekOffset = menuState.weekOffset;
        cfgFullOnSwitch = menuState.fullOnSwitch;
        cfgClockFormat = menuState.clockFormat;
      }
      menuState.active = false;
      startSetupPortal();
      break;
    case SettingsMenu::Action::Exit:
      closeSettingsMenu(false);
      break;
    default:
      break;
  }
}

void setup() {
  Serial.begin(115200);
  delay(80);
  Serial.printf("\n[boot] tdtu-eink fw=%s\n", FW_VERSION);
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(BOOT_BUTTON_PIN), onBootButtonChange, CHANGE);
  setRgbLed(0, 0, 0);
  if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER) {
    invalidatePanelSchedule();
    lastErrorSig = 0;
  }
  if (!prefs.begin("eink", false)) {
    Serial.println("[nvs] prefs.begin failed");
  } else {
    panelFrame.savedFingerprint = prefs.getULong64(panelFrame.FingerprintKey, 0);
  }
  loadRuntimeConfig();

  if (cfgWifiSsid.length() == 0 || prefs.getBool("setupAp", false)) {
    startSetupPortal();
    return;
  }

  if (ensureWifi()) {
    nextRefreshAt = millis();
  } else {
    if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER) settingsUntil = millis() + 60000;
    nextRefreshAt = millis() + failedFetch(makeError(ErrorInfo::Kind::WifiOffline)) * 1000;
  }
}

void loop() {
  if (!setupApMode) handleBootButton();

  if (setupApMode) {
    dnsServer.processNextRequest();
    settingsServer.handleClient();
    if (static_cast<int32_t>(millis() - setupApDeadline) >= 0) {
      Serial.println("[ap] setup portal timed out, rebooting to retry Wi-Fi");
      prefs.putBool("setupAp", false);
      Serial.flush();
      prefs.end();
      ESP.restart();
    }
    delay(5);
    return;
  }

  if (webServerStarted) settingsServer.handleClient();
  if (setupApMode) return;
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
    const bool forced = forceNextRefresh;
    const bool cached = preferCachedView;
    forceNextRefresh = false;
    preferCachedView = false;
    uint32_t delaySec = 2;
    if (!cached || forced || !drawCachedView(settings.view, !cfgFullOnSwitch)) {
      delaySec = ensureWifi() ? refreshFrame(forced, true) : failedFetch(makeError(ErrorInfo::Kind::WifiOffline));
    }
    nextRefreshAt = millis() + delaySec * 1000;
  }
  if (fetchErrorBlink && !menuState.active && bootLowSince == 0 && tapAckUntil == 0) {
    const uint32_t phase = (millis() - fetchErrorBlinkAt) / 150;
    fetchErrorBlink = phase < 6;
    setRgbLed(fetchErrorBlink && phase % 2 == 0 ? 24 : 0, 0, 0);
  }
  if (bootLowSince != 0 && pendingPrefetch) {
    prefetchDueAt = millis() + 2000;
  }
  if (pendingPrefetch && !menuState.active && !setupApMode && bootLowSince == 0 && menuPresses.empty() &&
      !settings.deepSleep && WiFi.status() == WL_CONNECTED &&
      static_cast<int32_t>(millis() - prefetchDueAt) >= 0) {
    const uint8_t target = static_cast<uint8_t>(__builtin_ctz(pendingPrefetch));
    pendingPrefetch &= ~(1 << target);
    prefetchDueAt = millis() + 2000;
    prefetchCachedView(target);
  }
  if (!menuState.active && settings.deepSleep && !fetchErrorBlink && bootLowSince == 0 &&
      menuPresses.empty() && static_cast<int32_t>(millis() - settingsUntil) >= 0) {
    const uint32_t remaining = sleepSecondsUntil(nextRefreshAt, millis(), MAX_SLEEP_SEC);
    if (remaining) enterDeepSleep(remaining);
  }
  delay(menuState.active ? 2 : 5);
}
