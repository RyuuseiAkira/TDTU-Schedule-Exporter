#pragma once
#include "runtime_config.h"

#ifdef ARDUINO_ISR_ATTR
#define MENU_ISR_ATTR ARDUINO_ISR_ATTR
#else
#define MENU_ISR_ATTR
#endif

namespace SettingsMenu {
constexpr uint32_t TimeoutMs = 30000;
constexpr uint16_t Ink = 0;
constexpr uint16_t Paper = 1;

enum class Item : uint8_t {
  View = 0,
  Week,
  Refresh,
  FullOnSwitch,
  ClockFormat,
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
  uint8_t fullOnSwitch = 0;
  uint8_t clockFormat = 24;
};

inline void open(State& state, const DisplaySettings& current, uint8_t currentWeekOffset,
                 uint8_t currentFullOnSwitch, uint8_t currentClockFormat, uint32_t nowMs) {
  state.active = true;
  state.selected = 0;
  state.dirty = false;
  state.lastActivityMs = nowMs;
  state.draft = current;
  state.weekOffset = currentWeekOffset > 2 ? 0 : currentWeekOffset;
  state.fullOnSwitch = currentFullOnSwitch ? 1 : 0;
  state.clockFormat = currentClockFormat == 12 ? 12 : 24;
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
      state.draft.view = state.draft.view == 0 ? 1 : 0;
      if (state.draft.view != 1) state.weekOffset = 0;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::Week:
      state.weekOffset = (state.weekOffset + 1) % 3;
      if (state.weekOffset > 0) state.draft.view = 1;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::Refresh: {
      static constexpr uint32_t presets[] = { 0, 1800, 3600, 7200, 14400 };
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
    case Item::FullOnSwitch:
      state.fullOnSwitch ^= 1;
      state.dirty = true;
      return Action::RedrawPartial;
    case Item::ClockFormat:
      state.clockFormat = state.clockFormat == 12 ? 24 : 12;
      state.dirty = true;
      return Action::RedrawPartial;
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

// The interrupt writes while the main loop is blocked. The main loop drains afterward.
struct PressQueue {
  uint32_t durations[20];
  uint8_t count = 0;
  uint8_t next = 0;

  bool empty() const volatile { return next == count; }

  void clear() volatile {
    next = 0;
    count = 0;
  }

  MENU_ISR_ATTR void push(uint32_t duration) volatile {
    if (duration < 20 || count >= 20) return;
    durations[count] = duration;
    count = count + 1;
  }

  uint32_t pop() volatile {
    if (empty()) return 0;
    const uint32_t held = durations[next];
    next = next + 1;
    if (next == count) {
      next = 0;
      count = 0;
    }
    return held;
  }
};

struct PressTracker {
  bool down = false;
  uint32_t downAt = 0;
  uint32_t lastEdge = 0;

  void sync(bool isLow, uint32_t startedAt) volatile {
    down = isLow;
    downAt = startedAt;
    lastEdge = startedAt - 25;
  }

  MENU_ISR_ATTR void onEdge(bool isLow, uint32_t now, volatile PressQueue& queue) volatile {
    if (isLow && !down && static_cast<uint32_t>(now - lastEdge) >= 25) {
      down = true;
      downAt = now;
      lastEdge = now;
    } else if (!isLow && down) {
      down = false;
      const uint32_t held = now - downAt;
      if (held >= 20) {
        lastEdge = now;
        queue.push(held);
      } else {
        lastEdge = now - 25; // Let the settled press edge register after switch bounce.
      }
    }
  }
};
} // namespace SettingsMenu
