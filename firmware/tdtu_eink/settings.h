// firmware/tdtu_eink/settings.h — Runtime NVS config + Setup AP captive portal (http://192.168.1.1) + LAN settings UI.
static WebServer settingsServer(80);
static DNSServer dnsServer;
static String settingsPassword;
static String setupPassword;
static String formToken;
static uint32_t nextRefreshAt = 0;
static bool forceNextRefresh = false;
static uint32_t settingsUntil = 0;
static const char* refreshStatus = "Waiting for a schedule frame";

static bool setupApMode = false;
static uint32_t setupApDeadline = 0;
static bool routesReady = false;
static bool webServerStarted = false;

static String cfgWifiSsid;
static String cfgWifiPass;
static String cfgServerUrl;
static String cfgDeviceToken;

#include "runtime_config.h"

static DisplaySettings settings;
static uint8_t cfgWeekOffset = 0;
static uint8_t cfgFullOnSwitch = 0;
static uint8_t cfgClockFormat = 24;
static constexpr const char* views[] = { "agenda", "weekly", "server" };

static String randomToken();

static bool saveRuntimeConfig(const String& ssid, const String& wifiPass, const String& serverUrl,
                              const String& deviceToken, const DisplaySettings& displaySettings,
                              uint8_t weekOffset, uint8_t fullOnSwitch, uint8_t clockFormat) {
  StoredConfig config{};
  memset(&config, 0, sizeof(config));
  config.display = displaySettings;
  config.weekOffset = weekOffset;
  config.fullOnSwitch = fullOnSwitch ? 1 : 0;
  config.clockFormat = clockFormat;
  if (ssid.length() >= sizeof(config.ssid) || wifiPass.length() >= sizeof(config.wifiPass) ||
      serverUrl.length() >= sizeof(config.serverUrl) || deviceToken.length() >= sizeof(config.deviceToken)) return false;
  ssid.toCharArray(config.ssid, sizeof(config.ssid));
  wifiPass.toCharArray(config.wifiPass, sizeof(config.wifiPass));
  serverUrl.toCharArray(config.serverUrl, sizeof(config.serverUrl));
  deviceToken.toCharArray(config.deviceToken, sizeof(config.deviceToken));
  if (prefs.putBytes("runtime-v1", &config, sizeof(config)) != sizeof(config)) return false;
  formToken = randomToken();
  return true;
}

static String randomToken() {
  char token[33];
  snprintf(token, sizeof(token), "%08lx%08lx%08lx%08lx",
           (unsigned long)esp_random(), (unsigned long)esp_random(),
           (unsigned long)esp_random(), (unsigned long)esp_random());
  return String(token);
}

static String htmlEscape(const String& src) {
  String out;
  out.reserve(src.length() + 12);
  for (size_t i = 0; i < src.length(); ++i) {
    char c = src[i];
    if (c == '&') out += F("&amp;");
    else if (c == '<') out += F("&lt;");
    else if (c == '>') out += F("&gt;");
    else if (c == '"') out += F("&quot;");
    else if (c == '\'') out += F("&#39;");
    else out += c;
  }
  return out;
}

static void touchApDeadline() {
  if (setupApMode) setupApDeadline = millis() + SETUP_AP_TIMEOUT_MS;
}

