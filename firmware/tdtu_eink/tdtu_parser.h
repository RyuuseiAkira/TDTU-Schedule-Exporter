// firmware/tdtu_eink/tdtu_parser.h — Pure C++17 TDTU Student Mobile API JSON parser and normalizer.
#pragma once

#include <algorithm>
#include <cJSON.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>
#include "tdtu_dates.h"

namespace TdtuParser {

constexpr size_t MaxTerms = 200;
constexpr size_t MaxWeeksTable = 500;
constexpr size_t MaxRawItems = 1000;
constexpr size_t MaxTuanLen = 120;
constexpr size_t MaxExpandedClasses = 1500;
constexpr size_t MaxStoredClasses = 600;
constexpr size_t MaxExams = 150;
constexpr size_t MaxTokenLen = 8192;

using Json = const cJSON*;
using JsonPtr = std::unique_ptr<cJSON, decltype(&cJSON_Delete)>;

struct Term {
  std::string value;
  std::string id;
  std::string termId;
  std::string intTermId;
  std::string semester;
  std::string strYear;
  std::string year;
  std::string label;
  bool selected = false;
};

struct WeekEntry {
  int order = 0;
  std::string fromIso;
  std::string toIso;
  std::string hocKy;
  std::string namHoc;
};

struct StoredWeek {
  std::string from; // Monday YYYY-MM-DD
  std::string last; // Sunday YYYY-MM-DD
  int count = 0;
  bool verified = true;
};

struct ClassItem {
  std::string name;
  std::string engName;
  std::string code;
  std::string room;
  std::string group;
  std::string note;
  std::string exactDate; // YYYY-MM-DD
  int dayOfWeek = 0;     // 0=Sun..6=Sat
  int periodStart = 1;
  int periodEnd = 1;
  bool absent = false;
};

struct ExamItem {
  std::string name;
  std::string engName;
  std::string code;
  std::string room;
  std::string start;    // YYYY-MM-DDTHH:MM:SS
  std::string end;      // YYYY-MM-DDTHH:MM:SS
  std::string examKind; // "midterm" | "final" | "second-final"
};

struct StudentProfile {
  std::string mssv;
  std::string fullName;
  bool hasSecondMajor = false;
};

struct LoginResult {
  bool ok = false;
  bool invalidCredentials = false;
  std::string token;
  std::string mssv;
  std::string fullName;
  std::string message;
};

struct ScheduleStore {
  std::vector<ClassItem> classes;
  std::vector<ExamItem> exams;
  std::vector<StoredWeek> weeks;
  std::string examTerm;
  std::string mssv;
  std::string fullName;
  int64_t lastSyncEpoch = 0;
  std::string lastSyncHm;

  bool hasData() const { return lastSyncEpoch > 0 || !classes.empty() || !exams.empty() || !weeks.empty(); }
};

inline Json field(Json obj, const char* key) {
  return (obj && cJSON_IsObject(obj)) ? cJSON_GetObjectItemCaseSensitive(obj, key) : nullptr;
}

inline std::string stripControlChars(const std::string& raw, size_t maxLen = 200) {
  std::string out;
  out.reserve(raw.size() < maxLen ? raw.size() : maxLen);
  for (unsigned char c : raw) {
    if (c < 0x20 || c == 0x7F) continue;
    out.push_back(static_cast<char>(c));
  }
  out = TdtuDates::trimStr(out);
  if (out.size() > maxLen) out.resize(maxLen);
  return out;
}

inline std::string asText(Json val, size_t maxLen = 200) {
  if (!val) return {};
  if (cJSON_IsString(val) && val->valuestring) return stripControlChars(val->valuestring, maxLen);
  if (cJSON_IsNumber(val)) {
    const double d = val->valuedouble;
    if (d != d) return {};
    char buf[40]{};
    if (d == static_cast<double>(static_cast<int64_t>(d)) && d >= -1e15 && d <= 1e15) {
      std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(static_cast<int64_t>(d)));
    } else {
      std::snprintf(buf, sizeof(buf), "%.6g", d);
    }
    return stripControlChars(buf, maxLen);
  }
  return {};
}

inline std::string rawStringPreservingSpaces(const cJSON* item, size_t maxLen = 200) {
  if (!item) return {};
  std::string raw;
  if (cJSON_IsString(item) && item->valuestring) {
    raw = item->valuestring;
  } else if (cJSON_IsNumber(item)) {
    const double d = item->valuedouble;
    if (d != d) return {};
    char buf[40]{};
    if (d == static_cast<double>(static_cast<int64_t>(d)) && d >= -1e15 && d <= 1e15) {
      std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(static_cast<int64_t>(d)));
    } else {
      std::snprintf(buf, sizeof(buf), "%.6g", d);
    }
    raw = buf;
  } else {
    return {};
  }
  std::string out;
  out.reserve(raw.size() < maxLen ? raw.size() : maxLen);
  for (unsigned char c : raw) {
    if ((c < 0x20 && c != '\t') || c == 0x7F) continue;
    out.push_back(static_cast<char>(c));
    if (out.size() >= maxLen) break;
  }
  return out;
}

inline std::string firstText(Json obj, std::initializer_list<const char*> keys, size_t maxLen = 200) {
  for (const char* key : keys) {
    std::string t = asText(field(obj, key), maxLen);
    if (!t.empty()) return t;
  }
  return {};
}

inline bool isNonPositiveIntStr(const std::string& s) {
  if (s.empty()) return false;
  size_t i = (s[0] == '-') ? 1 : 0;
  if (i == s.size()) return false;
  for (; i < s.size(); ++i) {
    if (!TdtuDates::isDigitChar(s[i])) return false;
  }
  return std::strtoll(s.c_str(), nullptr, 10) <= 0;
}

inline std::string firstPositiveText(Json obj, std::initializer_list<const char*> keys, size_t maxLen = 32) {
  for (const char* key : keys) {
    std::string t = asText(field(obj, key), maxLen);
    if (t.empty() || isNonPositiveIntStr(t)) continue;
    return t;
  }
  return {};
}

inline bool parseFiniteInt(Json val, int& out) {
  if (!val) return false;
  if (cJSON_IsNumber(val)) {
    const double d = val->valuedouble;
    if (d != d || d < -2e9 || d > 2e9) return false;
    out = static_cast<int>(d);
    return true;
  }
  if (cJSON_IsString(val) && val->valuestring) {
    const std::string s = TdtuDates::trimStr(val->valuestring);
    if (s.empty()) return false;
    char* end = nullptr;
    const double d = std::strtod(s.c_str(), &end);
    if (end == s.c_str() || *end != '\0' || d != d || d < -2e9 || d > 2e9) return false;
    out = static_cast<int>(d);
    return true;
  }
  return false;
}

inline bool boundedJsonDepth(const char* json, size_t length, int maxDepth = 16) {
  int depth = 0;
  bool quoted = false;
  for (size_t i = 0; i < length; ++i) {
    const char c = json[i];
    if (!c) return false;
    if (c == '\\' && quoted) {
      if (++i == length || !json[i]) return false;
    } else if (c == '"') {
      quoted = !quoted;
    } else if (!quoted) {
      if (c == '{' || c == '[') ++depth;
      else if (c == '}' || c == ']') --depth;
      if (depth < 0 || depth > maxDepth) return false;
    }
  }
  return depth == 0 && !quoted;
}

