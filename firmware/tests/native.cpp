#include <cassert>
#include <initializer_list>
#include <string>
#include "menu_input.h"
#include "schedule_payload.h"
#include "frame_cache.h"
#include "error_info.h"

struct Storage {
  StoredConfig saved{};
  size_t size = LegacyConfigSize;
  uint64_t fingerprint = 0;
  bool failWrite = false;
  size_t getBytesLength(const char*) { return size; }
  size_t getBytes(const char*, void* out, size_t n) {
    memcpy(out, &saved, n);
    return n;
  }
  uint8_t getUChar(const char*, uint8_t) { return 2; }
  size_t putULong64(const char*, uint64_t value) {
    if (failWrite) return 0;
    fingerprint = value;
    return sizeof(value);
  }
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
  assert(loaded.clockFormat == 24);
  storage.size = sizeof(StoredConfig);
  storage.saved.weekOffset = 1;
  storage.saved.fullOnSwitch = 1;
  assert(readRuntimeBlob(storage, loaded) && loaded.weekOffset == 1 && loaded.fullOnSwitch == 1);
  assert(loaded.clockFormat == 24);
  storage.saved.clockFormat = 12;
  assert(readRuntimeBlob(storage, loaded) && loaded.clockFormat == 12);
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
  open(menu, loaded.display, 0, 0, loaded.clockFormat, 1);
  assert(menu.clockFormat == 12);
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
  onTap(menu, 725);
  assert(menu.selected == static_cast<uint8_t>(Item::ClockFormat));
  assert(onHold(menu, 725) == Action::RedrawPartial && menu.clockFormat == 24 && menu.dirty);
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
  tracker.sync(false, 2000);
  tracker.onEdge(true, 2050, presses);
  tracker.onEdge(false, 2100, presses);
  assert(!presses.empty() && presses.pop() == 50 && presses.empty());
  assert(!isTimedOut(menu, 725 + TimeoutMs - 1));
  assert(isTimedOut(menu, 725 + TimeoutMs));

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
      R"({"title":"OOP","room":"E501","active":true,"start":"06:50","end":"12:00","session":"SHFT 1-2"})"
      R"(]},{"title":"Tomorrow","empty":"Free","overflow":0,"rows":[]}]})";
  assert(parsePayload(agenda.c_str(), agenda.size(), false));
  assert(!parsePayload(agenda.c_str(), agenda.size() - 1, false));
  const std::string upcoming = R"({"title":"Lab","room":"B202","active":false,"start":"09:30","end":"12:00","session":"SHFT 2"})";
  const std::string day = R"({"title":"Mon","empty":"Free","overflow":0,"rows":[)" + upcoming + "]}";
  const auto agendaStart = base + R"("view":"agenda","groups":[)";
  const auto fourDays = agendaStart + day + "," + day + "," + day + "," + day + "]}";
  assert(parsePayload(fourDays.c_str(), fourDays.size(), false));
  const auto fiveDays = agendaStart + day + "," + day + "," + day + "," + day + "," + day + "]}";
  assert(parsePayload(fiveDays.c_str(), fiveDays.size(), false));
  const auto nextMarkedDay = R"({"title":"Mon","empty":"Free","next":true,"overflow":0,"rows":[)" + upcoming + "]}";
  const auto nextMarkedAgenda = agendaStart + nextMarkedDay + "]}";
  assert(parsePayload(nextMarkedAgenda.c_str(), nextMarkedAgenda.size(), false));
  auto badNextType = nextMarkedAgenda;
  badNextType.replace(badNextType.find(R"("next":true)"), 11, R"("next":1)");
  assert(!parsePayload(badNextType.c_str(), badNextType.size(), false));

