// firmware/tdtu_eink/tdtu_api_client.h — Direct ESP32 HTTPS transport for TDTU Student Mobile API.
#pragma once

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#ifdef BOARD_HAS_PSRAM
#include <esp_heap_caps.h>
#endif
#include <esp_random.h>
#if __has_include(<esp_arduino_version.h>)
#include <esp_arduino_version.h>
#endif
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include "tdtu_sync.h"

#ifndef TDTU_API_BASE_URL
#define TDTU_API_BASE_URL "https://mobile-api.tdtu.edu.vn/TDT/"
#endif
#ifndef TDTU_API_ROOT_CA
#define TDTU_API_ROOT_CA nullptr
#endif
#ifndef API_TLS_INSECURE
#define API_TLS_INSECURE 0
#endif
#ifndef API_TIMEOUT_MS
#define API_TIMEOUT_MS 15000
#endif

namespace TdtuApi {

// DigiCert Global Root G2 (valid until 2038-01-15, SHA-1: DF3C24F9BFD666761B268073FE06D1CC8D4F82A4)
// Fallback root CA for Arduino Core < 3.1 (e.g., PlatformIO espressif32 6.x).
inline constexpr const char* kDigiCertGlobalRootG2 = R"EOF(-----BEGIN CERTIFICATE-----
MIIDjjCCAnagAwIBAgIQAzrx5qcRqaC7KGSxHQn65TANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0xMzA4MDExMjAwMDBaFw0zODAxMTUxMjAwMDBaMGExCzAJBgNVBAYTAlVT
MRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5j
b20xIDAeBgNVBAMTF0RpZ2lDZXJ0IEdsb2JhbCBSb290IEcyMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuzfNNNx7a8myaJCtSnX/RrohCgiN9RlUyfuI
2/Ou8jqJkTx65qsGGmvPrC3oXgkkRLpimn7Wo6h+4FR1IAWsULecYxpsMNzaHxmx
1x7e/dfgy5SDN67sH0NO3Xss0r0upS/kqbitOtSZpLYl6ZtrAGCSYP9PIUkY92eQ
q2EGnI/yuum06ZIya7XzV+hdG82MHauVBJVJ8zUtluNJbd134/tJS7SsVQepj5Wz
tCO7TG1F8PapspUwtP1MVYwnSlcUfIKdzXOS0xZKBgyMUNGPHgm+F6HmIcr9g+UQ
vIOlCsRnKPZzFBQ9RnbDhxSJITRNrw9FDKZJobq7nMWxM4MphQIDAQABo0IwQDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjAdBgNVHQ4EFgQUTiJUIBiV
5uNu5g/6+rkS7QYXjzkwDQYJKoZIhvcNAQELBQADggEBAGBnKJRvDkhj6zHd6mcY
1Yl9PMWLSn/pvtsrF9+wX3N3KjITOYFnQoQj8kVnNeyIv/iPsGEMNKSuIEyExtv4
NeF22d+mQrvHRAiGfzZ0JFrabA0UWTW98kndth/Jsw1HKj2ZL7tcu7XUIOGZX1NG
Fdtom/DzMNU+MeKNhJ7jitralj41E6Vf8PlwUHBHQRFXGU7Aj64GxJUTFy8bJZ91
8rGOmaFvE7FBcf6IKshPECBV1/MUReXgRPTqh5Uykw7+U0b6LJ3/iyK5S9kJRaTe
pLiaWN0bfVKfjllDiIGknibVb63dDcY3fe0Dkhvld1927jyNxF1WW6LZZm6zNTfl
MrY=
-----END CERTIFICATE-----
)EOF";

struct PsramDeleter {
  void operator()(uint8_t* p) const {
    if (p) free(p);
  }
};

inline uint8_t* allocBufferBytes(size_t size) {
#ifdef BOARD_HAS_PSRAM
  void* ptr = heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!ptr) ptr = malloc(size);
  return static_cast<uint8_t*>(ptr);
#else
  return static_cast<uint8_t*>(malloc(size));
#endif
}

inline std::unique_ptr<uint8_t, PsramDeleter> allocResponseBuf(size_t size) {
  return std::unique_ptr<uint8_t, PsramDeleter>(allocBufferBytes(size));
}

struct StringSink : public Stream {
  static constexpr size_t InitialChunkedCap = 8 * 1024;

  std::string& out;
  size_t maxCap = MaxResponseBytes;
  bool overflow = false;
  bool allocFailed = false;

  explicit StringSink(std::string& target, size_t initialCap, size_t maxCapacity = MaxResponseBytes)
    : out(target), maxCap(maxCapacity > 0 ? maxCapacity : 1) {
    if (initialCap == 0) initialCap = InitialChunkedCap;
    if (initialCap > maxCap) initialCap = maxCap;
#if defined(__cpp_exceptions)
    try {
      out.reserve(initialCap);
    } catch (const std::bad_alloc&) {
      allocFailed = true;
    }
#else
    out.reserve(initialCap);
    if (out.capacity() < initialCap) {
      allocFailed = true;
    }
#endif
  }

