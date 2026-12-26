# Firmware E-Ink TDTU (ESP32-C3 SuperMini)

[English](README.md) · **Tiếng Việt**

**Các nhánh:** [`main`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/main) (extension trình duyệt) · [`esp32_api_integration`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/esp32_api_integration) (ESP32-S3) · **`esp32c3_supermini`** (ESP32-C3 SuperMini, nhánh này)

Firmware ESP32-C3 SuperMini độc lập (`v2.1.0`) cho màn hình giấy điện tử đơn sắc 4.2" 400×300. Thiết bị tải trực tiếp lịch học và lịch thi TDTU từ `https://mobile-api.tdtu.edu.vn/TDT/` qua HTTPS có xác thực chứng chỉ, được tối ưu cho 400 KB SRAM (không PSRAM).

<p align="center">
  <img src="docs/agenda-preview.png" alt="Giao diện Agenda đơn sắc 400x300 trên màn hình E-Ink hiển thị lịch học và lịch thi TDTU" width="400">
</p>

## Danh sách linh kiện

| Linh kiện | Thông số |
| --- | --- |
| Vi điều khiển | **ESP32-C3 SuperMini** (4 MB flash, 400 KB SRAM, không PSRAM). **Mẹo:** mua loại đã hàn sẵn chân header để cắm dây Dupont trực tiếp — không cần breadboard. |
| Màn hình E-Ink | **Module SPI đơn sắc 4.2" 400×300** (`GxEPD2_420_GDEY042T81` mặc định cho SSD1683 / Rev2.2 / `GDEY042T81`, hoặc `GxEPD2_420` cho Rev2.1 cũ) |
| Dây nối | 8 dây Dupont cái-cái (female-to-female) |
| Cáp USB | Cáp USB-C truyền dữ liệu (cáp chỉ sạc không nạp được firmware hay xem serial) |

## Đấu dây

Chân mặc định trong [`firmware/src/config.example.h`](firmware/src/config.example.h):

| Chân E-Ink | Chân ESP32-C3 SuperMini | Chức năng |
| --- | --- | --- |
| `VCC` | `3V3` | Nguồn màn hình (**chỉ 3.3V**) |
| `GND` | `GND` | Nối đất chung |
| `SCL` / `CLK` | `GPIO 4` | Xung nhịp SPI (`EPD_PIN_SCK`) |
| `SDA` / `DIN` | `GPIO 6` | Dữ liệu SPI (`EPD_PIN_MOSI`) |
| `CS` | `GPIO 7` | Chọn chip SPI (`EPD_PIN_CS`) |
| `D/C` | `GPIO 5` | Data / Command (`EPD_PIN_DC`) |
| `RES` / `RST` | `GPIO 10` | Reset màn hình (`EPD_PIN_RST`) |
| `BUSY` | `GPIO 3` | Ngõ vào báo bận (`EPD_PIN_BUSY`) |

Ngoại vi tích hợp sẵn được sử dụng: **nút `BOOT`** (`GPIO 9`) và **đèn LED xanh dương** (`GPIO 8`, active-low).

> **Cảnh báo nguồn 3.3V:** Tuyệt đối không nối chân `VCC` của màn hình E-Ink vào `5V`—luôn cấp nguồn từ chân `3V3` của board. Hãy đấu dây theo chữ in trên PCB, không dựa vào màu dây.
>
> **Cảnh báo chân strapping:** **Không** nối dây màn hình E-Ink vào các chân strapping **`GPIO 2`**, **`GPIO 8`**, hoặc **`GPIO 9`** của ESP32-C3—có thể gây lỗi khởi động, không nạp được firmware hoặc xung đột với đèn LED và nút `BOOT` tích hợp.

## Biên dịch & Nạp firmware

### PlatformIO (Khuyến nghị)

1. Sao chép [`firmware/src/config.example.h`](firmware/src/config.example.h) thành `firmware/src/config.h` (đã `.gitignore`) và kiểm tra `EPD_DRIVER_CLASS`, chân SPI, `WIFI_TX_POWER_DBM`.
2. Biên dịch, nạp và mở serial bằng [`firmware/platformio.ini`](firmware/platformio.ini) (`[env:esp32-c3-supermini]`):

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Arduino IDE

1. Cài gói board **ESP32** (Espressif Systems) và 3 thư viện: `GxEPD2`, `Adafruit GFX Library`, `U8g2_for_Adafruit_GFX`.
2. Sao chép [`firmware/src/config.example.h`](firmware/src/config.example.h) thành `firmware/tdtu_eink/config.h` (đã `.gitignore`) và mở `firmware/tdtu_eink/tdtu_eink.ino`.
3. Trong menu **Tools**, chọn:
   - **Board:** `Nologo ESP32C3 Super Mini`
   - **USB CDC On Boot:** `Enabled`
   - **Flash Mode:** `DIO`
   - **Partition Scheme:** `No OTA (2MB APP/2MB SPIFFS)`
4. Nhấn **Upload**.

> **Vào chế độ bootloader:** Nếu cổng USB serial không phản hồi hoặc nạp bị kẹt ở `Connecting...`, giữ nút **`BOOT`**, nhấn nhả **`RST`**, rồi thả **`BOOT`** để vào chế độ nạp.

