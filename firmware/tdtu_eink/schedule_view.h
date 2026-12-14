#pragma once

#include <Adafruit_GFX.h>
#include <U8g2_for_Adafruit_GFX.h>
#include "schedule_payload.h"

namespace ScheduleView {
using Font = const uint8_t*;
static const Font BodySmall = u8g2_font_helvR08_tr;     // 8px cap
static const Font BodyRegular = u8g2_font_helvR10_tr;   // 10px cap
static const Font BoldSmall = u8g2_font_helvB08_tr;     // 8px cap
static const Font BoldRegular = u8g2_font_helvB10_tr;   // 10px cap
static const Font BoldLarge = u8g2_font_helvB12_tr;     // 12px cap
static const Font HeadingWeekly = u8g2_font_helvB14_tr; // 14px cap
static const Font HeadingAgenda = u8g2_font_helvB18_tr; // 18px cap

constexpr int Left = 8;
constexpr int Right = 392;
constexpr int WeeklyAxisWidth = 28;
constexpr int WeeklyCellWidth = 50;
constexpr int WeeklyColumnStep = WeeklyCellWidth + 1;
constexpr uint16_t Ink = 0;
constexpr uint16_t Paper = 1;

inline int width(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text) {
  u8g2.setFont(font);
  return u8g2.getUTF8Width(text);
}

inline const char* fitLine(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text,
                           int available, char* out, size_t outSize,
                           bool wrap = false, bool ellipsize = false) {
  if (!out || outSize == 0) return "";
  out[0] = '\0';
  if (!text) return "";
  while (*text == ' ') ++text;
  if (!*text) return "";

  u8g2.setFont(font);
  int len = 0;
  while (text[len] && static_cast<size_t>(len + 1) < outSize) {
    out[len] = text[len];
    out[len + 1] = '\0';
    if (u8g2.getUTF8Width(out) > available) {
      out[len] = '\0';
      break;
    }
    ++len;
  }

  if (text[len] && !wrap && ellipsize) {
    if (len > static_cast<int>(outSize) - 4) len = static_cast<int>(outSize) - 4;
    if (len < 0) len = 0;
    while (len > 0 && out[len - 1] == ' ') --len;
    while (len > 0) {
      memcpy(out + len, "...", 4);
      if (u8g2.getUTF8Width(out) <= available) break;
      --len;
      while (len > 0 && out[len - 1] == ' ') --len;
    }
    if (len == 0) {
      if (outSize >= 4 && u8g2.getUTF8Width("...") <= available) memcpy(out, "...", 4);
      else out[0] = '\0';
    }
  } else if (text[len] && text[len] != ' ') {
    for (int split = len; split > 0; --split) {
      if (text[split - 1] == ' ') {
        len = split - 1;
        break;
      }
    }
  }
  if (!text[len] || !ellipsize) {
    while (len > 0 && out[len - 1] == ' ') --len;
    out[len] = '\0';
  }
  const char* end = text + len;
  while (*end == ' ') ++end;
  return end;
}

inline const char* line(U8G2_FOR_ADAFRUIT_GFX& u8g2, Font font, const char* text,
                        int x, int y, int available, uint16_t color = Ink, bool wrap = false) {
  u8g2.setFontMode(1);
  u8g2.setForegroundColor(color);
  char buf[204];
  const char* end = fitLine(u8g2, font, text, available, buf, sizeof(buf), wrap, !wrap);
  u8g2.drawUTF8(x, y, buf);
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
  if (weekly) centered(u8g2, BodySmall, "SHFT", Left, 56, WeeklyAxisWidth);
  int i = 0;
  for (Json day = field(root, "days")->child; day; day = day->next, ++i) {
    const int x = Left + (weekly ? WeeklyAxisWidth + i * WeeklyColumnStep : i * 55);
    const int w = weekly ? WeeklyCellWidth : 52;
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
    centered(u8g2, BodySmall, number, Left, 90 + i * 39, WeeklyAxisWidth);
  }
  int col = 0;
  for (Json day = columns->child; day; day = day->next, ++col) {
    const int x = Left + WeeklyAxisWidth + col * WeeklyColumnStep;
    int y = 68;
    for (Json event = day->child; event; event = event->next, y += 39) {
      if (cJSON_IsNull(event)) continue;
      const bool active = cJSON_IsTrue(field(event, "active"));
      const uint16_t color = active ? Paper : Ink;
      if (active) canvas.fillRoundRect(x, y, WeeklyCellWidth, 36, 2, Ink);
      else canvas.fillRect(x, y, 2, 36, Ink);
      const char* badge = label(event, "badge");
      const int nameX = drawEventBadge(canvas, u8g2, badge, x + 4, y + 15, color);
      int nameWidth = x + WeeklyCellWidth - nameX;
      int roomWidth = WeeklyCellWidth - 4;
      const int other = field(event, "overflow")->valueint;
      if (other) {
        char overflow[10];
        snprintf(overflow, sizeof(overflow), "+%d", other);
        const int countWidth = min(21, width(u8g2, BodySmall, overflow));
        line(u8g2, BodySmall, overflow, x + WeeklyCellWidth - 2 - countWidth, y + (badge ? 30 : 15), countWidth, color);
        if (badge) roomWidth -= countWidth + 2;
        else nameWidth -= countWidth + 2;
      }
      line(u8g2, BoldSmall, label(event, "title"), nameX, y + 15, nameWidth, color);
      line(u8g2, BodySmall, label(event, "room"), x + 4, y + 30, roomWidth, color);
    }
  }
}

inline void agenda(GFXcanvas1& canvas, U8G2_FOR_ADAFRUIT_GFX& u8g2, Json groups) {
  const int days = cJSON_GetArraySize(groups);
  int count = 0;
  int emptyGroups = 0;
  for (Json group = groups->child; group; group = group->next) {
    const int size = cJSON_GetArraySize(field(group, "rows"));
    count += size;
    if (!size) ++emptyGroups;
  }
  const AgendaLayout roomy = emptyGroups == 0 ? computeRoomyAgendaLayout(days, count) : AgendaLayout{};
  const AgendaLayout layout = roomy.fits ? roomy : computeAgendaLayout(days, count, emptyGroups);
  if (!layout.fits) return;

  int y = AgendaBodyTop;
  for (Json group = groups->child; group; group = group->next) {
    Json rows = field(group, "rows");
    const int size = cJSON_GetArraySize(rows);
    char heading[41];
    snprintf(heading, sizeof(heading), "%s", label(group, "title"));
    for (char* p = heading; *p; ++p) *p = toupper(*p);
    const int headerBaseline = y + (layout.compact ? 10 : 12);
    const bool isNextGroup = cJSON_IsTrue(field(group, "next"));
    const int headerH = layout.headerH + (isNextGroup ? 5 : 0);
    const int pillBaseline = y + (layout.compact ? 13 : 14);
    if (isNextGroup) {
      const int pillH = layout.compact ? 17 : 19;
      const int pillW = min(260, width(u8g2, BoldRegular, heading) + 16);
      canvas.fillRoundRect(Left, y - 1, pillW, pillH, 2, Ink);
      centered(u8g2, BoldRegular, heading, Left, pillBaseline, pillW, Paper);
    } else {
      line(u8g2, BoldRegular, heading, Left, headerBaseline, 260);
    }
    const int other = field(group, "overflow")->valueint;
    if (other) {
      char overflow[16];
      snprintf(overflow, sizeof(overflow), "+%d more", other);
      const int w = width(u8g2, BodyRegular, overflow);
      line(u8g2, BodyRegular, overflow, Right - w, isNextGroup ? pillBaseline : headerBaseline, w);
    }
    if (!size) {
      const int x = layout.inlineEmpty ? Left + width(u8g2, BoldRegular, heading) + 9 : Left;
      const int top = layout.inlineEmpty ? y : y + headerH;
      canvas.fillRect(x, top, 2, layout.inlineEmpty ? 14 : 24, Ink);
      line(u8g2, BodyRegular, label(group, "empty"), x + 8, top + (layout.inlineEmpty ? 12 : 17), Right - x - 8);
      y += headerH + (layout.inlineEmpty ? 0 : 24);
    } else {
      y += headerH;
      for (Json event = rows->child; event; event = event->next) {
        const bool active = cJSON_IsTrue(field(event, "active"));
        const uint16_t color = active ? Paper : Ink;
        const char* badge = label(event, "badge");
        const char* room = label(event, "room");
        const char* name = label(event, "title");
        if (!layout.compact) {
          const int rowHeight = layout.rowH;
          const int inset = (36 - rowHeight) / 2;
          if (active) canvas.fillRoundRect(Left, y, Right - Left, rowHeight, 2, Ink);
          else canvas.fillRect(Left, y, 2, rowHeight, Ink);
          const int top = y - inset;
          char time[16], session[16];
          snprintf(time, sizeof(time), "%s - %s", label(event, "start"), label(event, "end"));
          if (badge && badge[0] == 'E') snprintf(session, sizeof(session), "%s", active ? "NOW" : "");
          else {
            const char* shift = label(event, "session");
            const bool legacy = strncmp(shift, "SES ", 4) == 0;
            snprintf(session, sizeof(session), "%s%s%s", legacy ? "SHFT " : "", legacy ? shift + 4 : shift,
                     active ? " . NOW" : "");
          }
          if (session[0]) {
            const Font sessionFont = width(u8g2, BodyRegular, session) > 94 ? BodySmall : BodyRegular;
            line(u8g2, BoldRegular, time, Left + 8, top + 15, 94, color);
            line(u8g2, sessionFont, session, Left + 8, top + 29, 94, color);
          } else {
            line(u8g2, BoldRegular, time, Left + 8, top + 23, 94, color);
          }
          const int roomWidth = min(82, width(u8g2, BoldLarge, room) + 12);
          const int roomX = Right - roomWidth - 6;
          canvas.fillRoundRect(roomX, top + 7, roomWidth, 22, 2, Paper);
          canvas.drawRoundRect(roomX, top + 7, roomWidth, 22, 2, color);
          centered(u8g2, BoldLarge, room, roomX + 4, top + 24, roomWidth - 8);
          const int nameX = drawEventBadge(canvas, u8g2, badge, Left + 106, top + 22, color);
          const int nameWidth = roomX - nameX - 6;
          if (width(u8g2, BoldLarge, name) <= nameWidth) {
            line(u8g2, BoldLarge, name, nameX, top + 24, nameWidth, color);
          } else if (roomy.fits) {
            const int firstBaseline = y + rowHeight / 2 - 3;
            const char* second = line(u8g2, BoldLarge, name, nameX, firstBaseline, nameWidth, color, true);
            line(u8g2, BoldLarge, second, nameX, firstBaseline + 15, nameWidth, color);
          } else if (width(u8g2, BoldRegular, name) <= nameWidth) {
            line(u8g2, BoldRegular, name, nameX, top + 23, nameWidth, color);
          } else {
            const char* next = line(u8g2, BoldRegular, name, nameX, top + 15, nameWidth, color, true);
            line(u8g2, BoldRegular, next, nameX, top + (rowHeight <= 31 ? 29 : 31), nameWidth, color);
          }
        } else {
          if (active) canvas.fillRoundRect(Left, y, Right - Left, layout.rowH, 2, Ink);
          else canvas.fillRect(Left, y, 2, layout.rowH, Ink);
          const int baseline = y + (layout.rowH + 10) / 2;
          char time[16];
          const char* start = label(event, "start");
          const char* end = label(event, "end");
          if (strcmp(end, "-") == 0) snprintf(time, sizeof(time), "%s", start);
          else snprintf(time, sizeof(time), "%s-%s", start, end);
          line(u8g2, BoldRegular, time, Left + 7, baseline, 78, color);

          const int pillH = min(layout.rowH - 2, 18);
          const int pillY = y + (layout.rowH - pillH) / 2;
          const int roomWidth = min(74, width(u8g2, BoldRegular, room) + 10);
          const int roomX = Right - roomWidth - 5;
          canvas.fillRoundRect(roomX, pillY, roomWidth, pillH, 2, Paper);
          canvas.drawRoundRect(roomX, pillY, roomWidth, pillH, 2, color);
          centered(u8g2, BoldRegular, room, roomX + 4, pillY + (pillH + 10) / 2, roomWidth - 8);

          const int nameX = drawEventBadge(canvas, u8g2, badge, Left + 88, baseline - 1, color);
          const int nameWidth = roomX - nameX - 5;
          line(u8g2, BoldRegular, name, nameX, baseline, nameWidth, color, false);
        }
        y += layout.rowH;
        if (event->next) y += layout.rowGap;
      }
    }
    if (group->next) y += layout.groupGap;
  }
}

inline bool draw(GFXcanvas1& canvas, const char* payload, size_t length, bool weekly) {
  if (!canvas.getBuffer()) return false;
  auto root = parsePayload(payload, length, weekly);
  if (!root) return false;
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
inline void drawErrorOverlay(GFXcanvas1& canvas, const char* title, const char* detail = "") {
  if (!canvas.getBuffer()) return;
  U8G2_FOR_ADAFRUIT_GFX u8g2;
  u8g2.begin(canvas);
  u8g2.setFontMode(1);
  u8g2.setFontDirection(0);

  char upper[36]{};
  if (title && *title) {
    size_t i = 0;
    for (; title[i] && i + 1 < sizeof(upper); ++i) {
      upper[i] = static_cast<char>(toupper(static_cast<unsigned char>(title[i])));
    }
    upper[i] = '\0';
  } else {
    snprintf(upper, sizeof(upper), "SYNC ERROR");
  }

  constexpr int maxTextW = 308;
  char line1[68]{};
  char line2[68]{};
  if (detail && *detail) {
    const char* rest = fitLine(u8g2, BodyRegular, detail, maxTextW, line1, sizeof(line1), true, false);
    if (rest && *rest) {
      fitLine(u8g2, BodyRegular, rest, maxTextW, line2, sizeof(line2), false, true);
    }
  }

  const int titleW = (std::min)(maxTextW, width(u8g2, BoldRegular, upper));
  const int d1W = line1[0] ? (std::min)(maxTextW, width(u8g2, BodyRegular, line1)) : 0;
  const int d2W = line2[0] ? (std::min)(maxTextW, width(u8g2, BodyRegular, line2)) : 0;
  const int contentW = (std::max)(titleW, (std::max)(d1W, d2W));
  const int boxW = (std::max)(184, (std::min)(336, contentW + 28));
  const int lineCount = (line1[0] ? 1 : 0) + (line2[0] ? 1 : 0);
  const int boxH = lineCount == 0 ? 36 : (lineCount == 1 ? 52 : 66);
  const int boxX = (400 - boxW) / 2;
  const int boxY = (300 - boxH) / 2;

  canvas.fillRoundRect(boxX - 3, boxY - 3, boxW + 6, boxH + 6, 4, Paper);
  canvas.fillRoundRect(boxX, boxY, boxW, boxH, 3, Ink);

  centered(u8g2, BoldRegular, upper, boxX + 14, lineCount == 0 ? boxY + 23 : boxY + 21, boxW - 28, Paper);
  if (line1[0]) centered(u8g2, BodyRegular, line1, boxX + 14, boxY + 39, boxW - 28, Paper);
  if (line2[0]) centered(u8g2, BodyRegular, line2, boxX + 14, boxY + 53, boxW - 28, Paper);
}
} // namespace ScheduleView