  auto makeDay = [&](const char* title, int rows) {
    std::string out = std::string(R"({"title":")") + title + R"(","empty":"Free","overflow":0,"rows":[)";
    for (int i = 0; i < rows; ++i) {
      if (i > 0) out += ",";
      out += upcoming;
    }
    return out + "]}";
  };
  auto makeAgenda = [&](std::initializer_list<int> counts) {
    std::string out = agendaStart;
    int idx = 0;
    for (int n : counts) {
      if (idx++ > 0) out += ",";
      out += makeDay("Mon", n);
    }
    return out + "]}";
  };
  const auto a55 = makeAgenda({1, 1, 1, 1, 1});
  assert(parsePayload(a55.c_str(), a55.size(), false));
  const auto a46 = makeAgenda({2, 2, 1, 1});
  assert(parsePayload(a46.c_str(), a46.size(), false));
  const auto a27 = makeAgenda({3, 4});
  assert(parsePayload(a27.c_str(), a27.size(), false));
  const auto a26 = makeAgenda({2, 4});
  assert(parsePayload(a26.c_str(), a26.size(), false));
  const auto a15 = makeAgenda({5});
  assert(parsePayload(a15.c_str(), a15.size(), false));
  const auto a241 = makeAgenda({4, 0});
  assert(parsePayload(a241.c_str(), a241.size(), false));

  const auto r66 = makeAgenda({1, 1, 1, 1, 1, 1});
  assert(!parsePayload(r66.c_str(), r66.size(), false));
  const auto r56 = makeAgenda({2, 1, 1, 1, 1});
  assert(!parsePayload(r56.c_str(), r56.size(), false));
  const auto r37 = makeAgenda({3, 2, 2});
  assert(!parsePayload(r37.c_str(), r37.size(), false));
  const auto r18 = makeAgenda({8});
  assert(!parsePayload(r18.c_str(), r18.size(), false));

  const auto l15 = computeAgendaLayout(1, 5);
  assert(l15.fits && !l15.compact && !l15.inlineEmpty && l15.rowH == 33 && l15.groupGap == 0);
  const auto l17 = computeAgendaLayout(1, 7);
  assert(l17.fits && l17.compact && !l17.inlineEmpty && l17.rowH == 23 && l17.groupGap == 0);
  const auto l22 = computeAgendaLayout(2, 2);
  assert(l22.fits && !l22.compact && !l22.inlineEmpty && l22.rowH == 36 && l22.groupGap == 16);
  const auto l241 = computeAgendaLayout(2, 4, 1);
  assert(l241.fits && !l241.compact && l241.inlineEmpty && l241.rowH == 36 && l241.groupGap == 9);
  const auto l26 = computeAgendaLayout(2, 6);
  assert(l26.fits && l26.compact && !l26.inlineEmpty && l26.rowH == 25 && l26.groupGap == 8);
  const auto l36 = computeAgendaLayout(3, 6);
  assert(l36.fits && l36.compact && !l36.inlineEmpty && l36.rowH == 23 && l36.groupGap == 4);
  const auto l44 = computeAgendaLayout(4, 4);
  assert(l44.fits && !l44.compact && !l44.inlineEmpty && l44.rowH == 30 && l44.groupGap == 4);
  const auto l46 = computeAgendaLayout(4, 6);
  assert(l46.fits && l46.compact && !l46.inlineEmpty && l46.rowH == 20 && l46.groupGap == 5);
  const auto l55 = computeAgendaLayout(5, 5);
  assert(l55.fits && l55.compact && !l55.inlineEmpty && l55.rowH == 22 && l55.groupGap == 4);
  const auto l56 = computeAgendaLayout(5, 6);
  assert(!l56.fits);
  const auto l202 = computeAgendaLayout(2, 0, 2);
  assert(l202.fits && !l202.compact && !l202.inlineEmpty && l202.rowH == 36 && l202.groupGap == 14);
  const auto spacious = computeRoomyAgendaLayout(2, 4);
  assert(spacious.fits && !spacious.compact && spacious.rowH == 33);
  assert(spacious.rowGap == 5 && spacious.groupGap == 11);
  assert(computeRoomyAgendaLayout(1, 1).rowH == 44);
  assert(!computeRoomyAgendaLayout(1, 7).fits && l17.fits);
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

  PanelFrameState<4> beforeReset{};
  assert(beforeReset.saveFingerprint(storage, fingerprint(src, sizeof(src))));
  PanelFrameState<4> afterReset{};
  afterReset.savedFingerprint = storage.fingerprint;
  prepareFrame(dst1, src, sizeof(src), false, false);
  assert(afterReset.decide(dst1, true) == RefreshMode::Skip);
  afterReset.commit(dst1, RefreshMode::Full);
  prepareFrame(dst1, src, sizeof(src), true, false);
  assert(afterReset.decide(dst1, true) == RefreshMode::Partial);
  afterReset.invalidate();
  prepareFrame(dst1, src, sizeof(src), true, false);
  assert(afterReset.decide(dst1, true) == RefreshMode::Full);
  prepareFrame(dst1, src, sizeof(src), false, true);
  assert(afterReset.decide(dst1, true) == RefreshMode::Full);
  storage.failWrite = true;
  assert(!afterReset.saveFingerprint(storage, 0) && afterReset.savedFingerprint == storage.fingerprint);
  storage.failWrite = false;
  assert(afterReset.saveFingerprint(storage, 0) && storage.fingerprint == 0);
  assert(afterReset.decide(src, true) == RefreshMode::Full);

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
  assert(ViewCache::key(0, 0) == 0 && ViewCache::key(1, 0) == 1);
  assert(ViewCache::key(1, 1) == ViewCache::NextWeek);
  assert(ViewCache::key(0, 1) == ViewCache::Count && ViewCache::key(1, 2) == ViewCache::Count);
  cache.store(ViewCache::NextWeek, weekly.c_str(), weekly.size(), "\"next\"", 1000);
  assert(cache.isFresh(ViewCache::NextWeek, 999) && cache.get(1) == nullptr);
  cache.store(1, agenda.c_str(), ScheduleView::MaxPayload + 1, "\"big\"", 1000);
  assert(cache.get(1) == nullptr);
  cache.clear();
  assert(cache.get(ViewCache::NextWeek) == nullptr);
  assert(cache.get(0) == nullptr);

  using namespace ErrorInfo;
  char clean[32]{};
  sanitizeAscii(clean, sizeof(clean), "  hello\r\n\tworld  \xC3\xA9!  ");
  assert(strcmp(clean, "hello world !") == 0);
  char trunc[7]{};
  sanitizeAscii(trunc, sizeof(trunc), "hello world");
  assert(strcmp(trunc, "hello") == 0);
  char truncFit[8]{};
  sanitizeAscii(truncFit, sizeof(truncFit), "hello world");
  assert(strcmp(truncFit, "hello w") == 0);
  sanitizeAscii(clean, sizeof(clean), nullptr);
  assert(clean[0] == '\0');
  sanitizeAscii(clean, sizeof(clean), "   \r\n\t  ");
  assert(clean[0] == '\0');
  sanitizeAscii(nullptr, 10, "x");
  sanitizeAscii(clean, 0, "x");

  assert(clampRetrySec(45, 300, 15, 28800) == 45);
  assert(clampRetrySec(0, 300, 15, 28800) == 300);
  assert(clampRetrySec(-5, 300, 15, 28800) == 300);
  assert(clampRetrySec(5, 300, 15, 28800) == 15);
  assert(clampRetrySec(99999, 300, 15, 28800) == 28800);

  auto m = classify(Kind::WifiOffline, 0, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "WIFI OFFLINE") == 0 &&
         strcmp(m.detail, "Press RST to retry. Hold BOOT 5s for Wi-Fi setup.") == 0 && m.retrySec == 300);

