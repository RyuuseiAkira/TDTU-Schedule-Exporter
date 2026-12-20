# TDTU Schedule Exporter

<p align="center">
  <img src="docs/images/miku-helper-logo.png" alt="Logo Miku Helper dạng sticker với mascot Miku đang ngủ và bảng đồng bộ lịch" width="560">
</p>

[English](README.md) · **Tiếng Việt**

Tiện ích cho Chrome, Edge và Firefox hỗ trợ lịch học và lịch thi TDTU (**v2.1.0**). Xuất thời khoá biểu thành ảnh PNG in ấn 2x HiDPI, file lịch ICS hoặc bảng tính CSV, hay đồng bộ lịch học và lịch thi lên Google Calendar với màu riêng theo môn, mẫu tiêu đề tuỳ chỉnh, theo dõi thay đổi nền, nhắc nhở thông minh và cảnh báo trùng lịch.

[Cài đặt](#cài-đặt) · [Lấy lịch học](#lấy-lịch-học) · [Đồng bộ lịch thi](#đồng-bộ-lịch-thi) · [Kết nối Google Calendar](#kết-nối-google-calendar) · [Màn hình E-Ink ESP32-S3](#màn-hình-e-ink-esp32-s3)

Đây là dự án cá nhân, không liên kết với TDTU hoặc Google. Ban đầu lấy cảm hứng từ [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions).

## Xem trước

Giao diện hiện tại với dữ liệu lịch học mẫu. Ảnh bên dưới dùng tiếng Việt; có thể chuyển ngôn ngữ trong Cài đặt.

<img src="docs/images/popup-vi.png" alt="Popup Miku tiếng Việt hiển thị tuần học, nút đồng bộ Google Calendar và tải file" width="320">

<details>
<summary>Xem trang Lấy lịch tự động</summary>

<img src="docs/images/collection-vi.png" alt="Trang Lấy lịch tự động tiếng Việt với danh sách tuần đã lấy, lịch theo ngày, xem trước thay đổi và đồng bộ Google Calendar" width="960">

</details>

<details>
<summary>Xem trang Cài đặt</summary>

<img src="docs/images/settings-vi.png" alt="Trang Cài đặt tiếng Việt với ngôn ngữ, hiệu ứng, màu môn học, bộ lọc và thông tin Google Calendar" width="960">

</details>

## Cài đặt

Tải gói ZIP cho trình duyệt từ [GitHub Releases](https://github.com/RyuuseiAkira/TDTU-Schedule-Exporter/releases/latest), rồi giải nén vào một thư mục cố định.

### Chrome / Edge

1. Tải gói **chrome.zip**, rồi mở `chrome://extensions` hoặc `edge://extensions`.
2. Bật **Developer mode**.
3. Bấm **Load unpacked**, chọn thư mục đã giải nén có file `manifest.json`.
4. Ghim extension lên thanh công cụ nếu muốn mở nhanh.

Sau khi cập nhật các file, bấm **Reload** trên thẻ extension.

### Firefox 140+

1. Tải và giải nén gói **firefox.zip**.
2. Mở `about:debugging#/runtime/this-firefox`, bấm **Load Temporary Add-on** và chọn file `manifest.json` đã giải nén.

Gói Firefox chưa được ký và chỉ cài được đến khi khởi động lại trình duyệt. Muốn cài lâu dài cần ký qua Mozilla.

## Lấy lịch học

Dùng nút chuyển chế độ **Tự động / Thủ công** ngay trên popup (hoặc nhấn phím tắt **`Alt+Shift+S`** ở bất kỳ tab nào để mở nhanh hoặc chuyển tới trang **Lấy lịch tự động**).

### Chế độ tự động (1–20 tuần & lịch thi)

Khi chọn **Tự động**, bấm **Bắt đầu** (hoặc nhấn `Alt+Shift+S`) để mở tab **Lấy lịch tự động** chuyên biệt. Nếu bạn đã đăng nhập sẵn trên TDTU, tiện ích sẽ đọc lịch nền ngay lập tức; nếu chưa, tiện ích mở Student Portal để bạn đăng nhập (hoặc tự động đăng nhập bằng khoá mã hoá nếu bạn đã bật) và tiếp tục tự động sau đó, kể cả khi gặp trang khảo sát chất lượng giảng dạy.

Trong giao diện này, bạn có thể:
- Chuyển nhanh giữa **Lịch học** (**1–20 tuần liên tiếp**, hỗ trợ trọn cả học kỳ) và **Lịch thi tự động** (Giữa kỳ, Cuối kỳ, Cuối kỳ lần 2), kèm bộ chọn **Học kỳ & Tuần bắt đầu** ngay trên thanh công cụ bên trái.
- Bật tuỳ chọn **Tự động kiểm tra lịch ngầm** (mỗi 6 / 12 / 24 giờ) trong **Cài đặt → Thu thập & Cổng SV** để phát hiện đổi phòng, GV báo vắng hoặc dạy bù âm thầm mà không làm gián đoạn tab đang xem.
- Tuỳ chỉnh giao diện **Tối / Sáng / Theo hệ thống**, **Chế độ tối giản** (ẩn linh vật và hiệu ứng nền), cùng **Mẫu tiêu đề & mô tả sự kiện tuỳ chỉnh** có xem trước trực tiếp trong **Cài đặt → Giao diện**.
- Dùng trình hướng dẫn 4 bước **Kết nối Google Calendar** kèm nút **Kiểm tra kết nối** để xác minh quyền ghi trước khi đồng bộ lần đầu.
- Chuyển đổi giữa chế độ xem **Danh sách** và **Lưới tuần** (phím tắt `G`, hoặc `[` / `]` để chuyển giữa các tuần).
- **Bấm vào bất kỳ ô lớp nào trong chế độ Lưới tuần** để mở **hộp chi tiết** xem giờ học, tiết, phòng và gợi ý toà nhà/tầng TDTU, nhóm, ghi chú cá nhân, nhãn trùng lịch/chênh lệch, cùng nút **Đổi màu** và **Bỏ qua buổi này** tại chỗ.
- Tìm nhanh bằng thanh **Lọc theo môn, mã môn hoặc phòng…**, lọc **Chỉ xem trùng lịch**, hoặc nhảy thẳng về tuần hiện tại bằng nút **Hôm nay**.
- Xem **Thống kê tải học trong tuần** (tổng giờ, số tiết, số ngày học, ngày đông nhất, khoảng trống dài), **Tìm khung giờ trống** (ngày trống và khung giờ trống ban ngày >= 90 phút từ Thứ 2–Thứ 7), và cảnh báo tự động khi **ca thi trùng giờ với lịch học**.
- Bấm trực tiếp vào chấm màu của bất kỳ môn nào để đổi màu ngay tại chỗ (giao diện cập nhật tức thì và chỉ đánh dấu các tuần bị ảnh hưởng để đồng bộ lại) hoặc bấm **Tự động gán màu** cho các môn chưa có màu.
- Bỏ qua từng buổi học riêng lẻ (**Bỏ qua buổi này**) và khôi phục lại bất cứ lúc nào từ thanh thông báo tuần hoặc trong Cài đặt.
- Bấm **Xem trước thay đổi** để kiểm tra số sự kiện sẽ tạo mới, cập nhật, giữ nguyên hay xoá kèm **chi tiết từng trường thay đổi** (`giờ`, `phòng`, `tên`, `ghi chú`, `màu`, `nhắc nhở`) và nhãn ngay trên từng thẻ (`Mới`, `Phòng: A → B`, `Đổi giờ`, v.v.) trước khi thay đổi Google Calendar. Khi lấy lại lịch học, các thay đổi mới (đổi phòng, `GV báo vắng`, `GV dạy bù`) cũng được tự động phát hiện và báo tóm tắt.
- Bấm **Đồng bộ tất cả các tuần** (có thể **Huỷ đồng bộ** giữa chừng) hoặc **Tải tất cả tuần…** / **Tải lịch thi…** để xuất `.ics`, `.csv`, hoặc **ảnh PNG thời khoá biểu 2x HiDPI** (giao diện **Tối / Sáng**, tự động mở rộng `T1–T12` hoặc `T1–T16` khi có ca tối).
- Tải lại trang trong cùng phiên trình duyệt (bộ nhớ tạm RAM 1 giờ) mà không phải đọc lại từ TDTU, hoặc bấm **Lấy lại lịch** để làm mới.

### Thông tin nhanh ngay trên popup

Khi trình duyệt đã lưu bản tạm lịch học hoặc lịch thi, popup sẽ hiển thị:
- Thẻ **Tiếp theo / Ca thi sắp tới** nổi bật lớp đang diễn ra hoặc sắp tới trong 7 ngày (theo giờ Việt Nam), mục mở rộng **Còn X tiết hôm nay**, và dòng **Thi kế tiếp** kèm đếm ngược **`D-N`** (`Hôm nay`, `Ngày mai`, `Còn X ngày`).
- **Cảnh báo thi ngày mai (`D-1`)** (huy hiệu `!` trên biểu tượng extension và biểu ngữ trên popup khi có ca thi hôm nay hoặc ngày mai) và **Cảnh báo lịch cũ** (huy hiệu `•` kèm nút **Làm mới** khi lịch đã lưu cũ hơn 3 hoặc 7 ngày).

### Chế độ thủ công (từng tuần / từng đợt thi)

Chuyển nút gạt trên popup sang **Thủ công** (hoặc tắt tự động trong **Cài đặt → Thu thập & Cổng SV**) để đọc từng trang đang mở:

**Chỉ lấy từ hôm nay** được bật mặc định và áp dụng cho lịch học lẫn lịch thi theo ngày ở Việt Nam. Các sự kiện cũ trên Google Calendar được giữ lại. Tắt tùy chọn này để lấy cả những buổi đã qua trên trang đang đọc.

1. Đăng nhập [Student Portal](https://stdportal.tdtu.edu.vn), mở **Thời khoá biểu / Timetable**.
2. Chọn tuần cần lấy trên trang TDTU.
3. Mở extension, bấm **Lấy lịch học**.
4. Mở mục **Lịch học** để kiểm tra các lớp (bạn cũng có thể bấm trực tiếp chấm màu môn học để đổi màu). Bấm **Tải lịch về máy…** rồi chọn **ICS**, **CSV** hoặc **PNG**, hoặc đồng bộ trực tiếp với Google Calendar.

| Lựa chọn | Kết quả | Cần thiết lập Google? |
|---|---|---|
| **Ứng dụng lịch (.ics)** | File để nhập vào Google Calendar, Apple Calendar hoặc Outlook (gồm múi giờ & nhắc nhở tuỳ chỉnh) | Không |
| **Bảng tính (.csv)** | File CSV chuẩn UTF-8 để mở bằng Excel hoặc Google Sheets (lịch học và lịch thi) | Không |
| **Ảnh thời khoá biểu (.png)** | Ảnh lịch tuần 2x HiDPI sẵn sàng in ấn (`2880×1920`, nền Tối/Sáng, tự co giãn T1–T12/T16) | Không |
| **Đồng bộ với Google Calendar** | Sự kiện trên lịch Google giữ màu môn, nhắc nhở riêng, ghi chú và gợi ý toà nhà | Có, làm một lần theo hướng dẫn bên dưới |

Bấm một ngày trên thanh tuần để xem các ca của riêng ngày đó, hoặc chọn **Cả tuần** để xem đầy đủ. Bộ lọc xem này không đổi nội dung xuất file hay đồng bộ: cả hai vẫn lấy toàn bộ tuần sau khi áp dụng bộ lọc môn học, buổi bỏ qua và báo vắng.

Extension chỉ đọc tuần đang hiển thị trên trang TDTU. Muốn lấy tuần khác, chuyển tuần trên trang rồi bấm **Làm mới**. Google Calendar không giữ màu theo môn khi nhập file ICS; muốn giữ màu, hãy dùng đồng bộ trực tiếp.

Giao diện mặc định là tiếng Anh. Đổi sang tiếng Việt tại **Settings → Appearance → Interface language → Tiếng Việt**.

## Đồng bộ lịch thi

Bạn có thể lấy tự động tất cả đợt thi ngay trong mục **Lịch thi tự động** của trang Lấy lịch tự động, hoặc lấy từng đợt thủ công từ popup:

1. Mở **Lịch thi / Exam Schedule** từ Cổng thông tin sinh viên TDTU.
2. Chọn học kỳ và đợt thi cần đọc.
3. Mở tiện ích, bấm **Lấy lịch thi** và kiểm tra các ca thi (kèm đếm ngược `D-N` và cảnh báo nếu trùng với lịch học đã lưu).
4. Bấm **Đồng bộ với Google Calendar**, hoặc bấm **Tải lịch thi về máy…** để xuất file `.ics` hoặc `.csv`.

Sự kiện dùng ngày thi, giờ bắt đầu, thời lượng và phòng thi trên cổng sinh viên. Ca thi cần có ngày, giờ bắt đầu và thời lượng hợp lệ để xuất hiện trong danh sách. Màu môn học, định dạng tiêu đề, nhắc nhở riêng theo môn hoặc mặc định ca thi, ghi chú cá nhân, gợi ý phòng thi và bộ lọc ẩn môn đều áp dụng cho lịch thi. Bạn cũng có thể tách riêng ca thi sang một **Calendar ID cho lịch thi** riêng biệt trong Cài đặt.

Khi đồng bộ lại cùng một học kỳ và đợt thi, tiện ích tự cập nhật ca thi thay đổi tại chỗ và dọn các ca thi đã bị xoá khỏi đợt đó mà không ảnh hưởng đến các đợt thi hay học kỳ khác.

## Kết nối Google Calendar

Lần đầu mất khoảng 10–15 phút. Bạn chỉ cần làm phần này nếu muốn đồng bộ trực tiếp; tải PNG, ICS hoặc CSV không cần thiết lập Google.

### Trước hết: cần lấy “key” nào?

Bạn cần **Google OAuth Client ID**, không phải API key. Giá trị đúng có dạng:

```text
123456789-example.apps.googleusercontent.com
```

Trong quá trình thiết lập, bạn sẽ sao chép hai giá trị qua lại:

| Giá trị | Sao chép từ đâu? | Dán vào đâu? |
|---|---|---|
| **Redirect URI** | Cài đặt extension → Kết nối Google Calendar | Google Cloud → OAuth client → Authorized redirect URIs |
| **Client ID** | Google Cloud → OAuth client | Cài đặt extension → Google OAuth Client ID |

Client ID dùng để nhận diện ứng dụng, không phải mật khẩu. Extension **không cần Client secret**. Tạm thời giữ **Calendar ID** là `primary`, hoặc dùng nút **Tạo lịch TDTU riêng** / **Chọn lịch Google** sau khi kết nối.

### 1. Sao chép Redirect URI của extension

Bấm bánh răng trong popup, kéo đến mục **Kết nối Google Calendar**, rồi dùng nút **Sao chép** ở ô **Redirect URI**. Giữ trang Cài đặt mở để dùng ở các bước sau.

Địa chỉ thường kết thúc bằng `.chromiumapp.org/` trên Chrome/Edge hoặc `.extensions.allizom.org/` trên Firefox. **Hãy sao chép địa chỉ thực tế trong Cài đặt; không tự gõ theo ví dụ.**

<img src="docs/images/calendar-setup-vi.png" alt="Cài đặt Google Calendar với Client ID đã ẩn, Calendar ID và Redirect URI mẫu cùng nút Sao chép" width="760">

*Ảnh minh hoạ: hãy sao chép Redirect URI từ bản cài đặt của chính bạn.*

### 2. Tạo dự án Google Cloud và bật Calendar API

1. Mở [Google Cloud Console](https://console.cloud.google.com/), đăng nhập tài khoản Google bạn muốn dùng cho lịch học.
2. Bấm ô chọn dự án ở đầu trang → **New project**. Đặt tên `TDTU Calendar`, rồi bấm **Create**.
3. Chọn dự án vừa tạo. Giữ nguyên dự án này trong tất cả bước trên Google Cloud bên dưới.
4. Vào **APIs & Services → Library**. Tìm **Google Calendar API**, mở kết quả và bấm **Enable**.

### 3. Cho phép tài khoản của bạn dùng thử ứng dụng

Mở **Google Auth Platform**. Nếu thấy **Get started**, hoàn thành thiết lập:

- **App name:** `TDTU Calendar`.
- **User support email / Contact information:** email của bạn.
- **Audience:** chọn **External** nếu dùng tài khoản Google cá nhân.

Sau đó vào **Audience → Test users → Add users**, thêm đúng email Google bạn sẽ dùng để đồng bộ và lưu lại. Giữ ứng dụng ở trạng thái **Testing**; không cần publish ứng dụng OAuth để dùng bằng tài khoản thử nghiệm của chính bạn.

Trong **Data Access → Add or remove scopes**, thêm quyền:

```text
https://www.googleapis.com/auth/calendar.events
```

Nếu sau này bạn dùng nút **Chọn lịch Google** hoặc **Tạo lịch TDTU riêng** trong Cài đặt, tiện ích sẽ chỉ xin thêm quyền `calendar.calendarlist.readonly` / `calendar.calendars` đúng lúc bạn bấm. Không có quyền nào truy cập Gmail hay Danh bạ.

> [!NOTE]
> Tên menu Google có thể khác giữa các tài khoản. Giao diện cũ dùng **APIs & Services → OAuth consent screen**. Hãy tìm các mục tương ứng: Audience, Test users và Scopes.

### 4. Tạo Client ID

1. Vào **Google Auth Platform → Clients → Create client**. Nếu dùng giao diện cũ, vào **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Ở **Application type**, chọn **Web application**. Dù đây là extension trình duyệt, bạn vẫn cần chọn loại này.
3. Đặt tên, ví dụ `TDTU browser`.
4. Tìm **Authorized redirect URIs → Add URI**. Dán Redirect URI đã sao chép ở bước 1, gồm cả dấu `/` cuối địa chỉ.
5. Để trống **Authorized JavaScript origins**; extension không yêu cầu điền mục này.
6. Bấm **Create**, rồi sao chép **Client ID** kết thúc bằng `.apps.googleusercontent.com`. Nếu đóng hộp thoại, bạn có thể mở lại client trong danh sách Clients để lấy giá trị này.

Nếu Google cũng hiện **Client secret**, bỏ qua mục đó. Không dán Client secret vào extension.

### 5. Dán Client ID vào extension

Quay lại **Cài đặt extension → Kết nối Google Calendar**:

- Dán giá trị vừa lấy vào ô **Google OAuth Client ID**. Bấm nút hình mắt để hiện hoặc ẩn nội dung.
- Giữ **Calendar ID** là `primary`, bấm **Tạo lịch TDTU riêng** để tạo nhanh lịch `TDTU Schedule` chỉ với 1 bấm, hoặc dùng **Chọn lịch Google** để chọn lịch có sẵn.
- Tuỳ chọn nhập thêm **Calendar ID cho lịch thi** nếu muốn tách riêng lịch thi khỏi lịch học hằng tuần.
- Chờ thông báo **Đã lưu**. Mọi thay đổi được lưu tự động.

**Dùng nhiều trình duyệt?** Sao chép Redirect URI từ từng bản cài đặt, rồi thêm tất cả vào **Authorized redirect URIs** của cùng một OAuth client. Sau đó có thể dùng chung Client ID đó cho các bản cài đặt. Nếu di chuyển thư mục extension trên Chrome/Edge, hãy sao chép lại Redirect URI và cập nhật Google Cloud nếu địa chỉ đã đổi.

### 6. Đồng bộ lần đầu

1. Mở thời khoá biểu TDTU và chọn tuần (hoặc dùng **Lấy lịch tự động** bằng nút **Bắt đầu** / `Alt+Shift+S`).
2. Kiểm tra lịch, rồi bấm **Đồng bộ tất cả các tuần** / **Đồng bộ với Google Calendar**.
3. Trong cửa sổ Google, chọn tài khoản đã thêm vào **Test users**, xem quyền được yêu cầu và đồng ý cấp quyền.
4. Nếu Google hiện **“Google hasn't verified this app”**, kiểm tra tên ứng dụng và tài khoản có khớp với dự án bạn vừa tạo không. Với ứng dụng thử nghiệm của chính bạn, đường dẫn tiếp tục thường là **Advanced → Go to [tên ứng dụng] (unsafe)**.
5. Popup có thể đóng khi cửa sổ đăng nhập mở ra. Đồng bộ vẫn chạy nền; mở lại extension để xem trạng thái.

Nếu cấu hình Google Cloud vừa thay đổi chưa có hiệu lực, chờ vài phút rồi thử lại.

## Cài đặt và cách đồng bộ hoạt động

Bấm bánh răng trong popup hoặc trang Lấy lịch để mở Cài đặt (**Schema v5**, tự động lưu qua 6 mục):

- **Giao diện:** Chọn English/Tiếng Việt, **định dạng tiêu đề sự kiện** (Tên tiếng Việt, Tên tiếng Anh khi có, hoặc `Mã môn · Tên tiếng Việt`), **nhắc trước ca học & ca thi** (mặc định lịch, không nhắc, hoặc trước 10/15/30/60 phút), **chế độ xem mặc định** (`Danh sách` hoặc `Lưới tuần`), **giao diện xuất ảnh PNG** (`Tối` hoặc `Sáng`), **gợi ý toà nhà & tầng (TDTU)** (`Bldg F · Fl 3`, `Online`), và hiệu ứng chuyển động (tôn trọng thiết lập giảm chuyển động của hệ thống).
- **Màu theo môn học:** Gán 11 màu Google Calendar theo mã môn (không phân biệt hoa/thường), thêm **ghi chú cá nhân** (tối đa 160 ký tự, đồng bộ vào mô tả sự kiện) và **nhắc nhở riêng cho từng môn**, lọc tìm nhanh môn học (khi > 4 môn), **Nhập từ lịch đã lưu** để kéo toàn bộ môn từ lịch tạm vào bảng màu, và tô màu nhanh bằng **Tự động gán màu** cùng các **Bộ bảng màu** (`Tương phản`, `Rực rỡ`, `Dịu mắt`).
- **Thu thập & Cổng SV:** Bật/tắt lấy lịch tự động (`Alt+Shift+S`), chọn **Số tuần cần lấy** (`1–20` tuần), cấu hình **Tự động đăng nhập Student Portal** có mã hoá (mặc định tắt — xem phần bảo mật bên dưới), và chọn ngưỡng **Cảnh báo lịch cũ** (`Tắt`, `Sau 3 ngày`, `Sau 7 ngày`).
- **Bộ lọc:** Ẩn lớp `GV báo vắng` (bật mặc định), bật/tắt **Chỉ lấy từ hôm nay** theo ngày Việt Nam, xem hoặc khôi phục từng buổi trong **Các buổi học đã bỏ qua**, và quản lý quy tắc **Môn muốn ẩn** (`000000` được ẩn mặc định).
- **Lịch Google:** OAuth Client ID, **Calendar ID** chính (**Chọn lịch Google** & **Tạo lịch TDTU riêng**), tuỳ chọn **Calendar ID cho lịch thi**, Redirect URI, **Quản lý sự kiện đã đồng bộ** (quét và xoá an toàn chỉ các sự kiện do extension tạo mà không đụng tới sự kiện cá nhân hay file ICS), và **Lịch sử đồng bộ** (lưu 10 lần đồng bộ/dọn lịch gần nhất).
- **Sao lưu & đặt lại:** Xuất hoặc nhập cài đặt ra file `.json` (tự động loại bỏ `clientId` và tắt `autoPortalLogin` khi xuất lẫn nhập), hoặc **Khôi phục mặc định** (xoá sạch cả thông tin đăng nhập Cổng SV đã lưu).

Đồng bộ dùng cập nhật `PATCH` không phá huỷ, nên nhắc nhở hoặc ghi chú bạn tự thêm trên Google Calendar vẫn được giữ nguyên (khi nhắc nhở để mặc định). Nếu một buổi học đổi giờ/phòng trong cùng tuần, tiện ích cập nhật trực tiếp sự kiện cũ thay vì xoá đi tạo mới. Các lớp trùng giờ có cảnh báo và vẫn có thể xuất hoặc đồng bộ.

## Tự động đăng nhập Student Portal (tuỳ chọn mã hoá)

Tính năng tự động đăng nhập Student Portal **mặc định tắt** và chỉ hoạt động khi bạn chủ động bật trong **Cài đặt → Thu thập & Cổng SV**, lúc tính năng Lấy lịch tự động gặp trang đăng nhập TDTU (`https://stdportal.tdtu.edu.vn/login*`):

- **Mã hoá cục bộ AES-GCM-256 (`lib/portal-vault.mjs`):** MSSV và mật khẩu được mã hoá bằng Web Crypto AES-GCM-256 với IV 96-bit ngẫu nhiên mỗi lần lưu. Bản mã hoá nằm trong `chrome.storage.local.portalVault`, **không bao giờ** đồng bộ lên đám mây hay xuất vào file sao lưu JSON.
- **Hai chế độ khoá:**
  - **Mã PIN khoá (khuyên dùng trên máy chung):** Tạo khoá 256-bit bằng **PBKDF2-SHA256 (310.000 vòng lặp)** và salt ngẫu nhiên 16 byte. Khi mở khoá, khoá phiên chỉ giữ trên RAM (`chrome.storage.session`) và tự xoá khi đóng trình duyệt hoặc khi bạn bấm **Khoá ngay**. Khi chạy lấy lịch lúc đang khoá, tiện ích mở hộp thoại nhập PIN kèm nút **Đăng nhập thủ công**.
  - **Tự động mở khoá (không đặt PIN):** Tạo `CryptoKey` AES-GCM-256 **không thể trích xuất (`extractable: false`)** lưu trong IndexedDB của tiện ích (`tdtu-portal-vault`).
- **Khoá nguồn trang, dừng khi có CAPTCHA/OTP & cầu chì chống khoá tài khoản:** Chỉ điền biểu mẫu trên trang cấp cao nhất có đúng nguồn `https://stdportal.tdtu.edu.vn/login*` và `form.action` trỏ về đúng `https://stdportal.tdtu.edu.vn`. Nếu phát hiện CAPTCHA (reCAPTCHA, hCaptcha, Turnstile, ảnh CAPTCHA) hoặc ô nhập mã OTP, tiện ích dừng ngay lập tức không điền gì cả và đưa tab lên trước để bạn tự xác minh. Nếu một lần tự đăng nhập báo lỗi hoặc quá thời gian chờ (`10s`), cầu chì chống khoá tài khoản sẽ tạm dừng auto-login ngay (chỉ 1 lần thử) cho tới khi bạn bấm **Tiếp tục tự động đăng nhập** hoặc tự đăng nhập thành công.
- **Mô hình đe doạ thực tế trên máy cá nhân:** Mã hoá cục bộ giúp mật khẩu không bị lộ dưới dạng văn bản thuần trong `storage.local` hay file sao lưu JSON, và chế độ PIN bảo vệ thông tin trên ổ đĩa khi đang khoá. Tuy nhiên, một khi đã mở khoá (hoặc ở chế độ tự động mở khoá không PIN), bất kỳ phần mềm nào có toàn quyền trên phiên đăng nhập hệ điều hành hoặc hồ sơ trình duyệt đang mở đều có thể truy cập bộ nhớ phiên hoặc ngữ cảnh trình duyệt. Hãy luôn đặt mã PIN trên máy dùng chung và xoá thông tin đã lưu khi không còn dùng.

## Xử lý lỗi thường gặp

| Hiện tượng | Cần kiểm tra |
|---|---|
| `redirect_uri_mismatch` | Sao chép Redirect URI từ Cài đặt của bản cài đặt hiện tại vào **Authorized redirect URIs**, không phải JavaScript origins. Giữ dấu `/` cuối địa chỉ. |
| `access_denied` hoặc ứng dụng chưa được xác minh | Dùng đúng tài khoản có trong **Audience → Test users**. Kiểm tra client và màn hình đồng ý thuộc cùng một dự án. |
| Calendar API chưa bật / HTTP 403 | Bật **Google Calendar API** trong dự án đã tạo Client ID. Chờ vài phút rồi thử lại. |
| Thiếu hoặc sai Client ID | Dùng giá trị kết thúc bằng `.apps.googleusercontent.com`, không dùng API key, Client secret, project ID hay Calendar ID. |
| HTTP 404 | Kiểm tra Calendar ID đích (hoặc Calendar ID lịch thi) và quyền chỉnh sửa của tài khoản. Thử `primary` để kiểm tra với lịch chính. |
| HTTP 401 | Bấm đồng bộ lại và hoàn thành đăng nhập Google. |
| Tự đăng nhập tạm dừng / thất bại | Kiểm tra MSSV & mật khẩu trong **Cài đặt → Thu thập & Cổng SV**, bấm **Tiếp tục tự động đăng nhập**, hoặc đăng nhập thủ công trên tab Cổng SV. |
| Thiếu môn hoặc lớp | Kiểm tra **Môn muốn ẩn**, **Các buổi học đã bỏ qua** và bộ lọc báo vắng. Xoá `000000` khỏi danh sách ẩn nếu muốn lấy lớp tiếng Anh dự kiến. |
| Mất màu sau khi nhập ICS | Dùng đồng bộ trực tiếp; Google không giữ màu theo sự kiện từ file ICS. |
| Không tìm thấy lớp | Chờ trang thời khoá biểu tải xong, rồi thử lại tại trang lịch theo tuần. |
| Không tìm thấy ca thi | Kiểm tra học kỳ và đợt thi đã chọn có ca thi đủ ngày, giờ bắt đầu và thời lượng, rồi bấm **Làm mới**. |

## Quyền hạn, dữ liệu và giới hạn

Tiện ích lưu tuỳ chọn, bản tạm lịch học/lịch thi, lịch sử đồng bộ (10 lần gần nhất) và thông tin đăng nhập cổng SV đã mã hoá (nếu bật) cục bộ trong trình duyệt (`chrome.storage.local`), không có máy chủ ứng dụng riêng. Access token Google, khoá phiên PIN đã mở và bản tạm thu thập nhiều tuần chỉ nằm trên RAM (`chrome.storage.session`, tự xoá khi đóng trình duyệt) và không bao giờ ghi ra ổ đĩa. Có thể thu hồi quyền Google bất cứ lúc nào tại [trang kết nối của tài khoản Google](https://myaccount.google.com/permissions).

Các quyền trong manifest:
- `activeTab` & `scripting`: chỉ đọc DOM lịch học/lịch thi hoặc điền đăng nhập Cổng SV khi người dùng chủ động chạy thao tác trên các trang TDTU.
- `storage`: lưu cài đặt, bộ nhớ tạm lịch và lịch sử đồng bộ cục bộ (`storage.local` + `storage.session` chỉ trên RAM).
- `identity`: thực hiện đăng nhập OAuth2 Google qua `launchWebAuthFlow`.
- `alarms` (quyền chạy ngầm MV3): kích hoạt kiểm tra cục bộ mỗi 6 giờ (`tdtu-freshness-check`) để cập nhật huy hiệu trên thanh công cụ khi lịch đã lưu bị cũ (`•`) hoặc có ca thi hôm nay/ngày mai (`!`). Không thực hiện bất kỳ kết nối mạng nào.

Nếu TDTU thay đổi cấu trúc trang, phần đọc lịch có thể cần cập nhật. Mặc định sự kiện dùng nhắc nhở của lịch đích trừ khi bạn chọn thời gian nhắc chung hoặc nhắc riêng cho từng môn trong Cài đặt.

## Build và phát hành

Chạy `node build.js` trong thư mục mã nguồn để build và tự động kiểm tra tính toàn vẹn của `dist/chrome` và `dist/firefox` (kiểm tra liên kết file HTML/CSS/ESM, quy tắc CSP nghiêm ngặt cấm `<script>` nội tuyến / thuộc tính `on*=`, và đối chiếu nhãn phiên bản `.version`). Nếu cần đổi ID tiện ích Firefox trước khi thiết lập Google Calendar (vì ID quyết định Redirect URI), đặt biến môi trường `TDTU_GECKO_ID` hoặc sửa `GECKO_ID` trong `build.js`.

Xem tài liệu kiến trúc kỹ thuật, Schema v5, cơ chế đồng bộ, thiết kế bảo mật khoá đăng nhập và lệnh chạy test cục bộ tại [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

GitHub Actions chạy kiểm thử và build cả hai gói khi có pull request hoặc thay đổi được đẩy lên `main` hay `dev`. Để phát hành, cập nhật phiên bản trong `manifest.json` và các nhãn `.version` (`popup.html`, `collection.html` — được `build.js` kiểm tra tự động), rồi đẩy tag có chú thích tương ứng, ví dụ `v2.0.0`, từ nhánh `main`. Nội dung chú thích trở thành ghi chú phát hành. Workflow đăng hai gói ZIP và file `SHA256SUMS.txt`.

## Màn hình E-Ink ESP32-S3

Firmware độc lập đi kèm (`v2.1.0`, trong thư mục [`firmware/`](firmware/)) giúp hiển thị lịch học và lịch thi TDTU trên màn hình giấy điện tử 4.2" đơn sắc. Thiết bị gọi trực tiếp `mobile-api.tdtu.edu.vn` qua HTTPS đã xác thực — không cần Docker hay máy chủ trung gian.

<p align="center">
  <img src="docs/agenda-preview.png" alt="Giao diện Agenda đơn sắc 400x300 trên màn hình E-Ink ESP32-S3 hiển thị lịch học và lịch thi TDTU" width="400">
</p>

- **Linh kiện:** Mạch ESP32-S3-N16R8 (`esp32-s3-devkitc-1`, flash 16 MB QIO / PSRAM 8 MB OPI), màn hình SPI E-Paper 4.2" 400×300 (mặc định `GDEY042T81` / SSD1683 với `GxEPD2_420_GDEY042T81`, hoặc Rev2.1 cũ với `GxEPD2_420`), 8 dây Dupont và cáp dữ liệu USB-C.
- **Đấu nối SPI mặc định:** `SCK=12`, `MOSI=11`, `CS=10`, `DC=9`, `RST=8`, `BUSY=7`, `VCC=3.3V`, `GND=GND`. Dùng nút `BOOT` có sẵn (`GPIO 0`) và đèn LED RGB WS2812 (`GPIO 48`, hoặc `38` trên một số bản v1.1).
- **Bắt đầu nhanh:**
  1. Sao chép `firmware/src/config.example.h` thành `firmware/src/config.h` (nếu dùng Arduino IDE: `firmware/tdtu_eink/config.h`).
  2. Nạp firmware bằng lệnh `pio run -d firmware -t upload`.
  3. Kết nối Wi-Fi WPA2 `TDTU-EInk-Setup` (mật khẩu hiển thị trên màn hình), mở `http://192.168.1.1/`, đăng nhập với tên `admin` và cùng mật khẩu 8 ký tự đó.
  4. Nhấn nhanh `BOOT` để chuyển đổi **Agenda** / **Weekly**, nhấn giữ `BOOT` (`>= 800 ms`, LED xanh dương) để mở Menu cài đặt 12 mục, hoặc giữ `>= 5 s` để mở lại Setup AP.

Xem hướng dẫn chi tiết về đấu nối, cấu hình, giao diện Web, Menu cài đặt, kiểm thử native và Arduino IDE tại **[firmware/README.vn.md](firmware/README.vn.md)** (English: [firmware/README.md](firmware/README.md)).

## Giấy phép

[MIT](LICENSE) cho extension và mã nguồn `firmware/` của dự án. Các phiên bản extension đầu tiên dựa trên [MinhQuan06/TDTU-extensions](https://github.com/MinhQuan06/TDTU-extensions) (MIT). Bản nhị phân firmware ESP32 đã biên dịch liên kết với `GxEPD2` (GPL-3.0); xem bảng giấy phép đầy đủ tại [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#third-party-licensing).
