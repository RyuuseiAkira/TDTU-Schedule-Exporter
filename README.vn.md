# Màn hình E-Ink TDTU (ESP32-S3)

[English](README.md) · **Tiếng Việt**

**Các nhánh:** [`main`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/main) (extension trình duyệt) · **`esp32_api_integration`** (ESP32-S3, nhánh này) · [`esp32c3_supermini`](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/tree/esp32c3_supermini) (ESP32-C3 SuperMini giá rẻ)

Firmware ESP32-S3 độc lập (`v2.1.0`) cho màn hình giấy điện tử đơn sắc 4.2" 400×300. Thiết bị tải trực tiếp lịch học và lịch thi TDTU từ `https://mobile-api.tdtu.edu.vn/TDT/` qua HTTPS có xác thực chứng chỉ.

<p align="center">
  <img src="docs/agenda-preview.png" alt="Giao diện Agenda đơn sắc 400x300 trên màn hình E-Ink ESP32-S3 hiển thị lịch học và lịch thi TDTU" width="400">
</p>

## Danh sách linh kiện

| Linh kiện | Thông số |
| --- | --- |
| Vi điều khiển | **ESP32-S3 N16R8** (`esp32-s3-devkitc-1`, flash 16 MB QIO, PSRAM 8 MB OPI) |
| Màn hình E-Ink | **Module SPI đơn sắc 4.2" 400×300** (`GxEPD2_420_GDEY042T81` mặc định cho SSD1683 / Rev2.2 / `GDEY042T81`, hoặc `GxEPD2_420` cho Rev2.1 cũ) |
| Dây nối | 8 dây Dupont cái-cái (female-to-female) |
| Cáp USB | Cáp USB-C truyền dữ liệu (cáp chỉ sạc không nạp được firmware hay xem serial) |

## Đấu dây

Chân mặc định trong [`firmware/src/config.example.h`](firmware/src/config.example.h):

| Chân E-Ink | Chân ESP32-S3 | Chức năng |
| --- | --- | --- |
| `VCC` | `3.3V` | Nguồn màn hình (**chỉ 3.3V**) |
| `GND` | `GND` | Nối đất chung |
| `SCL` / `CLK` | `GPIO 12` | Xung nhịp SPI (`EPD_PIN_SCK`) |
| `SDA` / `DIN` | `GPIO 11` | Dữ liệu SPI (`EPD_PIN_MOSI`) |
| `CS` | `GPIO 10` | Chọn chip SPI (`EPD_PIN_CS`) |
| `D/C` | `GPIO 9` | Data / Command (`EPD_PIN_DC`) |
| `RES` / `RST` | `GPIO 8` | Reset màn hình (`EPD_PIN_RST`) |
| `BUSY` | `GPIO 7` | Ngõ vào báo bận (`EPD_PIN_BUSY`) |

Ngoại vi tích hợp sẵn được sử dụng: **nút `BOOT`** (`GPIO 0`) và **đèn LED RGB WS2812** (`RGB_LED_PIN = 48`, hoặc `38` trên một số bản v1.1).

> **Cảnh báo nguồn 3.3V:** Tuyệt đối không nối chân `VCC` của màn hình E-Ink vào `5V`—luôn cấp nguồn từ chân `3.3V` của board. Hãy đấu dây theo chữ in trên PCB, không dựa vào màu dây.

## Biên dịch & Nạp firmware

### PlatformIO (Khuyến nghị)

1. Sao chép [`firmware/src/config.example.h`](firmware/src/config.example.h) thành `firmware/src/config.h` (đã `.gitignore`) và kiểm tra `EPD_DRIVER_CLASS`, chân SPI, `RGB_LED_PIN`.
2. Biên dịch, nạp và mở serial bằng [`firmware/platformio.ini`](firmware/platformio.ini) (`[env:esp32-s3]`):

```sh
pio run -d firmware -t upload
pio device monitor -d firmware -b 115200
```

### Arduino IDE

1. Cài gói board **ESP32** (Espressif Systems) và 3 thư viện: `GxEPD2`, `Adafruit GFX Library`, `U8g2_for_Adafruit_GFX`.
2. Sao chép [`firmware/src/config.example.h`](firmware/src/config.example.h) thành `firmware/tdtu_eink/config.h` (đã `.gitignore`) và mở `firmware/tdtu_eink/tdtu_eink.ino`.
3. Trong menu **Tools**, chọn: **Flash Size:** `16MB`, **Flash Mode:** `QIO 80MHz`, **PSRAM:** `OPI PSRAM`, **Partition Scheme:** sơ đồ **16MB** có SPIFFS/LittleFS, rồi nhấn **Upload**.

> **Lưu ý cổng USB-C:** Đa số board ESP32-S3-DevKitC-1 có 2 cổng USB-C. Hãy cắm vào cổng **UART / COM** để nạp firmware và xem log serial `115200` baud.

