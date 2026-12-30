# Vẽ sơ đồ tư duy theo mạch người nói: báo cáo nghiên cứu

Đây là nghiên cứu và bản thử. **App đang chạy chưa thay đổi gì.** Mã của bản thử nằm trong `ban-thu.patch`.

## Kết luận

1. **Quãng dừng dài đúng là dấu hiệu sang ý mới.** Đo trên 94 bài nói thật (28,7 giờ, 831 chỗ sang phần mới do chính người đăng đánh dấu): 44% chỗ sang phần mới có quãng nghỉ dài từ 2 lần nhịp thường của người nói, ở những chỗ nghỉ khác chỉ 9%.
2. **Chỉ dựa vào quãng dừng thì sót hơn một nửa**, và tiếng Việt cần thêm lời dẫn ("tiếp theo", "về phần…", "nhược điểm thứ hai là…"). Cách tốt nhất là gộp ba dấu hiệu: quãng dừng, lời dẫn, đổi từ vựng.
3. **Bản thử vẽ mạch lạc hơn rõ rệt.** Trên 25 bài nói chưa từng dùng để chỉnh, hai ý con nằm cùng một nhánh thuộc cùng một phần của bài: sơ đồ hiện nay 28%, bản thử 77%.

## Vì sao sơ đồ hiện nay rời rạc

- App lấy các từ lặp lại nhiều nhất làm nhánh ("Mil", "Mang", "Tầm"), rồi gom câu chứa từ đó ở khắp bài. Một nhánh trải rộng trung bình khoảng nửa bài nói.
- App đo được quãng dừng nhưng bỏ đi khi ghép các câu thành bản ghi.

## Cách làm trong bản thử

1. **Giữ lại quãng dừng.** Nghỉ lâu hơn thường thì xuống dòng, nghỉ rất lâu thì để một dòng trống. "Lâu" tính theo nhịp của chính người nói. Dừng giữa một từ hoặc sau từ nối là ngập ngừng, không tính.
2. **Chia bài thành các ý theo thứ tự nói.** Mỗi chỗ ngắt được chấm điểm từ quãng dừng, lời dẫn và độ đổi từ vựng, rồi chọn cách chia tốt nhất cho cả bài.
3. **Đặt tên nhánh** theo lời người nói nêu ra ("về chi phí thì…" thành "Chi phí"). Không nêu thì lấy cụm từ riêng của đoạn đó. Đoạn không tìm ra tên thì nhập vào ý bên cạnh.
4. **Chọn ý con** chỉ trong đoạn của nhánh, ưu tiên các mục liệt kê ("ưu điểm thứ hai: giá khá rẻ").
5. **Bớt "Quyết định" và "Việc cần làm" nhầm** trong bài giảng, bài nói chuyện: 6 bài nói tiếng Việt giảm từ 44 mục xuống 2.

## Số đo

**Sơ đồ, 25 bài tiếng Anh chưa dùng để chỉnh** (chữ do người chép, tiếng thật, chương do người đăng đặt):

| | Hiện nay | Bản thử, không dùng quãng dừng | Bản thử |
|---|---|---|---|
| Hai ý con cùng nhánh thuộc cùng một chương | 28% | 72% | 77% |
| Một nhánh trải rộng bao nhiêu phần bài | 49% | 9% | 9% |
| Nhánh xếp đúng thứ tự nói | 54% | 100% | 100% |
| Tên nhánh có từ trùng tên chương đó | 17% | 28% | 28% |

Chia đều bài theo độ dài, không cần thông minh gì, đã đạt 61% ở dòng đầu.

25 bài này không dùng để chọn trọng số. Riêng 10 bài chỉ được đo một lần, sau khi mọi quy tắc đã chốt, cho kết quả tương tự: 29% lên 78%.

**Tìm chỗ sang ý** (F1, càng gần 1 càng tốt; "±1" là chấp nhận lệch một câu):

| | 25 bài chưa dùng: đúng câu | ±1 | Cả 47 bài: đúng câu | ±1 |
|---|---|---|---|---|
| Cắt ngẫu nhiên | | | 0,08 | 0,20 |
| Chỉ từ vựng | 0,27 | 0,44 | 0,26 | 0,44 |
| Từ vựng + lời dẫn | 0,29 | 0,43 | 0,32 | 0,46 |
| Từ vựng + quãng dừng | 0,43 | 0,50 | 0,40 | 0,51 |
| Cả ba | 0,43 | 0,52 | 0,43 | 0,54 |

**Tiếng Việt, 6 bài nói (76 phút)**, chữ do chính bộ nhận dạng của app nghe ra, 31 mốc ý lớn:

| | Trúng mốc ý lớn (lệch không quá 8 giây) |
|---|---|
| Cắt ngẫu nhiên | khoảng 4/31 |
| Chỉ từ vựng | 7/31 |
| Từ vựng + quãng dừng | 6/31 |
| Từ vựng + lời dẫn | 14/31 |
| Cả ba | 17/31 |

