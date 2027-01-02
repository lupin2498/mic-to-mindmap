"""Tiện ích xử lý văn bản (tiếng Việt + tiếng Anh) không cần thư viện ngoài.

QUAN TRỌNG: các hàm phân tích ở đây có bản JavaScript tương ứng trong app/static/engine.js (chạy trên điện thoại khi
không có máy chủ). Hai bản phải cho kết quả giống hệt nhau: tests/test_engine_parity.py so từng kết quả. Vì vậy mã
được viết theo lối "dễ chuyển ngữ": vòng lặp tường minh, không dựa vào hành vi riêng của Python (str.split() không
tham số, \\b, \\s, sum() trên số thực, round()...). Sửa bên này thì sửa cả bên kia."""
from __future__ import annotations

import math
import re
import unicodedata

from .engine_data import DATA

VI_STOPWORDS = set(DATA["vi_stopwords"])
EN_STOPWORDS = set(DATA["en_stopwords"])
STOPWORDS = VI_STOPWORDS | EN_STOPWORDS

# Từ nối dùng để tách câu quá dài (transcript không có dấu câu)
CONJUNCTIONS = set(DATA["conjunctions"])
GENERIC = set(DATA["generic"])
ABBREVIATIONS = set(DATA["abbreviations"])
HONORIFICS = set(DATA["honorifics"])
PHRASE_EDGE_STOP = set(DATA["phrase_edge_stop"])
COMPOUNDS = set(DATA["vi_lexicon"]) | set(DATA["vi_stop_phrases"])
# thêm các cặp âm tiết hay đi liền nhau, học từ văn bản: chỉ để không cắt ở giữa, không dùng để tách từ khóa
PAIRS = COMPOUNDS | set(DATA["vi_pairs"])
# cụm thời hạn ("trước thứ năm tuần sau", "cuối tuần này"): dùng chung với heuristic.find_due
DUE_RE = re.compile("|".join("(?:" + pattern + ")" for pattern in DATA["due_patterns"]))

