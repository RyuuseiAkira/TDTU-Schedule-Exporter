// firmware/tdtu_eink/tdtu_sync.h — Pure host-testable C++17 TDTU Student Mobile API sync orchestration (zero Arduino deps).
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include <unordered_map>
#include <vector>
#include "error_info.h"
#include "tdtu_dates.h"
#include "tdtu_parser.h"

#ifndef API_MAX_RESPONSE_BYTES
#define API_MAX_RESPONSE_BYTES (512 * 1024)
#endif
#ifndef TDTU_CLIENT_DEVICE_NAME
#define TDTU_CLIENT_DEVICE_NAME "TDTU E-Ink ESP32"
#endif

namespace TdtuApi {

constexpr size_t MaxResponseBytes = API_MAX_RESPONSE_BYTES; // Bounded response buffer
constexpr const char* ClientModel = "TDTU-EInk-ESP32";
constexpr const char* ClientSystemVersion = "14";
constexpr const char* ClientDeviceType = "Android";
constexpr const char* ClientDeviceName = TDTU_CLIENT_DEVICE_NAME;

struct RawResponse {
  int httpCode = 0;
  std::string body;
  std::string transportError;
  bool truncated = false;
};

using PostFn = std::function<RawResponse(
  const char* path, const char* contentType, const std::string& body, const char* bearerToken)>;

struct SyncCredentials {
  std::string user;
  std::string pass;
  std::string deviceId;
  std::string savedToken;
};

struct SyncStats {
  std::string activeTermId;
  std::string activeTermLabel;
  bool promoted = false;
  int rawClasses = 0;
  int keptClasses = 0;
  std::string examTermLabel;
  int examCount = 0;
};

struct SyncResult {
  bool ok = false;
  bool authFailed = false; // true when anti-lockout fuse should trip
  bool partialWarning = false;
  ErrorInfo::Kind errKind = ErrorInfo::Kind::ApiError;
  int httpCode = 0;
  std::string errDetail;
  std::string token;
  std::string mssv;
  std::string fullName;
  TdtuParser::ScheduleStore store;
  SyncStats stats{};
};

using SyncOutcome = SyncResult;

inline bool hasCurrentOrUpcomingClasses(const std::vector<TdtuParser::ClassItem>& classes,
                                        const std::string& todayMonday) {
  for (const auto& c : classes) {
    if (!c.exactDate.empty() && c.exactDate >= todayMonday) return true;
  }
  return false;
}

inline std::string urlEncode(const std::string& raw) {
  static constexpr char kHex[] = "0123456789ABCDEF";
  std::string out;
  out.reserve(raw.size() + 8);
  for (unsigned char c : raw) {
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
        c == '-' || c == '_' || c == '.' || c == '~') {
      out.push_back(static_cast<char>(c));
    } else if (c == ' ') {
      out.push_back('+');
    } else {
      out.push_back('%');
      out.push_back(kHex[(c >> 4) & 0x0F]);
      out.push_back(kHex[c & 0x0F]);
    }
  }
  return out;
}

inline void appendFormField(std::string& body, const char* key, const std::string& value) {
  if (!body.empty()) body.push_back('&');
  body += urlEncode(key ? std::string(key) : std::string());
  body.push_back('=');
  body += urlEncode(value);
}

inline void wipeString(std::string& s) {
  if (!s.empty()) {
    volatile uint8_t* p = reinterpret_cast<volatile uint8_t*>(&s[0]);
    for (size_t i = 0; i < s.size(); ++i) {
      p[i] = 0;
    }
  }
  s.clear();
}

inline bool isHttpFailure(const RawResponse& r, ErrorInfo::Kind& kind, std::string& detail) {
  if (r.httpCode == -100) {
    kind = ErrorInfo::Kind::TlsRequired;
    detail = !r.transportError.empty() ? r.transportError : "API URL must use HTTPS";
    return true;
  }
  if (r.httpCode == -102) {
    kind = ErrorInfo::Kind::ApiError;
    detail = !r.transportError.empty() ? r.transportError : "Out of memory reading API";
    return true;
  }
  if (r.httpCode <= 0) {
    kind = ErrorInfo::Kind::HttpTransport;
    detail = r.transportError;
    return true;
  }
  if (r.httpCode == 401) {
    kind = ErrorInfo::Kind::AuthFailed;
    detail = "Session expired or rejected";
    return true;
  }
  if (r.truncated) {
    kind = ErrorInfo::Kind::ApiTooLarge;
    if (!r.transportError.empty()) {
      detail = r.transportError;
    } else {
      char buf[48]{};
      std::snprintf(buf, sizeof(buf), "Response exceeded %u KB",
                    static_cast<unsigned>(MaxResponseBytes / 1024));
      detail = buf;
    }
    return true;
  }
  if (r.httpCode < 200 || r.httpCode >= 300) {
    kind = ErrorInfo::Kind::HttpStatus;
    char buf[40]{};
    std::snprintf(buf, sizeof(buf), "API HTTP %d", r.httpCode);
    detail = buf;
    return true;
  }
  return false;
}

