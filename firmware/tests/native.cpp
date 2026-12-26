#include <cassert>
#include <cstring>
#include <initializer_list>
#include <string>
#include "menu_input.h"
#include "schedule_payload.h"
#include "frame_cache.h"
#include "error_info.h"
#include "tdtu_dates.h"
#include "tdtu_parser.h"
#include "schedule_store.h"
#include "schedule_builder.h"
#include "tdtu_sync.h"

struct Storage {
  StoredConfig saved{};
  size_t size = sizeof(StoredConfig);
  uint64_t fingerprint = 0;
  bool failWrite = false;
  size_t getBytesLength(const char*) { return size; }
  size_t getBytes(const char*, void* out, size_t n) {
    memcpy(out, &saved, n);
    return n;
  }
  uint8_t getUChar(const char*, uint8_t) { return 0; }
  size_t putULong64(const char*, uint64_t value) {
    if (failWrite) return 0;
    fingerprint = value;
    return sizeof(value);
  }
};

static void testConfigAndMenu() {
  assert(sleepSecondsUntil(90000, 60000, 28800) == 30);
  assert(sleepSecondsUntil(1001, 1000, 28800) == 1);
  assert(sleepSecondsUntil(1000, 1001, 28800) == 0);
  assert(sleepSecondsUntil(500, UINT32_MAX - 499, 28800) == 1);
  assert(sleepSecondsUntil(120000, 0, 60) == 60);

  Storage storage;
  storage.saved.display.view = 1;
  storage.saved.weekOffset = 2;
  storage.saved.fullOnSwitch = 1;
  storage.saved.clockFormat = 12;
  storage.saved.ignoreAbsent = 1;
  storage.saved.weeksToCollect = 4;
  storage.saved.loginFailed = 1;
  StoredConfig loaded{};
  assert(readRuntimeBlob(storage, loaded));
  assert(loaded.weekOffset == 2 && loaded.fullOnSwitch == 1 && loaded.clockFormat == 12);
  assert(loaded.ignoreAbsent == 1 && loaded.weeksToCollect == 4 && loaded.loginFailed == 1);

  storage.saved.display.view = 2; // legacy "server" view clamps to Agenda (0)
  storage.saved.weeksToCollect = 99;
  storage.saved.clockFormat = 99;
  assert(readRuntimeBlob(storage, loaded));
  assert(loaded.display.view == 0 && loaded.weekOffset == 0 && loaded.weeksToCollect == 4 && loaded.clockFormat == 24);

  storage.saved.display.deepSleep = 2;
  assert(!readRuntimeBlob(storage, loaded));
  storage.saved.display.deepSleep = 0;
  storage.size--;
  assert(!readRuntimeBlob(storage, loaded));

  using namespace SettingsMenu;
  State menu;
  open(menu, loaded.display, 0, 0, 12, 1);
  assert(menu.clockFormat == 12);
  // View cycles strictly between Agenda (0) and Weekly (1)
  assert(onHold(menu, 10) == Action::RedrawPartial && menu.draft.view == 1);
  assert(onHold(menu, 20) == Action::RedrawPartial && menu.draft.view == 0);
  onTap(menu, 21);
  assert(menu.selected == static_cast<uint8_t>(Item::Week));
  assert(onHold(menu, 721) == Action::RedrawPartial && menu.weekOffset == 1 && menu.draft.view == 1);
  onTap(menu, 722);
  assert(menu.selected == static_cast<uint8_t>(Item::Refresh));
  assert(onHold(menu, 723) == Action::RedrawPartial && menu.draft.intervalSec == 1800);
  assert(onHold(menu, 724) == Action::RedrawPartial && menu.draft.intervalSec == 3600);
  onTap(menu, 725);
  assert(menu.selected == static_cast<uint8_t>(Item::FullOnSwitch));
  assert(onHold(menu, 726) == Action::RedrawPartial && menu.fullOnSwitch == 1);
  onTap(menu, 727);
  assert(menu.selected == static_cast<uint8_t>(Item::ClockFormat));
  assert(onHold(menu, 728) == Action::RedrawPartial && menu.clockFormat == 24 && menu.dirty);

  volatile PressQueue presses{};
  for (unsigned ms : { 15u, 20u, 700u, 5000u }) presses.push(ms);
  assert(presses.pop() == 20 && presses.pop() == holdMs(true) && presses.pop() == SetupMs && presses.pop() == 0);
  volatile PressTracker tracker{};
  tracker.sync(false, 1000);
  tracker.onEdge(true, 1000, presses);
  tracker.onEdge(false, 1002, presses);
  tracker.onEdge(true, 1004, presses);
  tracker.onEdge(false, 1120, presses);
  tracker.onEdge(true, 1123, presses);
  tracker.onEdge(false, 1125, presses);
  assert(presses.pop() == 116 && presses.pop() == 0);
  assert(!isTimedOut(menu, 728 + TimeoutMs - 1) && isTimedOut(menu, 728 + TimeoutMs));
}

static void testDatesAndFolding() {
  using namespace TdtuDates;
  assert(isValidIsoDate("2026-12-19"));
  assert(isValidIsoDate("2024-02-29"));
  assert(!isValidIsoDate("2025-02-29"));
  assert(!isValidIsoDate("2025-13-01"));
  assert(offsetCalendarDateStr("2026-12-31", 1) == "2027-01-01");
  assert(mondayOfIsoStr("2026-12-20") == "2026-12-14"); // Sunday -> Monday of same week
  assert(dayOfWeekOfIso("2026-12-19") == 6); // Saturday
  assert(daysBetweenIso("2026-12-14", "2026-12-20") == 6);

  char clk[8]{};
  formatClockTime("15:25", 12, clk, sizeof(clk));
  assert(std::string(clk) == "3:25");
  formatClockTime("00:30", 12, clk, sizeof(clk));
  assert(std::string(clk) == "12:30");
  formatClockTime("06:50", 24, clk, sizeof(clk));
  assert(std::string(clk) == "06:50");

  assert(stripDiacritics("Công nghệ phần mềm") == "Cong nghe phan mem");
  assert(stripDiacritics("Đọc hiểu NFD e\xCC\x82\xCC\x81") == "Doc hieu NFD e");
  assert(asciiClean("A – B · C") == "A - B . C");

  const int o1 = termSemesterOrder("HK1/2025-2026", "", "", "");
  const int o2 = termSemesterOrder("HK2/2025-2026", "", "", "");
  const int o3 = termSemesterOrder("Học kỳ hè/2025-2026", "", "", "");
  const int o4 = termSemesterOrder("HK1/2026-2027", "", "", "");
  assert(o2 - o1 == 1 && o3 - o2 == 1 && o4 - o3 == 1);
  assert(termSemesterOrder("Summer Term", "3", "2025-2026", "") == o3);
  assert(termSemesterOrder("HK dự thính 2/2025-2026", "2", "2025-2026", "") == -1);
  assert(isAuditTermLabel("HK du thinh 1/2026-2027"));

  // Regression: extractSemesterYear slash vs dash rules
  assert(extractSemesterYear("HK 01/2025") == 25);
  assert(extractSemesterYear("HK1/2025-26") == 25);
  assert(extractSemesterYear("HK1/2025/2026") == 25);
  assert(extractSemesterYear("HK2/2025-2026") == 25);
  assert(extractSemesterYear("HK2/2025\xE2\x80\x93" "2026") == 25);
}

