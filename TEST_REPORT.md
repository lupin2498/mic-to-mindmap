# Báo cáo kiểm thử và sửa lỗi: Mic to Mindmap

# Đợt 01/01/2027: sơ đồ theo mạch người nói, luồng trên điện thoại, máy chủ

Nhánh `ccr-917aaad6-9ufq0r`, mốc ban đầu là commit `0982249`, mã cuối cùng đã kiểm là `4e8bb3f`. Chế độ toàn diện. Phạm
vi: phần mới của commit `9fa72b2` (sơ đồ vẽ theo mạch người nói, quãng dừng, bố cục), các luồng chính trên điện thoại,
rồi máy chủ và những việc còn treo. Thời lượng thật: 83 phút (18:13 đến 19:35 UTC).

## 1. Môi trường và phương pháp

| Hạng mục | Giá trị |
|---|---|
| Đã chạy | Linux, Python 3, Node 22; Playwright với Chromium ở cỡ 320, 390, 430, 844x390 và máy tính; WebKitGTK (cùng nhân với Safari) giả làm iPhone với mô hình nhận dạng thật; JUnit cho phần Java thuần của Android |
| Chỉ đọc mã | `SpeechPlugin.swift`, `SpeechPlugin.java`, `FileRecognizer.java`, `AudioDecoder.java` |
| Không có | Điện thoại thật, máy ảo Android, Xcode, Whisper, Ollama, Firefox |

- Tự viết 4 cuộc họp kiểu nhận dạng giọng nói (không dấu câu, tên viết thường, số đọc bằng chữ, nhiều người, giao việc
  đích danh; 21 việc và 7 quyết định có đáp án) và chạy thêm 6 bài nói tiếng Việt thật để đo nhận nhầm.
- So hai bộ máy Python và JavaScript trên 34 ca lạ (rỗng, 1-3 câu, chỉ emoji, không dấu, CRLF, NFD, BOM, một mạch không
  dấu câu, pha hai thứ tiếng, Markdown, HTML, nửa emoji, 38.000-50.000 từ): khớp từng ký tự.
- Cho âm thanh vào bộ cắt đoạn theo các khúc 128, 1365, 4096 mẫu, ngẫu nhiên, dồn cục và một lần, ở 16, 44,1 và 48 kHz.
- Mỗi lỗi có bước tái hiện trước. Cuối đợt chạy lại các bài test mới trên mã cũ `0982249` (bản chép riêng): 14 bài pytest,
  3 bài Node và cả 9 bước E2E canh lỗi đều đỏ. Chạy thêm một lượt không dừng ở khẳng định hỏng đầu tiên thì khẳng định
  của cả 24 lỗi đều đỏ.
- Bảy bài mới xanh cả trên mã cũ vì chúng canh nghi vấn, hoặc canh để bản sửa không đi quá đà: 4 bài pytest (kể lại việc
  đã xong không phải là giao việc; hạn "chiều thứ năm tuần sau"), 2 bài Node (chia khúc âm thanh; tiếp tục ngay khi dịch
  vụ nhận dạng im lặng) và bước E2E `pwa-chuyen-sang-may-huy` (micro không bật ngầm; gỡ phần tắt micro thì bước này đỏ).

## 2. Kết quả

| Bộ test | Trước | Sau |
|---|---|---|
| pytest | 141 đạt | 159 đạt |
| E2E Playwright (Chromium) | 49 bước đạt | 58 bước đạt |
| Node: bộ nhận dạng trong trang (`tests/js/asr_test.js`) | 22 đạt | 23 đạt |
| Node: ghi trực tiếp (`tests/js/speech_test.js`) | 5 đạt | 9 đạt |
| JUnit Android chạy tại chỗ | 45 đạt | 45 đạt |

Đo bộ máy trước và sau khi sửa:

| Phép đo | Trước | Sau |
|---|---|---|
| 4 cuộc họp nói miệng, 21 việc: đúng việc / đúng người / đúng hạn | 3 / 1 / 1 | 21 / 21 / 21 |
| 4 cuộc họp đó, 7 quyết định | 4 | 7 |
| 4 cuộc họp đó, số việc có mặt trong sơ đồ | không đo | 20 / 21 |
| 6 bài nói, bài giảng thật: số "quyết định" + "việc" nhận ra (gần như tất cả là nhận nhầm) | 12 + 45 | 2 + 4 |
| Cùng một cuộc họp rút từ 22 xuống 18 câu (qua ngưỡng 20 câu) | | đủ 6/6 việc ở cả hai phía ngưỡng |

Bốn cuộc họp là bản ghi tự viết và cũng là thứ dùng để sửa luật, nên 21/21 là kết quả trên bộ đã biết, không phải độ
chính xác trên cuộc họp lạ.

Tốc độ bộ máy JavaScript trên máy này: 40.000 từ 0,43 giây, 50.000 từ 0,50 giây, một mạch 47.900 từ không dấu câu 1,95
giây. Nếu điện thoại chậm hơn 6 lần thì 40.000 từ mất khoảng 2,6 giây (tính ra, chưa đo trên máy thật).

## 3. Lỗi đã sửa