## Thiết lập lần đầu

1. **Setup AP:** Ở lần khởi động đầu (hoặc khi giữ `BOOT` 5 giây), kết nối Wi-Fi WPA2 **`TDTU-EInk-Setup`** bằng mật khẩu 8 ký tự hiển thị trên màn hình E-Ink. Mở **`http://192.168.1.1/`**, đăng nhập bằng tên `admin` và cùng mật khẩu đó, nhập Wi-Fi 2.4 GHz cùng MSSV/mật khẩu TDTU rồi bấm **Save** (tự tắt sau 5 phút).
2. **Giao diện Web LAN:** Sau khi kết nối Wi-Fi, mở serial monitor (`115200` baud) khi khởi động không phải từ timer để xem URL và mật khẩu Digest Auth (`[web] http://<ip>/ login=admin password=<32-hex-chars>`). Cài đặt được lưu trên thiết bị; mật khẩu không bao giờ hiển thị lại hay in ra serial.

## Điều khiển & Menu

### Nút `BOOT` (`GPIO 0`)

| Ngữ cảnh | Thao tác | Thời gian | Hành động |
| --- | --- | --- | --- |
| Ngoài menu | Chạm | `< 800 ms` | Đổi giữa chế độ xem **Agenda** / **Weekly** |
| Ngoài menu | Giữ | `~1 s` (`0.8–5 s`) | LED xanh dương sáng; thả tay để mở **Settings Menu** |
| Ngoài menu / trong menu | Giữ lâu | `≥ 5 s` | Mở lại hotspot **`TDTU-EInk-Setup`** |
| Trong menu | Chạm | `< 700 ms` | Chuyển xuống mục tiếp theo |
| Trong menu | Giữ | `~1 s` (`0.7–5 s`) | Chọn hoặc đổi giá trị mục hiện tại |
| Trong menu | Không thao tác | `30 s` | Tự động lưu thay đổi và thoát menu |

### Đèn LED RGB (`GPIO 48` / `38`)

- **Tắt:** Đang chờ hoặc ngủ sâu
- **Vàng cam:** Đang làm mới hoặc xóa sạch màn hình E-Ink
- **Xanh lá:** Đang đồng bộ bắt buộc với TDTU API (nháy ngắn khi chạm nút trong menu)
- **Xanh dương:** Đang giữ `BOOT` đủ ngưỡng chọn / mở menu
- **Đỏ (sáng / nháy 3 lần):** Setup AP đang bật (sáng liên tục) hoặc lỗi lấy/đồng bộ dữ liệu (nháy 3 lần)

### Menu cài đặt

`Display view` · `Calendar week` · `Sync interval` · `Switch refresh` · `Clock format` · `Theme` (`Light` / `Dark`) · `Orientation` (`0°` / `180°`) · `Deep sleep` (mặc định `Off`) · `Refresh schedule` · `Clean screen` · `Setup Wi-Fi AP` · `Save & Exit`

## Xử lý sự cố

- **Màn hình trắng hoặc nhiễu:** Kiểm tra `EPD_DRIVER_CLASS` (`GxEPD2_420_GDEY042T81` cho Rev2.2 / `GDEY042T81` / SSD1683, `GxEPD2_420` cho Rev2.1), soát lại nhãn chân SPI (đừng dựa vào màu dây) và chắc chắn `VCC` nối vào `3.3V`.
- **Không nạp được / không thấy cổng COM:** Cắm cáp USB-C có dữ liệu vào cổng **UART / COM** (không phải OTG). Nếu kẹt ở `Connecting...`, giữ `BOOT`, nhấn nhả `RST`, rồi thả `BOOT`.
- **Không kết nối được Wi-Fi:** ESP32-S3 chỉ hỗ trợ **Wi-Fi 2.4 GHz** (không hỗ trợ 5 GHz). Giữ `BOOT` 5 giây để mở lại `TDTU-EInk-Setup` và nhập lại thông tin.
- **Đèn LED RGB không sáng:** Một số board v1.1 nối đèn WS2812 ở `GPIO 38`. Đổi `RGB_LED_PIN` từ `48` sang `38` trong `config.h` rồi nạp lại.
- **Tạm dừng đăng nhập / `LOGIN FAILED`:** Cầu chì chống khóa tự dừng đăng nhập tự động khi bị từ chối thông tin (`401` / `login: false`). Nhập lại MSSV và mật khẩu trên giao diện Web (hoặc bấm **Refresh now**) để chạy lại.

## Kiểm thử & Giấy phép

Chạy kiểm thử đơn vị native C++17 trên host (cần `libcjson`):

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

Mã nguồn firmware của dự án được cấp phép theo [MIT](LICENSE). File nhị phân sau biên dịch liên kết với `GxEPD2` (**GPL-3.0**).
