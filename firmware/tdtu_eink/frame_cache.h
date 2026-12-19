#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace FrameCache {
enum class RefreshMode : uint8_t {
  Skip = 0,
  Partial,
  Full
};

inline void prepareFrame(uint8_t* dst, const uint8_t* src, size_t len, bool invert, bool flip180) {
  static constexpr uint8_t nibbleRev[16] = {
    0x0, 0x8, 0x4, 0xC, 0x2, 0xA, 0x6, 0xE,
    0x1, 0x9, 0x5, 0xD, 0x3, 0xB, 0x7, 0xF
  };
  const uint8_t mask = invert ? 0xFF : 0x00;
  if (flip180) {
    for (size_t i = 0; i < len; ++i) {
      const uint8_t b = src[len - 1 - i];
      dst[i] = static_cast<uint8_t>(((nibbleRev[b & 0x0F] << 4) | nibbleRev[b >> 4]) ^ mask);
    }
  } else if (invert) {
    for (size_t i = 0; i < len; ++i) {
      dst[i] = static_cast<uint8_t>(src[i] ^ 0xFF);
    }
  } else {
    memcpy(dst, src, len);
  }
}

inline uint64_t fingerprint(const uint8_t* frame, size_t len) {
  uint64_t hash = 14695981039346656037ULL;
  for (size_t i = 0; i < len; ++i) {
    hash = (hash ^ frame[i]) * 1099511628211ULL;
  }
  return hash ? hash : 1;
}

template<size_t Size>
struct PanelFrameState {
  static constexpr uint8_t MaxPartialStreak = 8;
  static constexpr const char* FingerprintKey = "panel-frame-v1";
  uint64_t savedFingerprint = 0;
  bool valid = false;
  uint8_t partialStreak = 0;
  uint8_t frame[Size]{};

  RefreshMode decide(const uint8_t* nextFrame, bool wantPartial) const {
    if (valid && memcmp(frame, nextFrame, Size) == 0) return RefreshMode::Skip;
    if (!valid && savedFingerprint && fingerprint(nextFrame, Size) == savedFingerprint) return RefreshMode::Skip;
    if (wantPartial && valid && partialStreak < MaxPartialStreak) return RefreshMode::Partial;
    return RefreshMode::Full;
  }

  void commit(const uint8_t* drawnFrame, RefreshMode mode) {
    memcpy(frame, drawnFrame, Size);
    valid = true;
    partialStreak = (mode == RefreshMode::Partial) ? static_cast<uint8_t>(partialStreak + 1) : 0;
  }

  void invalidate() {
    valid = false;
    partialStreak = 0;
  }

  template<typename Storage>
  bool saveFingerprint(Storage& storage, uint64_t value) {
    if (savedFingerprint == value) return true;
    if (storage.putULong64(FingerprintKey, value) != sizeof(value)) return false;
    savedFingerprint = value;
    return true;
  }
};
} // namespace FrameCache
