# Mic to Mindmap

Ứng dụng **nói → văn bản → tóm tắt → sơ đồ tư duy**, tự động từ đầu đến cuối và **không cần AI**: không cần cài Whisper, Ollama hay máy chủ nào. Bấm ghi, nói, bấm dừng là có bản tóm tắt và sơ đồ tư duy. Ai có máy tính chạy AI local thì nối thêm vào để kết quả tốt hơn, và ứng dụng vẫn **học thói quen của bạn** qua mỗi lần dùng.

## Tính năng

- 🎙 **Nói là ra chữ**: văn bản hiện ngay trong lúc nói nhờ bộ nhận dạng giọng nói có sẵn của điện thoại hoặc trình duyệt (tiếng Việt, tiếng Anh). Bản cài PWA có thêm bộ nhận dạng tiếng Việt chạy ngay trong trang: iPhone dùng nó, không cần mạng sau lần tải đầu. Có tạm dừng/tiếp tục, đồng hồ, tự nghe lại khi bộ nhận dạng ngắt quãng.
- ✨ **Tự tóm tắt, không cần AI**: một bộ máy thuật toán rút ý chính, quyết định, việc cần làm (việc gì / ai / hạn nào), từ khóa và đặt luôn tiêu đề. Bản xem trước cập nhật ngay khi bạn còn đang nói.
- 🧠 **Tự vẽ sơ đồ tư duy theo mạch người nói** (SVG tương tác): bài nói được chia thành từng ý theo thứ tự nói, dựa vào quãng dừng dài, lời dẫn ("tiếp theo", "về phần…") và chỗ đổi từ vựng; mỗi ý là một nhánh, ý con chỉ lấy trong đúng đoạn đó; thêm nhánh Quyết định, nhánh Việc cần làm; kéo/zoom (chuột, một ngón, chụm hai ngón), thu gọn nhánh, sửa chữ, thêm/xóa nút, xuất SVG/PNG, xuất biên bản Markdown.
- 📱 **Chạy độc lập trên điện thoại**: app Android/iOS tự xử lý và lưu mọi thứ ngay trên máy, không cần máy chủ, không cần mạng LAN.
- 📂 **Nhập bản ghi âm có sẵn** (m4a, mp3, wav, aac, ogg, amr...): file được chuyển thành văn bản rồi tự tóm tắt và vẽ sơ đồ tư duy, vẫn không cần AI. App điện thoại dùng bộ nhận dạng của máy (Android 13 trở lên, iPhone); bản PWA trên iPhone tự nhận dạng ngay trong trang; trình duyệt Chrome/Edge bản mới "nghe" file trong im lặng; máy chủ có Whisper thì Whisper làm. File được lưu kèm để nghe lại.
- 📝 Nhận cả **văn bản dán tay**.
- 📈 **Học dần**: tự sửa thuật ngữ bạn hay phải sửa, tóm tắt đúng cỡ bạn hay giữ, tìm lại nội dung trong các bản ghi cũ.
- 🤖 **AI local là tùy chọn**: có [faster-whisper](https://github.com/SYSTRAN/faster-whisper) thì máy chủ nhận dạng lại từ file ghi âm cho chính xác hơn; có [Ollama](https://ollama.com) thì LLM viết tóm tắt thay cho thuật toán.

## Không cần AI thì chạy bằng gì?

| Bước | Cách làm | Nằm ở đâu |
| --- | --- | --- |
| Giọng nói → văn bản | Bộ nhận dạng giọng nói **có sẵn của thiết bị**: `SpeechRecognizer` trên Android, `SFSpeechRecognizer` trên iOS (qua plugin riêng của app), Web Speech API trên trình duyệt máy tính (Chrome, Edge, Safari). Ứng dụng tự nghe lại sau mỗi câu để thành một lần ghi liên tục. | `app/static/speech.js`, `mobile/android/.../SpeechPlugin.java`, `mobile/ios/App/App/SpeechPlugin.swift` |
| File ghi âm có sẵn → văn bản | Cũng là bộ nhận dạng của thiết bị, đọc âm thanh từ file thay vì micro. Android 13+: app giải mã file (MediaCodec) thành PCM 16 kHz rồi đưa cho `SpeechRecognizer` qua `EXTRA_AUDIO_SOURCE`, ưu tiên bộ nhận dạng chạy trên máy. iPhone: `SFSpeechRecognizer` nhận dạng từng đoạn dưới một phút, cắt ở chỗ lặng. Chrome/Edge 133+: trang phát file vào Web Audio (không ra loa) và đưa luồng đó cho Web Speech API, nên mất đúng bằng thời lượng file. | `app/static/speech.js` (`transcribeFile`), `mobile/android/.../FileRecognizer.java`, `FileSession.java`, `AudioDecoder.java`, `SpeechPlugin.swift` (`FileTranscriptionJob`) |
| Cả hai việc trên, bản PWA trên iPhone (và khi dịch vụ của trình duyệt không dùng được) | Bộ nhận dạng tiếng Việt chạy ngay trong trang: mô hình zipformer transducer 8 bit chạy bằng [onnxruntime-web](https://github.com/microsoft/onnxruntime) (WebAssembly, một luồng) trong Web Worker. Tải một lần 88 MB rồi lưu trong máy, sau đó không cần mạng, âm thanh không rời khỏi máy. File được giải mã từng khúc nên bản ghi dài cả tiếng vẫn vừa bộ nhớ. | `app/static/asr/`, mô hình ở `app/static/asr/model/` |
| Văn bản → tóm tắt | Thuật toán thuần: gộp từ ghép tiếng Việt bằng từ điển, chấm điểm câu theo cụm từ khóa, vị trí, con số, từ gợi ý (thống nhất, chốt, giao cho, trước thứ sáu...), chọn các câu vừa quan trọng vừa không trùng ý. | `app/heuristic.py`, `app/textutil.py` (máy chủ) và `app/static/engine.js` (điện thoại, trình duyệt) |
| Văn bản → sơ đồ tư duy | Bản ghi giữ lại quãng dừng: dừng lâu thì xuống dòng, dừng rất lâu thì để một dòng trống, "lâu" tính theo nhịp của chính người nói. Mỗi chỗ ngắt được chấm điểm từ quãng dừng, lời dẫn và độ đổi từ vựng, rồi chọn cách chia tốt nhất cho cả bài (quy hoạch động). Mỗi ý thành một nhánh, xếp theo thứ tự nói, đặt tên theo lời người nói hoặc cụm từ riêng của đoạn; ý con chỉ lấy trong đoạn đó. Quyết định và việc cần làm thành hai nhánh riêng. Số đo và cách đo: [`nghien-cuu/so-do-theo-y/BAO-CAO.md`](nghien-cuu/so-do-theo-y/BAO-CAO.md). | `app/outline.py`, `app/static/engine.js`; ghép câu kèm quãng dừng ở `app/static/sentences.js`; vẽ bằng `app/static/mindmap.js` |

Hai bản Python và JavaScript của bộ máy dùng chung một file dữ liệu (`app/static/engine-data.js`) và được kiểm cho ra kết quả **giống hệt nhau** trên hơn 13.000 ca (`tests/test_engine_parity.py`).

> **Về riêng tư:** ứng dụng không gửi gì đi đâu. Riêng bộ nhận dạng giọng nói là dịch vụ của hệ điều hành/trình duyệt: Chrome và phần lớn máy Android gửi âm thanh tới Google, iPhone gửi tới Apple, trừ khi máy đã có gói nhận dạng ngoại tuyến cho ngôn ngữ đó (app Android tự thử gói ngoại tuyến khi mất mạng). Bản PWA trên iPhone nhận dạng ngay trong trang, không gửi âm thanh đi đâu. Cần giữ âm thanh hoàn toàn trong nhà thì dùng máy chủ có Whisper ở phần "AI local" bên dưới.

Giới hạn nên biết: bộ máy không cần AI **chọn và rút gọn câu có sẵn** chứ không viết lại bằng lời khác, nên chất lượng phụ thuộc vào văn bản nhận dạng được; nó hiểu tiếng Việt và tiếng Anh. Quãng dừng chính xác khi bản ghi do bộ nhận dạng trong trang (PWA), do app iPhone nhập file hoặc do máy chủ Whisper làm ra; ghi trực tiếp bằng bộ nhận dạng của máy hay trình duyệt thì ước lượng theo lúc chữ hiện ra; app Android nhập file thì chỉ có khi dịch vụ nhận dạng báo mốc thời gian (Android 14 trở lên). Không biết quãng dừng thì sơ đồ vẫn chia ý bằng lời dẫn và từ vựng. Trên trình duyệt máy tính, ứng dụng vừa nhận dạng vừa ghi âm để nghe lại; trên điện thoại, micro chỉ cho một bên dùng nên app chỉ giữ văn bản (không có file ghi âm).

Nhập file ghi âm có sẵn: trên Android cần bản 13 trở lên và bộ nhận dạng của máy phải nhận âm thanh từ file (bộ nhận dạng chạy trên máy của Google thường làm được; app tự thử lần lượt các dịch vụ của máy, không dịch vụ nào đọc được thì báo rõ). Bản web chạy cùng máy chủ thì chỉ Chrome/Edge bản 133 trở lên làm được, và file dài bao nhiêu thì mất chừng ấy thời gian; Firefox, Safari thì dùng bản PWA (tự nhận dạng trong trang), ứng dụng điện thoại hoặc máy chủ có Whisper. Chưa thử trên điện thoại thật: phần Android và iOS mới được biên dịch và kiểm bằng test giả lập.

## Ứng dụng học hỏi như thế nào?

Trên máy chủ, dữ liệu nằm trong một file SQLite ở thư mục `data/`; ở chế độ độc lập, dữ liệu nằm trong bộ nhớ của app/trình duyệt (IndexedDB). Ứng dụng học từ 4 nguồn:

| Bạn làm gì | Ứng dụng học được gì | Dùng lại ở đâu |
| --- | --- | --- |
| Sửa văn bản | Các cặp "nhận sai → đúng" (tên riêng, thuật ngữ). Cặp tự suy ra được áp dụng khi lặp lại đủ `M2M_CORRECTION_THRESHOLD` lần; thuật ngữ bạn thêm tay áp dụng ngay. | Tự sửa văn bản mới; gợi ý "từ nóng" cho Whisper và nhắc LLM viết đúng tên (khi có AI). |
| Sửa tóm tắt / sơ đồ / việc cần làm | **Phong cách** của bạn: hay giữ mấy ý chính, mấy nhánh. Khi có LLM, bản bạn đã duyệt còn thành **ví dụ mẫu** (few-shot). | Từ lần sửa thứ hai, bộ máy không cần AI tự tóm tắt đúng số ý và số nhánh đó; LLM nhận ví dụ và hướng dẫn phong cách. |
| Đánh giá ★ và góp ý | ≥4★: kết quả thành ví dụ mẫu; ≤2★: loại khỏi ví dụ; góp ý được nhắc lại trong prompt. | Prompt của LLM ở các lần sau. |
| Xử lý xong một bản ghi | Tóm tắt + văn bản được **ghi nhớ** (vector nhúng bằng Ollama `nomic-embed-text`, hoặc so khớp từ thuần toán khi không có). | Tính năng **Hỏi trí nhớ**: tìm lại đoạn liên quan trong mọi bản ghi cũ; bối cảnh cho LLM. |

Tab **Học hỏi** hiển thị thống kê, nhật ký những gì đã học, bảng thuật ngữ; trên máy chủ còn **xuất dữ liệu huấn luyện (JSONL)** gồm các cặp (văn bản, kết quả đã duyệt) để fine-tune model riêng sau này.

## Cài đặt

**Chỉ dùng trên điện thoại:** cài APK/IPA ở mục "Ứng dụng di động" bên dưới là xong, không cần làm gì thêm.

**Chạy bản web trên máy tính** (Python 3.10+, trình duyệt Chrome/Edge/Safari để có nhận dạng giọng nói):

```bash
git clone <repo> mic-to-mindmap && cd mic-to-mindmap
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt          # đủ để dùng ngay, không cần AI
./run.sh                                 # mở http://127.0.0.1:8000
```

> Micro và nhận dạng giọng nói cần trang chạy trên `localhost` hoặc HTTPS. Firefox chưa có Web Speech API: vẫn ghi âm, dán văn bản được, còn "nói ra chữ" thì cần Chrome/Edge/Safari hoặc máy chủ có Whisper.

### AI local (tùy chọn)

```bash
pip install -r requirements-ai.txt       # + faster-whisper (nhận dạng giọng nói offline, cần ffmpeg)
cp .env.example .env                     # tùy chỉnh model, cổng, ngôn ngữ
./scripts/setup_models.sh                # cài Ollama (https://ollama.com) trước; lệnh này tải qwen2.5:7b, nomic-embed-text, Whisper small
```

Có Whisper: văn bản nhận dạng lúc nói chỉ là bản nháp, máy chủ nhận dạng lại từ file ghi âm (trừ khi bạn đã sửa tay). Có Ollama: LLM viết tóm tắt và sơ đồ; lỗi hay tắt Ollama thì tự quay về thuật toán. Ba huy hiệu ở góc trên cho biết ứng dụng đang chạy kiểu nào.

Gợi ý model cho tiếng Việt: `qwen2.5:7b` (cân bằng), `qwen2.5:14b` hoặc `gemma2:9b` (chất lượng cao hơn), `qwen2.5:3b` (máy yếu). Whisper: `small` nhanh, `medium`/`large-v3` chính xác hơn (đặt `WHISPER_MODEL`). Có GPU NVIDIA: `WHISPER_DEVICE=cuda`, `WHISPER_COMPUTE_TYPE=float16`.

## Ứng dụng di động (Android / iOS)

Thư mục `mobile/` chứa ứng dụng [Capacitor](https://capacitorjs.com) bọc giao diện web cùng bộ máy không cần AI. App **chạy độc lập**: nói, ra văn bản, tóm tắt, vẽ sơ đồ tư duy và lưu ngay trên điện thoại. Lần đầu bấm ghi, máy hỏi quyền micro (iOS hỏi thêm quyền nhận dạng giọng nói).

Bản build sẵn do GitHub Actions tạo tự động nằm ở pre-release **[mobile-latest](https://github.com/lupin2498/mic-to-mindmap/releases/tag/mobile-latest)**:

- `mic-to-mindmap-release.apk`: cài trực tiếp trên Android (cho phép cài từ nguồn không xác định).
- `mic-to-mindmap-unsigned.ipa`: bộ cài iOS chưa ký; ký bằng Apple ID qua Sideloadly/AltStore hoặc mở `mobile/ios/App/App.xcodeproj` bằng Xcode rồi cài lên iPhone.

Muốn dùng thêm AI: chạy `./run.sh --host 0.0.0.0` trên máy tính cùng mạng LAN, trong app mở **⚙ Máy chủ AI (tùy chọn)**, nhập địa chỉ (ví dụ `http://192.168.1.10:8000`) rồi nhấn **Kết nối**; nhấn **Dùng độc lập** để quay về.

Chi tiết build thủ công, ký release và cấu hình xem [`mobile/README.md`](mobile/README.md).

## Cài như ứng dụng web (PWA)

Không muốn cài APK/IPA? Mở bản web rồi "cài" thẳng từ trình duyệt: ứng dụng có biểu tượng trên màn hình chính, mở toàn màn hình, chạy độc lập như app điện thoại (không cần máy chủ, dữ liệu lưu trong máy) và **mở được khi mất mạng**.

- Địa chỉ cài: **https://lupin2498.github.io/mic-to-mindmap/**. GitHub Pages phục vụ thư mục `docs/` của nhánh đang dùng; lần đầu chủ repo bật một lần ở *Settings → Pages → Build and deployment → Source: Deploy from a branch*, chọn nhánh `ccr-917aaad6-9ufq0r`, thư mục `/docs`, rồi *Save* (khoảng một phút sau địa chỉ chạy).
- **Android (Chrome):** mở địa chỉ trên, bấm nút **📲 Cài ứng dụng** ở đầu trang (hoặc menu ⋮ → *Cài đặt ứng dụng*).
- **iPhone/iPad (Safari):** bấm nút Chia sẻ → *Thêm vào MH chính*.
- **Máy tính (Chrome/Edge):** nút **📲 Cài ứng dụng** hoặc biểu tượng cài trên thanh địa chỉ.
- Tự lưu trữ: tải `mic-to-mindmap-pwa.zip` ở pre-release [mobile-latest](https://github.com/lupin2498/mic-to-mindmap/releases/tag/mobile-latest), giải nén lên bất kỳ máy chủ web nào có **HTTPS** (trình duyệt chỉ cho cài và dùng micro qua HTTPS).

**Nhận dạng giọng nói trong bản PWA:**

- **iPhone/iPad (iOS 16.4 trở lên):** Safari không cho ứng dụng ở màn hình chính dùng dịch vụ nhận dạng của Apple, và không trình duyệt nào trên iOS nhận dạng được từ file. Vì vậy ứng dụng mang theo bộ nhận dạng tiếng Việt của riêng nó: lần đầu tải 88 MB (nên dùng Wi-Fi), sau đó nói ra chữ và **nhập bản ghi âm có sẵn** (m4a của ứng dụng Ghi âm, mp3, wav, aac, mov...) đều chạy trên máy, không cần mạng. Lấy file từ ứng dụng Ghi âm: chọn bản ghi → ••• → *Lưu vào Tệp*, rồi bấm **📂 Nhập bản ghi âm có sẵn** và chọn file đó.
- **Chrome trên Android và máy tính, Edge:** dùng dịch vụ của trình duyệt (cần mạng); dịch vụ hỏng hoặc trình duyệt không có thì tự chuyển sang bộ nhận dạng trong trang.
- Bộ nhận dạng trong trang chỉ hiểu tiếng Việt. Đo trên 361 câu đọc tiếng Việt của bộ FLEURS: sai khoảng 9% số từ, chủ yếu ở tên riêng nước ngoài. Tốc độ trên máy tính nhanh hơn thời gian thực khoảng 11 lần; chưa đo trên iPhone thật.

Dữ liệu nằm trong trình duyệt của máy đó; xóa dữ liệu trang web là mất, nên xuất Markdown/SVG/PNG những gì cần giữ. Trên iPhone, ứng dụng ở màn hình chính mở bảng Chia sẻ để lưu file (chọn *Lưu vào Tệp*).

Bản dựng: `cd mobile && npm run build:pwa` tạo lại `docs/` từ `app/static` (kèm `manifest.json`, biểu tượng, `sw.js` lưu sẵn mọi tệp để dùng offline). Sửa `app/static` thì chạy lệnh này rồi commit cả `docs/`; test `tests/test_pwa.py` báo đỏ nếu `docs/` cũ. Biểu tượng vẽ lại bằng `node scripts/make_icons.js`.

## Cấu hình (biến môi trường / `.env`)

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `M2M_DATA_DIR` | `./data` | Nơi lưu audio và SQLite |
| `M2M_LANGUAGE` | `vi` | Ngôn ngữ mặc định |
| `M2M_HOST`, `M2M_PORT` | `127.0.0.1`, `8000` | Địa chỉ web |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Địa chỉ Ollama |
| `OLLAMA_MODEL` | `qwen2.5:7b` | LLM tóm tắt |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Model nhúng cho trí nhớ |
| `WHISPER_MODEL` / `WHISPER_DEVICE` / `WHISPER_COMPUTE_TYPE` | `small` / `cpu` / `int8` | Cấu hình faster-whisper |
| `M2M_CORRECTION_THRESHOLD` | `2` | Số lần một sửa lỗi suy ra cần lặp lại trước khi tự áp dụng |

## Kiến trúc

```
app/
├── main.py            FastAPI: REST API + phục vụ giao diện tĩnh
├── pipeline.py        Nhận dạng → sửa thuật ngữ → phân tích → ghi nhớ (chạy nền, có trạng thái)
├── heuristic.py       Bộ máy không cần AI: ý chính, quyết định, việc cần làm (ai/hạn), tiêu đề, sơ đồ tư duy
├── outline.py         Chia bài nói thành các ý theo quãng dừng, lời dẫn, từ vựng; đặt tên nhánh, chọn ý con
├── textutil.py        Tách câu, gộp từ ghép tiếng Việt, cụm từ khóa, chấm điểm câu, ghép câu kèm quãng dừng
├── engine_data.py     Đọc app/static/engine-data.js (từ điển, từ gợi ý) dùng chung với bản JavaScript
├── mindmap.py         Chuẩn hóa cây sơ đồ từ mọi định dạng, xuất Markdown
├── transcription.py   faster-whisper (tùy chọn), gợi ý từ nóng đã học
├── summarizer.py      Prompt LLM (Ollama, tùy chọn) kèm bối cảnh đã học; không có thì dùng heuristic.py
├── learning/          Trí nhớ + tìm kiếm, thuật ngữ học từ lần sửa, phong cách, ví dụ mẫu
├── db.py              SQLite (meetings, feedback, glossary, memories, preferences, events)
└── static/
    ├── engine-data.js Dữ liệu của bộ máy (JSON), một nguồn cho cả Python lẫn JavaScript
    ├── engine.js      Bộ máy không cần AI bản JavaScript, kết quả giống hệt bản Python
    ├── speech.js      Nhận dạng giọng nói của thiết bị (lúc nói và từ file có sẵn): plugin của app hoặc Web Speech API
    ├── sentences.js   Ghép từ thành câu theo quãng ngừng, kèm số giây im lặng trước mỗi câu
    ├── asr/           Bộ nhận dạng tiếng Việt chạy ngay trong trang (chỉ bản PWA dùng): asr.js (trang gọi), asr-worker.js
    │                  (tải, lưu, chạy mô hình), asr-core.js (tính toán), audio-file.js (đọc m4a/mp3/wav...), ort/, model/
    ├── local.js       Chế độ độc lập: thay máy chủ bằng IndexedDB ngay trên máy
    ├── app.js         Giao diện: ghi, văn bản trực tiếp, xem trước, kết quả, học hỏi
    └── mindmap.js     Sơ đồ tư duy SVG tương tác
mobile/
├── android/app/src/main/java/.../SpeechPlugin.java, SpeechLoop.java   Plugin nhận dạng giọng nói Android (lúc nói)
│   FileRecognizer.java, FileSession.java, FilePump.java,
│   AudioDecoder.java, PcmConverter.java, WordTimes.java               Nhận dạng từ file có sẵn (Android 13+)
├── ios/App/App/SpeechPlugin.swift                                     Plugin nhận dạng giọng nói iOS (lúc nói và từ file)
└── FilesPlugin.java, FilesPlugin.swift                                Lưu file xuất ra (WebView bỏ qua liên kết tải về)
```

API chính: `POST /api/meetings`, `POST /api/meetings/{id}/audio`, `POST /api/meetings/{id}/process`, `GET /api/meetings/{id}`, `PUT /api/meetings/{id}/transcript`, `PUT /api/meetings/{id}/analysis`, `POST /api/meetings/{id}/rating`, `GET /api/meetings/{id}/export.md`, `GET /api/learning/stats`, `POST /api/learning/ask`, `GET/POST/DELETE /api/glossary`, `GET /api/learning/export`, `GET /api/health`. Tài liệu tương tác tại `/docs`.

## Kiểm thử

```bash
pip install -r requirements-dev.txt
python3 -m pytest -q                       # bộ máy không cần AI (kể cả so Python với JavaScript, cần node), API, pipeline, học hỏi, tương tranh, tải file, fuzz, cấu hình di động

cd tests/e2e && npm install && npx playwright install chromium && cd ../..
node tests/e2e/run.js                      # giao diện thật bằng Playwright: máy tính, 390px, bản đóng gói chạy độc lập, nhận dạng giọng nói giả
node tests/e2e/run.js --grep mindmap       # chỉ chạy các bước có tên chứa "mindmap"
node tests/e2e/run.js --shard 1/4          # chia bốn phần để chạy song song
E2E_OUT=/tmp/e2e node tests/e2e/run.js     # chọn nơi lưu ảnh chụp từng bước và log máy chủ
```

Bộ test chạy không cần Ollama/Whisper thật:

- `tests/fakes.py` có Ollama giả chạy qua HTTP (`/api/tags`, `/api/chat`, `/api/embed`, `/api/embeddings`) và Whisper giả, bám sát hợp đồng thật để kiểm JSON hỏng, timeout, thiếu model, đổi model nhúng.
- `tests/test_pwa.py` kiểm manifest, biểu tượng, service worker của bản PWA và việc `docs/` khớp bản dựng mới; bước E2E `pwa` cài thử (Chrome xác nhận cài được), mất mạng vẫn mở và tóm tắt được.
- Bộ nhận dạng chạy trong trang (`app/static/asr/`): `tests/js/asr_test.js` (Node, chạy cùng pytest) so phần tính đặc trưng âm thanh với kaldi-native-fbank, thử cắt đoạn, ghép câu, đo quãng dừng, đọc m4a/mp3/wav/aac; `tests/js/speech_test.js` thử quãng dừng của bộ nhận dạng có sẵn trên máy; `tests/test_asr.py` kiểm `model.json` khớp từng file mô hình. Các bước E2E `iphone-*` chạy thật onnxruntime với một mô hình đồ chơi (`tests/e2e/make_asr_fixture.py`) chỉ nghe được các âm định sẵn; riêng `iphone-mo-hinh-that` dùng mô hình thật với giọng đọc trong `tests/audio/`. `tests/ios/run.mjs` (workflow **iOS Safari**, máy macOS) thử nhập file và ghi âm trên Safari thật của iPhone giả lập.
- `tests/e2e/run.js` tự bật máy chủ trên thư mục dữ liệu tạm, dùng micro giả của Chromium, thay Web Speech API và plugin của app bằng bản giả điều khiển được (nói câu nào, lỗi lúc nào), in `PASS`/`FAIL` từng bước và thoát mã khác 0 khi có bước đỏ.
- `mobile/android/app/src/test/...` kiểm trên JVM (`./gradlew testDebugUnitTest`, không cần máy ảo): vòng lặp nghe liên tục (`SpeechLoopTest`), điều phối nhận dạng từ file (`FileSessionTest`), bơm âm thanh qua đường ống (`FilePumpTest`), đổi tần số và trộn kênh (`PcmConverterTest`), mốc thời gian từng từ (`WordTimesTest`).
- GitHub Actions: workflow **Tests (pytest + Playwright)** chạy hai bộ đầu ở mỗi lần push đụng tới `app/` hoặc `tests/`; workflow **Mobile build** chạy test Android rồi dựng APK/IPA. Xem kết quả ở tab Actions của repo.
- Chưa có gì thay được việc thử trên máy thật: chất lượng nhận dạng giọng nói tùy từng điện thoại và chưa được kiểm tự động.
- Báo cáo đợt kiểm thử gần nhất: [`TEST_REPORT.md`](TEST_REPORT.md).
