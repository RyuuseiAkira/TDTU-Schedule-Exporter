#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "menu_input.h"

namespace ErrorInfo {
enum class Kind : uint8_t {
  WifiOffline,
  TlsRequired,
  ClockSyncFailed,
  BadUrl,
  HttpTransport,
  HttpStatus,
  DownloadFailed,
  InvalidSchedule,
  DisplayStorage,
  CacheMismatch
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

inline Message classify(Kind kind, int httpCode, const char* serverCode, const char* serverMsg,
                        long retryAfterSec, uint32_t defaultFailSec, uint32_t minSec, uint32_t maxSec) {
  Message out{};
  char cleanMsg[68]{};
  char cleanCode[32]{};
  sanitizeAscii(cleanMsg, sizeof(cleanMsg), serverMsg);
  sanitizeAscii(cleanCode, sizeof(cleanCode), serverCode);
  uint32_t fallbackSec = defaultFailSec;

  switch (kind) {
    case Kind::WifiOffline:
      copyText(out.title, sizeof(out.title), "WIFI OFFLINE");
      snprintf(out.detail, sizeof(out.detail), "Press RST to retry. Hold BOOT %lus for Wi-Fi setup.",
               static_cast<unsigned long>(SettingsMenu::SetupMs / 1000));
      break;
    case Kind::TlsRequired:
      copyText(out.title, sizeof(out.title), "HTTPS REQUIRED");
      copyText(out.detail, sizeof(out.detail), "Add SERVER_ROOT_CA for token");
      break;
    case Kind::ClockSyncFailed:
      copyText(out.title, sizeof(out.title), "TIME SYNC FAILED");
      copyText(out.detail, sizeof(out.detail), "NTP clock sync needed for HTTPS");
      break;
    case Kind::BadUrl:
      copyText(out.title, sizeof(out.title), "INVALID SERVER URL");
      copyText(out.detail, sizeof(out.detail), "Check server URL in setup");
      break;
    case Kind::HttpTransport:
      if (httpCode == -11) {
        copyText(out.title, sizeof(out.title), "SERVER TIMEOUT");
        copyText(out.detail, sizeof(out.detail), "No response before timeout");
      } else if (httpCode == -1) {
        copyText(out.title, sizeof(out.title), "SERVER UNREACHABLE");
        copyText(out.detail, sizeof(out.detail), "Check server IP / proxy / firewall");
      } else {
        copyText(out.title, sizeof(out.title), "CONNECTION ERROR");
        snprintf(out.detail, sizeof(out.detail), "HTTP error %d", httpCode);
      }
      break;
    case Kind::HttpStatus:
      if (strcmp(cleanCode, "AUTH_FAILED") == 0 || httpCode == 401 || httpCode == 403) {
        copyText(out.title, sizeof(out.title), "AUTH FAILED");
        copyText(out.detail, sizeof(out.detail), "Check Device Token in settings");
      } else if (strcmp(cleanCode, "PORTAL_BLOCKED") == 0) {
        copyText(out.title, sizeof(out.title), "PORTAL BLOCKED");
        copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "CAPTCHA or survey required");
      } else if (strcmp(cleanCode, "SYNC_FAILED") == 0) {
        copyText(out.title, sizeof(out.title), "PORTAL SYNC FAILED");
        copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Check server sync logs");
      } else if (strcmp(cleanCode, "AWAITING_SYNC") == 0) {
        copyText(out.title, sizeof(out.title), "WAITING FOR SYNC");
        copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Initial schedule sync in progress");
        fallbackSec = 30;
      } else if (strcmp(cleanCode, "STORE_CORRUPT") == 0) {
        copyText(out.title, sizeof(out.title), "CORRUPT SCHEDULE");
        copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Saved server data is unreadable");
      } else if (strcmp(cleanCode, "RENDER_BUSY") == 0) {
        copyText(out.title, sizeof(out.title), "SERVER BUSY");
        copyText(out.detail, sizeof(out.detail), "Retry shortly");
        fallbackSec = 15;
      } else if (strcmp(cleanCode, "BAD_REQUEST") == 0 || httpCode == 400 || httpCode == 404) {
        copyText(out.title, sizeof(out.title), "BAD REQUEST");
        copyText(out.detail, sizeof(out.detail), cleanMsg[0] ? cleanMsg : "Check firmware/server route");
      } else {
        copyText(out.title, sizeof(out.title), httpCode >= 500 ? "SERVER ERROR" : "HTTP ERROR");
        if (cleanMsg[0]) {
          copyText(out.detail, sizeof(out.detail), cleanMsg);
        } else {
          snprintf(out.detail, sizeof(out.detail), "HTTP status %d", httpCode);
        }
      }
      break;
    case Kind::DownloadFailed:
      copyText(out.title, sizeof(out.title), "DOWNLOAD FAILED");
      copyText(out.detail, sizeof(out.detail), "Incomplete or oversized response");
      break;
    case Kind::InvalidSchedule:
      copyText(out.title, sizeof(out.title), "INVALID SCHEDULE");
      copyText(out.detail, sizeof(out.detail), "Server returned unsupported JSON");
      break;
    case Kind::DisplayStorage:
      copyText(out.title, sizeof(out.title), "DISPLAY STORAGE ERROR");
      copyText(out.detail, sizeof(out.detail), "Could not clear the saved display state");
      break;
    case Kind::CacheMismatch:
      copyText(out.title, sizeof(out.title), "CACHE OUT OF SYNC");
      copyText(out.detail, sizeof(out.detail), "Retrying full schedule fetch");
      fallbackSec = 30;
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
