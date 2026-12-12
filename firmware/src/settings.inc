static WebServer settingsServer(80);
static String settingsPassword;
static String formToken;
static uint32_t nextRefreshAt = 0;
static uint32_t settingsUntil = 0;
static const char* refreshStatus = "Waiting for a schedule frame";

struct DisplaySettings {
  uint32_t intervalSec = 0;
  uint8_t view = 0;
  uint8_t deepSleep = 0;
  uint8_t reserved[2] = {};
};

static DisplaySettings settings;
static constexpr const char* views[] = { "agenda", "weekly", "server" };

static String randomToken() {
  char token[33];
  snprintf(token, sizeof(token), "%08lx%08lx%08lx%08lx",
           (unsigned long)esp_random(), (unsigned long)esp_random(),
           (unsigned long)esp_random(), (unsigned long)esp_random());
  return String(token);
}

static bool authorizeSettings() {
  settingsServer.sendHeader("Cache-Control", "no-store");
  settingsServer.sendHeader("X-Frame-Options", "DENY");
  if (settingsServer.authenticate("admin", settingsPassword.c_str())) return true;
  settingsServer.requestAuthentication(DIGEST_AUTH, "TDTU E-Ink");
  return false;
}

static void showSettings() {
  if (!authorizeSettings()) return;
  String page;
  page.reserve(1800);
  page += F(R"HTML(<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TDTU E-Ink settings</title>
<style>body{margin:32px auto;padding:0 16px;max-width:420px;font:16px/1.5 system-ui}
label{display:block;margin:16px 0}select,input,button{font:inherit}button{padding:6px 10px}</style>
<h1>TDTU E-Ink</h1><p role="status">)HTML");
  page += refreshStatus;
  page += F(R"HTML(</p><form method="post" action="/settings">
<input name="token" type="hidden" value=")HTML");
  page += formToken;
  page += F(R"HTML("><label>Display view <select name="view"><option value="agenda")HTML");
  if (settings.view == 0) page += F(" selected");
  page += F(R"HTML(>Agenda</option><option value="weekly")HTML");
  if (settings.view == 1) page += F(" selected");
  page += F(R"HTML(>Weekly calendar</option><option value="server")HTML");
  if (settings.view == 2) page += F(" selected");
  page += F(R"HTML(>Server default</option></select></label>
<label>Refresh interval in minutes <input name="minutes" type="number" min="0" max="480" required value=")HTML");
  page += settings.intervalSec / 60;
  page += F(R"HTML("><br><small>Use 0 to follow the schedule server.</small></label>
<label><input type="checkbox" name="sleep" value="1")HTML");
  if (settings.deepSleep) page += F(" checked");
  page += F(R"HTML(> Deep sleep between refreshes</label>
<p><small>In deep sleep, reset the board to open this page for 60 seconds.</small></p>
<button name="action" value="save">Save and refresh</button>
<button name="action" value="refresh" formnovalidate>Refresh now</button>
</form></html>)HTML");
  settingsServer.send(200, "text/html; charset=utf-8", page);
}

static void updateSettings() {
  if (!authorizeSettings()) return;
  if (settingsServer.arg("token") != formToken) {
    settingsServer.send(403, "text/plain", "Reload the settings page and try again.");
    return;
  }
  const String action = settingsServer.arg("action");
  if (action == "save") {
    const String view = settingsServer.arg("view");
    const String minutes = settingsServer.arg("minutes");
    bool valid = minutes.length() >= 1 && minutes.length() <= 3;
    for (unsigned int i = 0; i < minutes.length() && valid; ++i) {
      valid = minutes[i] >= '0' && minutes[i] <= '9';
    }
    const long seconds = minutes.toInt() * 60;
    if (!valid || (seconds != 0 && clampSleepSec(seconds) != static_cast<uint32_t>(seconds)) ||
        (view != views[0] && view != views[1] && view != views[2])) {
      settingsServer.send(400, "text/plain", "Choose a display view and enter 0 to 480 minutes.");
      return;
    }

    DisplaySettings updated;
    updated.intervalSec = seconds;
    updated.view = view == views[0] ? 0 : view == views[1] ? 1 : 2;
    updated.deepSleep = settingsServer.hasArg("sleep");
    if (memcmp(&updated, &settings, sizeof(settings)) != 0 &&
        prefs.putBytes("display", &updated, sizeof(updated)) != sizeof(updated)) {
      settingsServer.send(500, "text/plain", "Could not save settings.");
      return;
    }
    settings = updated;
  } else if (action != "refresh") {
    settingsServer.send(400, "text/plain", "Unknown action.");
    return;
  }
  nextRefreshAt = millis() + 500;
  settingsUntil = millis() + 60000;
  refreshStatus = "Refresh requested. Reload to check the result.";
  settingsServer.sendHeader("Location", "/");
  settingsServer.send(303, "text/plain", "");
}

static void startSettingsServer() {
  if (prefs.getBytesLength("display") == sizeof(settings)) {
    prefs.getBytes("display", &settings, sizeof(settings));
    if (settings.view > 2) settings.view = 0;
  }
  settingsPassword = prefs.getString("webPassword", "");
  if (settingsPassword.length() == 0) {
    settingsPassword = randomToken();
    if (prefs.putString("webPassword", settingsPassword) == 0) {
      Serial.println("[web] could not save settings password");
      return;
    }
  }
  formToken = randomToken();
  settingsServer.on("/", HTTP_GET, showSettings);
  settingsServer.on("/settings", HTTP_POST, updateSettings);
  settingsServer.begin();
  if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_TIMER) {
    settingsUntil = millis() + 60000;
    Serial.printf("[web] http://%s/ login=admin password=%s\n",
                  WiFi.localIP().toString().c_str(), settingsPassword.c_str());
  }
}