static void testApiParserAndStore() {
  using namespace TdtuParser;

  // Double-encoded JSON unwrap (single-encoded JSON string as ASP.NET returns)
  const std::string aspDouble = R"JSON("{\"login\":true,\"id_token\":\"Bearer tok-123\",\"username\":\"52200123\"}")JSON";
  auto loginRoot = parseJsonUnwrapped(aspDouble.c_str(), aspDouble.size());
  assert(loginRoot);
  const auto lr = parseLoginResponse(loginRoot.get(), "52200123", "SecretPass");
  assert(lr.ok && lr.token == "tok-123" && lr.mssv == "52200123");

  // Invalid login redacts password
  const std::string badLogin = R"({"login":false,"message":"Bad pass SecretPass"})";
  auto badRoot = parseJsonUnwrapped(badLogin.c_str(), badLogin.size());
  const auto badLr = parseLoginResponse(badRoot.get(), "52200123", "SecretPass");
  assert(!badLr.ok && badLr.invalidCredentials && badLr.message.find("SecretPass") == std::string::npos);

  // Student profile unwrapping (dual major)
  const std::string infoJson = R"({"sinhVien":{"MSSV":"52200123","HoLot":"NGUYEN VAN","Ten":"A","LopCN2":"22CN2"}})";
  auto infoRoot = parseJsonUnwrapped(infoJson.c_str(), infoJson.size());
  const auto prof = normalizeStudentProfile(infoRoot.get());
  assert(prof.mssv == "52200123" && prof.fullName == "NGUYEN VAN A" && prof.hasSecondMajor);

  // Date parsing & sentinel guards
  std::string iso;
  assert(!parseApiDate("0001-01-01T00:00:00", iso));
  assert(!parseApiDate("01/01/0001", iso));
  assert(!parseApiDate("/Date(-62135596800000)/", iso));
  assert(parseApiDate("2025-08-17T17:00:00Z", iso) && iso == "2025-08-18");
  assert(parseApiDate("18/08/2025", iso) && iso == "2025-08-18");
  assert(parseApiDate("18-08-2025", iso) && iso == "2025-08-18");
  assert(parseApiDate("2025/08/18", iso) && iso == "2025-08-18");
  assert(parseApiDate("/Date(1755475200000)/", iso) && iso == "2025-08-18");

  // 7-field Term + TuanHoc sorting & filtering (exact intTermId + strYear)
  const std::string termsJson = R"({
    "terms":[
      {"ID":0,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"},
      {"ID":503,"TermID":20253,"intTermID":173,"Semester":3,"Year":2025,"strYear":"2025","DisplayName":"Học kỳ hè/2025-2026"}
    ],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":22,"NgayBatDau":"2026-01-12T00:00:00","NgayKetThuc":"2026-01-18T00:00:00","HocKy":172,"NamHoc":2025},
      {"ThuTuTheoNamHoc":21,"NgayBatDau":"2026-01-05T00:00:00","NgayKetThuc":"2026-01-11T00:00:00","HocKy":172,"NamHoc":2025},
      {"ThuTuTheoNamHoc":1,"NgayBatDau":"2025-08-18T00:00:00","NgayKetThuc":"2025-08-24T00:00:00","HocKy":171,"NamHoc":2025}
    ]
  })";
  auto tRoot = parseJsonUnwrapped(termsJson.c_str(), termsJson.size());
  const auto terms = normalizeTerms(tRoot.get());
  const auto weeks = normalizeWeeksTable(tRoot.get());
  assert(terms.size() == 3 && terms[0].id == "20251" && terms[1].id == "502" && terms[1].intTermId == "172");
  assert(weeks.size() == 3 && weeks[0].order == 1 && weeks[1].order == 21 && weeks[2].order == 22);
  const auto hk2Weeks = filterWeeksForTerm(weeks, terms[1], false);
  assert(hk2Weeks.size() == 2 && hk2Weeks[0].fromIso == "2026-01-05");
  assert(filterWeeksForTerm(weeks, terms[2], false).empty());
  assert(resolveCurrentTermIndex(terms, weeks, "2026-01-07") == 1);
  const auto nextTerms = findNextRegularTermIndices(terms, 1, 2);
  assert(nextTerms.size() == 1 && nextTerms[0] == 2);

  // Timetable expansion: BeginDate + left-trimmed Tuan, Sunday BeginDate, weeksTable fallback,
  // ScheduldeType typo, standalone P makeup, BaoVang absent, KhongBaoVang not absent, embedded suffix strip
  const std::string ttJson = R"JSON({
    "lstThoiKhoaBieu":[
      {"MaMH":"503001","TenMonHoc":"Object-Oriented Programming (GV dạy bù)","TenMonHocEn":"Object-Oriented Programming","Nhom":"01","ToTH":"02","TietBatDau":1,"SoTiet":3,"Thu":4,"Tuan":"----12-4","Phong":"E501","ScheduldeType":"P","BeginDate":"2026-01-05T00:00:00"},
      {"MaMH":"503002","TenMonHoc":"Database Management Systems","TenMonHocEn":"Database Management Systems","Nhom":"02","TietBatDau":4,"SoTiet":3,"Thu":2,"Tuan":"1","Phong":"C403","ScheduldeType":"KhongBaoVang","BeginDate":"2026-01-11T00:00:00"},
      {"MaMH":"503003","TenMonHoc":"Software Engineering","TietBatDau":7,"SoTiet":2,"Thu":3,"Tuan":"1-","Phong":"F307","ScheduldeType":"Regular","BeginDate":"0001-01-01T00:00:00"},
      {"MaMH":"503004","TenMonHoc":"Cancelled Course","TietBatDau":10,"SoTiet":2,"Thu":5,"Tuan":"","Phong":"B202","ColorCode":"#dc2626","BeginDate":"2026-01-08T00:00:00"}
    ],
    "lstThoiKhoaBieuColor":[{"ScheduldeType":"BaoVang","ColorCode":"#DC2626"}]
  })JSON";
  auto ttRoot = parseJsonUnwrapped(ttJson.c_str(), ttJson.size());
  const auto expanded = expandTimetableClasses(extractTimetableItems(ttRoot.get()), extractColorLegend(ttRoot.get()), hk2Weeks, nullptr);
  assert(expanded.size() == 6);
  // 503001: BeginDate Mon 2026-01-05, Thu=4 (Wed -> +2d), left-trimmed "12-4" -> Jan 7, Jan 14, Jan 28
  assert(expanded[0].code == "503002" && expanded[0].exactDate == "2026-01-05" && !expanded[0].absent); // Sunday BeginDate -> Mon 2026-01-05
  assert(expanded[1].code == "503003" && expanded[1].exactDate == "2026-01-06"); // weeksTable[0] fallback Tue
  assert(expanded[2].code == "503001" && expanded[2].exactDate == "2026-01-07" && expanded[2].name == "Object-Oriented Programming" && !expanded[2].absent && expanded[2].note == "GV day bu");
  assert(expanded[3].code == "503004" && expanded[3].exactDate == "2026-01-08" && expanded[3].absent); // legend BaoVang

  // Dual-major dedupe prefers non-empty room
  auto dupList = expanded;
  dupList.push_back({ "Object-Oriented Programming", "", "503001", "", "Nhom 1 - To 2", "", "2026-01-07", 3, 1, 3, false });
  assert(dedupeClasses(dupList).size() == 6);

  // Exams: GK/CK/CK2, GioThi formats, dual-major dedupe, default 60m duration
  const std::string exJson = R"JSON({
    "lstLichThi":[
      {"MonHocID":"502045","TenMonHoc":"CNPM","NhomThi":"01","ToThi":"02","NgayThi":"2026-01-10T00:00:00","GioThi":"07g30","ThoiLuong":"90","Phong":"A0401","LoaiKyThi":"CK"},
      {"MonHocID":"502045","TenMonHoc":"CNPM","NhomThi":"01","ToThi":"02","NgayThi":"2026-01-10T00:00:00","GioThi":"07:30","ThoiLuong":"90","Phong":"","LoaiKyThi":"CK"},
      {"MonHocID":"501042","TenMonHoc":"PPLT","NhomThi":"01","NgayThiStr":"11/01/2026","GioThi":"Ca 1 (13.30)","ThoiLuong":"","Phong":"B202","LoaiKyThi":"GK"},
      {"MonHocID":"501099","TenMonHoc":"Bad Exam","NhomThi":"01","NgayThi":"0001-01-01T00:00:00","GioThi":"bad","LoaiKyThi":"CK"}
    ]
  })JSON";
  auto exRoot = parseJsonUnwrapped(exJson.c_str(), exJson.size());
  const auto exams = normalizeExams(extractExamItems(exRoot.get()));
  assert(exams.size() == 2);
  assert(exams[0].start == "2026-01-10T07:30:00" && exams[0].end == "2026-01-10T09:00:00" && exams[0].room == "A0401" && exams[0].examKind == "final");
  assert(exams[1].start == "2026-01-11T13:30:00" && exams[1].end == "2026-01-11T14:30:00" && exams[1].examKind == "midterm");

  // Store serialize/deserialize roundtrip (both overloads in schedule_store.h)
  ScheduleStore store{};
  store.classes = expanded;
  store.exams = exams;
  store.weeks = { { "2026-01-05", "2026-01-11", 4, true }, { "2026-01-12", "2026-01-18", 1, true } };
  store.examTerm = "HK2/2025-2026";
  store.mssv = "52200123";
  store.fullName = "NGUYEN VAN A";
  store.lastSyncEpoch = 1767574800; // 2026-01-05 08:00 +07
  store.lastSyncHm = "08:00";
  const std::string saved = serializeStore(store, "2026-01-05");
  assert(!saved.empty());
  ScheduleStore restored{};
  assert(deserializeStore(saved.c_str(), saved.size(), restored));
  assert(restored.classes.size() == store.classes.size() && restored.exams.size() == 2 && restored.weeks.size() == 2);
  assert(restored.mssv == "52200123" && restored.lastSyncHm == "08:00" && restored.examTerm == "HK2/2025-2026");

  const std::string savedAll = serializeStore(store);
  assert(!savedAll.empty());
  ScheduleStore restored2{};
  assert(deserializeStore(savedAll.c_str(), restored2));
  assert(restored2.classes.size() == store.classes.size() && restored2.exams.size() == 2 && restored2.weeks.size() == 2);
  assert(restored2.fullName == "NGUYEN VAN A" && restored2.mssv == "52200123");
  assert(!deserializeStore(nullptr, restored2));
}

