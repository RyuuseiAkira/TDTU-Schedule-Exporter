// firmware/tdtu_eink/app.h — Standalone ESP32 / GxEPD2 4.2" 400x300 client pulling directly from TDTU Student Mobile API.
#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <LittleFS.h>
#include <esp_random.h>
#include <Preferences.h>
#include <SPI.h>
#include <GxEPD2_BW.h>
#include <Fonts/FreeMonoBold9pt7b.h>
#include <time.h>
#include "schedule_view.h"
#include "schedule_builder.h"
#include "schedule_store.h"
#include "frame_cache.h"
#include "error_info.h"
#include "tdtu_api_client.h"

#ifndef SETUP_AP_SSID
#define SETUP_AP_SSID "TDTU-EInk-Setup"
#endif
#ifndef SETUP_AP_TIMEOUT_MS
#define SETUP_AP_TIMEOUT_MS 300000
#endif
#ifndef BOOT_BUTTON_PIN
#define BOOT_BUTTON_PIN 0
#endif
#ifndef STATUS_LED_ACTIVE_LOW
#define STATUS_LED_ACTIVE_LOW 0
#endif
#ifndef STATUS_LED_PIN
#ifndef RGB_LED_PIN
#define RGB_LED_PIN 48
#endif
#endif
#ifndef WIFI_TX_POWER_DBM
#define WIFI_TX_POWER_DBM 0
#endif
#ifndef API_SYNC_INTERVAL_MIN
#define API_SYNC_INTERVAL_MIN 180
#endif
#ifndef API_WEEKS_TO_COLLECT
#define API_WEEKS_TO_COLLECT 4
#endif
#ifndef IGNORE_ABSENT_DEFAULT
#define IGNORE_ABSENT_DEFAULT 1
#endif
#ifndef HIDE_CODES_DEFAULT
#define HIDE_CODES_DEFAULT "000000"
#endif
#ifndef TDTU_STUDENT_ID
#define TDTU_STUDENT_ID ""
#endif
#ifndef TDTU_PASSWORD
#define TDTU_PASSWORD ""
#endif

static constexpr const char* ScheduleCachePath = "/schedule.json";
static constexpr const char* ScheduleCacheTmpPath = "/schedule.tmp";
static constexpr time_t MinValidEpoch = 1700000000; // Nov 2023

static GxEPD2_BW<EPD_DRIVER_CLASS, EPD_DRIVER_CLASS::HEIGHT / 4> display(
  EPD_DRIVER_CLASS(EPD_PIN_CS, EPD_PIN_DC, EPD_PIN_RST, EPD_PIN_BUSY)
);

static bool errorOverlayVisible = false;
static bool littleFsReady = false;
static TdtuParser::ScheduleStore scheduleStore;
static char refreshStatusBuf[104] = "Waiting for schedule sync";
static char apiSyncWarning[104]{};
static ErrorInfo::Message lastFetchError;
static Preferences prefs;
static FrameCache::PanelFrameState<EPD_BUF_SIZE> panelFrame;
static bool preferCachedView = false;
static RTC_DATA_ATTR uint8_t panelView = 255;
static RTC_DATA_ATTR uint8_t panelWeek = 255;
static RTC_DATA_ATTR uint32_t lastErrorSig = 0;

static uint32_t clampSleepSec(long raw) {
  if (raw < MIN_SLEEP_SEC) return MIN_SLEEP_SEC;
  if (raw > MAX_SLEEP_SEC) return MAX_SLEEP_SEC;
  return static_cast<uint32_t>(raw);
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
  errorOverlayVisible = false;
}

static uint8_t ledR = 0, ledG = 0, ledB = 0;

static void setRgbLed(uint8_t r, uint8_t g, uint8_t b) {
  ledR = r;
  ledG = g;
  ledB = b;
#ifdef STATUS_LED_PIN
  const bool on = (r | g | b) != 0;
  digitalWrite(STATUS_LED_PIN, (on ^ (STATUS_LED_ACTIVE_LOW != 0)) ? HIGH : LOW);
#elif defined(ESP_ARDUINO_VERSION) && defined(ESP_ARDUINO_VERSION_VAL) && \
    ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  rgbLedWrite(RGB_LED_PIN, r, g, b);
#else
  neopixelWrite(RGB_LED_PIN, r, g, b);
#endif
}