Hai ý con cùng nhánh thuộc cùng một ý lớn: 36% (hiện nay), 96% (bản thử); chia đều theo thời gian đã được 72%.

Các mốc này do trợ lý AI tự đánh dấu từ phụ đề trước khi xem kết quả, không phải do người đăng. Bản thử còn được chỉnh sau khi đã xem 6 bài này, nên số tiếng Việt lạc quan hơn thực tế.

**Văn viết tiếng Việt, 300 bài của bộ kiểm chưa từng dùng** (không có quãng dừng): F1 đúng câu 0,31, ngẫu nhiên 0,13.

## Đã thử mà bỏ

- Coi quãng dừng ngắn là dấu phẩy: tối đa 20% là dấu phẩy thật.
- Coi mọi câu hỏi là chỗ mở ý mới: hiếm khi đúng.
- Nối ý con bị cụt với câu sau: có câu tốt lên, có câu tệ đi, không lợi.

## Giới hạn

- Ý con vẫn là câu trích từ lời nói nên còn câu cụt hoặc lủng củng, nhất là bài nói dài.
- Chỉ đo bài một người nói. **Cuộc họp nhiều người chưa đo.**
- Chưa thử trên điện thoại thật.
- Chỉ bộ nhận dạng tiếng Việt riêng của app cho biết quãng dừng chính xác. Bộ nhận dạng sẵn có của Android, Apple, Chrome không cho mốc thời gian, phải ước lượng và chưa đo; lời dẫn và từ vựng vẫn dùng được ở đó.
- Bản thử chạy bằng Python. Bản ghi 17.000 từ mất 1,1 giây (hiện nay 0,2 giây).

## Việc cần làm để đưa vào app

1. Chuyển phần mới của `app/outline.py`, `app/textutil.py`, `app/heuristic.py` sang `app/static/engine.js`, qua `tests/test_engine_parity.py`.
2. Truyền quãng dừng từ `asr-core.js` qua `asr-worker.js`, `asr.js`, `speech.js` tới `liveText()` và phần nhập file trong `app.js`; `app/transcription.py` ghép câu bằng `join_utterances`.
3. Dựng lại `docs/`, chạy đủ pytest, E2E, test trên iPhone giả lập, rồi xuất lại bộ cài.

Bản thử đạt 131/133 test Python. Hai test còn lại chỉ đạt sau khi làm bước 1 (hai bộ máy cho kết quả giống nhau) và bước 3 (`docs/` khớp mã nguồn). Hai test cũ đã được sửa lại điều mong đợi vì sơ đồ mới chia nhánh khác.

## Tài liệu tham khảo

- [Beyond Transcripts (ACL 2026)](https://aclanthology.org/2026.acl-long.396/): thêm âm thanh giúp chia ý tốt hơn, quãng dừng giúp nhiều nhất.
- [Ranh giới ý trong tiếng Quan Thoại](https://scispace.com/papers/durational-patterning-at-syntactic-and-discourse-boundaries-3c99vrl1jr): khoảng 43% chỗ ranh giới không có quãng dừng.
- [Nghe và chia đoạn lời nói](https://scispace.com/papers/event-segmentation-during-speech-listening-the-relative-rj80kg0juqh7): dừng lâu giữa ý có thể đánh lừa.
- [Chia ý trong cuộc họp](https://scispace.com/papers/discourse-segmentation-of-multi-party-conversation-ucbiosljnm): gộp độ gắn kết từ vựng với từ dẫn.
- [Ngữ điệu trong ngôn ngữ có thanh điệu](https://scispace.com/papers/discovering-salient-prosodic-cues-and-their-interactions-for-3hk7awqiqf): cao độ giọng không giúp được nhiều.
- Dữ liệu chỉ dùng để đo, không nằm trong repo: [YTSeg](https://huggingface.co/datasets/retkowski/ytseg) (CC BY-NC-SA 4.0), [VSMRC](https://huggingface.co/datasets/VSMRC/text-segmentation) (Apache-2.0; bảng điểm ngắt câu và cặp âm tiết trong bản thử học từ tập dev của bộ này), YODAS và FLEURS tiếng Việt.

## Chạy lại phép đo

Các script nằm trong `do-luong/`. Đặt `M2M_LAB` là thư mục dữ liệu, `M2M_THU` là bản mã đã áp `ban-thu.patch`, `M2M_APP` là bản hiện tại (mặc định là repo này).

- `hear.js`, `sent.js`: cho bộ nhận dạng của app nghe file, ra câu kèm quãng dừng.
- `pauses.js`, `align.py`, `stat.py`: đo quãng im lặng, khớp chữ với tiếng, so chỗ sang chương với chỗ khác.
- `unseen.py`, `vstest.py`, `tat-bat.py`: chấm việc tìm chỗ sang ý.
- `mapqual.py`, `vimapqual.py`, `mapscore.py`: chấm sơ đồ cũ và mới.
- `moc-y-bo-1.json`, `moc-y-bo-2.json`: mốc ý của 6 bài tiếng Việt (giây, 1 là ý lớn, 2 là ý nhỏ).
