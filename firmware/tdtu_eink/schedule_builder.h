// firmware/tdtu_eink/schedule_builder.h — Build ScheduleView v1 JSON & smart wake timer directly from TdtuParser::ScheduleStore.
#pragma once

#include <algorithm>
#include <cJSON.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "schedule_payload.h"
#include "tdtu_dates.h"
#include "tdtu_parser.h"

namespace ScheduleBuilder {

struct FilterConfig {
  bool ignoreAbsent = true;
  std::vector<std::string> hideCodes = { "000000" };
};

struct SleepConfig {
  uint32_t dayRefreshSec = 1800;
  uint32_t examDayRefreshSec = 900;
  int nightStartHour = 23;
  int nightEndHour = 6;
  uint32_t minSec = 60;
  uint32_t maxSec = 28800;
};

struct DisplayEvent {
  std::string exactDate;
  std::string start;     // YYYY-MM-DDTHH:MM:SS
  std::string end;       // YYYY-MM-DDTHH:MM:SS
  std::string startTime; // HH:MM
  std::string endTime;   // HH:MM
  int startMin = 0;
  int endMin = 0;
  std::string title;
  std::string shortTitle;
  std::string room;
  std::string badge; // "", "L", "E"
  bool showCourseCode = false;
  bool exam = false;
  int session = 1;
  int endSession = 1;
};

inline bool isBlacklisted(const TdtuParser::ClassItem& cls, const FilterConfig& cfg) {
  const std::string codeLow = TdtuDates::toLowerAscii(cls.code);
  for (const auto& rule : cfg.hideCodes) {
    if (rule.empty()) continue;
    if (codeLow == TdtuDates::toLowerAscii(rule)) return true;
  }
  return false;
}

inline bool isDashCodepoint(uint32_t cp) {
  return cp == '-' || cp == 0x2013 || cp == 0x2014 || cp == 0x2212;
}

inline bool isLabDelimCodepoint(uint32_t cp) {
  return cp == ' ' || cp == '\t' || cp == 0x00A0 || cp == ':' || isDashCodepoint(cp);
}

inline bool matchAsciiWordUtf8(const std::string& s, size_t& pos, const char* wordLower) {
  size_t p = pos;
  for (size_t wi = 0; wordLower[wi]; ++wi) {
    int folded = 0;
    while (p < s.size()) {
      const uint32_t cp = TdtuDates::nextUtf8Codepoint(s.c_str(), s.size(), p);
      folded = TdtuDates::foldCodepoint(cp);
      if (folded != 0) break;
    }
    if (folded <= 0) return false;
    char ch = static_cast<char>(folded);
    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
    if (ch != wordLower[wi]) return false;
  }
  while (p < s.size()) {
    size_t peek = p;
    const uint32_t cp = TdtuDates::nextUtf8Codepoint(s.c_str(), s.size(), peek);
    if (TdtuDates::foldCodepoint(cp) != 0) break;
    p = peek;
  }
  pos = p;
  return true;
}

inline std::string withoutLabMarker(const std::string& raw) {
  std::string s = TdtuDates::trimStr(raw);
  // Strip leading "Thực hành" followed by space/colon/dash/en-dash/em-dash.
  {
    size_t p = 0;
    if (matchAsciiWordUtf8(s, p, "thuc")) {
      size_t spStart = p;
      while (p < s.size()) {
        size_t peek = p;
        const uint32_t cp = TdtuDates::nextUtf8Codepoint(s.c_str(), s.size(), peek);
        if (cp == ' ' || cp == '\t' || cp == 0x00A0) p = peek;
        else break;
      }
      if (p > spStart && matchAsciiWordUtf8(s, p, "hanh")) {
        size_t delimStart = p;
        while (p < s.size()) {
          size_t peek = p;
          const uint32_t cp = TdtuDates::nextUtf8Codepoint(s.c_str(), s.size(), peek);
          if (isLabDelimCodepoint(cp)) p = peek;
          else break;
        }
        if (p > delimStart && p < s.size()) {
          const std::string rest = TdtuDates::trimStr(s.substr(p));
          if (!rest.empty()) s = rest;
        }
      }
    }
  }
  // Strip trailing "(TH)", "(Thực hành)", "[TH]", "[Thực hành]".
  if (!s.empty() && (s.back() == ')' || s.back() == ']')) {
    const char openCh = (s.back() == ')') ? '(' : '[';
    const size_t open = s.rfind(openCh);
    if (open != std::string::npos) {
      const std::string inside = TdtuDates::stripDiacritics(s.substr(open + 1, s.size() - open - 2), true, true);
      if (inside == "th" || inside == "thuc hanh") {
        const std::string head = TdtuDates::trimStr(s.substr(0, open));
        if (!head.empty()) return head;
      }
    }
  }
  // Strip trailing "- TH", "– TH", "— TH", "- Thực hành", "– Thực hành", "— Thực hành".
  size_t lastDashStart = std::string::npos;
  size_t lastDashEnd = 0;
  for (size_t i = 0; i < s.size();) {
    const size_t start = i;
    const uint32_t cp = TdtuDates::nextUtf8Codepoint(s.c_str(), s.size(), i);
    if (isDashCodepoint(cp)) {
      lastDashStart = start;
      lastDashEnd = i;
    }
  }
  if (lastDashStart != std::string::npos) {
    const std::string tail = TdtuDates::stripDiacritics(s.substr(lastDashEnd), true, true);
    if (tail == "th" || tail == "thuc hanh") {
      const std::string head = TdtuDates::trimStr(s.substr(0, lastDashStart));
      if (!head.empty()) return head;
    }
  }
  return s;
}

inline bool isConnectingWord(const std::string& lower) {
  static constexpr const char* kWords[] = { "a", "an", "and", "for", "in", "of", "the", "to", "with" };
  for (const char* w : kWords) {
    if (lower == w) return true;
  }
  return false;
}

inline bool isLevelToken(const std::string& w) {
  if (w.empty() || w.size() > 4) return false;
  bool allDig = true;
  for (char c : w) { if (!TdtuDates::isDigitChar(c)) { allDig = false; break; } }
  if (allDig && w.size() <= 2) return true;
  for (char c : w) { if (c != 'I' && c != 'V' && c != 'X') return false; }
  return true;
}

inline bool isShortAcronym(const std::string& w) {
  if (w.size() >= 2 && w.size() <= 3) {
    bool allUp = true;
    for (char c : w) { if (c < 'A' || c > 'Z') { allUp = false; break; } }
    if (allUp) return true;
  }
  if (w.size() == 2 && std::isalpha(static_cast<unsigned char>(w[0])) && w[1] == '#') return true;
  if (w.size() == 3 && std::isalpha(static_cast<unsigned char>(w[0])) && w[1] == '+' && w[2] == '+') return true;
  return false;
}

inline std::string shortenCourseName(const std::string& name) {
  const std::string plain = TdtuDates::stripDiacritics(name, false, false);
  std::vector<std::string> words;
  for (size_t i = 0; i < plain.size();) {
    if (TdtuDates::isAlnumChar(plain[i])) {
      size_t j = i;
      while (j < plain.size() && TdtuDates::isAlnumChar(plain[j])) ++j;
      if (j + 1 < plain.size() && plain[j] == '+' && plain[j + 1] == '+') j += 2;
      else if (j < plain.size() && plain[j] == '#') ++j;
      words.push_back(plain.substr(i, j - i));
      i = j;
    } else {
      ++i;
    }
  }
  std::string joinedLower;
  for (size_t i = 0; i < words.size(); ++i) {
    if (i > 0) joinedLower.push_back(' ');
    joinedLower += TdtuDates::toLowerAscii(words[i]);
  }
  if (joinedLower == "database management systems") return "DBMS";

  std::vector<std::string> terms;
  for (const auto& w : words) {
    if (!isConnectingWord(TdtuDates::toLowerAscii(w))) terms.push_back(w);
  }
  std::string level;
  if (terms.size() > 1 && isLevelToken(terms.back())) {
    level = terms.back();
    terms.pop_back();
  }
  if (terms.size() == 1) {
    return !level.empty() ? (terms[0].substr(0, 4) + " " + level) : terms[0].substr(0, 5);
  }
  std::string initials;
  for (const auto& w : terms) {
    if (isShortAcronym(w)) initials += w;
    else if (!w.empty()) initials.push_back(static_cast<char>(std::toupper(static_cast<unsigned char>(w[0]))));
  }
  if (!initials.empty()) {
    const size_t maxInit = level.size() < 5 ? (5 - level.size()) : 0;
    return initials.substr(0, maxInit) + level;
  }
  return TdtuDates::asciiClean(name, 5);
}

inline int sessionIndexForTime(const char* hhmm, bool inclusive) {
  int count = 0;
  for (const char* st : TdtuDates::SessionStarts) {
    const int cmp = std::strcmp(st, hhmm);
    if (inclusive ? (cmp <= 0) : (cmp < 0)) ++count;
  }
  return count;
}

inline std::vector<DisplayEvent> collectEvents(const TdtuParser::ScheduleStore& store,
                                               const TdtuDates::LocalTime& now,
                                               const FilterConfig& filter) {
  std::vector<DisplayEvent> out;
  for (const auto& cls : store.classes) {
    if (!TdtuDates::isValidIsoDate(cls.exactDate)) continue;
    if (filter.ignoreAbsent && cls.absent) continue;
    if (isBlacklisted(cls, filter)) continue;
    const char* startHm = TdtuDates::periodStartHm(cls.periodStart);
    const char* endHm = TdtuDates::periodEndHm(cls.periodEnd);
    const std::string cleanEng = withoutLabMarker(cls.engName);
    const std::string cleanLocal = withoutLabMarker(cls.name);
    const std::string engTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(cleanEng, false, true), 200);
    const std::string localTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(cleanLocal, false, true), 200);
    const std::string codeTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(cls.code, false, true), 32);
    bool usedCode = false;
    std::string title;
    if (!engTitle.empty()) {
      title = engTitle;
    } else if (!localTitle.empty()) {
      title = localTitle;
    } else if (!codeTitle.empty()) {
      title = codeTitle;
      usedCode = true;
    } else {
      title = "Class";
    }
    const bool lab = (cleanEng != TdtuDates::trimStr(cls.engName)) || (cleanLocal != TdtuDates::trimStr(cls.name));
    const int ses = std::max(1, sessionIndexForTime(startHm, true));
    const int endSes = std::max(ses, sessionIndexForTime(endHm, false));

    DisplayEvent ev{};
    ev.exactDate = cls.exactDate;
    ev.startTime = startHm;
    ev.endTime = endHm;
    ev.start = cls.exactDate + "T" + startHm + ":00";
    ev.end = cls.exactDate + "T" + endHm + ":00";
    ev.startMin = TdtuDates::parseHM(startHm);
    ev.endMin = TdtuDates::parseHM(endHm);
    ev.title = TdtuDates::asciiClean(title, 200);
    if (ev.title.empty()) ev.title = "Class";
    ev.shortTitle = usedCode ? codeTitle : TdtuDates::asciiClean(shortenCourseName(ev.title), 20);
    if (ev.shortTitle.empty()) ev.shortTitle = "CLS";
    ev.room = TdtuDates::asciiClean(TdtuDates::stripDiacritics(cls.room, false, true), 40);
    if (ev.room.empty()) ev.room = "-";
    ev.badge = lab ? "L" : "";
    ev.showCourseCode = usedCode;
    ev.exam = false;
    ev.session = ses;
    ev.endSession = endSes;
    out.push_back(std::move(ev));
  }

  for (const auto& ex : store.exams) {
    if (ex.start.size() < 16 || ex.end.size() < 16) continue;
    if (ex.end <= std::string(now.localTime)) continue;
    const std::string dateIso = ex.start.substr(0, 10);
    const std::string startHm = ex.start.substr(11, 5);
    const std::string endHm = ex.end.substr(11, 5);
    const std::string engTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(ex.engName, false, true), 200);
    const std::string localTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(ex.name, false, true), 200);
    const std::string codeTitle = TdtuDates::asciiClean(TdtuDates::stripDiacritics(ex.code, false, true), 32);
    std::string title = !engTitle.empty() ? engTitle : (!localTitle.empty() ? localTitle : codeTitle);
    if (title.empty()) title = "Exam";
    const int ses = std::max(1, sessionIndexForTime(startHm.c_str(), true));
    const int endSes = std::max(ses, sessionIndexForTime(endHm.c_str(), false));

    DisplayEvent ev{};
    ev.exactDate = dateIso;
    ev.startTime = startHm;
    ev.endTime = endHm;
    ev.start = ex.start;
    ev.end = ex.end;
    ev.startMin = TdtuDates::parseHM(startHm.c_str());
    ev.endMin = TdtuDates::parseHM(endHm.c_str());
    ev.title = TdtuDates::asciiClean(title, 200);
    if (ev.title.empty()) ev.title = "Exam";
    ev.shortTitle = TdtuDates::asciiClean(shortenCourseName(ev.title), 20);
    if (ev.shortTitle.empty()) ev.shortTitle = "EXM";
    ev.room = TdtuDates::asciiClean(TdtuDates::stripDiacritics(ex.room, false, true), 40);
    if (ev.room.empty()) ev.room = "-";
    ev.badge = "E";
    ev.showCourseCode = false;
    ev.exam = true;
    ev.session = ses;
    ev.endSession = endSes;
    out.push_back(std::move(ev));
  }

  std::sort(out.begin(), out.end(), [](const DisplayEvent& a, const DisplayEvent& b) {
    if (a.start != b.start) return a.start < b.start;
    return a.title < b.title;
  });
  return out;
}