inline JsonPtr parseJsonUnwrapped(const char* raw, size_t length, int maxDepth = 16) {
  JsonPtr root(nullptr, cJSON_Delete);
  if (!raw || length == 0) return root;
  // Skip UTF-8 BOM if present.
  if (length >= 3 && static_cast<uint8_t>(raw[0]) == 0xEF &&
      static_cast<uint8_t>(raw[1]) == 0xBB && static_cast<uint8_t>(raw[2]) == 0xBF) {
    raw += 3;
    length -= 3;
  }
  while (length > 0 && (raw[0] == ' ' || raw[0] == '\t' || raw[0] == '\r' || raw[0] == '\n')) {
    ++raw; --length;
  }
  while (length > 0 && (raw[length - 1] == ' ' || raw[length - 1] == '\t' || raw[length - 1] == '\r' || raw[length - 1] == '\n')) {
    --length;
  }
  if (length == 0 || !boundedJsonDepth(raw, length, maxDepth)) return root;
  root.reset(cJSON_ParseWithLengthOpts(raw, length, nullptr, false));
  if (root && cJSON_IsString(root.get()) && root->valuestring) {
    const std::string inner = TdtuDates::trimStr(root->valuestring);
    if (!inner.empty() && (inner[0] == '{' || inner[0] == '[') &&
        boundedJsonDepth(inner.c_str(), inner.size(), maxDepth)) {
      JsonPtr unwrapped(cJSON_ParseWithLengthOpts(inner.c_str(), inner.size(), nullptr, false), cJSON_Delete);
      if (unwrapped) root = std::move(unwrapped);
    }
  }
  return root;
}

inline bool hasControlChars(const std::string& s) {
  for (unsigned char c : s) {
    if (c < 0x20 || c == 0x7F) return true;
  }
  return false;
}

inline std::string stripBearerPrefix(const std::string& raw) {
  std::string s = TdtuDates::trimStr(raw);
  if (s.size() >= 6 && TdtuDates::toLowerAscii(s.substr(0, 6)) == "bearer") {
    if (s.size() == 6 || s[6] == ' ' || s[6] == '\t') {
      return TdtuDates::trimStr(s.substr(6));
    }
  }
  return s;
}

inline std::string sanitizeToken(const std::string& raw) {
  if (raw.empty() || hasControlChars(raw)) return {};
  const std::string cleaned = stripBearerPrefix(raw);
  if (cleaned.empty() || cleaned.size() > MaxTokenLen) return {};
  return cleaned;
}

inline std::string sanitizeErrorMessage(const std::string& raw, const std::string& secret = "") {
  std::string text;
  text.reserve(raw.size());
  for (unsigned char c : raw) {
    text.push_back((c < 0x20 || c == 0x7F) ? ' ' : static_cast<char>(c));
  }
  if (!secret.empty()) {
    size_t pos = 0;
    while ((pos = text.find(secret, pos)) != std::string::npos) {
      text.replace(pos, secret.size(), "***");
      pos += 3;
    }
  }
  text = TdtuDates::trimStr(text);
  if (text.size() > 200) text.resize(200);
  return text;
}

inline LoginResult parseLoginResponse(Json root, const std::string& fallbackUser, const std::string& secret = "") {
  LoginResult out{};
  if (!root || !cJSON_IsObject(root)) {
    out.message = "Invalid login response";
    return out;
  }
  const char* tokenKeys[] = { "id_token", "token", "Token", "access_token" };
  bool sawMalformed = false;
  for (const char* key : tokenKeys) {
    Json tv = field(root, key);
    if (tv && cJSON_IsString(tv) && tv->valuestring) {
      const std::string rawTok(tv->valuestring);
      const std::string tok = sanitizeToken(rawTok);
      if (!tok.empty() && out.token.empty()) out.token = tok;
      else if (tok.empty() && (hasControlChars(rawTok) || stripBearerPrefix(rawTok).size() > MaxTokenLen)) {
        sawMalformed = true;
      }
    }
  }
  Json loginFlag = field(root, "login");
  const bool explicitFalse = loginFlag && cJSON_IsFalse(loginFlag);
  const bool hasLoginTrue = loginFlag && cJSON_IsTrue(loginFlag);
  if (explicitFalse || (!hasLoginTrue && out.token.empty() && !sawMalformed)) {
    out.invalidCredentials = true;
    const std::string srvMsg = sanitizeErrorMessage(asText(field(root, "message"), 200), secret);
    out.message = srvMsg.empty() ? "Invalid student ID or password" : srvMsg;
    return out;
  }
  if (out.token.empty()) {
    out.message = "Login response missing id_token";
    return out;
  }
  out.ok = true;
  out.mssv = firstText(root, { "username" }, 32);
  if (out.mssv.empty()) out.mssv = stripControlChars(fallbackUser, 32);
  out.fullName = firstText(root, { "fullName", "FullName", "HoTen" }, 120);
  return out;
}

inline StudentProfile normalizeStudentProfile(Json root) {
  StudentProfile p{};
  Json src = field(root, "sinhVien");
  if (!cJSON_IsObject(src)) src = field(root, "SinhVien");
  if (!cJSON_IsObject(src)) src = root;
  if (!cJSON_IsObject(src)) return p;
  p.mssv = firstText(src, { "MSSV", "mssv", "username" }, 32);
  p.fullName = firstText(src, { "HoTen", "FullName", "fullName" }, 120);
  if (p.fullName.empty()) {
    const std::string hoLot = asText(field(src, "HoLot"), 80);
    const std::string ten = asText(field(src, "Ten"), 40);
    p.fullName = stripControlChars(hoLot + (hoLot.empty() || ten.empty() ? "" : " ") + ten, 120);
  }
  p.hasSecondMajor = !firstText(src, { "LopCN2", "secondMajorClass" }, 60).empty();
  return p;
}

inline Json firstArray(Json obj, std::initializer_list<const char*> keys) {
  if (!obj) return nullptr;
  if (cJSON_IsArray(obj)) return obj;
  if (!cJSON_IsObject(obj)) return nullptr;
  for (Json container : { obj, field(obj, "data"), field(obj, "d") }) {
    if (!cJSON_IsObject(container)) continue;
    for (const char* k : keys) {
      Json v = field(container, k);
      if (cJSON_IsArray(v)) return v;
    }
  }
  return nullptr;
}

inline Json extractTimetableItems(Json root) {
  return firstArray(root, { "lstThoiKhoaBieu", "LstThoiKhoaBieu", "items" });
}

inline Json extractColorLegend(Json root) {
  if (cJSON_IsArray(root)) return nullptr;
  return firstArray(root, { "lstThoiKhoaBieuColor", "LstThoiKhoaBieuColor", "lstColor", "colorLegend" });
}

inline Json extractExamItems(Json root) {
  return firstArray(root, { "lstLichThi", "LstLichThi", "exams", "items" });
}

