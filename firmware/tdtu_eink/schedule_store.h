// firmware/tdtu_eink/schedule_store.h — Compact JSON persistence codec for TdtuParser::ScheduleStore (/schedule.json).
#pragma once

#include <algorithm>
#include <cJSON.h>
#include <cstdint>
#include <cstring>
#include <string>
#include "tdtu_parser.h"

namespace TdtuParser {

inline std::string serializeStore(const ScheduleStore& store, const std::string& minDateIso) {
  JsonPtr root(cJSON_CreateObject(), cJSON_Delete);
  if (!root) return {};
  cJSON_AddNumberToObject(root.get(), "v", 2);
  cJSON_AddStringToObject(root.get(), "mssv", store.mssv.c_str());
  cJSON_AddStringToObject(root.get(), "fn", store.fullName.c_str());
  cJSON_AddStringToObject(root.get(), "et", store.examTerm.c_str());
  cJSON_AddNumberToObject(root.get(), "ls", static_cast<double>(store.lastSyncEpoch));
  cJSON_AddStringToObject(root.get(), "lh", store.lastSyncHm.c_str());

  cJSON* weeks = cJSON_AddArrayToObject(root.get(), "w");
  if (!weeks) return {};
  for (const auto& w : store.weeks) {
    if (!minDateIso.empty() && w.last < minDateIso) continue;
    cJSON* item = cJSON_CreateObject();
    if (!item) return {};
    cJSON_AddStringToObject(item, "f", w.from.c_str());
    cJSON_AddStringToObject(item, "l", w.last.c_str());
    cJSON_AddNumberToObject(item, "n", w.count);
    cJSON_AddBoolToObject(item, "v", w.verified);
    cJSON_AddItemToArray(weeks, item);
  }

  cJSON* classes = cJSON_AddArrayToObject(root.get(), "c");
  if (!classes) return {};
  size_t savedCls = 0;
  for (const auto& c : store.classes) {
    if (savedCls >= MaxStoredClasses) break;
    if (!minDateIso.empty() && c.exactDate < minDateIso) continue;
    cJSON* item = cJSON_CreateObject();
    if (!item) return {};
    cJSON_AddStringToObject(item, "n", c.name.c_str());
    if (!c.engName.empty()) cJSON_AddStringToObject(item, "e", c.engName.c_str());
    if (!c.code.empty()) cJSON_AddStringToObject(item, "c", c.code.c_str());
    if (!c.room.empty()) cJSON_AddStringToObject(item, "r", c.room.c_str());
    if (!c.note.empty()) cJSON_AddStringToObject(item, "o", c.note.c_str());
    cJSON_AddStringToObject(item, "d", c.exactDate.c_str());
    cJSON_AddNumberToObject(item, "s", c.periodStart);
    cJSON_AddNumberToObject(item, "p", c.periodEnd);
    if (c.absent) cJSON_AddBoolToObject(item, "a", true);
    cJSON_AddItemToArray(classes, item);
    ++savedCls;
  }

  cJSON* exams = cJSON_AddArrayToObject(root.get(), "x");
  if (!exams) return {};
  size_t savedEx = 0;
  for (const auto& ex : store.exams) {
    if (savedEx >= MaxExams) break;
    if (!minDateIso.empty() && ex.end.substr(0, 10) < minDateIso) continue;
    cJSON* item = cJSON_CreateObject();
    if (!item) return {};
    cJSON_AddStringToObject(item, "n", ex.name.c_str());
    if (!ex.engName.empty()) cJSON_AddStringToObject(item, "e", ex.engName.c_str());
    if (!ex.code.empty()) cJSON_AddStringToObject(item, "c", ex.code.c_str());
    if (!ex.room.empty()) cJSON_AddStringToObject(item, "r", ex.room.c_str());
    cJSON_AddStringToObject(item, "s", ex.start.c_str());
    cJSON_AddStringToObject(item, "t", ex.end.c_str());
    cJSON_AddStringToObject(item, "k", ex.examKind.c_str());
    cJSON_AddItemToArray(exams, item);
    ++savedEx;
  }

  char* printed = cJSON_PrintUnformatted(root.get());
  if (!printed) return {};
  std::string out(printed);
  cJSON_free(printed);
  return out;
}

inline std::string serializeStore(const ScheduleStore& store) {
  return serializeStore(store, std::string());
}

inline bool deserializeStore(const char* json, size_t len, ScheduleStore& out) {
  out = {};
  JsonPtr root = parseJsonUnwrapped(json, len, 8);
  if (!root || !cJSON_IsObject(root.get())) return false;
  int ver = 0;
  if (!parseFiniteInt(field(root.get(), "v"), ver) || ver != 2) return false;
  out.mssv = asText(field(root.get(), "mssv"), 32);
  out.fullName = asText(field(root.get(), "fn"), 120);
  out.examTerm = asText(field(root.get(), "et"), 80);
  Json ls = field(root.get(), "ls");
  if (ls && cJSON_IsNumber(ls) && ls->valuedouble > 0) out.lastSyncEpoch = static_cast<int64_t>(ls->valuedouble);
  out.lastSyncHm = asText(field(root.get(), "lh"), 8);

  Json weeks = field(root.get(), "w");
  if (cJSON_IsArray(weeks)) {
    for (Json it = weeks->child; it && out.weeks.size() < 64; it = it->next) {
      if (!cJSON_IsObject(it)) continue;
      const std::string f = asText(field(it, "f"), 10);
      const std::string l = asText(field(it, "l"), 10);
      if (!TdtuDates::isValidIsoDate(f) || !TdtuDates::isValidIsoDate(l)) continue;
      int cnt = 0;
      parseFiniteInt(field(it, "n"), cnt);
      Json vv = field(it, "v");
      out.weeks.push_back({ f, l, cnt, !vv || cJSON_IsTrue(vv) });
    }
  }

  Json classes = field(root.get(), "c");
  if (cJSON_IsArray(classes)) {
    for (Json it = classes->child; it && out.classes.size() < MaxStoredClasses; it = it->next) {
      if (!cJSON_IsObject(it)) continue;
      const std::string name = asText(field(it, "n"), 200);
      const std::string date = asText(field(it, "d"), 10);
      int ps = 0, pe = 0;
      if (name.empty() || !TdtuDates::isValidIsoDate(date) ||
          !parseFiniteInt(field(it, "s"), ps) || !parseFiniteInt(field(it, "p"), pe)) continue;
      ps = std::min(16, std::max(1, ps));
      pe = std::min(16, std::max(ps, pe));
      Json ab = field(it, "a");
      out.classes.push_back({
        name,
        asText(field(it, "e"), 200),
        asText(field(it, "c"), 32),
        asText(field(it, "r"), 100),
        "",
        asText(field(it, "o"), 80),
        date,
        TdtuDates::dayOfWeekOfIso(date.c_str()),
        ps, pe,
        ab && cJSON_IsTrue(ab)
      });
    }
  }

  Json exams = field(root.get(), "x");
  if (cJSON_IsArray(exams)) {
    for (Json it = exams->child; it && out.exams.size() < MaxExams; it = it->next) {
      if (!cJSON_IsObject(it)) continue;
      const std::string name = asText(field(it, "n"), 195);
      const std::string s = asText(field(it, "s"), 19);
      const std::string e = asText(field(it, "t"), 19);
      if (name.empty() || s.size() < 16 || e.size() < 16) continue;
      out.exams.push_back({
        name,
        asText(field(it, "e"), 200),
        asText(field(it, "c"), 24),
        asText(field(it, "r"), 100),
        s, e,
        asText(field(it, "k"), 16)
      });
    }
  }
  return true;
}

inline bool deserializeStore(const char* json, ScheduleStore& out) {
  if (!json) {
    out = {};
    return false;
  }
  return deserializeStore(json, std::strlen(json), out);
}

} // namespace TdtuParser
