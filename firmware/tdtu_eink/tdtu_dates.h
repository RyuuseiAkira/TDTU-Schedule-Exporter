// firmware/tdtu_eink/tdtu_dates.h — Pure C++17 ISO date, Vietnam (UTC+7), period schedule, and Vietnamese ASCII folding helpers.
#pragma once

#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace TdtuDates {

constexpr int VietnamTzOffsetSec = 7 * 3600; // Asia/Ho_Chi_Minh (UTC+07:00, no DST)

struct PeriodTime {
  const char* start;
  const char* end;
};

// Preserves TDTU-Schedule-Exporter lib/config.mjs PERIOD_TIMES 1..16 verbatim.
inline constexpr PeriodTime PeriodTimes[17] = {
  { "06:50", "07:40" }, // unused index 0
  { "06:50", "07:40" }, { "07:40", "08:30" }, { "08:30", "09:20" },
  { "09:30", "10:20" }, { "10:20", "11:10" }, { "11:10", "12:00" },
  { "12:45", "13:35" }, { "13:35", "14:25" }, { "14:25", "15:15" },
  { "15:25", "16:15" }, { "16:15", "17:05" }, { "17:05", "17:55" },
  { "18:05", "18:55" }, { "18:55", "19:45" }, { "19:45", "20:35" },
  { "20:35", "21:25" }
};

inline constexpr const char* SessionStarts[5] = {
  "06:50", "09:30", "12:45", "15:25", "18:05"
};

inline const char* periodStartHm(int period) {
  if (period < 1 || period > 16) return PeriodTimes[1].start;
  return PeriodTimes[period].start;
}

inline const char* periodEndHm(int period) {
  if (period < 1 || period > 16) return PeriodTimes[1].end;
  return PeriodTimes[period].end;
}

inline int parseHM(const char* hhmm) {
  if (!hhmm || !*hhmm) return 0;
  int h = 0, m = 0;
  if (std::sscanf(hhmm, "%d:%d", &h, &m) < 1) return 0;
  if (h < 0 || h > 23) h = 0;
  if (m < 0 || m > 59) m = 0;
  return h * 60 + m;
}

inline void formatClockTime(const char* hhmm, uint8_t clockFormat, char* out, size_t outSize) {
  if (!out || outSize == 0) return;
  out[0] = '\0';
  if (!hhmm || !*hhmm) return;
  if (clockFormat != 12 || std::strlen(hhmm) < 5 || hhmm[2] != ':') {
    std::snprintf(out, outSize, "%s", hhmm);
    return;
  }
  int h = (hhmm[0] - '0') * 10 + (hhmm[1] - '0');
  if (hhmm[0] < '0' || hhmm[0] > '9' || hhmm[1] < '0' || hhmm[1] > '9') {
    std::snprintf(out, outSize, "%s", hhmm);
    return;
  }
  int h12 = h % 12;
  if (h12 == 0) h12 = 12;
  std::snprintf(out, outSize, "%d%s", h12, hhmm + 2);
}

// Howard Hinnant civil-from-days / days-from-civil (exact Gregorian, no DST or 32-bit time_t limits).
inline int64_t daysFromCivil(int y, unsigned m, unsigned d) {
  y -= (m <= 2) ? 1 : 0;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const unsigned yoe = static_cast<unsigned>(y - era * 400);
  const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return static_cast<int64_t>(era) * 146097LL + static_cast<int64_t>(doe) - 719468LL;
}

inline void civilFromDays(int64_t z, int& y, unsigned& m, unsigned& d) {
  z += 719468LL;
  const int64_t era = (z >= 0 ? z : z - 146096LL) / 146097LL;
  const unsigned doe = static_cast<unsigned>(z - era * 146097LL);
  const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  y = static_cast<int>(static_cast<int64_t>(yoe) + era * 400);
  const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  const unsigned mp = (5 * doy + 2) / 153;
  d = doy - (153 * mp + 2) / 5 + 1;
  m = mp + (mp < 10 ? 3 : -9);
  y += (m <= 2) ? 1 : 0;
}

