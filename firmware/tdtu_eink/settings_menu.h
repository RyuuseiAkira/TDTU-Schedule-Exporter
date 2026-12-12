// firmware/tdtu_eink/settings_menu.h — Single-button on-device Settings Menu (400x300, U8g2 Helvetica).
#pragma once

#include <Adafruit_GFX.h>
#include <U8g2_for_Adafruit_GFX.h>

namespace SettingsMenu {
constexpr uint32_t TimeoutMs = 30000;
constexpr uint16_t Ink = 0;
constexpr uint16_t Paper = 1;

enum class Item : uint8_t {
  View = 0,
  Week,
  Refresh,
  Theme,
  Rotate,
  DeepSleep,
  RefreshNow,
  CleanScreen,
  StartAp,
  Exit,
  Count
};

enum class Action : uint8_t {
  None = 0,
  RedrawPartial,
  RedrawFull,
  RefreshNow,
  CleanScreen,
  StartAp,
  Exit
};

struct State {
  bool active = false;
  uint8_t selected = 0;
  bool dirty = false;
  uint32_t lastActivityMs = 0;
  DisplaySettings draft{};
  uint8_t weekOffset = 0;
};

inline void setFont(U8G2_FOR_ADAFRUIT_GFX& u8g2, const uint8_t* font) {
  u8g2.setFont(font);
  u8g2.setFontMode(1); // u8g2_SetFont resets is_transparent = 0
}

inline void open(State& state, const DisplaySettings& current, uint8_t currentWeekOffset, uint32_t nowMs) {
  state.active = true;
  state.selected = 0;
  state.dirty = false;
  state.lastActivityMs = nowMs;
  state.draft = current;
  state.weekOffset = currentWeekOffset > 2 ? 0 : currentWeekOffset;
}

inline Action onTap(State& state, uint32_t nowMs) {
  state.selected = (state.selected + 1) % static_cast<uint8_t>(Item::Count);
  state.lastActivityMs = nowMs;
  return Action::RedrawPartial;
}

inline Action onHold(State& state, uint32_t nowMs) {
  state.lastActivityMs = nowMs;
  switch (static_cast<Item>(state.selected)) {
    case Item::View:
      state.draft.view = (state.draft.view + 1) % 3;
      if (state.draft.view != 1) state.weekOffset = 0;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::Week:
      state.weekOffset = (state.weekOffset + 1) % 3;
      if (state.weekOffset > 0) state.draft.view = 1;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::Refresh: {
      static constexpr uint32_t presets[] = { 0, 900, 1800, 3600, 7200 };
      uint32_t nextSec = 0;
      for (uint32_t preset : presets) {
        if (preset > state.draft.intervalSec) {
          nextSec = preset;
          break;
        }
      }
      state.draft.intervalSec = nextSec;
      state.dirty = true;
      return Action::RedrawPartial;
    }
    case Item::Theme:
      state.draft.invert ^= 1;
      state.dirty = true;
      return Action::RedrawFull;
    case Item::Rotate:
      state.draft.rotation ^= 1;
      state.dirty = true;
      return Action::RedrawFull;
    case Item::DeepSleep:
      state.draft.deepSleep ^= 1;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::RefreshNow:
      return Action::RefreshNow;
    case Item::CleanScreen:
      return Action::CleanScreen;
    case Item::StartAp:
      return Action::StartAp;
    case Item::Exit:
    default:
      return Action::Exit;
  }
}

inline bool isTimedOut(const State& state, uint32_t nowMs) {
  return state.active && static_cast<uint32_t>(nowMs - state.lastActivityMs) >= TimeoutMs;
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
    const int rowY = 35 + i * 23;
    const bool sel = i == state.selected;
    const uint16_t color = sel ? Paper : Ink;
    if (sel) canvas.fillRoundRect(8, rowY, 384, 21, 2, Ink);
    else canvas.fillRect(8, rowY + 3, 2, 15, Ink);

    u8g2.setForegroundColor(color);
    setFont(u8g2, u8g2_font_helvR10_tr);
    u8g2.drawUTF8(16, rowY + 15, labels[i]);

    char val[16];
    formatValue(state, i, val, sizeof(val));
    setFont(u8g2, u8g2_font_helvB10_tr);
    const int vw = u8g2.getUTF8Width(val);
    u8g2.drawUTF8(384 - vw, rowY + 15, val);
  }

  canvas.fillRect(8, 268, 384, 2, Ink);
  static const char hint[] = "BOOT tap: Next   |   hold 1s (blue): Select   |   30s: Exit";
  setFont(u8g2, u8g2_font_helvR08_tr);
  u8g2.setForegroundColor(Ink);
  const int hw = u8g2.getUTF8Width(hint);
  u8g2.drawUTF8(max(8, (400 - hw) / 2), 286, hint);
}
} // namespace SettingsMenu