static void testScheduleBuilder() {
  using namespace ScheduleBuilder;
  assert(shortenCourseName("Object-Oriented Programming") == "OOP");
  assert(shortenCourseName("Database Management Systems") == "DBMS");
  assert(shortenCourseName("Calculus 2") == "Calc 2");
  assert(withoutLabMarker("Thực hành Lập trình") == "Lập trình");
  assert(withoutLabMarker("Thực hành: Lập trình") == "Lập trình");
  assert(withoutLabMarker("Thực hành-Lập trình") == "Lập trình");
  assert(withoutLabMarker("Lập trình \xE2\x80\x93 TH") == "Lập trình");
  assert(withoutLabMarker("Lập trình \xE2\x80\x94 TH") == "Lập trình");
  assert(withoutLabMarker("Algorithms (TH)") == "Algorithms");

  TdtuParser::ScheduleStore store{};
  store.lastSyncEpoch = 1767574800;
  store.lastSyncHm = "08:00";
  store.weeks = { { "2026-01-05", "2026-01-11", 3, true } };
  store.classes = {
    { "Lập trình", "Object-Oriented Programming", "503001", "E501", "", "", "2026-01-05", 1, 1, 3, false },
    { "CSDL", "Database Management Systems", "503002", "C403", "", "", "2026-01-05", 1, 4, 6, false },
    { "Hidden", "English Placeholder", "000000", "A101", "", "", "2026-01-05", 1, 7, 9, false },
    { "Absent", "Absent Class", "503099", "B101", "", "GV bao vang", "2026-01-05", 1, 10, 12, true }
  };
  store.exams = {
    { "Final Exam", "Software Engineering", "502045", "A0401", "2026-01-06T07:30:00", "2026-01-06T09:00:00", "final" }
  };

  // Monday 2026-01-05 07:00 Vietnam time (class 503001 is active!)
  const TdtuDates::LocalTime now = TdtuDates::localTimeFromEpoch(TdtuDates::localIsoToEpoch("2026-01-05T07:00:00"));
  const FilterConfig filter{};
  const std::string agendaJson = buildViewJson(store, now, false, 0, 24, filter);
  assert(!agendaJson.empty());
  assert(ScheduleView::parsePayload(agendaJson.c_str(), agendaJson.size(), false));
  assert(agendaJson.find("000000") == std::string::npos);
  assert(agendaJson.find("Absent Class") == std::string::npos);
  assert(agendaJson.find("Object-Oriented Programming") != std::string::npos);
  assert(agendaJson.find("\"active\":true") != std::string::npos);
  assert(agendaJson.find("\"badge\":\"E\"") != std::string::npos);

  const std::string weeklyJson = buildViewJson(store, now, true, 0, 12, filter);
  assert(!weeklyJson.empty());
  assert(ScheduleView::parsePayload(weeklyJson.c_str(), weeklyJson.size(), true));
  assert(weeklyJson.find("\"OOP\"") != std::string::npos);
  assert(weeklyJson.find("\"DBMS\"") != std::string::npos);
  assert(weeklyJson.find("\"Sync 8:00\"") != std::string::npos);

  // Next week with no data shows "No week data"
  const std::string nextWeekJson = buildViewJson(store, now, true, 1, 24, filter);
  assert(ScheduleView::parsePayload(nextWeekJson.c_str(), nextWeekJson.size(), true));
  assert(nextWeekJson.find("\"No week data\"") != std::string::npos);

  // Smart wake timer wakes at end of active class (09:20 -> 140m = 8400s capped to dayRefreshSec 1800s)
  assert(computeNextWakeSec(store, now, filter) == 1800);
  // Wakes right at next class start (09:25 -> 09:30 = 300s)
  const auto beforeNext = TdtuDates::localTimeFromEpoch(TdtuDates::localIsoToEpoch("2026-01-05T09:25:00"));
  assert(computeNextWakeSec(store, beforeNext, filter) == 300);
  // Night quiet window still wakes for an exam at 07:30? At 05:00 -> 60m+60s = 3660s (before exam)
  const auto night = TdtuDates::localTimeFromEpoch(TdtuDates::localIsoToEpoch("2026-01-06T05:00:00"));
  assert(computeNextWakeSec(store, night, filter) == 3660);

  // Night-window exam wakeup: exam at 05:30 while current time is 01:00 (inside 23:00-06:00 night window).
  // nightSec would be 5h01m = 18060s; exam start delay is 4h30m = 16200s (< 06:00).
  TdtuParser::ScheduleStore earlyExamStore{};
  earlyExamStore.exams = {
    { "Sớm", "Early Exam", "502099", "A101", "2026-01-06T05:30:00", "2026-01-06T07:00:00", "final" }
  };
  const auto at0100 = TdtuDates::localTimeFromEpoch(TdtuDates::localIsoToEpoch("2026-01-06T01:00:00"));
  const uint32_t earlyWake = computeNextWakeSec(earlyExamStore, at0100, filter);
  assert(earlyWake == 16200 && earlyWake < 18000);

  // Live Mobile API: engName == "" with Vietnamese name -> diacritic-folded Vietnamese title, NOT course code.
  // Course code fallback only when both engName and name are empty/whitespace; whitespace/NBSP-only fields still validate.
  TdtuParser::ScheduleStore liveStore{};
  liveStore.lastSyncEpoch = 1767574800;
  liveStore.lastSyncHm = "08:00";
  liveStore.weeks = { { "2026-01-05", "2026-01-11", 3, true } };
  liveStore.classes = {
    { "Công nghệ phần mềm", "", "502045", "A0401", "", "", "2026-01-05", 1, 1, 3, false },
    { " \xC2\xA0 ", "   ", "502046", "\xC2\xA0  ", "", "", "2026-01-05", 1, 4, 6, false },
    { "\xC2\xA0  ", "\xC2\xA0", "\xC2\xA0 ", "  \xC2\xA0", "", "", "2026-01-05", 1, 7, 9, false }
  };
  liveStore.exams = {
    { "\xC2\xA0 ", "  ", "\xC2\xA0", " \xC2\xA0 ", "2026-01-06T07:30:00", "2026-01-06T09:00:00", "final" }
  };
  const std::string liveAgenda = buildViewJson(liveStore, now, false, 0, 24, filter);
  assert(!liveAgenda.empty());
  assert(ScheduleView::parsePayload(liveAgenda.c_str(), liveAgenda.size(), false));
  assert(liveAgenda.find("\"title\":\"Cong nghe phan mem\"") != std::string::npos);
  assert(liveAgenda.find("502045") == std::string::npos);
  assert(liveAgenda.find("\"title\":\"502046\"") != std::string::npos);
  assert(liveAgenda.find("\"title\":\"Class\"") != std::string::npos);
  assert(liveAgenda.find("\"title\":\"Exam\"") != std::string::npos);
  assert(liveAgenda.find("\"room\":\"-\"") != std::string::npos);

  const std::string liveWeekly = buildViewJson(liveStore, now, true, 0, 24, filter);
  assert(!liveWeekly.empty());
  assert(ScheduleView::parsePayload(liveWeekly.c_str(), liveWeekly.size(), true));
  assert(liveWeekly.find("\"title\":\"CNPM\"") != std::string::npos);
  assert(liveWeekly.find("\"title\":\"502046\",\"room\":\"-\",\"active\":false,\"code\":true") != std::string::npos);
  assert(liveWeekly.find("502045") == std::string::npos);
}