static void loadRuntimeConfig() {
  StoredConfig config{};
  if (readRuntimeBlob(prefs, config)) {
    cfgWeekOffset = config.weekOffset;
    cfgFullOnSwitch = config.fullOnSwitch;
    cfgClockFormat = config.clockFormat;
    cfgWifiSsid = config.ssid;
    cfgWifiPass = config.wifiPass;
    cfgServerUrl = config.serverUrl;
    cfgDeviceToken = config.deviceToken;
    settings = config.display;
    return;
  }

  cfgFullOnSwitch = 0;
  cfgClockFormat = 24;

  String defSsid(WIFI_SSID);
  if (defSsid == "YOUR_WIFI_SSID") defSsid = "";
  String defPass(WIFI_PASS);
  if (defPass == "YOUR_WIFI_PASSWORD") defPass = "";

  cfgWifiSsid = prefs.getString("wifiSsid", defSsid);
  cfgWifiPass = prefs.getString("wifiPass", defPass);
  cfgServerUrl = prefs.getString("serverUrl", SERVER_BASE_URL);
  cfgDeviceToken = prefs.getString("devToken", DEVICE_TOKEN);

  if (prefs.getBytesLength("display") == sizeof(settings)) {
    prefs.getBytes("display", &settings, sizeof(settings));
    cfgWeekOffset = prefs.getUChar("weekOff", 0);
    if (cfgWeekOffset > 2 || settings.view != 1) cfgWeekOffset = 0;
    if (settings.view > 2) settings.view = 0;
    if (settings.invert > 1) settings.invert = 0;
    if (settings.rotation > 1) settings.rotation = 0;
  }
}

static void drawSetupPortalScreen() {
  clearPanelFingerprint();
  invalidatePanelSchedule();
  panelFrame.invalidate();
  clearBaseSchedule();
  lastErrorSig = 0;
  SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);
  display.init(115200, true, 2, false);
  display.setRotation(settings.rotation ? 2 : 0);
  display.setFullWindow();
  display.firstPage();
  do {
    display.fillScreen(GxEPD_WHITE);
    display.drawRect(8, 8, display.width() - 16, display.height() - 16, GxEPD_BLACK);
    display.fillRect(8, 8, display.width() - 16, 40, GxEPD_BLACK);

    display.setFont(&FreeMonoBold9pt7b);
    display.setTextSize(1);
    display.setTextColor(GxEPD_WHITE);
    display.setCursor(22, 33);
    display.print("TDTU E-Ink Wi-Fi Setup");

    display.setTextColor(GxEPD_BLACK);
    display.setCursor(24, 88);
    display.print("1. Join Wi-Fi:");
    display.setCursor(36, 114);
    display.print("SSID: ");
    display.print(SETUP_AP_SSID);
    display.setCursor(36, 138);
    display.print("Pass: ");
    display.print(setupPassword);

    display.setCursor(24, 184);
    display.print("2. Open in browser:");
    display.setCursor(36, 210);
    display.print("http://192.168.1.1");
    display.setCursor(24, 237);
    display.print("Login: admin / same pass");

    display.setCursor(24, 260);
    display.print("Red LED = setup active");
  } while (display.nextPage());
  display.hibernate();
  SPI.end();
}

static bool authorizeSettings() {
  settingsServer.sendHeader("Cache-Control", "no-store");
  settingsServer.sendHeader("X-Frame-Options", "DENY");
  const String& password = setupApMode ? setupPassword : settingsPassword;
  if (password.length() && settingsServer.authenticate("admin", password.c_str())) return true;
  // Captive-portal OS probes hit GET / unauthenticated and clobber WebServer's single Digest nonce; Setup AP is already WPA2-protected by setupPassword.
  settingsServer.requestAuthentication(setupApMode ? BASIC_AUTH : DIGEST_AUTH,
                                       setupApMode ? "TDTU E-Ink Setup" : "TDTU E-Ink");
  return false;
}

static void showSettings();
static void handleSettingsPost();
static void handleStartApPost();

static void registerRoutes() {
  if (routesReady) return;
  settingsServer.on("/", HTTP_GET, showSettings);
  settingsServer.on("/settings", HTTP_POST, handleSettingsPost);
  settingsServer.on("/ap", HTTP_POST, handleStartApPost);
  settingsServer.on("/favicon.ico", HTTP_GET, []() { settingsServer.send(204); });
  settingsServer.onNotFound([]() {
    if (setupApMode) {
      settingsServer.sendHeader("Location", "http://192.168.1.1/");
      settingsServer.send(302, "text/plain", "");
    } else {
      settingsServer.send(404, "text/plain", "Not found");
    }
  });
  routesReady = true;
}

