# YouTube Automation Agent + LumReels

Một ứng dụng chạy trên máy của bạn để làm video và đăng lên YouTube: AI viết kịch bản, [LumReels](https://github.com/TBROS68/lumreels) dựng video, rồi ứng dụng xếp lịch và tải lên kênh.

## Cài đặt tự động

File cài tự thêm Node.js, FFmpeg, Chrome, Git, Python và giọng đọc nếu máy thiếu, tạo biểu tượng **Kenh Video** rồi mở ứng dụng. Cần khoảng 5 GB trống.

**Windows 10/11:** bấm chuột phải vào [KenhVideo-Setup.cmd](https://raw.githubusercontent.com/TBROS68/youtube-automation-agent/master/install/KenhVideo-Setup.cmd), chọn **Save link as**, rồi bấm đúp file vừa tải. File này chép sang máy khác dùng được luôn. Nếu Windows hiện cảnh báo SmartScreen, bấm **More info**, rồi **Run anyway**.

**macOS** (cần có [Homebrew](https://brew.sh)) **và Linux:** mở Terminal và chạy

```bash
curl -fsSL https://raw.githubusercontent.com/TBROS68/youtube-automation-agent/master/install/install.sh | bash
```

**Cập nhật:** tắt ứng dụng rồi chạy lại file cài. Video, lịch đăng và cài đặt được giữ nguyên.

Biểu tượng **Kenh Video** mở ứng dụng và chạy luôn worker đăng bài ở nền, không cần mở thêm cửa sổ. Đóng cửa sổ của ứng dụng là tắt cả hai.

File cài tạo `.env` và `studio/.env` từ file mẫu nếu chưa có. Chạy lại để cập nhật không ghi đè hai file này.

**Chuyển sang máy khác:** mỗi máy có video, lịch đăng, khoá AI và kết nối YouTube riêng. File cài không mang theo những thứ này.

**Gỡ:** xoá biểu tượng và thư mục `%LOCALAPPDATA%\KenhVideo` (Windows) hoặc `~/.kenh-video` (macOS, Linux). Video đã làm nằm trong đó, hãy chép ra trước.

## Xưởng video tự động (factory) và MCP cho agent

Các trang của factory: `/factory/accounts` (tài khoản, ngách, profile aliasmode), `/factory/approval` (duyệt), `/factory/schedule` (lịch), `/factory/errors` (lỗi, video cần kiểm), `/factory/insights` (báo cáo top hook, style, chủ đề theo ngách và nền tảng), `/factory/settings` (khoá zernio, aliasmode).

Ngách có sẵn: `crypto-defi` và `ai-tools`. Gắn ngách cho tài khoản bằng `nicheId`.

Khoá lấy ý tưởng từ X: thêm `X_BEARER_TOKEN=...` vào `.env`. Chưa có khoá thì không lấy được trend từ X.

Số liệu giả (fake=1) chỉ được dùng để chọn video khi đặt `FACTORY_DEMO=1`, và không bao giờ cho tài khoản bật đăng tự động. Video tạo theo số liệu giả có nhãn `basedOnFakeData: true`.

**MCP cho agent.** `npm run factory:mcp` chạy MCP server qua stdio, dùng chung dữ liệu với ứng dụng (`data/factory.db`). Không cần mở ứng dụng trước: agent tự bật server khi kết nối. Các tool: `list_accounts`, `add_account`, `list_niches`, `upsert_niche`, `list_ideas`, `collect_ideas`, `generate_batch`, `list_pending`, `approve`, `reject`, `schedule_view`, `list_errors`, `retry`, `metrics_report`, `top_performers`.

Nối vào Grok Bot (hoặc Claude Desktop, Cursor): thêm một MCP server kiểu stdio với lệnh dưới đây.

- Linux/macOS, lệnh: `node`, tham số: `/home/<tên bạn>/.kenh-video/app/src/factory/mcp/server.js`
- Windows, lệnh: `node`, tham số: `C:\Users\<tên bạn>\AppData\Local\KenhVideo\app\src\factory\mcp\server.js`

Nếu agent chạy trên máy khác với máy cài ứng dụng thì nó không gọi được server này, vì stdio chỉ chạy trên cùng máy.

Cấu hình dạng file (Claude Desktop):

```json
{
  "mcpServers": {
    "kenh-video-factory": {
      "command": "node",
      "args": ["/home/<tên bạn>/.kenh-video/app/src/factory/mcp/server.js"]
    }
  }
}
```

## Cài thủ công

Cần Node.js 22 trở lên, FFmpeg, Google Chrome, và Python với `pip install vieneu edge-tts` nếu muốn video có lời.

```bash
git clone https://github.com/TBROS68/youtube-automation-agent.git
cd youtube-automation-agent
npm install
npm start
```

Mở <http://localhost:3456>. Muốn đổi cổng thì chép `.env.example` thành `.env` rồi sửa `PORT`.

## Dùng lần đầu

1. **Cài AI.** Mở **Xưởng video**, chọn **Kiểm tra máy**, rồi dán khoá (Anthropic, OpenRouter, Gemini, DeepSeek), dùng Ollama trên máy, hoặc đăng nhập Claude Code. Trang Kênh dùng chung cài đặt này.
2. **Kết nối YouTube.** Ở trang **Kênh**, bấm **Kết nối YouTube** và làm theo các bước trong hộp thoại.
3. **Điền Cài đặt kênh**: tên kênh, kênh nói về gì, ngôn ngữ, dạng video.
4. Gõ chủ đề, bấm **Làm video**, xem lại rồi **Xếp lịch đăng**.

Video đăng ở chế độ **riêng tư** cho tới khi bạn đổi trong Cài đặt kênh hoặc lúc xếp lịch.

## Có gì

**Trang Kênh** (`/`)

- Từ chủ đề ra video: kịch bản, mô tả, thẻ, ảnh bìa, phụ đề. Để trống chủ đề thì AI tự nghĩ theo nội dung kênh.
- Đưa video có sẵn trong xưởng vào kênh: video dựng từ mẫu, clip đã edit, reel cắt từ video dài.
- Lịch đăng: đổi giờ, tạm dừng, đăng ngay, đăng lại khi lỗi.
- Tự làm một video mỗi sáng lúc 6 giờ. Mặc định **tắt**, vì mỗi video có thể tốn tiền AI.

**Xưởng video** (`/studio`) là toàn bộ LumReels: dựng từ mẫu, edit clip, cắt video dài thành reel, video bán hàng, đăng mạng xã hội. Hướng dẫn riêng ở [studio/README.vi.md](studio/README.vi.md).

Ứng dụng phải đang chạy thì video mới lên đúng giờ. Video quá giờ sẽ đăng khi mở lại ứng dụng.

## Cài đặt trong `.env`

Tất cả đều không bắt buộc.

| Tên | Ý nghĩa |
| --- | --- |
| `PORT` | Cổng của ứng dụng, mặc định `3456` |
| `AI_PROVIDER` | `auto` (mặc định), `openai` hoặc `studio`. `auto` dùng OpenAI nếu có khoá, không thì dùng AI cài trong xưởng |
| `OPENAI_API_KEY` | Viết kịch bản bằng OpenAI. Cũng dùng cho ảnh và giọng của video slideshow |
| `VIDEO_RENDERER` | `auto` (mặc định), `studio` hoặc `slideshow`. `auto` dùng LumReels, không được thì làm slideshow |
| `CONTENT_LANGUAGE` | `vi` (mặc định) hoặc `en` |
| `STUDIO_PORT` | Cổng nội bộ của LumReels, mặc định `4400` |

## An toàn

- Ứng dụng chỉ mở được từ chính máy đang chạy nó. Máy khác trong mạng và trang web khác không gọi vào được.
- Mã YouTube nằm trong `config/`, khoá AI nằm trong thư mục `.lumreels` của người dùng. Cả hai không vào git.

## Khi gặp lỗi

| Hiện tượng | Cách xử lý |
| --- | --- |
| Port is in use | Đổi `PORT` trong `.env` |
| Xưởng video chưa sẵn sàng | Chạy `npm run studio:install` rồi khởi động lại |
| Video không có lời đọc | Chạy lại file cài, hoặc cài giọng đọc như phần Cài thủ công, rồi khởi động lại |
| Phải đăng nhập YouTube lại sau 7 ngày | Dự án Google Cloud đang ở chế độ Testing. Chuyển sang Production trong phần OAuth |

## Cho người sửa mã

```
index.js            máy chủ, một địa chỉ cho cả hai phần
agents/             chủ đề, kịch bản, SEO, ảnh bìa, sản xuất, đăng, thống kê
utils/studio.js     chạy LumReels và gọi API của nó
utils/studio-proxy.js  đưa LumReels lên cùng địa chỉ, chặn truy cập từ ngoài
dashboard/          trang Kênh
install/            file cài cho Windows, macOS, Linux
studio/             LumReels, giữ nguyên bản gốc
```

Chạy kiểm thử: `npm run test:all`.

Không sửa mã trong `studio/`, để lấy bản LumReels mới bằng:

```bash
git subtree pull --prefix=studio https://github.com/TBROS68/lumreels main --squash
npm run studio:install
```

## Giấy phép

MIT. Phần kênh phát triển từ [darkzOGx/youtube-automation-agent](https://github.com/darkzOGx/youtube-automation-agent). LumReels: MIT, © Lumtek, xem [studio/LICENSE](studio/LICENSE) và [studio/THIRD_PARTY_NOTICES.md](studio/THIRD_PARTY_NOTICES.md).
