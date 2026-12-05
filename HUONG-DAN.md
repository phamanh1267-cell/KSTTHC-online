# Đưa KSTTHC lên mạng — miễn phí, không cần thẻ, dữ liệu lưu trên đám mây

Kiến trúc: **trang web tĩnh** (Cloudflare Pages / Netlify) ⇄ **Supabase Free** (cơ sở dữ liệu + tài khoản + tệp đính kèm).
Máy tại Việt Nam chạy **worker** để đọc cổng Ninh Bình (máy chủ nước ngoài bị chặn) rồi đẩy kết quả lên Supabase.

Cần có: Node.js 18+ trên máy Windows của bạn; tài khoản email. **Không cần thẻ thanh toán ở bất kỳ bước nào.**

## Bước 1. Tạo máy chủ dữ liệu (Supabase)
1. Vào https://supabase.com → Sign up → **New project**.
2. Đặt tên (ví dụ `kstthc`), tạo *Database password* (lưu lại), Region: **Southeast Asia (Singapore)**, Plan **Free** → Create.
3. Chờ 1–2 phút cho dự án khởi tạo.

## Bước 2. Tạo bảng và các hàm bảo mật
1. Menu trái → **SQL Editor** → **New query**.
2. Mở file `schema.sql`, sao chép TOÀN BỘ nội dung, dán vào, bấm **Run**. Kết quả báo *Success*.
   (Chạy lại nhiều lần vẫn an toàn.)

## Bước 3. Lấy 2 loại khóa
Vào **Project Settings → API** (hoặc **API Keys**):
- **Project URL** (dạng `https://abcd1234.supabase.co`).
- **Khóa công khai**: *publishable key* (`sb_publishable_…`) hoặc *anon key* → dán vào `index.html` (Bước 5).
- **Khóa bí mật**: *secret key* (`sb_secret_…`) hoặc *service_role key* → chỉ dùng trong file `cloud.env` trên máy bạn. **Không bao giờ đưa vào index.html hay GitHub.**

## Bước 4. Nạp dữ liệu cũ (dulieu.db)
1. Đặt `dulieu.db` vào thư mục bộ mã này.
2. Sao chép `cloud.env.example` → `cloud.env`, điền `SUPABASE_URL` và `SUPABASE_SECRET_KEY`.
3. Mở PowerShell tại thư mục này, chạy:
   ```
   node migrate.js dulieu.db
   ```
   Kết quả đúng: 2 tài khoản, 338 TTHC, 17 tệp đính kèm, 20 dòng nhật ký. Chạy lại không tạo trùng.
   Mật khẩu cũ được **băm** và mọi người **phải đổi mật khẩu** khi đăng nhập lần đầu.
4. Chưa có dữ liệu cũ? Tạo Admin trong SQL Editor:
   `select kstthc_create_admin('admin','Quản trị viên','MatKhauManh#2026');`

## Bước 5. Cấu hình trang web
Mở `index.html` bằng Notepad, tìm chữ `SỬA 2 DÒNG`, điền:
```js
const CLOUD = {
  url: 'https://abcd1234.supabase.co',
  key: 'sb_publishable_xxxxxxxx'
};
```

## Bước 6. Đưa trang lên Netlify
Phiên bản hiện tại có **Netlify Functions** để lấy danh sách quyết định và PDF mới nhất. Vì vậy cần kết nối kho Git của dự án với Netlify và triển khai từ kho mã; thao tác kéo thả riêng `index.html` không đưa các Functions lên mạng.
1. Trong Netlify chọn **Add new project → Import an existing project** và kết nối kho Git.
2. Để Netlify đọc `netlify.toml`: lệnh build là `mkdir -p dist && cp index.html dist/index.html`, thư mục xuất bản là `dist`, thư mục Functions là `netlify/functions`.
3. Bấm **Deploy**. Cấu hình chỉ xuất bản `index.html`; các file `dulieu.db`, `cloud.env` và script quản trị không được đưa vào website.

Muốn cập nhật trang, đẩy thay đổi lên nhánh Git Netlify đang theo dõi để tự triển khai lại. Nếu tài khoản Netlify cho phép chọn vùng Functions, chọn Singapore để gần nguồn Việt Nam hơn; nếu cổng tỉnh chặn Netlify, hệ thống tự dùng dữ liệu gần nhất worker đã đồng bộ trên Supabase.