static void testSyncOrchestration() {
  using namespace TdtuApi;
  using namespace TdtuParser;

  const int64_t nowUtc = TdtuDates::localIsoToEpoch("2026-01-06T08:00:00");
  const std::string termsBody = R"({
    "terms":[
      {"ID":501,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":21,"NgayBatDau":"2026-01-05T00:00:00","NgayKetThuc":"2026-01-11T00:00:00","HocKy":171,"NamHoc":2025},
      {"ThuTuTheoNamHoc":22,"NgayBatDau":"2026-01-12T00:00:00","NgayKetThuc":"2026-01-18T00:00:00","HocKy":172,"NamHoc":2025}
    ]
  })";
  const std::string ttHk1Cn1 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503001","TenMonHoc":"Công nghệ phần mềm","Nhom":"01","TietBatDau":1,"SoTiet":3,"Thu":3,"Tuan":"1","Phong":"E501","BeginDate":"2026-01-05T00:00:00"}
    ]
  })";
  const std::string ttHk1Cn2 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503001","TenMonHoc":"Công nghệ phần mềm","Nhom":"01","TietBatDau":1,"SoTiet":3,"Thu":3,"Tuan":"1","Phong":"","BeginDate":"2026-01-05T00:00:00"},
      {"MaMH":"504002","TenMonHoc":"Kinh tế học","Nhom":"01","TietBatDau":4,"SoTiet":3,"Thu":4,"Tuan":"1","Phong":"B201","BeginDate":"2026-01-05T00:00:00"}
    ]
  })";
  const std::string ttHk2Cn1 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"509001","TenMonHoc":"Mạng máy tính","Nhom":"02","TietBatDau":7,"SoTiet":3,"Thu":2,"Tuan":"1","Phong":"C302","BeginDate":"2026-01-12T00:00:00"}
    ]
  })";
  const std::string emptyTt = R"({"lstThoiKhoaBieu":[]})";
  const std::string examTermsBody = R"({
    "terms":[
      {"ID":501,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ]
  })";
  const std::string examHk1 = R"({
    "lstLichThi":[
      {"MonHocID":"502045","TenMonHoc":"CNPM","NhomThi":"01","NgayThi":"2026-01-10T00:00:00","GioThi":"07:30","ThoiLuong":"90","Phong":"A0401","LoaiKyThi":"CK"}
    ]
  })";

  // 0) wipeString + logoutWithTransport
  {
    std::string secret = "MySecretPass";
    wipeString(secret);
    assert(secret.empty());

    int logoutCalls = 0;
    std::string seenPath, seenAuth;
    PostFn post = [&](const char* path, const char*, const std::string&, const char* bearer) {
      ++logoutCalls;
      seenPath = path ? path : "";
      seenAuth = bearer ? bearer : "";
      return RawResponse{ 200, "{}", "", false };
    };
    assert(!logoutWithTransport(post, "", "dev-1"));
    assert(logoutCalls == 0);
    assert(logoutWithTransport(post, "Bearer tok-xyz", "dev-1"));
    assert(logoutCalls == 1 && seenPath == "Login/Logout" && seenAuth == "tok-xyz");
  }

  // 1) Happy path: fresh login + GetInfo + cn=1/cn=2 merge + multi-semester continuation + exams
  {
    int loginCalls = 0, infoCalls = 0;
    PostFn post = [&](const char* path, const char*, const std::string& body, const char* bearer) -> RawResponse {
      const std::string p(path);
      if (p == "login/checklogin") {
        ++loginCalls;
        return { 200, R"({"login":true,"id_token":"tok-fresh","username":"52200123"})", "", false };
      }
      if (p == "StudentInfo/GetInfo") {
        ++infoCalls;
        assert(std::string(bearer) == "tok-fresh");
        return { 200, R"({"sinhVien":{"MSSV":"52200123","HoLot":"NGUYEN VAN","Ten":"A","LopCN2":"22CN2"}})", "", false };
      }
      if (p == "ThoiKhoaBieu/GetListTerm") {
        assert(std::string(bearer) == "tok-fresh");
        return { 200, termsBody, "", false };
      }
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        if (body.find("termID=171") != std::string::npos) {
          return { 200, body.find("cn=2") != std::string::npos ? ttHk1Cn2 : ttHk1Cn1, "", false };
        }
        if (body.find("termID=172") != std::string::npos) {
          return { 200, body.find("cn=2") != std::string::npos ? emptyTt : ttHk2Cn1, "", false };
        }
        return { 200, emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
      if (p == "LichThi/GetLichThi") return { 200, examHk1, "", false };
      return { 404, "", "unexpected", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 2, nowUtc, ScheduleStore{});
    assert(res.ok && !res.authFailed && !res.partialWarning);
    assert(loginCalls == 1 && infoCalls == 1);
    assert(res.token == "tok-fresh" && res.mssv == "52200123" && res.fullName == "NGUYEN VAN A");
    // Multi-semester continuation collected week 21 (HK1) + week 22 (HK2)
    assert(res.store.weeks.size() == 2);
    assert(res.store.weeks[0].from == "2026-01-05" && res.store.weeks[1].from == "2026-01-12");
    // Dual-major merge deduped 503001 keeping room E501, added 504002 (cn=2), plus 509001 (HK2)
    assert(res.store.classes.size() == 3);
    assert(res.store.classes[0].code == "503001" && res.store.classes[0].room == "E501");
    assert(res.store.classes[1].code == "504002" && res.store.classes[2].code == "509001");
    assert(res.store.exams.size() == 1 && res.store.exams[0].code == "502045");
  }

  // 2) 401 single-relogin recovery
  {
    int loginCalls = 0, termCalls = 0;
    PostFn post = [&](const char* path, const char*, const std::string& body, const char* bearer) -> RawResponse {
      const std::string p(path);
      if (p == "login/checklogin") {
        ++loginCalls;
        return { 200, R"({"login":true,"id_token":"tok-renewed","username":"52200123"})", "", false };
      }
      if (p == "StudentInfo/GetInfo") return { 200, R"({"sinhVien":{"MSSV":"52200123","HoTen":"TRAN B"}})", "", false };
      if (p == "ThoiKhoaBieu/GetListTerm") {
        ++termCalls;
        if (std::string(bearer) == "tok-expired") return { 401, "", "", false };
        assert(std::string(bearer) == "tok-renewed");
        return { 200, termsBody, "", false };
      }
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        return { 200, body.find("cn=1") != std::string::npos ? ttHk1Cn1 : emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
      if (p == "LichThi/GetLichThi") return { 200, examHk1, "", false };
      return { 404, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-expired" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, ScheduleStore{});
    assert(res.ok && !res.authFailed && loginCalls == 1 && termCalls == 2);
    assert(res.token == "tok-renewed" && res.fullName == "TRAN B");
  }

  // 3) Persistent 401 after relogin -> token cleared, AuthFailed, httpCode == 401
  {
    int loginCalls = 0, termCalls = 0;
    PostFn post = [&](const char* path, const char*, const std::string&, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "login/checklogin") {
        ++loginCalls;
        return { 200, R"({"login":true,"id_token":"tok-rejected","username":"52200123"})", "", false };
      }
      if (p == "StudentInfo/GetInfo") return { 200, "{}", "", false };
      if (p == "ThoiKhoaBieu/GetListTerm") {
        ++termCalls;
        return { 401, "", "", false };
      }
      return { 500, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-old" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, ScheduleStore{});
    assert(!res.ok && loginCalls == 1 && termCalls == 2);
    assert(res.token.empty());
    assert(res.errKind == ErrorInfo::Kind::AuthFailed && res.httpCode == 401);
    assert(res.errDetail == "Session rejected after re-login");
  }

  // 3b) Persistent 401 during exam fetch is never silently swallowed
  {
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "login/checklogin") return { 200, R"({"login":true,"id_token":"tok-new","username":"52200123"})", "", false };
      if (p == "StudentInfo/GetInfo") return { 200, "{}", "", false };
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") return { 200, body.find("cn=1") != std::string::npos ? ttHk1Cn1 : emptyTt, "", false };
      if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
      if (p == "LichThi/GetLichThi") return { 401, "", "", false };
      return { 404, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-valid" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, ScheduleStore{});
    assert(!res.ok && res.token.empty());
    assert(res.errKind == ErrorInfo::Kind::AuthFailed && res.httpCode == 401);
  }

  // 4) login: false / bad credentials trips authFailed fuse and redacts secret
  {
    PostFn post = [&](const char* path, const char*, const std::string&, const char*) -> RawResponse {
      assert(std::string(path) == "login/checklogin");
      return { 200, R"({"login":false,"message":"Bad password SecretPass"})", "", false };
    };
    const SyncCredentials creds{ "52200123", "SecretPass", "dev-1", "" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, ScheduleStore{});
    assert(!res.ok && res.authFailed && res.token.empty());
    assert(res.errKind == ErrorInfo::Kind::AuthFailed);
    assert(res.errDetail.find("SecretPass") == std::string::npos);
  }

  // 5) cn=2 non-auth failure tolerance (cn=1 succeeds, cn=2 returns 500)
  {
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        if (body.find("cn=2") != std::string::npos) return { 500, "", "server error", false };
        return { 200, ttHk1Cn1, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
      if (p == "LichThi/GetLichThi") return { 200, examHk1, "", false };
      return { 404, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-ok" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, ScheduleStore{});
    assert(res.ok && !res.authFailed && res.store.classes.size() == 1);
    assert(res.store.classes[0].code == "503001");
  }

  // 6) Exam term fallback: primary term (HK2) has only past exams, falls back to HK1 upcoming exam
  {
    const int64_t hk2NowUtc = TdtuDates::localIsoToEpoch("2026-01-13T08:00:00");
    const std::string pastExamHk2 = R"({
      "lstLichThi":[
        {"MonHocID":"501001","TenMonHoc":"Old Exam","NhomThi":"01","NgayThi":"2026-01-01T00:00:00","GioThi":"07:30","ThoiLuong":"60","Phong":"A101","LoaiKyThi":"GK"}
      ]
    })";
    const std::string upcomingExamHk1 = R"({
      "lstLichThi":[
        {"MonHocID":"502099","TenMonHoc":"Upcoming Fallback","NhomThi":"01","NgayThi":"2026-01-20T09:00:00","GioThi":"09:00","ThoiLuong":"90","Phong":"D404","LoaiKyThi":"CK"}
      ]
    })";
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        return { 200, body.find("cn=1") != std::string::npos ? ttHk2Cn1 : emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
      if (p == "LichThi/GetLichThi") {
        if (body.find("termID=502") != std::string::npos) return { 200, pastExamHk2, "", false };
        if (body.find("termID=501") != std::string::npos) return { 200, upcomingExamHk1, "", false };
      }
      return { 404, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-ok" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, hk2NowUtc, ScheduleStore{});
    assert(res.ok && !res.partialWarning);
    assert(res.store.examTerm == "HK1/2025-2026");
    assert(res.store.exams.size() == 1 && res.store.exams[0].code == "502099");
  }

  // 7) Transient exam failure preserves previous exams and sets partialWarning
  {
    ScheduleStore prev{};
    prev.examTerm = "HK1/2025-2026";
    prev.exams = {
      { "Cached Exam", "Cached Exam", "505555", "F101", "2026-01-15T07:30:00", "2026-01-15T09:00:00", "final" }
    };
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        return { 200, body.find("cn=1") != std::string::npos ? ttHk1Cn1 : emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 503, "", "service unavailable", false };
      return { 404, "", "", false };
    };
    const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-ok" };
    const SyncResult res = syncScheduleWithTransport(post, creds, 1, nowUtc, prev);
    assert(res.ok && res.partialWarning && !res.authFailed);
    assert(res.store.examTerm == "HK1/2025-2026");
    assert(res.store.exams.size() == 1 && res.store.exams[0].code == "505555");
  }
}

static void testFrameCacheAndErrors() {
  using namespace FrameCache;
  Storage storage;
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

  const uint8_t oddSrc[5] = { 0x12, 0x34, 0x5A, 0x80, 0xF1 };
  for (bool invert : { false, true }) {
    for (bool flip180 : { false, true }) {
      uint8_t expectedEven[4]{}, actualEven[4]{};
      prepareFrame(expectedEven, src, sizeof(src), invert, flip180);
      memcpy(actualEven, src, sizeof(src));
      prepareFrameInPlace(actualEven, sizeof(actualEven), invert, flip180);
      assert(memcmp(actualEven, expectedEven, sizeof(src)) == 0);

      uint8_t expectedOdd[5]{}, actualOdd[5]{};
      prepareFrame(expectedOdd, oddSrc, sizeof(oddSrc), invert, flip180);
      memcpy(actualOdd, oddSrc, sizeof(oddSrc));
      prepareFrameInPlace(actualOdd, sizeof(actualOdd), invert, flip180);
      assert(memcmp(actualOdd, expectedOdd, sizeof(oddSrc)) == 0);
    }
  }
  uint8_t rtEven[4]{}, rtOdd[5]{};
  memcpy(rtEven, src, sizeof(src));
  prepareFrameInPlace(rtEven, sizeof(rtEven), true, true);
  prepareFrameInPlace(rtEven, sizeof(rtEven), true, true);
  assert(memcmp(rtEven, src, sizeof(src)) == 0);
  memcpy(rtOdd, oddSrc, sizeof(oddSrc));
  prepareFrameInPlace(rtOdd, sizeof(rtOdd), true, true);
  prepareFrameInPlace(rtOdd, sizeof(rtOdd), true, true);
  assert(memcmp(rtOdd, oddSrc, sizeof(oddSrc)) == 0);

  PanelFrameState<16> panel{};
  uint8_t fA[16]{}, fB[16]{};
  fB[0] = 1;
  assert(panel.decide(fA, true) == RefreshMode::Full);
  panel.commit(fA, RefreshMode::Full);
  assert(panel.decide(fA, true) == RefreshMode::Skip);
  for (int i = 0; i < PanelFrameState<16>::MaxPartialStreak; ++i) {
    uint8_t* next = (i % 2 == 0) ? fB : fA;
    assert(panel.decide(next, true) == RefreshMode::Partial);
    panel.commit(next, RefreshMode::Partial);
  }
  uint8_t* ninth = (PanelFrameState<16>::MaxPartialStreak % 2 == 0) ? fB : fA;
  assert(panel.decide(ninth, true) == RefreshMode::Full);

  PanelFrameState<4> beforeReset{};
  assert(beforeReset.saveFingerprint(storage, fingerprint(src, sizeof(src))));
  PanelFrameState<4> afterReset{};
  afterReset.savedFingerprint = storage.fingerprint;
  assert(afterReset.decide(src, true) == RefreshMode::Skip);
  storage.failWrite = true;
  assert(!afterReset.saveFingerprint(storage, 0));

  using namespace ErrorInfo;
  char clean[32]{};
  sanitizeAscii(clean, sizeof(clean), "  hello\r\n\tworld  \xC3\xA9!  ");
  assert(strcmp(clean, "hello world !") == 0);
  auto m = classify(Kind::NoCredentials, 0, "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "SETUP REQUIRED") == 0);
  m = classify(Kind::AuthFailed, 401, "Bad password", 0, 300, 15, 28800);
  assert(strcmp(m.title, "LOGIN FAILED") == 0 && m.retrySec == 28800);
  m = classify(Kind::HttpTransport, -11, "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "API TIMEOUT") == 0);
  m = classify(Kind::ApiTooLarge, 200, "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "RESPONSE TOO LARGE") == 0);
  m = classify(Kind::InvalidSchedule, 200, "", 0, 300, 15, 28800);
  assert(strcmp(m.title, "INVALID SCHEDULE") == 0);
  assert(signature(m) != 0 && signature(m) == signature(m));
}

static void testPayloadValidation() {
  using namespace ScheduleView;
  const std::string base = R"({"version":1,"selectedDay":0,"title":"Dec","count":"1 Class","sync":"Sync 12:00","days":["M","T","W","T","F","S","S"],"next":null,)";
  const std::string row = R"({"title":"OOP","room":"E501","active":true,"code":false,"overflow":0})";
  const std::string empty = ",[null,null,null,null,null]";
  const auto weekly = base + R"("view":"weekly","columns":[[)" + row + ",null,null,null,null]" +
      empty + empty + empty + empty + empty + empty + "]}";
  assert(parsePayload(weekly.c_str(), weekly.size(), true));
  assert(!parsePayload(weekly.c_str(), weekly.size(), false));
  assert(!boundedDepth("[[[[[[[]]]]]]]", 14));
  const auto l15 = computeAgendaLayout(1, 5);
  assert(l15.fits && !l15.compact && l15.rowH == 33);
  const auto spacious = computeRoomyAgendaLayout(2, 4);
  assert(spacious.fits && spacious.rowH == 33 && spacious.groupGap == 11);
}

static void testExtractSemesterYearTwoDigitDash() {
  using namespace TdtuDates;
  assert(extractSemesterYear("HK1 25-26") == 25);
  assert(extractSemesterYear("25-2026") == 25);
  assert(extractSemesterYear("HK 01/2025") == 25);
  assert(extractSemesterYear("HK1 25\xE2\x80\x93" "26") == 25);
  assert(extractSemesterYear("HK1/2025-26") == 25);
  assert(extractSemesterYear("HK1/2025/2026") == 25);
}

static void testTuanPreservesLeadingSpacesWithSentinelBeginDate() {
  using namespace TdtuParser;
  const std::vector<WeekEntry> weeks = {
    { 1, "2026-01-05", "2026-01-11", "172", "2025" },
    { 2, "2026-01-12", "2026-01-18", "172", "2025" },
    { 3, "2026-01-19", "2026-01-25", "172", "2025" }
  };
  const std::string ttJson = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503010","TenMonHoc":"Leading Spaces Sentinel","TietBatDau":1,"SoTiet":3,"Thu":2,"Tuan":"  1","Phong":"A101","BeginDate":"0001-01-01T00:00:00"},
      {"MaMH":"503011","TenMonHoc":"Leading Space Dash Missing","TietBatDau":4,"SoTiet":3,"Thu":3,"Tuan":" -1","Phong":"A102"}
    ]
  })";
  auto root = parseJsonUnwrapped(ttJson.c_str(), ttJson.size());
  assert(root);
  const auto expanded = expandTimetableClasses(extractTimetableItems(root.get()), nullptr, weeks, nullptr);
  assert(expanded.size() == 2);
  // Both must land in weeks[2] (2026-01-19 week), NOT shifted to weeks[0] (2026-01-05).
  assert(expanded[0].code == "503010" && expanded[0].exactDate == "2026-01-19");
  assert(expanded[1].code == "503011" && expanded[1].exactDate == "2026-01-20");
}

static void testParserEdgeCasesParity() {
  using namespace TdtuParser;
  // Dot-prefixed exam timestamp skips date prefix "15.10.25" and parses "07:30".
  std::string start, end;
  assert(parseExamStartEnd("2025-10-15", "15.10.25 07:30", "90", start, end));
  assert(start == "2025-10-15T07:30:00" && end == "2025-10-15T09:00:00");
  assert(parseExamStartEnd("2025-10-15", "15.10.2025 07.30", "60", start, end));
  assert(start == "2025-10-15T07:30:00" && end == "2025-10-15T08:30:00");

  // Seconds-less ISO TZ converts to Vietnam +07 date.
  std::string iso;
  assert(parseApiDate("2025-08-17T17:00Z", iso) && iso == "2025-08-18");
  assert(parseApiDate("2025-08-17T17:00+00:00", iso) && iso == "2025-08-18");

  // filterWeeksForTerm Tier 2: 5-digit termId="20251", multi-zero "002", and Roman "HK II".
  const std::vector<WeekEntry> weeks = {
    { 1, "2025-08-18", "2025-08-24", "20251", "2025-2026" },
    { 21, "2026-01-05", "2026-01-11", "002", "2025-2026" }
  };
  Term tTermId{};
  tTermId.value = "999";
  tTermId.termId = "20251";
  tTermId.year = "2025";
  tTermId.label = "Semester 2025-2026";
  const auto w1 = filterWeeksForTerm(weeks, tTermId, false);
  assert(w1.size() == 1 && w1[0].fromIso == "2025-08-18");

  Term tRoman{};
  tRoman.value = "888";
  tRoman.year = "2025";
  tRoman.label = "HK II 2025-2026";
  const auto w2 = filterWeeksForTerm(weeks, tRoman, false);
  assert(w2.size() == 1 && w2[0].fromIso == "2026-01-05");

  // matchPreferredExamTermIndex id/value fallback when label and (intTermId && strYear) are absent.
  Term exA{}; exA.id = "601"; exA.value = "601"; exA.strYear = "2025"; exA.label = "HK1/2025-2026";
  Term exB{}; exB.id = "602"; exB.value = "602"; exB.strYear = "2025"; exB.label = "HK2/2025-2026";
  Term prefIdOnly{}; prefIdOnly.id = "602"; prefIdOnly.value = "602";
  assert(matchPreferredExamTermIndex({ exA, exB }, &prefIdOnly) == 1);
}

static void testResolveCurrentTermBreakGapAndRegularFirst() {
  using namespace TdtuParser;
  const std::vector<Term> terms = {
    { "501", "501", "20251", "171", "1", "2025", "2025", "HK1/2025-2026", true },
    { "599", "599", "20259", "199", "2", "2025", "2025", "HK dự thính 2/2025-2026", false },
    { "502", "502", "20252", "172", "2", "2025", "2025", "HK2/2025-2026", false }
  };
  const std::vector<WeekEntry> weeks = {
    { 1, "2025-08-18", "2025-12-21", "171", "2025" },
    { 20, "2025-12-29", "2026-01-04", "199", "2025" }, // audit starts earlier than HK2
    { 21, "2026-01-05", "2026-05-10", "172", "2025" }
  };
  // Break between HK1 (ended 12-21) and HK2 (starts 01-05): must pick upcoming regular HK2,
  // skipping ended selected HK1 and earlier audit term.
  assert(resolveCurrentTermIndex(terms, weeks, "2025-12-25") == 2);

  // When both a regular term and an audit term span todayIso, regular term wins.
  const std::vector<Term> auditFirst = {
    { "599", "599", "20259", "199", "2", "2025", "2025", "HK dự thính 2/2025-2026", true },
    { "502", "502", "20252", "172", "2", "2025", "2025", "HK2/2025-2026", false }
  };
  const std::vector<WeekEntry> overlapWeeks = {
    { 21, "2026-01-05", "2026-01-11", "199", "2025" },
    { 21, "2026-01-05", "2026-01-11", "172", "2025" }
  };
  assert(resolveCurrentTermIndex(auditFirst, overlapWeeks, "2026-01-07") == 1);
}

static void testAutoPromoteNextSemesterOnEmptyTrailingWeeks() {
  using namespace TdtuApi;
  using namespace TdtuParser;
  // Today is Mon 2025-12-22; active term (HK he 2024-2025) still has trailing empty weeks in lstTuanHoc,
  // audit term is skipped, next regular term (HK1/2025-2026) returns HTTP 500 (tolerated),
  // subsequent regular term (HK2/2025-2026) has upcoming classes -> promoted to HK2!
  const int64_t nowUtc = TdtuDates::localIsoToEpoch("2025-12-22T08:00:00");
  const std::string termsBody = R"({
    "terms":[
      {"ID":500,"TermID":20243,"intTermID":170,"Semester":3,"Year":2024,"strYear":"2024","DisplayName":"Học kỳ hè/2024-2025","Selected":true},
      {"ID":599,"TermID":20259,"intTermID":199,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK dự thính 1/2025-2026"},
      {"ID":501,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":1,"NgayBatDau":"2025-12-15T00:00:00","NgayKetThuc":"2025-12-21T00:00:00","HocKy":170,"NamHoc":2024},
      {"ThuTuTheoNamHoc":2,"NgayBatDau":"2025-12-22T00:00:00","NgayKetThuc":"2025-12-28T00:00:00","HocKy":170,"NamHoc":2024},
      {"ThuTuTheoNamHoc":3,"NgayBatDau":"2025-12-29T00:00:00","NgayKetThuc":"2026-01-04T00:00:00","HocKy":170,"NamHoc":2024},
      {"ThuTuTheoNamHoc":21,"NgayBatDau":"2026-01-12T00:00:00","NgayKetThuc":"2026-01-18T00:00:00","HocKy":172,"NamHoc":2025},
      {"ThuTuTheoNamHoc":22,"NgayBatDau":"2026-01-19T00:00:00","NgayKetThuc":"2026-01-25T00:00:00","HocKy":172,"NamHoc":2025}
    ]
  })";
  const std::string ttPastOnly = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"501001","TenMonHoc":"Finished Course","TietBatDau":1,"SoTiet":3,"Thu":5,"Tuan":"1","Phong":"A101","BeginDate":"2025-12-15T00:00:00"}
    ]
  })";
  const std::string ttHk2 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"502002","TenMonHoc":"Promoted HK2 Course","TietBatDau":1,"SoTiet":3,"Thu":3,"Tuan":"12","Phong":"E501","BeginDate":"2026-01-12T00:00:00"}
    ]
  })";
  const std::string emptyTt = R"({"lstThoiKhoaBieu":[]})";
  const std::string examTermsBody = R"({
    "terms":[
      {"ID":500,"TermID":20243,"intTermID":170,"Semester":3,"Year":2024,"strYear":"2024","DisplayName":"Học kỳ hè/2024-2025"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ]
  })";
  const std::string examHk2 = R"({
    "lstLichThi":[
      {"MonHocID":"502002","TenMonHoc":"HK2 Final","NhomThi":"01","NgayThi":"2026-02-10T00:00:00","GioThi":"07:30","ThoiLuong":"90","Phong":"B202","LoaiKyThi":"CK"}
    ]
  })";

  int auditCalls = 0, hk1FailCalls = 0, examCalls = 0;
  std::string firstExamTermRequested;
  PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
    const std::string p(path);
    if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
    if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
      if (body.find("termID=199") != std::string::npos) { ++auditCalls; return { 200, emptyTt, "", false }; }
      if (body.find("termID=171") != std::string::npos) { ++hk1FailCalls; return { 500, "", "server error", false }; }
      if (body.find("termID=170") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttPastOnly : emptyTt, "", false };
      if (body.find("termID=172") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttHk2 : emptyTt, "", false };
      return { 200, emptyTt, "", false };
    }
    if (p == "LichThi/GetListTerm") return { 200, examTermsBody, "", false };
    if (p == "LichThi/GetLichThi") {
      ++examCalls;
      if (firstExamTermRequested.empty()) firstExamTermRequested = body;
      if (body.find("termID=502") != std::string::npos) return { 200, examHk2, "", false };
      return { 200, R"({"lstLichThi":[]})", "", false };
    }
    return { 404, "", "", false };
  };

  const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-ok" };
  const SyncResult res = syncScheduleWithTransport(post, creds, 4, nowUtc, ScheduleStore{});
  assert(res.ok && !res.authFailed && !res.partialWarning);
  assert(auditCalls == 0);
  assert(hk1FailCalls >= 1);
  assert(res.stats.promoted);
  assert(res.stats.activeTermLabel == "HK2/2025-2026");
  assert(res.stats.activeTermId == "172");
  assert(examCalls == 1 && firstExamTermRequested.find("termID=502") != std::string::npos);
  assert(res.store.examTerm == "HK2/2025-2026" && res.store.exams.size() == 1);
  assert(res.store.classes.size() == 2 && res.store.classes[0].code == "502002");

  // Verified-empty todayMonday week (2025-12-22) must be preserved for Weekly view.
  bool foundTodayWeek = false;
  for (const auto& w : res.store.weeks) {
    if (w.from == "2025-12-22" && w.last == "2025-12-28" && w.count == 0 && w.verified) foundTodayWeek = true;
  }
  assert(foundTodayWeek);
  const auto nowLocal = TdtuDates::localTimeFromEpoch(nowUtc);
  const std::string weeklyJson = ScheduleBuilder::buildViewJson(res.store, nowLocal, true, 0, 24, ScheduleBuilder::FilterConfig{});
  assert(ScheduleView::parsePayload(weeklyJson.c_str(), weeklyJson.size(), true));
  assert(weeklyJson.find("\"0 Classes\"") != std::string::npos);
  assert(weeklyJson.find("\"No week data\"") == std::string::npos);
}

