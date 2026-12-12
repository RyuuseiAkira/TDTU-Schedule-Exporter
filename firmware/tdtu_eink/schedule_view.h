#pragma once

#include <Adafruit_GFX.h>
#include <cJSON.h>
#include <memory>
#include "panel_fonts.h"

namespace ScheduleView {
constexpr size_t MaxPayload = 8192;
constexpr int Left = 14;
constexpr int Right = 386;
constexpr uint16_t Ink = 0;
constexpr uint16_t Paper = 1;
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

inline bool validEvent(Json event) {
  return validText(label(event, "title")) && validText(label(event, "room"), 40) &&
    cJSON_IsBool(field(event, "active"));
}

inline bool validate(Json root, bool weekly) {
  const char* view = label(root, "view");
  if (!validInt(field(root, "version"), 1, 1) || !view || strcmp(view, weekly ? "weekly" : "agenda") ||
      !validInt(field(root, "selectedDay"), 0, 6) || !validText(label(root, "title"), 32) ||
      !validText(label(root, "count"), 24) || !validText(label(root, "sync"), 24)) return false;

  Json days = field(root, "days");
  if (!cJSON_IsArray(days) || cJSON_GetArraySize(days) != 7) return false;
  for (Json day = days->child; day; day = day->next) {
    if (!validText(cJSON_GetStringValue(day), 4)) return false;
  }

  Json next = field(root, "next");
  if (!cJSON_IsNull(next) && (!validText(label(next, "title")) ||
      !validText(label(next, "time"), 24) || !validText(label(next, "room"), 40))) return false;

  int activeCount = 0;
  Json sections = field(root, weekly ? "columns" : "groups");
  if (!cJSON_IsArray(sections) || cJSON_GetArraySize(sections) != (weekly ? 7 : 2)) return false;
  int rowCount = 0;
  for (Json section = sections->child; section; section = section->next) {
    Json rows = weekly ? section : field(section, "rows");
    if (!cJSON_IsArray(rows)) return false;
    if (weekly) {
      if (cJSON_GetArraySize(rows) != 5) return false;
    } else {
      const int size = cJSON_GetArraySize(rows);
      if (section != sections->child && size > 2) return false;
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
                 !validText(label(event, "session"), 6)) return false;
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

inline int advance(const GFXfont& font, char ch) {
  return font.glyph[ch - font.first].xAdvance;
}

inline int width(const GFXfont& font, const char* text) {
  int total = 0;
  for (; *text; ++text) total += advance(font, *text);
  return total;
}

inline const char* line(GFXcanvas1& canvas, const GFXfont& font, const char* text,
                       int x, int y, int available, uint16_t color = Ink, bool wrap = false) {
  canvas.setFont(&font);
  canvas.setTextColor(color);
  canvas.setCursor(x, y);
  const char* end = text;
  int used = 0;
  while (*end && used + advance(font, *end) <= available) used += advance(font, *end++);

  bool ellipsis = *end && !wrap;
  if (ellipsis) {
    const int dots = width(font, "...");
    while (end > text && used + dots > available) used -= advance(font, *--end);
    ellipsis = used + dots <= available;
  } else if (*end && *end != ' ') {
    for (const char* split = end; split > text; --split) {
      if (split[-1] == ' ') {
        end = split - 1;
        break;
      }
    }
  }
  for (const char* c = text; c < end; ++c) canvas.write(*c);
  if (ellipsis) canvas.print("...");
  while (*end == ' ') ++end;
  return end;
}

inline void centered(GFXcanvas1& canvas, const GFXfont& font, const char* text,
                     int x, int y, int available, uint16_t color = Ink) {
  int padding = max(0, (available - width(font, text)) / 2);
  line(canvas, font, text, x + padding, y, available - padding, color);
}

inline void chrome(GFXcanvas1& canvas, Json root, bool weekly) {
  const char* sync = label(root, "sync");
  char title[33], count[25];
  snprintf(title, sizeof(title), "%s", label(root, "title"));
  snprintf(count, sizeof(count), "%s", label(root, "count"));
  for (char* p = title; *p; ++p) *p = toupper(*p);
  for (char* p = count; *p; ++p) *p = toupper(*p);
  line(canvas, weekly ? Heading17 : Heading19, title, Left, 27, 244);
  const int countWidth = min(93, width(Body13, count));
  line(canvas, Body13, count, 339 - countWidth, 26, countWidth);
  canvas.fillRoundRect(346, 12, 40, 18, 2, Ink);
  centered(canvas, Body11, "TDTU", 346, 25, 40, Paper);
  canvas.fillRect(Left, 37, Right - Left, 2, Ink);

  const int selected = field(root, "selectedDay")->valueint;
  if (weekly) centered(canvas, Body11, "SES", Left, 60, 23);
  int i = 0;
  for (Json day = field(root, "days")->child; day; day = day->next, ++i) {
    const int x = Left + (weekly ? 23 + i * 50 : i * 54);
    const int w = weekly ? 47 : 48;
    if (i == selected) canvas.fillRoundRect(x, 44, w, 22, 2, Ink);
    centered(canvas, Body13, cJSON_GetStringValue(day), x, 60, w, i == selected ? Paper : Ink);
  }

  canvas.fillRect(Left, 268, Right - Left, 2, Ink);
  canvas.fillRoundRect(Left, 275, 32, 15, 2, Ink);
  centered(canvas, Body11, "NEXT", Left, 286, 32, Paper);
  const int syncX = Right - width(Body11, sync);
  line(canvas, Body11, sync, syncX, 286, Right - syncX);
  Json next = field(root, "next");
  int x = Left + 38;
  if (cJSON_IsNull(next)) {
    line(canvas, Body11, "No upcoming classes", x, 286, syncX - x - 6);
  } else {
    const char* time = label(next, "time");
    const char* room = label(next, "room");
    const int roomWidth = min(70, width(Body11, room));
    const int roomX = syncX - roomWidth - 9;
    const int timeWidth = min(112, width(Body11, time));
    line(canvas, Body11, time, x, 286, timeWidth);
    x += timeWidth + 5;
    const char* name = label(next, "title");
    const int nameWidth = min(width(Body11, name), roomX - x - 7);
    line(canvas, Body11, name, x, 286, nameWidth);
    canvas.drawPixel(x + nameWidth + 3, 283, Ink);
    line(canvas, Body11, room, x + nameWidth + 7, 286, roomWidth);
  }
}

inline void weeklyGrid(GFXcanvas1& canvas, Json columns) {
  for (int i = 0; i < 5; ++i) {
    char number[] = { static_cast<char>('1' + i), '\0' };
    centered(canvas, Body13, number, Left, 93 + i * 39, 20);
  }
  int col = 0;
  for (Json day = columns->child; day; day = day->next, ++col) {
    const int x = Left + 23 + col * 50;
    int y = 72;
    for (Json event = day->child; event; event = event->next, y += 39) {
      if (cJSON_IsNull(event)) continue;
      const bool active = cJSON_IsTrue(field(event, "active"));
      const uint16_t color = active ? Paper : Ink;
      if (active) canvas.fillRoundRect(x, y, 47, 35, 2, Ink);
      else canvas.fillRect(x, y, 2, 35, Ink);
      const int other = field(event, "overflow")->valueint;
      int nameWidth = 41;
      if (other) {
        char overflow[10];
        snprintf(overflow, sizeof(overflow), "+%d", other);
        const int countWidth = min(21, width(Body11, overflow));
        line(canvas, Body11, overflow, x + 44 - countWidth, y + 15, countWidth, color);
        nameWidth -= countWidth + 2;
      }
      const char* title = label(event, "title");
      const GFXfont& titleFont = cJSON_IsTrue(field(event, "code")) || width(Body12, title) > nameWidth ? Body11 : Body12;
      line(canvas, titleFont, title, x + 4, y + 15, nameWidth, color);
      line(canvas, Body11, label(event, "room"), x + 4, y + 28, 41, color);
    }
  }
}

inline void agenda(GFXcanvas1& canvas, Json groups) {
  constexpr int RowHeight = 36;
  constexpr int RowStep = RowHeight + 3;
  const bool compact = cJSON_GetArraySize(field(groups->child, "rows")) == 4;
  for (Json group = groups->child; group; group = group->next) {
    Json rows = field(group, "rows");
    const int size = cJSON_GetArraySize(rows);
    const bool today = group == groups->child;
    int y = today ? 71 : 260 - 14 - (size ? size * RowStep - 3 : (compact ? 0 : 24));
    char heading[41];
    snprintf(heading, sizeof(heading), "%s", label(group, "title"));
    for (char* p = heading; *p; ++p) *p = toupper(*p);
    line(canvas, Body13, heading, Left, y + 11, 250);
    const int other = field(group, "overflow")->valueint;
    if (other) {
      char overflow[16];
      snprintf(overflow, sizeof(overflow), "+%d more", other);
      const int w = width(Body11, overflow);
      line(canvas, Body11, overflow, Right - w, y + 11, w);
    }
    if (!size) {
      const int x = compact && !today ? Left + width(Body13, heading) + 9 : Left;
      const int top = compact && !today ? y : y + 14;
      canvas.fillRect(x, top, 2, compact && !today ? 13 : 24, Ink);
      line(canvas, Body13, label(group, "empty"), x + 8, top + (compact && !today ? 11 : 17), Right - x - 8);
    }
    y += 14;
    for (Json event = rows->child; event; event = event->next, y += RowStep) {
      const bool active = cJSON_IsTrue(field(event, "active"));
      const uint16_t color = active ? Paper : Ink;
      if (active) canvas.fillRoundRect(Left, y, Right - Left, RowHeight, 2, Ink);
      else canvas.fillRect(Left, y, 2, RowHeight, Ink);
      char time[16], session[14];
      snprintf(time, sizeof(time), "%s - %s", label(event, "start"), label(event, "end"));
      snprintf(session, sizeof(session), "%s%s", label(event, "session"), active ? " . NOW" : "");
      line(canvas, Body13, time, Left + 8, y + 15, 88, color);
      line(canvas, Body11, session, Left + 8, y + 28, 88, color);
      const char* room = label(event, "room");
      const int roomWidth = min(78, width(Body14, room) + 10);
      const int roomX = Right - roomWidth - 6;
      canvas.fillRoundRect(roomX, y + 8, roomWidth, 21, 2, Paper);
      canvas.drawRoundRect(roomX, y + 8, roomWidth, 21, 2, color);
      centered(canvas, Body14, room, roomX + 4, y + 23, roomWidth - 8);
      const char* name = label(event, "title");
      const int nameX = Left + 102;
      const int nameWidth = roomX - nameX - 6;
      if (width(Body15, name) <= nameWidth) {
        line(canvas, Body15, name, nameX, y + 24, nameWidth, color);
      } else {
        const char* next = line(canvas, Body15, name, nameX, y + 15, nameWidth, color, true);
        line(canvas, Body15, next, nameX, y + 31, nameWidth, color);
      }
    }
  }
}

inline bool draw(GFXcanvas1& canvas, const char* payload, size_t length, bool weekly) {
  if (!canvas.getBuffer() || !length || length > MaxPayload || !boundedDepth(payload, length)) return false;
  std::unique_ptr<cJSON, decltype(&cJSON_Delete)> root(
    cJSON_ParseWithLengthOpts(payload, length + 1, nullptr, true), cJSON_Delete);
  if (!validate(root.get(), weekly)) return false;
  canvas.setTextWrap(false);
  canvas.fillScreen(Paper);
  chrome(canvas, root.get(), weekly);
  if (weekly) weeklyGrid(canvas, field(root.get(), "columns"));
  else agenda(canvas, field(root.get(), "groups"));
  return true;
}
} // namespace ScheduleView