## Bước 7. Kiểm tra
1. Mở địa chỉ vừa nhận → đăng nhập Admin → đổi mật khẩu.
2. Thêm/sửa một TTHC, đính kèm 1 PDF; góc trái dưới hiện **“✓ Đã lưu lên máy chủ”**.
3. Đóng trình duyệt, mở lại bằng máy/trình duyệt khác → dữ liệu vẫn còn.

## Bước 8. Rà soát theo yêu cầu trên web hoặc Windows
- Trên web, bấm **Rà soát ngay** để Netlify truy vấn cổng tỉnh. Nếu Netlify không truy cập được nguồn, trang hiển thị bản gần nhất mà worker đã đồng bộ lên Supabase.
- Để làm mới dữ liệu dự phòng, chạy `node decision-monitor-worker.js` trên máy tại Việt Nam. Worker chạy một lượt rồi thoát.
- Để bấm **Run** trong Windows Task Scheduler, đặt các tệp worker, `server.js`, `cloud-lib.js`, `cloud.env` và script PowerShell cùng thư mục rồi chạy lại `setup-decision-monitor.ps1`. Script thay tác vụ cũ bằng tác vụ không có lịch tự chạy. Chọn **KSTTHC Decision Monitor → Run** khi cần. Dùng `stop-decision-monitor.ps1` nếu muốn gỡ tác vụ Windows.
- Nút trên website gọi Netlify. Sau khi worker đồng bộ, có thể bấm lại **Rà soát ngay** để tải dữ liệu mới.

Sau khi cập nhật phiên bản, chạy lại toàn bộ `schema.sql` trong Supabase SQL Editor để tạo RPC `kstthc_decision_feed` dùng cho đường dự phòng. Script an toàn khi chạy lại.

## Bước 9. Sao lưu và phòng sự cố
- Admin bấm **Sao lưu dữ liệu** trong ứng dụng, hoặc chạy `node backup.js` (đầy đủ hơn) mỗi tuần. File chứa mã băm mật khẩu: cất kín.
- Khôi phục: `node migrate.js ten-file-sao-luu.json`.
- Gói Free của Supabase có thể **tạm dừng dự án khi nhiều ngày không hoạt động**; nếu dự án bị dừng: vào Dashboard → *Restore project*.

## Thay đổi so với bản cũ
- Đăng nhập và phân quyền do **máy chủ** kiểm tra; mật khẩu băm bcrypt; trình duyệt không còn tải về mật khẩu của người khác. Thành viên chỉ thấy tài khoản của mình, không thấy nhật ký.
- Không còn mật khẩu mặc định cố định trong mã: Admin reset/tạo tài khoản sẽ nhận **mật khẩu tạm ngẫu nhiên** (hộp thoại hiện để sao chép).
- Đăng ký cần mật khẩu ≥ 8 ký tự; sai 8 lần/15 phút bị khóa tạm.
- Tệp đính kèm tối đa 6 MB/tệp, 20 MB/TTHC; tải về khi bấm vào tên tệp. Bản trước lưu trùng mỗi PDF hai lần (`attachment` và `attachments`) — nay chỉ một.
- Lưu theo từng dòng thay đổi (không ghi đè cả cơ sở dữ liệu); trang tự làm mới dữ liệu mỗi ~2 phút khi rảnh. Hai người sửa **cùng một TTHC** cùng lúc thì lần lưu sau thắng.
- Bỏ phần ghi file cục bộ (File System Access) và nút khôi phục từ file trong giao diện; dùng `migrate.js`.
- Sửa lỗi cũ: khi chưa nhập khóa Gemini, nút phân tích gọi `showPage('ai')` (trang không tồn tại) — nay chuyển đúng sang “Trợ lý AI”.

## Giới hạn cần biết
- Hạn mức miễn phí (dung lượng, băng thông, quy tắc tạm dừng) có thể thay đổi — kiểm tra supabase.com/pricing.
- Khóa Gemini vẫn lưu riêng trong từng trình duyệt (không lên máy chủ).
- Khi Netlify không tải được PDF, chức năng phân tích dùng PDF worker đã đồng bộ trên Supabase nếu có.
- Trên Netlify, một lượt phân tích văn bản tự tải tối đa 4 MB PDF để nằm trong giới hạn payload của Functions; PDF lớn hơn có thể dùng bản worker đã đồng bộ.
