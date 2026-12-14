// firmware/tdtu_eink/settings_menu.h — Single-button on-device Settings Menu (400x300, U8g2 Helvetica).
#pragma once

#include <Adafruit_GFX.h>
#include <U8g2_for_Adafruit_GFX.h>

#include "menu_input.h"

namespace SettingsMenu {
inline void setFont(U8G2_FOR_ADAFRUIT_GFX& u8g2, const uint8_t* font) {
  u8g2.setFont(font);
  u8g2.setFontMode(1); // u8g2_SetFont resets is_transparent = 0
}

inline void formatRefresh(uint32_t intervalSec, char* out, size_t outSize) {
  if (intervalSec == 0) {
    snprintf(out, outSize, "Auto");
  } else if (intervalSec % 3600 == 0) {
    snprintf(out, outSize, "%luh", static_cast<unsigned long>(intervalSec / 3600));
  } else {
    snprintf(out, outSize, "%lum", static_cast<unsigned long>((intervalSec + 30) / 60));
  }
}

inline void formatValue(const State& state, uint8_t index, char* out, size_t outSize) {
  switch (static_cast<Item>(index)) {
    case Item::View:
      snprintf(out, outSize, "%s", state.draft.view == 0 ? "Agenda" : state.draft.view == 1 ? "Weekly" : "Server");
      break;
    case Item::Week:
      snprintf(out, outSize, "%s", state.weekOffset == 0 ? "This week" : state.weekOffset == 1 ? "Next week" : "+2 weeks");
      break;
    case Item::Refresh:
      formatRefresh(state.draft.intervalSec, out, outSize);
      break;
    case Item::FullOnSwitch:
      snprintf(out, outSize, "%s", state.fullOnSwitch ? "Full" : "Partial");
      break;
    case Item::ClockFormat:
      snprintf(out, outSize, "%dh", state.clockFormat);
      break;
    case Item::Theme:
      snprintf(out, outSize, "%s", state.draft.invert ? "Dark" : "Light");
      break;
    case Item::Rotate:
      snprintf(out, outSize, "%s", state.draft.rotation ? "180 deg" : "0 deg");
      break;
    case Item::DeepSleep:
      snprintf(out, outSize, "%s", state.draft.deepSleep ? "On" : "Off");
      break;
    case Item::Exit:
      snprintf(out, outSize, "%s", state.dirty ? "Save >" : ">");
      break;
    default:
      snprintf(out, outSize, ">");
      break;
  }
}

inline void draw(GFXcanvas1& canvas, const State& state, const char* statusRight) {
  static constexpr const char* labels[] = {
    "Display view",
    "Calendar week",
    "Refresh interval",
    "Switch refresh",
    "Clock format",
    "Theme",
    "Orientation",
    "Deep sleep",
    "Refresh schedule",
    "Clean screen",
    "Setup Wi-Fi AP",
    "Save & Exit"
  };

  U8G2_FOR_ADAFRUIT_GFX u8g2;
  u8g2.begin(canvas);
  u8g2.setFontDirection(0);
  u8g2.setBackgroundColor(Paper);
  canvas.fillScreen(Paper);

  setFont(u8g2, u8g2_font_helvB14_tr);
  u8g2.setForegroundColor(Ink);
  u8g2.drawUTF8(10, 23, "SETTINGS");

  if (statusRight && *statusRight) {
    setFont(u8g2, u8g2_font_helvR08_tr);
    const int sw = u8g2.getUTF8Width(statusRight);
    u8g2.drawUTF8(max(130, 390 - sw), 22, statusRight);
  }
  canvas.fillRect(8, 30, 384, 2, Ink);

  for (uint8_t i = 0; i < static_cast<uint8_t>(Item::Count); ++i) {
    const int rowY = 35 + i * 19;
    const bool sel = i == state.selected;
    const uint16_t color = sel ? Paper : Ink;
    if (sel) canvas.fillRoundRect(8, rowY, 384, 17, 2, Ink);
    else canvas.fillRect(8, rowY + 2, 2, 13, Ink);

    u8g2.setForegroundColor(color);
    setFont(u8g2, u8g2_font_helvR10_tr);
    u8g2.drawUTF8(16, rowY + 13, labels[i]);

    char val[16];
    formatValue(state, i, val, sizeof(val));
    setFont(u8g2, u8g2_font_helvB10_tr);
    const int vw = u8g2.getUTF8Width(val);
    u8g2.drawUTF8(384 - vw, rowY + 13, val);
  }

  canvas.fillRect(8, 268, 384, 2, Ink);
  static const char hint[] = "BOOT tap: Next   |   hold 1s (blue): Select   |   30s: Exit";
  setFont(u8g2, u8g2_font_helvR08_tr);
  u8g2.setForegroundColor(Ink);
  const int hw = u8g2.getUTF8Width(hint);
  u8g2.drawUTF8(max(8, (400 - hw) / 2), 286, hint);
}
} // namespace SettingsMenu