| # | Mức độ | Điều người dùng thấy | Nguyên nhân | Nơi sửa | Commit | Test hồi quy |
|---|---|---|---|---|---|---|
| 1 | Nghiêm trọng | Đang ghi thì app bị tắt hẳn (hết bộ nhớ, hết pin, vuốt tắt nhầm): mất trắng mọi câu đã nhận dạng | Văn bản chỉ nằm trong bộ nhớ của trang tới khi bấm Dừng | `app.js` | `a3c25f6` | E2E `doc-lap-ghi-do-dang` |
| 2 | Cao | Bài giảng, bài nói ra hàng chục "việc cần làm" và "quyết định" không có thật | Danh sách không dùng bộ lọc chắc chắn của sơ đồ | `heuristic.py`, `engine.js` | `8ad1d4e` | `tests/test_spoken_meeting.py` |
| 3 | Cao | Họp nói miệng: "bình ơi em phụ trách..." không ra người phụ trách, hạn đọc bằng chữ bị bỏ, đầu việc còn đuôi "nhé hạn là", hai việc nói liền bị gộp | Luật chỉ biết câu viết có dấu câu và tên viết hoa | `heuristic.py`, `textutil.py`, `engine.js`, `engine-data.js` | `8ad1d4e` | `tests/test_spoken_meeting.py`, `tests/test_engine_parity.py` |
| 4 | Cao | Vừa mở app đã chọn file ghi âm thì bị báo "máy chưa hỗ trợ" | Chưa đợi plugin trả lời máy có đọc được file không | `app.js` | `c2e5893` | E2E `doc-lap-nhap-file-som` |
| 5 | Cao | Đang sửa bản ghi, bấm "Lưu tóm tắt" thì phần bản ghi vừa gõ biến mất | Lưu một phần rồi vẽ lại cả trang từ dữ liệu cũ | `app.js` | `c2e5893` | E2E `doc-lap-sua-chua-luu` |
| 6 | Cao | Bấm tạm dừng rồi tiếp tục ngay: mất câu vừa nói (Chrome Android) | Mở bộ nhận dạng mới khi bộ cũ chưa trả câu cuối | `speech.js` | `e15dc98` | `tests/js/speech_test.js` |
| 7 | Cao | Sơ đồ: đang gõ tên nhánh mà bấm "+ nhánh" hoặc xoay máy thì mất chữ, ô sửa nằm lệch chỗ hoặc ở lại sau khi xóa nhánh | Vẽ lại sơ đồ mà không chốt ô đang sửa; Safari không báo khi ô bị gỡ | `mindmap.js` | `c53d264` | E2E `so-do-chiu-loi` |
| 8 | Cao | iPhone: để app nằm nền một lúc rồi quay lại thì không lưu, không mở được cuộc họp nào tới khi tải lại trang | iOS cắt kết nối kho dữ liệu, app giữ mãi kết nối đã chết | `local.js` | `7fd4622` | E2E `doc-lap-mat-ket-noi-kho` |
| 9 | Trung bình | Việc bị cắt cụt giữa câu; điều chốt ở cuối buổi không có trong danh sách | Cắt ở chữ "tạm", và chỉ lấy 6 quyết định đầu tiên | `heuristic.py`, `engine.js` | `8ad1d4e` | `tests/test_spoken_meeting.py` |
| 10 | Trung bình | Bấm Xóa hoặc Lưu rồi mở ngay cuộc họp khác: cuộc họp mới bị đóng, hoặc bị kéo về cuộc họp cũ | Xong việc thì áp kết quả vào màn hình hiện tại mà không kiểm còn đúng cuộc họp | `app.js` | `c2e5893` | E2E `doc-lap-sua-chua-luu` |
| 11 | Trung bình | Quãng nghỉ sai, có câu dài hàng trăm từ không được ngắt | Mốc thời gian thiếu bị tính như số | `sentences.js`, `speech.js` | `e15dc98` | `tests/js/speech_test.js` |
| 12 | Trung bình | Nhánh chứa đường link dài rộng hơn màn hình điện thoại hai lần rưỡi | Chữ không có dấu cách thì không được ngắt | `mindmap.js` | `c53d264` | E2E `so-do-chiu-loi` |
| 13 | Trung bình | Sơ đồ quá 12 cấp: nhánh sâu biến mất | Hết bảng độ rộng theo cấp nên tọa độ thành NaN | `mindmap.js` | `c53d264` | E2E `so-do-chiu-loi` |
| 14 | Trung bình | Ảnh SVG xuất ra không mở được; ảnh PNG của sơ đồ lớn trống trơn trên iPhone | Ký tự điều khiển trong SVG; khung vẽ vượt giới hạn 16,7 triệu điểm ảnh của iPhone | `mindmap.js` | `c53d264` | E2E `so-do-chiu-loi` |
| 15 | Trung bình | Bảng việc trên điện thoại chỉ đọc được một chữ cái của người phụ trách và hạn | Bảng bốn cột ép vào 390px, mỗi cột còn 26px | `style.css` | `1fe638e` | E2E `dien-thoai` |
| 16 | Trung bình | iPhone tự phóng to trang mỗi lần bấm vào ô nhập | Cỡ chữ ô nhập dưới 16px | `style.css` | `1fe638e` | E2E `dien-thoai` (kiểm cỡ chữ) |
| 17 | Trung bình | Từ chối quyền micro thì nhận câu tiếng Anh khó hiểu | Hiện nguyên lời của trình duyệt | `app.js` | `0bdb4df` | E2E `ghi-am-micro-kho` |
| 18 | Trung bình | Bấm ghi không có gì xảy ra mà micro vẫn bật | Bộ đo mức âm hoặc bộ ghi lỗi, không ai dọn | `app.js` | `0bdb4df` | E2E `ghi-am-micro-kho` |
| 19 | Trung bình | Máy hết chỗ trống thì chỉ hiện một ô đỏ trống, không có chữ nào | Trình duyệt báo lỗi mà không kèm lời, app hiện nguyên chuỗi rỗng đó | `local.js` | `fad32d2` | E2E `doc-lap-day-bo-nho` |
| 20 | Trung bình | Máy chủ: lỗi bên trong lộ tên cột và đường dẫn ra màn hình | Trả nguyên `str(exc)` | `main.py` | `5c6ee11` | `tests/test_upload_security.py` |
| 21 | Trung bình | Máy chủ: cơ sở dữ liệu bận đúng lúc bấm xử lý thì mọi lần bấm sau bị bỏ qua tới khi khởi động lại | Giữ chỗ trước, lỗi thì không trả chỗ | `pipeline.py` | `4e8bb3f` | `tests/test_upload_security.py` |
| 22 | Thấp | Dữ liệu không hợp lệ thì hiện cả đoạn JSON | Chưa đổi lỗi 422 ra lời | `app.js` | `c2e5893` | E2E `loi-du-lieu` |
| 23 | Thấp | Xóa một nhánh làm các nhánh khác đổi màu; ý con khác màu nhánh mẹ | Màu lấy theo thứ tự vẽ | `mindmap.js` | `c53d264` | E2E `so-do-chiu-loi` |
| 24 | Thấp | Máy chủ: hai lượt tải âm thanh cùng lúc để lại file không ai dùng | Đọc file cũ và ghi file mới không nằm trong một khóa | `main.py` | `5c6ee11` | `tests/test_upload_security.py` |

Hành vi mới đi kèm lỗi 1: khi đang ghi, văn bản đã nhận dạng được cất tạm trong máy theo từng câu và tự hiện lại ở lần
mở sau nếu app bị tắt ngang. Chỉ cất chữ, không cất âm thanh. Bản cất tạm bị xóa khi văn bản đã nằm trong một cuộc họp
hoặc khi bỏ bản ghi.

## 4. Đã kiểm, không phải lỗi