# Khoảng trắng: đúng tập \s của Python cộng thêm BOM, viết tường minh để JavaScript dùng y hệt
WS_CLASS = "[\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]"
_WS_RE = re.compile(WS_CLASS + "+")
_WS_ONE_RE = re.compile(WS_CLASS)
# Một "từ": dãy chữ cái, cho phép gạch nối/nháy đơn ở giữa (JavaScript: [\p{L}\p{Nl}\p{No}])
_WORD_RE = re.compile(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*", re.UNICODE)
_SENT_END = ".!?…"


def nfc(text: str | None) -> str:
    """Chuẩn hóa Unicode về dạng dựng sẵn (NFC). Văn bản từ macOS/iOS hay ở dạng NFD (dấu tách rời),
    khiến tách từ và so khớp thuật ngữ sai."""
    return unicodedata.normalize("NFC", text) if text else (text or "")


_LONE_SURROGATE_RE = re.compile("[\ud800-\udfff]")
# Sâu hơn mức này không phải dữ liệu thật của ứng dụng (mind map người dùng sửa tối đa 12 cấp)
MAX_JSON_DEPTH = 64


def scrub_text(text: str) -> str:
    """Thay surrogate lẻ (nửa emoji do chuỗi bị cắt giữa chừng, viết thành "\\ud83d" trong JSON) bằng U+FFFD.

    Chuỗi còn surrogate lẻ không mã hóa được sang UTF-8: SQLite từ chối lưu, phản hồi JSON không gửi đi được."""
    return _LONE_SURROGATE_RE.sub("�", text)


def scrub_json(value, _depth: int = 0):
    """Làm sạch dữ liệu vừa đọc từ JSON (thân request hoặc trả lời của LLM): bỏ surrogate lẻ trong mọi chuỗi
    và cắt phần lồng sâu quá MAX_JSON_DEPTH để các bước đệ quy phía sau không tràn ngăn xếp."""
    if isinstance(value, str):
        return scrub_text(value)
    if isinstance(value, (list, dict)):
        if _depth >= MAX_JSON_DEPTH:
            return None
        if isinstance(value, list):
            return [scrub_json(v, _depth + 1) for v in value]
        return {scrub_text(k) if isinstance(k, str) else k: scrub_json(v, _depth + 1) for k, v in value.items()}
    return value


# ------------------------------------------------------------------ cơ bản
def normalize_ws(text: str) -> str:
    return _WS_RE.sub(" ", nfc(text)).strip(" ")


def ws_words(text: str) -> list[str]:
    """Tách theo khoảng trắng, giữ nguyên dấu câu dính vào từ."""
    norm = normalize_ws(text)
    return norm.split(" ") if norm else []


def is_word_char(ch: str) -> bool:
    return ch.isalnum() or ch == "_"


def strip_punct(word: str) -> str:
    """Bỏ ký tự không phải chữ/số ở hai đầu ("(An," -> "An")."""
    start, end = 0, len(word)
    while start < end and not word[start].isalnum():
        start += 1
    while end > start and not word[end - 1].isalnum():
        end -= 1
    return word[start:end]


def is_number(word: str) -> bool:
    """Viết toàn bằng chữ số 0-9 (str.isdigit() còn nhận cả "²", JavaScript thì không)."""
    return word.isascii() and word.isdigit()


def tokenize_cased(text: str) -> list[str]:
    return [m.group(0).replace("’", "'") for m in _WORD_RE.finditer(nfc(text))]


def tokenize(text: str) -> list[str]:
    return [t.lower() for t in tokenize_cased(text)]


def content_tokens(text: str) -> list[str]:
    return [t for t in tokenize(text) if t not in STOPWORDS and len(t) > 1]


def capitalize_first(text: str) -> str:
    text = normalize_ws(text)
    return text[:1].upper() + text[1:] if text else text


def truncate(text: str, max_chars: int = 80) -> str:
    text = normalize_ws(text)
    if len(text) <= max_chars:
        return text
    cut = text[:max_chars]
    space = cut.rfind(" ")
    if space >= 0:
        cut = cut[:space]
    return cut.rstrip(",;:") + "…"


def round_half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


# ---------------------------------------------- số đọc bằng chữ -> chữ số
_ONES = {"không": 0, "một": 1, "mốt": 1, "hai": 2, "ba": 3, "bốn": 4, "tư": 4, "năm": 5, "lăm": 5, "nhăm": 5, "sáu": 6, "bảy": 7,
         "bẩy": 7, "tám": 8, "chín": 9}
_POINTS = {"phẩy", "phảy", "chấm"}
_THOUSANDS = {"nghìn", "ngàn"}
_SCALES = {"mười", "mươi", "trăm", "nghìn", "ngàn", "triệu", "tỷ", "tỉ"}
_COUNTED = {"quý", "tháng", "câu", "phần", "thứ", "số", "lớp", "bài", "trang", "chương", "mục", "ngày"}


def _below_hundred(low: list[str], i: int) -> tuple[int, int]:
    """(giá trị, số từ) của số 10-99 bắt đầu tại i; không phải thì (-1, 0)."""
    n = len(low)
    if i >= n:
        return -1, 0
    if low[i] == "mười":
        if i + 1 < n and low[i + 1] in _ONES and low[i + 1] not in ("không", "mốt", "tư"):
            if low[i + 1] == "năm" or (i + 2 < n and low[i + 2] == "mươi"):
                return 10, 1        # "mười năm": mười năm trời, không phải 15
            return 10 + _ONES[low[i + 1]], 2
        return 10, 1
    if low[i] in _ONES and 2 <= _ONES[low[i]] and low[i] not in ("mốt", "lăm", "nhăm", "tư"):
        tens = _ONES[low[i]] * 10
        if i + 1 < n and low[i + 1] in ("mươi", "mười"):
            if i + 2 < n and low[i + 2] in _ONES and low[i + 2] not in ("không", "năm"):
                return tens + _ONES[low[i + 2]], 3
            return tens, 2
        if i + 1 < n and low[i + 1] in ("mốt", "tư", "lăm", "nhăm"):
            return tens + _ONES[low[i + 1]], 2
    return -1, 0


def _below_thousand(low: list[str], i: int) -> tuple[int, int]:
    n = len(low)
    if i + 1 < n and low[i] in _ONES and low[i + 1] == "trăm":
        value = _ONES[low[i]] * 100
        j = i + 2
        if j + 1 < n and low[j] in ("linh", "lẻ") and low[j + 1] in _ONES:
            return value + _ONES[low[j + 1]], 4
        rest, size = _below_hundred(low, j)
        if size > 0:
            return value + rest, 2 + size
        if j + 1 < n and low[j] in _ONES and low[j + 1] in _ONES and low[j + 1] != "năm":
            return value + 10 * _ONES[low[j]] + _ONES[low[j + 1]], 4     # "không trăm hai hai"
        return value, 2
    return _below_hundred(low, i)


def _phone_at(low: list[str], i: int) -> int:
    """Số từ của số điện thoại đọc rời từng chữ số, "không chín không chín một hai ba...", "một chín không không..."; không phải thì 0."""
    n = len(low)
    hotline = i + 3 < n and low[i] == "một" and low[i + 1] in ("chín", "tám") and low[i + 2] == "không" and low[i + 3] == "không"
    if low[i] != "không" and not hotline:
        return 0
    most = 11 if i + 1 < n and low[i + 1] == "hai" else 10      # máy bàn "không hai..." dài hơn di động một chữ số
    j = i
    while j < n and low[j] in _ONES and low[j] not in ("mốt", "lăm", "nhăm") and j - i < most:
        j += 1
    if j < n and (low[j] in _THOUSANDS or low[j] in ("trăm", "mươi", "triệu", "tỷ", "tỉ")):
        j -= 1
    return j - i if j - i >= 7 else 0


def spelled_digits(words: list[str]) -> bool:
    """"không chín": từng chữ số đọc rời; lặp lại là số điện thoại, không phải nói vấp."""
    for word in words:
        if word not in _ONES:
            return False
    return True


def _spoken_number(low: list[str], i: int) -> tuple[str, int]:
    """Số đọc bằng chữ bắt đầu tại i: (viết bằng chữ số, số từ). Chỉ nhận khi chắc chắn là số: có "mươi", "trăm", "phẩy", "phần trăm"
    hoặc ít nhất ba chữ số đọc rời ("hai không hai hai"); "hai ba người", "năm nay" thì để nguyên."""
    n = len(low)
    phone = _phone_at(low, i)
    if phone > 0:
        return "".join([str(_ONES[low[k]]) for k in range(i, i + phone)]), phone
    value, size = _below_thousand(low, i)
    if size > 0 and i + size < n and low[i + size] in _THOUSANDS:
        rest, more = _below_thousand(low, i + size + 1)
        if more > 0 and (rest >= 100 or low[i + size + 1] == "không"):
            return str(value * 1000 + rest), size + 1 + more
        return str(value), size     # "năm mươi nghìn" -> "50 nghìn"
    if size == 0 and i + 1 < n and low[i] in _ONES and low[i + 1] in _THOUSANDS:
        rest, more = _below_thousand(low, i + 2)
        if more > 0 and (rest >= 100 or low[i + 2] == "không"):
            return str(_ONES[low[i]] * 1000 + rest), 2 + more
        return "", 0
    text = str(value) if size > 0 else ""
    if size == 0:
        j = i
        while j < n and low[j] in _ONES and low[j] not in ("mốt", "lăm", "nhăm") and j - i < 6:
            j += 1
        if j < n and j > i and (low[j] in _THOUSANDS or low[j] in ("trăm", "mươi", "triệu", "tỷ", "tỉ")):
            j -= 1              # chữ số cuối thuộc về số đứng sau: "quý hai năm | hai nghìn..."
        if j - i > 4 and i > 0 and low[i - 1] == "năm" and low[i] == "hai" and low[i + 1] == "không":
            j = i + 4           # "năm hai không hai sáu | ba bộ phận"
        run = j - i
        # "năm hai không hai hai": chữ "năm" là năm tháng; "quý một | hai không hai hai": "một" thuộc về "quý"
        if run >= 4 and (low[i] == "năm" or (run >= 5 and i > 0 and low[i - 1] in _COUNTED)):
            return "", 0
        if run == 3 and "năm" in low[i:j]:
            return "", 0            # "quý một năm hai..."
        follow = low[j] if j < n else ""
        if run >= 3 or (run >= 1 and (follow in _POINTS and j + 1 < n and (low[j + 1] in _ONES or low[j + 1] == "mười")
                                      or (follow == "phần" and j + 1 < n and low[j + 1] == "trăm"))):
            if run == 2 and low[i] == "năm":
                return "", 0
            for k in range(i, j):
                text += str(_ONES[low[k]])
            size = run
    if size == 0:
        return "", 0
    j = i + size
    if j + 1 < n and low[j] in _POINTS and (low[j + 1] in _ONES or low[j + 1] == "mười"):
        tail, more = _below_hundred(low, j + 1)
        if more == 0:
            k = j + 1
            tail_text = ""
            while k < n and low[k] in _ONES and k - j <= 3 and not (k > j + 1 and low[k] == "năm"):
                tail_text += str(_ONES[low[k]])
                k += 1
            if k < n and low[k] == "năm" and tail_text == "0":
                tail_text += "5"
                k += 1
            more = k - j - 1
        else:
            tail_text = str(tail)
        text += "," + tail_text
        j += 1 + more
    if j + 1 < n and low[j] == "phần" and low[j + 1] == "trăm":
        text += "%"
        j += 2
    return text, j - i


def digits_for_words(text: str) -> str:
    """"tăng sáu mươi mốt phẩy hai phần trăm" -> "tăng 61,2%", "quý một năm hai không hai hai" -> "quý một năm 2022"."""
    words = ws_words(text)
    low = [strip_punct(w).lower() for w in words]
    out: list[str] = []
    i = 0
    while i < len(words):
        number, size = _spoken_number(low, i) if low[i] in _ONES or low[i] == "mười" else ("", 0)
        if size > 1:
            last = words[i + size - 1]
            keep = len(last)
            while keep > 0 and last[keep - 1] in ",.;:!?":
                keep -= 1
            out.append(number + last[keep:])
            i += size
        else:
            out.append(words[i])
            i += 1
    return " ".join(out)


# ------------------------------------------------------------- khớp cụm từ
def build_index(phrases: list[list[str]]) -> dict[str, list[list[str]]]:
    """Từ đầu tiên -> các cụm (mỗi cụm là danh sách từ), cụm dài xếp trước."""
    index: dict[str, list[list[str]]] = {}
    for parts in phrases:
        if not parts:
            continue
        bucket = index.get(parts[0])
        if bucket is None:
            bucket = []
            index[parts[0]] = bucket
        bucket.append(parts)
    for key in index:
        index[key].sort(key=lambda parts: -len(parts))
    return index


def match_at(words: list[str], i: int, index: dict[str, list[list[str]]]) -> int:
    """Số từ của cụm dài nhất trong index khớp tại vị trí i (0 nếu không có, hay i đã quá cuối câu)."""
    n = len(words)
    bucket = index.get(words[i]) if i < n else None
    if not bucket:
        return 0
    for parts in bucket:
        size = len(parts)
        if i + size > n:
            continue
        ok = True
        for k in range(1, size):
            if words[i + k] != parts[k]:
                ok = False
                break
        if ok:
            return size
    return 0


def find_phrase(words: list[str], index: dict[str, list[list[str]]], start: int = 0) -> int:
    """Vị trí đầu tiên (từ start) có một cụm trong index, -1 nếu không có."""
    for i in range(start, len(words)):
        if match_at(words, i, index) > 0:
            return i
    return -1


# ----------------------------------------------------- gộp từ ghép tiếng Việt
def _phrase_table() -> dict[str, list[tuple[list[str], bool]]]:
    """Âm tiết đầu -> [(các âm tiết, là_cụm_hư_từ)], cụm dài trước. Cụm hư từ được ưu tiên khi trùng."""
    table: dict[str, list[tuple[list[str], bool]]] = {}
    seen: set[str] = set()
    for phrases, is_stop in ((DATA["vi_stop_phrases"], True), (DATA["vi_lexicon"], False)):
        for phrase in phrases:
            if phrase in seen:
                continue
            seen.add(phrase)
            parts = phrase.split(" ")
            if len(parts) < 2:
                continue
            bucket = table.get(parts[0])
            if bucket is None:
                bucket = []
                table[parts[0]] = bucket
            bucket.append((parts, is_stop))
    for key in table:
        table[key].sort(key=lambda item: -len(item[0]))
    return table


_PHRASES = _phrase_table()


def segment(tokens: list[str]) -> tuple[list[str], list[bool]]:
    """Gộp các âm tiết thành từ theo từ điển (khớp dài nhất từ trái sang).

    Trả về (từ, cờ nội dung): từ ghép trong từ điển là một từ nội dung ("khách hàng"), cụm hư từ ("chúng ta",
    "tuy nhiên") là một từ không mang nội dung, âm tiết lẻ là nội dung nếu không phải hư từ."""
    words: list[str] = []
    flags: list[bool] = []
    i, n = 0, len(tokens)
    while i < n:
        token = tokens[i]
        size = 0
        is_stop = False
        bucket = _PHRASES.get(token)
        if bucket:
            for parts, stop in bucket:
                length = len(parts)
                if i + length > n:
                    continue
                ok = True
                for k in range(1, length):
                    if tokens[i + k] != parts[k]:
                        ok = False
                        break
                if ok:
                    size, is_stop = length, stop
                    break
        if size:
            words.append(" ".join(tokens[i:i + size]))
            flags.append(not is_stop)
            i += size
        else:
            words.append(token)
            flags.append(token not in STOPWORDS and len(token) > 1)
            i += 1
    return words, flags


def segment_phrases(phrases: list[str]) -> dict[str, list[list[str]]]:
    """Chỉ mục khớp cụm ở mức TỪ (sau khi gộp từ ghép), để "cần" không khớp nhầm trong "cần thiết"."""
    return build_index([segment(phrase.split(" "))[0] for phrase in phrases])


# ------------------------------------------------------------------ tách câu
# lời dẫn sang ý mới
def _phrases(key: str) -> dict[str, list[list[str]]]:
    return build_index([phrase.split(" ") for phrase in DATA[key]])


_SHIFTS = _phrases("topic_shifts")
_ITEMS = _phrases("topic_items")
_NUMBERED = _phrases("topic_numbered")
_ORDINALS = _phrases("topic_ordinals")
_NUMBERS = _phrases("topic_numbers")
SOFT_LEAD = set(DATA["topic_soft_lead"])
CUE_HOLD = set(DATA["cue_hold"])
_YEAR_WORDS = {"nay", "ngoái", "sau", "trước", "tới", "học", "mới", "đó", "ấy", "này"}


def item_at(bare: list[str], i: int) -> int:
    """"ưu điểm thứ hai", "câu hỏi cuối cùng", "phần 2", "bước ba" bắt đầu tại i: số từ của cụm; không phải thì 0.
    Phải có danh từ đứng trước nên "thứ hai" (ngày trong tuần) không bị nhầm."""
    n = len(bare)
    if i > 0 and (bare[i - 1] + " " + bare[i]) in COMPOUNDS:
        return 0        # "chú ý | một chút", "kết quả": danh từ là đuôi của một từ ghép
    size = match_at(bare, i, _ITEMS)
    if size > 0 and i + size < n:
        more = match_at(bare, i + size, _ORDINALS)
        if more > 0:
            return size + more
    size = match_at(bare, i, _NUMBERED)
    if size > 0 and i + size < n:
        j = i + size
        more = match_at(bare, j, _NUMBERS)
        if more > 0:
            end = j + more
            if end < n:
                if (bare[end - 1] + " " + bare[end]) in COMPOUNDS:
                    return 0    # "ý một chút", "câu hai bên"
                if bare[end - 1] == "năm" and (bare[end] in _YEAR_WORDS or is_number(bare[end])):
                    return 0    # "bài năm ngoái", "phần năm 2026"
            return size + more
    return 0


def shift_at(bare: list[str], i: int) -> int:
    """Lời dẫn chắc chắn sang ý mới bắt đầu tại i ("chuyển sang", "về phần", "câu hỏi thứ hai"): số từ; không có thì 0."""
    size = match_at(bare, i, _SHIFTS)
    if size > 0 and not (i > 0 and (bare[i - 1] + " " + bare[i]) in COMPOUNDS):
        return size
    return item_at(bare, i)


def _shift_starts(bare: list[str]) -> list[bool]:
    """Chỗ nên cắt một câu quá dài: ngay trước lời dẫn sang ý, kể cả từ đệm đứng trước nó ("và cái | ưu điểm thứ hai")."""
    n = len(bare)
    starts = [False] * n
    i = 0
    while i < n:
        size = shift_at(bare, i)
        if size == 0:
            i += 1
            continue
        j = i
        while j > 0 and i - j < 3 and bare[j - 1] in SOFT_LEAD:
            j -= 1
        starts[j] = True
        i += size
    return starts


# ------------------------------------------------------ cắt câu nói dài
CLAUSE_WORDS = 28        # câu ngắn hơn thì để nguyên
CLAUSE_REACH = 42        # một mệnh đề dài nhất chừng này từ (chỉ khi không có chỗ nào cắt được)
_CLAUSE = ((DATA["clause_end"], DATA["clause_start"], DATA["clause_start2"]), (DATA["clause_end_en"], DATA["clause_start_en"], {}))


def _due_inside(bare: list[str]) -> list[bool]:
    """Chỗ cắt nằm giữa một cụm thời hạn ("thứ năm | tuần sau", "cuối | tuần này"): cắt ở đó là mất hạn chót."""
    n = len(bare)
    inside = [False] * n
    offsets = []
    pos = 0
    for word in bare:
        offsets.append(pos)
        pos += len(word) + 1
    text = " ".join(bare)
    k = 0
    for match in DUE_RE.finditer(text):
        start, stop = match.start(), match.end()
        if (start > 0 and is_word_char(text[start - 1])) or (stop < len(text) and is_word_char(text[stop])):
            continue
        while k < n and offsets[k] <= start:
            k += 1
        while k < n and offsets[k] < stop:
            inside[k] = True
            k += 1
    return inside


def _same_number(bare: list[str], i: int) -> bool:
    """Hai từ hai bên vị trí i thuộc cùng một con số: "hai | không hai hai", "bốn | mươi", "sáu | phẩy ba phần trăm"."""
    a, b = bare[i - 1], bare[i]
    if a not in _ONES and a not in _SCALES and a not in _POINTS:
        return False
    if b in _SCALES or b in _POINTS:
        return True
    if b == "phần" and i + 1 < len(bare) and bare[i + 1] == "trăm":
        return True
    # "một không gian", "năm nay" không phải là số: cần một chữ số nữa ở sau, hoặc hàng ở ngay trước
    if b not in _ONES:
        return False
    return a in _SCALES or a in _POINTS or (i + 1 < len(bare) and (bare[i + 1] in _ONES or bare[i + 1] in _SCALES or bare[i + 1] in _POINTS))


def _clause_scores(words: list[str], bare: list[str], bonds: set[str] | None = None) -> list[int]:
    """Điểm đặt chỗ ngắt trước từng từ: từ trước hay kết thúc mệnh đề ("ạ", "rồi"; không phải "của", "những"), từ sau hay mở
    đầu mệnh đề ("nhưng", "nếu"; không phải "này", "nhau"). Bảng điểm học từ văn bản có dấu câu."""
    n = len(words)
    ends, starts, pairs = _CLAUSE[0 if detect_language(" ".join(words)) == "vi" else 1]
    shifts = _shift_starts(bare)
    inside = _due_inside(bare)
    scores = [0] * n
    for i in range(1, n):
        begin = starts.get(bare[i], 0)
        if i + 1 < n:
            pair = pairs.get(bare[i] + " " + bare[i + 1])
            if pair is not None and pair > begin:
                begin = pair
        value = ends.get(bare[i - 1], 0) + begin
        if words[i - 1][-1:] in (",", ";", ":"):
            value += 40
        if shifts[i]:
            value += 50
        joined = bare[i - 1] + " " + bare[i]
        if joined in PAIRS or (bonds and joined in bonds) or _same_number(bare, i):
            value -= 60
        if inside[i]:
            value -= 300
        scores[i] = value
    return scores


def clause_scores(words: list[str]) -> list[int]:
    return _clause_scores(words, [strip_punct(w).lower() for w in words])


def end_score(word: str) -> int:
    """Từ này hay kết thúc mệnh đề (dương) hay không (âm), theo bảng điểm tiếng Việt."""
    return _CLAUSE[0][0].get(word, 0)


def edge_scores(bare: list[str]) -> int:
    """Câu có trọn vẹn không: từ đầu có hay mở mệnh đề, từ cuối có hay kết mệnh đề (âm nhiều là câu bị cắt cụt)."""
    n = len(bare)
    if n == 0:
        return 0
    ends, starts, pairs = _CLAUSE[0 if detect_language(" ".join(bare)) == "vi" else 1]
    begin = starts.get(bare[0], 0)
    if n > 1:
        pair = pairs.get(bare[0] + " " + bare[1])
        if pair is not None and pair > begin:
            begin = pair
    return begin + ends.get(bare[n - 1], 0)


def _clause_cost(size: int) -> int:
    if size < 4:
        return 60
    if size < 7:
        return 25
    if size <= 24:
        return 0
    if size <= CLAUSE_WORDS:
        return 3 * (size - 24)
    return 12 + 15 * (size - CLAUSE_WORDS)


CUE_LEFT = 6             # lời dẫn sang ý nằm giữa câu: phần trước nó phải đủ chừng này từ mới tách riêng


def _split_at_cue(sentence: str, words: list[str], bare: list[str]) -> list[str]:
    """Lời nói không dấu câu hay dính hai ý vào một câu: "...vừa sức với các bạn thôi | rồi bây giờ chúng mình sẽ sang phần hai".
    Câu có dấu phẩy, hai chấm là câu viết đã có người ngắt sẵn: để nguyên."""
    n = len(words)
    if n < CUE_LEFT + 4:
        return [sentence]
    for word in words[:n - 1]:
        if word[-1:] in (",", ";", ":"):
            return [sentence]
    starts = _shift_starts(bare)
    parts: list[str] = []
    begin = 0
    for i in range(CUE_LEFT, n - 3):
        # "ca đêm tạm chuyển sang khu lắp ráp": "chuyển sang" là việc đang nói, không phải lời dẫn sang ý khác
        if starts[i] and i - begin >= CUE_LEFT and bare[i - 1] not in CUE_HOLD:
            parts.append(" ".join(words[begin:i]))
            begin = i
    parts.append(" ".join(words[begin:]))
    return parts


def split_long(sentence: str, max_tokens: int = CLAUSE_WORDS, bonds: set[str] | None = None) -> list[str]:
    """Tách một 'câu' quá dài (thường do lời nói không có dấu câu) thành các mệnh đề ngắn hơn, chọn các chỗ ngắt cùng lúc
    cho cả câu (quy hoạch động) để không mệnh đề nào bị cắt cụt ở "là", "của", "những"."""
    words = ws_words(sentence)
    n = len(words)
    bare = [strip_punct(w).lower() for w in words]
    if n <= max_tokens:
        return _split_at_cue(sentence, words, bare)
    scores = _clause_scores(words, bare, bonds)
    costs = [_clause_cost(size) for size in range(CLAUSE_REACH + 1)]
    best = [0] * (n + 1)
    back = [0] * (n + 1)
    for end in range(1, n + 1):
        found = False
        for size in range(1, min(end, CLAUSE_REACH) + 1):
            i = end - size
            value = best[i] + costs[size] + ((20 - scores[i]) if i > 0 else 0)
            if not found or value < best[end]:
                best[end] = value
                back[end] = i
                found = True
    cuts = []
    j = n
    while j > 0:
        cuts.append(j)
        j = back[j]
    cuts.reverse()
    parts = []
    start = 0
    for end in cuts:
        parts.append(" ".join(words[start:end]))
        start = end
    return parts


# ------------------------------------------------- nối các câu vừa nhận dạng thành bản ghi, giữ lại chỗ nghỉ lâu
PAUSE_LONG = (200, 0.5, 8)       # nghỉ rất lâu: gấp 2 lần nhịp thường của người nói, ít nhất nửa giây, chỉ 8% số chỗ nghỉ dài nhất
PAUSE_MID = (140, 0.3, 25)       # nghỉ lâu hơn thường
PAUSE_USUAL = 0.35               # nhịp nghỉ giữa hai câu khi chưa đủ số liệu
_BACKCHANNEL = set(DATA["backchannel"])


def _pause_limit(ordered: list[float], usual: float, rule: tuple[int, float, int]) -> float:
    percent, floor, share = rule
    limit = max(floor, usual * percent / 100)
    if len(ordered) >= 12:
        limit = max(limit, ordered[len(ordered) - 1 - len(ordered) * share // 100])
    return limit


def join_utterances(items: list[tuple[str, float]], glue: bool = True) -> str:
    """items: (câu, số giây im lặng ngay trước câu đó; 0 nếu không biết). Trả về bản ghi: nghỉ lâu hơn thường thì xuống dòng, nghỉ
    rất lâu thì cách một dòng trống. Mốc so là nhịp nghỉ của chính người nói trong bản ghi này. glue: mẩu một, hai từ bị rời ra vì
    người nói kéo dài giọng ("Đầu." "Tiên." "Thì chúng ta...") được nối vào câu sau; bộ nhận dạng tự biết dấu câu thì không cần."""
    glued: list[tuple[str, float]] = []
    carry = ""
    carry_gap = 0.0
    for text, gap in items:
        text = normalize_ws(text)
        if not text:
            continue
        if carry:
            text = carry + " " + text[:1].lower() + text[1:]
            gap = max(gap, carry_gap)
            carry = ""
        words = text.split(" ")
        bare = " ".join([strip_punct(w).lower() for w in words])
        if glue and len(words) <= 2 and bare not in _BACKCHANNEL:
            carry = text.rstrip(".")
            carry_gap = gap
            continue
        glued.append((text, gap))
    if carry:
        glued.append((carry + ".", carry_gap))
    known = sorted([gap for _, gap in glued[1:] if gap > 0])
    usual = PAUSE_USUAL
    if len(known) >= 8:
        usual = max(0.1, known[len(known) // 2])
    elif known:
        usual = max(usual, known[0])        # vài câu mà câu nào cũng cách nhau lâu: đó là nhịp nói, không phải sang ý
    very_long = _pause_limit(known, usual, PAUSE_LONG)
    longer = _pause_limit(known, usual, PAUSE_MID)
    out = ""
    for k in range(len(glued)):
        text, gap = glued[k]
        if k > 0:
            out += "\n\n" if gap >= very_long else ("\n" if gap >= longer else " ")
        out += text
    return out


def split_with_gaps(text: str) -> list[tuple[str, int]]:
    """Tách theo dấu kết câu (. ! ? …) có khoảng trắng theo sau và theo dấu xuống dòng. Kèm mỗi câu là chỗ ngăn trước nó:
    0 cùng dòng, 1 xuống dòng, 2 có dòng trống (người nói nghỉ lâu, hoặc người viết sang đoạn mới)."""
    out: list[tuple[str, int]] = []
    n = len(text)
    start = 0
    i = 0
    lines = 0
    while i < n:
        ch = text[i]
        cut = -1
        if ch == "\n":
            cut = i
        elif ch in _SENT_END and i + 1 < n and _WS_ONE_RE.match(text[i + 1]):
            cut = i + 1
            if ch == ".":
                # "TP. Hồ Chí Minh", "Mr. An": dấu chấm của chữ viết tắt không kết câu
                j = i
                while j > start and text[j - 1].isalpha():
                    j -= 1
                if text[j:i].lower() in ABBREVIATIONS and (j == start or not is_word_char(text[j - 1])):
                    cut = -1
        if cut < 0:
            i += 1
            continue
        piece = normalize_edges(text[start:cut])
        if piece:
            out.append((piece, min(2, lines) if out else 0))
            lines = 0
        i = cut
        while i < n and _WS_ONE_RE.match(text[i]):
            if text[i] == "\n":
                lines += 1
            i += 1
        start = i
    piece = normalize_edges(text[start:])
    if piece:
        out.append((piece, min(2, lines) if out else 0))
    return out


def normalize_edges(text: str) -> str:
    """Bỏ khoảng trắng hai đầu (không đụng tới bên trong, để câu vẫn là một đoạn nguyên văn của transcript)."""
    start, end = 0, len(text)
    while start < end and _WS_ONE_RE.match(text[start]):
        start += 1
    while end > start and _WS_ONE_RE.match(text[end - 1]):
        end -= 1
    return text[start:end]


_TAIL_CUES = _phrases("topic_tail_cues")
_TAIL_FILL = _phrases("topic_tail_fill")
TAIL_REACH = 8


def _cue_tail(bare: list[str]) -> int:
    """Vị trí bắt đầu của lời dẫn bị rớt lại ở cuối câu ("... này | tiếp theo là"); không có thì trả về độ dài câu."""
    n = len(bare)
    for i in range(max(0, n - TAIL_REACH), n):
        size = match_at(bare, i, _TAIL_CUES)
        if size == 0 or (i > 0 and (bare[i - 1] + " " + bare[i]) in COMPOUNDS):
            continue
        pos = i + size
        while pos < n:
            step = match_at(bare, pos, _TAIL_CUES)
            if step == 0:
                step = match_at(bare, pos, _TAIL_FILL)
            if step == 0:
                break
            pos += step
        # "ngày thứ hai", "bài tiếp theo": không có "là, về, thì" theo sau thì đó là phần của câu trước
        if pos == n and i + size < n:
            return i
    return n


def _lower_first(text: str) -> str:
    """Hạ chữ hoa đầu câu khi nối vào sau lời dẫn, trừ tên riêng nhiều chữ hoa ("Hà Nội", "FPT")."""
    words = text.split(" ")
    first = words[0]
    if len(first) > 1 and first[1:] != first[1:].lower():
        return text
    if len(words) > 1 and words[1][:1] != words[1][:1].lower():
        return text
    return text[:1].lower() + text[1:]


MEND_SCORE = -35         # điểm đặt chỗ ngắt thấp hơn mức này thì dấu chấm ở đó gần như chắc chắn là nhầm


def _bonds(low: list[list[str]]) -> set[str]:
    """Cặp âm tiết hầu như luôn đi liền nhau trong chính bài này ("nước hoa", "xuân quỳnh"): coi như một từ, không cắt ở giữa."""
    single: dict[str, int] = {}
    pairs: dict[str, int] = {}
    for words in low:
        for i in range(len(words)):
            single[words[i]] = single.get(words[i], 0) + 1
            if i > 0 and words[i - 1] not in STOPWORDS and words[i] not in STOPWORDS:
                pair = words[i - 1] + " " + words[i]
                pairs[pair] = pairs.get(pair, 0) + 1
    out: set[str] = set()
    for pair, count in pairs.items():
        a, b = pair.split(" ")
        if count >= 2 and a and b and count * 5 >= min(single[a], single[b]):
            out.add(pair)
    return out


def _mend(raws: list[tuple[str, int]], low: list[list[str]], bonds: set[str]) -> list[tuple[str, int]]:
    """Máy nhận dạng chấm câu theo chỗ người nói ngừng, nên có khi chấm vào giữa một từ vì họ ngập ngừng: "về cái thiết. Kế của
    đa số", "một cái công. Ty ở bên ngoài". Nối lại, và bỏ luôn quãng dừng ở đó: dừng giữa chừng một từ không phải là sang ý.
    Chỉ làm với lời nói chưa có dấu phẩy; văn bản người gõ giữ nguyên."""
    total = 0
    commas = 0
    for raw, _ in raws:
        for word in ws_words(raw):
            total += 1
            if word[-1:] == ",":
                commas += 1
    if commas * 200 >= total:
        return raws
    out: list[tuple[str, int]] = []
    for k in range(len(raws)):
        raw, gap = raws[k]
        if k == 0 or not low[k - 1] or not low[k] or raws[k - 1][0][-1:] != ".":
            out.append((raw, gap))
            continue
        left, right = low[k - 1], low[k]
        a, b = left[len(left) - 1], right[0]
        joined = a + " " + b
        broken = False
        if a not in HONORIFICS and b not in HONORIFICS:
            taken = (len(left) > 1 and (left[len(left) - 2] + " " + a) in PAIRS) or \
                    (len(right) > 1 and (b + " " + right[1]) in PAIRS)
            broken = (not taken and (joined in PAIRS or joined in bonds)) or _same_number(left[len(left) - 1:] + right[:2], 1)
        if not broken and not shift_at(right, 0):
            around = left[max(0, len(left) - 3):] + right[:3]
            broken = _clause_scores(around, around)[min(3, len(left))] <= MEND_SCORE
        if broken:
            before, before_gap = out[len(out) - 1]
            out[len(out) - 1] = (before[:len(before) - 1] + " " + _lower_first(raw), before_gap)
        else:
            out.append((raw, gap))
    return out


def _split_turn(turn: str, spans: list[tuple[int, int]], max_tokens: int, bonds: set[str]) -> list[str]:
    """Tách một lượt nói; các đoạn trong spans (lời giao việc) giữ nguyên vẹn, phần còn lại tách như thường."""
    if not spans:
        return split_long(turn, max_tokens, bonds)
    words = ws_words(turn)
    parts: list[str] = []
    begin = 0
    for start, end in spans:
        if start > begin:
            parts.extend(split_long(" ".join(words[begin:start]), max_tokens, bonds))
        parts.append(" ".join(words[start:end]))
        begin = end
    if begin < len(words):
        parts.extend(split_long(" ".join(words[begin:]), max_tokens, bonds))
    return parts


def split_sentences_with_gaps(text: str, max_tokens: int = CLAUSE_WORDS, find_spans=None) -> list[tuple[str, int]]:
    """Các câu của bản ghi, mỗi câu kèm chỗ ngăn trước nó (0, 1, 2 như split_with_gaps). find_spans(các lượt nói) trả các đoạn
    không được cắt ngang trong từng lượt nói: [(từ vị trí nào, tới vị trí nào)]."""
    pieces: list[tuple[str, int]] = []
    carry = ""
    carry_gap = 0
    raws = split_with_gaps(text or "")
    low = [[strip_punct(w).lower() for w in ws_words(raw)] for raw, _ in raws]
    bonds = _bonds(low)
    raws = _mend(raws, low, bonds)
    for k in range(len(raws)):
        raw, gap = raws[k]
        if carry:
            raw = carry + " " + _lower_first(raw)
            gap = max(gap, carry_gap)
            carry = ""
        if k + 1 < len(raws):
            words = ws_words(raw)
            at = _cue_tail([strip_punct(w).lower() for w in words])
            if at < len(words):
                carry = " ".join(words[at:]).rstrip(".")
                carry_gap = 0
                if at == 0:
                    carry_gap = gap
                    continue
                raw = " ".join(words[:at]) + "."
        pieces.append((raw, gap))
    sentences: list[tuple[str, int]] = []
    spans = find_spans([raw for raw, _ in pieces]) if find_spans else [[] for _ in pieces]
    for (raw, gap), kept in zip(pieces, spans):
        for part in _split_turn(raw, kept, max_tokens, bonds):
            if part:
                sentences.append((part, gap))
                gap = 0
    return sentences


def split_sentences(text: str, max_tokens: int = CLAUSE_WORDS) -> list[str]:
    return [sentence for sentence, _ in split_sentences_with_gaps(text, max_tokens)]


# -------------------------------------------------------------- câu đã phân tích
class Sentence:
    """Một câu kèm các dạng tách từ dùng lại nhiều lần."""

    __slots__ = ("idx", "text", "cased", "tokens", "words", "flags", "content", "cset", "ntok", "score",
                 "question", "greeting", "decision", "action", "owner", "due", "parts", "has_number", "repeat", "gap")

    def __init__(self, idx: int, text: str, gap: int = 0):
        self.idx = idx
        self.text = text
        self.gap = gap              # chỗ ngăn trước câu: 0 cùng dòng, 1 xuống dòng, 2 có dòng trống
        self.cased = tokenize_cased(text)
        self.tokens = [t.lower() for t in self.cased]
        self.words, self.flags = segment(self.tokens)
        self.content = [w for w, flag in zip(self.words, self.flags) if flag]
        self.cset = set(self.content)
        self.ntok = len(self.tokens)
        self.score = 0.0
        self.question = False
        self.greeting = False
        self.decision = False
        self.action = False
        self.owner = ""
        self.due = ""
        self.parts = []             # câu giao nhiều việc: [(đoạn câu, người, hạn)]; một việc thì để trống
        self.has_number = False
        self.repeat = False


def analyze_sentences(text: str, find_spans=None) -> list[Sentence]:
    sentences = [Sentence(i, s, gap) for i, (s, gap) in enumerate(split_sentences_with_gaps(nfc(text), CLAUSE_WORDS, find_spans))]
    # câu lặp lại nguyên văn (người nói nhắc lại, transcript bị dán hai lần): chỉ tính lần đầu
    seen: set[str] = set()
    for sentence in sentences:
        key = " ".join(sentence.tokens)
        if key in seen:
            sentence.repeat = True
        else:
            seen.add(key)
    return sentences


def contains_words(words: list[str], parts: list[str]) -> bool:
    size = len(parts)
    if size == 0:
        return False
    for i in range(len(words) - size + 1):
        ok = True
        for k in range(size):
            if words[i + k] != parts[k]:
                ok = False
                break
        if ok:
            return True
    return False


def contains_phrase(sentence: str, phrase: str) -> bool:
    return contains_words(tokenize(sentence), tokenize(phrase))


# ------------------------------------------------------------------ từ khóa
class KeyStats:
    """Thống kê cụm từ nội dung: số lần xuất hiện, vị trí đầu, số từ, số lần đứng riêng, số lần viết hoa giữa câu."""

    def __init__(self) -> None:
        self.count: dict[str, int] = {}
        self.first: dict[str, int] = {}
        self.parts: dict[str, list[str]] = {}
        self.standalone: dict[str, int] = {}
        self.proper: dict[str, int] = {}
        self.order = 0

    def add(self, parts: list[str]) -> str:
        phrase = " ".join(parts)
        if phrase in self.count:
            self.count[phrase] += 1
        else:
            self.count[phrase] = 1
            self.first[phrase] = self.order
            self.parts[phrase] = parts
            self.order += 1
        return phrase


def keyphrase_stats(sentences: list[Sentence]) -> KeyStats:
    """Đếm từ đơn, cụm 2 và 3 từ nội dung đứng liền nhau trong cùng một câu (không vượt qua hư từ)."""
    stats = KeyStats()
    for sentence in sentences:
        words, flags = sentence.words, sentence.flags
        n = len(words)
        # từ dính liền với từ trước nó, cụm từ khóa không được cắt ở đó: "máy pha cà | phê", "phê | cũ"
        tied = [i > 0 and (words[i - 1] + " " + words[i]) in PAIRS for i in range(n)] + [False, False, False]
        # vị trí âm tiết đầu của từng từ, để biết từ đó có viết hoa giữa câu không (tên riêng, tên sản phẩm)
        offset = 0
        for i in range(n):
            word = words[i]
            size = word.count(" ") + 1
            # "chị lan", "anh hùng": âm tiết ngay sau từ xưng hô là tên người, không phải chủ đề
            named = i > 0 and size == 1 and words[i - 1] in HONORIFICS
            if flags[i] and not named:
                stats.add([word])
                left = flags[i - 1] if i > 0 else False
                right = flags[i + 1] if i + 1 < n else False
                if left and i > 1 and words[i - 2] in HONORIFICS and " " not in words[i - 1]:
                    left = False  # từ đứng trước là tên người
                if not left and not right:
                    stats.standalone[word] = stats.standalone.get(word, 0) + 1
                if offset > 0 and sentence.cased[offset][:1].isupper():
                    stats.proper[word] = stats.proper.get(word, 0) + 1
                if right and not tied[i]:
                    if not tied[i + 2]:
                        stats.add([word, words[i + 1]])
                    if i + 2 < n and flags[i + 2] and not tied[i + 3]:
                        stats.add([word, words[i + 1], words[i + 2]])
            offset += size
    return stats


def pick_keywords(stats: KeyStats, title: str = "", language: str = "vi", limit: int = 10,
                  exclude: set[str] | None = None) -> list[str]:
    """Chọn cụm từ khóa: ưu tiên cụm lặp lại, bỏ mảnh vụn nằm trọn trong cụm dài hơn, bỏ từ quá chung chung.

    exclude: các từ không được làm từ khóa (tên người tham gia, tên người phụ trách)."""
    if not stats.count or limit <= 0:
        return []
    vietnamese = language.lower().startswith("vi")
    count = stats.count
    exclude = exclude or set()
    # cụm ngắn gần như luôn đi trong một cụm dài hơn ("kế hoạch" trong "kế hoạch ra mắt") thì nhường cho cụm dài
    nested: set[str] = set()
    for phrase, parts in stats.parts.items():
        size = len(parts)
        if size < 2 or count[phrase] < 2:
            continue
        subs = [[parts[0]], [parts[size - 1]]]
        if size == 3:
            subs += [[parts[1]], [parts[0], parts[1]], [parts[1], parts[2]]]
        for sub in subs:
            key = " ".join(sub)
            if key in count and count[phrase] * 5 >= count[key] * 4:
                nested.add(key)
    # âm tiết lẻ hầu như chỉ xuất hiện trong vài cụm hai từ ("pha" trong "pha sáng", "pha tối"): nhường cho các cụm đó
    covered: dict[str, int] = {}
    for phrase, parts in stats.parts.items():
        if len(parts) == 2 and count[phrase] >= 2:
            for part in parts:
                covered[part] = covered.get(part, 0) + count[phrase]
    for word, total in covered.items():
        if " " not in word and word in count and total * 5 >= count[word] * 4:
            nested.add(word)
    title_words = segment(tokenize(title))[0] if title else []
    candidates: list[tuple[float, int, str]] = []
    fallback: list[tuple[int, str]] = []
    for phrase, parts in stats.parts.items():
        size = len(parts)
        times = count[phrase]
        all_generic = True
        excluded = False
        for part in parts:
            if part not in GENERIC:
                all_generic = False
            if part in exclude:
                excluded = True
        if all_generic or excluded:
            continue
        if size == 1:
            compound = " " in phrase
            if not compound and len(phrase) <= 2:
                continue
            proper = stats.proper.get(phrase, 0)
            if times < 2:
                # văn bản ngắn hầu như không có gì lặp lại: giữ từ ghép/tên riêng làm ứng viên dự phòng
                if compound or proper > 0:
                    fallback.append((stats.first[phrase], phrase))
                continue
            if vietnamese and not compound and proper == 0:
                if stats.standalone.get(phrase, 0) * 3 < times:
                    continue  # hiếm khi đứng riêng: nhiều khả năng chỉ là một âm tiết của từ ghép chưa có trong từ điển
                if times < 3 and not phrase.isascii():
                    continue  # âm tiết tiếng Việt lẻ thường là động từ/tính từ; từ mượn ("demo", "tiktok") thì giữ
            score = times * (1.3 if compound else 1.0)
            if proper > 0:
                score *= 1.2
        else:
            if times < 2 or parts[0] in PHRASE_EDGE_STOP or parts[size - 1] in PHRASE_EDGE_STOP:
                continue
            score = times * (1.0 + 0.5 * (size - 1))
        if phrase in nested:
            continue
        if title_words and contains_words(title_words, parts):
            score *= 1.3
        candidates.append((score, stats.first[phrase], phrase))
    candidates.sort(key=lambda item: (-item[0], item[1]))
    chosen: list[str] = []
    used: set[str] = set()
    for _, _, phrase in candidates:
        parts = stats.parts[phrase]
        clash = False
        for part in parts:
            if part in used:
                clash = True
                break
        if not clash:
            # không lấy cả cụm lẫn cụm con của nó ("đặt lịch" và "phần đặt lịch")
            for other in chosen:
                other_parts = stats.parts[other]
                if contains_words(parts, other_parts) or contains_words(other_parts, parts):
                    clash = True
                    break
        if clash:
            continue
        chosen.append(phrase)
        for part in parts:
            # âm tiết đã nhường cho cụm và từ chung chung không chặn cụm khác ("pha sáng" không chặn "pha tối")
            if len(parts) == 1 or (part not in nested and part not in GENERIC):
                used.add(part)
        if len(chosen) >= limit:
            return chosen
    if len(chosen) < 3:
        fallback.sort(key=lambda item: item[0])
        for _, phrase in fallback:
            if phrase in used or phrase in nested:
                continue
            chosen.append(phrase)
            used.add(phrase)
            if len(chosen) >= min(limit, 5):
                break
    return chosen


def extract_keywords(text: str, limit: int = 10, language: str = "vi") -> list[str]:
    """Trích từ khóa: ưu tiên cụm từ lặp lại, sau đó đến từ đơn."""
    return pick_keywords(keyphrase_stats(analyze_sentences(text)), "", resolve_language(language, text), limit)


# --------------------------------------------------------------- chấm điểm câu
def score_sentences(sentences: list[Sentence], stats: KeyStats, keywords: list[str]) -> None:
    """Điểm nội dung của từng câu: từ càng hay được nhắc và càng chứa cụm từ khóa thì điểm càng cao."""
    max_count = 0
    for phrase, parts in stats.parts.items():
        if len(parts) == 1 and stats.count[phrase] > max_count:
            max_count = stats.count[phrase]
    keyword_parts = [stats.parts[k] for k in keywords if k in stats.parts]
    for sentence in sentences:
        if sentence.ntok < 4 or max_count == 0:
            sentence.score = 0.0
            continue
        total = 0.0
        for word in sentence.content:
            total += stats.count.get(word, 0) / max_count
        for parts in keyword_parts:
            if contains_words(sentence.words, parts):
                total += 0.8
        sentence.score = total / math.sqrt(sentence.ntok)


def top_sentences(text: str, limit: int | None = None) -> list[str]:
    sentences = analyze_sentences(text)
    if not sentences:
        return []
    if limit is None:
        limit = max(3, min(8, len(sentences) // 6 + 2))
    stats = keyphrase_stats(sentences)
    score_sentences(sentences, stats, pick_keywords(stats))
    ranked = [s for s in sentences if s.ntok >= 4 and not s.repeat]
    ranked.sort(key=lambda s: (-s.score, s.idx))
    best = ranked[:limit]
    best.sort(key=lambda s: s.idx)
    return [s.text for s in best]


# ------------------------------------------------------------ nhận ngôn ngữ
_VI_LETTERS = set("ăâđêôơưĂÂĐÊÔƠƯ")


def detect_language(text: str, default: str = "vi") -> str:
    """vi nếu văn bản có chữ cái riêng của tiếng Việt, en nếu toàn chữ Latinh không dấu, mặc định khi không có chữ."""
    letters = 0
    vietnamese = 0
    for ch in text[:4000]:
        if ch.isalpha():
            letters += 1
            if ch in _VI_LETTERS or "Ạ" <= ch <= "ỹ":
                vietnamese += 1
    if letters == 0:
        return default
    return "vi" if vietnamese * 50 >= letters else "en"


def resolve_language(language: str | None, text: str) -> str:
    lang = normalize_edges(language or "").lower()
    if lang.startswith("vi"):
        return "vi"
    if lang.startswith("en"):
        return "en"
    return detect_language(text)