static void initStatusLed() {
#ifdef STATUS_LED_PIN
  digitalWrite(STATUS_LED_PIN, STATUS_LED_ACTIVE_LOW ? HIGH : LOW);
  pinMode(STATUS_LED_PIN, OUTPUT);
  ledR = ledG = ledB = 0;
#else
  setRgbLed(0, 0, 0);
#endif
}

static void applyWifiTxPower() {
#if WIFI_TX_POWER_DBM > 0
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
#endif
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

static uint32_t effectiveApiSyncIntervalSec() {
  if (settings.intervalSec >= 900 && settings.intervalSec <= 43200) return settings.intervalSec;
  const uint32_t def = static_cast<uint32_t>(API_SYNC_INTERVAL_MIN) * 60U;
  return def >= 900 ? def : 10800U;
}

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

static ScheduleBuilder::FilterConfig currentFilterConfig() {
  ScheduleBuilder::FilterConfig cfg{};
  cfg.ignoreAbsent = cfgIgnoreAbsent != 0;
  cfg.hideCodes.clear();
  const std::string raw(HIDE_CODES_DEFAULT);
  size_t pos = 0;
  while (pos < raw.size()) {
    size_t comma = raw.find(',', pos);
    std::string tok = TdtuDates::trimStr(raw.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos));
    if (!tok.empty()) cfg.hideCodes.push_back(std::move(tok));
    if (comma == std::string::npos) break;
    pos = comma + 1;
  }
  return cfg;
}

static void loadScheduleCache() {
  if (!littleFsReady || !LittleFS.exists(ScheduleCachePath)) return;
  File f = LittleFS.open(ScheduleCachePath, "r");
  if (!f) return;
  const size_t size = f.size();
  if (size == 0 || size > TdtuApi::MaxResponseBytes) {
    f.close();
    return;
  }
  auto buf = TdtuApi::allocResponseBuf(size + 1);
  if (!buf) { f.close(); return; }
  const size_t got = f.read(buf.get(), size);
  f.close();
  buf.get()[got] = '\0';
  TdtuParser::ScheduleStore loaded;
  if (TdtuParser::deserializeStore(reinterpret_cast<const char*>(buf.get()), got, loaded)) {
    scheduleStore = std::move(loaded);
    Serial.printf("[cache] loaded classes=%u exams=%u lastSync=%lld\n",
                  static_cast<unsigned>(scheduleStore.classes.size()),
                  static_cast<unsigned>(scheduleStore.exams.size()),
                  static_cast<long long>(scheduleStore.lastSyncEpoch));
  } else {
    Serial.println("[cache] ignoring unreadable schedule cache");
  }
}

static void saveScheduleCache(int64_t nowEpochUtc) {
  if (!littleFsReady) return;
  const TdtuDates::LocalTime now = TdtuDates::localTimeFromEpoch(nowEpochUtc);
  const std::string minIso = TdtuDates::offsetCalendarDateStr(TdtuDates::mondayOfIsoStr(now.dateIso), -7);
  const std::string json = TdtuParser::serializeStore(scheduleStore, minIso);
  if (json.empty()) return;
  File f = LittleFS.open(ScheduleCacheTmpPath, "w");
  if (!f) {
    Serial.println("[cache] failed to open tmp file for write");
    return;
  }
  const size_t written = f.write(reinterpret_cast<const uint8_t*>(json.data()), json.size());
  f.close();
  if (written != json.size()) {
    LittleFS.remove(ScheduleCacheTmpPath);
    Serial.println("[cache] short write saving cache");
    return;
  }
  if (!LittleFS.rename(ScheduleCacheTmpPath, ScheduleCachePath)) {
    LittleFS.remove(ScheduleCacheTmpPath);
    Serial.println("[cache] rename failed");
  }
}

static void clearScheduleCache() {
  scheduleStore = {};
  clearBaseSchedule();
  if (littleFsReady && LittleFS.exists(ScheduleCachePath)) {
    LittleFS.remove(ScheduleCachePath);
  }
}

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
  applyWifiTxPower();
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

static bool ensureNtpTime(int64_t& outEpochUtc) {
  time_t now = time(nullptr);
  if (now >= MinValidEpoch) {
    outEpochUtc = static_cast<int64_t>(now);
    return true;
  }
  configTime(TdtuDates::VietnamTzOffsetSec, 0, "time.nist.gov", "pool.ntp.org", "time.google.com");
  const uint32_t start = millis();
  while (millis() - start < 20000) {
    now = time(nullptr);
    if (now >= MinValidEpoch) {
      outEpochUtc = static_cast<int64_t>(now);
      return true;
    }
    delay(200);
  }
  Serial.println("[ntp] time sync failed");
  return false;
}