static void startSetupPortal() {
  Serial.println("[ap] starting setup portal at http://192.168.1.1");
  if (!prefs.getBool("setupAp", false)) prefs.putBool("setupAp", true);
  WiFi.disconnect(false, false);
  delay(100);
  WiFi.mode(WIFI_AP);
  IPAddress apIp(192, 168, 1, 1);
  setupPassword = randomToken().substring(0, 8);
  if (setupPassword.length() != 8 || !WiFi.softAPConfig(apIp, apIp, IPAddress(255, 255, 255, 0)) ||
      !WiFi.softAP(SETUP_AP_SSID, setupPassword.c_str())) {
    Serial.println("[ap] setup hotspot could not start, retrying");
    delay(5000);
    ESP.restart();
    return;
  }

  dnsServer.stop();
  dnsServer.start(53, "*", apIp);

  formToken = randomToken();
  resetButtonInput();
  setupApMode = true;
  touchApDeadline();
  refreshStatus = "Setup AP active at http://192.168.1.1";

  registerRoutes();
  settingsServer.begin();
  setRgbLed(24, 0, 0);
  drawSetupPortalScreen();
}

static void showSettings() {
  if (!authorizeSettings()) return;
  touchApDeadline();
  if (!setupApMode) settingsUntil = millis() + 60000;
  String page;
  page.reserve(2400);
  page += F(R"HTML(<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TDTU E-Ink settings</title>
<style>body{margin:24px auto;padding:0 16px;max-width:440px;font:15px/1.45 system-ui}
label{display:block;margin:12px 0}input[type=text],input[type=password],input[type=url],input[type=number],select{width:100%;box-sizing:border-box;padding:7px 9px;margin-top:4px;font:inherit}
button{padding:7px 12px;font:inherit;margin-right:6px}</style>
<h1>TDTU E-Ink</h1><p><b>)HTML");
  if (setupApMode) {
    page += F("Setup AP (192.168.1.1)");
  } else {
    page += F("Connected: ");
    page += WiFi.localIP().toString();
  }
  page += F(R"HTML(</b></p><p role="status">)HTML");
  page += htmlEscape(String(refreshStatus));
  page += F("</p>");
  if (serverSyncWarning[0]) {
    page += F("<p role=\"status\">");
    page += htmlEscape(String(serverSyncWarning));
    page += F("</p>");
  }
  page += F(R"HTML(<form method="post" action="/settings">
<input name="token" type="hidden" value=")HTML");
  page += formToken;
  page += F(R"HTML("><label>Wi-Fi SSID (2.4 GHz) <input name="ssid" type="text" maxlength="32" required value=")HTML");
  page += htmlEscape(cfgWifiSsid);
  page += F(R"HTML("></label>
<label>Wi-Fi Password <input name="wifiPass" type="password" maxlength="64" placeholder=")HTML");
  page += cfgWifiPass.length() > 0 ? F("Leave blank to keep saved") : F("Enter Wi-Fi password");
  page += F(R"HTML("></label>
<label>Server Base URL <input name="serverUrl" type="url" maxlength="200" required placeholder="https://eink.example.com" value=")HTML");
  page += htmlEscape(cfgServerUrl);
  page += F(R"HTML("></label>
<label>Device Token <input name="deviceToken" type="password" maxlength="128" placeholder=")HTML");
  page += cfgDeviceToken.length() > 0 ? F("Leave blank to keep saved") : F("Optional X-Device-Token");
  page += F(R"HTML("></label>
<label><input type="checkbox" name="clearToken" value="1"> Clear saved device token</label>
<label>Display view <select name="view"><option value="agenda")HTML");
  if (settings.view == 0) page += F(" selected");
  page += F(R"HTML(>Agenda</option><option value="weekly")HTML");
  if (settings.view == 1) page += F(" selected");
  page += F(R"HTML(>Weekly calendar</option><option value="server")HTML");
  if (settings.view == 2) page += F(" selected");
  page += F(R"HTML(>Server default</option></select></label>
<label>Calendar week <select name="week"><option value="0")HTML");
  if (cfgWeekOffset == 0) page += F(" selected");
  page += F(R"HTML(>This week</option><option value="1")HTML");
  if (cfgWeekOffset == 1) page += F(" selected");
  page += F(R"HTML(>Next week</option><option value="2")HTML");
  if (cfgWeekOffset == 2) page += F(" selected");
  page += F(R"HTML(>+2 weeks</option></select></label>
<label>Theme <select name="invert"><option value="0")HTML");
  if (!settings.invert) page += F(" selected");
  page += F(R"HTML(>Light (Black on White)</option><option value="1")HTML");
  if (settings.invert) page += F(" selected");
  page += F(R"HTML(>Dark (White on Black)</option></select></label>
<label>Orientation <select name="rotation"><option value="0")HTML");
  if (!settings.rotation) page += F(" selected");
  page += F(R"HTML(>Normal (0 deg)</option><option value="1")HTML");
  if (settings.rotation) page += F(" selected");
  page += F(R"HTML(>Flip 180 deg</option></select></label>
<label>Clock format <select name="clock"><option value="24")HTML");
  if (cfgClockFormat == 24) page += F(" selected");
  page += F(R"HTML(>24h</option><option value="12")HTML");
  if (cfgClockFormat == 12) page += F(" selected");
  page += F(R"HTML(>12h</option></select></label>
<label>Refresh interval in minutes <input name="minutes" type="number" min="0" max="480" required value=")HTML");
  page += settings.intervalSec / 60;
  page += F(R"HTML("><br><small>0 = follow server X-Refresh-After.</small></label>
<label><input type="checkbox" name="sleep" value="1")HTML");
  if (settings.deepSleep) page += F(" checked");
  page += F(R"HTML(> Deep sleep between refreshes</label>
<label><input type="checkbox" name="fullSwitch" value="1")HTML");
  if (cfgFullOnSwitch) page += F(" checked");
  page += F(R"HTML(> Full screen reset on view switch</label>
<p><small>BOOT: tap to switch Agenda/Weekly, hold until blue (~1s) for Settings Menu, or keep holding until red (5s) for setup.</small></p>
<button name="action" value="save">)HTML");
  page += setupApMode ? F("Save &amp; Connect") : F("Save &amp; Refresh");
  page += F("</button>");
  if (!setupApMode) {
    page += F(R"HTML(<button name="action" value="refresh" formnovalidate>Refresh now</button>)HTML");
  }
  page += F("</form>");
  if (!setupApMode) {
    page += F(R"HTML(<form method="post" action="/ap" style="margin-top:12px"><input name="token" type="hidden" value=")HTML");
    page += formToken;
    page += F(R"HTML("><button type="submit">Start Setup AP (192.168.1.1)</button></form>)HTML");
  }
  page += F("</html>");
  settingsServer.send(200, "text/html; charset=utf-8", page);
}

