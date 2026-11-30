# ViGuessr Multiplayer (Party Room & 1v1 Duels)

Phiên bản nâng cấp Multiplayer realtime từ mã nguồn mở chính chủ [**luuvanduc1999/viguessr**](https://github.com/luuvanduc1999/viguessr) (tác giả: Đức Lưu Văn), giữ nguyên cơ chế ảnh 360° **Mapillary + PhotoSphereViewer** và bản đồ **Leaflet / OpenStreetMap**.

## Tính năng mới
- **Chơi đơn (Singleplayer):** Giữ nguyên toàn bộ luồng gốc tại `index.html` và `game.html?location=HN`.
- **Party Room (2–16 người):** Tạo phòng lấy mã 6 ký tự / link mời, chọn khu vực (`HN`, `TPHCM`, `DN`, `HUE`, `HP`, `ND`, hoặc `Toàn Việt Nam`), tùy chỉnh số vòng & thời gian, bảng điểm từng vòng và tổng kết chung cuộc.
- **1v1 Duels (Đấu tay đôi chuẩn GeoGuessr):**
  - Máu khởi điểm `6000 HP` (có thể chọn `4000 / 6000 / 10000 HP`).
  - Người đầu tiên chốt đáp án kích hoạt đồng hồ đếm ngược **15 giây** cho đối thủ.
  - Từ vòng 5 trở đi tăng hệ số nhân sát thương (`x1.5`, `x2.0`, `x2.5`, ...).
- **Chống gian lận cơ bản:** Server gọi Mapillary và giữ kín tọa độ đáp án (`lat, lng`) cho tới khi vòng kết thúc.

## Chạy trên máy cá nhân (Local)

```powershell
npm install
npm start
```

Mở trình duyệt tại: `http://localhost:3000/multiplayer.html`  
(Có thể mở nhiều tab hoặc các thiết bị cùng mạng Wi-Fi để test chơi cùng nhau.)

Chạy kiểm thử tự động:

```powershell
npm test
```

## Deploy miễn phí (0đ) lên Render để chơi online với bạn bè
1. Đẩy thư mục dự án này lên một repository GitHub của bạn.
2. Đăng nhập [Render.com](https://render.com) bằng GitHub → chọn **New +** → **Blueprint** (hoặc **Web Service**).
3. Chọn repo vừa tạo — Render sẽ tự đọc `render.yaml` (`npm install` / `npm start`, gói **Free**).
4. Đợi ~1–2 phút deploy xong, Render sẽ cấp link dạng `https://viguessr-multiplayer.onrender.com/multiplayer.html`.
5. Gửi link đó cho bạn bè để tạo phòng và chơi cùng nhau!

> **Lưu ý gói Free của Render:** Nếu không có ai chơi trong 15 phút, server sẽ tự tạm nghỉ để tiết kiệm tài nguyên; lượt mở lại đầu tiên sẽ mất ~30–50 giây để server khởi động lại, sau đó chơi mượt bình thường.