inline bool isSentinelYear(int year) {
  return year < 1900 || year > 9999;
}

// Parse ISO (with/without TZ), YYYY/MM/DD, DD/MM/YYYY, DD-MM-YYYY, or /Date(ms)/ into Vietnam YYYY-MM-DD.
inline bool parseApiDate(const std::string& raw, std::string& outIso) {
  outIso.clear();
  const std::string s = TdtuDates::trimStr(raw);
  if (s.empty()) return false;
  if (s.rfind("0001-01-01", 0) == 0 || s.rfind("01/01/0001", 0) == 0 ||
      s.rfind("01-01-0001", 0) == 0 || s.rfind("0001/01/01", 0) == 0) {
    return false;
  }
  // ASP.NET /Date(ms[+-HHMM])/
  if (s.rfind("/Date(", 0) == 0) {
    char* end = nullptr;
    const long long ms = std::strtoll(s.c_str() + 6, &end, 10);
    if (end == s.c_str() + 6) return false;
    const int64_t epochSec = (ms >= 0) ? (ms / 1000LL) : ((ms - 999LL) / 1000LL);
    const TdtuDates::LocalTime lt = TdtuDates::localTimeFromEpoch(epochSec);
    if (isSentinelYear(lt.year)) return false;
    outIso = lt.dateIso;
    return true;
  }
  // ISO YYYY-MM-DD...
  if (s.size() >= 10 && s[4] == '-' && s[7] == '-') {
    const std::string prefix = s.substr(0, 10);
    int y = 0; unsigned m = 0, d = 0;
    if (!TdtuDates::parseIsoParts(prefix.c_str(), y, m, d) || isSentinelYear(y)) return false;
    // Check explicit timezone suffix after time part (e.g. 2025-08-17T17:00Z, 2025-08-17T17:00+00:00, or 2025-08-17T17:00:00Z)
    if (s.size() >= 16 && (s[10] == 'T' || s[10] == ' ') &&
        TdtuDates::isDigitChar(s[11]) && TdtuDates::isDigitChar(s[12]) && s[13] == ':' &&
        TdtuDates::isDigitChar(s[14]) && TdtuDates::isDigitChar(s[15])) {
      const int hh = (s[11] - '0') * 10 + (s[12] - '0');
      const int mm = (s[14] - '0') * 10 + (s[15] - '0');
      int ss = 0;
      size_t tzPos = 16;
      if (s.size() >= 19 && s[16] == ':' &&
          TdtuDates::isDigitChar(s[17]) && TdtuDates::isDigitChar(s[18])) {
        ss = (s[17] - '0') * 10 + (s[18] - '0');
        tzPos = 19;
        if (tzPos < s.size() && s[tzPos] == '.') {
          ++tzPos;
          while (tzPos < s.size() && TdtuDates::isDigitChar(s[tzPos])) ++tzPos;
        }
      }
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59 &&
          tzPos < s.size() && (s[tzPos] == 'Z' || s[tzPos] == 'z' || s[tzPos] == '+' || s[tzPos] == '-')) {
        bool tzValid = false;
        int tzOffSec = 0;
        if (s[tzPos] == 'Z' || s[tzPos] == 'z') {
          tzValid = (tzPos + 1 == s.size());
        } else {
          const int sign = s[tzPos] == '-' ? -1 : 1;
          const size_t rem = s.size() - (tzPos + 1);
          const char* p = s.c_str() + tzPos + 1;
          int th = -1, tm = -1;
          if (rem == 5 && TdtuDates::isDigitChar(p[0]) && TdtuDates::isDigitChar(p[1]) && p[2] == ':' &&
              TdtuDates::isDigitChar(p[3]) && TdtuDates::isDigitChar(p[4])) {
            th = (p[0] - '0') * 10 + (p[1] - '0');
            tm = (p[3] - '0') * 10 + (p[4] - '0');
          } else if (rem == 4 && TdtuDates::isDigitChar(p[0]) && TdtuDates::isDigitChar(p[1]) &&
                     TdtuDates::isDigitChar(p[2]) && TdtuDates::isDigitChar(p[3])) {
            th = (p[0] - '0') * 10 + (p[1] - '0');
            tm = (p[2] - '0') * 10 + (p[3] - '0');
          }
          if (th >= 0 && th <= 23 && tm >= 0 && tm <= 59) {
            tzOffSec = sign * (th * 3600 + tm * 60);
            tzValid = true;
          }
        }
        if (tzValid) {
          const int64_t utcEpoch = TdtuDates::daysFromCivil(y, m, d) * 86400LL +
                                   hh * 3600LL + mm * 60LL + ss - tzOffSec;
          const TdtuDates::LocalTime vn = TdtuDates::localTimeFromEpoch(utcEpoch);
          if (isSentinelYear(vn.year)) return false;
          outIso = vn.dateIso;
          return true;
        }
      }
    }
    outIso = prefix;
    return true;
  }
  // YYYY/MM/DD
  int a = 0, b = 0, c = 0;
  char sep1 = 0, sep2 = 0;
  if (std::sscanf(s.c_str(), "%d%c%d%c%d", &a, &sep1, &b, &sep2, &c) == 5) {
    char buf[11]{};
    if (sep1 == '/' && sep2 == '/' && a >= 1900 && a <= 9999) {
      if (TdtuDates::formatIsoDate(a, static_cast<unsigned>(b), static_cast<unsigned>(c), buf)) {
        outIso = buf; return true;
      }
    } else if ((sep1 == '/' || sep1 == '-') && sep2 == sep1 && c >= 1900 && c <= 9999) {
      if (TdtuDates::formatIsoDate(c, static_cast<unsigned>(b), static_cast<unsigned>(a), buf)) {
        outIso = buf; return true;
      }
    }
  }
  return false;
}

inline bool firstApiDate(Json obj, std::initializer_list<const char*> keys, std::string& outIso) {
  outIso.clear();
  for (const char* k : keys) {
    if (parseApiDate(asText(field(obj, k), 48), outIso)) return true;
  }
  return false;
}

inline int mapThuToDayOfWeek(Json val) {
  auto thuToDow = [](int n) -> int { return (n >= 2 && n <= 8) ? (n == 8 ? 0 : n - 1) : -1; };
  if (!val) return -1;
  if (cJSON_IsNumber(val)) {
    const double d = val->valuedouble;
    const int n = static_cast<int>(d);
    return (d == static_cast<double>(n)) ? thuToDow(n) : -1;
  }
  if (!cJSON_IsString(val) || !val->valuestring) return -1;
  const std::string plain = TdtuDates::stripDiacritics(val->valuestring, true, true);
  if (plain.empty()) return -1;
  if (plain == "cn" || plain == "chu nhat" || plain == "sun" || plain == "sunday") return 0;
  if (plain.size() == 1 && TdtuDates::isDigitChar(plain[0])) return thuToDow(plain[0] - '0');
  if (plain.rfind("thu ", 0) == 0 && plain.size() == 5 && TdtuDates::isDigitChar(plain[4])) return thuToDow(plain[4] - '0');
  if (plain.rfind("thu", 0) == 0 && plain.size() == 4 && TdtuDates::isDigitChar(plain[3])) return thuToDow(plain[3] - '0');
  if (plain.size() == 2 && plain[0] == 't' && TdtuDates::isDigitChar(plain[1])) return thuToDow(plain[1] - '0');
  return -1;
}