static void testAutoPromoteGuardCurrentWeekFriSatSun() {
  using namespace TdtuApi;
  using namespace TdtuParser;
  // Saturday 2026-01-10 (todayMonday = 2026-01-05): HK1 had a class on Wed 2026-01-07 (>= todayMonday).
  // Must NOT prematurely promote to HK2.
  const int64_t satUtc = TdtuDates::localIsoToEpoch("2026-01-10T10:00:00");
  const std::string termsBody = R"({
    "terms":[
      {"ID":501,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":21,"NgayBatDau":"2026-01-05T00:00:00","NgayKetThuc":"2026-01-11T00:00:00","HocKy":171,"NamHoc":2025},
      {"ThuTuTheoNamHoc":22,"NgayBatDau":"2026-01-12T00:00:00","NgayKetThuc":"2026-01-18T00:00:00","HocKy":171,"NamHoc":2025},
      {"ThuTuTheoNamHoc":23,"NgayBatDau":"2026-01-19T00:00:00","NgayKetThuc":"2026-01-25T00:00:00","HocKy":172,"NamHoc":2025}
    ]
  })";
  const std::string ttHk1 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"501001","TenMonHoc":"Wed Current Week","TietBatDau":1,"SoTiet":3,"Thu":4,"Tuan":"1","Phong":"A101","BeginDate":"2026-01-05T00:00:00"}
    ]
  })";
  const std::string ttHk2 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"502002","TenMonHoc":"HK2 Future","TietBatDau":1,"SoTiet":3,"Thu":2,"Tuan":"1","Phong":"B202","BeginDate":"2026-01-19T00:00:00"}
    ]
  })";
  const std::string emptyTt = R"({"lstThoiKhoaBieu":[]})";
  PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
    const std::string p(path);
    if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
    if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
      if (body.find("termID=171") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttHk1 : emptyTt, "", false };
      if (body.find("termID=172") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttHk2 : emptyTt, "", false };
      return { 200, emptyTt, "", false };
    }
    if (p == "LichThi/GetListTerm") return { 200, R"({"terms":[]})", "", false };
    return { 404, "", "", false };
  };

  const SyncCredentials creds{ "52200123", "Pass123", "dev-1", "tok-ok" };
  const SyncResult res = syncScheduleWithTransport(post, creds, 2, satUtc, ScheduleStore{});
  assert(res.ok && !res.stats.promoted);
  assert(res.stats.activeTermLabel == "HK1/2025-2026");
  assert(res.store.classes.size() == 1 && res.store.classes[0].exactDate == "2026-01-07");
}