inline bool isLeapYear(int y) {
  return (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
}

inline unsigned daysInMonth(int y, unsigned m) {
  static constexpr unsigned kDays[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
  if (m < 1 || m > 12) return 0;
  if (m == 2 && isLeapYear(y)) return 29;
  return kDays[m - 1];
}

inline bool formatIsoDate(int y, unsigned m, unsigned d, char out[11]) {
  if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return false;
  std::snprintf(out, 11, "%04d-%02u-%02u", y, m, d);
  return true;
}

inline bool parseIsoParts(const char* iso, int& y, unsigned& m, unsigned& d) {
  if (!iso || std::strlen(iso) != 10 || iso[4] != '-' || iso[7] != '-') return false;
  for (int i = 0; i < 10; ++i) {
    if (i == 4 || i == 7) continue;
    if (iso[i] < '0' || iso[i] > '9') return false;
  }
  y = (iso[0] - '0') * 1000 + (iso[1] - '0') * 100 + (iso[2] - '0') * 10 + (iso[3] - '0');
  m = static_cast<unsigned>((iso[5] - '0') * 10 + (iso[6] - '0'));
  d = static_cast<unsigned>((iso[8] - '0') * 10 + (iso[9] - '0'));
  return y >= 1 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

inline bool isValidIsoDate(const char* iso) {
  int y = 0; unsigned m = 0, d = 0;
  return parseIsoParts(iso, y, m, d);
}

inline bool isValidIsoDate(const std::string& iso) {
  return isValidIsoDate(iso.c_str());
}

inline bool offsetCalendarDate(const char* iso, int days, char out[11]) {
  int y = 0; unsigned m = 0, d = 0;
  if (!parseIsoParts(iso, y, m, d)) return false;
  const int64_t z = daysFromCivil(y, m, d) + days;
  civilFromDays(z, y, m, d);
  return formatIsoDate(y, m, d, out);
}

inline std::string offsetCalendarDateStr(const std::string& iso, int days) {
  char buf[11]{};
  return offsetCalendarDate(iso.c_str(), days, buf) ? std::string(buf) : std::string();
}

// 0 = Sunday, 1 = Monday, ..., 6 = Saturday
inline int dayOfWeekOfIso(const char* iso) {
  int y = 0; unsigned m = 0, d = 0;
  if (!parseIsoParts(iso, y, m, d)) return -1;
  const int64_t z = daysFromCivil(y, m, d);
  const int64_t w = (z >= -4) ? (z + 4) % 7 : (z + 5) % 7 + 6;
  return static_cast<int>(w);
}

inline bool mondayOfIso(const char* iso, char out[11]) {
  const int dow = dayOfWeekOfIso(iso);
  if (dow < 0) return false;
  return offsetCalendarDate(iso, -((dow + 6) % 7), out);
}

inline std::string mondayOfIsoStr(const std::string& iso) {
  char buf[11]{};
  return mondayOfIso(iso.c_str(), buf) ? std::string(buf) : std::string();
}

inline int daysBetweenIso(const char* fromIso, const char* toIso) {
  int y1 = 0, y2 = 0; unsigned m1 = 0, d1 = 0, m2 = 0, d2 = 0;
  if (!parseIsoParts(fromIso, y1, m1, d1) || !parseIsoParts(toIso, y2, m2, d2)) return 0;
  return static_cast<int>(daysFromCivil(y2, m2, d2) - daysFromCivil(y1, m1, d1));
}

inline const char* shortDayName(int dow) {
  static constexpr const char* kNames[7] = { "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" };
  return (dow >= 0 && dow < 7) ? kNames[dow] : "";
}

inline const char* shortMonthName(unsigned month) {
  static constexpr const char* kMonths[12] = {
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  };
  return (month >= 1 && month <= 12) ? kMonths[month - 1] : "";
}

inline void formatMonthDay(const char* iso, char* out, size_t outSize) {
  int y = 0; unsigned m = 0, d = 0;
  if (!parseIsoParts(iso, y, m, d)) {
    if (out && outSize) out[0] = '\0';
    return;
  }
  std::snprintf(out, outSize, "%s %u", shortMonthName(m), d);
}

inline int dayNumberOfIso(const char* iso) {
  int y = 0; unsigned m = 0, d = 0;
  return parseIsoParts(iso, y, m, d) ? static_cast<int>(d) : 0;
}

struct LocalTime {
  int year = 1970;
  unsigned month = 1;
  unsigned day = 1;
  int hour = 0;
  int minute = 0;
  int second = 0;
  int dow = 4; // 0=Sun..6=Sat
  int minutesOfDay = 0;
  char dateIso[11]{};
  char hhmm[6]{};
  char localTime[20]{}; // YYYY-MM-DDTHH:MM:SS
};

inline LocalTime localTimeFromEpoch(int64_t epochUtc, int tzOffsetSec = VietnamTzOffsetSec) {
  LocalTime out{};
  const int64_t shifted = epochUtc + tzOffsetSec;
  int64_t days = shifted / 86400LL;
  int64_t secOfDay = shifted % 86400LL;
  if (secOfDay < 0) {
    secOfDay += 86400LL;
    --days;
  }
  civilFromDays(days, out.year, out.month, out.day);
  out.hour = static_cast<int>(secOfDay / 3600LL);
  out.minute = static_cast<int>((secOfDay % 3600LL) / 60LL);
  out.second = static_cast<int>(secOfDay % 60LL);
  out.minutesOfDay = out.hour * 60 + out.minute;
  const int64_t w = (days >= -4) ? (days + 4) % 7 : (days + 5) % 7 + 6;
  out.dow = static_cast<int>(w);
  std::snprintf(out.dateIso, sizeof(out.dateIso), "%04d-%02u-%02u", out.year, out.month, out.day);
  std::snprintf(out.hhmm, sizeof(out.hhmm), "%02d:%02d", out.hour, out.minute);
  std::snprintf(out.localTime, sizeof(out.localTime), "%04d-%02u-%02uT%02d:%02d:%02d",
                out.year, out.month, out.day, out.hour, out.minute, out.second);
  return out;
}

inline int64_t localIsoToEpoch(const char* localIso, int tzOffsetSec = VietnamTzOffsetSec) {
  if (!localIso || std::strlen(localIso) < 16) return 0;
  char datePart[11]{};
  std::memcpy(datePart, localIso, 10);
  int y = 0; unsigned m = 0, d = 0;
  if (!parseIsoParts(datePart, y, m, d)) return 0;
  int hh = 0, mm = 0, ss = 0;
  std::sscanf(localIso + 11, "%d:%d:%d", &hh, &mm, &ss);
  const int64_t days = daysFromCivil(y, m, d);
  return days * 86400LL + static_cast<int64_t>(hh) * 3600LL + static_cast<int64_t>(mm) * 60LL + ss - tzOffsetSec;
}

// Decode a single UTF-8 code point starting at s; advances index.
inline uint32_t nextUtf8Codepoint(const char* s, size_t len, size_t& i) {
  const uint8_t b0 = static_cast<uint8_t>(s[i]);
  if (b0 < 0x80) {
    ++i;
    return b0;
  }
  if ((b0 & 0xE0) == 0xC0 && i + 1 < len) {
    const uint8_t b1 = static_cast<uint8_t>(s[i + 1]);
    if ((b1 & 0xC0) == 0x80) {
      i += 2;
      return ((b0 & 0x1FU) << 6) | (b1 & 0x3FU);
    }
  }
  if ((b0 & 0xF0) == 0xE0 && i + 2 < len) {
    const uint8_t b1 = static_cast<uint8_t>(s[i + 1]);
    const uint8_t b2 = static_cast<uint8_t>(s[i + 2]);
    if ((b1 & 0xC0) == 0x80 && (b2 & 0xC0) == 0x80) {
      i += 3;
      return ((b0 & 0x0FU) << 12) | ((b1 & 0x3FU) << 6) | (b2 & 0x3FU);
    }
  }
  if ((b0 & 0xF8) == 0xF0 && i + 3 < len) {
    const uint8_t b1 = static_cast<uint8_t>(s[i + 1]);
    const uint8_t b2 = static_cast<uint8_t>(s[i + 2]);
    const uint8_t b3 = static_cast<uint8_t>(s[i + 3]);
    if ((b1 & 0xC0) == 0x80 && (b2 & 0xC0) == 0x80 && (b3 & 0xC0) == 0x80) {
      i += 4;
      return ((b0 & 0x07U) << 18) | ((b1 & 0x3FU) << 12) | ((b2 & 0x3FU) << 6) | (b3 & 0x3FU);
    }
  }
  ++i;
  return 0xFFFD;
}

// Fold a single Unicode codepoint to ASCII (0 = skip combining mark, <0 = no folding).
inline int foldCodepoint(uint32_t cp) {
  if (cp < 0x80) return static_cast<int>(cp);
  // Combining diacritical marks (NFD Vietnamese)
  if ((cp >= 0x0300 && cp <= 0x036F) || (cp >= 0x1AB0 && cp <= 0x1AFF) || (cp >= 0xFE20 && cp <= 0xFE2F)) return 0;
  // Common punctuation
  if (cp == 0x00A0) return ' ';
  if (cp == 0x00B7) return '.';
  if (cp == 0x2013 || cp == 0x2014 || cp == 0x2212) return '-';
  if (cp == 0x2018 || cp == 0x2019) return '\'';
  if (cp == 0x201C || cp == 0x201D) return '"';
  // Latin-1 Supplement
  if (cp >= 0x00C0 && cp <= 0x00C5) return 'A';
  if (cp == 0x00C7) return 'C';
  if (cp >= 0x00C8 && cp <= 0x00CB) return 'E';
  if (cp >= 0x00CC && cp <= 0x00CF) return 'I';
  if (cp == 0x00D0) return 'D';
  if (cp == 0x00D1) return 'N';
  if (cp >= 0x00D2 && cp <= 0x00D6) return 'O';
  if (cp >= 0x00D9 && cp <= 0x00DC) return 'U';
  if (cp == 0x00DD) return 'Y';
  if (cp >= 0x00E0 && cp <= 0x00E5) return 'a';
  if (cp == 0x00E7) return 'c';
  if (cp >= 0x00E8 && cp <= 0x00EB) return 'e';
  if (cp >= 0x00EC && cp <= 0x00EF) return 'i';
  if (cp == 0x00F0) return 'd';
  if (cp == 0x00F1) return 'n';
  if (cp >= 0x00F2 && cp <= 0x00F6) return 'o';
  if (cp >= 0x00F9 && cp <= 0x00FC) return 'u';
  if (cp == 0x00FD || cp == 0x00FF) return 'y';
  // Latin Extended-A/B Vietnamese letters
  if (cp == 0x0102) return 'A';
  if (cp == 0x0103) return 'a';
  if (cp == 0x0110) return 'D';
  if (cp == 0x0111) return 'd';
  if (cp == 0x0128) return 'I';
  if (cp == 0x0129) return 'i';
  if (cp == 0x0168) return 'U';
  if (cp == 0x0169) return 'u';
  if (cp == 0x01A0) return 'O';
  if (cp == 0x01A1) return 'o';
  if (cp == 0x01AF) return 'U';
  if (cp == 0x01B0) return 'u';
  // Latin Extended Additional (Vietnamese precomposed vowels U+1EA0..U+1EF9)
  if (cp >= 0x1EA0 && cp <= 0x1EB7) return (cp & 1) ? 'a' : 'A';
  if (cp >= 0x1EB8 && cp <= 0x1EC7) return (cp & 1) ? 'e' : 'E';
  if (cp >= 0x1EC8 && cp <= 0x1ECB) return (cp & 1) ? 'i' : 'I';
  if (cp >= 0x1ECC && cp <= 0x1EE3) return (cp & 1) ? 'o' : 'O';
  if (cp >= 0x1EE4 && cp <= 0x1EF1) return (cp & 1) ? 'u' : 'U';
  if (cp >= 0x1EF2 && cp <= 0x1EF9) return (cp & 1) ? 'y' : 'Y';
  return -1;
}

inline std::string stripDiacritics(const std::string& src, bool lowercase = false, bool collapseSpace = false) {
  std::string out;
  out.reserve(src.size());
  size_t i = 0;
  const size_t n = src.size();
  bool prevSpace = true;
  while (i < n) {
    const uint32_t cp = nextUtf8Codepoint(src.c_str(), n, i);
    const int folded = foldCodepoint(cp);
    if (folded == 0) continue;
    char ch = (folded > 0) ? static_cast<char>(folded) : '?';
    if (collapseSpace) {
      if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
        if (!prevSpace) {
          out.push_back(' ');
          prevSpace = true;
        }
        continue;
      }
      prevSpace = false;
    }
    if (lowercase && ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
    out.push_back(ch);
  }
  if (collapseSpace && !out.empty() && out.back() == ' ') out.pop_back();
  return out;
}

// Convert arbitrary UTF-8 string into printable ASCII safe for ScheduleView::validText.
inline std::string asciiClean(const std::string& src, size_t maxLen = 200) {
  std::string out;
  out.reserve(src.size() < maxLen ? src.size() : maxLen);
  size_t i = 0;
  const size_t n = src.size();
  while (i < n && out.size() < maxLen) {
    const uint32_t cp = nextUtf8Codepoint(src.c_str(), n, i);
    const int folded = foldCodepoint(cp);
    if (folded == 0) continue;
    const char ch = (folded >= 0x20 && folded <= 0x7E) ? static_cast<char>(folded) : '?';
    out.push_back(ch);
  }
  while (!out.empty() && out.front() == ' ') out.erase(out.begin());
  while (!out.empty() && out.back() == ' ') out.pop_back();
  return out;
}

inline std::string toLowerAscii(std::string s) {
  for (char& c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return s;
}

inline std::string trimStr(const std::string& s) {
  size_t a = 0;
  while (a < s.size() && (s[a] == ' ' || s[a] == '\t' || s[a] == '\r' || s[a] == '\n')) ++a;
  size_t b = s.size();
  while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\r' || s[b - 1] == '\n')) --b;
  return s.substr(a, b - a);
}

inline bool isAlnumChar(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

inline bool isDigitChar(char c) {
  return c >= '0' && c <= '9';
}

inline bool containsTokenCI(const std::string& plainLower, const char* token) {
  const size_t tlen = std::strlen(token);
  if (tlen == 0) return false;
  size_t pos = 0;
  while ((pos = plainLower.find(token, pos)) != std::string::npos) {
    const bool leftOk = (pos == 0) || !isAlnumChar(plainLower[pos - 1]);
    const bool rightOk = (pos + tlen >= plainLower.size()) || !isAlnumChar(plainLower[pos + tlen]);
    if (leftOk && rightOk) return true;
    ++pos;
  }
  return false;
}

// Semester label parsing (parity with lib/dates.mjs).
inline bool isAuditTermLabel(const std::string& label) {
  const std::string plain = stripDiacritics(label, true, true);
  return plain.find("du thinh") != std::string::npos;
}

inline int extractSemesterYear(const std::string& text) {
  const size_t n = text.size();
  // Priority 1: 20YY/20ZZ (slash requires 4-digit/4-digit) or (?:20)?YY[-–](?:20)?ZZ (dash allows 2-or-4-digit years).
  for (size_t i = 0; i < n; ++i) {
    if (!isDigitChar(text[i])) continue;
    if (i > 0 && isDigitChar(text[i - 1])) continue;
    size_t j = i;
    while (j < n && isDigitChar(text[j])) ++j;
    const size_t len1 = j - i;
    const bool firstIs20xx = (len1 == 4 && text[i] == '2' && text[i + 1] == '0');
    const bool firstIs2d = (len1 == 2);
    if (!firstIs20xx && !firstIs2d) {
      i = j - 1;
      continue;
    }
    const int y1 = firstIs20xx
      ? ((text[i + 2] - '0') * 10 + (text[i + 3] - '0'))
      : ((text[i] - '0') * 10 + (text[i + 1] - '0'));
    size_t k = j;
    while (k < n && (text[k] == ' ' || text[k] == '\t')) ++k;
    bool isSlash = false;
    bool isDash = false;
    if (k < n && text[k] == '/') {
      isSlash = true;
      ++k;
    } else if (k < n && text[k] == '-') {
      isDash = true;
      ++k;
    } else if (k + 2 < n && static_cast<uint8_t>(text[k]) == 0xE2 &&
               static_cast<uint8_t>(text[k + 1]) == 0x80 &&
               static_cast<uint8_t>(text[k + 2]) == 0x93) {
      isDash = true;
      k += 3;
    }
    if (!isSlash && !isDash) {
      i = j - 1;
      continue;
    }
    while (k < n && (text[k] == ' ' || text[k] == '\t')) ++k;
    size_t m = k;
    while (m < n && isDigitChar(text[m])) ++m;
    const size_t len2 = m - k;
    const bool secondIs20xx = (len2 == 4 && text[k] == '2' && text[k + 1] == '0');
    const bool secondIs2d = (len2 == 2);
    if (isSlash && firstIs20xx && secondIs20xx) return y1;
    if (isDash && (secondIs20xx || secondIs2d)) return y1;
    i = j - 1;
  }
  // Priority 2: standalone 20YY
  for (size_t i = 0; i + 3 < n; ++i) {
    if (i > 0 && isDigitChar(text[i - 1])) continue;
    if (text[i] == '2' && text[i + 1] == '0' && isDigitChar(text[i + 2]) && isDigitChar(text[i + 3])) {
      if (i + 4 == n || !isDigitChar(text[i + 4])) {
        return (text[i + 2] - '0') * 10 + (text[i + 3] - '0');
      }
    }
  }
  return -1;
}

inline int extractSemesterPart(const std::string& label) {
  const std::string plain = stripDiacritics(label, true, true);
  // Look for "hk" or "hoc ky" followed by optional "du thinh", then 0?[1-3] or "he".
  const char* prefixes[2] = { "hoc ky", "hk" };
  for (const char* prefix : prefixes) {
    const size_t plen = std::strlen(prefix);
    size_t pos = 0;
    while ((pos = plain.find(prefix, pos)) != std::string::npos) {
      const bool leftOk = (pos == 0) || !isAlnumChar(plain[pos - 1]);
      if (!leftOk) { pos += plen; continue; }
      size_t k = pos + plen;
      while (k < plain.size() && plain[k] == ' ') ++k;
      if (plain.compare(k, 8, "du thinh") == 0) {
        k += 8;
        while (k < plain.size() && plain[k] == ' ') ++k;
      }
      if (k < plain.size() && plain[k] == '0') ++k;
      if (k < plain.size() && plain[k] >= '1' && plain[k] <= '3') {
        if (k + 1 >= plain.size() || !isDigitChar(plain[k + 1])) return plain[k] - '0';
      }
      if (plain.compare(k, 2, "he") == 0 && (k + 2 >= plain.size() || !isAlnumChar(plain[k + 2]))) {
        return 3;
      }
      pos += plen;
    }
  }
  return 0;
}

struct SemesterPeriod {
  bool valid = false;
  int year = 0; // two-digit academic start year (e.g. 25 for 2025-2026)
  int part = 0; // 1=HK1, 2=HK2, 3=HK He, 0=unknown
};

inline SemesterPeriod semesterPeriod(const std::string& label) {
  const int y = extractSemesterYear(label);
  if (y < 0) return {};
  return { true, y, extractSemesterPart(label) };
}

// Returns monotonic index (year * 3 + part) or -1 for audit/unknown terms.
inline int regularSemesterOrder(const std::string& label) {
  if (isAuditTermLabel(label)) return -1;
  const SemesterPeriod p = semesterPeriod(label);
  return (p.valid && p.part >= 1 && p.part <= 3) ? p.year * 3 + p.part : -1;
}

inline int termSemesterOrder(const std::string& label, const std::string& semester,
                             const std::string& strYear, const std::string& year) {
  if (isAuditTermLabel(label)) return -1;
  const int fromLabel = regularSemesterOrder(label);
  if (fromLabel >= 0) return fromLabel;
  const std::string rawSem = stripDiacritics(semester, true, true);
  int part = 0;
  if (rawSem == "1" || rawSem == "01") part = 1;
  else if (rawSem == "2" || rawSem == "02") part = 2;
  else if (rawSem == "3" || rawSem == "03" || rawSem == "he") part = 3;
  else part = extractSemesterPart(label);
  int y = extractSemesterYear(strYear);
  if (y < 0) y = extractSemesterYear(year);
  return (y >= 0 && part >= 1 && part <= 3) ? y * 3 + part : -1;
}

} // namespace TdtuDates