inline std::string normalizeGroupToken(const std::string& raw, const char* prefixAscii) {
  std::string token = stripControlChars(raw, 40);
  if (token.empty()) return {};
  const std::string plain = TdtuDates::stripDiacritics(token, true, true);
  const size_t plen = std::strlen(prefixAscii);
  if (plain.rfind(prefixAscii, 0) == 0) {
    // Skip corresponding leading chars in original token (best effort by word boundary).
    size_t sp = token.find(' ');
    if (sp != std::string::npos) token = TdtuDates::trimStr(token.substr(sp + 1));
    else if (token.size() >= plen) token = TdtuDates::trimStr(token.substr(plen));
  }
  if (token.empty()) return {};
  bool allDigits = true;
  for (char c : token) { if (!TdtuDates::isDigitChar(c)) { allDigits = false; break; } }
  if (allDigits) {
    const long n = std::strtol(token.c_str(), nullptr, 10);
    return n > 0 ? std::to_string(n) : std::string();
  }
  return token;
}

inline std::string formatGroupLabel(const std::string& nhom, const std::string& toTH) {
  const std::string g = normalizeGroupToken(nhom, "nhom");
  const std::string s = normalizeGroupToken(toTH, "to");
  if (!g.empty() && !s.empty()) return stripControlChars("Nhom " + g + " - To " + s, 60);
  if (!g.empty()) return stripControlChars("Nhom " + g, 60);
  if (!s.empty()) return stripControlChars("To " + s, 60);
  return {};
}

inline std::string stripEmbeddedStatusSuffix(const std::string& raw) {
  std::string name = TdtuDates::trimStr(raw);
  bool changed = true;
  while (changed && !name.empty()) {
    changed = false;
    if (name.back() == ')') {
      const size_t open = name.rfind('(');
      if (open != std::string::npos) {
        const std::string inside = TdtuDates::stripDiacritics(name.substr(open + 1, name.size() - open - 2), true, true);
        if (inside == "gv day bu" || inside == "day bu" || inside == "gv hoc bu" || inside == "hoc bu" ||
            inside == "gv bao vang" || inside == "bao vang") {
          name = TdtuDates::trimStr(name.substr(0, open));
          changed = true;
        }
      }
    }
  }
  return name;
}

struct ScheduleClassification {
  bool absent = false;
  bool makeup = false;
  std::string note;
};

struct ColorLegendBucket {
  std::vector<std::string> typeTokens;
  std::vector<std::string> texts;
};

inline std::unordered_map<std::string, ColorLegendBucket> buildColorLegendIndex(Json colorLegend) {
  std::unordered_map<std::string, ColorLegendBucket> idx;
  if (!cJSON_IsArray(colorLegend)) return idx;
  for (Json item = colorLegend->child; item; item = item->next) {
    if (!cJSON_IsObject(item)) continue;
    const std::string color = TdtuDates::toLowerAscii(asText(field(item, "ColorCode"), 32));
    if (color.empty()) continue;
    auto& b = idx[color];
    for (const char* k : { "ScheduldeType", "ScheduleType" }) {
      const std::string t = asText(field(item, k), 200);
      if (!t.empty()) { b.typeTokens.push_back(t); b.texts.push_back(t); }
    }
    const std::string n = asText(field(item, "Name"), 200);
    if (!n.empty()) b.texts.push_back(n);
  }
  return idx;
}

inline ScheduleClassification classifyScheduleEntry(Json entry,
                                                    const std::unordered_map<std::string, ColorLegendBucket>& legend) {
  ScheduleClassification res{};
  if (!cJSON_IsObject(entry)) return res;

  std::vector<std::string> typeTokens;
  std::string combined;
  auto appendText = [&](const std::string& t) {
    if (t.empty()) return;
    if (!combined.empty()) combined.push_back(' ');
    combined += t;
  };
  for (const char* k : { "ScheduldeType", "ScheduleType" }) {
    const std::string t = asText(field(entry, k), 200);
    if (!t.empty()) { typeTokens.push_back(t); appendText(t); }
  }
  for (const char* k : { "TenMonHoc", "TenMH" }) appendText(asText(field(entry, k), 200));
  const std::string color = TdtuDates::toLowerAscii(asText(field(entry, "ColorCode"), 32));
  auto lit = color.empty() ? legend.end() : legend.find(color);
  if (lit != legend.end()) {
    for (const auto& t : lit->second.typeTokens) typeTokens.push_back(t);
    for (const auto& t : lit->second.texts) appendText(t);
  }
  const std::string plain = TdtuDates::stripDiacritics(combined, true, true);

  Json bv = field(entry, "BaoVang");
  bool bvFlag = bv && (cJSON_IsTrue(bv) ||
                       (cJSON_IsNumber(bv) && static_cast<int>(bv->valuedouble) == 1) ||
                       (cJSON_IsString(bv) && bv->valuestring &&
                        TdtuDates::toLowerAscii(TdtuDates::trimStr(bv->valuestring)) == "true"));
  res.absent = bvFlag;
  for (const char* kw : { "bao vang", "gv bao vang", "baovang", "absent" }) {
    if (!res.absent && TdtuDates::containsTokenCI(plain, kw)) res.absent = true;
  }
  for (const auto& t : typeTokens) {
    const std::string tr = TdtuDates::trimStr(t);
    if (tr == "P" || tr == "p") { res.makeup = true; break; }
  }
  for (const char* kw : { "day bu", "hoc bu", "daybu", "hocbu", "make up", "makeup" }) {
    if (!res.makeup && TdtuDates::containsTokenCI(plain, kw)) res.makeup = true;
  }
  if (res.absent && res.makeup) res.note = "GV bao vang, GV day bu";
  else if (res.absent) res.note = "GV bao vang";
  else if (res.makeup) res.note = "GV day bu";
  return res;
}

inline std::vector<Term> normalizeTerms(Json root) {
  std::vector<Term> out;
  Json list = firstArray(root, { "terms", "Terms", "lstTerm", "LstTerm", "listHocKy" });
  if (!cJSON_IsArray(list)) return out;
  for (Json item = list->child; item && out.size() < MaxTerms; item = item->next) {
    if (!cJSON_IsObject(item)) continue;
    const std::string id = firstPositiveText(item, { "ID", "id", "TermID", "intTermID", "NHHK", "value" }, 32);
    if (id.empty()) continue;
    if (std::any_of(out.begin(), out.end(), [&](const Term& e) { return e.value == id; })) continue;
    Term t{};
    t.value = t.id = id;
    t.termId = firstPositiveText(item, { "TermID", "termId", "intTermID", "ID", "NHHK", "value" }, 32);
    t.intTermId = firstPositiveText(item, { "intTermID", "intTermId", "TermID", "ID", "NHHK", "value" }, 32);
    t.semester = firstPositiveText(item, { "Semester", "semester" }, 16);
    t.strYear = t.year = firstPositiveText(item, { "strYear", "Year", "NamHoc", "year" }, 32);
    t.label = firstText(item, { "DisplayName", "TenDayDu", "label" }, 80);
    if (t.label.empty()) t.label = id;
    for (const char* k : { "selected", "Selected", "isCurrent", "IsCurrent" }) {
      Json sv = field(item, k);
      if (sv && cJSON_IsTrue(sv)) { t.selected = true; break; }
    }
    out.push_back(std::move(t));
  }
  return out;
}