  StringSink(const StringSink&) = delete;
  StringSink& operator=(const StringSink&) = delete;

  int available() override { return 0; }
  int read() override { return -1; }
  int peek() override { return -1; }
  void flush() override {}

  size_t write(uint8_t b) override {
    return write(&b, 1);
  }

  size_t write(const uint8_t* buf, size_t size) override {
    if (!buf || size == 0) return 0;
    if (overflow || allocFailed) return 0;
    if (size > maxCap || out.size() > maxCap - size) {
      overflow = true;
      return 0;
    }
    const size_t needed = out.size() + size;
    if (needed > out.capacity()) {
      size_t nextCap = out.capacity() > 0 ? out.capacity() : InitialChunkedCap;
      while (nextCap < needed) {
        if (nextCap >= maxCap / 2) {
          nextCap = maxCap;
          break;
        }
        nextCap *= 2;
      }
#if defined(__cpp_exceptions)
      try {
        out.reserve(nextCap);
      } catch (const std::bad_alloc&) {
        allocFailed = true;
        return 0;
      }
#else
      out.reserve(nextCap);
      if (out.capacity() < needed) {
        allocFailed = true;
        return 0;
      }
#endif
    }
#if defined(__cpp_exceptions)
    try {
      out.append(reinterpret_cast<const char*>(buf), size);
    } catch (const std::bad_alloc&) {
      allocFailed = true;
      return 0;
    }
#else
    out.append(reinterpret_cast<const char*>(buf), size);
#endif
    return size;
  }
};

inline String generateDeviceId() {
  uint8_t b[16];
  for (int i = 0; i < 4; ++i) {
    const uint32_t r = esp_random();
    memcpy(b + i * 4, &r, 4);
  }
  b[6] = static_cast<uint8_t>((b[6] & 0x0F) | 0x40); // UUID v4
  b[8] = static_cast<uint8_t>((b[8] & 0x3F) | 0x80); // RFC 4122 variant
  char out[37]{};
  snprintf(out, sizeof(out),
           "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
           b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
           b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
  return String(out);
}

inline String buildEndpointUrl(const char* endpoint) {
  String url(TDTU_API_BASE_URL);
  if (!url.endsWith("/")) url += '/';
  if (endpoint && endpoint[0] == '/') ++endpoint;
  if (endpoint) url += endpoint;
  return url;
}

inline bool hasHttpsScheme(const String& url) {
  if (url.length() < 8) return false;
  static constexpr char kHttps[8] = { 'h', 't', 't', 'p', 's', ':', '/', '/' };
  for (size_t i = 0; i < 8; ++i) {
    char c = url[i];
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    if (c != kHttps[i]) return false;
  }
  return true;
}

inline bool configureTls(WiFiClientSecure& client, const String& url) {
  if (!hasHttpsScheme(url)) {
    return false;
  }
  const char* customCa = TDTU_API_ROOT_CA;
  if (customCa != nullptr && customCa[0] != '\0') {
    client.setCACert(customCa);
    return true;
  }
  if ((API_TLS_INSECURE) != 0) {
    Serial.println("[tls] WARNING: API_TLS_INSECURE=1; TLS certificate verification disabled");
    client.setInsecure();
    return true;
  }
#if defined(ESP_ARDUINO_VERSION) && defined(ESP_ARDUINO_VERSION_VAL) && \
    ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 1, 0)
  client.useBuiltinCACertBundle();
  return true;
#else
  client.setCACert(kDigiCertGlobalRootG2);
  return true;
#endif
}