inline bool logoutWithTransport(const PostFn& post, const char* token, const char* deviceId) {
  if (!post || !token || token[0] == '\0') return false;
  const std::string clean = TdtuParser::sanitizeToken(token);
  if (clean.empty()) return false;
  std::string body;
  appendFormField(body, "deviceid", deviceId ? std::string(deviceId) : std::string());
  const RawResponse r = post("Login/Logout", "application/x-www-form-urlencoded", body, clean.c_str());
  return r.httpCode >= 200 && r.httpCode < 300 && !r.truncated;
}

inline bool loginWithTransport(const PostFn& post,
                               const std::string& user, const std::string& pass,
                               const std::string& deviceId,
                               std::string& outToken, TdtuParser::StudentProfile& outProfile,
                               ErrorInfo::Kind& outKind, int& outCode,
                               std::string& outDetail, bool& outInvalidCreds) {
  outToken.clear();
  outProfile = {};
  outCode = 0;
  outDetail.clear();
  outInvalidCreds = false;
  if (user.empty() || pass.empty()) {
    outKind = ErrorInfo::Kind::NoCredentials;
    outDetail = "Missing TDTU student ID or password";
    return false;
  }

  std::string body;
  appendFormField(body, "username", user);
  appendFormField(body, "password", pass);
  appendFormField(body, "deviceid", deviceId);
  appendFormField(body, "model", ClientModel);
  appendFormField(body, "systemversion", ClientSystemVersion);
  appendFormField(body, "devicetype", ClientDeviceType);
  appendFormField(body, "deviceName", ClientDeviceName);

  const RawResponse r = post("login/checklogin", "application/x-www-form-urlencoded", body, "");
  wipeString(body);
  outCode = r.httpCode;
  if (r.httpCode == 401) {
    outKind = ErrorInfo::Kind::AuthFailed;
    outDetail = "Invalid student ID or password";
    outInvalidCreds = true;
    return false;
  }
  if (isHttpFailure(r, outKind, outDetail)) return false;

  auto root = TdtuParser::parseJsonUnwrapped(r.body.c_str(), r.body.size());
  if (!root) {
    outKind = ErrorInfo::Kind::InvalidSchedule;
    outDetail = "Invalid JSON from login";
    return false;
  }
  const TdtuParser::LoginResult lr = TdtuParser::parseLoginResponse(root.get(), user, pass);
  if (!lr.ok) {
    outInvalidCreds = lr.invalidCredentials;
    outKind = lr.invalidCredentials ? ErrorInfo::Kind::AuthFailed : ErrorInfo::Kind::ApiError;
    outDetail = TdtuDates::asciiClean(lr.message, 64);
    return false;
  }
  outToken = lr.token;
  outProfile.mssv = lr.mssv;
  outProfile.fullName = lr.fullName;

  // Best-effort profile enrichment.
  std::string infoBody;
  appendFormField(infoBody, "deviceid", deviceId);
  const RawResponse ir = post("StudentInfo/GetInfo", "application/x-www-form-urlencoded", infoBody, outToken.c_str());
  if (ir.httpCode >= 200 && ir.httpCode < 300 && !ir.truncated && !ir.body.empty()) {
    auto infoRoot = TdtuParser::parseJsonUnwrapped(ir.body.c_str(), ir.body.size());
    if (infoRoot) {
      const auto p = TdtuParser::normalizeStudentProfile(infoRoot.get());
      if (!p.mssv.empty()) outProfile.mssv = p.mssv;
      if (!p.fullName.empty()) outProfile.fullName = p.fullName;
      outProfile.hasSecondMajor = p.hasSecondMajor;
    }
  }
  return true;
}