inline void sortWeeks(std::vector<WeekEntry>& weeks) {
  std::sort(weeks.begin(), weeks.end(), [](const WeekEntry& a, const WeekEntry& b) {
    const bool aHas = a.order > 0, bHas = b.order > 0;
    if (aHas != bHas) return aHas;
    return (aHas && a.order != b.order) ? (a.order < b.order) : (a.fromIso < b.fromIso);
  });
}

inline std::vector<WeekEntry> normalizeWeeksTable(Json root) {
  std::vector<WeekEntry> out;
  Json list = firstArray(root, { "lstTuanHoc", "LstTuanHoc", "weeks", "Weeks" });
  if (!cJSON_IsArray(list)) return out;
  for (Json item = list->child; item && out.size() < MaxWeeksTable; item = item->next) {
    if (!cJSON_IsObject(item)) continue;
    std::string rawFrom, parsedTo;
    if (!firstApiDate(item, { "NgayBatDau", "NgayBatDauStr", "fromIso" }, rawFrom)) continue;
    const std::string fromIso = TdtuDates::mondayOfIsoStr(rawFrom);
    if (fromIso.empty()) continue;
    firstApiDate(item, { "NgayKetThuc", "NgayKetThucStr", "toIso" }, parsedTo);
    const std::string toIso = (!parsedTo.empty() && parsedTo >= fromIso)
      ? parsedTo
      : TdtuDates::offsetCalendarDateStr(fromIso, 6);
    int order = 0;
    if (!parseFiniteInt(field(item, "ThuTuTheoNamHoc"), order)) parseFiniteInt(field(item, "order"), order);
    out.push_back({ order, fromIso, toIso.empty() ? fromIso : toIso,
                    firstText(item, { "HocKy", "hocKy" }, 16), firstText(item, { "NamHoc", "namHoc" }, 32) });
  }
  sortWeeks(out);
  return out;
}

inline std::string normalizeAcademicYearStart(const std::string& raw) {
  const int y = TdtuDates::extractSemesterYear(raw);
  return y >= 0 ? std::to_string(y) : std::string();
}

inline std::string normalizeHocKyDigit(const std::string& raw) {
  const std::string plain = TdtuDates::stripDiacritics(raw, true, true);
  if (plain.empty()) return {};
  // Exact multi-zero digit: ^0*([1-3])$
  {
    size_t z = 0;
    while (z < plain.size() && plain[z] == '0') ++z;
    if (z + 1 == plain.size() && plain[z] >= '1' && plain[z] <= '3') {
      return std::string(1, plain[z]);
    }
  }
  // 5-digit NHHK term ID: ^(19|20)\d\d([1-3])$
  if (plain.size() == 5 &&
      ((plain[0] == '2' && plain[1] == '0') || (plain[0] == '1' && plain[1] == '9')) &&
      TdtuDates::isDigitChar(plain[2]) && TdtuDates::isDigitChar(plain[3]) &&
      plain[4] >= '1' && plain[4] <= '3') {
    return std::string(1, plain[4]);
  }
  // Summer semester token ("he", "hk he", "hoc ky he")
  if (TdtuDates::containsTokenCI(plain, "he")) return "3";
  // Prefixed numeric or Roman: (hk|hoc ky) [du thinh] 0*[1-3] or (iii|ii|i)
  const char* prefixes[2] = { "hoc ky", "hk" };
  for (const char* prefix : prefixes) {
    const size_t plen = std::strlen(prefix);
    size_t pos = 0;
    while ((pos = plain.find(prefix, pos)) != std::string::npos) {
      const bool leftOk = (pos == 0) || !TdtuDates::isAlnumChar(plain[pos - 1]);
      if (!leftOk) { pos += plen; continue; }
      size_t k = pos + plen;
      while (k < plain.size() && plain[k] == ' ') ++k;
      if (plain.compare(k, 8, "du thinh") == 0) {
        k += 8;
        while (k < plain.size() && plain[k] == ' ') ++k;
      }
      size_t d = k;
      while (d < plain.size() && plain[d] == '0') ++d;
      if (d < plain.size() && plain[d] >= '1' && plain[d] <= '3' &&
          (d + 1 >= plain.size() || !TdtuDates::isDigitChar(plain[d + 1]))) {
        return std::string(1, plain[d]);
      }
      if (plain.compare(k, 3, "iii") == 0 && (k + 3 >= plain.size() || !TdtuDates::isAlnumChar(plain[k + 3]))) return "3";
      if (plain.compare(k, 2, "ii") == 0 && (k + 2 >= plain.size() || !TdtuDates::isAlnumChar(plain[k + 2]))) return "2";
      if (plain.compare(k, 1, "i") == 0 && (k + 1 >= plain.size() || !TdtuDates::isAlnumChar(plain[k + 1]))) return "1";
      pos += plen;
    }
  }
  // Standalone Roman token: iii, ii, i
  if (TdtuDates::containsTokenCI(plain, "iii")) return "3";
  if (TdtuDates::containsTokenCI(plain, "ii")) return "2";
  if (TdtuDates::containsTokenCI(plain, "i")) return "1";
  const int p = TdtuDates::extractSemesterPart(raw);
  return (p >= 1 && p <= 3) ? std::to_string(p) : plain;
}

