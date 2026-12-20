# Firmware E-Ink TDTU (ESP32-S3 Độc Lập)

[English](README.md) · **Tiếng Việt** · [← Kho mã nguồn chính](../README.vn.md)

[Linh kiện](#danh-sách-linh-kiện) · [Đấu dây](#hướng-dẫn-đấu-dây) · [Biên dịch & Nạp](#biên-dịch-và-nạp-firmware) · [Thiết lập lần đầu](#thiết-lập-lần-đầu) · [Điều khiển & Menu](#điều-khiển-đèn-led-và-menu-cài-đặt) · [Tham chiếu cấu hình](#tham-chiếu-cấu-hình) · [Khắc phục sự cố](#khắc-phục-sự-cố) · [Kiểm thử Host](#kiểm-thử-native-trên-host) · [Giấy phép](#giấy-phép-và-thông-báo-bên-thứ-ba)

Firmware ESP32-S3 độc lập (`FW_VERSION "2.1.0"`) cho màn hình E-Ink đơn sắc 4.2" 400 × 300. Thiết bị lấy trực tiếp thời khóa biểu và lịch thi qua HTTPS có xác thực chứng chỉ từ TDTU Student Mobile API (`https://mobile-api.tdtu.edu.vn/TDT/`) — không cần Docker hay máy chủ phụ trợ.

![Xem trước màn hình Agenda E-Ink TDTU 4.2 inch](../docs/agenda-preview.png)

> Chi tiết kiến trúc nội bộ: [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)

## Danh sách linh kiện

### Phần cứng chính bắt buộc

| Linh kiện | Thông số kỹ thuật | Ghi chú |
| --- | --- | --- |
| Vi điều khiển | **ESP32-S3 N16R8** (`esp32-s3-devkitc-1`) | 16 MB flash Quad SPI (QIO), 8 MB PSRAM Octal SPI (OPI) |
| Màn hình E-Ink | **Module SPI đơn sắc 4.2" 400 × 300** (framebuffer 1-bit 15,000 B) | **Khuyến nghị / Mặc định:** Waveshare 4.2" Rev2.2, Good Display `GDEY042T81`, hoặc WeAct Studio 4.2" (SSD1683 → `GxEPD2_420_GDEY042T81`)<br>**Phiên bản cũ:** Waveshare 4.2" Rev2.1 (UC8176 / IL0398 → `GxEPD2_420`) |

Cả hai phiên bản màn hình đều giao tiếp qua SPI 4 dây cộng thêm `RST` và `BUSY`. Hãy kiểm tra nhãn phiên bản/IC điều khiển in ở mặt sau PCB màn hình trước khi chọn `EPD_DRIVER_CLASS`.

### Phụ kiện khuyến nghị (lắp ráp)

Đây là các phụ kiện lắp ráp tiêu chuẩn được khuyến nghị (không quy định cứng trong mã nguồn):

- **8 dây Dupont cái-cái (female-to-female)** (hoặc cáp SPI 8 chân đi kèm màn hình)
- **Cáp USB-C truyền dữ liệu** (không dùng cáp chỉ sạc — không thể nạp code hay xem log serial)
- **Củ sạc/nguồn USB 5V** (dùng cấp nguồn độc lập trên bàn học sau khi nạp xong)
- **Tùy chọn:** Breadboard nửa kích thước, vỏ mica hoặc chân đế in 3D

## Hướng dẫn đấu dây

### Bảng kết nối chân

Các chân mặc định được khai báo trong [`src/config.example.h`](src/config.example.h). Chân `MISO` không sử dụng (`SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS)`).

| Chân E-Ink | Macro | Chân ESP32-S3 | Chức năng |
| --- | --- | --- | --- |
| `VCC` | — | `3.3V` | Nguồn màn hình (**chỉ 3.3V**) |
| `GND` | — | `GND` | Nối đất chung |
| `SCL` / `CLK` | `EPD_PIN_SCK` | `GPIO 12` | Xung nhịp SPI (SCK) |
| `SDA` / `DIN` | `EPD_PIN_MOSI` | `GPIO 11` | Dữ liệu SPI (MOSI) |
| `CS` | `EPD_PIN_CS` | `GPIO 10` | Chọn chip SPI (CS) |
| `D/C` | `EPD_PIN_DC` | `GPIO 9` | Chọn Data / Command |
| `RES` / `RST` | `EPD_PIN_RST` | `GPIO 8` | Reset màn hình |
| `BUSY` | `EPD_PIN_BUSY` | `GPIO 7` | Ngõ vào báo bận (BUSY) |

**Ngoại vi tích hợp sẵn trên ESP32-S3:**

| Ngoại vi | Macro | GPIO mặc định | Ghi chú |
| --- | --- | --- | --- |
| Nút `BOOT` | `BOOT_BUTTON_PIN` | `GPIO 0` | `INPUT_PULLUP`, ngắt `CHANGE` |
| Đèn LED RGB WS2812 | `RGB_LED_PIN` | `GPIO 48` | Đổi thành `38` trên một số board ESP32-S3 v1.1 |

### Sơ đồ đấu dây ASCII

```text
  ESP32-S3-DevKitC-1 (N16R8)            4.2" E-Ink Display (SPI)
  +------------------------+            +----------------------+
  |                   3.3V +----------->+ VCC (chi dung 3.3V!) |
  |                    GND +----------->+ GND                  |
  |                GPIO 12 +----------->+ SCL / CLK            |
  |                GPIO 11 +----------->+ SDA / DIN            |
  |                GPIO 10 +----------->+ CS                   |
  |                 GPIO 9 +----------->+ D/C                  |
  |                 GPIO 8 +----------->+ RES / RST            |
  |                 GPIO 7 +<-----------+ BUSY                 |
  |                        |            +----------------------+
  |  GPIO 0  : Nut BOOT    |
  |  GPIO 48 : WS2812 LED  |  (dung 38 tren mot so board v1.1)
  |  USB-C (UART) -> PC    |
  +------------------------+
```

> **Cảnh báo nguồn 3.3V:** Tuyệt đối không cấp `5V` trực tiếp vào panel e-paper 3.3V — có thể làm hỏng vĩnh viễn IC điều khiển màn hình. Hãy cấp nguồn cho ESP32-S3 qua cổng USB-C và lấy nguồn `3.3V` (`3V3`) từ board để cấp cho chân `VCC` của màn hình.

- **Màu dây thay đổi tùy lô hàng:** Với HAT Waveshare hoặc cáp 8 chân đi kèm, màu dây không cố định. Luôn đối chiếu theo ký hiệu chữ in (silkscreen) trên PCB của cả hai board.
- **Đổi chân GPIO:** Nếu cách đấu dây của bạn dùng chân khác, hãy sửa các macro `EPD_PIN_SCK`, `EPD_PIN_MOSI`, `EPD_PIN_CS`, `EPD_PIN_DC`, `EPD_PIN_RST`, và `EPD_PIN_BUSY` trong `config.h` trước khi nạp.

## Biên dịch và nạp firmware

### Cách 1: PlatformIO (Khuyến nghị)

1. Sao chép file cấu hình mẫu:
   - `firmware/src/config.example.h` → `firmware/src/config.h` (đã nằm trong `.gitignore`)
2. Mở `firmware/src/config.h` để kiểm tra chân SPI (`EPD_PIN_*`), driver màn hình (`EPD_DRIVER_CLASS`), và `RGB_LED_PIN`. Có thể giữ mặc định phần Wi-Fi và tài khoản TDTU rồi nhập sau qua giao diện web Setup AP.
3. [`firmware/platformio.ini`](platformio.ini) đã cấu hình sẵn cho ESP32-S3 N16R8:
   - Môi trường: `[env:esp32-s3]`
   - Platform / board / framework: `espressif32`, `esp32-s3-devkitc-1`, `arduino`
   - Flash / phân vùng / bộ nhớ: `16MB`, `default_16MB.csv`, `qio_opi`
   - Cờ biên dịch: `-DBOARD_HAS_PSRAM`, `-DCORE_DEBUG_LEVEL=1`
   - Tốc độ serial monitor: `115200`
   - Thư viện (`lib_deps`):
     - `zinggjm/GxEPD2@^1.6.2`
     - `adafruit/Adafruit GFX Library@^1.11.11`
     - `olikraus/U8g2_for_Adafruit_GFX@^1.8.0`
4. Biên dịch, nạp firmware và mở serial monitor từ thư mục gốc repository:

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Cách 2: Arduino IDE

1. Cài gói board **ESP32** (Espressif Systems) trong Boards Manager.
2. Cài đúng 3 thư viện sau trong Library Manager theo `platformio.ini`:
   - `GxEPD2` (`^1.6.2`)
   - `Adafruit GFX Library` (`^1.11.11`)
   - `U8g2_for_Adafruit_GFX` (`^1.8.0`)
3. Sao chép `firmware/src/config.example.h` → `firmware/tdtu_eink/config.h` (đã `.gitignore`) và chỉnh chân / `EPD_DRIVER_CLASS` nếu cần.
4. Mở sketch `firmware/tdtu_eink/tdtu_eink.ino`.
5. Chọn cấu hình trong menu **Tools** cho ESP32-S3 N16R8:
   - **Flash Mode:** `QIO 80MHz` (QIO flash)
   - **Flash Size:** `16MB`
   - **PSRAM:** `OPI PSRAM`
   - **Partition Scheme:** sơ đồ **16MB** có phân vùng **SPIFFS / LittleFS**
   - **Serial Monitor Baud:** `115200`
6. Nhấn **Upload**.

### Lưu ý cổng USB-C khi nạp (hướng dẫn chuẩn ESP32-S3-DevKitC-1)

- Đa số board ESP32-S3-DevKitC-1 có 2 cổng USB-C (`UART`/`COM` và `USB`/`OTG`). Do `platformio.ini` không bật cờ `ARDUINO_USB_CDC_ON_BOOT`, hãy cắm cáp dữ liệu vào cổng **UART / COM** để nạp firmware và xem log serial `115200` baud ổn định.
- Nếu quá trình nạp bị đứng ở dòng `Connecting...`, giữ nút **`BOOT`**, nhấn nhả **`RST`**, rồi thả **`BOOT`** để đưa board vào chế độ download bootloader.

## Thiết lập lần đầu

### 1. Điểm phát Setup AP tích hợp (`TDTU-EInk-Setup`)

Thiết bị tự động mở hotspot captive portal khi chưa có cấu hình Wi-Fi (hoặc khi NVS `setupAp` được bật, bạn giữ `BOOT` đủ `5s`, chọn **Setup Wi-Fi AP** trong Menu Cài đặt, hoặc gọi `POST /ap`):

- **SSID:** `TDTU-EInk-Setup` (`SETUP_AP_SSID`)
- **Bảo mật Wi-Fi:** **WPA2** với mật khẩu ngẫu nhiên 8 ký tự hex hiển thị trực tiếp trên màn hình E-Ink
- **Địa chỉ portal:** `http://192.168.1.1/` (DNS wildcard tự chuyển hướng captive portal; các đường dẫn không khớp trả `302` về `http://192.168.1.1/`)
- **Đăng nhập trang web:** **`BASIC_AUTH`** (realm `"TDTU E-Ink Setup"`) — tên đăng nhập `admin`, mật khẩu chính là mật khẩu 8 ký tự hiển thị trên màn hình
- **Tự tắt sau:** `5 phút` (`SETUP_AP_TIMEOUT_MS = 300000`), được gia hạn khi tải trang hoặc lưu cài đặt; hết giờ sẽ xóa `setupAp` và khởi động lại

Trên trang cấu hình, nhập **Wi-Fi 2.4 GHz (SSID & mật khẩu)**, **MSSV (TDTU Student ID)** & **mật khẩu**, cùng các tùy chọn hiển thị, rồi nhấn **Save** (board tự khởi động lại để kết nối).

### 2. Giao diện Web trên mạng LAN

Sau khi kết nối Wi-Fi, board chạy giao diện cài đặt trên cổng `80` trong mạng LAN:

- Ở lần khởi động không phải từ timer wakeup, mở serial monitor `115200` baud để xem dòng:
  ```text
  [web] http://<ip>/ login=admin password=<32-hex-chars>
  ```
- **Xác thực:** **`DIGEST_AUTH`** (realm `"TDTU E-Ink"`), tên đăng nhập `admin`, mật khẩu ngẫu nhiên 32 ký tự hex lưu trong NVS `webPassword`. Các phản hồi đều gửi `Cache-Control: no-store` và `X-Frame-Options: DENY`.
- **Thời gian giữ thức:** Khi khởi động không phải từ timer hoặc khi có truy cập/POST, thiết bị giữ thức **60 giây** (`settingsUntil = millis() + 60000`) nếu bật **Deep sleep**.
- **Bảo vệ CSRF:** Mỗi form gửi lên đều kèm `<input name="token">` 32 ký tự hex, tạo mới mỗi lần khởi động và sau khi lưu.
- **Các endpoint HTTP:**
  - `GET /` — biểu mẫu cài đặt HTML
  - `POST /settings` — hành động `save` (kiểm tra & lưu NVS; khởi động lại nếu đang ở AP hoặc đổi Wi-Fi, ngược lại `303 → /`) hoặc `refresh` (chỉ ở LAN; đồng bộ API ngay, `303 → /`). Trả `403` sai token CSRF, `409` nếu menu trên thiết bị đang mở, `400` dữ liệu sai, `500` lỗi ghi NVS.
  - `POST /ap` — chỉ ở LAN khi menu đóng; kiểm tra token CSRF và chuyển sang Setup AP (`409` nếu đang bật AP/menu).
  - `GET /favicon.ico` — `204`.
- **Các trường biểu mẫu (`POST /settings`):** `ssid` (1–32 B), `wifiPass` (≤64 B; để trống giữ nguyên nếu không đổi SSID), `tdtuUser` (≤32 ký tự), `tdtuPass` (≤96 ký tự; để trống giữ nguyên nếu không đổi MSSV), `clearCreds` (`1`; gọi `Login/Logout` nếu có token + Wi-Fi rồi xóa thông tin đăng nhập/cache/token), `view` (`agenda`|`weekly`), `week` (`0`|`1`|`2`; `>0` ép sang `weekly`), `invert` (`0`|`1`), `rotation` (`0`|`1`), `clock` (`24`|`12`), `minutes` (`0` = Auto 180p, hoặc `15–720`), `ignoreAbsent` (`1`), `sleep` (`1`), `fullSwitch` (`1`), `action` (`save`|`refresh`).

### 3. Lưu trữ thông tin đăng nhập & Bảo mật TLS

- **Bộ nhớ NVS:** Toàn bộ cài đặt, thông tin Wi-Fi, tài khoản TDTU, Bearer token (`apiToken`), UUID v4 `deviceId`, `webPassword`, `setupAp`, `fwVer`, và mã băm khung hình (`panel-frame-v1`) đều lưu trong NVS namespace **`"eink"`**. Mật khẩu TDTU không bao giờ hiển thị lại trên web hay in ra Serial.
- **Xác thực TLS (bật mặc định):**
  1. Nếu `TDTU_API_ROOT_CA` khác rỗng, xác thực bằng chứng chỉ PEM gốc tùy chỉnh.
  2. Nếu không và `API_TLS_INSECURE != 0`, tắt xác thực (`setInsecure()`, có ghi cảnh báo — **không bao giờ đặt `1` khi dùng bình thường**).
  3. Nếu dùng **Arduino Core ≥ 3.1.0**, dùng **bộ chứng chỉ gốc Mozilla** tích hợp sẵn (`useBuiltinCACertBundle()`).
  4. Các phiên bản cũ hơn (ví dụ PlatformIO `espressif32` 6.x) xác thực bằng chứng chỉ nhúng **DigiCert Global Root G2** (hạn đến `2038-01-15`, SHA-1 `DF3C24F9BFD666761B268073FE06D1CC8D4F82A4`).
- **Giao vận:** Chỉ cho phép `POST` qua HTTPS (`application/x-www-form-urlencoded`, tắt chuyển hướng, `API_TIMEOUT_MS = 15000 ms`, bộ đệm ưu tiên PSRAM giới hạn `512 KB`).
- **Endpoint API:** `login/checklogin`, `StudentInfo/GetInfo`, `ThoiKhoaBieu/GetListTerm`, `ThoiKhoaBieu/GetThoiKhoaBieuV2` (`cn=1`, tùy chọn `cn=2`), `LichThi/GetListTerm`, `LichThi/GetLichThi`, và `Login/Logout`.

### 4. Cầu chì chống khóa tài khoản (Anti-lockout fuse)

Để tránh bị khóa tài khoản TDTU do thử sai mật khẩu liên tục:

- Khi `login/checklogin` trả **`login: false`** hoặc **HTTP `401`** (hoặc thiếu `id_token` khi không phải `login: true`/dữ liệu lỗi), firmware lưu `cfgLoginFailed = 1` vào NVS và tạm dừng tự động đăng nhập (lùi thời gian thử lại về `MAX_SLEEP_SEC = 28800s`).
- Nếu gặp `401` giữa chừng, firmware thử đăng nhập lại đúng 1 lần; nếu lần đó *thành công* nhận token mới nhưng gọi lại vẫn bị `401`, firmware sẽ xóa `apiToken` và trả `AuthFailed` **mà không** bật `cfgLoginFailed`.
- Tự động đăng nhập sẽ hoạt động lại khi bạn cập nhật thông tin trong giao diện web hoặc khi một lần **Refresh now** / menu **Refresh schedule** thành công.

## Điều khiển, đèn LED và Menu cài đặt

### Thao tác nút `BOOT` (`GPIO 0`)

Chống dội phím bỏ qua cạnh tín hiệu trong `25 ms` và lần nhấn ngắn hơn `20 ms` (hàng đợi ngắt ISR sâu `20`). Lưu ý dòng gợi ý trên màn hình ghi `"hold 1s (blue)"`, trong khi ngưỡng thực tế trong code là `800 ms` ngoài menu và `700 ms` trong menu.

| Ngữ cảnh | Thao tác | Thời gian | Hành động |
| --- | --- | --- | --- |
| Ngoài menu | Chạm (Tap) | `20–799 ms` | Đổi nhanh **Agenda** / **Weekly** từ cache (reset `weekOffset = 0`, lưu NVS; `partial = !cfgFullOnSwitch`) |
| Ngoài menu | Giữ (Hold) | `800–4999 ms` | Đèn LED sáng xanh dương khi giữ; thả tay sẽ mở **Settings Menu** (làm mới đầy đủ) |
| Ngoài menu | Giữ lâu | `≥ 5000 ms` | Tắt LED ngay và khởi động **Wi-Fi Setup AP** |
| Trong menu | Chạm (Tap) | `20–699 ms` | Di chuyển xuống mục tiếp theo (nháy xanh lá `35 ms`, vẽ lại một phần sau `180 ms`) |
| Trong menu | Giữ (Hold) | `700–4999 ms` | Đèn LED sáng xanh dương khi giữ; kích hoạt hoặc xoay vòng giá trị mục đang chọn |
| Trong menu | Giữ lâu | `≥ 5000 ms` | Đóng menu và khởi động **Wi-Fi Setup AP** |
| Trong menu | Không thao tác | `30 s` | Tự động lưu thay đổi (nếu có) và thoát menu |

### Trạng thái đèn LED RGB (`GPIO 48` / `38`)

| Màu / Nhịp nháy | Ý nghĩa |
| --- | --- |
| Tắt | Đang chờ, khởi động, ngủ sâu, hoặc đã thả nút |
| **Vàng cam** sáng liên tục | Đang làm mới màn hình E-Ink (ngoài menu) hoặc đang chạy **Clean screen** |
| **Xanh lá** sáng liên tục | Đang đồng bộ bắt buộc với TDTU API |
| **Xanh lá** nháy nhanh (`35 ms`) | Đã nhận thao tác chạm trong menu |
| **Xanh dương** sáng liên tục | Đang giữ `BOOT` qua ngưỡng giữ (`800 ms` ngoài / `700 ms` trong menu) |
| **Đỏ** sáng liên tục | Wi-Fi Setup AP (`TDTU-EInk-Setup`) đang bật |
| **Đỏ** nháy 3 lần (`150 ms` sáng / `150 ms` tắt) | Đã xảy ra lỗi lấy/đồng bộ dữ liệu |

### Menu cài đặt trên thiết bị

Tiêu đề: `SETTINGS` · Gợi ý: `BOOT tap: Next   |   hold 1s (blue): Select   |   30s: Exit`

| # | Nhãn (nguyên văn) | Giá trị / Hành động |
| --- | --- | --- |
| 1 | `Display view` | `Agenda` / `Weekly` (tự xóa `weekOffset` khi quay về Agenda) |
| 2 | `Calendar week` | `This week` / `Next week` / `+2 weeks` (`>0` ép sang `Weekly`) |
| 3 | `Sync interval` | `Auto` (`0`, dùng `API_SYNC_INTERVAL_MIN = 180m`), `30m`, `1h`, `2h`, `4h` *(giao diện Web hỗ trợ `0` hoặc `15–720` phút)* |
| 4 | `Switch refresh` | `Partial` / `Full` |
| 5 | `Clock format` | `24h` / `12h` |
| 6 | `Theme` | `Light` / `Dark` (vẽ lại đầy đủ) |
| 7 | `Orientation` | `0 deg` / `180 deg` (vẽ lại đầy đủ) |
| 8 | `Deep sleep` | `Off` / `On` (**mặc định: `Off`**) |
| 9 | `Refresh schedule` | `>` — đóng menu, đồng bộ API ngay, vẽ lại đầy đủ |
| 10 | `Clean screen` | `>` — đóng menu, quét xóa đen/trắng toàn màn hình, đồng bộ bắt buộc |
| 11 | `Setup Wi-Fi AP` | `>` — lưu thay đổi chưa lưu, bật Setup AP |
| 12 | `Save & Exit` | `Save >` (nếu có thay đổi) / `>` — đóng menu, lưu thay đổi, vẽ lại đầy đủ |

### Bộ nhớ đệm, đánh thức thông minh, làm mới & thông báo lỗi

- **Cache LittleFS:** Lịch học được lưu nguyên tử vào `/schedule.json` (qua `/schedule.tmp` → đổi tên), schema `"v": 2`, giới hạn đọc `256 KB`. Dữ liệu cũ hơn `mondayOfIso(now) - 7 days` tự động bị dọn. Giới hạn: `600` lớp, `150` lịch thi, `500` tuần, `1500` buổi mở rộng, `1000` mục thô, `200` học kỳ.
- **Đồng bộ giờ NTP:** `UTC+7` (không đổi giờ hè) qua `time.nist.gov`, `pool.ntp.org`, `time.google.com` (chờ tối đa `20s`, epoch hợp lệ `≥ 1700000000`).
- **Đánh thức thông minh:** Giữa các lần gọi API, thiết bị thức dậy đúng mốc bắt đầu/kết thúc buổi học, ranh giới ca (`06:50`, `09:30`, `12:45`, `15:25`, `18:05`), bắt đầu/kết thúc ca thi (ngắt khung yên tĩnh đêm `23:00–06:00`), nửa đêm + `5s`, hoặc `lastSyncEpoch + effectiveApiSyncIntervalSec()`, giới hạn trong `[MIN_SLEEP_SEC, MAX_SLEEP_SEC]` (`60–28800 s`). Mặc định: `1800 s` ban ngày, `900 s` ngày thi.
- **Ngủ sâu (`Off` mặc định):** Khi bật trong Cài đặt (`deepSleep = 1`), board sẽ ngủ giữa các lần cập nhật và **bỏ qua hẳn Wi-Fi** ở các lần đánh thức bằng timer nếu giờ RTC hợp lệ, cache còn mới và phiên bản firmware không đổi (`!fwUpgraded`).
- **Làm mới một phần / đầy đủ & hibernation:** Khung hình được so sánh với RAM và NVS `panel-frame-v1` (mã băm FNV-1a 64-bit); nếu trùng thì bỏ qua làm mới. Tối đa `MaxPartialStreak = 8` lần vẽ một phần liên tiếp trước khi ép vẽ đầy đủ. Sau mỗi lần cập nhật, panel chạy `display.hibernate(); SPI.end();`. Khi thức dậy, khung cũ được ghi lại vào RAM controller (`0x26`, `writeImageToPrevious`) để partial refresh sạch hơn.
- **Thông báo lỗi phủ màn hình:** Hiển thị dạng pill tối màu giữa màn hình (`184–336 px`) đè lên lịch cache (hoặc nền trắng nếu chưa có cache). Tránh vẽ lặp trên các lần timer wake nhờ `RTC_DATA_ATTR uint32_t lastErrorSig`. Thời gian thử lại mặc định là `FAIL_SLEEP_SEC = 300 s` (giới hạn `15–28800 s`), trừ `AuthFailed` (`28800 s`).

| Tình trạng | Tiêu đề pill | Chi tiết |
| --- | --- | --- |
| Mất Wi-Fi | `WIFI OFFLINE` | `Press RST to retry. Hold BOOT 5s for Wi-Fi setup.` |
| Thiếu MSSV / mật khẩu | `SETUP REQUIRED` | `Open ESP web UI to enter TDTU ID` (hoặc `Open http://<ip>/ to sign in`) |
| Sai tài khoản / 401 | `LOGIN FAILED` | `Update TDTU ID/pass in web UI` (hoặc thông báo API/tạm dừng; thử lại `28800s`) |
| URL không phải HTTPS | `HTTPS REQUIRED` | `API URL must use verified HTTPS` |
| Lỗi đồng bộ NTP | `TIME SYNC FAILED` | `NTP clock sync needed for HTTPS` |
| Hết giờ chờ API (`-11`) | `API TIMEOUT` | `TDTU API did not reply in time` |
| Không kết nối được (`-1`) | `API UNREACHABLE` | `Check Wi-Fi or TDTU API status` |
| Lỗi giao vận khác | `CONNECTION ERROR` | `HTTP error %d` |
| HTTP `4xx` / `5xx` | `API HTTP ERROR` / `API SERVER ERROR` | `HTTP status %d` (hoặc chi tiết từ API) |
| Phản hồi `> 512 KB` | `RESPONSE TOO LARGE` | `TDTU API payload exceeded cap` (hoặc `Response exceeded 512 KB`) |
| Lỗi API / hết RAM | `API ERROR` | `Unexpected TDTU API response` (hoặc chi tiết; `-102` = OOM) |
| JSON không hợp lệ | `INVALID SCHEDULE` | `API returned unsupported JSON` (hoặc chi tiết) |
| Lỗi xóa trạng thái NVS | `DISPLAY STORAGE ERROR` | `Could not clear the saved display state` |

## Tham chiếu cấu hình

Toàn bộ 32 macro `#define` trong [`src/config.example.h`](src/config.example.h). Có **14 macro** có giá trị dự phòng `#ifndef` trong `app.h` hoặc `tdtu_api_client.h`; **18 macro còn lại là bắt buộc** phải giữ trong `config.h`.

| Macro | Mặc định | Dự phòng `#ifndef` | Ý nghĩa |
| --- | --- | --- | --- |
| `FW_VERSION` | `"2.1.0"` | Bắt buộc | Chuỗi phiên bản firmware (log serial + NVS `fwVer`) |
| `WIFI_SSID` | `"YOUR_WIFI_SSID"` | Bắt buộc | SSID Wi-Fi ban đầu (giá trị mẫu sẽ bị bỏ qua) |
| `WIFI_PASS` | `"YOUR_WIFI_PASSWORD"` | Bắt buộc | Mật khẩu Wi-Fi ban đầu (giá trị mẫu sẽ bị bỏ qua) |
| `WIFI_TIMEOUT_MS` | `12000` | Bắt buộc | Thời gian chờ kết nối Wi-Fi (ms) |
| `SETUP_AP_SSID` | `"TDTU-EInk-Setup"` | Có (`app.h`) | Tên Wi-Fi SoftAP cấu hình |
| `SETUP_AP_TIMEOUT_MS` | `300000` | Có (`app.h`) | Thời gian tự tắt Setup AP nếu không hoạt động (ms) |
| `BOOT_BUTTON_PIN` | `0` | Có (`app.h`) | GPIO nút `BOOT` tích hợp |
| `RGB_LED_PIN` | `48` | Có (`app.h`) | GPIO đèn WS2812 RGB (`38` trên một số board v1.1) |
| `TDTU_STUDENT_ID` | `""` | Có (`app.h`) | MSSV ban đầu (tùy chọn) |
| `TDTU_PASSWORD` | `""` | Có (`app.h`) | Mật khẩu TDTU ban đầu (tùy chọn) |
| `TDTU_API_BASE_URL` | `"https://mobile-api.tdtu.edu.vn/TDT/"` | Có (`tdtu_api_client.h`) | URL gốc TDTU Mobile API (bắt buộc HTTPS) |
| `TDTU_API_ROOT_CA` | `nullptr` | Có (`tdtu_api_client.h`) | Chứng chỉ PEM gốc tùy chỉnh (tùy chọn) |
| `API_TLS_INSECURE` | `0` | Có (`tdtu_api_client.h`) | `0` = xác thực TLS; `1` = tắt (**không dùng bình thường**) |
| `API_SYNC_INTERVAL_MIN` | `180` | Có (`app.h`) | Chu kỳ đồng bộ API Auto mặc định (phút) |
| `API_WEEKS_TO_COLLECT` | `4` | Có (`app.h`) | Số tuần sắp tới tải từ API (`1–12`) |
| `API_TIMEOUT_MS` | `15000` | Có (`tdtu_api_client.h`) | Thời gian chờ kết nối/đọc HTTPS (ms) |
| `IGNORE_ABSENT_DEFAULT` | `1` | Có (`app.h`) | `1` = ẩn lớp `GV bao vang` mặc định |
| `HIDE_CODES_DEFAULT` | `"000000"` | Có (`app.h`) | Danh sách mã môn cần ẩn, cách nhau bằng dấu phẩy |
| `FAIL_SLEEP_SEC` | `300` | Bắt buộc | Độ trễ thử lại mặc định sau lỗi tải (giây) |
| `DEFAULT_SLEEP_SEC` | `1800` | Bắt buộc | Chu kỳ ngủ / vẽ lại mặc định (giây) |
| `MIN_SLEEP_SEC` | `60` | Bắt buộc | Giới hạn dưới cho thời gian ngủ / đánh thức (giây) |
| `MAX_SLEEP_SEC` | `28800` | Bắt buộc | Giới hạn trên cho thời gian ngủ / đánh thức (giây) |
| `EPD_WIDTH` | `400` | Bắt buộc | Chiều rộng màn hình (px) |
| `EPD_HEIGHT` | `300` | Bắt buộc | Chiều cao màn hình (px) |
| `EPD_BUF_SIZE` | `((EPD_WIDTH * EPD_HEIGHT) / 8)` | Bắt buộc | Kích thước framebuffer 1-bit (`15,000` B) |
| `EPD_PIN_SCK` | `12` | Bắt buộc | GPIO xung nhịp SPI |
| `EPD_PIN_MOSI` | `11` | Bắt buộc | GPIO dữ liệu SPI MOSI |
| `EPD_PIN_CS` | `10` | Bắt buộc | GPIO chọn chip SPI CS |
| `EPD_PIN_DC` | `9` | Bắt buộc | GPIO Data/Command |
| `EPD_PIN_RST` | `8` | Bắt buộc | GPIO reset màn hình |
| `EPD_PIN_BUSY` | `7` | Bắt buộc | GPIO báo bận từ màn hình |
| `EPD_DRIVER_CLASS` | `GxEPD2_420_GDEY042T81` | Bắt buộc | Lớp driver GxEPD2 tương ứng panel |

## Khắc phục sự cố

- **Màn hình trắng tinh hoặc sọc/nhiễu:** Kiểm tra `EPD_DRIVER_CLASS` có đúng phiên bản panel không (`GxEPD2_420_GDEY042T81` cho Waveshare Rev2.2 / `GDEY042T81` / WeAct SSD1683, hoặc `GxEPD2_420` cho Rev2.1 UC8176 / IL0398). Soát lại nhãn chân SPI (đừng dựa vào màu dây) và chắc chắn chân `VCC` nối vào **`3.3V`**.
- **Không nạp được / không thấy cổng COM:** Dùng **cáp USB-C có dữ liệu** cắm vào cổng **UART / COM** (không phải OTG). Nếu quá trình nạp đứng ở `Connecting...`, giữ **`BOOT`**, nhấn nhả **`RST`**, rồi thả **`BOOT`**.
- **Không kết nối được Wi-Fi:** ESP32-S3 chỉ hỗ trợ **Wi-Fi 2.4 GHz** (không kết nối được mạng 5 GHz). Kiểm tra ký tự đặc biệt hoặc mật khẩu dài hơn 64 byte, và kiểm tra mạng không bị trễ quá `WIFI_TIMEOUT_MS` (`12000 ms`).
- **Đèn LED RGB không sáng:** Một số board ESP32-S3-DevKitC-1 v1.1 nối đèn WS2812 vào `GPIO 38` thay vì `GPIO 48`. Đổi `RGB_LED_PIN` thành `38` trong `config.h` rồi nạp lại.
- **`TIME SYNC FAILED` hoặc lỗi TLS:** HTTPS cần đồng bộ giờ NTP (`UTC+7`) qua `time.nist.gov`, `pool.ntp.org`, hoặc `time.google.com`. Đảm bảo mạng cho phép UDP `123` đi ra và không bị chặn bởi captive portal. Nếu mạng nội bộ dùng proxy kiểm tra HTTPS, hãy cấu hình `TDTU_API_ROOT_CA` trong `config.h` thay vì tắt TLS.
- **`LOGIN FAILED` / cầu chì chống khóa đang tạm dừng:** Tự động đăng nhập sẽ dừng khi API từ chối tài khoản (`login: false` hoặc HTTP `401` khi đăng nhập). Mở giao diện web, nhập lại MSSV/mật khẩu (hoặc nhấn **Refresh now** 1 lần nếu tài khoản đã hợp lệ lại) để mở khóa cầu chì.
- **`WIFI OFFLINE`:** Nhấn **`RST`** để thử kết nối lại, hoặc giữ **`BOOT` 5 giây** (đến khi đèn đỏ sáng liên tục) để mở `TDTU-EInk-Setup` và cấu hình lại Wi-Fi.

## Kiểm thử native trên host

Chạy 16 bài kiểm thử đơn vị native (`firmware/tests/native.cpp`) trên Linux/WSL/macOS đã cài `libcjson`:

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

## Giấy phép và thông báo bên thứ ba

- **Mã nguồn gốc (first-party):** Toàn bộ mã nguồn firmware trong `firmware/` tuân theo [Giấy phép MIT](../LICENSE) của repository (`Copyright (c) 2026 akira`).
- **Bản biên dịch nhị phân:** Firmware sau khi biên dịch liên kết với **GxEPD2** (GNU GPL v3), vì vậy mọi file nhị phân phân phối lại đều chịu điều khoản của **GPL-3.0** (mã nguồn MIT tương thích GPL-3.0).
- **Máy chủ phụ trợ đã gỡ bỏ:** Nếu nâng cấp từ phiên bản cũ, lưu ý máy chủ Docker trước đây (`eink/`, hồ sơ seccomp Chromium và font web OFL đi kèm) đã được gỡ bỏ; firmware hiện giao tiếp trực tiếp với TDTU Student Mobile API.

| Thành phần | Phiên bản trong `platformio.ini` | Tác giả / Nguồn | Giấy phép |
| --- | --- | --- | --- |
| `GxEPD2` | `zinggjm/GxEPD2@^1.6.2` | Jean-Marc Zingg | GNU GPL v3 |
| `Adafruit GFX Library` | `adafruit/Adafruit GFX Library@^1.11.11` | Adafruit | BSD 3-Clause |
| `Adafruit BusIO` | phụ thuộc gián tiếp qua Adafruit GFX | Adafruit | MIT |
| `U8g2_for_Adafruit_GFX` | `olikraus/U8g2_for_Adafruit_GFX@^1.8.0` | olikraus | BSD 2-Clause (kèm thông báo font U8g2 đi kèm) |
| `cJSON` | ESP-IDF / host `-lcjson` | Dave Gamble | MIT |
| `Arduino-ESP32` / `ESP-IDF` | `espressif32` / `framework = arduino` | Espressif Systems | LGPL-2.1 / Apache-2.0 |