static void drawFrameAndHibernate(uint8_t* bitmap, bool partial = true, bool invert = false, bool flip180 = false) {
  FrameCache::prepareFrameInPlace(bitmap, EPD_BUF_SIZE, invert, flip180);
  const FrameCache::RefreshMode mode = panelFrame.decide(bitmap, partial);
  if (mode == FrameCache::RefreshMode::Skip) {
    if (!panelFrame.valid) panelFrame.commit(bitmap, FrameCache::RefreshMode::Full);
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
  display.writeImage(bitmap, 0, 0, EPD_WIDTH, EPD_HEIGHT, false, false, false);
  display.refresh(usePartial);
  panelFrame.commit(bitmap, mode);
  display.hibernate();
  SPI.end();
  if (!menuState.active &&
      !panelFrame.saveFingerprint(prefs, FrameCache::fingerprint(bitmap, EPD_BUF_SIZE))) {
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
                                    const char* detailMsg = "", long retryAfterSec = 0) {
  return ErrorInfo::classify(kind, httpCode, detailMsg, retryAfterSec,
                             static_cast<uint32_t>(FAIL_SLEEP_SEC), 15U,
                             static_cast<uint32_t>(MAX_SLEEP_SEC));
}

static bool drawCurrentView(bool partial, int64_t nowEpochUtc, bool overlayError = false) {
  const TdtuDates::LocalTime now = TdtuDates::localTimeFromEpoch(nowEpochUtc);
  const ScheduleBuilder::FilterConfig filter = currentFilterConfig();
  const std::string json = ScheduleBuilder::buildViewJson(
    scheduleStore, now, settings.view == 1, cfgWeekOffset, cfgClockFormat, filter);
  if (json.empty() || json.size() > ScheduleView::MaxPayload) {
    Serial.printf("[view] generated JSON invalid size=%u\n", static_cast<unsigned>(json.size()));
    return false;
  }
  GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
  if (!ScheduleView::draw(canvas, json.c_str(), json.size(), settings.view == 1)) {
    Serial.println("[view] ScheduleView::draw failed");
    return false;
  }
  Serial.printf("[view] %s date=%s classes=%u exams=%u json=%u\n",
                settings.view == 1 ? "weekly" : "agenda",
                now.dateIso,
                static_cast<unsigned>(scheduleStore.classes.size()),
                static_cast<unsigned>(scheduleStore.exams.size()),
                static_cast<unsigned>(json.size()));
  errorOverlayVisible = overlayError && lastFetchError.title[0] != '\0';
  if (errorOverlayVisible) {
    ScheduleView::drawErrorOverlay(canvas, lastFetchError.title, lastFetchError.detail);
  }
  lastErrorSig = errorOverlayVisible ? ErrorInfo::signature(lastFetchError) : 0;
  drawFrameAndHibernate(canvas.getBuffer(), partial, settings.invert != 0, settings.rotation != 0);
  panelView = settings.view;
  panelWeek = cfgWeekOffset;
  return true;
}

static void drawErrorOverlayOnPanel(const ErrorInfo::Message& err) {
  const uint32_t sig = ErrorInfo::signature(err);
  if (!panelFrame.valid && esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER &&
      (sig == lastErrorSig || panelView != 255)) {
    Serial.println("[epd] keeping existing frame after deep sleep");
    return;
  }
  GFXcanvas1 canvas(EPD_WIDTH, EPD_HEIGHT);
  if (!canvas.getBuffer()) {
    Serial.println("[epd] could not allocate error overlay buffer");
    return;
  }
  canvas.fillScreen(ScheduleView::Paper);
  ScheduleView::drawErrorOverlay(canvas, err.title, err.detail);
  drawFrameAndHibernate(canvas.getBuffer(), true, settings.invert != 0, settings.rotation != 0);
  errorOverlayVisible = true;
  lastErrorSig = sig;
}

static uint32_t failedFetch(const ErrorInfo::Message& err, bool redrawFromCache = false, int64_t nowEpochUtc = 0) {
  lastFetchError = err;
  if (err.detail[0]) {
    snprintf(refreshStatusBuf, sizeof(refreshStatusBuf), "%s: %s", err.title, err.detail);
  } else {
    snprintf(refreshStatusBuf, sizeof(refreshStatusBuf), "%s", err.title);
  }
  refreshStatus = refreshStatusBuf;
  Serial.printf("[err] %s | %s (retry=%lus)\n", err.title, err.detail, static_cast<unsigned long>(err.retrySec));
  if (!menuState.active && !setupApMode) {
    if (redrawFromCache && scheduleStore.hasData() && nowEpochUtc >= MinValidEpoch) {
      drawCurrentView(true, nowEpochUtc, true);
    } else {
      drawErrorOverlayOnPanel(err);
    }
  }
  fetchErrorBlinkAt = millis();
  fetchErrorBlink = true;
  return err.retrySec;
}

static uint32_t computeWakeDelaySec(int64_t nowEpochUtc) {
  const TdtuDates::LocalTime now = TdtuDates::localTimeFromEpoch(nowEpochUtc);
  uint32_t wakeSec = ScheduleBuilder::computeNextWakeSec(scheduleStore, now, currentFilterConfig());
  if (!cfgLoginFailed && cfgTdtuUser.length() > 0 && cfgTdtuPass.length() > 0 && scheduleStore.lastSyncEpoch > 0) {
    const int64_t nextSyncEpoch = scheduleStore.lastSyncEpoch + static_cast<int64_t>(effectiveApiSyncIntervalSec());
    const int64_t rem = nextSyncEpoch - nowEpochUtc;
    if (rem <= static_cast<int64_t>(MIN_SLEEP_SEC)) return MIN_SLEEP_SEC;
    if (rem < static_cast<int64_t>(wakeSec)) wakeSec = static_cast<uint32_t>(rem);
  }
  return clampSleepSec(static_cast<long>(wakeSec));
}

static uint32_t refreshFrame(bool forceApiSync = false, bool partial = true) {
  ScopedButtonCapture capture;
  ScopedRgbLed greenLed(forceApiSync, 0, 24, 0);

  time_t rawNow = time(nullptr);
  int64_t nowEpochUtc = static_cast<int64_t>(rawNow);
  bool haveTime = rawNow >= MinValidEpoch;
  const bool hasCreds = cfgTdtuUser.length() > 0 && cfgTdtuPass.length() > 0;

  if (!hasCreds) {
    String msg = "Open ESP web UI to enter TDTU ID";
    if (WiFi.status() == WL_CONNECTED) {
      msg = "Open http://" + WiFi.localIP().toString() + "/ to sign in";
    }
    return failedFetch(makeError(ErrorInfo::Kind::NoCredentials, 0, msg.c_str(), 300));
  }

  const uint32_t syncIntervalSec = effectiveApiSyncIntervalSec();
  bool apiSyncDue = forceApiSync ||
                    (!cfgLoginFailed && (!scheduleStore.hasData() ||
                                         !haveTime ||
                                         (nowEpochUtc - scheduleStore.lastSyncEpoch) >= static_cast<int64_t>(syncIntervalSec)));

  if (!apiSyncDue && haveTime && scheduleStore.hasData()) {
    const bool showErr = cfgLoginFailed != 0 || lastFetchError.title[0] != '\0';
    if (drawCurrentView(partial, nowEpochUtc, showErr)) {
      if (!showErr) refreshStatus = "Cached schedule shown.";
      return computeWakeDelaySec(nowEpochUtc);
    }
    return failedFetch(makeError(ErrorInfo::Kind::InvalidSchedule));
  }

  if (WiFi.status() != WL_CONNECTED && !connectWifi()) {
    if (WiFi.status() != WL_CONNECTED) {
      return failedFetch(makeError(ErrorInfo::Kind::WifiOffline), haveTime, nowEpochUtc);
    }
  }
  if (!webServerStarted) startSettingsServer();

  if (!ensureNtpTime(nowEpochUtc)) {
    return failedFetch(makeError(ErrorInfo::Kind::ClockSyncFailed), false, 0);
  }
  haveTime = true;

  // Re-evaluate apiSyncDue now that NTP time is known.
  if (!forceApiSync && !cfgLoginFailed && scheduleStore.hasData() &&
      (nowEpochUtc - scheduleStore.lastSyncEpoch) < static_cast<int64_t>(syncIntervalSec)) {
    if (drawCurrentView(partial, nowEpochUtc, lastFetchError.title[0] != '\0')) {
      refreshStatus = "Cached schedule shown.";
      return computeWakeDelaySec(nowEpochUtc);
    }
  }

  if (cfgLoginFailed && !forceApiSync) {
    return failedFetch(makeError(ErrorInfo::Kind::AuthFailed, 401, "Auto-login paused. Update web UI."), true, nowEpochUtc);
  }

  Serial.println("[api] starting TDTU Mobile API sync");
  TdtuApi::SyncResult outcome = TdtuApi::syncSchedule(
    cfgTdtuUser.c_str(), cfgTdtuPass.c_str(), cfgDeviceId.c_str(), cfgApiToken.c_str(),
    cfgWeeksToCollect, nowEpochUtc, scheduleStore);

  const String nextToken(outcome.token.c_str());
  if (nextToken != cfgApiToken) {
    cfgApiToken = nextToken;
    if (cfgApiToken.length() > 0) {
      if (prefs.putString("apiToken", cfgApiToken) == 0) {
        Serial.printf("[nvs] failed to save apiToken (len=%u)\n",
                      static_cast<unsigned>(cfgApiToken.length()));
      }
    } else {
      prefs.remove("apiToken");
    }
  }

  if (outcome.authFailed) {
    cfgLoginFailed = 1;
    saveCurrentRuntimeConfig();
    return failedFetch(makeError(ErrorInfo::Kind::AuthFailed, outcome.httpCode,
                                 outcome.errDetail.empty() ? "Login rejected (paused)" : outcome.errDetail.c_str()),
                       true, nowEpochUtc);
  }

  if (!outcome.ok) {
    return failedFetch(makeError(outcome.errKind, outcome.httpCode, outcome.errDetail.c_str()),
                       true, nowEpochUtc);
  }

  if (cfgLoginFailed) {
    cfgLoginFailed = 0;
    saveCurrentRuntimeConfig();
  }
  scheduleStore = std::move(outcome.store);
  saveScheduleCache(nowEpochUtc);
  if (prefs.getString("fwVer", "") != FW_VERSION) {
    prefs.putString("fwVer", FW_VERSION);
  }
  Serial.printf("[sync] ok term=%s (%s)%s raw=%d kept=%d exams=%d (%s)\n",
                outcome.stats.activeTermId.c_str(),
                TdtuDates::asciiClean(outcome.stats.activeTermLabel, 32).c_str(),
                outcome.stats.promoted ? " [promoted]" : "",
                outcome.stats.rawClasses,
                outcome.stats.keptClasses,
                outcome.stats.examCount,
                TdtuDates::asciiClean(outcome.stats.examTermLabel, 32).c_str());
  lastFetchError = {};
  if (fetchErrorBlink) {
    fetchErrorBlink = false;
    setRgbLed(0, 0, 0);
  }
  if (outcome.partialWarning) {
    snprintf(apiSyncWarning, sizeof(apiSyncWarning), "Exams refresh skipped (previous exams kept)");
  } else {
    apiSyncWarning[0] = '\0';
  }
  if (!drawCurrentView(partial, nowEpochUtc, false)) {
    return failedFetch(makeError(ErrorInfo::Kind::InvalidSchedule));
  }
  refreshStatus = "Schedule synced.";
  return computeWakeDelaySec(nowEpochUtc);
}

static bool drawCachedView(bool partial = true) {
  const time_t rawNow = time(nullptr);
  if (rawNow < MinValidEpoch || !scheduleStore.hasData()) return false;
  const bool showErr = cfgLoginFailed != 0 || lastFetchError.title[0] != '\0';
  if (!drawCurrentView(partial, static_cast<int64_t>(rawNow), showErr)) return false;
  if (!showErr) refreshStatus = "Cached schedule shown.";
  return true;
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
  SettingsMenu::draw(canvas, menuState);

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
    if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgTdtuUser, cfgTdtuPass,
                          menuState.draft, menuState.weekOffset, menuState.fullOnSwitch, menuState.clockFormat,
                          cfgIgnoreAbsent, cfgWeeksToCollect, cfgLoginFailed)) {
      const bool clockChanged = menuState.clockFormat != cfgClockFormat;
      settings = menuState.draft;
      cfgWeekOffset = menuState.weekOffset;
      cfgFullOnSwitch = menuState.fullOnSwitch;
      cfgClockFormat = menuState.clockFormat;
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
  if (!runClean && !forceRefresh && !intervalChanged && drawCachedView(false)) {
    nextRefreshAt = millis() + computeWakeDelaySec(static_cast<int64_t>(time(nullptr))) * 1000;
    return;
  }
  const uint32_t delaySec = refreshFrame(forceRefresh, false);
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
      if (saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgTdtuUser, cfgTdtuPass,
                            updated, 0, cfgFullOnSwitch, cfgClockFormat,
                            cfgIgnoreAbsent, cfgWeeksToCollect, cfgLoginFailed)) {
        settings = updated;
        cfgWeekOffset = 0;
        invalidatePanelSchedule();
      } else {
        refreshStatus = "Could not save the display view.";
        Serial.println("[nvs] could not save display view");
        return;
      }
      const bool partial = !cfgFullOnSwitch;
      if (!drawCachedView(partial)) {
        const uint32_t delaySec = refreshFrame(false, partial);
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
      if (menuState.dirty && saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgTdtuUser, cfgTdtuPass,
                                               menuState.draft, menuState.weekOffset, menuState.fullOnSwitch, menuState.clockFormat,
                                               cfgIgnoreAbsent, cfgWeeksToCollect, cfgLoginFailed)) {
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
  Serial.printf("\n[boot] tdtu-eink fw=%s (direct Mobile API)\n", FW_VERSION);
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(BOOT_BUTTON_PIN), onBootButtonChange, CHANGE);
  initStatusLed();
  const bool timerWake = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER;
  if (!timerWake) {
    invalidatePanelSchedule();
    lastErrorSig = 0;
  }
  if (!prefs.begin("eink", false)) {
    Serial.println("[nvs] prefs.begin failed");
  } else {
    panelFrame.savedFingerprint = prefs.getULong64(panelFrame.FingerprintKey, 0);
  }
  littleFsReady = LittleFS.begin(true);
  if (!littleFsReady) Serial.println("[fs] LittleFS mount failed; running RAM-only");
  loadRuntimeConfig();
  if (cfgLoginFailed != 0) {
    lastFetchError = makeError(ErrorInfo::Kind::AuthFailed, 401, "Auto-login paused. Update web UI.");
  }
  loadScheduleCache();

  if (cfgWifiSsid.length() == 0 || prefs.getBool("setupAp", false)) {
    startSetupPortal();
    return;
  }

  const bool fwUpgraded = !cfgLoginFailed && prefs.getString("fwVer", "") != FW_VERSION;
  if (fwUpgraded) {
    forceNextRefresh = true;
  }

  // On timer wake with valid RTC time & fresh cache, skip Wi-Fi association completely.
  const time_t rawNow = time(nullptr);
  const bool cacheFresh = !fwUpgraded && timerWake && settings.deepSleep && rawNow >= MinValidEpoch && scheduleStore.hasData() &&
                          (cfgLoginFailed || (static_cast<int64_t>(rawNow) - scheduleStore.lastSyncEpoch) <
                                             static_cast<int64_t>(effectiveApiSyncIntervalSec()));
  if (cacheFresh) {
    nextRefreshAt = millis();
    return;
  }

  if (ensureWifi()) {
    nextRefreshAt = millis();
  } else {
    if (!timerWake) settingsUntil = millis() + 60000;
    const bool haveTime = rawNow >= MinValidEpoch;
    nextRefreshAt = millis() + failedFetch(makeError(ErrorInfo::Kind::WifiOffline), haveTime, static_cast<int64_t>(rawNow)) * 1000;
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
    if (!cached || forced || !drawCachedView(!cfgFullOnSwitch)) {
      delaySec = refreshFrame(forced, true);
    } else {
      delaySec = computeWakeDelaySec(static_cast<int64_t>(time(nullptr)));
    }
    nextRefreshAt = millis() + delaySec * 1000;
  }
  if (fetchErrorBlink && !menuState.active && bootLowSince == 0 && tapAckUntil == 0) {
    const uint32_t phase = (millis() - fetchErrorBlinkAt) / 150;
    fetchErrorBlink = phase < 6;
    setRgbLed(fetchErrorBlink && phase % 2 == 0 ? 24 : 0, 0, 0);
  }
  if (!menuState.active && settings.deepSleep && !fetchErrorBlink && bootLowSince == 0 &&
      menuPresses.empty() && static_cast<int32_t>(millis() - settingsUntil) >= 0) {
    const uint32_t remaining = sleepSecondsUntil(nextRefreshAt, millis(), MAX_SLEEP_SEC);
    if (remaining) enterDeepSleep(remaining);
  }
  delay(menuState.active ? 2 : 5);
}