inline std::vector<WeekEntry> filterWeeksForTerm(const std::vector<WeekEntry>& weeksTable,
                                                 const Term& term,
                                                 bool allowYearFallback = true) {
  std::vector<WeekEntry> valid;
  bool hasYearMeta = false, hasHocKyMeta = false;
  for (const auto& w : weeksTable) {
    if (!TdtuDates::isValidIsoDate(w.fromIso)) continue;
    valid.push_back(w);
    if (!w.namHoc.empty()) hasYearMeta = true;
    if (!w.hocKy.empty()) hasHocKyMeta = true;
  }
  if (valid.empty() || (!hasYearMeta && !hasHocKyMeta)) { sortWeeks(valid); return valid; }

  // Tier 1: exact HocKy == intTermId && NamHoc == strYear
  const std::string targetInt = !term.intTermId.empty() ? term.intTermId
    : (!term.termId.empty() ? term.termId : term.value);
  const std::string targetYear = !term.strYear.empty() ? term.strYear : term.year;
  if (!targetInt.empty() && !targetYear.empty()) {
    std::vector<WeekEntry> primary;
    for (const auto& w : valid) {
      if (w.hocKy == targetInt && w.namHoc == targetYear) primary.push_back(w);
    }
    if (!primary.empty()) { sortWeeks(primary); return primary; }
  }

  // Tier 2: normalized year + semester digit
  std::string targetYearKey = normalizeAcademicYearStart(term.strYear);
  if (targetYearKey.empty()) targetYearKey = normalizeAcademicYearStart(term.year);
  if (targetYearKey.empty()) targetYearKey = normalizeAcademicYearStart(term.label);
  auto isSemesterDigit = [](const std::string& s) {
    return s.size() == 1 && s[0] >= '1' && s[0] <= '3';
  };
  std::string targetHk = normalizeHocKyDigit(term.semester);
  if (!isSemesterDigit(targetHk)) {
    const int p = TdtuDates::extractSemesterPart(term.label);
    if (p >= 1 && p <= 3) {
      targetHk = std::to_string(p);
    } else {
      targetHk = normalizeHocKyDigit(term.label);
    }
  }
  if (!isSemesterDigit(targetHk)) {
    for (const std::string* cand : { &term.termId, &term.value }) {
      const std::string d = normalizeHocKyDigit(*cand);
      if (isSemesterDigit(d)) { targetHk = d; break; }
    }
  }
  if (!isSemesterDigit(targetHk)) targetHk.clear();
  const bool reqYear = !targetYearKey.empty() && hasYearMeta;
  const bool reqHk = !targetHk.empty() && hasHocKyMeta;
  if (!reqYear && !reqHk) { sortWeeks(valid); return valid; }

  std::vector<WeekEntry> secondary;
  for (const auto& w : valid) {
    if (reqYear && normalizeAcademicYearStart(w.namHoc) != targetYearKey) continue;
    if (reqHk && (w.hocKy.empty() || (normalizeHocKyDigit(w.hocKy) != targetHk &&
                                      (targetInt.empty() || w.hocKy != targetInt)))) continue;
    secondary.push_back(w);
  }
  if (!secondary.empty()) { sortWeeks(secondary); return secondary; }

  // Tier 3: year-only fallback if allowed
  if (allowYearFallback && !targetYearKey.empty()) {
    std::vector<WeekEntry> fallback;
    for (const auto& w : valid) {
      if (normalizeAcademicYearStart(w.namHoc) == targetYearKey) fallback.push_back(w);
    }
    sortWeeks(fallback);
    return fallback;
  }
  return {};
}

inline void sortClasses(std::vector<ClassItem>& classes) {
  std::sort(classes.begin(), classes.end(), [](const ClassItem& a, const ClassItem& b) {
    if (a.exactDate != b.exactDate) return a.exactDate < b.exactDate;
    if (a.periodStart != b.periodStart) return a.periodStart < b.periodStart;
    if (a.periodEnd != b.periodEnd) return a.periodEnd < b.periodEnd;
    if (a.code != b.code) return a.code < b.code;
    return a.name < b.name;
  });
}

inline std::vector<ClassItem> expandTimetableClasses(Json items, Json colorLegend,
                                                     const std::vector<WeekEntry>& weeksTable,
                                                     const Term* term = nullptr) {
  std::vector<ClassItem> results;
  if (!cJSON_IsArray(items)) return results;
  const auto legend = buildColorLegendIndex(colorLegend);
  std::vector<WeekEntry> weeks = term ? filterWeeksForTerm(weeksTable, *term) : weeksTable;
  sortWeeks(weeks);

  size_t rawSeen = 0;
  for (Json entry = items->child; entry && rawSeen < MaxRawItems && results.size() < MaxExpandedClasses;
       entry = entry->next, ++rawSeen) {
    if (!cJSON_IsObject(entry)) continue;

    int rawPeriodStart = 0, rawSpan = 1;
    if (!parseFiniteInt(field(entry, "TietBatDau"), rawPeriodStart)) continue;
    if (!parseFiniteInt(field(entry, "SoTiet"), rawSpan)) rawSpan = 1;
    const int periodStart = std::min(16, std::max(1, rawPeriodStart));
    const int periodEnd = std::min(16, periodStart + std::max(1, rawSpan) - 1);

    const std::string code = firstText(entry, { "MaMH", "MonHocID", "code" }, 32);
    const std::string rawName = firstText(entry, { "TenMonHoc", "TenMH", "TenMon", "TenMonEn", "MaMH" }, 200);
    std::string name = stripEmbeddedStatusSuffix(rawName);
    if (name.empty()) name = rawName.empty() ? code : rawName;
    if (name.empty()) continue;

    const std::string engName = firstText(entry, { "TenMonHocEn", "TenMonEn", "engName" }, 200);
    const std::string group = formatGroupLabel(asText(field(entry, "Nhom"), 40), asText(field(entry, "ToTH"), 40));
    const std::string room = firstText(entry, { "Phong", "room" }, 100);
    const ScheduleClassification clsInfo = classifyScheduleEntry(entry, legend);

    const std::string tuan = rawStringPreservingSpaces(field(entry, "Tuan"), MaxTuanLen + 60);
    const size_t firstActive = tuan.find_first_not_of("- \t");

    std::string beginDate;
    firstApiDate(entry, { "BeginDate", "BeginDateStr" }, beginDate);
    auto emit = [&](const std::string& exact, int dow) {
      if (!exact.empty()) {
        results.push_back({ name, engName, code, room, group, clsInfo.note, exact, dow, periodStart, periodEnd, clsInfo.absent });
      }
    };

    if (firstActive != std::string::npos) {
      const int dow = mapThuToDayOfWeek(field(entry, "Thu"));
      if (dow < 0) continue;
      if (!beginDate.empty()) {
        const size_t trimmedLen = std::min(MaxTuanLen, tuan.size() - firstActive);
        const int beginDow = TdtuDates::dayOfWeekOfIso(beginDate.c_str());
        const int deltaDays = (dow == 0 ? 7 : dow) - (beginDow == 0 ? 7 : beginDow);
        for (size_t i = 0; i < trimmedLen && results.size() < MaxExpandedClasses; ++i) {
          const char ch = tuan[firstActive + i];
          if (ch == '-' || ch == ' ' || ch == '\t') continue;
          emit(TdtuDates::offsetCalendarDateStr(beginDate, deltaDays + static_cast<int>(i) * 7), dow);
        }
        continue;
      }
      // Fallback when BeginDate is absent or sentinel: index raw tuan[i] into weeks[i].
      const int dayOffset = (dow + 6) % 7;
      const size_t limit = std::min(tuan.size(), std::min(MaxTuanLen, weeks.size()));
      for (size_t i = 0; i < limit && results.size() < MaxExpandedClasses; ++i) {
        const char ch = tuan[i];
        if (ch == '-' || ch == ' ' || ch == '\t') continue;
        emit(TdtuDates::offsetCalendarDateStr(weeks[i].fromIso, dayOffset), dow);
      }
      continue;
    }

    if (beginDate.empty()) continue;
    const int dow = TdtuDates::dayOfWeekOfIso(beginDate.c_str());
    if (dow >= 0) emit(beginDate, dow);
  }
  sortClasses(results);
  return results;
}

