# VNGUESSR — Đoán Địa Điểm Việt Nam (Chơi đơn & Multiplayer)

Nâng cấp từ mã nguồn mở [**luuvanduc1999/viguessr**](https://github.com/luuvanduc1999/viguessr) (tác giả: Đức Lưu Văn).

## Tính năng
- **Trang chủ Split-Screen:** Chia đôi trực tiếp giữa **Chơi đơn** và **Chơi Multiplayer**, tông màu xanh dương nhạt, hỗ trợ đầy đủ tiếng Việt (`Chakra Petch` + `Be Vietnam Pro`).
- **Chế độ Chọn Quận:** Ngoài chọn Thành phố, có thể chọn cụ thể từng Quận (Hà Nội, TP.HCM, Đà Nẵng, Hải Phòng, Huế, Nam Định); hệ thống chỉ lấy ảnh 360° bên trong ranh giới quận, làm tối phần ngoài quận và khóa vùng chọn trên bản đồ.
- **Multiplayer Realtime:**
  - **Party Room (2–16 người)** & **1v1 Duels (6000 HP, nhân sát thương x1.5+ từ vòng 5, đếm ngược 15s)**.
  - **Đồng bộ tải bản đồ (`ROUND_PREPARING`):** Cả phòng chờ nhau tải xong ảnh 360° mới bắt đầu đếm giờ (kèm timeout an toàn 20 giây).
  - **Minimap phóng to 3 mức:** Nhỏ / Vừa / Toàn chiều ngang giống GeoGuessr (phím tắt `M`).
- **Tối ưu chịu tải (100–1.000 CCU):** Pano Pool Cache, ưu tiên ảnh `thumb_2048_url`, rate-limit chống spam kết nối/tạo phòng/chat, dùng map tile OpenStreetMap (hỗ trợ đổi qua `MAP_TILE_URL`).

## Biến môi trường tùy chọn (Production)
- `MAPILLARY_TOKEN`: Mapillary Access Token riêng của bạn (khuyến nghị khi mở public).
- `MAP_TILE_URL`: URL map tile tùy chọn (mặc định `https://tile.openstreetmap.org/{z}/{x}/{y}.png`).
- `ALLOWED_ORIGINS`: Danh sách domain được phép kết nối WebSocket (cách nhau bởi dấu phẩy).
- `PORT`: Cổng chạy server (mặc định `3000`).

## Chạy local & kiểm thử

```powershell
npm install
npm test
npm start
```