static void testTruncatedWeeksAndFarOutMaxKeep() {
  using namespace TdtuApi;
  using namespace TdtuParser;
  const int64_t mayUtc = TdtuDates::localIsoToEpoch("2026-05-11T08:00:00"); // todayMonday = 2026-05-11 (+12w = 2026-08-03)
  const std::string emptyTt = R"({"lstThoiKhoaBieu":[]})";

  // Case A: Promoted term starting 16 weeks out (2026-09-01) with EMPTY lstTuanHoc -> classMondays anchor + dynamic maxKeep.
  {
    const std::string termsBody = R"({
      "terms":[
        {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026","Selected":true},
        {"ID":601,"TermID":20261,"intTermID":181,"Semester":1,"Year":2026,"strYear":"2026","DisplayName":"HK1/2026-2027"}
      ],
      "lstTuanHoc":[
        {"ThuTuTheoNamHoc":40,"NgayBatDau":"2026-05-11T00:00:00","NgayKetThuc":"2026-05-17T00:00:00","HocKy":172,"NamHoc":2025}
      ]
    })";
    const std::string ttFarOut = R"({
      "lstThoiKhoaBieu":[
        {"MaMH":"509100","TenMonHoc":"Fall Course Far Out","TietBatDau":1,"SoTiet":3,"Thu":3,"Tuan":"12","Phong":"F301","BeginDate":"2026-08-31T00:00:00"}
      ]
    })";
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        if (body.find("termID=181") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttFarOut : emptyTt, "", false };
        return { 200, emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, R"({"terms":[]})", "", false };
      return { 404, "", "", false };
    };
    const SyncResult res = syncScheduleWithTransport(post, { "52200123", "Pass", "dev-1", "tok" }, 4, mayUtc, ScheduleStore{});
    assert(res.ok && res.stats.promoted && res.stats.activeTermLabel == "HK1/2026-2027");
    assert(res.store.classes.size() == 2);
    assert(res.store.classes[0].exactDate == "2026-09-01" && res.store.classes[1].exactDate == "2026-09-08");
    bool hasFallWeek = false;
    for (const auto& w : res.store.weeks) { if (w.from == "2026-08-31") hasFallWeek = true; }
    assert(hasFallWeek);
  }

  // Case B: Orientation weeks + truncated lstTuanHoc where classes start AFTER maxActiveMonday ->
  // orientation re-anchoring + hasClassesBeyondTermWeeks bypasses maxActiveMonday clamp + dynamic maxKeep keeps classes.
  {
    const std::string termsBody = R"({
      "terms":[
        {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026","Selected":true},
        {"ID":601,"TermID":20261,"intTermID":181,"Semester":1,"Year":2026,"strYear":"2026","DisplayName":"HK1/2026-2027"}
      ],
      "lstTuanHoc":[
        {"ThuTuTheoNamHoc":40,"NgayBatDau":"2026-05-11T00:00:00","NgayKetThuc":"2026-05-17T00:00:00","HocKy":172,"NamHoc":2025},
        {"ThuTuTheoNamHoc":1,"NgayBatDau":"2026-08-03T00:00:00","NgayKetThuc":"2026-08-09T00:00:00","HocKy":181,"NamHoc":2026},
        {"ThuTuTheoNamHoc":2,"NgayBatDau":"2026-08-10T00:00:00","NgayKetThuc":"2026-08-16T00:00:00","HocKy":181,"NamHoc":2026}
      ]
    })";
    const std::string ttBeyond = R"({
      "lstThoiKhoaBieu":[
        {"MaMH":"509200","TenMonHoc":"Post-Orientation Course","TietBatDau":4,"SoTiet":3,"Thu":3,"Tuan":"12","Phong":"F402","BeginDate":"2026-09-07T00:00:00"}
      ]
    })";
    PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
      const std::string p(path);
      if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
      if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
        if (body.find("termID=181") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttBeyond : emptyTt, "", false };
        return { 200, emptyTt, "", false };
      }
      if (p == "LichThi/GetListTerm") return { 200, R"({"terms":[]})", "", false };
      return { 404, "", "", false };
    };
    const SyncResult res = syncScheduleWithTransport(post, { "52200123", "Pass", "dev-1", "tok" }, 4, mayUtc, ScheduleStore{});
    assert(res.ok && res.stats.promoted);
    assert(res.store.classes.size() == 2);
    assert(res.store.classes[0].exactDate == "2026-09-08" && res.store.classes[1].exactDate == "2026-09-15");
    // 4 weeks anchored at 2026-09-07 (bypassing maxActiveMonday 2026-08-10) + 1 verified-empty todayMonday week = 5 weeks.
    assert(res.store.weeks.size() == 5);
    assert(res.store.weeks[0].from == "2026-05-11");
    assert(res.store.weeks[1].from == "2026-09-07");
    assert(res.store.weeks[4].from == "2026-09-28");
  }
}

