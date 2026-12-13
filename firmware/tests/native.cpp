#include <cassert>
#include <string>
#include "menu_input.h"
#include "schedule_payload.h"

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
  StoredConfig loaded{};
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 2);
  storage.size = sizeof(StoredConfig);
  storage.saved.weekOffset = 1;
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 1);
  storage.saved.display.view = 0;
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 0);
  storage.saved.display.deepSleep = 2;
  assert(!readRuntimeBlob(storage, loaded));
  storage.saved.display.deepSleep = 0;
  storage.size--;
  assert(!readRuntimeBlob(storage, loaded));

  using namespace SettingsMenu;
  State menu;
  open(menu, loaded.display, 0, 1);
  volatile PressQueue presses{};
  for (unsigned ms : { 15, 20, 700, 5000 }) presses.push(ms);
  assert(presses.pop() == 20);
  onTap(menu, 21);
  assert(menu.selected == static_cast<uint8_t>(Item::Week));
  assert(presses.pop() == holdMs(true));
  assert(onHold(menu, 721) == Action::RedrawPartial);
  assert(menu.weekOffset == 1 && menu.draft.view == 1);
  assert(presses.pop() == SetupMs);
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
  assert(!boundedDepth("[[[[[[[]]]]]]]", 14));
}
