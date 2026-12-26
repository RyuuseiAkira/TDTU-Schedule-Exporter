// firmware/tdtu_eink/settings.h — Runtime NVS config + Setup AP captive portal (http://192.168.1.1) + LAN settings UI.
static WebServer settingsServer(80);
static DNSServer dnsServer;
static String settingsPassword;
static String setupPassword;
static String formToken;
static uint32_t nextRefreshAt = 0;
static bool forceNextRefresh = false;
static uint32_t settingsUntil = 0;
static const char* refreshStatus = "Waiting for schedule sync";

static bool setupApMode = false;
static uint32_t setupApDeadline = 0;
static bool routesReady = false;
static bool webServerStarted = false;

static String cfgWifiSsid;
static String cfgWifiPass;
static String cfgTdtuUser;
static String cfgTdtuPass;
static String cfgApiToken;
static String cfgDeviceId;

#include "runtime_config.h"

static DisplaySettings settings;
static uint8_t cfgWeekOffset = 0;
static uint8_t cfgFullOnSwitch = 0;
static uint8_t cfgClockFormat = 24;
static uint8_t cfgIgnoreAbsent = IGNORE_ABSENT_DEFAULT ? 1 : 0;
static uint8_t cfgWeeksToCollect = API_WEEKS_TO_COLLECT;
static uint8_t cfgLoginFailed = 0;
static constexpr const char* views[] = { "agenda", "weekly" };

static String randomToken();
static void clearScheduleCache();

static bool saveRuntimeConfig(const String& ssid, const String& wifiPass,
                              const String& tdtuUser, const String& tdtuPass,
                              const DisplaySettings& displaySettings,
                              uint8_t weekOffset, uint8_t fullOnSwitch, uint8_t clockFormat,
                              uint8_t ignoreAbsent, uint8_t weeksToCollect, uint8_t loginFailed) {
  StoredConfig config{};
  config.display = displaySettings;
  config.display.view = displaySettings.view > 1 ? 0 : displaySettings.view;
  config.weekOffset = (weekOffset > 2 || config.display.view != 1) ? 0 : weekOffset;
  config.fullOnSwitch = fullOnSwitch ? 1 : 0;
  config.clockFormat = clockFormat == 12 ? 12 : 24;
  config.ignoreAbsent = ignoreAbsent ? 1 : 0;
  config.weeksToCollect = (weeksToCollect < 1 || weeksToCollect > 12) ? 4 : weeksToCollect;
  config.loginFailed = loginFailed ? 1 : 0;
  if (ssid.length() >= sizeof(config.ssid) || wifiPass.length() >= sizeof(config.wifiPass) ||
      tdtuUser.length() >= sizeof(config.tdtuUser) || tdtuPass.length() >= sizeof(config.tdtuPass)) return false;
  ssid.toCharArray(config.ssid, sizeof(config.ssid));
  wifiPass.toCharArray(config.wifiPass, sizeof(config.wifiPass));
  tdtuUser.toCharArray(config.tdtuUser, sizeof(config.tdtuUser));
  tdtuPass.toCharArray(config.tdtuPass, sizeof(config.tdtuPass));
  if (prefs.putBytes(RuntimeConfigKey, &config, sizeof(config)) != sizeof(config)) return false;
  formToken = randomToken();
  return true;
}