static void testExamFallbackScansForwardFirst() {
  using namespace TdtuApi;
  using namespace TdtuParser;
  const int64_t nowUtc = TdtuDates::localIsoToEpoch("2026-01-06T08:00:00");
  const std::string termsBody = R"({
    "terms":[
      {"ID":500,"TermID":20243,"intTermID":170,"Semester":3,"Year":2024,"strYear":"2024","DisplayName":"Học kỳ hè/2024-2025"},
      {"ID":501,"TermID":20251,"intTermID":171,"Semester":1,"Year":2025,"strYear":"2025","DisplayName":"HK1/2025-2026"},
      {"ID":502,"TermID":20252,"intTermID":172,"Semester":2,"Year":2025,"strYear":"2025","DisplayName":"HK2/2025-2026"}
    ],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":21,"NgayBatDau":"2026-01-05T00:00:00","NgayKetThuc":"2026-01-11T00:00:00","HocKy":171,"NamHoc":2025}
    ]
  })";
  const std::string ttHk1 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503001","TenMonHoc":"Active Class","TietBatDau":1,"SoTiet":3,"Thu":4,"Tuan":"1","Phong":"E501","BeginDate":"2026-01-05T00:00:00"}
    ]
  })";
  const std::string pastExams = R"({
    "lstLichThi":[
      {"MonHocID":"500001","TenMonHoc":"Past Exam 1","NhomThi":"01","NgayThi":"2025-07-10T00:00:00","GioThi":"07:30","ThoiLuong":"60","Phong":"A101","LoaiKyThi":"CK"},
      {"MonHocID":"500002","TenMonHoc":"Past Exam 2","NhomThi":"01","NgayThi":"2025-07-12T00:00:00","GioThi":"09:30","ThoiLuong":"60","Phong":"A102","LoaiKyThi":"CK"}
    ]
  })";
  const std::string forwardUpcomingExam = R"({
    "lstLichThi":[
      {"MonHocID":"502999","TenMonHoc":"Forward HK2 Exam","NhomThi":"01","NgayThi":"2026-02-20T00:00:00","GioThi":"07:30","ThoiLuong":"90","Phong":"C303","LoaiKyThi":"CK"}
    ]
  })";
  const std::string emptyTt = R"({"lstThoiKhoaBieu":[]})";

  // Direct unit check on findFallbackExamTermIndices order: forward (idx 2) before backward (idx 0).
  auto tRoot = parseJsonUnwrapped(termsBody.c_str(), termsBody.size());
  const auto exTerms = normalizeTerms(tRoot.get());
  const auto fbOrder = findFallbackExamTermIndices(exTerms, 1, 3, 2);
  assert(fbOrder.size() == 2 && fbOrder[0] == 2 && fbOrder[1] == 0);

  std::vector<std::string> requestedExamTerms;
  PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
    const std::string p(path);
    if (p == "ThoiKhoaBieu/GetListTerm") return { 200, termsBody, "", false };
    if (p == "ThoiKhoaBieu/GetThoiKhoaBieuV2") {
      if (body.find("termID=171") != std::string::npos) return { 200, body.find("cn=1") != std::string::npos ? ttHk1 : emptyTt, "", false };
      return { 200, emptyTt, "", false };
    }
    if (p == "LichThi/GetListTerm") return { 200, termsBody, "", false };
    if (p == "LichThi/GetLichThi") {
      requestedExamTerms.push_back(body);
      if (body.find("termID=501") != std::string::npos) return { 200, R"({"lstLichThi":[]})", "", false };
      if (body.find("termID=502") != std::string::npos) return { 200, forwardUpcomingExam, "", false };
      if (body.find("termID=500") != std::string::npos) return { 200, pastExams, "", false };
    }
    return { 404, "", "", false };
  };

  const SyncResult res = syncScheduleWithTransport(post, { "52200123", "Pass", "dev-1", "tok" }, 1, nowUtc, ScheduleStore{});
  assert(res.ok && !res.partialWarning);
  assert(res.store.examTerm == "HK2/2025-2026");
  assert(res.store.exams.size() == 1 && res.store.exams[0].code == "502999");
  // Must hit primary (501) then forward (502) and stop without needing backward (500).
  assert(requestedExamTerms.size() == 2);
  assert(requestedExamTerms[0].find("termID=501") != std::string::npos);
  assert(requestedExamTerms[1].find("termID=502") != std::string::npos);
}