- Thừa chữ "ừ" ở chỗ nghỉ: âm thanh không mất và không lặp mẫu khi máy bận. Cùng một đoạn tiếng, chia khúc kiểu nào cũng
  cho đoạn cắt giống hệt từng mẫu (bài Node mới giữ điều này). Chạy lại ghi trực tiếp bằng WebKitGTK không gặp lại.
- Bản PWA cũ (`0982249`) cập nhật lên bản mới: cuộc họp cũ mở được, bộ nhận dạng đã tải không phải tải lại, mất mạng vẫn
  mở được. Phải mở app hai lần mới thấy bản mới.
- `child.home` không lọt vào dữ liệu lưu. Bản ghi có dòng trống, CRLF lưu rồi mở lại còn đúng từng dòng.
- Bàn phím ảo mở ra không vẽ lại sơ đồ. Học từ bản sửa 60.000 từ bằng bộ máy JavaScript mất dưới 25 ms.
- Nhập file với bộ nhận dạng thật: file câm, chỉ có tiếng ồn, dài 50 ms, chỉ có phần đầu, rỗng, hỏng, m4a cụt một nửa, file
  văn bản đổi đuôi đều được báo bằng tiếng Việt, không treo; mp3 cụt một nửa vẫn ra chữ của phần còn đọc được.
- Bộ nhận dạng (khoảng 73 MB, chỉ tải lần đầu) bị đứt mạng giữa lúc tải: tự thử lại đúng khúc bị đứt; đứt hẳn thì báo sau
  khoảng 10 giây, có mạng lại chọn lại file thì chỉ tải tiếp phần còn thiếu.
- Bấm "Cuộc họp mới" lúc hộp xin quyền micro còn mở: micro không bật ngầm. Trên iPhone, cho phép xong thì app vào trạng thái
  đang ghi như bình thường và bấm Dừng là tắt micro.
- Ngưỡng 20 câu không làm rơi việc nào (đủ 6/6 ở cả hai phía), nhưng số quyết định có nhảy, xem mục 5. Micro bị rút giữa lúc
  ghi thì phần đã ghi còn nguyên; thẻ thứ hai không lấy nhầm bản đang ghi của thẻ thứ nhất.

## 5. Lỗi còn lại và hạn chế đã biết