static bool saveCurrentRuntimeConfig() {
  return saveRuntimeConfig(cfgWifiSsid, cfgWifiPass, cfgTdtuUser, cfgTdtuPass,
                           settings, cfgWeekOffset, cfgFullOnSwitch, cfgClockFormat,
                           cfgIgnoreAbsent, cfgWeeksToCollect, cfgLoginFailed);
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
  cfgDeviceId = prefs.getString("deviceId", "");
  if (cfgDeviceId.length() < 16) {
    cfgDeviceId = TdtuApi::generateDeviceId();
    prefs.putString("deviceId", cfgDeviceId);
  }
  cfgApiToken = prefs.getString("apiToken", "");

  StoredConfig config{};
  if (readRuntimeBlob(prefs, config)) {
    cfgWeekOffset = config.weekOffset;
    cfgFullOnSwitch = config.fullOnSwitch;
    cfgClockFormat = config.clockFormat;
    cfgIgnoreAbsent = config.ignoreAbsent;
    cfgWeeksToCollect = config.weeksToCollect;
    cfgLoginFailed = config.loginFailed;
    cfgWifiSsid = config.ssid;
    cfgWifiPass = config.wifiPass;
    cfgTdtuUser = config.tdtuUser;
    cfgTdtuPass = config.tdtuPass;
    settings = config.display;
    return;
  }

  cfgFullOnSwitch = 0;
  cfgClockFormat = 24;
  cfgIgnoreAbsent = IGNORE_ABSENT_DEFAULT ? 1 : 0;
  cfgWeeksToCollect = (API_WEEKS_TO_COLLECT >= 1 && API_WEEKS_TO_COLLECT <= 12) ? API_WEEKS_TO_COLLECT : 4;
  cfgLoginFailed = 0;

  String defSsid(WIFI_SSID);
  if (defSsid == "YOUR_WIFI_SSID") defSsid = "";
  String defPass(WIFI_PASS);
  if (defPass == "YOUR_WIFI_PASSWORD") defPass = "";

  cfgWifiSsid = defSsid;
  cfgWifiPass = defPass;
  cfgTdtuUser = String(TDTU_STUDENT_ID);
  cfgTdtuPass = String(TDTU_PASSWORD);
  settings = DisplaySettings{};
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
#ifdef STATUS_LED_PIN
    display.print("LED on = setup active");
#else
    display.print("Red LED = setup active");
#endif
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
  applyWifiTxPower();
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
  page.reserve(2800);
  page += F(R"HTML(<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TDTU E-Ink settings</title>
<style>body{margin:24px auto;padding:0 16px;max-width:440px;font:15px/1.45 system-ui}
label{display:block;margin:12px 0}input[type=text],input[type=password],input[type=number],select{width:100%;box-sizing:border-box;padding:7px 9px;margin-top:4px;font:inherit}
button{padding:7px 12px;font:inherit;margin-right:6px}.warn{color:#9a3412}</style>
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
  if (cfgLoginFailed) {
    page += F("<p class=\"warn\" role=\"status\">Auto sign-in is paused after a rejected login. Re-enter your TDTU password or click Refresh now.</p>");
  } else if (!scheduleStore.mssv.empty()) {
    page += F("<p><small>Account: ");
    if (!scheduleStore.fullName.empty()) {
      page += htmlEscape(String(scheduleStore.fullName.c_str()));
      page += F(" (");
      page += htmlEscape(String(scheduleStore.mssv.c_str()));
      page += F(")");
    } else {
      page += htmlEscape(String(scheduleStore.mssv.c_str()));
    }
    if (!scheduleStore.lastSyncHm.empty()) {
      page += F(" &middot; Last sync ");
      page += htmlEscape(String(scheduleStore.lastSyncHm.c_str()));
    }
    page += F(" &middot; ");
    page += static_cast<unsigned>(scheduleStore.classes.size());
    page += F(" classes, ");
    page += static_cast<unsigned>(scheduleStore.exams.size());
    page += F(" exams</small></p>");
  }
  if (apiSyncWarning[0]) {
    page += F("<p class=\"warn\" role=\"status\">");
    page += htmlEscape(String(apiSyncWarning));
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
<label>TDTU Student ID (MSSV) <input name="tdtuUser" type="text" maxlength="32" autocomplete="username" placeholder="e.g. 52100001" value=")HTML");
  page += htmlEscape(cfgTdtuUser);
  page += F(R"HTML("></label>
<label>TDTU Password <input name="tdtuPass" type="password" maxlength="96" autocomplete="current-password" placeholder=")HTML");
  page += cfgTdtuPass.length() > 0 ? F("Leave blank to keep saved") : F("Enter TDTU password");
  page += F(R"HTML("></label>
<label><input type="checkbox" name="clearCreds" value="1"> Clear saved TDTU credentials &amp; cache</label>
<label>Display view <select name="view"><option value="agenda")HTML");
  if (settings.view == 0) page += F(" selected");
  page += F(R"HTML(>Agenda</option><option value="weekly")HTML");
  if (settings.view == 1) page += F(" selected");
  page += F(R"HTML(>Weekly calendar</option></select></label>
<label>Calendar week <select name="week"><option value="0")HTML");
  if (cfgWeekOffset == 0) page += F(" selected");
  page += F(R"HTML(>This week</option><option value="1")HTML");
  if (cfgWeekOffset == 1) page += F(" selected");
  page += F(R"HTML(>+1 week</option><option value="2")HTML");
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
<label>API sync interval (minutes) <input name="minutes" type="number" min="0" max="720" required value=")HTML");
  page += settings.intervalSec / 60;
  page += F(R"HTML("><br><small>0 = Auto (every )HTML");
  page += API_SYNC_INTERVAL_MIN;
  page += F(R"HTML(m), or 15-720 minutes. Screen still updates on class transitions from cache.</small></label>
<label><input type="checkbox" name="ignoreAbsent" value="1")HTML");
  if (cfgIgnoreAbsent) page += F(" checked");
  page += F(R"HTML(> Hide absent classes (GV bao vang)</label>
<label><input type="checkbox" name="sleep" value="1")HTML");
  if (settings.deepSleep) page += F(" checked");
  page += F(R"HTML(> Deep sleep between refreshes</label>
<label><input type="checkbox" name="fullSwitch" value="1")HTML");
  if (cfgFullOnSwitch) page += F(" checked");
  page += F(R"HTML(> Full screen reset on view switch</label>
<p><small>BOOT: tap to switch Agenda/Weekly, )HTML");
#ifdef STATUS_LED_PIN
  page += F("hold until LED lights (~1s) for Settings Menu, or keep holding (5s) for setup.");
#else
  page += F("hold until blue (~1s) for Settings Menu, or keep holding until red (5s) for setup.");
#endif
  page += F(R"HTML(</small></p>
<p><small>Note: Credentials are stored in ESP32 NVS on this device. Keep this page on your trusted LAN.</small></p>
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
    forceNextRefresh = true;
    preferCachedView = false;
    nextRefreshAt = millis() + 300;
    settingsUntil = millis() + 60000;
    refreshStatus = "API sync requested. Reload to check the result.";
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
  const String newWifiPass = settingsServer.arg("wifiPass");
  String newUser = settingsServer.arg("tdtuUser");
  newUser.trim();
  const String newTdtuPass = settingsServer.arg("tdtuPass");
  const bool clearCreds = settingsServer.hasArg("clearCreds");
  const String view = settingsServer.arg("view");
  const String minutes = settingsServer.arg("minutes");

  if (newSsid.length() == 0 || newSsid.length() > 32 || newWifiPass.length() > 64) {
    settingsServer.send(400, "text/plain", "Enter Wi-Fi SSID (1-32 bytes) and password (<=64 bytes).");
    return;
  }
  if (newUser.length() > 32 || newTdtuPass.length() > 96) {
    settingsServer.send(400, "text/plain", "Student ID must be <=32 chars and password <=96 chars.");
    return;
  }

  bool validMins = minutes.length() >= 1 && minutes.length() <= 3;
  for (unsigned int i = 0; i < minutes.length() && validMins; ++i) {
    validMins = minutes[i] >= '0' && minutes[i] <= '9';
  }
  const long rawMins = minutes.toInt();
  if (!validMins || (rawMins != 0 && (rawMins < 15 || rawMins > 720)) ||
      (view != views[0] && view != views[1])) {
    settingsServer.send(400, "text/plain", "Choose Agenda or Weekly, and enter 0 (Auto) or 15 to 720 minutes.");
    return;
  }

  const String wifiPass = (newWifiPass.length() || newSsid != cfgWifiSsid) ? newWifiPass : cfgWifiPass;
  const String finalUser = clearCreds ? String() : newUser;
  const String finalTdtuPass = clearCreds
    ? String()
    : (newTdtuPass.length() ? newTdtuPass : (newUser == cfgTdtuUser ? cfgTdtuPass : String()));

  const bool wifiChanged = newSsid != cfgWifiSsid || wifiPass != cfgWifiPass;
  const bool credsChanged = clearCreds || finalUser != cfgTdtuUser || finalTdtuPass != cfgTdtuPass;
  const uint8_t rawView = view == views[0] ? 0 : 1;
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
  const uint8_t newIgnoreAbsent = settingsServer.hasArg("ignoreAbsent") ? 1 : 0;
  const uint8_t newLoginFailed = credsChanged ? 0 : cfgLoginFailed;
  const bool viewOrWeekChanged = (newView != settings.view) || (newWeek != cfgWeekOffset);
  const bool themeOrRotChanged = (newInvert != settings.invert) || (newRotation != settings.rotation);
  const bool filterChanged = (newIgnoreAbsent != cfgIgnoreAbsent);

  DisplaySettings updated;
  updated.intervalSec = static_cast<uint32_t>(rawMins * 60);
  updated.view = newView;
  updated.deepSleep = settingsServer.hasArg("sleep");
  updated.invert = newInvert;
  updated.rotation = newRotation;

  if (!saveRuntimeConfig(newSsid, wifiPass, finalUser, finalTdtuPass, updated,
                         newWeek, newFullOnSwitch, newClockFormat,
                         newIgnoreAbsent, cfgWeeksToCollect, newLoginFailed)) {
    settingsServer.send(500, "text/plain", "Could not save settings. Existing settings were kept.");
    return;
  }

  if (clearCreds && cfgApiToken.length() > 0 && WiFi.status() == WL_CONNECTED) {
    TdtuApi::logout(cfgApiToken.c_str(), cfgDeviceId.c_str());
  }

  cfgWifiSsid = newSsid;
  cfgWifiPass = wifiPass;
  cfgTdtuUser = finalUser;
  cfgTdtuPass = finalTdtuPass;
  settings = updated;
  cfgWeekOffset = newWeek;
  cfgFullOnSwitch = newFullOnSwitch;
  cfgClockFormat = newClockFormat;
  cfgIgnoreAbsent = newIgnoreAbsent;
  cfgLoginFailed = newLoginFailed;

  if (credsChanged) {
    cfgApiToken = "";
    prefs.remove("apiToken");
    clearScheduleCache();
    apiSyncWarning[0] = '\0';
    lastFetchError = {};
  }
  if (credsChanged || viewOrWeekChanged || themeOrRotChanged || clockChanged || filterChanged) {
    invalidatePanelSchedule();
  }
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

  preferCachedView = !credsChanged && scheduleStore.hasData();
  forceNextRefresh = credsChanged;
  nextRefreshAt = millis() + 300;
  settingsUntil = millis() + 60000;
  refreshStatus = credsChanged ? "Credentials updated. Syncing schedule..." : "Settings saved. Updating display...";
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