static void testCn1Cn2MergedLegendAndOverrideWeeks() {
  using namespace TdtuApi;
  using namespace TdtuParser;
  const std::string ttCn1 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503101","TenMonHoc":"Major 1 Class","TietBatDau":1,"SoTiet":3,"Thu":2,"Tuan":"1","Phong":"E101","BeginDate":"0001-01-01T00:00:00"}
    ],
    "lstThoiKhoaBieuColor":[{"ScheduldeType":"BaoVang","ColorCode":"#DC2626"}],
    "lstTuanHoc":[
      {"ThuTuTheoNamHoc":1,"NgayBatDau":"2026-02-02T00:00:00","NgayKetThuc":"2026-02-08T00:00:00","HocKy":172,"NamHoc":2025},
      {"ThuTuTheoNamHoc":2,"NgayBatDau":"2026-02-09T00:00:00","NgayKetThuc":"2026-02-15T00:00:00","HocKy":172,"NamHoc":2025}
    ]
  })";
  const std::string ttCn2 = R"({
    "lstThoiKhoaBieu":[
      {"MaMH":"503202","TenMonHoc":"Major 2 Absent Class","TietBatDau":4,"SoTiet":3,"Thu":3,"Tuan":" 1","Phong":"B202","ColorCode":"#dc2626","BeginDate":"0001-01-01T00:00:00"}
    ]
  })";
  PostFn post = [&](const char* path, const char*, const std::string& body, const char*) -> RawResponse {
    assert(std::string(path) == "ThoiKhoaBieu/GetThoiKhoaBieuV2");
    if (body.find("cn=1") != std::string::npos) return { 200, ttCn1, "", false };
    return { 200, ttCn2, "", false };
  };
  Term term{};
  term.id = "502"; term.value = "502"; term.intTermId = "172"; term.strYear = "2025"; term.year = "2025";
  term.label = "HK2/2025-2026";
  std::string token = "tok-ok", errDetail;
  bool attemptedRelogin = false, outAuthFailed = false;
  StudentProfile profile{};
  std::vector<WeekEntry> outWeeks;
  std::vector<ClassItem> outClasses;
  ErrorInfo::Kind errKind = ErrorInfo::Kind::ApiError;
  int httpCode = 0, rawCount = 0;

  assert(fetchTermClasses(post, term, {}, "52200123", "Pass", "dev-1", token, attemptedRelogin, outAuthFailed,
                          profile, true, outWeeks, outClasses, errKind, httpCode, errDetail, &rawCount));
  assert(rawCount == 2);
  assert(outWeeks.size() == 2);
  assert(outClasses.size() == 2);
  assert(outClasses[0].code == "503101" && outClasses[0].exactDate == "2026-02-02" && !outClasses[0].absent);
  // cn=2 class must inherit cn=1's overrideWeeks (week[1] Tue = 2026-02-10) and cn=1's BaoVang legend!
  assert(outClasses[1].code == "503202" && outClasses[1].exactDate == "2026-02-10" && outClasses[1].absent && outClasses[1].note == "GV bao vang");
}

int main() {
  testConfigAndMenu();
  testDatesAndFolding();
  testApiParserAndStore();
  testScheduleBuilder();
  testSyncOrchestration();
  testFrameCacheAndErrors();
  testPayloadValidation();
  testExtractSemesterYearTwoDigitDash();
  testTuanPreservesLeadingSpacesWithSentinelBeginDate();
  testParserEdgeCasesParity();
  testResolveCurrentTermBreakGapAndRegularFirst();
  testAutoPromoteNextSemesterOnEmptyTrailingWeeks();
  testAutoPromoteGuardCurrentWeekFriSatSun();
  testTruncatedWeeksAndFarOutMaxKeep();
  testExamFallbackScansForwardFirst();
  testCn1Cn2MergedLegendAndOverrideWeeks();
  return 0;
}