static void handleSettingsPost() {
  if (!authorizeSettings()) return;
  touchApDeadline();
  if (!formToken.length() || settingsServer.arg("token") != formToken) {
    settingsServer.send(403, "text/plain", "Reload the settings page and try again.");
    return;
  }

  if (menuState.active && !setupApMode) {
    settingsServer.send(409, "text/plain", "Close the on-device menu and reload this page before saving.");
    return;
  }
  const String action = settingsServer.arg("action");
  if (action == "refresh" && !setupApMode) {
    viewCache.clear();
    forceNextRefresh = true;
    nextRefreshAt = millis() + 300;
    settingsUntil = millis() + 60000;
    refreshStatus = "Refresh requested. Reload to check the result.";
    settingsServer.sendHeader("Location", "/");
    settingsServer.send(303, "text/plain", "");
    return;
  }
  if (action != "save") {
    settingsServer.send(400, "text/plain", "Unknown action.");
    return;
  }

  String newSsid = settingsServer.arg("ssid");
  newSsid.trim();
  const String newPass = settingsServer.arg("wifiPass");
  String newUrl = settingsServer.arg("serverUrl");
  newUrl.trim();
  while (newUrl.endsWith("/")) newUrl.remove(newUrl.length() - 1);
  const String newToken = settingsServer.arg("deviceToken");
  const bool clearToken = settingsServer.hasArg("clearToken");
  const String view = settingsServer.arg("view");
  const String minutes = settingsServer.arg("minutes");

  if (newSsid.length() == 0 || newSsid.length() > 32 || newPass.length() > 64) {
    settingsServer.send(400, "text/plain", "Enter Wi-Fi SSID (1-32 bytes) and password (<=64 bytes).");
    return;
  }
  if (newUrl.length() == 0 || newUrl.length() > 200 ||
      (!startsWithIgnoreCase(newUrl, "http://") && !startsWithIgnoreCase(newUrl, "https://"))) {
    settingsServer.send(400, "text/plain", "Server URL must start with http:// or https:// (<=200 chars).");
    return;
  }
  if (newToken.length() > 128) {
    settingsServer.send(400, "text/plain", "Device token must be <=128 chars.");
    return;
  }

  bool validMins = minutes.length() >= 1 && minutes.length() <= 3;
  for (unsigned int i = 0; i < minutes.length() && validMins; ++i) {
    validMins = minutes[i] >= '0' && minutes[i] <= '9';
  }
  const long seconds = minutes.toInt() * 60;
  if (!validMins || (seconds != 0 && clampSleepSec(seconds) != static_cast<uint32_t>(seconds)) ||
      (view != views[0] && view != views[1] && view != views[2])) {
    settingsServer.send(400, "text/plain", "Choose a display view and enter 0 to 480 minutes.");
    return;
  }

  const String wifiPass = newPass.length() || newSsid != cfgWifiSsid ? newPass : cfgWifiPass;
  const String token = clearToken ? String() : (newToken.length() ? newToken : cfgDeviceToken);
  if (token.length() && !hasVerifiedServerTls(newUrl)) {
    settingsServer.send(400, "text/plain", "The device token requires an HTTPS URL and SERVER_ROOT_CA.");
    return;
  }
  const bool wifiChanged = newSsid != cfgWifiSsid || wifiPass != cfgWifiPass;
  const uint8_t rawView = view == views[0] ? 0 : view == views[1] ? 1 : 2;
  const String weekArg = settingsServer.arg("week");
  const String invertArg = settingsServer.arg("invert");
  const String rotArg = settingsServer.arg("rotation");
  const String clockArg = settingsServer.arg("clock");
  if (settingsServer.hasArg("clock") && clockArg != "12" && clockArg != "24") {
    settingsServer.send(400, "text/plain", "Choose 12h or 24h clock format.");
    return;
  }
  const uint8_t newClockFormat = clockArg.length() ? clockArg.toInt() : cfgClockFormat;
  const bool clockChanged = newClockFormat != cfgClockFormat;
  if ((weekArg != "0" && weekArg != "1" && weekArg != "2") ||
      (invertArg != "0" && invertArg != "1") || (rotArg != "0" && rotArg != "1")) {
    settingsServer.send(400, "text/plain", "Choose a valid week, theme, and orientation.");
    return;
  }
  uint8_t newWeek = weekArg == "1" ? 1 : weekArg == "2" ? 2 : 0;
  uint8_t newView = rawView;
  if (newWeek != cfgWeekOffset && newWeek > 0) newView = 1;
  else if (newView != 1) newWeek = 0;
  const uint8_t newInvert = invertArg == "1" ? 1 : 0;
  const uint8_t newRotation = rotArg == "1" ? 1 : 0;
  const uint8_t newFullOnSwitch = settingsServer.hasArg("fullSwitch") ? 1 : 0;
  const bool viewOrWeekChanged = (newView != settings.view) || (newWeek != cfgWeekOffset);
  const bool themeOrRotChanged = (newInvert != settings.invert) || (newRotation != settings.rotation);
  const bool invalidateEtag = (newUrl != cfgServerUrl) || viewOrWeekChanged || themeOrRotChanged || clockChanged;

  DisplaySettings updated;
  updated.intervalSec = static_cast<uint32_t>(seconds);
  updated.view = newView;
  updated.deepSleep = settingsServer.hasArg("sleep");
  updated.invert = newInvert;
  updated.rotation = newRotation;
  if (!saveRuntimeConfig(newSsid, wifiPass, newUrl, token, updated, newWeek, newFullOnSwitch, newClockFormat)) {
    settingsServer.send(500, "text/plain", "Could not save settings. Existing settings were kept.");
    return;
  }
  const bool serverChanged = newUrl != cfgServerUrl || token != cfgDeviceToken;
  cfgWifiSsid = newSsid;
  cfgWifiPass = wifiPass;
  cfgServerUrl = newUrl;
  cfgDeviceToken = token;
  settings = updated;
  cfgWeekOffset = newWeek;
  cfgFullOnSwitch = newFullOnSwitch;
  cfgClockFormat = newClockFormat;
  if (serverChanged || clockChanged) {
    viewCache.clear();
    pendingPrefetch = 0;
  }
  if (serverChanged) {
    serverSyncWarning[0] = '\0';
    lastFetchError = {};
  }
  if (invalidateEtag || serverChanged) invalidatePanelSchedule();
  if (themeOrRotChanged || (newFullOnSwitch && viewOrWeekChanged)) panelFrame.invalidate();

  if (setupApMode || wifiChanged) {
    if (setupApMode) prefs.putBool("setupAp", false);
    settingsServer.send(200, "text/html; charset=utf-8",
      F("<!doctype html><meta charset='utf-8'><body style='font:16px system-ui;margin:32px'>"
        "<h2>Saved!</h2><p>Rebooting and connecting to Wi-Fi...</p></body>"));
    delay(800);
    prefs.end();
    ESP.restart();
    return;
  }

  preferCachedView = viewOrWeekChanged && !serverChanged && !clockChanged;
  forceNextRefresh = !preferCachedView;
  nextRefreshAt = millis() + 300;
  settingsUntil = millis() + 60000;
  refreshStatus = "Settings saved. Refreshing schedule...";
  settingsServer.sendHeader("Location", "/");
  settingsServer.send(303, "text/plain", "");
}

