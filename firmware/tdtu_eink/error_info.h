// firmware/tdtu_eink/error_info.h — Error classification and ASCII sanitization for direct TDTU Mobile API mode.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "menu_input.h"

namespace ErrorInfo {
enum class Kind : uint8_t {
  WifiOffline,
  NoCredentials,
  AuthFailed,
  TlsRequired,
  ClockSyncFailed,
  HttpTransport,
  HttpStatus,
  ApiTooLarge,
  ApiError,
  InvalidSchedule,
  DisplayStorage
};

struct Message {
  char title[32]{};
  char detail[68]{};
  uint32_t retrySec = 0;
};

inline void copyText(char* dst, size_t dstSize, const char* src) {
  if (!dst || dstSize == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  snprintf(dst, dstSize, "%s", src);
}

inline void sanitizeAscii(char* dst, size_t dstSize, const char* src) {
  if (!dst || dstSize == 0) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }

  size_t out = 0;
  bool pendingSpace = false;
  for (const unsigned char* p = reinterpret_cast<const unsigned char*>(src); *p && out + 1 < dstSize; ++p) {
    const unsigned char c = *p;
    if (c < 0x20 || c > 0x7E || c == ' ') {
      if (out > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      if (out + 2 >= dstSize) break;
      dst[out++] = ' ';
      pendingSpace = false;
    }
    dst[out++] = static_cast<char>(c);
  }
  dst[out] = '\0';
}

inline uint32_t clampRetrySec(long retryAfterHeader, uint32_t fallbackSec, uint32_t minSec, uint32_t maxSec) {
  const uint32_t base = (retryAfterHeader > 0) ? static_cast<uint32_t>(retryAfterHeader) : fallbackSec;
  if (base < minSec) return minSec;
  if (base > maxSec) return maxSec;
  return base;
}

inline Message classify(Kind kind, int httpCode, const char* detailMsg,
                        long retryAfterSec, uint32_t defaultFailSec, uint32_t minSec, uint32_t maxSec) {
  Message out{};
  char cleanMsg[68]{};
  sanitizeAscii(cleanMsg, sizeof(cleanMsg), detailMsg);
  uint32_t fallbackSec = defaultFailSec;

  switch (kind) {
    case Kind::WifiOffline:
      copyText(out.title, sizeof(out.title), "WIFI OFFLINE");
      snprintf(out.detail, sizeof(out.detail), "Press RST to retry. Hold BOOT %lus for Wi-Fi setup.",
               static_cast<unsigned long>(SettingsMenu::SetupMs / 1000));
      break;
    case Kind::NoCredentials:
      copyText(out.title, sizeof(out.title), "SETUP REQUIRED");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Open ESP web UI to enter TDTU ID");
      break;
    case Kind::AuthFailed:
      copyText(out.title, sizeof(out.title), "LOGIN FAILED");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Update TDTU ID/pass in web UI");
      fallbackSec = maxSec;
      break;
    case Kind::TlsRequired:
      copyText(out.title, sizeof(out.title), "HTTPS REQUIRED");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "API URL must use verified HTTPS");
      break;
    case Kind::ClockSyncFailed:
      copyText(out.title, sizeof(out.title), "TIME SYNC FAILED");
      copyText(out.detail, sizeof(out.detail), "NTP clock sync needed for HTTPS");
      break;
    case Kind::HttpTransport:
      if (httpCode == -11) {
        copyText(out.title, sizeof(out.title), "API TIMEOUT");
        copyText(out.detail, sizeof(out.detail), "TDTU API did not reply in time");
      } else if (httpCode == -1) {
        copyText(out.title, sizeof(out.title), "API UNREACHABLE");
        copyText(out.detail, sizeof(out.detail), "Check Wi-Fi or TDTU API status");
      } else {
        copyText(out.title, sizeof(out.title), "CONNECTION ERROR");
        snprintf(out.detail, sizeof(out.detail), "HTTP error %d", httpCode);
      }
      break;
    case Kind::HttpStatus:
      copyText(out.title, sizeof(out.title), httpCode >= 500 ? "API SERVER ERROR" : "API HTTP ERROR");
      if (cleanMsg[0]) copyText(out.detail, sizeof(out.detail), cleanMsg);
      else snprintf(out.detail, sizeof(out.detail), "HTTP status %d", httpCode);
      break;
    case Kind::ApiTooLarge:
      copyText(out.title, sizeof(out.title), "RESPONSE TOO LARGE");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "TDTU API payload exceeded cap");
      break;
    case Kind::ApiError:
      copyText(out.title, sizeof(out.title), "API ERROR");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Unexpected TDTU API response");
      break;
    case Kind::InvalidSchedule:
      copyText(out.title, sizeof(out.title), "INVALID SCHEDULE");
      copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "API returned unsupported JSON");
      break;
    case Kind::DisplayStorage:
      copyText(out.title, sizeof(out.title), "DISPLAY STORAGE ERROR");
      copyText(out.detail, sizeof(out.detail), "Could not clear the saved display state");
      break;
  }

  out.retrySec = clampRetrySec(retryAfterSec, fallbackSec, minSec, maxSec);
  return out;
}

inline uint32_t signature(const Message& msg) {
  uint32_t hash = 2166136261UL;
  auto feed = [&](const char* s) {
    for (size_t i = 0; s && s[i]; ++i) {
      hash ^= static_cast<unsigned char>(s[i]);
      hash *= 16777619UL;
    }
    hash ^= 0xFFU;
    hash *= 16777619UL;
  };
  feed(msg.title);
  feed(msg.detail);
  return hash ? hash : 1UL;
}
} // namespace ErrorInfo