inline bool isHourInWindow(int hour, int start, int end) {
  return start > end ? (hour >= start || hour < end) : (hour >= start && hour < end);
}

// Compute smart sleep/redraw timer until next class/exam/session/midnight transition.
inline uint32_t computeNextWakeSec(const TdtuParser::ScheduleStore& store,
                                   const TdtuDates::LocalTime& now,
                                   const FilterConfig& filter,
                                   const SleepConfig& sleep = {}) {
  const auto clamp = [&](int64_t s) -> uint32_t {
    if (s < static_cast<int64_t>(sleep.minSec)) return sleep.minSec;
    if (s > static_cast<int64_t>(sleep.maxSec)) return sleep.maxSec;
    return static_cast<uint32_t>(s);
  };

  const int64_t nowWallEpoch = TdtuDates::localIsoToEpoch(now.localTime, 0);
  int64_t examWake = static_cast<int64_t>(sleep.maxSec) + 1;
  bool hasTodayExam = false;
  std::vector<std::pair<int, int>> activeClasses;
  std::vector<std::pair<int, int>> todayExams;

  for (const auto& ex : store.exams) {
    if (ex.end.size() < 16 || ex.end <= std::string(now.localTime)) continue;
    const int dLeft = TdtuDates::daysBetweenIso(now.dateIso, ex.start.substr(0, 10).c_str());
    if (dLeft == 0) {
      hasTodayExam = true;
      todayExams.emplace_back(TdtuDates::parseHM(ex.start.substr(11, 5).c_str()),
                              TdtuDates::parseHM(ex.end.substr(11, 5).c_str()));
    }
    const int64_t sDelay = TdtuDates::localIsoToEpoch(ex.start.c_str(), 0) - nowWallEpoch;
    const int64_t eDelay = TdtuDates::localIsoToEpoch(ex.end.c_str(), 0) - nowWallEpoch;
    if (sDelay > 0 && sDelay < examWake) examWake = sDelay;
    if (eDelay > 0 && eDelay < examWake) examWake = eDelay;
  }

  for (const auto& cls : store.classes) {
    if (cls.exactDate != std::string(now.dateIso)) continue;
    if (filter.ignoreAbsent && cls.absent) continue;
    if (isBlacklisted(cls, filter)) continue;
    activeClasses.emplace_back(TdtuDates::parseHM(TdtuDates::periodStartHm(cls.periodStart)),
                               TdtuDates::parseHM(TdtuDates::periodEndHm(cls.periodEnd)));
  }

  // Night quiet window (exams still interrupt sleep).
  if (isHourInWindow(now.hour, sleep.nightStartHour, sleep.nightEndHour)) {
    const int minsUntilWake = (sleep.nightEndHour * 60 - now.minutesOfDay + 1440) % 1440;
    const int64_t nightSec = static_cast<int64_t>(minsUntilWake) * 60 - now.second + 60;
    return clamp(std::min(examWake, nightSec));
  }

  int64_t wakeSec = hasTodayExam ? sleep.examDayRefreshSec : sleep.dayRefreshSec;
  if (examWake < wakeSec) wakeSec = examWake;

  // Session boundary interrupts for active classes/exams.
  for (const char* st : TdtuDates::SessionStarts) {
    const int boundary = TdtuDates::parseHM(st);
    if (boundary <= now.minutesOfDay) continue;
    const int64_t d = static_cast<int64_t>(boundary - now.minutesOfDay) * 60 - now.second;
    for (const auto& it : activeClasses) {
      if (it.first < boundary && boundary < it.second && d < wakeSec) wakeSec = d;
    }
    for (const auto& it : todayExams) {
      if (it.first < boundary && boundary < it.second && d < wakeSec) wakeSec = d;
    }
  }
  for (const auto& it : activeClasses) {
    if (it.first > now.minutesOfDay) {
      const int64_t d = static_cast<int64_t>(it.first - now.minutesOfDay) * 60 - now.second;
      if (d < wakeSec) wakeSec = d;
    }
    if (it.second > now.minutesOfDay) {
      const int64_t d = static_cast<int64_t>(it.second - now.minutesOfDay) * 60 - now.second;
      if (d < wakeSec) wakeSec = d;
    }
  }
  // Midnight rollover so "Today" updates promptly.
  const int64_t midnightSec = 86400LL - static_cast<int64_t>(now.minutesOfDay) * 60 - now.second + 5;
  if (midnightSec > 0 && midnightSec < wakeSec) wakeSec = midnightSec;
  return clamp(wakeSec);
}