inline RawResponse postWithSingleRelogin(const PostFn& post,
                                         const char* endpoint, const std::string& formBody,
                                         const std::string& user, const std::string& pass,
                                         const std::string& deviceId, std::string& token,
                                         bool& attemptedRelogin, bool& outAuthFailed,
                                         TdtuParser::StudentProfile& profile,
                                         ErrorInfo::Kind& errKind, int& httpCode,
                                         std::string& errDetail) {
  RawResponse r = post(endpoint, "application/x-www-form-urlencoded", formBody, token.c_str());
  if (r.httpCode != 401) return r;
  if (attemptedRelogin) {
    token.clear();
    errKind = ErrorInfo::Kind::AuthFailed;
    httpCode = 401;
    errDetail = "Session rejected after re-login";
    return r;
  }
  attemptedRelogin = true;
  token.clear();
  if (!loginWithTransport(post, user, pass, deviceId, token, profile,
                          errKind, httpCode, errDetail, outAuthFailed)) {
    RawResponse fail{};
    fail.httpCode = 401;
    fail.transportError = errDetail;
    return fail;
  }
  RawResponse retry = post(endpoint, "application/x-www-form-urlencoded", formBody, token.c_str());
  if (retry.httpCode == 401) {
    token.clear();
    errKind = ErrorInfo::Kind::AuthFailed;
    httpCode = 401;
    errDetail = "Session rejected after re-login";
  }
  return retry;
}

inline bool fetchTermClasses(const PostFn& post,
                             const TdtuParser::Term& term,
                             const std::vector<TdtuParser::WeekEntry>& baseWeeks,
                             const std::string& user, const std::string& pass,
                             const std::string& deviceId, std::string& token,
                             bool& attemptedRelogin, bool& outAuthFailed,
                             TdtuParser::StudentProfile& profile,
                             bool allowYearFallback,
                             std::vector<TdtuParser::WeekEntry>& outTermWeeks,
                             std::vector<TdtuParser::ClassItem>& outClasses,
                             ErrorInfo::Kind& errKind, int& httpCode, std::string& errDetail,
                             int* outRawCount = nullptr) {
  outTermWeeks.clear();
  outClasses.clear();
  if (outRawCount) *outRawCount = 0;
  const std::string apiTermId = !term.intTermId.empty() ? term.intTermId : (!term.termId.empty() ? term.termId : term.value);
  const std::string apiYear = !term.strYear.empty() ? term.strYear : term.year;

  TdtuParser::JsonPtr root1(nullptr, cJSON_Delete);
  TdtuParser::JsonPtr root2(nullptr, cJSON_Delete);

  auto fetchCn = [&](const char* cn, bool required, TdtuParser::JsonPtr& outRoot) -> bool {
    std::string body;
    appendFormField(body, "termID", apiTermId);
    appendFormField(body, "year", apiYear);
    appendFormField(body, "cn", cn);
    appendFormField(body, "deviceid", deviceId);

    ErrorInfo::Kind localKind = ErrorInfo::Kind::ApiError;
    int localCode = 0;
    std::string localDet;
    RawResponse r = postWithSingleRelogin(post, "ThoiKhoaBieu/GetThoiKhoaBieuV2", body,
                                          user, pass, deviceId, token, attemptedRelogin,
                                          outAuthFailed, profile,
                                          required ? errKind : localKind,
                                          required ? httpCode : localCode,
                                          required ? errDetail : localDet);
    if (r.httpCode == 401) {
      if (!required) {
        errKind = localKind;
        httpCode = localCode;
        errDetail = localDet;
      }
      return false;
    }
    ErrorInfo::Kind failKind = ErrorInfo::Kind::ApiError;
    std::string failDet;
    if (isHttpFailure(r, failKind, failDet)) {
      if (required) {
        errKind = failKind;
        httpCode = r.httpCode;
        errDetail = failDet;
        return false;
      }
      return true;
    }
    auto parsed = TdtuParser::parseJsonUnwrapped(r.body.c_str(), r.body.size());
    r.body.clear();
    r.body.shrink_to_fit();
    if (!parsed) {
      if (required) {
        errKind = ErrorInfo::Kind::InvalidSchedule;
        httpCode = r.httpCode;
        errDetail = "Invalid timetable JSON";
        return false;
      }
      return true;
    }
    outRoot = std::move(parsed);
    return true;
  };

  if (!fetchCn("1", true, root1)) return false;
  if (!fetchCn("2", false, root2)) return false;

  auto tt1Weeks = TdtuParser::normalizeWeeksTable(root1.get());
  auto tt2Weeks = root2 ? TdtuParser::normalizeWeeksTable(root2.get()) : std::vector<TdtuParser::WeekEntry>{};
  const auto& overrideWeeks = !tt1Weeks.empty() ? tt1Weeks : tt2Weeks;

  auto strictW = !overrideWeeks.empty()
    ? TdtuParser::filterWeeksForTerm(overrideWeeks, term, false)
    : std::vector<TdtuParser::WeekEntry>{};
  if (strictW.empty()) strictW = TdtuParser::filterWeeksForTerm(baseWeeks, term, false);
  std::vector<TdtuParser::WeekEntry> fallbackW;
  if (strictW.empty() && allowYearFallback) {
    if (!overrideWeeks.empty()) fallbackW = TdtuParser::filterWeeksForTerm(overrideWeeks, term, true);
    if (fallbackW.empty()) fallbackW = TdtuParser::filterWeeksForTerm(baseWeeks, term, true);
  }
  const auto& expWeeks = !strictW.empty() ? strictW : fallbackW;

  TdtuParser::JsonPtr mergedLegend(cJSON_CreateArray(), cJSON_Delete);
  auto appendLegend = [&](TdtuParser::Json leg) {
    if (!mergedLegend || !cJSON_IsArray(leg)) return;
    for (TdtuParser::Json item = leg->child; item; item = item->next) {
      cJSON* dup = cJSON_Duplicate(item, 1);
      if (dup && !cJSON_AddItemToArray(mergedLegend.get(), dup)) {
        cJSON_Delete(dup);
      }
    }
  };
  appendLegend(TdtuParser::extractColorLegend(root1.get()));
  if (root2) appendLegend(TdtuParser::extractColorLegend(root2.get()));

  int rawCount = 0;
  std::vector<TdtuParser::ClassItem> combined;
  {
    TdtuParser::Json items1 = TdtuParser::extractTimetableItems(root1.get());
    if (cJSON_IsArray(items1)) rawCount += cJSON_GetArraySize(items1);
    auto expanded1 = TdtuParser::expandTimetableClasses(items1, mergedLegend.get(), expWeeks, nullptr);
    root1.reset();
    for (auto& c : expanded1) combined.push_back(std::move(c));
  }
  if (root2) {
    TdtuParser::Json items2 = TdtuParser::extractTimetableItems(root2.get());
    if (cJSON_IsArray(items2)) rawCount += cJSON_GetArraySize(items2);
    auto expanded2 = TdtuParser::expandTimetableClasses(items2, mergedLegend.get(), expWeeks, nullptr);
    root2.reset();
    for (auto& c : expanded2) combined.push_back(std::move(c));
  }
  mergedLegend.reset();

  if (outRawCount) *outRawCount = rawCount;
  outClasses = TdtuParser::dedupeClasses(combined);

  if (!strictW.empty()) {
    outTermWeeks = std::move(strictW);
  } else if (!fallbackW.empty() && !outClasses.empty()) {
    const std::string& ff = fallbackW.front().fromIso;
    const std::string& lt = fallbackW.back().toIso;
    bool overlaps = false;
    for (const auto& c : outClasses) {
      if (!c.exactDate.empty() && c.exactDate >= ff && c.exactDate <= lt) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) outTermWeeks = std::move(fallbackW);
  }
  return true;
}