## Thiết lập lần đầu

1. **Setup AP:** Ở lần khởi động đầu (hoặc khi giữ `BOOT` 5 giây), kết nối Wi-Fi WPA2 **`TDTU-EInk-Setup`** bằng mật khẩu 8 ký tự hiển thị trên màn hình E-Ink. Mở **`http://192.168.1.1/`**, đăng nhập bằng tên `admin` và cùng mật khẩu đó, nhập Wi-Fi 2.4 GHz cùng MSSV/mật khẩu TDTU rồi bấm **Save** (tự tắt sau 5 phút).
2. **Giao diện Web LAN:** Sau khi kết nối Wi-Fi, mở serial monitor (`115200` baud) khi khởi động không phải từ timer để xem URL và mật khẩu Digest Auth (`[web] http://<ip>/ login=admin password=<32-hex-chars>`). Cài đặt được lưu trên thiết bị; mật khẩu không bao giờ hiển thị lại hay in ra serial.

## Điều khiển & Menu

### Nút `BOOT` (`GPIO 9`)

| Ngữ cảnh | Thao tác | Thời gian | Hành động |
| --- | --- | --- | --- |
| Ngoài menu | Chạm | `< 800 ms` | Đổi giữa chế độ xem **Agenda** / **Weekly** |
| Ngoài menu | Giữ | `~1 s` (`0.8–5 s`) | LED xanh dương sáng; thả tay để mở **Settings Menu** |
| Ngoài menu / trong menu | Giữ lâu | `≥ 5 s` | Mở lại hotspot **`TDTU-EInk-Setup`** |
| Trong menu | Chạm | `< 700 ms` | Chuyển xuống mục tiếp theo (LED nháy ngắn) |
| Trong menu | Giữ | `~1 s` (`0.7–5 s`) | Chọn hoặc đổi giá trị mục hiện tại |
| Trong menu | Không thao tác | `30 s` | Tự động lưu thay đổi và thoát menu |

### Đèn LED xanh dương tích hợp (`GPIO 8`, active-low)

- **Tắt:** Đang chờ hoặc ngủ sâu
- **Sáng liên tục:** Đang làm mới/xóa màn hình, đồng bộ bắt buộc với TDTU API, giữ `BOOT` đủ ngưỡng chọn/menu, hoặc Setup AP đang bật
- **Nháy ngắn:** Xác nhận đã chạm nút `BOOT` trong Settings Menu
- **Nháy 3 lần:** Lỗi lấy hoặc đồng bộ dữ liệu

### Menu cài đặt

`Display view` · `Calendar week` · `Sync interval` · `Switch refresh` · `Clock format` · `Theme` (`Light` / `Dark`) · `Orientation` (`0°` / `180°`) · `Deep sleep` (mặc định `Off`) · `Refresh schedule` · `Clean screen` · `Setup Wi-Fi AP` · `Save & Exit`

## Xử lý sự cố

- **Màn hình trắng hoặc nhiễu:** Kiểm tra `EPD_DRIVER_CLASS` (`GxEPD2_420_GDEY042T81` cho Rev2.2 / `GDEY042T81` / SSD1683, `GxEPD2_420` cho Rev2.1), soát lại nhãn chân SPI (đừng dựa vào màu dây) và chắc chắn `VCC` nối vào `3V3`.
- **Không có log serial / không thấy cổng COM:** Bật **USB CDC On Boot** (`Enabled` trong Arduino IDE; `-DARDUINO_USB_CDC_ON_BOOT=1` trong PlatformIO) và dùng cáp USB-C truyền dữ liệu. Nếu nạp lỗi, giữ `BOOT`, nhấn nhả `RST`, rồi thả `BOOT`.
- **Lỗi kết nối Wi-Fi trên board clone:** Nhiều board ESP32-C3 SuperMini clone kém ổn định khi phát Wi-Fi hết công suất do anten gốm nhỏ. Mặc định `WIFI_TX_POWER_DBM 8` (~8.5 dBm) giúp kết nối ổn định hơn; đặt về `0` trong `config.h` nếu router ở xa.
- **Không kết nối được Wi-Fi:** ESP32-C3 chỉ hỗ trợ **Wi-Fi 2.4 GHz** (không hỗ trợ 5 GHz). Giữ `BOOT` 5 giây để mở lại `TDTU-EInk-Setup` và nhập lại thông tin.
- **Tạm dừng đăng nhập / `LOGIN FAILED`:** Cầu chì chống khóa tự dừng đăng nhập tự động khi bị từ chối thông tin (`401` / `login: false`). Nhập lại MSSV và mật khẩu trên giao diện Web (hoặc bấm **Refresh now**) để chạy lại.

## Kiểm thử & Giấy phép

Chạy kiểm thử đơn vị native C++17 trên host (cần `libcjson`):

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

Mã nguồn firmware của dự án được cấp phép theo [MIT](LICENSE). File nhị phân sau biên dịch liên kết với `GxEPD2` (**GPL-3.0**).