  m = classify(Kind::TlsRequired, 0, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "HTTPS REQUIRED") == 0 && m.retrySec == 300);

  m = classify(Kind::ClockSyncFailed, 0, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "TIME SYNC FAILED") == 0 && m.retrySec == 300);

  m = classify(Kind::BadUrl, 0, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "INVALID SERVER URL") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpTransport, -11, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "SERVER TIMEOUT") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpTransport, -1, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "SERVER UNREACHABLE") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpTransport, -5, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "CONNECTION ERROR") == 0 && strcmp(m.detail, "HTTP error -5") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpStatus, 401, "AUTH_FAILED", "Unauthorized", 0, 300, 15, 28800);
  assert(strcmp(m.title, "AUTH FAILED") == 0 && strcmp(m.detail, "Check Device Token in settings") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpStatus, 403, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "AUTH FAILED") == 0);

  m = classify(Kind::HttpStatus, 503, "PORTAL_BLOCKED", "  CAPTCHA\nrequired  ", 300, 300, 15, 28800);
  assert(strcmp(m.title, "PORTAL BLOCKED") == 0 && strcmp(m.detail, "CAPTCHA required") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpStatus, 503, "SYNC_FAILED", "", 120, 300, 15, 28800);
  assert(strcmp(m.title, "PORTAL SYNC FAILED") == 0 && strcmp(m.detail, "Check server sync logs") == 0 && m.retrySec == 120);

  m = classify(Kind::HttpStatus, 503, "AWAITING_SYNC", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "WAITING FOR SYNC") == 0 && m.retrySec == 30);

  m = classify(Kind::HttpStatus, 503, "STORE_CORRUPT", "Bad JSON", 0, 300, 15, 28800);
  assert(strcmp(m.title, "CORRUPT SCHEDULE") == 0 && strcmp(m.detail, "Bad JSON") == 0 && m.retrySec == 300);

  m = classify(Kind::HttpStatus, 503, "RENDER_BUSY", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "SERVER BUSY") == 0 && strcmp(m.detail, "Retry shortly") == 0 && m.retrySec == 15);

  m = classify(Kind::HttpStatus, 404, "NOT_FOUND", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "BAD REQUEST") == 0 && strcmp(m.detail, "Check firmware/server route") == 0);

  m = classify(Kind::HttpStatus, 500, "INTERNAL_ERROR", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "SERVER ERROR") == 0 && strcmp(m.detail, "HTTP status 500") == 0);

  m = classify(Kind::HttpStatus, 418, "TEAPOT", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "HTTP ERROR") == 0 && strcmp(m.detail, "HTTP status 418") == 0);

  m = classify(Kind::DownloadFailed, 200, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "DOWNLOAD FAILED") == 0 && m.retrySec == 300);

  m = classify(Kind::InvalidSchedule, 200, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "INVALID SCHEDULE") == 0 && m.retrySec == 300);

  m = classify(Kind::CacheMismatch, 304, "", "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "CACHE OUT OF SYNC") == 0 && m.retrySec == 30);

  const auto sig1 = signature(m);
  const auto sig2 = signature(m);
  const auto wifiMsg = classify(Kind::WifiOffline, 0, "", "", 0, 300, 15, 28800);
  assert(sig1 != 0 && sig1 == sig2 && sig1 != signature(wifiMsg));
  Message diffDetail = m;
  diffDetail.detail[0] = 'X';
  assert(signature(diffDetail) != sig1);
}