static void handleStartApPost() {
  if (!authorizeSettings()) return;
  if (!formToken.length() || settingsServer.arg("token") != formToken) {
    settingsServer.send(403, "text/plain", "Reload the settings page and try again.");
    return;
  }
  if (menuState.active || setupApMode) {
    settingsServer.send(409, "text/plain", "Close the on-device menu or finish the active setup first.");
    return;
  }
  settingsServer.send(200, "text/html; charset=utf-8",
    F("<!doctype html><meta charset='utf-8'><body style='font:16px system-ui;margin:32px'>"
      "<h2>Setup AP Starting</h2><p>Join <b>" SETUP_AP_SSID "</b> and open <b>http://192.168.1.1</b>.</p></body>"));
  delay(400);
  startSetupPortal();
}

static void startSettingsServer() {
  settingsPassword = prefs.getString("webPassword", "");
  if (settingsPassword.length() == 0) {
    settingsPassword = randomToken();
    if (prefs.putString("webPassword", settingsPassword) == 0) {
      Serial.println("[web] could not save settings password");
      return;
    }
  }
  formToken = randomToken();
  registerRoutes();
  settingsServer.begin();
  webServerStarted = true;
  if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER) {
    settingsUntil = millis() + 60000;
    Serial.printf("[web] http://%s/ login=admin password=%s\n",
                  WiFi.localIP().toString().c_str(), settingsPassword.c_str());
  }
}
