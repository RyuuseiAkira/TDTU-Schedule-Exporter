#pragma once
#include <cJSON.h>
#include <cstring>
#include <memory>

namespace ScheduleView {
constexpr size_t MaxPayload = 9 * 1024;
using Json = const cJSON*;

inline Json field(Json obj, const char* key) {
  return cJSON_GetObjectItemCaseSensitive(obj, key);
}

inline const char* label(Json obj, const char* key) {
  return cJSON_GetStringValue(field(obj, key));
}

inline bool validText(const char* text, size_t limit = 200) {
  if (!text || !*text) return false;
  while (*text) {
    if (limit-- == 0 || *text < ' ' || *text > '~') return false;
    ++text;
  }
  return true;
}

inline bool validInt(Json value, int min, int max) {
  return cJSON_IsNumber(value) && value->valuedouble == value->valueint &&
    value->valueint >= min && value->valueint <= max;
}

inline bool validBadge(Json event) {
  Json badge = field(event, "badge");
  if (!badge) return true;
  const char* text = cJSON_GetStringValue(badge);
  return text && (strcmp(text, "L") == 0 || strcmp(text, "E") == 0);
}

inline bool validEvent(Json event) {
  return validText(label(event, "title")) && validText(label(event, "room"), 40) &&
    cJSON_IsBool(field(event, "active")) && validBadge(event);
}

inline bool validate(Json root, bool weekly) {
  const char* view = label(root, "view");
  if (!validInt(field(root, "version"), 1, 1) || !view || strcmp(view, weekly ? "weekly" : "agenda") ||
      !validInt(field(root, "selectedDay"), -1, 6) || !validText(label(root, "title"), 32) ||
      !validText(label(root, "count"), 24) || !validText(label(root, "sync"), 24)) return false;

  Json days = field(root, "days");
  if (!cJSON_IsArray(days) || cJSON_GetArraySize(days) != 7) return false;
  for (Json day = days->child; day; day = day->next) {
    if (!validText(cJSON_GetStringValue(day), 4)) return false;
  }

  Json next = field(root, "next");
  if (!cJSON_IsNull(next) && (!validText(label(next, "title")) ||
      !validText(label(next, "time"), 24) || !validText(label(next, "room"), 40) || !validBadge(next))) return false;

  int activeCount = 0;
  Json sections = field(root, weekly ? "columns" : "groups");
  if (!cJSON_IsArray(sections)) return false;
  const int sectionCount = cJSON_GetArraySize(sections);
  if (weekly ? sectionCount != 7 : (sectionCount < 1 || sectionCount > 4)) return false;
  int rowCount = 0;
  for (Json section = sections->child; section; section = section->next) {
    Json rows = weekly ? section : field(section, "rows");
    if (!cJSON_IsArray(rows)) return false;
    if (weekly) {
      if (cJSON_GetArraySize(rows) != 5) return false;
    } else {
      const int size = cJSON_GetArraySize(rows);
      if (sectionCount > 2 && !size) return false;
      if (section != sections->child && size == 4) return false;
      rowCount += size;
      if (rowCount > 4 || !validText(label(section, "title"), 40) ||
          !validText(label(section, "empty"), 40) || !validInt(field(section, "overflow"), 0, 999999)) return false;
    }
    for (Json event = rows->child; event; event = event->next) {
      if (weekly && cJSON_IsNull(event)) continue;
      if (!validEvent(event)) return false;
      activeCount += cJSON_IsTrue(field(event, "active"));
      if (weekly) {
        if (!cJSON_IsBool(field(event, "code")) || !validInt(field(event, "overflow"), 0, 999999)) return false;
      } else if (!validText(label(event, "start"), 5) || !validText(label(event, "end"), 5) ||
                 !validText(label(event, "session"), 8)) return false;
    }
  }
  return activeCount <= 1;
}

// Bound parser recursion before passing the response to cJSON.
inline bool boundedDepth(const char* json, size_t length) {
  int depth = 0;
  bool quoted = false;
  for (size_t i = 0; i < length; ++i) {
    char c = json[i];
    if (!c) return false;
    if (c == '\\' && quoted) {
      if (++i == length || !json[i]) return false;
    } else if (c == '"') {
      quoted = !quoted;
    } else if (!quoted) {
      if (c == '{' || c == '[') ++depth;
      if (c == '}' || c == ']') --depth;
      if (depth < 0 || depth > 6) return false;
    }
  }
  return depth == 0 && !quoted;
}

using Payload = std::unique_ptr<cJSON, decltype(&cJSON_Delete)>;
inline Payload parsePayload(const char* payload, size_t length, bool weekly) {
  Payload root(nullptr, cJSON_Delete);
  if (!payload || !length || length > MaxPayload || !boundedDepth(payload, length)) return root;
  root.reset(cJSON_ParseWithLengthOpts(payload, length + 1, nullptr, true));
  if (!validate(root.get(), weekly)) root.reset();
  return root;
}
} // namespace ScheduleView