inline std::vector<ClassItem> dedupeClasses(const std::vector<ClassItem>& input) {
  std::unordered_map<std::string, size_t> indexByKey;
  std::vector<ClassItem> out;
  out.reserve(input.size());
  for (const auto& cls : input) {
    if (cls.name.empty() || !TdtuDates::isValidIsoDate(cls.exactDate)) continue;
    const std::string key = cls.exactDate + "|" + cls.code + "|" + cls.name + "|" + cls.group + "|" +
                            std::to_string(cls.periodStart) + "|" + std::to_string(cls.periodEnd);
    auto it = indexByKey.find(key);
    if (it == indexByKey.end()) {
      indexByKey.emplace(key, out.size());
      out.push_back(cls);
    } else {
      ClassItem& prev = out[it->second];
      if (prev.engName.empty()) prev.engName = cls.engName;
      if (prev.room.empty()) prev.room = cls.room;
      if (prev.note.empty()) prev.note = cls.note;
      prev.absent = prev.absent || cls.absent;
    }
  }
  sortClasses(out);
  return out;
}

inline bool parseExamStartEnd(const std::string& dateIso, const std::string& gioThi,
                              const std::string& thoiLuong, std::string& outStart, std::string& outEnd) {
  if (!TdtuDates::isValidIsoDate(dateIso)) return false;
  const std::string t = TdtuDates::trimStr(gioThi);
  int hh = -1, mm = 0;
  for (size_t i = 0; i < t.size(); ++i) {
    if (!TdtuDates::isDigitChar(t[i])) continue;
    if (i > 0 && TdtuDates::isDigitChar(t[i - 1])) continue;
    size_t j = i;
    while (j < t.size() && TdtuDates::isDigitChar(t[j])) ++j;
    const size_t hLen = j - i;
    if (hLen < 1 || hLen > 2) { i = j; continue; }
    const int candH = std::atoi(t.substr(i, hLen).c_str());
    size_t k = j;
    while (k < t.size() && t[k] == ' ') ++k;
    if (k < t.size() && (t[k] == ':' || t[k] == '.' || t[k] == 'g' || t[k] == 'G' || t[k] == 'h' || t[k] == 'H')) {
      const char sep = t[k++];
      while (k < t.size() && (sep == 'g' || sep == 'G' || sep == 'h' || sep == 'H') && t[k] == ' ') ++k;
      size_t mEnd = k;
      while (mEnd < t.size() && TdtuDates::isDigitChar(t[mEnd])) ++mEnd;
      const bool dotBlocked = (sep == '.') &&
        ((i > 0 && t[i - 1] == '.') || (mEnd < t.size() && t[mEnd] == '.'));
      if (!dotBlocked && mEnd - k == 2) { hh = candH; mm = std::atoi(t.substr(k, 2).c_str()); break; }
      if (mEnd == k && (sep == 'g' || sep == 'G' || sep == 'h' || sep == 'H')) { hh = candH; mm = 0; break; }
    }
    i = j;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return false;
  int dur = std::atoi(TdtuDates::trimStr(thoiLuong).c_str());
  if (dur <= 0 || dur > 1440) dur = 60;
  const int startMins = hh * 60 + mm, endMins = std::min(23 * 60 + 59, startMins + dur);
  if (endMins <= startMins) return false;
  char sbuf[20]{}, ebuf[20]{};
  std::snprintf(sbuf, sizeof(sbuf), "%sT%02d:%02d:00", dateIso.c_str(), hh, mm);
  std::snprintf(ebuf, sizeof(ebuf), "%sT%02d:%02d:00", dateIso.c_str(), endMins / 60, endMins % 60);
  outStart = sbuf; outEnd = ebuf;
  return true;
}

inline std::string mapExamKind(const std::string& codeRaw, const std::string& labelRaw) {
  const std::string code = TdtuDates::stripDiacritics(codeRaw, true, true);
  const std::string label = TdtuDates::stripDiacritics(labelRaw, true, true);
  const std::string combined = code + (code.empty() || label.empty() ? "" : " ") + label;
  for (const char* k : { "ck2", "ck 2", "ckl2", "second-final", "lan 2", "thi lai" }) {
    if (code == k) return "second-final";
  }
  if (combined.find("cuoi ky lan 2") != std::string::npos || combined.find("cuoi ky 2") != std::string::npos) return "second-final";
  for (const char* tok : { "ck2", "ckl2", "lan 2", "thi lai" }) {
    if (TdtuDates::containsTokenCI(combined, tok)) return "second-final";
  }
  if (code == "gk" || code == "giua ky" || code == "midterm" || code == "mid" ||
      combined.find("giua ky") != std::string::npos ||
      TdtuDates::containsTokenCI(combined, "midterm") || TdtuDates::containsTokenCI(combined, "gk")) {
    return "midterm";
  }
  return "final";
}

inline std::vector<ExamItem> normalizeExams(Json items) {
  std::vector<ExamItem> out;
  std::unordered_map<std::string, size_t> seen;
  if (!cJSON_IsArray(items)) return out;
  for (Json entry = items->child; entry && out.size() < MaxExams; entry = entry->next) {
    if (!cJSON_IsObject(entry)) continue;
    const std::string code = firstText(entry, { "MonHocID", "MaMH", "code" }, 24);
    const std::string name = firstText(entry, { "TenMonHoc", "TenMH", "name" }, 195);
    if (name.empty() || code.empty()) continue;
    std::string dateIso, start, end;
    if (!firstApiDate(entry, { "NgayThi", "NgayThiStr" }, dateIso) ||
        !parseExamStartEnd(dateIso, asText(field(entry, "GioThi"), 48), asText(field(entry, "ThoiLuong"), 16), start, end)) {
      continue;
    }
    const std::string engName = firstText(entry, { "TenMonHocEn", "TenMonEn", "engName" }, 200);
    const std::string room = firstText(entry, { "Phong", "room" }, 100);
    const std::string kind = mapExamKind(asText(field(entry, "LoaiKyThi"), 40), asText(field(entry, "LoaiKyThiStr"), 80));
    const std::string group = formatGroupLabel(firstText(entry, { "NhomThi", "Nhom" }, 40), firstText(entry, { "ToThi", "ToTH" }, 40));
    const std::string key = kind + "|" + code + "|" + group + "|" + start + "|" + end;
    auto it = seen.find(key);
    if (it != seen.end()) {
      if (out[it->second].room.empty()) out[it->second].room = room;
      if (out[it->second].engName.empty()) out[it->second].engName = engName;
      continue;
    }
    seen.emplace(key, out.size());
    out.push_back({ name, engName, code, room, start, end, kind });
  }
  std::sort(out.begin(), out.end(), [](const ExamItem& a, const ExamItem& b) {
    return a.start != b.start ? a.start < b.start : a.code < b.code;
  });
  return out;
}

inline int resolveCurrentTermIndex(const std::vector<Term>& terms,
                                   const std::vector<WeekEntry>& baseWeeks,
                                   const std::string& todayIso) {
  if (terms.empty()) return -1;
  const bool hasMeta = std::any_of(baseWeeks.begin(), baseWeeks.end(),
                                   [](const WeekEntry& w) { return !w.hocKy.empty() || !w.namHoc.empty(); });
  if (hasMeta) {
    // 1) First term whose strict weeks span todayIso (regular terms before audit terms).
    for (int pass = 0; pass < 2; ++pass) {
      for (size_t i = 0; i < terms.size(); ++i) {
        if ((pass == 0) == TdtuDates::isAuditTermLabel(terms[i].label)) continue;
        const auto tw = filterWeeksForTerm(baseWeeks, terms[i], false);
        if (!tw.empty() && tw.front().fromIso <= todayIso && todayIso <= tw.back().toIso) {
          return static_cast<int>(i);
        }
      }
    }
    // 2) Earliest upcoming regular term (tw.front().fromIso > todayIso), sorted by fromIso asc then order asc.
    struct UpcomingCand {
      std::string firstFrom;
      int order;
      size_t idx;
    };
    std::vector<UpcomingCand> upcoming;
    for (size_t i = 0; i < terms.size(); ++i) {
      if (TdtuDates::isAuditTermLabel(terms[i].label)) continue;
      const auto tw = filterWeeksForTerm(baseWeeks, terms[i], false);
      if (!tw.empty() && tw.front().fromIso > todayIso) {
        const int ord = TdtuDates::termSemesterOrder(terms[i].label, terms[i].semester, terms[i].strYear, terms[i].year);
        upcoming.push_back({ tw.front().fromIso, ord >= 0 ? ord : 0x3FFFFFFF, i });
      }
    }
    if (!upcoming.empty()) {
      std::sort(upcoming.begin(), upcoming.end(), [](const UpcomingCand& a, const UpcomingCand& b) {
        if (a.firstFrom != b.firstFrom) return a.firstFrom < b.firstFrom;
        if (a.order != b.order) return a.order < b.order;
        return a.idx < b.idx;
      });
      return static_cast<int>(upcoming.front().idx);
    }
  }
  // 3) Fallback priority: regular with selected -> any with selected -> first regular -> 0.
  for (size_t i = 0; i < terms.size(); ++i) {
    if (!TdtuDates::isAuditTermLabel(terms[i].label) && terms[i].selected) return static_cast<int>(i);
  }
  for (size_t i = 0; i < terms.size(); ++i) {
    if (terms[i].selected) return static_cast<int>(i);
  }
  for (size_t i = 0; i < terms.size(); ++i) {
    if (!TdtuDates::isAuditTermLabel(terms[i].label)) return static_cast<int>(i);
  }
  return 0;
}

inline std::vector<size_t> findNextRegularTermIndices(const std::vector<Term>& terms, size_t activeIdx, size_t limit = 3) {
  std::vector<size_t> out;
  if (limit == 0 || activeIdx >= terms.size()) return out;
  const Term& active = terms[activeIdx];
  const int activeOrder = TdtuDates::termSemesterOrder(active.label, active.semester, active.strYear, active.year);
  if (activeOrder < 0) return out;
  std::vector<std::pair<int, size_t>> cands;
  for (size_t i = 0; i < terms.size(); ++i) {
    if (i == activeIdx || TdtuDates::isAuditTermLabel(terms[i].label)) continue;
    const int o = TdtuDates::termSemesterOrder(terms[i].label, terms[i].semester, terms[i].strYear, terms[i].year);
    if (o > activeOrder && (o - activeOrder) <= 3) cands.emplace_back(o, i);
  }
  std::sort(cands.begin(), cands.end());
  for (const auto& p : cands) { out.push_back(p.second); if (out.size() >= limit) break; }
  return out;
}

inline int matchPreferredExamTermIndex(const std::vector<Term>& examTerms, const Term* preferred) {
  if (!preferred || examTerms.empty()) return -1;
  const std::string prefInt = TdtuDates::trimStr(preferred->intTermId);
  const std::string prefYear = TdtuDates::trimStr(preferred->strYear);
  if (!prefInt.empty() && !prefYear.empty()) {
    for (size_t i = 0; i < examTerms.size(); ++i) {
      if (examTerms[i].intTermId == prefInt &&
          (examTerms[i].strYear == prefYear || examTerms[i].year == prefYear)) {
        return static_cast<int>(i);
      }
    }
  }
  const std::string prefLabel = TdtuDates::stripDiacritics(preferred->label, true, true);
  if (!prefLabel.empty()) {
    for (size_t i = 0; i < examTerms.size(); ++i) {
      if (TdtuDates::stripDiacritics(examTerms[i].label, true, true) == prefLabel) {
        return static_cast<int>(i);
      }
    }
  }
  const std::string prefId = TdtuDates::trimStr(preferred->id);
  const std::string prefVal = TdtuDates::trimStr(preferred->value);
  if (prefLabel.empty() && (prefInt.empty() || prefYear.empty()) && (!prefId.empty() || !prefVal.empty())) {
    for (size_t i = 0; i < examTerms.size(); ++i) {
      const Term& t = examTerms[i];
      const bool idMatches =
        (!prefId.empty() && (t.id == prefId || t.value == prefId)) ||
        (!prefVal.empty() && (t.value == prefVal || t.id == prefVal));
      if (!idMatches) continue;
      if (!prefYear.empty() && (!t.strYear.empty() || !t.year.empty()) &&
          t.strYear != prefYear && t.year != prefYear) continue;
      if (!prefInt.empty() && !t.intTermId.empty() && t.intTermId != prefInt) continue;
      return static_cast<int>(i);
    }
  }
  return -1;
}

inline std::vector<size_t> findFallbackExamTermIndices(const std::vector<Term>& terms, size_t currentIdx,
                                                       size_t forwardLimit = 3, size_t backwardLimit = 2) {
  std::vector<size_t> out;
  if (currentIdx >= terms.size()) return out;
  const Term& cur = terms[currentIdx];
  const int curOrder = TdtuDates::termSemesterOrder(cur.label, cur.semester, cur.strYear, cur.year);
  if (curOrder >= 0) {
    std::vector<std::pair<int, size_t>> forward;
    std::vector<std::pair<int, size_t>> backward;
    for (size_t i = 0; i < terms.size(); ++i) {
      if (i == currentIdx || TdtuDates::isAuditTermLabel(terms[i].label)) continue;
      const int o = TdtuDates::termSemesterOrder(terms[i].label, terms[i].semester, terms[i].strYear, terms[i].year);
      if (o < 0) continue;
      if (o > curOrder && (o - curOrder) <= 3) forward.emplace_back(o, i);
      else if (o < curOrder && (curOrder - o) <= 3) backward.emplace_back(o, i);
    }
    std::sort(forward.begin(), forward.end(), [](const auto& a, const auto& b) {
      return a.first != b.first ? a.first < b.first : a.second < b.second;
    });
    std::sort(backward.begin(), backward.end(), [](const auto& a, const auto& b) {
      return a.first != b.first ? a.first > b.first : a.second < b.second;
    });
    for (size_t i = 0; i < forward.size() && i < forwardLimit; ++i) out.push_back(forward[i].second);
    for (size_t i = 0; i < backward.size() && i < backwardLimit; ++i) out.push_back(backward[i].second);
  } else {
    for (size_t i = currentIdx + 1; i < terms.size() && out.size() < backwardLimit; ++i) {
      if (!TdtuDates::isAuditTermLabel(terms[i].label)) out.push_back(i);
    }
  }
  return out;
}

} // namespace TdtuParser