inline void addAgendaGroupJson(cJSON* groups, const std::string& title, const std::string& emptyText,
                               bool isNext, int overflow, const std::vector<const DisplayEvent*>& rows,
                               const DisplayEvent* active, uint8_t clockFormat) {
  cJSON* grp = cJSON_CreateObject();
  cJSON_AddStringToObject(grp, "title", TdtuDates::asciiClean(title, 40).c_str());
  cJSON_AddStringToObject(grp, "empty", TdtuDates::asciiClean(emptyText, 40).c_str());
  if (isNext && !rows.empty()) cJSON_AddBoolToObject(grp, "next", true);
  cJSON_AddNumberToObject(grp, "overflow", overflow);
  cJSON* arr = cJSON_AddArrayToObject(grp, "rows");
  for (const DisplayEvent* ev : rows) {
    char sTime[8]{}, eTime[8]{}, sesBuf[12]{};
    TdtuDates::formatClockTime(ev->startTime.c_str(), clockFormat, sTime, sizeof(sTime));
    TdtuDates::formatClockTime(ev->endTime.c_str(), clockFormat, eTime, sizeof(eTime));
    if (ev->exam) std::snprintf(sesBuf, sizeof(sesBuf), "EXAM");
    else if (ev->endSession > ev->session) std::snprintf(sesBuf, sizeof(sesBuf), "SHFT %d-%d", ev->session, ev->endSession);
    else std::snprintf(sesBuf, sizeof(sesBuf), "SHFT %d", ev->session);
    cJSON* row = cJSON_CreateObject();
    cJSON_AddStringToObject(row, "title", ev->title.c_str());
    cJSON_AddStringToObject(row, "room", ev->room.c_str());
    if (!ev->badge.empty()) cJSON_AddStringToObject(row, "badge", ev->badge.c_str());
    cJSON_AddBoolToObject(row, "active", ev == active);
    cJSON_AddStringToObject(row, "start", sTime);
    cJSON_AddStringToObject(row, "end", eTime[0] ? eTime : "-");
    cJSON_AddStringToObject(row, "session", sesBuf);
    cJSON_AddItemToArray(arr, row);
  }
  cJSON_AddItemToArray(groups, grp);
}

