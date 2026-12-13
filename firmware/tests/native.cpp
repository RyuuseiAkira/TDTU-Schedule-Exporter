#include <cassert>
#include <string>
#include "menu_input.h"
#include "schedule_payload.h"
#include "frame_cache.h"

struct Storage {
  StoredConfig saved{};
  size_t size = LegacyConfigSize;
  size_t getBytesLength(const char*) { return size; }
  size_t getBytes(const char*, void* out, size_t n) {
    memcpy(out, &saved, n);
    return n;
  }
  uint8_t getUChar(const char*, uint8_t) { return 2; }
};

int main() {
  assert(sleepSecondsUntil(90000, 60000, 28800) == 30);
  assert(sleepSecondsUntil(1001, 1000, 28800) == 1);
  assert(sleepSecondsUntil(1000, 1001, 28800) == 0);
  assert(sleepSecondsUntil(500, UINT32_MAX - 499, 28800) == 1);
  assert(sleepSecondsUntil(120000, 0, 60) == 60);

  Storage storage;
  storage.saved.display.view = 1;
  storage.saved.fullOnSwitch = 1;
  StoredConfig loaded{};
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 2 && loaded.fullOnSwitch == 0);
  storage.size = sizeof(StoredConfig);
  storage.saved.weekOffset = 1;
  storage.saved.fullOnSwitch = 1;
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 1 && loaded.fullOnSwitch == 1);
  storage.saved.fullOnSwitch = 2;
  assert(readRuntimeBlob(storage, loaded) && loaded.fullOnSwitch == 0);
  storage.saved.fullOnSwitch = 0;
  storage.saved.display.view = 0;
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 0);
  storage.saved.display.deepSleep = 2;
  assert(!readRuntimeBlob(storage, loaded));
  storage.saved.display.deepSleep = 0;
  storage.size--;
  assert(!readRuntimeBlob(storage, loaded));

  using namespace SettingsMenu;
  State menu;
  open(menu, loaded.display, 0, 0, 1);
  volatile PressQueue presses{};
  for (unsigned ms : { 15, 20, 700, 5000 }) presses.push(ms);
  assert(presses.pop() == 20);
  onTap(menu, 21);
  assert(menu.selected == static_cast<uint8_t>(Item::Week));
  assert(presses.pop() == holdMs(true));
  assert(onHold(menu, 721) == Action::RedrawPartial);
  assert(menu.weekOffset == 1 && menu.draft.view == 1);
  onTap(menu, 722);
  onTap(menu, 723);
  assert(menu.selected == static_cast<uint8_t>(Item::FullOnSwitch));
  assert(onHold(menu, 724) == Action::RedrawPartial);
  assert(menu.fullOnSwitch == 1);
  assert(presses.pop() == SetupMs);
  assert(presses.pop() == 0);
  presses.push(80);
  presses.clear();
  assert(presses.pop() == 0);

  volatile PressTracker tracker{};
  tracker.sync(false, 1000);
  tracker.onEdge(true, 1000, presses);
  tracker.onEdge(false, 1002, presses); // press contact bounce
  tracker.onEdge(true, 1004, presses);  // settled press edge
  tracker.onEdge(false, 1120, presses);
  tracker.onEdge(true, 1123, presses);  // release bounce ignored
  tracker.onEdge(false, 1125, presses);
  assert(presses.pop() == 116);
  assert(presses.pop() == 0);
  assert(isTimedOut(menu, 721 + TimeoutMs));

  using namespace ScheduleView;
  const std::string base = R"({"version":1,"selectedDay":0,"title":"Dec","count":"1 Class","sync":"Sync 12:00","days":["M","T","W","T","F","S","S"],"next":null,)";
  const std::string row = R"({"title":"OOP","room":"E501","active":true,"code":false,"overflow":0})";
  const std::string empty = ",[null,null,null,null,null]";
  const auto weekly = base + R"("view":"weekly","columns":[[)" + row + ",null,null,null,null]" +
      empty + empty + empty + empty + empty + empty + "]}";
  assert(parsePayload(weekly.c_str(), weekly.size(), true));
  assert(!parsePayload(weekly.c_str(), weekly.size(), false));
  auto duplicate = weekly;
  duplicate.replace(duplicate.find("null", duplicate.find(row)), 4, row);
  assert(!parsePayload(duplicate.c_str(), duplicate.size(), true));
  const auto agenda = base + R"("view":"agenda","groups":[)"
      R"({"title":"Today","empty":"Free","overflow":0,"rows":[)"
      R"({"title":"OOP","room":"E501","active":true,"start":"06:50","end":"12:00","session":"SES 1-2"})"
      R"(]},{"title":"Tomorrow","empty":"Free","overflow":0,"rows":[]}]})";
  assert(parsePayload(agenda.c_str(), agenda.size(), false));
  assert(!parsePayload(agenda.c_str(), agenda.size() - 1, false));
  const std::string upcoming = R"({"title":"Lab","room":"B202","active":false,"start":"09:30","end":"12:00","session":"SES 2"})";
  const std::string day = R"({"title":"Mon","empty":"Free","overflow":0,"rows":[)" + upcoming + "]}";
  const auto agendaStart = base + R"("view":"agenda","groups":[)";
  const auto fourDays = agendaStart + day + "," + day + "," + day + "," + day + "]}";
  assert(parsePayload(fourDays.c_str(), fourDays.size(), false));
  const auto fiveDays = agendaStart + day + "," + day + "," + day + "," + day + "," + day + "]}";
  assert(!parsePayload(fiveDays.c_str(), fiveDays.size(), false));
  const std::string nextWeekBase = R"({"version":1,"selectedDay":-1,"title":"Dec 14-20","count":"Next Week","sync":"Sync 12:00","days":["M 14","T 15","W 16","T 17","F 18","S 19","S 20"],"next":{"title":"Final","time":"Dec 14 . 08:00","room":"A101","badge":"E"},)";
  const std::string labRow = R"({"title":"OOP","room":"B201","badge":"L","active":false,"code":false,"overflow":0})";
  const auto nextWeek = nextWeekBase + R"("view":"weekly","columns":[[)" + labRow + ",null,null,null,null]" +
      empty + empty + empty + empty + empty + empty + "]}";
  assert(parsePayload(nextWeek.c_str(), nextWeek.size(), true));
  auto badBadge = nextWeek;
  badBadge.replace(badBadge.find(R"("badge":"L")"), 11, R"("badge":"X")");
  assert(!parsePayload(badBadge.c_str(), badBadge.size(), true));
  const auto openEndExam = base + R"("view":"agenda","groups":[{"title":"Today","empty":"Free","overflow":0,"rows":[)"
      R"({"title":"Final","room":"A101","badge":"E","active":false,"start":"08:00","end":"-","session":"EXAM"})"
      R"(]}]})";
  assert(parsePayload(openEndExam.c_str(), openEndExam.size(), false));
  assert(!boundedDepth("[[[[[[[]]]]]]]", 14));

  using namespace FrameCache;
  uint8_t src[4] = { 0x12, 0x34, 0x56, 0x80 };
  uint8_t dst1[4]{}, dst2[4]{};
  prepareFrame(dst1, src, 4, false, false);
  assert(memcmp(dst1, src, 4) == 0);
  prepareFrame(dst1, src, 4, true, false);
  assert(dst1[0] == static_cast<uint8_t>(0x12 ^ 0xFF));
  prepareFrame(dst1, src, 4, false, true);
  assert(dst1[0] == 0x01 && dst1[3] == 0x48);
  prepareFrame(dst1, src, 4, true, true);
  prepareFrame(dst2, dst1, 4, true, true);
  assert(memcmp(dst2, src, 4) == 0);

  PanelFrameState<16> panel{};
  uint8_t fA[16]{};
  uint8_t fB[16]{};
  fB[0] = 1;
  assert(panel.decide(fA, true) == RefreshMode::Full);
  panel.commit(fA, RefreshMode::Full);
  assert(panel.decide(fA, true) == RefreshMode::Skip);
  assert(panel.decide(fA, false) == RefreshMode::Skip);
  for (int i = 0; i < PanelFrameState<16>::MaxPartialStreak; ++i) {
    uint8_t* next = (i % 2 == 0) ? fB : fA;
    assert(panel.decide(next, true) == RefreshMode::Partial);
    panel.commit(next, RefreshMode::Partial);
  }
  uint8_t* ninth = (PanelFrameState<16>::MaxPartialStreak % 2 == 0) ? fB : fA;
  assert(panel.decide(ninth, true) == RefreshMode::Full);
  panel.commit(ninth, RefreshMode::Full);
  uint8_t* tenth = (ninth == fB) ? fA : fB;
  assert(panel.decide(tenth, true) == RefreshMode::Partial);
  assert(panel.decide(tenth, false) == RefreshMode::Full);
  panel.invalidate();
  assert(panel.decide(ninth, true) == RefreshMode::Full);

  static ViewCache cache{};
  cache.store(0, agenda.c_str(), agenda.size(), "\"abc\"", 1000);
  const auto* slot0 = cache.get(0);
  assert(slot0 && slot0->len == agenda.size() && strcmp(slot0->json, agenda.c_str()) == 0);
  assert(strcmp(slot0->etag, "\"abc\"") == 0);
  assert(cache.isFresh(0, 999));
  assert(!cache.isFresh(0, 1000));
  assert(!cache.isFresh(0, 1001));
  assert(!cache.isFresh(1, 0));
  assert(!cache.isFresh(2, 0));
  cache.touch(0, 2000);
  assert(cache.isFresh(0, 1999));
  assert(!cache.isFresh(0, 2000));
  cache.touch(0, 90);
  assert(cache.isFresh(0, UINT32_MAX - 10));
  assert(!cache.isFresh(0, 90));
  assert(cache.get(1) == nullptr);
  const std::string longEtag(40, 'x');
  cache.store(1, weekly.c_str(), weekly.size(), longEtag.c_str(), 5000);
  const auto* slot1 = cache.get(1);
  assert(slot1 && slot1->etag[0] == '\0' && cache.isFresh(1, 4999));
  cache.invalidate(1);
  assert(cache.get(1) == nullptr && !cache.isFresh(1, 0));
  cache.store(2, agenda.c_str(), agenda.size(), "\"bad\"", 1000);
  assert(cache.get(2) == nullptr);
  cache.store(1, agenda.c_str(), ScheduleView::MaxPayload + 1, "\"big\"", 1000);
  assert(cache.get(1) == nullptr);
  cache.clear();
  assert(cache.get(0) == nullptr);
}