inline RawResponse rawPost(const char* path, const char* contentType,
                           const std::string& body, const char* bearerToken) {
  RawResponse resp{};
  const char* logPath = (path && path[0] != '\0') ? path : "/";
  auto logApiErr = [logPath](int httpCode, const char* reason) {
    Serial.printf("[api] POST %s -> http=%d (%s)\n", logPath, httpCode, reason ? reason : "error");
  };

  const String url = buildEndpointUrl(path);
  auto secureClient = std::unique_ptr<WiFiClientSecure>(new WiFiClientSecure());
  if (!secureClient || !configureTls(*secureClient, url)) {
    resp.httpCode = -100;
    resp.transportError = "API URL must use HTTPS";
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  secureClient->setHandshakeTimeout(API_TIMEOUT_MS / 1000 + 2);
#if defined(ESP_ARDUINO_VERSION) && defined(ESP_ARDUINO_VERSION_VAL) && \
    ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
  secureClient->setTimeout(API_TIMEOUT_MS + 2000);
#else
  secureClient->setTimeout(API_TIMEOUT_MS / 1000 + 2);
#endif

  HTTPClient http;
  http.setReuse(false);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  http.setConnectTimeout(API_TIMEOUT_MS);
  http.setTimeout(API_TIMEOUT_MS);
  if (!http.begin(*secureClient, url)) {
    resp.httpCode = -101;
    resp.transportError = "HTTP client begin failed";
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  http.addHeader("Content-Type",
                 (contentType && contentType[0] != '\0') ? contentType : "application/x-www-form-urlencoded");
  http.addHeader("Accept", "application/json");
  http.setAcceptEncoding("identity");
  if (bearerToken && bearerToken[0] != '\0') {
    const std::string clean = TdtuParser::sanitizeToken(bearerToken);
    if (!clean.empty()) {
      String auth;
      auth.reserve(clean.size() + 8);
      auth += "Bearer ";
      auth += clean.c_str();
      http.addHeader("Authorization", auth);
    }
  }

  const int code = http.POST(reinterpret_cast<uint8_t*>(const_cast<char*>(body.data())), body.size());
  resp.httpCode = code;
  if (code == 401) {
    http.end();
    logApiErr(code, "unauthorized");
    return resp;
  }
  if (code <= 0) {
    http.end();
    resp.transportError = "HTTP request failed";
    const String errStr = HTTPClient::errorToString(code);
    logApiErr(code, errStr.length() > 0 ? errStr.c_str() : resp.transportError.c_str());
    return resp;
  }

  const int declaredLen = http.getSize();
  if (declaredLen > static_cast<int>(MaxResponseBytes)) {
    resp.truncated = true;
    char errBuf[48]{};
    snprintf(errBuf, sizeof(errBuf), "Response exceeded %u KB",
             static_cast<unsigned>(MaxResponseBytes / 1024));
    resp.transportError = errBuf;
    http.end();
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }

  const size_t initialCap = (declaredLen > 0)
    ? static_cast<size_t>(declaredLen)
    : StringSink::InitialChunkedCap;
  StringSink sink(resp.body, initialCap, MaxResponseBytes);
  if (sink.allocFailed) {
    resp.httpCode = -102;
    resp.transportError = "Out of memory reading API";
    resp.body.clear();
    resp.body.shrink_to_fit();
    http.end();
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  const int written = http.writeToStream(&sink);
  http.end();

  if (sink.overflow) {
    resp.body.clear();
    resp.body.shrink_to_fit();
    resp.truncated = true;
    char errBuf[48]{};
    snprintf(errBuf, sizeof(errBuf), "Response exceeded %u KB",
             static_cast<unsigned>(MaxResponseBytes / 1024));
    resp.transportError = errBuf;
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  if (sink.allocFailed) {
    resp.body.clear();
    resp.body.shrink_to_fit();
    resp.httpCode = -102;
    resp.transportError = "Out of memory reading API";
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  if (written < 0 || (declaredLen > 0 && resp.body.size() != static_cast<size_t>(declaredLen))) {
    resp.httpCode = 0;
    char errBuf[72]{};
    snprintf(errBuf, sizeof(errBuf), "Incomplete API response (%u/%d, err=%d)",
             static_cast<unsigned>(resp.body.size()), declaredLen, written);
    resp.body.clear();
    resp.body.shrink_to_fit();
    resp.transportError = errBuf;
    logApiErr(resp.httpCode, resp.transportError.c_str());
    return resp;
  }
  if (resp.httpCode < 200 || resp.httpCode >= 300) {
    logApiErr(resp.httpCode, "non-2xx");
  }
  return resp;
}

inline bool logout(const char* token, const char* deviceId) {
  return logoutWithTransport(rawPost, token, deviceId);
}

inline bool login(const std::string& user, const std::string& pass, const std::string& deviceId,
                  std::string& outToken, TdtuParser::StudentProfile& outProfile,
                  ErrorInfo::Kind& outKind, int& outCode, std::string& outDetail, bool& outInvalidCreds) {
  const bool ok = loginWithTransport(rawPost, user, pass, deviceId,
                                     outToken, outProfile, outKind, outCode, outDetail, outInvalidCreds);
  if (ok) {
    Serial.printf("[api] login ok dualMajor=%d\n", outProfile.hasSecondMajor ? 1 : 0);
  }
  return ok;
}

inline SyncResult syncSchedule(const std::string& user, const std::string& pass,
                               const std::string& deviceId, const std::string& savedToken,
                               int weeksToCollect, int64_t nowEpochUtc,
                               const TdtuParser::ScheduleStore& previous) {
  const SyncCredentials creds{ user, pass, deviceId, savedToken };
  SyncResult res = syncScheduleWithTransport(rawPost, creds, weeksToCollect, nowEpochUtc, previous);
  if (res.ok) {
    Serial.printf("[api] sync ok classes=%u exams=%u weeks=%u partial=%d\n",
                  static_cast<unsigned>(res.store.classes.size()),
                  static_cast<unsigned>(res.store.exams.size()),
                  static_cast<unsigned>(res.store.weeks.size()),
                  res.partialWarning ? 1 : 0);
  }
  return res;
}

} // namespace TdtuApi