- App bị tắt ngang khi bản ghi chỉ có âm thanh (máy không nhận dạng trực tiếp được) thì vẫn mất bản ghi đó.
- Vài câu kiểu "nếu mà giảm như vậy thì phải..." vẫn bị nhận là việc. (Hạn "trước ngày mùng năm tháng một", "hai giờ chiều
  mai" bị mất chữ: đã sửa, xem mục 8.)
- Cuộc họp dưới 20 câu vẫn liệt kê cả quyết định cũ được kể lại, nên cùng nội dung mà 19 câu ra 6 quyết định, 20 câu ra 2.
- Một đoạn văn lặp y hệt hơn 100 lần (28.000 từ) mất khoảng 10 giây; có từ trước, chưa sửa.
- Máy chủ: lưu bản sửa của bản ghi 30.000 từ mất 2,7 giây, 60.000 từ 11,6 giây; chưa giới hạn dung lượng file tải lên.
- Màn rộng 320px: sơ đồ 8 nhánh có 4 nhánh nằm ngoài khung, phải kéo ngang; đầu trang dính cao khoảng 175px.

## 6. Chưa kiểm được ở môi trường này

- iPhone và điện thoại Android thật: cuộc gọi chen ngang, khóa màn hình lâu, app bị hệ thống tắt, kho dữ liệu bị cắt khi
  nằm nền, hết chỗ trống, tự phóng to trang, hộp xin quyền micro. Các lỗi 1, 8, 16, 19 được tái hiện bằng mô phỏng trong Chromium.
- Plugin Swift và phần Android dùng API thật của máy: chỉ đọc mã, không sửa. CI chạy sau khi đẩy lên và đạt.
- Whisper, Ollama thật; Firefox.

## 7. Cần người dùng quyết

Khóa ký APK cố định; mã truy cập và giới hạn nguồn gọi cho máy chủ; cỡ chữ sơ đồ trên điện thoại; có hỏi lại trước khi bỏ
bản ghi chưa xử lý hoặc phần sửa chưa lưu không; giới hạn dung lượng file tải lên máy chủ. Các lựa chọn nằm trong
`.test-fix-bug/SO-TAY.md`, mục "Việc còn treo".

## 8. Bổ sung: kiểm lại độc lập sau đợt trên

Đọc lại toàn bộ phần sửa của đợt trên, không thấy lỗi mới. Những lỗi dưới đây tìm thấy thêm khi kiểm lại, sửa từ commit
`ef63409` tới bản cuối (02/01/2027).

### Giao diện và bộ cài

| Mức độ | Điều người dùng thấy | Nơi sửa | Commit | Canh bằng |
|---|---|---|---|---|
| Cao | App Android, app iPhone và bản ở màn hình chính iPhone: bấm Xuất Markdown/SVG/PNG không có gì xảy ra. Nay Android mở bảng chọn chỗ lưu, iPhone mở bảng Chia sẻ (có "Lưu vào Tệp") | `FilesPlugin.java`, `FilesPlugin.swift`, `app.js` | `ef63409` | E2E với plugin giả, WebKitGTK |
| Trung bình | Bảng việc cần làm trên máy tính cắt mất chữ của đầu việc dài | `app.js`, `style.css` | `28d9a20` | E2E |
| Trung bình | iPad nằm ngang (rộng 1001-1055px): cả trang tràn ngang | `style.css` | `28d9a20` | E2E |
| Thấp | Phân tích xong hoặc mở cuộc họp khác thì trang dừng ở giữa, không thấy tiêu đề | `app.js` | `28d9a20` | E2E |
| Thấp | Lần mở đầu tải 253 KB; bản web nay bỏ dòng chú thích mã, còn 222 KB | `mobile/build-web.js` | `0f31ba3` | `test_pwa.py` |

### Bộ máy tóm tắt

- **Số điện thoại mất chữ số** (cao, có từ trước): "không chín không chín một hai ba bốn năm sáu" vào sơ đồ thành số thiếu
  chữ số, vì bước dọn lời nói vấp coi cặp chữ số lặp lại là nói lắp, còn bước đổi sang số thì cắt sau sáu chữ số. Nay ra đủ
  0909123456, 19001145, 114, và "năm hai không hai sáu ba bộ phận" ra "năm 2026 ba bộ phận". Canh bằng
  `test_engine.py::test_phone_numbers_*` và 52.800 ca số ngẫu nhiên so hai bộ máy.
- **Máy chủ dừng khi phân tích** (cao, có ở bản `0f31ba3`): văn bản có dấu câu đứng riêng ngay trước "ơi" ("… ơi gửi giúp em")
  bị đọc thành một cái tên rỗng, cuộc họp báo lỗi. Chỉ bản máy chủ (Python) dừng; bản trong trình duyệt và app không dừng.
  Canh bằng `test_spoken_meeting.py::test_lone_punctuation_before_calling_word_is_not_a_name`.
- **Câu dừng giữa chừng làm bộ máy báo lỗi** (cao, mới phát sinh trong lúc sửa, chưa phát hành): canh bằng
  `test_spoken_meeting.py::test_sentence_that_stops_halfway_does_not_crash`.
- **Bộ nhận dạng dính nhiều lượt nói vào một dòng**: trước đây cắt câu theo độ dài nên việc còn một nửa, hạn rơi sang câu
  sau. Nay tìm các đoạn giao việc, tự nhận việc, chốt việc trước rồi mới cắt.

### Rút việc và điều chốt từ họp nói miệng

Con số 21/21 ở mục 2 là trên bộ tự viết rồi tự sửa luật theo. Đo lại bằng cuộc họp lạ: agent khác viết kèm đáp án, không ai
chỉnh luật được xem trước, khóa luật rồi mới chấm, mỗi bộ chấm đúng một lần. Ba bộ, mỗi bộ sáu cuộc họp đời thường. Chấm
xong thì bộ đó được mở ra để chỉnh luật tiếp, nên lần sau phải viết bộ mới.

| Bộ lạ | Bản được chấm | Tìm được việc | Đủ cả người và hạn | Đúng người | Đúng hạn | Việc thừa | Điều chốt |
|---|---|---|---|---|---|---|---|
| C: 38 việc, 11 điều chốt | trước đợt này (`0982249`) | 3 | 0 | 0/32 | 1/28 | 7 | 4 |
| | `8702ac4` | 6 | 4 | 4/32 | 5/28 | 2 | 4 |
| | `f67612a` | 15 | 7 | 12/32 | 7/28 | 6 | 4 |
| | luật khóa lại để chấm | 24 | 16 | 18/32 | 12/28 | 3 | 7 |
| D: 36 việc, 13 điều chốt | trước đợt này (`0982249`) | 3 | | | | | |
| | `28d9a20` | 16 | | | | | |
| | `0f31ba3` | 18 | | | | | 2 |
| E: 37 việc, 14 điều chốt | trước đợt này (`0982249`) | 5 | 0 | 0/26 | 2/26 | 4 | 2 |
| | `0f31ba3` | 19 | 15 | 12/26 | 13/26 | 10 | 5 |
| | **luật khóa lại để chấm** | **22** | **16** | **13/26** | **14/26** | **12** | **5** |

**Độ chính xác nên tin là dòng cuối: trên cuộc họp lạ, app tìm được khoảng 6 trong 10 việc, cứ ba mục trong danh sách thì một
mục không phải việc được giao, và nhận ra khoảng một phần ba điều chốt.** Cả ba lần đo đều cho thấy điểm trên bộ lạ thấp hơn
hẳn điểm trên bộ đã dùng để chỉnh luật (35/35, 38/38 và 33/36 ở ba bộ trước).

Sau lần chấm bộ E còn một lượt sửa nhỏ cuối cùng (giọng miền Trung "tối ni", "trước hôm mười sáu"; "nghe" thay cho "nhé";
lời khen, lời than, chuyện đã xong không còn thành việc; tên tổ trùng động từ như "tổ may", "tổ ủi"; một lời giao việc cộng hai
người tự nhận việc cũng tính là cuộc họp). Lượt này **chưa được đo trên cuộc họp lạ**; trên chính bộ E đã mở, nó đạt 28/37.

Chặn nhận nhầm: 149 câu thường ngày không câu nào bị coi là việc, gộp lại thành 30 câu một bản thì ra 1 việc và 2 quyết định;
6 bài nói, bài giảng thật ra 5 việc và 2 quyết định.

Còn sót: hai tên đứng trần nói liền nhau không có từ nối ("Quỳnh làm slide Linh thuyết trình nha") vẫn bị gộp làm một; việc
không có lời giao, chỉ nêu tình trạng ("vé máy bay chưa ai đặt") thì không nhận ra; tên tổ trùng động từ đi với "lại" ("đội
sơn lại hàng rào") chưa nhận ra là giao cho đội; nói liền một mạch thì chỗ hết câu chỉ là ước lượng nên đầu việc có thể cụt đuôi.

### Kiểm thử của phần này

| Bộ test | Kết quả |
|---|---|
| pytest | 359 đạt / 359 |
| E2E Playwright (Chromium) | 63 bước đạt / 63 |
| JUnit Android chạy tại chỗ | 45 đạt / 45 |
| WebKitGTK giả làm iPhone, bản PWA | nhập file m4a, ghi trực tiếp, nhập file khi mất mạng: ra đúng toàn bộ câu mẫu; xuất MD, SVG, PNG ra file |
| Safari trên iPhone giả lập (GitHub, iOS cũ nhất và mới nhất có sẵn) | nhập file m4a và ghi trực tiếp: đạt ở commit `28d9a20`; phần ghi âm và nhận dạng không đổi từ đó |
| So hai bộ máy Python và JavaScript bằng câu ngẫu nhiên | hơn 21.000 ca và 52.800 ca số đọc bằng chữ, không ca nào lệch |
| Bản web dựng sẵn (`docs/`) so với mã nguồn | 42 cuộc họp, không lệch |
| Tốc độ trên máy này | JavaScript 10.000 từ khoảng 0,25 giây, 40.000 từ 0,8-1,1 giây; Python 26.400 từ 4,7 giây |
| GitHub, commit `93bcb44` | kiểm thử, dựng APK, dựng IPA, trang web: đạt |

Chưa chạy trên điện thoại thật.

# Đợt 14/11/2026: phần không cần AI và nhập bản ghi âm có sẵn

Nhánh `ccr-917aaad6-9ufq0r`, mốc ban đầu là commit `b965832`. Phạm vi: những gì thêm sau đợt 13/11 (bộ máy tóm tắt
không cần AI hai bản Python/JavaScript, nhận dạng giọng nói của thiết bị, nhập bản ghi âm có sẵn, chế độ độc lập, plugin
Android/iOS). Thời lượng thật 36 phút (bản trước của báo cáo ghi nhầm "khoảng một giờ").

## 1. Môi trường và phương pháp

| Hạng mục | Giá trị |
|---|---|
| Tại chỗ | Linux, Python 3, Node 22, Playwright với Chromium; javac + JUnit cho phần Java thuần, biên dịch cả plugin với `android-all.jar` và `classes.jar` của Capacitor |
| CI | `Tests (pytest + Playwright)` và `Mobile build (Android APK + iOS IPA)` (41 → 42 test JVM, biên dịch Swift trên macOS) |
| Không có | Thiết bị, máy ảo Android, Xcode, Whisper, Ollama, Firefox, WebKit |

- Rà bằng mắt từng luồng bất đồng bộ của `speech.js`, `app.js` (nhập file), `FileRecognizer`/`FileSession`/`FilePump`/`SpeechPlugin` (Android) và `FileTranscriptionJob` (iOS): lời gọi không bao giờ trả lời, hẹn giờ của đối tượng đã chết, tài nguyên không đóng, chặn đã có cho ghi âm nhưng chưa có cho nhập file.
- So bộ máy Python với JavaScript thêm 10 hạt giống ngẫu nhiên (khoảng 50.000 ca, ngoài 5.000 ca của bộ test): khớp hết, trước và sau khi sửa.
- Chạy bộ máy trên văn bản nhận dạng giọng nói tự viết (một mạch không dấu câu, nhiều mốc thời gian).
- Nghi ngờ khẳng định lỏng: đo cỡ chữ thật của sơ đồ trên màn 390px, đo phần tử tràn ngang theo `clientWidth`.
- Một lần đỏ trên CI (run Tests 43606341271, bước `chu-dai`): phông của máy CI rộng hơn nên lộ thêm hai nút không xuống dòng sau khi sửa lưới. Đã sửa và thêm khẳng định giãn chữ 1px để bắt được ngay tại chỗ, không phụ thuộc phông của máy chạy test.
- Mỗi lỗi có test đỏ trước khi sửa. Bước E2E khẳng định ba lỗi thì chạy lại với từng bản sửa một phần để chắc từng khẳng định bắt được lỗi của nó.

## 2. Kết quả

| Bộ test | Trước | Sau |
|---|---|---|
| pytest | 120 đạt | 122 đạt / 122 |
| E2E Playwright | 34 bước đạt | 38 bước đạt / 38 |
| JVM (Android, chạy tại chỗ bằng JUnit; CI chạy `gradlew testDebugUnitTest`) | 41 đạt | 42 đạt / 42 |

## 3. Lỗi đã sửa

| # | Mức độ | Lỗi người dùng thấy | Nguyên nhân | Nơi sửa | Commit | Test hồi quy |
|---|---|---|---|---|---|---|
| 1 | Cao | Mở một cuộc họp cũ ra sửa trong lúc đang chuyển file ghi âm (việc mất nhiều phút): chuyển xong là bị kéo sang kết quả của file, phần đang sửa mất | Mốc "người dùng đã mở cuộc họp khác" (openSeq) lấy lúc gửi lên, không phải lúc bắt đầu chuyển file | `app/static/app.js` | `cf7c4a3` | E2E `doc-lap-nhap-file-roi-di` |
| 2 | Cao | Bấm "Cuộc họp mới" giữa lúc chuyển file: văn bản đã có bị xóa nhưng việc chuyển vẫn chạy, phần còn lại tự thành một cuộc họp thiếu cả đoạn đầu | Nút chỉ bỏ bản ghi đang ghi, không dừng việc chuyển file | `app/static/app.js` | `cf7c4a3` | E2E `doc-lap-nhap-file-roi-di` |
| 3 | Cao | Đóng hoặc tải lại trang giữa lúc chuyển file: không hỏi, mất hết phần đã nhận dạng | Hộp hỏi `beforeunload` không tính việc chuyển file | `app/static/app.js` | `cf7c4a3` | E2E `doc-lap-nhap-file-roi-di` |
| 4 | Trung bình | Trình duyệt nhận dạng file: dịch vụ tự tắt hai lần liền (mạng chập chờn) thì file vẫn phát lúc chưa có bộ nhận dạng nào nghe, đoạn đó mất khỏi văn bản | Hẹn giờ "phát phòng khi không có onstart" không gắn với bộ nhận dạng đã đặt nó | `app/static/speech.js` | `45c6f8d` | E2E `nhap-file-ngat` |
| 5 | Trung bình | Văn bản nói một mạch: "trước thứ năm tuần sau", "hạn là cuối tuần này" bị cắt đôi, việc cần làm mất hạn chót; việc có hạn "hôm nay" (từ "hôm nay mình họp") thay vì "trước thứ năm tuần sau" | Cắt bắt buộc ở từ thứ 28 không tránh cụm thời hạn; lấy mốc thời gian đầu tiên trong câu | `app/textutil.py`, `app/heuristic.py`, `app/static/engine.js` | `62d4b6f` | `test_engine.py::test_run_on_speech_keeps_deadlines_whole_and_prefers_real_deadlines`, `::test_due_prefers_a_marked_deadline_over_a_narrative_time`, mẫu `vi_speech_run_on` trong bộ so Python/JavaScript |
| 6 | Trung bình | Trên điện thoại 390px (web và app) trang kết quả rộng 399px: kéo ngang được, trình duyệt thu nhỏ cả trang; máy có phông rộng hơn thì hai nút "💾 Lưu ..." chữ dài đẩy thẻ tràn ra ngoài | Cột lưới `1fr` của `.layout` không co nhỏ hơn bề rộng tối thiểu của nội dung; nút `.btn` không bao giờ xuống dòng | `app/static/style.css` | `63eb82a`, `b6802e4` | E2E `dien-thoai`, `doc-lap-ghi-am` (khẳng định tràn ngang đã siết), `chu-dai` (thêm kiểm khi giãn chữ 1px) |
| 7 | Trung bình | Phóng to sơ đồ để đọc rồi cuộn trang (thanh địa chỉ ẩn) hoặc sửa chữ một nút (bàn phím ảo mở): sơ đồ nhảy về mức vừa khung, ô sửa lệch khỏi nút | Mọi sự kiện resize đều vẽ lại và fit, kể cả khi chỉ chiều cao đổi | `app/static/mindmap.js` | `63eb82a` | E2E `mindmap-doi-cao` |
| 8 | Thấp | Android: chuyển file gửi vài chục sự kiện tiến trình mỗi giây qua cầu nối, mỗi lần giao diện đếm lại toàn bộ số từ (file 1 giờ: 28.126 sự kiện) | Báo tiến trình cho mỗi khối 4096 byte | `FileSession.java` | `d2cc53d` | `FileSessionTest.progressIsReportedInSmallStepsNotOncePerPipeChunk` |
| 9 | Thấp | Android: mỗi lần mở dịch vụ nhận dạng thất bại rò một file descriptor | Đầu ghi của đường ống chỉ được đóng khi đã giao cho luồng bơm | `FileRecognizer.java` | `d2cc53d` | chỉ biên dịch được (không có máy ảo) |
| 10 | Trung bình | Chế độ độc lập (app điện thoại): xóa một cuộc họp đúng lúc nó đang được lưu âm thanh hay đang tóm tắt thì cuộc họp sống lại (mất file âm thanh) | `local.js` đọc cuộc họp, làm việc rồi ghi đè cả bản ghi, không kiểm nó còn hay không (máy chủ thì có kiểm) | `app/static/local.js` | `fdb4d7e` | E2E `doc-lap-xoa-khi-dang-luu` |
| 11 | Hạ tầng test | Khẳng định "không tràn ngang" đạt cả khi trang tràn 9px | So `scrollWidth` với `innerWidth`, mà trên điện thoại innerWidth rộng ra theo nội dung | `tests/e2e/run.js` | `63eb82a` | đỏ ở `dien-thoai`, `doc-lap-ghi-am` với CSS cũ |

## 4. Lỗi còn lại và hạn chế đã biết

1. **Chữ của sơ đồ trên màn 390px cao 8,3px** (cỡ 13 nhân tỉ lệ 0,64 để ba cấp vừa bề ngang), dưới mức 11-12px thường khuyên dùng trên điện thoại. Đây là đánh đổi thiết kế (vừa bề ngang, không kéo ngang) nên không đổi trong đợt này; cách làm lớn hơn: tăng cỡ chữ ở bố cục hẹp (nút nhiều dòng hơn) hoặc cho kéo ngang. Người dùng phóng to được và nay mức phóng to không còn bị mất khi cuộn.
2. Bộ máy không cần AI: "bình ơi em phụ trách ..." chưa nhận ra Bình là người phụ trách; đầu việc còn đuôi "nhé hạn là" sau khi tách hạn chót ra cột riêng; câu nói một mạch vẫn có thể gộp hai việc vào một câu (việc của Hà trong mẫu `vi_speech_run_on` thành quyết định vì cùng câu với "chốt lại").
3. Chọn file trong mấy mili giây đầu, trước khi plugin trả lời `fileSupport`, sẽ bị báo "máy chưa hỗ trợ".
4. Bản máy chủ: tải âm thanh lên lỗi mà vẫn có văn bản thì nguồn văn bản ghi là `device` dù nhận dạng bằng trình duyệt (chỉ sai nhãn).

## 5. Chưa kiểm được ở môi trường này

| Hạng mục | Nên tự thử trên máy thật |
|---|---|
| Plugin Android nhận dạng file (`EXTRA_AUDIO_SOURCE`, Android 13+) | Bộ nhận dạng trên máy và ứng dụng Google; file m4a/mp3/amr/ogg dài 1 giờ; tắt màn hình hoặc chuyển app giữa chừng (dịch vụ có thể từ chối khi app ở nền); bấm Hủy; máy không có Google |
| Plugin iOS (`FileTranscriptionJob`) | Chỉ rà bằng mắt và biên dịch trên CI; thử file dài, có và không có nhận dạng tiếng Việt trên máy, hủy giữa chừng |
| Bàn phím ảo và thanh địa chỉ thật | E2E chỉ đổi kích thước khung nhìn; thử sửa chữ trong nút sơ đồ trên Android/iPhone |
| Firefox, Safari | Chỉ có Chromium |

## 6. Commit

`cf7c4a3` (lỗi 1-3), `45c6f8d` (lỗi 4), `d2cc53d` (lỗi 8, 9), `62d4b6f` (lỗi 5), `63eb82a` (lỗi 6, 7, 11), `34e9130` (sổ tay, báo cáo lần đầu), `fdb4d7e` (lỗi 10), `b6802e4` (phần còn lại của lỗi 6, sau lần đỏ trên CI), rồi commit sổ tay kèm báo cáo này.

# Đợt 13/11/2026

Đợt kiểm thử ngày 13/11/2026 trên nhánh `ccr-58431d82-km60c8`, mốc ban đầu là commit `d6aa6a5`.
Đợt này chạy thành hai lượt vì máy làm việc bị khởi động lại giữa chừng; lượt hai dựng lại bức tranh từ lịch sử git, chạy lại toàn bộ test và rà nốt phần còn hở.

## 1. Môi trường

| Hạng mục | Giá trị |
|---|---|
| Máy chạy tại chỗ | Linux, Python 3 với FastAPI 0.162, Starlette 1.7, Pydantic 2.13; Node 22, Playwright 1.63 với Chromium |
| CI | GitHub Actions: `Tests (pytest + Playwright)` trên ubuntu-latest; `Mobile build` dựng APK (ubuntu) và IPA (macOS) |
| Không có ở môi trường này | Ollama thật, model Whisper thật (không tải được), Android SDK, Xcode, thiết bị thật, Firefox và WebKit |

## 2. Phạm vi và phương pháp

- **Lõi thuần** (tách câu, từ khóa, heuristic, mind map, đọc JSON của LLM, học thuật ngữ): unit test và fuzz hạt giống cố định.
- **API và pipeline**: máy chủ FastAPI thật trong tiến trình test với SQLite thật; Ollama giả chạy qua HTTP và Whisper giả (`tests/fakes.py`) bám hợp đồng thật để kiểm JSON hỏng, timeout, thiếu model, sai tag, đổi model nhúng rồi nhúng lại.
- **Tương tranh**: pipeline chạy bằng luồng thật, có cổng chặn để dừng đúng giữa bước phân tích; máy chủ uvicorn thật nhận nhiều request đồng thời.
- **Tải file**: tên lạ, đường dẫn thoát thư mục, file rỗng, file lớn, đuôi không cho phép, kiểu nội dung giả, dọn file cũ.
- **Dữ liệu vào hỏng ở tầng JSON thô**: nửa emoji (surrogate lẻ), lồng hàng nghìn cấp, số ngoài khoảng, gửi bằng byte thô.
- **Giao diện thật** (`tests/e2e/run.js`, Playwright): 20 bước trên máy tính 1280px, điện thoại 390px và bản `mobile/www` chạy khác origin; micro giả của Chromium; mỗi bước kiểm không có lỗi console, không có HTTP từ 400 trở lên ngoài dự kiến, và chụp ảnh màn hình.
- **Cấu hình di động** (kiểm tĩnh): `www` dựng từ `app/static` có cờ di động, quyền micro và cleartext trong AndroidManifest, mô tả quyền micro và ATS trong Info.plist, workflow dựng lại `www` cho cả hai nền tảng.

## 3. Kết quả

| Bộ test | Trước đợt kiểm thử | Sau đợt kiểm thử |
|---|---|---|
| pytest | 45 đạt | 100 đạt / 100 |
| E2E Playwright | chưa có | 20 bước đạt / 20 |
| CI | chỉ có Mobile build | thêm workflow Tests chạy ở mỗi lần push đụng `app/`, `tests/` |

## 4. Lỗi đã sửa

Mức độ: Nghiêm trọng (mất dữ liệu, bảo mật), Cao, Trung bình, Thấp.

| # | Mức độ | Lỗi người dùng thấy | Nơi sửa | Commit | Test hồi quy |
|---|---|---|---|---|---|
| 1 | Nghiêm trọng | Góp ý đánh giá chứa HTML được chạy như mã ở tab Học hỏi (XSS lưu trữ) | `app/static/app.js` | `729fb42` | E2E `xss` |
| 2 | Nghiêm trọng | File tải lên khai kiểu `text/html` được phát lại nguyên kiểu ở `/audio` | `app/main.py` | `38cf5cf` | `test_upload_security.py::test_audio_is_never_served_as_html` |
| 3 | Nghiêm trọng | Bản ghi mới và ghi chú đang gõ bị xóa khi cuộc họp gửi trước đó xử lý xong | `app/static/app.js` | `729fb42` | E2E `nen-xong-muon` |
| 4 | Nghiêm trọng | Tải âm thanh khi đang xử lý xóa file Whisper đang đọc và ghi đè transcript | `app/main.py` | `38cf5cf` | `test_concurrency.py::test_upload_is_rejected_while_processing_and_keeps_audio` |
| 5 | Nghiêm trọng | Tải file rỗng xóa mất bản ghi cũ | `app/main.py` | `38cf5cf` | `test_upload_security.py::test_empty_upload_is_rejected_and_keeps_previous_audio` |
| 6 | Nghiêm trọng | Lưu 20 ý chính chỉ còn 12; nhánh mind map thứ 13 và cấp thứ 5 biến mất; xóa hết nhánh rồi lưu thì cây cũ vẫn còn | `app/main.py`, `app/mindmap.py` | `31e8b07` | `test_api.py::test_user_edits_are_not_truncated_by_llm_output_limits` |
| 7 | Nghiêm trọng | Đóng hoặc tải lại trang khi còn bản ghi chưa gửi làm mất bản ghi, không hỏi lại | `app/static/app.js` | `b192c9c` | E2E `ghi-am-ngat` |
| 8 | Cao | Máy chủ tắt giữa lúc xử lý để cuộc họp kẹt mãi ở "đang xử lý" | `app/main.py`, `app/db.py` | `38cf5cf` | `test_concurrency.py::test_interrupted_meetings_are_recovered_on_restart` |
| 9 | Cao | Cuộc họp đã xóa vẫn hiện khi hỏi trí nhớ (xóa đúng lúc pipeline đang ghi) | `app/pipeline.py` | `38cf5cf` | `test_concurrency.py::test_delete_while_processing_leaves_no_orphan_memory` |
| 10 | Cao | Ollama có model cùng tên khác tag được báo "sẵn sàng" nhưng mọi lần phân tích âm thầm rơi về heuristic | `app/llm.py` | `38cf5cf` | `test_ollama_contract.py::test_model_tag_must_match_like_real_ollama` |
| 11 | Cao | Thêm thuật ngữ chứa `\` làm mọi cuộc họp sau đó xử lý lỗi "bad escape" | `app/learning/glossary.py` | `b192c9c` | `test_learning.py::test_glossary_term_with_backslash_does_not_break_apply` |
| 12 | Cao | Nhấp chuột không chọn được nút mind map, nhấp đúp không sửa được chữ | `app/static/mindmap.js` | `729fb42` | E2E `mindmap` |
| 13 | Cao | Thanh tiến trình kẹt, nút xử lý bị khóa khi mở cuộc họp khác trong lúc chờ | `app/static/app.js` | `729fb42` | E2E `polling` |
| 14 | Trung bình | Tiêu đề, transcript, ý chính, thuật ngữ, góp ý hay câu hỏi bị cắt giữa một emoji làm máy chủ trả 500 và không lưu gì | `app/textutil.py`, `app/main.py` | `3fc2010` | `test_bad_input.py::test_half_emoji_in_json_is_replaced_instead_of_500`, `::test_validation_error_with_half_emoji_is_422_not_500` |
| 15 | Trung bình | LLM trả JSON có nửa emoji làm cả cuộc họp báo lỗi; câu trả lời hỏi đáp có nửa emoji làm `/api/learning/ask` trả 500 | `app/llm.py` | `3fc2010` | `test_bad_input.py::test_llm_reply_with_half_emoji_or_deep_nesting_is_cleaned`, `::test_llm_text_answer_with_half_emoji_does_not_break_ask` |
| 16 | Trung bình | Nhập tiêu đề hơn 200 ký tự (góp ý hơn 1000, thuật ngữ hơn 120, câu hỏi hơn 1000) thì hiện lỗi JSON thô `string_too_long`, không lưu | `app/static/index.html` | `e987a69` | E2E `gioi-han` |
| 17 | Trung bình | Nhận dạng lỗi lần đầu rồi nhấn "Phân tích lại" luôn báo "Chưa có transcript" | `app/pipeline.py` | `38cf5cf` | `test_concurrency.py::test_reanalyze_retries_transcription_when_first_attempt_failed` |
| 18 | Trung bình | Cột Phụ trách ghi "Cần", "We", "Tôi", "Need" thay vì tên người | `app/heuristic.py` | `b192c9c` | `test_heuristic.py::test_owner_is_a_name_not_a_pronoun_or_cue_word` |
| 19 | Trung bình | Micro bị rút hoặc bị thu hồi giữa lúc ghi: đồng hồ vẫn chạy trên bản ghi câm | `app/static/app.js` | `b192c9c` | E2E `ghi-am-ngat` |
| 20 | Trung bình | Mất mạng một nhịp là dừng theo dõi tiến trình | `app/static/app.js` | `729fb42` | E2E `mang` |
| 21 | Trung bình | Bấm đúp nút ghi âm mở hai luồng micro, luồng đầu không bao giờ tắt | `app/static/app.js` | `729fb42` | E2E `ghi-am-bam-lap` |
| 22 | Trung bình | Phụ đề trực tiếp của bản ghi trước bị gửi kèm file âm thanh chọn sau đó | `app/static/app.js` | `729fb42` | E2E `phu-de` |
| 23 | Trung bình | Bấm nhanh hai cuộc họp thì hiện cuộc họp trả lời chậm hơn | `app/static/app.js` | `729fb42` | E2E `dieu-huong` |
| 24 | Trung bình | Bản di động chưa nhập máy chủ vẫn gửi request tới chính nó khi bấm xử lý | `app/static/app.js` | `729fb42` | E2E `di-dong-www` |
| 25 | Trung bình | Danh sách cuộc họp không dùng được bằng bàn phím, nhiều ô thiếu tên trợ năng | `app/static/app.js`, `index.html` | `729fb42` | E2E `ban-phim` |
| 26 | Thấp | Cuộc họp xử lý xong lúc đang ghi âm thì bị chuyển sang tab kết quả | `app/static/app.js` | `b192c9c` | theo lời commit: E2E các bước ghi âm |
| 27 | Thấp | "Nhúng lại trí nhớ" đếm cả mảnh nhúng thất bại | `app/learning/memory.py` | `38cf5cf` | `test_ollama_contract.py::test_reindex_does_not_count_failed_embeddings` |
| 28 | Thấp | Nhãn nguồn transcript dài ra mỗi lần lưu; lần dán đầu tiên bị ghi nhận là một lần chỉnh sửa | `app/main.py` | `38cf5cf` | `test_whisper_pipeline.py::test_first_manual_transcript_is_not_recorded_as_an_edit` |
| 29 | Thấp | Tìm kiếm coi `%` và `_` là ký tự đại diện, không chuẩn hóa NFC | `app/db.py`, `app/main.py` | `38cf5cf` | `test_upload_security.py::test_sql_injection_and_like_wildcards_in_search`, `::test_search_normalizes_nfd_query` |
| 30 | Thấp | Thuật ngữ dài không dấu cách đẩy nút xóa ra ngoài thẻ; mind map trên máy tính bị cắt hai bên | `app/static/style.css`, `mindmap.js` | `729fb42` | E2E `chu-dai`, `mindmap` |
| 31 | Thấp | Mind map lồng hàng nghìn cấp làm `PUT /analysis` trả 500 | `app/textutil.py`, `app/main.py` | `3fc2010` | `test_bad_input.py::test_deeply_nested_json_does_not_crash` |
| 32 | Thấp | `DELETE /api/glossary/<số quá lớn>` trả 500; thời lượng âm hoặc phi lý do client gửi được lưu nguyên | `app/main.py` | `3fc2010` | `test_bad_input.py::test_out_of_range_numbers_are_rejected_cleanly` |

Lỗi 1 đến 13 và 17 đến 30 do lượt một sửa; mô tả lấy từ lời commit, lượt hai xác nhận lại bằng cách chạy toàn bộ test hồi quy (đều xanh). Lỗi 14, 15, 16, 31, 32 do lượt hai tìm và sửa, test đều đỏ trước khi sửa.

## 5. Rủi ro còn lại và đề xuất

1. **CORS mở `*` và API không xác thực** (chủ ý cho mạng LAN, không đổi trong đợt này). Hệ quả: mọi máy trong cùng mạng đọc, sửa, xóa được cuộc họp; một trang web bất kỳ mở trên máy đang chạy máy chủ cũng gọi được API ở `localhost`. Đề xuất: thêm mã truy cập tùy chọn qua biến môi trường và giới hạn origin về app di động cùng địa chỉ máy chủ.
2. **Không giới hạn dung lượng file tải lên**: một file rất lớn có thể làm đầy ổ đĩa. Đề xuất: giới hạn cấu hình được, trả 413 kèm thông báo rõ.
3. **Thông báo lỗi 500 trả nguyên văn ngoại lệ** (`detail: str(exc)`): có thể lộ đường dẫn nội bộ. Đề xuất: ghi chi tiết vào log, trả thông báo chung.
4. **Workflow Mobile build đăng pre-release `mobile-latest` từ mọi nhánh**: mỗi lần push đụng `app/static/` hay `mobile/` ở nhánh bất kỳ đều thay bản tải công khai. Đề xuất: chỉ chạy job đăng bản ở nhánh mặc định.
5. Lỗi kiểm tra dữ liệu (422) vẫn được giao diện in dạng JSON nếu phát sinh ở trường khác; sáu ô nhập có giới hạn đã được chặn tại chỗ.
6. Lưu bản sửa của transcript rất dài chậm dần: đo được 0,24 giây với 9.000 từ, 2,7 giây với 30.000 từ, 11,6 giây với 60.000 từ (bước so khớp để học thuật ngữ). Chưa sửa vì chỉ ảnh hưởng cuộc họp dài nhiều giờ.

## 6. Chưa kiểm được ở môi trường này

| Hạng mục | Vì sao | Nên tự thử |
|---|---|---|
| Whisper thật, Ollama thật | Không tải được model, không có Ollama | Ghi âm 2 phút tiếng Việt, xử lý, đổi model nhúng rồi bấm "Nhúng lại trí nhớ" |
| App Android và iOS trên thiết bị | Không có SDK, máy ảo, thiết bị; CI chỉ dựng gói, không chạy app | Hộp thoại xin quyền micro (từ chối một lần, từ chối hẳn), ghi âm khi tắt màn hình hoặc chuyển app, nghe lại bản ghi, xuất Markdown/SVG/PNG trong WebView |
| MediaRecorder `audio/mp4` trên iOS thật | Chỉ giả lập trong Chromium | Ghi âm trên iPhone rồi xử lý bằng Whisper |
| Firefox, Safari | Chỉ có Chromium | Chạy `tests/e2e/run.js` với hai trình duyệt này |
| Cuộc họp dài hàng giờ | Micro giả chỉ ghi vài giây | Ghi 60 phút, theo dõi bộ nhớ trình duyệt và thời gian tải lên |
| Hiệu năng thật của pipeline | Không có model | Đo thời gian nhận dạng và phân tích trên máy đích |

## 7. Cách chạy lại

```bash
python3 -m pytest -q
E2E_OUT=/tmp/e2e node tests/e2e/run.js
```
