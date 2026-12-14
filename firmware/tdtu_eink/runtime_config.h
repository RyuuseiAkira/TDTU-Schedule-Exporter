#pragma once
#include <stdint.h>
#include <stddef.h>

// The refresh interval was already clamped. Subtract time spent awake in settings.
inline uint32_t sleepSecondsUntil(uint32_t deadline, uint32_t now, uint32_t maximum) {
  const int32_t remaining = static_cast<int32_t>(deadline - now);
  if (remaining <= 0) return 0;
  const uint32_t seconds = (static_cast<uint32_t>(remaining) + 999) / 1000;
  return seconds < maximum ? seconds : maximum;
}

struct DisplaySettings {
  uint32_t intervalSec = 0;
  uint8_t view = 0;
  uint8_t deepSleep = 0;
  uint8_t invert = 0;   // 0 = Light (black on white), 1 = Dark (white on black)
  uint8_t rotation = 0; // 0 = Normal (0 deg), 1 = Flip 180 deg
};

static_assert(sizeof(DisplaySettings) == 8, "DisplaySettings size must stay 8 bytes for NVS compatibility");

struct StoredConfig {
  DisplaySettings display;
  char ssid[33];
  char wifiPass[65];
  char serverUrl[201];
  char deviceToken[129];
  uint8_t weekOffset;
  uint8_t fullOnSwitch;
  uint8_t clockFormat;
};

// Earlier runtime-v1 blobs ended after deviceToken and used a separate weekOff key.
constexpr size_t LegacyConfigSize = offsetof(StoredConfig, weekOffset);
static_assert(LegacyConfigSize == 436, "Preserve existing NVS layout");
static_assert(sizeof(StoredConfig) == 440, "Preserve existing NVS blob size");
static_assert(offsetof(StoredConfig, clockFormat) == 438, "Use an existing zeroed padding byte");

template<typename Storage>
bool readRuntimeBlob(Storage& storage, StoredConfig& config) {
  const size_t length = storage.getBytesLength("runtime-v1");
  if (length != sizeof(config) && length != LegacyConfigSize) return false;
  if (storage.getBytes("runtime-v1", &config, length) != length) return false;
  if (length == LegacyConfigSize) {
    config.weekOffset = storage.getUChar("weekOff", 0);
    config.fullOnSwitch = 0;
  }
  if (config.weekOffset > 2 || config.display.view != 1) config.weekOffset = 0;
  if (config.fullOnSwitch > 1) config.fullOnSwitch = 0;
  if (length == LegacyConfigSize || config.clockFormat != 12) config.clockFormat = 24;
  return config.ssid[32] == '\0' && config.wifiPass[64] == '\0' && config.serverUrl[200] == '\0' &&
    config.deviceToken[128] == '\0' && config.display.view < 3 &&
    config.display.deepSleep <= 1 && config.display.invert <= 1 && config.display.rotation <= 1;
}