inline SyncResult syncScheduleWithTransport(const PostFn& post,
                                            const SyncCredentials& creds,
                                            int weeksToCollect,
                                            int64_t nowEpochUtc,
                                            const TdtuParser::ScheduleStore& previous) {
  SyncResult res{};
  res.token = TdtuParser::sanitizeToken(creds.savedToken);
  res.mssv = previous.mssv;
  res.fullName = previous.fullName;
  const int targetWeeks = std::min(12, std::max(1, weeksToCollect));
  bool attemptedRelogin = false;
  TdtuParser::StudentProfile profile{};

  if (res.token.empty()) {
    attemptedRelogin = true;
    if (!loginWithTransport(post, creds.user, creds.pass, creds.deviceId, res.token, profile,
                            res.errKind, res.httpCode, res.errDetail, res.authFailed)) {
      return res;
    }
    if (!profile.mssv.empty()) res.mssv = profile.mssv;
    if (!profile.fullName.empty()) res.fullName = profile.fullName;
  }

  std::string baseBody;
  appendFormField(baseBody, "deviceid", creds.deviceId);
  RawResponse tr = postWithSingleRelogin(post, "ThoiKhoaBieu/GetListTerm", baseBody,
                                         creds.user, creds.pass, creds.deviceId,
                                         res.token, attemptedRelogin, res.authFailed, profile,
                                         res.errKind, res.httpCode, res.errDetail);
  if (tr.httpCode == 401) {
    return res;
  }
  if (isHttpFailure(tr, res.errKind, res.errDetail)) {
    res.httpCode = tr.httpCode;
    return res;
  }
  if (!profile.mssv.empty()) res.mssv = profile.mssv;
  if (!profile.fullName.empty()) res.fullName = profile.fullName;

  auto termsRoot = TdtuParser::parseJsonUnwrapped(tr.body.c_str(), tr.body.size());
  tr.body.clear();
  tr.body.shrink_to_fit();
  if (!termsRoot) {
    res.errKind = ErrorInfo::Kind::InvalidSchedule;
    res.errDetail = "Invalid terms JSON";
    return res;
  }
  const auto terms = TdtuParser::normalizeTerms(termsRoot.get());
  const auto baseWeeks = TdtuParser::normalizeWeeksTable(termsRoot.get());
  termsRoot.reset();
  if (terms.empty()) {
    res.errKind = ErrorInfo::Kind::InvalidSchedule;
    res.errDetail = "No academic terms returned";
    return res;
  }

  const TdtuDates::LocalTime now = TdtuDates::localTimeFromEpoch(nowEpochUtc);
  const std::string todayIso(now.dateIso);
  const std::string todayMonday = TdtuDates::mondayOfIsoStr(todayIso);
  const int curIdx = TdtuParser::resolveCurrentTermIndex(terms, baseWeeks, todayIso);
  size_t activeIdx = curIdx >= 0 ? static_cast<size_t>(curIdx) : 0;

  std::vector<TdtuParser::WeekEntry> activeWeeks;
  std::vector<TdtuParser::ClassItem> allClasses;
  int activeRaw = 0;
  if (!fetchTermClasses(post, terms[activeIdx], baseWeeks, creds.user, creds.pass, creds.deviceId,
                        res.token, attemptedRelogin, res.authFailed, profile, true,
                        activeWeeks, allClasses, res.errKind, res.httpCode, res.errDetail, &activeRaw)) {
    return res;
  }

  constexpr int MaxExtraTerms = 3;
  struct CachedTermData {
    bool ok = false;
    std::vector<TdtuParser::WeekEntry> weeks;
    std::vector<TdtuParser::ClassItem> classes;
    int rawCount = 0;
  };
  std::unordered_map<size_t, CachedTermData> fetchedNextCache;
  int extraTermsFetched = 0;
  int totalRawClasses = activeRaw;

  // Auto-promote to the earliest forward regular term with current/upcoming classes when active term is empty.
  if (!hasCurrentOrUpcomingClasses(allClasses, todayMonday)) {
    const auto nextTerms = TdtuParser::findNextRegularTermIndices(
      terms, activeIdx, static_cast<size_t>(MaxExtraTerms));
    for (size_t ni : nextTerms) {
      ++extraTermsFetched;
      std::vector<TdtuParser::WeekEntry> nw;
      std::vector<TdtuParser::ClassItem> nc;
      ErrorInfo::Kind nKind = ErrorInfo::Kind::ApiError;
      int nCode = 0;
      std::string nDet;
      int nextRaw = 0;
      if (!fetchTermClasses(post, terms[ni], baseWeeks, creds.user, creds.pass, creds.deviceId,
                            res.token, attemptedRelogin, res.authFailed, profile, false,
                            nw, nc, nKind, nCode, nDet, &nextRaw)) {
        if (nKind == ErrorInfo::Kind::AuthFailed || res.authFailed || res.token.empty()) {
          res.errKind = nKind;
          res.httpCode = nCode;
          res.errDetail = nDet;
          return res;
        }
        fetchedNextCache[ni] = CachedTermData{};
        continue;
      }
      totalRawClasses += nextRaw;
      const bool upcoming = hasCurrentOrUpcomingClasses(nc, todayMonday);
      fetchedNextCache[ni] = CachedTermData{ true, nw, nc, nextRaw };
      if (upcoming) {
        activeIdx = ni;
        activeWeeks = std::move(nw);
        allClasses = std::move(nc);
        res.stats.promoted = true;
        break;
      }
    }
  }

  auto extractSortedClassMondays = [](const std::vector<TdtuParser::ClassItem>& classes,
                                      const std::string& minDate) -> std::vector<std::string> {
    std::vector<std::string> mondays;
    for (const auto& c : classes) {
      if (c.exactDate.empty()) continue;
      if (!minDate.empty() && c.exactDate < minDate) continue;
      const std::string m = TdtuDates::mondayOfIsoStr(c.exactDate);
      if (!m.empty()) mondays.push_back(m);
    }
    std::sort(mondays.begin(), mondays.end());
    mondays.erase(std::unique(mondays.begin(), mondays.end()), mondays.end());
    return mondays;
  };

  std::string startMonday = todayMonday;
  if (!activeWeeks.empty()) {
    bool hasToday = false;
    std::string upcoming;
    for (const auto& w : activeWeeks) {
      if (w.fromIso == todayMonday) { hasToday = true; break; }
      if (upcoming.empty() && w.fromIso >= todayMonday) upcoming = w.fromIso;
    }
    if (!hasToday) startMonday = !upcoming.empty() ? upcoming : activeWeeks.front().fromIso;
  } else {
    const auto classMondays = extractSortedClassMondays(allClasses, "");
    if (!classMondays.empty()) {
      bool hasToday = false;
      std::string upcoming;
      for (const auto& m : classMondays) {
        if (m == todayMonday) { hasToday = true; break; }
        if (upcoming.empty() && m >= todayMonday) upcoming = m;
      }
      if (!hasToday) startMonday = !upcoming.empty() ? upcoming : classMondays.front();
    }
  }

  // Re-anchor past empty orientation weeks to the first upcoming class week.
  if (startMonday > todayMonday && hasCurrentOrUpcomingClasses(allClasses, todayMonday)) {
    const std::string windowEnd = TdtuDates::offsetCalendarDateStr(startMonday, targetWeeks * 7);
    bool hasClassInWindow = false;
    for (const auto& c : allClasses) {
      if (!c.exactDate.empty() && c.exactDate >= startMonday &&
          !windowEnd.empty() && c.exactDate < windowEnd) {
        hasClassInWindow = true;
        break;
      }
    }
    if (!hasClassInWindow) {
      const auto upcomingMondays = extractSortedClassMondays(allClasses, todayMonday);
      if (!upcomingMondays.empty()) {
        startMonday = upcomingMondays.front();
      }
    }
  }

  std::vector<TdtuParser::StoredWeek> collectedWeeks;
  auto pushWeek = [&](const std::string& from) {
    if (collectedWeeks.size() >= static_cast<size_t>(targetWeeks)) return;
    if (from.empty()) return;
    for (const auto& w : collectedWeeks) { if (w.from == from) return; }
    const std::string last = TdtuDates::offsetCalendarDateStr(from, 6);
    if (last.empty()) return;
    collectedWeeks.push_back({ from, last, 0, true });
  };
  const std::string maxActiveMonday = activeWeeks.empty() ? std::string() : activeWeeks.back().fromIso;
  bool hasClassesBeyond = false;
  if (!maxActiveMonday.empty() && startMonday > maxActiveMonday) {
    for (const auto& c : allClasses) {
      if (!c.exactDate.empty() && c.exactDate >= startMonday) {
        hasClassesBeyond = true;
        break;
      }
    }
  }
  for (int i = 0; i < targetWeeks; ++i) {
    const std::string from = TdtuDates::offsetCalendarDateStr(startMonday, i * 7);
    if (from.empty()) break;
    if (!hasClassesBeyond && !maxActiveMonday.empty() && from > maxActiveMonday) break;
    pushWeek(from);
  }

  // Continue into subsequent regular semesters if current term has fewer than targetWeeks remaining.
  if (collectedWeeks.size() < static_cast<size_t>(targetWeeks)) {
    const auto nextTerms = TdtuParser::findNextRegularTermIndices(
      terms, activeIdx, static_cast<size_t>(MaxExtraTerms));
    for (size_t ni : nextTerms) {
      if (collectedWeeks.size() >= static_cast<size_t>(targetWeeks)) break;
      const std::vector<TdtuParser::WeekEntry>* nwPtr = nullptr;
      const std::vector<TdtuParser::ClassItem>* ncPtr = nullptr;
      auto cit = fetchedNextCache.find(ni);
      if (cit != fetchedNextCache.end()) {
        if (!cit->second.ok) continue;
        nwPtr = &cit->second.weeks;
        ncPtr = &cit->second.classes;
      } else {
        if (extraTermsFetched >= MaxExtraTerms) break;
        ++extraTermsFetched;
        std::vector<TdtuParser::WeekEntry> nw;
        std::vector<TdtuParser::ClassItem> nc;
        ErrorInfo::Kind nKind = ErrorInfo::Kind::ApiError;
        int nCode = 0;
        std::string nDet;
        int nextRaw = 0;
        if (!fetchTermClasses(post, terms[ni], baseWeeks, creds.user, creds.pass, creds.deviceId,
                              res.token, attemptedRelogin, res.authFailed, profile, false,
                              nw, nc, nKind, nCode, nDet, &nextRaw)) {
          if (nKind == ErrorInfo::Kind::AuthFailed || res.authFailed || res.token.empty()) {
            res.errKind = nKind;
            res.httpCode = nCode;
            res.errDetail = nDet;
            return res;
          }
          fetchedNextCache[ni] = CachedTermData{};
          continue;
        }
        totalRawClasses += nextRaw;
        auto ins = fetchedNextCache.emplace(ni, CachedTermData{ true, std::move(nw), std::move(nc), nextRaw });
        nwPtr = &ins.first->second.weeks;
        ncPtr = &ins.first->second.classes;
      }
      for (const auto& c : *ncPtr) allClasses.push_back(c);
      const std::string minNext = collectedWeeks.empty()
        ? startMonday
        : TdtuDates::offsetCalendarDateStr(collectedWeeks.back().from, 7);
      if (!nwPtr->empty()) {
        for (const auto& w : *nwPtr) {
          if (w.fromIso >= minNext) pushWeek(w.fromIso);
          if (collectedWeeks.size() >= static_cast<size_t>(targetWeeks)) break;
        }
      } else {
        const auto nextClassMondays = extractSortedClassMondays(*ncPtr, "");
        for (const auto& m : nextClassMondays) {
          if (m >= minNext) pushWeek(m);
          if (collectedWeeks.size() >= static_cast<size_t>(targetWeeks)) break;
        }
      }
    }
  }
  fetchedNextCache.clear();

  // Keep verified-empty current week for Weekly view without consuming targetWeeks budget.
  if (!todayMonday.empty() && startMonday > todayMonday) {
    bool hasTodayWeek = false;
    for (const auto& w : collectedWeeks) {
      if (w.from == todayMonday) { hasTodayWeek = true; break; }
    }
    if (!hasTodayWeek) {
      const std::string todaySunday = TdtuDates::offsetCalendarDateStr(todayMonday, 6);
      if (!todaySunday.empty()) {
        collectedWeeks.push_back({ todayMonday, todaySunday, 0, true });
      }
    }
  }
  std::sort(collectedWeeks.begin(), collectedWeeks.end(),
            [](const TdtuParser::StoredWeek& a, const TdtuParser::StoredWeek& b) {
              return a.from < b.from;
            });

  allClasses = TdtuParser::dedupeClasses(allClasses);
  for (auto& w : collectedWeeks) {
    int cnt = 0;
    for (const auto& c : allClasses) {
      if (c.exactDate >= w.from && c.exactDate <= w.last) ++cnt;
    }
    w.count = cnt;
  }

  // Fetch exams (best-effort; preserve previous exams on transient non-auth failure).
  std::vector<TdtuParser::ExamItem> finalExams = previous.exams;
  std::string finalExamTerm = previous.examTerm;
  RawResponse etr = postWithSingleRelogin(post, "LichThi/GetListTerm", baseBody,
                                          creds.user, creds.pass, creds.deviceId,
                                          res.token, attemptedRelogin, res.authFailed, profile,
                                          res.errKind, res.httpCode, res.errDetail);
  if (etr.httpCode == 401) {
    return res;
  }
  if (!etr.truncated && etr.httpCode >= 200 && etr.httpCode < 300) {
    auto exTermsRoot = TdtuParser::parseJsonUnwrapped(etr.body.c_str(), etr.body.size());
    etr.body.clear();
    etr.body.shrink_to_fit();
    const auto exTerms = exTermsRoot ? TdtuParser::normalizeTerms(exTermsRoot.get()) : std::vector<TdtuParser::Term>{};
    exTermsRoot.reset();
    if (!exTerms.empty()) {
      int prefIdx = TdtuParser::matchPreferredExamTermIndex(exTerms, &terms[activeIdx]);
      if (prefIdx < 0) prefIdx = TdtuParser::resolveCurrentTermIndex(exTerms, {}, todayIso);
      const size_t primaryExIdx = prefIdx >= 0 ? static_cast<size_t>(prefIdx) : 0;

      auto loadExamTerm = [&](size_t idx, std::vector<TdtuParser::ExamItem>& outList, bool& fatalAuth) -> bool {
        fatalAuth = false;
        const std::string exTermId = !exTerms[idx].id.empty() ? exTerms[idx].id : exTerms[idx].value;
        std::string eb;
        appendFormField(eb, "termID", exTermId);
        appendFormField(eb, "deviceid", creds.deviceId);
        ErrorInfo::Kind ek = ErrorInfo::Kind::ApiError;
        int ec = 0;
        std::string ed;
        RawResponse er = postWithSingleRelogin(post, "LichThi/GetLichThi", eb,
                                               creds.user, creds.pass, creds.deviceId,
                                               res.token, attemptedRelogin, res.authFailed, profile,
                                               ek, ec, ed);
        if (er.httpCode == 401) {
          fatalAuth = true;
          res.errKind = ek;
          res.httpCode = ec;
          res.errDetail = ed;
          return false;
        }
        if (er.truncated || er.httpCode < 200 || er.httpCode >= 300) return false;
        auto erRoot = TdtuParser::parseJsonUnwrapped(er.body.c_str(), er.body.size());
        er.body.clear();
        er.body.shrink_to_fit();
        if (!erRoot) return false;
        outList = TdtuParser::normalizeExams(TdtuParser::extractExamItems(erRoot.get()));
        return true;
      };

      auto hasUpcoming = [&](const std::vector<TdtuParser::ExamItem>& list) {
        const std::string nowStr(now.localTime);
        for (const auto& ex : list) { if (ex.end > nowStr) return true; }
        return false;
      };

      std::vector<TdtuParser::ExamItem> bestExams;
      std::string bestTerm;
      bool gotExam = false;
      bool fatalAuth = false;
      if (loadExamTerm(primaryExIdx, bestExams, fatalAuth)) {
        gotExam = true;
        bestTerm = exTerms[primaryExIdx].label;
      } else if (fatalAuth) {
        return res;
      }
      if (!gotExam || !hasUpcoming(bestExams)) {
        for (size_t fi : TdtuParser::findFallbackExamTermIndices(exTerms, primaryExIdx, 3, 2)) {
          std::vector<TdtuParser::ExamItem> cand;
          if (!loadExamTerm(fi, cand, fatalAuth)) {
            if (fatalAuth) return res;
            continue;
          }
          if (hasUpcoming(cand)) {
            bestExams = std::move(cand);
            bestTerm = exTerms[fi].label;
            gotExam = true;
            break;
          }
          if ((!gotExam || bestExams.empty()) && !cand.empty()) {
            bestExams = std::move(cand);
            bestTerm = exTerms[fi].label;
            gotExam = true;
          }
        }
      }
      if (gotExam) {
        finalExams = std::move(bestExams);
        finalExamTerm = std::move(bestTerm);
      } else {
        res.partialWarning = true;
      }
    }
  } else {
    res.partialWarning = true;
  }

  // Filter classes to a sensible window (from todayMonday - 7d through max(+12 weeks, startMonday + targetWeeks)).
  const std::string minKeep = TdtuDates::offsetCalendarDateStr(todayMonday, -7);
  const std::string keep12 = TdtuDates::offsetCalendarDateStr(todayMonday, 12 * 7);
  const std::string keepStart = TdtuDates::offsetCalendarDateStr(startMonday, targetWeeks * 7);
  const std::string maxKeep = (!keepStart.empty() && keepStart > keep12) ? keepStart : keep12;
  std::vector<TdtuParser::ClassItem> kept;
  for (auto& c : allClasses) {
    if (c.exactDate >= minKeep && c.exactDate <= maxKeep) {
      kept.push_back(std::move(c));
    }
  }

  if (!profile.mssv.empty()) res.mssv = profile.mssv;
  if (!profile.fullName.empty()) res.fullName = profile.fullName;

  res.store.classes = std::move(kept);
  res.store.exams = std::move(finalExams);
  res.store.weeks = std::move(collectedWeeks);
  res.store.examTerm = std::move(finalExamTerm);
  res.store.mssv = res.mssv.empty() ? creds.user : res.mssv;
  res.store.fullName = res.fullName;
  res.store.lastSyncEpoch = nowEpochUtc;
  res.store.lastSyncHm = now.hhmm;

  const TdtuParser::Term& finalTerm = terms[activeIdx];
  res.stats.activeTermId = !finalTerm.intTermId.empty() ? finalTerm.intTermId : finalTerm.value;
  res.stats.activeTermLabel = finalTerm.label;
  res.stats.rawClasses = totalRawClasses;
  res.stats.keptClasses = static_cast<int>(res.store.classes.size());
  res.stats.examTermLabel = res.store.examTerm;
  res.stats.examCount = static_cast<int>(res.store.exams.size());

  res.ok = true;
  return res;
}

} // namespace TdtuApi
