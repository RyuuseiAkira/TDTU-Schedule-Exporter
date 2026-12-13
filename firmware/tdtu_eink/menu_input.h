#pragma once
#include "runtime_config.h"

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

constexpr uint32_t SetupMs = 5000;
inline uint32_t holdMs(bool menu) { return menu ? 700 : 800; }

// Only the interrupt writes during a panel refresh. The main loop drains after it ends.
struct PressQueue {
  uint32_t durations[20];
  uint8_t count = 0;
  uint8_t next = 0;

  void push(uint32_t duration) volatile {
    if (duration < 20 || count >= 20) return;
    durations[count] = duration;
    count = count + 1;
  }

  uint32_t pop() volatile {
    if (next == count) return 0;
    const uint32_t held = durations[next];
    next = next + 1;
    if (next == count) {
      next = 0;
      count = 0;
    }
    return held;
  }
};
} // namespace SettingsMenu
