#pragma once

#include <Adafruit_GFX.h>
#include <U8g2_for_Adafruit_GFX.h>
#include <cJSON.h>
#include <memory>

namespace ScheduleView {
using Font = const uint8_t*;
static const Font BodySmall = u8g2_font_helvR08_tr;     // 8px cap
static const Font BodyRegular = u8g2_font_helvR10_tr;   // 10px cap
static const Font BoldSmall = u8g2_font_helvB08_tr;     // 8px cap
static const Font BoldRegular = u8g2_font_helvB10_tr;   // 10px cap
static const Font BoldLarge = u8g2_font_helvB12_tr;     // 12px cap
static const Font HeadingWeekly = u8g2_font_helvB14_tr; // 14px cap
static const Font HeadingAgenda = u8g2_font_helvB18_tr; // 18px cap

constexpr size_t MaxPayload = 9 * 1024;
constexpr int Left = 8;
constexpr int Right = 392;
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

inline int width(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text) {
  u8g2.setFont(font);
  return u8g2.getUTF8Width(text);
}

inline const char* line(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text,
                       int x, int y, int available, uint16_t color = Ink, bool wrap = false) {
  u8g2.setFont(font);
  u8g2.setFontMode(1);
  u8g2.setForegroundColor(color);
  char buf[204];
  int len = 0;
  while (text[len] && len < 200) {
    buf[len] = text[len];
    buf[len + 1] = '\0';
    if (u8g2.getUTF8Width(buf) > available) break;
    ++len;
  }
  buf[len] = '\0';

  if (text[len] && !wrap) {
    while (len > 0) {
      memcpy(buf + len, "...", 4);
      if (u8g2.getUTF8Width(buf) <= available) break;
      --len;
    }
    if (len == 0) {
      if (u8g2.getUTF8Width("...") <= available) memcpy(buf, "...", 4);
      else buf[0] = '\0';
    }
  } else if (text[len] && text[len] != ' ') {
    for (int split = len; split > 0; --split) {
      if (text[split - 1] == ' ') {
        len = split - 1;
        buf[len] = '\0';
        break;
      }
    }
  }
  u8g2.drawUTF8(x, y, buf);
  const char* end = text + len;
  while (*end == ' ') ++end;
  return end;
}

inline void centered(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text,
                     int x, int y, int available, uint16_t color = Ink) {
  int padding = max(0, (available - width(u8g2, font, text)) / 2);
  line(u8g2, font, text, x + padding, y, available - padding, color);
}

inline int drawEventBadge(GFXcanvas1& canvas, U8G2_FOR_ADAFRUIT_GFX& u8g2, const char* badge,
                          int x, int baseline, uint16_t color = Ink) {
  if (!badge) return x;
  canvas.fillRoundRect(x, baseline - 10, 13, 13, 2, color);
  centered(u8g2, BoldSmall, badge, x, baseline, 13, color == Ink ? Paper : Ink);
  return x + 16;
}

inline void chrome(GFXcanvas1& canvas, U8G2_FOR_ADAFRUIT_GFX& u8g2, Json root, bool weekly) {
  const char* sync = label(root, "sync");
  char title[33], count[25];
  snprintf(title, sizeof(title), "%s", label(root, "title"));
  snprintf(count, sizeof(count), "%s", label(root, "count"));
  for (char* p = title; *p; ++p) *p = toupper(*p);
  for (char* p = count; *p; ++p) *p = toupper(*p);
  line(u8g2, weekly ? HeadingWeekly : HeadingAgenda, title, Left, 27, 240);
  const int countWidth = min(98, width(u8g2, BodyRegular, count));
  line(u8g2, BodyRegular, count, Right - 52 - countWidth, 26, countWidth);
  canvas.fillRoundRect(Right - 46, 11, 46, 19, 2, Ink);
  centered(u8g2, BoldSmall, "TDTU", Right - 46, 24, 46, Paper);
  canvas.fillRect(Left, 36, Right - Left, 2, Ink);

  const int selected = field(root, "selectedDay")->valueint;
  if (weekly) centered(u8g2, BodySmall, "SES", Left, 56, 21);
  int i = 0;
  for (Json day = field(root, "days")->child; day; day = day->next, ++i) {
    const int x = Left + (weekly ? 21 + i * 52 : i * 55);
    const int w = weekly ? 50 : 52;
    if (i == selected) canvas.fillRoundRect(x, 41, w, 22, 2, Ink);
    const Font dayFont = weekly ? (i == selected ? BoldSmall : BodySmall)
      : (i == selected ? BoldRegular : BodyRegular);
    centered(u8g2, dayFont, cJSON_GetStringValue(day), x, weekly ? 56 : 57, w, i == selected ? Paper : Ink);
  }

  canvas.fillRect(Left, 268, Right - Left, 2, Ink);
  canvas.fillRoundRect(Left, 275, 40, 16, 2, Ink);
  centered(u8g2, BoldSmall, "NEXT", Left, 287, 40, Paper);
  const int syncX = Right - width(u8g2, BodySmall, sync);
  line(u8g2, BodySmall, sync, syncX, 287, Right - syncX);
  Json next = field(root, "next");
  int x = Left + 45;
  if (cJSON_IsNull(next)) {
    line(u8g2, BodySmall, "No upcoming classes", x, 287, syncX - x - 6);
  } else {
    const char* time = label(next, "time");
    const char* room = label(next, "room");
    const int roomWidth = min(72, width(u8g2, BodySmall, room));
    const int roomX = syncX - roomWidth - 9;
    const int timeWidth = min(116, width(u8g2, BodySmall, time));
    line(u8g2, BodySmall, time, x, 287, timeWidth);
    x = drawEventBadge(canvas, u8g2, label(next, "badge"), x + timeWidth + 5, 287);
    const char* name = label(next, "title");
    const int nameWidth = max(0, min(width(u8g2, BodySmall, name), roomX - x - 7));
    line(u8g2, BodySmall, name, x, 287, nameWidth);
    if (nameWidth > 0) canvas.fillRect(x + nameWidth + 2, 283, 2, 2, Ink);
    line(u8g2, BodySmall, room, x + (nameWidth > 0 ? nameWidth + 7 : 0), 287, roomWidth);
  }
}

inline void weeklyGrid(GFXcanvas1& canvas, U8G2_FOR_ADAFRUIT_GFX& u8g2, Json columns) {
  for (int i = 0; i < 5; ++i) {
    char number[] = { static_cast<char>('1' + i), '\0' };
    centered(u8g2, BodySmall, number, Left, 90 + i * 39, 20);
  }
  int col = 0;
  for (Json day = columns->child; day; day = day->next, ++col) {
    const int x = Left + 21 + col * 52;
    int y = 68;
    for (Json event = day->child; event; event = event->next, y += 39) {
      if (cJSON_IsNull(event)) continue;
      const bool active = cJSON_IsTrue(field(event, "active"));
      const uint16_t color = active ? Paper : Ink;
      if (active) canvas.fillRoundRect(x, y, 50, 36, 2, Ink);
      else canvas.fillRect(x, y, 2, 36, Ink);
      const char* badge = label(event, "badge");
      const int nameX = drawEventBadge(canvas, u8g2, badge, x + 4, y + 15, color);
      int nameWidth = x + 50 - nameX;
      int roomWidth = 46;
      const int other = field(event, "overflow")->valueint;
      if (other) {
        char overflow[10];
        snprintf(overflow, sizeof(overflow), "+%d", other);
        const int countWidth = min(21, width(u8g2, BodySmall, overflow));
        line(u8g2, BodySmall, overflow, x + 48 - countWidth, y + (badge ? 30 : 15), countWidth, color);
        if (badge) roomWidth -= countWidth + 2;
        else nameWidth -= countWidth + 2;
      }
      line(u8g2, BoldSmall, label(event, "title"), nameX, y + 15, nameWidth, color);
      line(u8g2, BodySmall, label(event, "room"), x + 4, y + 30, roomWidth, color);
    }
  }
}

inline void agenda(GFXcanvas1& canvas, U8G2_FOR_ADAFRUIT_GFX& u8g2, Json groups) {
  constexpr int RowHeight = 36;
  constexpr int RowStep = RowHeight + 3;
  const bool compact = cJSON_GetArraySize(field(groups->child, "rows")) == 4;
  for (Json group = groups->child; group; group = group->next) {
    Json rows = field(group, "rows");
    const int size = cJSON_GetArraySize(rows);
    const bool today = group == groups->child;
    int y = today ? 69 : 260 - 15 - (size ? size * RowStep - 3 : (compact ? 0 : 24));
    char heading[41];
    snprintf(heading, sizeof(heading), "%s", label(group, "title"));
    for (char* p = heading; *p; ++p) *p = toupper(*p);
    line(u8g2, BoldRegular, heading, Left, y + 12, 260);
    const int other = field(group, "overflow")->valueint;
    if (other) {
      char overflow[16];
      snprintf(overflow, sizeof(overflow), "+%d more", other);
      const int w = width(u8g2, BodyRegular, overflow);
      line(u8g2, BodyRegular, overflow, Right - w, y + 12, w);
    }
    if (!size) {
      const int x = compact && !today ? Left + width(u8g2, BoldRegular, heading) + 9 : Left;
      const int top = compact && !today ? y : y + 15;
      canvas.fillRect(x, top, 2, compact && !today ? 14 : 24, Ink);
      line(u8g2, BodyRegular, label(group, "empty"), x + 8, top + (compact && !today ? 12 : 17), Right - x - 8);
    }
    y += 15;
    for (Json event = rows->child; event; event = event->next, y += RowStep) {
      const bool active = cJSON_IsTrue(field(event, "active"));
      const uint16_t color = active ? Paper : Ink;
      if (active) canvas.fillRoundRect(Left, y, Right - Left, RowHeight, 2, Ink);
      else canvas.fillRect(Left, y, 2, RowHeight, Ink);
      const char* badge = label(event, "badge");
      char time[16], session[16];
      snprintf(time, sizeof(time), "%s - %s", label(event, "start"), label(event, "end"));
      if (badge && badge[0] == 'E') snprintf(session, sizeof(session), "%s", active ? "NOW" : "");
      else snprintf(session, sizeof(session), "%s%s", label(event, "session"), active ? " . NOW" : "");
      line(u8g2, BoldRegular, time, Left + 8, y + 15, 94, color);
      line(u8g2, BodyRegular, session, Left + 8, y + 29, 94, color);
      const char* room = label(event, "room");
      const int roomWidth = min(82, width(u8g2, BoldLarge, room) + 12);
      const int roomX = Right - roomWidth - 6;
      canvas.fillRoundRect(roomX, y + 7, roomWidth, 22, 2, Paper);
      canvas.drawRoundRect(roomX, y + 7, roomWidth, 22, 2, color);
      centered(u8g2, BoldLarge, room, roomX + 4, y + 24, roomWidth - 8);
      const char* name = label(event, "title");
      const int nameX = drawEventBadge(canvas, u8g2, badge, Left + 106, y + 21, color);
      const int nameWidth = roomX - nameX - 6;
      if (width(u8g2, BoldLarge, name) <= nameWidth) {
        line(u8g2, BoldLarge, name, nameX, y + 24, nameWidth, color);
      } else {
        const char* next = line(u8g2, BoldRegular, name, nameX, y + 15, nameWidth, color, true);
        line(u8g2, BoldRegular, next, nameX, y + 31, nameWidth, color);
      }
    }
  }
}

inline bool draw(GFXcanvas1& canvas, const char* payload, size_t length, bool weekly) {
  if (!canvas.getBuffer() || !length || length > MaxPayload || !boundedDepth(payload, length)) return false;
  std::unique_ptr<cJSON, decltype(&cJSON_Delete)> root(
    cJSON_ParseWithLengthOpts(payload, length + 1, nullptr, true), cJSON_Delete);
  if (!validate(root.get(), weekly)) return false;
  U8G2_FOR_ADAFRUIT_GFX u8g2;
  u8g2.begin(canvas);
  u8g2.setFontMode(1);
  u8g2.setFontDirection(0);
  u8g2.setBackgroundColor(Paper);
  canvas.fillScreen(Paper);
  chrome(canvas, u8g2, root.get(), weekly);
  if (weekly) weeklyGrid(canvas, u8g2, field(root.get(), "columns"));
  else agenda(canvas, u8g2, field(root.get(), "groups"));
  return true;
}
} // namespace ScheduleView