inline std::string buildViewJson(const TdtuParser::ScheduleStore& store,
                                 const TdtuDates::LocalTime& now,
                                 bool weekly,
                                 uint8_t weekOffset,
                                 uint8_t clockFormat,
                                 const FilterConfig& filter = {}) {
  const std::string todayIso(now.dateIso);
  const std::string tomorrowIso = TdtuDates::offsetCalendarDateStr(todayIso, 1);
  const std::string nowLocal(now.localTime);
  const std::vector<DisplayEvent> list = collectEvents(store, now, filter);

  std::vector<const DisplayEvent*> todayEvents;
  std::vector<const DisplayEvent*> ongoing;
  const DisplayEvent* next = nullptr;
  for (const auto& ev : list) {
    const bool isToday = ev.exactDate == todayIso || (ev.exactDate < todayIso && ev.end > nowLocal);
    if (isToday) {
      todayEvents.push_back(&ev);
      if (ev.start <= nowLocal && ev.end > nowLocal) ongoing.push_back(&ev);
    }
    if (!next && ev.start > nowLocal) next = &ev;
  }
  const DisplayEvent* active = nullptr;
  for (const DisplayEvent* ev : ongoing) {
    if (ev->exam) { active = ev; break; }
  }
  if (!active && !ongoing.empty()) active = ongoing.front();

  const int shiftDays = (weekly && weekOffset > 0) ? static_cast<int>(weekOffset) * 7 : 0;
  const std::string monday = TdtuDates::offsetCalendarDateStr(TdtuDates::mondayOfIsoStr(todayIso), shiftDays);
  std::string dayIsos[7];
  for (int i = 0; i < 7; ++i) dayIsos[i] = TdtuDates::offsetCalendarDateStr(monday, i);
  const std::string sunday = dayIsos[6];

  char monMd[12]{}, sunMd[12]{}, todayMd[12]{};
  TdtuDates::formatMonthDay(monday.c_str(), monMd, sizeof(monMd));
  TdtuDates::formatMonthDay(sunday.c_str(), sunMd, sizeof(sunMd));
  TdtuDates::formatMonthDay(todayIso.c_str(), todayMd, sizeof(todayMd));
  const char* todayName = TdtuDates::shortDayName(now.dow);
  const char* tomorrowName = TdtuDates::shortDayName((now.dow + 1) % 7);

  char titleBuf[36]{}, countBuf[28]{}, syncBuf[28]{};
  if (weekly) {
    if (monday.substr(0, 7) == sunday.substr(0, 7)) {
      std::snprintf(titleBuf, sizeof(titleBuf), "%s-%d", monMd, TdtuDates::dayNumberOfIso(sunday.c_str()));
    } else {
      std::snprintf(titleBuf, sizeof(titleBuf), "%s-%s", monMd, sunMd);
    }
  } else {
    std::snprintf(titleBuf, sizeof(titleBuf), "%s, %s", todayName, todayMd);
  }

  bool hasWeekData = !weekly;
  if (weekly) {
    for (const auto& w : store.weeks) {
      if (w.from == monday && w.last == sunday) { hasWeekData = true; break; }
    }
    if (!hasWeekData) {
      for (const auto& ev : list) {
        if (ev.exactDate >= monday && ev.exactDate <= sunday) { hasWeekData = true; break; }
      }
    }
    if (!hasWeekData) std::snprintf(countBuf, sizeof(countBuf), "No week data");
    else if (shiftDays > 0) {
      if (weekOffset == 1) std::snprintf(countBuf, sizeof(countBuf), "Next Week");
      else std::snprintf(countBuf, sizeof(countBuf), "+%u Weeks", static_cast<unsigned>(weekOffset));
    } else {
      std::snprintf(countBuf, sizeof(countBuf), "%u %s",
                    static_cast<unsigned>(todayEvents.size()),
                    todayEvents.size() == 1 ? "Class" : "Classes");
    }
  } else {
    std::snprintf(countBuf, sizeof(countBuf), "%u Today", static_cast<unsigned>(todayEvents.size()));
  }

  if (store.lastSyncEpoch > 0 && !store.lastSyncHm.empty()) {
    char syncClock[8]{};
    TdtuDates::formatClockTime(store.lastSyncHm.c_str(), clockFormat, syncClock, sizeof(syncClock));
    std::snprintf(syncBuf, sizeof(syncBuf), "Sync %s", syncClock);
  } else {
    std::snprintf(syncBuf, sizeof(syncBuf), "Awaiting sync");
  }

  int selectedDay = -1;
  for (int i = 0; i < 7; ++i) {
    if (dayIsos[i] == todayIso) { selectedDay = i; break; }
  }

  ScheduleView::Payload root(cJSON_CreateObject(), cJSON_Delete);
  if (!root) return {};
  cJSON_AddNumberToObject(root.get(), "version", 1);
  cJSON_AddStringToObject(root.get(), "view", weekly ? "weekly" : "agenda");
  cJSON_AddNumberToObject(root.get(), "selectedDay", selectedDay);
  cJSON_AddStringToObject(root.get(), "title", TdtuDates::asciiClean(titleBuf, 32).c_str());
  cJSON_AddStringToObject(root.get(), "count", TdtuDates::asciiClean(countBuf, 24).c_str());
  cJSON_AddStringToObject(root.get(), "sync", TdtuDates::asciiClean(syncBuf, 24).c_str());

  cJSON* daysArr = cJSON_AddArrayToObject(root.get(), "days");
  static constexpr const char* kInitials[7] = { "M", "T", "W", "T", "F", "S", "S" };
  for (int i = 0; i < 7; ++i) {
    char dBuf[6]{};
    std::snprintf(dBuf, sizeof(dBuf), "%s %d", kInitials[i], TdtuDates::dayNumberOfIso(dayIsos[i].c_str()));
    cJSON_AddItemToArray(daysArr, cJSON_CreateString(dBuf));
  }

  if (!next) {
    cJSON_AddNullToObject(root.get(), "next");
  } else {
    char nextClock[8]{}, nextTime[28]{};
    TdtuDates::formatClockTime(next->startTime.c_str(), clockFormat, nextClock, sizeof(nextClock));
    if (next->exactDate == todayIso) {
      std::snprintf(nextTime, sizeof(nextTime), "%s", nextClock);
    } else {
      char nmd[12]{};
      TdtuDates::formatMonthDay(next->exactDate.c_str(), nmd, sizeof(nmd));
      std::snprintf(nextTime, sizeof(nextTime), "%s . %s", nmd, nextClock);
    }
    cJSON* nextObj = cJSON_CreateObject();
    cJSON_AddStringToObject(nextObj, "title", next->title.c_str());
    cJSON_AddStringToObject(nextObj, "time", TdtuDates::asciiClean(nextTime, 24).c_str());
    cJSON_AddStringToObject(nextObj, "room", next->room.c_str());
    if (!next->badge.empty()) cJSON_AddStringToObject(nextObj, "badge", next->badge.c_str());
    cJSON_AddItemToObject(root.get(), "next", nextObj);
  }

  if (weekly) {
    const int activeSlot = (shiftDays == 0 && active)
      ? std::min(std::max(std::max(1, sessionIndexForTime(now.hhmm, true)), active->session), active->endSession)
      : 0;
    cJSON* cols = cJSON_AddArrayToObject(root.get(), "columns");
    for (int d = 0; d < 7; ++d) {
      cJSON* colArr = cJSON_CreateArray();
      for (int slot = 1; slot <= 5; ++slot) {
        std::vector<const DisplayEvent*> matches;
        for (const auto& ev : list) {
          if (ev.exactDate == dayIsos[d] && ev.session <= slot && slot <= ev.endSession) {
            matches.push_back(&ev);
          }
        }
        if (matches.empty()) {
          cJSON_AddItemToArray(colArr, cJSON_CreateNull());
          continue;
        }
        const DisplayEvent* chosen = matches.front();
        for (const DisplayEvent* m : matches) { if (m == active) { chosen = m; break; } }
        if (chosen != active) {
          for (const DisplayEvent* m : matches) { if (m == next) { chosen = m; break; } }
        }
        const bool isActive = (shiftDays == 0 && chosen == active && slot == activeSlot);
        cJSON* cell = cJSON_CreateObject();
        cJSON_AddStringToObject(cell, "title", chosen->shortTitle.c_str());
        cJSON_AddStringToObject(cell, "room", chosen->room.c_str());
        if (!chosen->badge.empty()) cJSON_AddStringToObject(cell, "badge", chosen->badge.c_str());
        cJSON_AddBoolToObject(cell, "active", isActive);
        cJSON_AddBoolToObject(cell, "code", chosen->showCourseCode);
        cJSON_AddNumberToObject(cell, "overflow", static_cast<int>(matches.size()) - 1);
        cJSON_AddItemToArray(colArr, cell);
      }
      cJSON_AddItemToArray(cols, colArr);
    }
  } else {
    std::map<std::string, std::vector<const DisplayEvent*>> byDate;
    for (const auto& ev : list) {
      if (ev.end <= nowLocal) continue;
      const std::string iso = ev.exactDate < todayIso ? todayIso : ev.exactDate;
      if (byDate.find(iso) == byDate.end() && byDate.size() >= static_cast<size_t>(ScheduleView::MaxAgendaDays)) {
        break;
      }
      auto& rows = byDate[iso];
      if (&ev == active) rows.insert(rows.begin(), &ev);
      else rows.push_back(&ev);
    }

    auto makeHeading = [&](const std::string& iso) -> std::string {
      char buf[44]{};
      if (iso == todayIso) {
        std::snprintf(buf, sizeof(buf), "Today . %s %d", todayName, TdtuDates::dayNumberOfIso(iso.c_str()));
      } else if (iso == tomorrowIso) {
        std::snprintf(buf, sizeof(buf), "Tomorrow . %s %d", tomorrowName, TdtuDates::dayNumberOfIso(iso.c_str()));
      } else {
        char md[12]{};
        TdtuDates::formatMonthDay(iso.c_str(), md, sizeof(md));
        std::snprintf(buf, sizeof(buf), "%s . %s", TdtuDates::shortDayName(TdtuDates::dayOfWeekOfIso(iso.c_str())), md);
      }
      return buf;
    };

    cJSON* groups = cJSON_AddArrayToObject(root.get(), "groups");
    int groupCount = 0;
    int totalRows = 0;
    for (const auto& kv : byDate) {
      const int nextDays = groupCount + 1;
      if (!ScheduleView::computeRoomyAgendaLayout(nextDays, totalRows + 1).fits) break;
      size_t limit = 1;
      while (limit < kv.second.size() &&
             ScheduleView::computeRoomyAgendaLayout(nextDays, totalRows + static_cast<int>(limit) + 1).fits) {
        ++limit;
      }
      std::vector<const DisplayEvent*> slice(kv.second.begin(), kv.second.begin() + limit);
      const bool isNext = (next != nullptr && kv.first == next->exactDate);
      addAgendaGroupJson(groups, makeHeading(kv.first), "No classes scheduled", isNext,
                         static_cast<int>(kv.second.size() - limit), slice, active, clockFormat);
      ++groupCount;
      totalRows += static_cast<int>(limit);
    }
    if (groupCount == 0) {
      addAgendaGroupJson(groups, makeHeading(todayIso),
                         todayEvents.empty() ? "No classes scheduled" : "No more classes today",
                         false, 0, {}, active, clockFormat);
      groupCount = 1;
    }
    if (groupCount == 1 && byDate.empty()) {
      addAgendaGroupJson(groups, makeHeading(tomorrowIso), "No classes tomorrow", false, 0, {}, active, clockFormat);
    }
  }

  char* printed = cJSON_PrintUnformatted(root.get());
  if (!printed) return {};
  std::string out(printed);
  cJSON_free(printed);
  return out;
}

} // namespace ScheduleBuilder
