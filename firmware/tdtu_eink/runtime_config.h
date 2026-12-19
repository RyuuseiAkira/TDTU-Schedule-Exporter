// firmware/tdtu_eink/runtime_config.h — Runtime NVS config schema (v2, direct TDTU Mobile API).
#pragma once
#include <stddef.h>
#include <stdint.h>

// Subtract time spent awake in settings from the sleep deadline.
inline uint32_t sleepSecondsUntil(uint32_t deadline, uint32_t now, uint32_t maximum) {
  const int32_t remaining = static_cast<int32_t>(deadline - now);
  if (remaining <= 0) return 0;
  const uint32_t seconds = (static_cast<uint32_t>(remaining) + 999) / 1000;
  return seconds < maximum ? seconds : maximum;
}

struct DisplaySettings {
  uint32_t intervalSec = 0; // API sync interval: 0 = Auto (180m), or fixed 900..43200s
  uint8_t view = 0;         // 0 = Agenda, 1 = Weekly
  uint8_t deepSleep = 0;    // 0 = stay on Wi-Fi, 1 = deep sleep between wakes
  uint8_t invert = 0;       // 0 = Light (black on white), 1 = Dark (white on black)
  uint8_t rotation = 0;     // 0 = Normal (0 deg), 1 = Flip 180 deg
};

static_assert(sizeof(DisplaySettings) == 8, "DisplaySettings size must stay 8 bytes");

struct StoredConfig {
  DisplaySettings display;
  char ssid[33];
  char wifiPass[65];
  char tdtuUser[33];
  char tdtuPass[97];
  uint8_t weekOffset;     // 0 = this week, 1 = next week, 2 = +2 weeks
  uint8_t fullOnSwitch;   // 0 = partial on view switch, 1 = full clean
  uint8_t clockFormat;    // 24 or 12
  uint8_t ignoreAbsent;   // 1 = hide GV bao vang classes (default)
  uint8_t weeksToCollect; // 1..12 (default 4)
  uint8_t loginFailed;    // 1 = anti-lockout fuse tripped (stops auto-relogin)
  uint8_t reserved[2];
};

static constexpr const char* RuntimeConfigKey = "runtime-v2";

template<typename Storage>
bool readRuntimeBlob(Storage& storage, StoredConfig& config) {
  const size_t length = storage.getBytesLength(RuntimeConfigKey);
  if (length != sizeof(config)) return false;
  if (storage.getBytes(RuntimeConfigKey, &config, length) != length) return false;
  if (config.display.view > 1) config.display.view = 0;
  if (config.weekOffset > 2 || config.display.view != 1) config.weekOffset = 0;
  if (config.fullOnSwitch > 1) config.fullOnSwitch = 0;
  if (config.clockFormat != 12) config.clockFormat = 24;
  if (config.ignoreAbsent > 1) config.ignoreAbsent = 1;
  if (config.weeksToCollect < 1 || config.weeksToCollect > 12) config.weeksToCollect = 4;
  if (config.loginFailed > 1) config.loginFailed = 0;
  return config.ssid[32] == '\0' && config.wifiPass[64] == '\0' &&
         config.tdtuUser[32] == '\0' && config.tdtuPass[96] == '\0' &&
         config.display.deepSleep <= 1 && config.display.invert <= 1 && config.display.rotation <= 1;
}
