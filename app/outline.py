"""Chia bản ghi thành từng Ý theo mạch nói, rồi đặt tên cho mỗi ý: khung của sơ đồ tư duy.

Một ranh giới giữa hai câu được coi là chỗ sang ý mới khi cộng các dấu hiệu lại thì "đáng" hơn là nói tiếp:
  1. từ ngữ: hai bên dùng vốn từ khác nhau (mô hình của Utiyama & Isahara 2001, giải bằng quy hoạch động nên các ranh
     giới được chọn cùng lúc cho cả bài, không phải xét từng chỗ một);
  2. quãng dừng: người nói nghỉ lâu hơn hẳn nhịp thường của chính họ (bản ghi mang theo dưới dạng xuống dòng, dòng trống);
  3. lời dẫn sang ý: "tiếp theo", "về phần...", "vấn đề thứ hai"...;
  4. lời nói tiếp ý cũ: "vì vậy", "điều này", "nó"... thì gần như chắc chắn chưa sang ý mới.
Không dấu hiệu nào là bắt buộc: bản ghi không có quãng dừng (dán văn bản vào) vẫn chia được bằng các dấu hiệu còn lại.

Bản JavaScript tương ứng nằm trong app/static/engine.js; mọi phép tính dùng số nguyên (log làm tròn theo UNIT) để hai
bên cho cùng kết quả tuyệt đối."""
from __future__ import annotations

import math

from .engine_data import DATA
from .textutil import (
    COMPOUNDS,
    GENERIC,
    PAIRS,
    STOPWORDS,
    KeyStats,
    Sentence,
    build_index,
    capitalize_first,
    digits_for_words,
    find_phrase,
    is_number,
    item_at,
    keyphrase_stats,
    match_at,
    pick_keywords,
    segment,
    strip_punct,
    tokenize,
    truncate,
    ws_words,
)

UNIT = 4096          # 1 đơn vị log tự nhiên
CAP = 240            # một ý dài nhất chừng này câu
STEM = 6             # từ không dấu dài hơn chừng này chữ cái thì so theo phần đầu ("organize", "organization")
CUE_REACH = 12       # lời dẫn sang ý phải nằm trong chừng này từ đầu câu
# trọng số các dấu hiệu (đơn vị log), chỉnh trên lời nói thật
WEIGHTS = {
    "split": 0.6,      # giá của mỗi lần tách, nhân với log(số từ nội dung)
    "short": 12.0,     # thêm giá cho ý quá ngắn, giảm dần tới 0 khi đủ LEAST từ
    "blank": 3.0,      # có dòng trống: nghỉ rất lâu
    "line": 1.5,       # xuống dòng: nghỉ lâu hơn thường
    "main": 5.0,       # "vấn đề thứ hai", "phần 3"
    "shift": 3.0,      # "chuyển sang", "còn về"
    "ask": 5.0,        # "vậy thì nhược điểm là gì"
    "open": 3.0,       # câu mở bằng "tiếp theo", "đầu tiên"
    "sub": 0.0,        # "ưu điểm thứ hai": mục con của ý đang nói, không tính là sang ý cũng không cản
    "agenda": -3.0,    # mục lục đọc ở đầu bài: "bài gồm ba phần: một là..., hai là..."
    "answer": -1.5,    # câu ngay sau câu hỏi: là câu trả lời
    "cont": -5.0,      # câu mở bằng lời nói tiếp ý cũ
}
LEAST = 60           # số từ tối thiểu nên có của một ý


def _phrases(key: str) -> dict[str, list[list[str]]]:
    return build_index([phrase.split(" ") for phrase in DATA[key]])


_OPENERS = _phrases("topic_openers")
_CONTINUERS = _phrases("topic_continuers")
_LEAD = _phrases("lead_fillers")
_SHIFTS = _phrases("topic_shifts")
_ITEMS = _phrases("topic_items")
_NUMBERED = _phrases("topic_numbered")
_FIRST = _phrases("topic_first")
_ASK_LEADS = _phrases("topic_ask_leads")
_ASK_ENDS = _phrases("topic_ask_ends")
_QUESTIONS = _phrases("topic_questions")
_DENIALS = set(DATA["topic_ask_denials"])
_BARE_FIRST = _phrases("topic_bare_first")
_BARE_NEXT = _phrases("topic_bare_next")
_MAIN_ITEMS = set(DATA["topic_main_items"])
_LOOSE_ITEMS = set(DATA["topic_loose_items"])


def _ilog(value: float) -> int:
    return int(math.floor(math.log(value) * UNIT + 0.5))


def bare_words(text: str) -> list[str]:
    """Các từ tách theo khoảng trắng, viết thường, bỏ dấu câu dính ở hai đầu."""
    out = []
    for word in ws_words(text):
        bare = strip_punct(word).lower()
        if bare:
            out.append(bare)
    return out


def _strip_lead(bare: list[str]) -> int:
    """Vị trí từ đầu tiên không phải từ đệm ("à", "rồi", "thì")."""
    i = 0
    for _ in range(4):
        if i >= len(bare):
            break
        size = match_at(bare, i, _LEAD)
        if size == 0:
            break
        i += size
    return i


def _asks(bare: list[str]) -> bool:
    """Người nói tự nêu câu hỏi để vào ý: "vậy thì nhược điểm của X là gì", "thế nào là X", "có nên mua X hay không". "Thế nên..." là nói
    tiếp ý cũ, "vậy thì không có vấn đề gì" là câu phủ định: đều không phải câu hỏi."""
    n = len(bare)
    start = 0
    size = match_at(bare, 0, _ASK_LEADS) if n else 0
    if size > 0:
        start = size
    if start >= n:
        return False
    if match_at(bare, start, _QUESTIONS) > 0:
        return True
    if size == 0 or match_at(bare, 0, _CONTINUERS) > size:
        return False
    for i in range(start + 1, min(n, start + 20)):
        if match_at(bare, i, _ASK_ENDS) > 0 and not (bare[i] == "gì" and any(word in _DENIALS for word in bare[max(0, i - 4):i])):
            return True
    return False


def cues_of(bare: list[str]) -> list[str]:
    """Các dấu hiệu ở đầu câu, cộng dồn được: "shift" (chuyển sang, còn về), "ask" (tự hỏi để vào ý), "open" (mở câu bằng "tiếp theo",
    "về..."); hoặc "cont" (mở câu bằng lời nói tiếp ý cũ: "vì vậy", "nó")."""
    n = len(bare)
    cues: list[str] = []
    for i in range(min(n, CUE_REACH)):
        if match_at(bare, i, _SHIFTS) > 0 and not (i > 0 and (bare[i - 1] + " " + bare[i]) in COMPOUNDS):
            cues.append("shift")
            break
    if _asks(bare):
        cues.append("ask")
    i = 0
    for _ in range(4):
        if i >= n:
            break
        if match_at(bare, i, _OPENERS) > 0:
            cues.append("open")
            break
        if match_at(bare, i, _CONTINUERS) > 0:
            if not cues:
                cues.append("cont")
            break
        size = match_at(bare, i, _LEAD)
        if size == 0:
            break
        i += size
    return cues


def item_of(bare: list[str]) -> tuple[str, bool]:
    """Mục của một liệt kê nêu ở đầu câu: (danh từ, có phải mục đầu tiên). "cái ưu điểm thứ hai là..." -> ("ưu điểm", False);
    "thứ hai là..." không có danh từ thì dùng chữ "thứ"."""
    n = len(bare)
    for i in range(min(n, CUE_REACH)):
        size = item_at(bare, i)
        if size == 0:
            continue
        noun = match_at(bare, i, _ITEMS)
        if noun == 0 or noun >= size:
            noun = match_at(bare, i, _NUMBERED)
        return " ".join(bare[i:i + noun]), match_at(bare, i + noun, _FIRST) > 0
    start = _strip_lead(bare)
    if start < n:
        if match_at(bare, start, _BARE_FIRST) > 0:
            return "thứ", True
        if match_at(bare, start, _BARE_NEXT) > 0:
            return "thứ", False
    return "", False


def _items_inside(bare: list[str]) -> int:
    """Số mục đánh số nêu trong cùng một câu: "phần một đọc, phần hai trả lời câu hỏi, cuối cùng là phần ba" -> 3."""
    count = 0
    i = 0
    while i < len(bare):
        size = item_at(bare, i)
        if size > 0:
            count += 1
            i += size
        else:
            i += 1
    return count


def topic_cues(sentences: list[Sentence]) -> list[list[str]]:
    """Dấu hiệu trước từng câu, xét cả bài. Một liệt kê trải gần hết bài ("vấn đề thứ nhất... thứ tư") thì mỗi mục là một ý lớn
    ("main"); liệt kê gọn trong một đoạn ("ưu điểm thứ hai", "câu hỏi thứ ba") thì mục sau vẫn thuộc ý đang nói ("sub").
    Mục lục đọc ở đầu bài ("bài gồm ba phần: một là..., hai là...") không phải là chỗ sang ý."""
    n = len(sentences)
    cues: list[list[str]] = []
    items: list[tuple[int, str, bool]] = []
    for i in range(n):
        bare = bare_words(sentences[i].text)
        if _items_inside(bare) >= 3:
            cues.append(["agenda"])
            continue
        cues.append(cues_of(bare))
        noun, first = item_of(bare)
        if noun:
            items.append((i, noun, first))
    # gom các mục liền nhau thành từng liệt kê
    runs: list[list[int]] = []
    kind = ""
    for k in range(len(items)):
        _, noun, first = items[k]
        loose = noun in _LOOSE_ITEMS
        if not runs or first or (not loose and kind and noun != kind):
            runs.append([])
            kind = ""
        if not loose:
            kind = noun
        runs[-1].append(k)
    for run in runs:
        first_at = items[run[0]][0]
        last_at = items[run[len(run) - 1]][0]
        wide = len(run) >= 2 and (last_at - first_at) * 2 >= n
        agenda = len(run) >= 2 and first_at * 5 < n and last_at - first_at <= 2 * len(run) and n >= 12
        for k in run:
            i, noun, first = items[k]
            if agenda:
                cues[i] = ["agenda"]
            elif wide or noun in _MAIN_ITEMS:
                cues[i] = ["main"]
            elif first:
                cues[i] = [c for c in cues[i] if c != "cont" and (c != "open" or i * 5 < n)]
            else:
                cues[i] = ["sub"]
    for i in range(1, n):
        if sentences[i - 1].question:
            cues[i].append("answer")
    return cues


def cohesion_words(sentence: Sentence) -> list[str]:
    """Các từ dùng để so vốn từ giữa hai đoạn: từ nội dung (bỏ từ quá chung) và các cặp từ nội dung đứng liền nhau."""
    out: list[str] = []
    previous = ""
    for k in range(len(sentence.words)):
        word = sentence.words[k]
        if not sentence.flags[k] or word in GENERIC:
            previous = ""
            continue
        if len(word) > STEM and " " not in word and word.isascii():
            word = word[:STEM]
        out.append(word)
        if previous:
            out.append(previous + "_" + word)
        previous = word
    return out


def topic_costs(units: list[list[str]]) -> tuple[list[list[int]], int]:
    """costs[i][k]: giá gộp các câu i..i+k vào một ý, càng dùng lại từ của nhau thì càng rẻ. Kèm log của tổng số từ."""
    n = len(units)
    vocabulary: set[str] = set()
    total = 0
    for unit in units:
        total += len(unit)
        for word in unit:
            vocabulary.add(word)
    size = len(vocabulary)
    logs = [0]
    for value in range(1, total + size + 3):
        logs.append(_ilog(value))
    costs: list[list[int]] = []
    for i in range(n):
        freq: dict[str, int] = {}
        count = 0
        saved = 0
        row: list[int] = []
        for j in range(i, min(n, i + CAP)):
            for word in units[j]:
                seen = freq.get(word, 0)
                saved += (seen + 1) * logs[seen + 2] - seen * logs[seen + 1]
                freq[word] = seen + 1
                count += 1
            # chỉ tính một nửa: từ trong lời nói lặp theo cụm nên bằng chứng từ ngữ luôn bị thổi phồng so với lời dẫn, quãng dừng
            row.append((count * logs[count + size] - saved) // 2 if count else 0)
        costs.append(row)
    return costs, logs[max(2, total)]


def boundary_prices(gaps: list[int], cues: list[list[str]], log_total: int) -> list[int]:
    """Giá đặt ranh giới trước từng câu: giá chung trừ đi các dấu hiệu sang ý mới, cộng thêm dấu hiệu nói tiếp."""
    n = len(gaps)
    base = int(math.floor(WEIGHTS["split"] * log_total + 0.5))
    said = [0] * n
    for i in range(n):
        for cue in cues[i]:
            said[i] += int(WEIGHTS[cue] * UNIT)
    price = [0] * n
    for i in range(1, n):
        cost = base - said[i]
        if gaps[i] >= 2:
            cost -= int(WEIGHTS["blank"] * UNIT)
        elif gaps[i] == 1:
            cost -= int(WEIGHTS["line"] * UNIT)
        if said[i] > 0 and i + 1 < n and said[i + 1] > 0:
            cost -= said[i + 1] // 2    # lời dẫn kéo sang câu sau: "có những ưu điểm gì? | Đầu tiên về ưu điểm..."
        price[i] = cost
    return price


def add_short_costs(costs: list[list[int]], sizes: list[int]) -> None:
    """Cộng giá phạt vào các ý quá ngắn (dưới LEAST từ). sizes: số từ của từng câu."""
    whole = int(WEIGHTS["short"] * UNIT)
    for i in range(len(costs)):
        count = 0
        for k in range(len(costs[i])):
            count += sizes[i + k]
            if count >= LEAST:
                break
            costs[i][k] += whole * (LEAST - count) // LEAST


def best_split(costs: list[list[int]], price: list[int]) -> list[int]:
    """Cách chia rẻ nhất: vị trí câu mở đầu của từng ý (luôn bắt đầu bằng 0)."""
    n = len(costs)
    best: list[int | None] = [None] * (n + 1)
    back = [0] * (n + 1)
    best[0] = 0
    for i in range(n):
        start = best[i] + price[i]
        row = costs[i]
        for k in range(len(row)):
            value = start + row[k]
            end = i + k + 1
            if best[end] is None or value < best[end]:
                best[end] = value
                back[end] = i
    cuts: list[int] = []
    j = n
    while j > 0:
        j = back[j]
        cuts.append(j)
    cuts.reverse()
    return cuts


def best_split_into(costs: list[list[int]], price: list[int], pieces: int) -> list[int]:
    """Cách chia rẻ nhất với đúng `pieces` ý."""
    n = len(costs)
    previous: list[int | None] = [None] * (n + 1)
    previous[0] = 0
    backs: list[list[int]] = []
    for _ in range(pieces):
        current: list[int | None] = [None] * (n + 1)
        back = [0] * (n + 1)
        for i in range(n):
            if previous[i] is None:
                continue
            start = previous[i] + price[i]
            row = costs[i]
            for k in range(len(row)):
                value = start + row[k]
                end = i + k + 1
                if current[end] is None or value < current[end]:
                    current[end] = value
                    back[end] = i
        backs.append(back)
        previous = current
    if previous[n] is None:      # dài quá CAP * pieces câu: đành để nguyên cách chia mịn hơn
        return best_split(costs, price)
    cuts: list[int] = []
    j = n
    for k in range(pieces - 1, -1, -1):
        j = backs[k][j]
        cuts.append(j)
    cuts.reverse()
    return cuts


class Splitter:
    """Chia bài thành các ý. Giữ lại bảng giá để chia lại được sau khi bỏ một ranh giới."""

    def __init__(self, sentences: list[Sentence], cues: list[list[str]]):
        self.n = len(sentences)
        self.costs, log_total = topic_costs([cohesion_words(s) for s in sentences])
        add_short_costs(self.costs, [s.ntok for s in sentences])
        self.price = boundary_prices([s.gap for s in sentences], cues, log_total)

    def split(self, at_least: int, at_most: int) -> list[int]:
        """Vị trí câu mở đầu của từng ý, số ý nằm trong khoảng cho trước."""
        if self.n == 0:
            return []
        at_most = min(at_most, self.n)
        if at_most < 2:
            return [0]
        cuts = best_split(self.costs, self.price)
        if len(cuts) > at_most:
            cuts = best_split_into(self.costs, self.price, at_most)
        elif len(cuts) < min(at_least, at_most):
            cuts = best_split_into(self.costs, self.price, min(at_least, at_most))
        return cuts


# ------------------------------------------------------------ đặt tên cho ý
_NAMERS = _phrases("topic_namers")
_NAME_SKIP = _phrases("topic_name_skip")
_NAME_STOPS = _phrases("topic_name_stops")
_QUESTION_ENDS = _phrases("topic_question_ends")
_WHAT_ABOUT = _phrases("topic_what_about")
_WHAT_ENDS = _phrases("topic_what_ends")
_NAME_TAIL = set(DATA["topic_name_tail"])
_OPENING = _phrases("topic_opening")
_CLOSING = _phrases("topic_closing")
_NAME_HEADS = set(DATA["topic_name_heads"])
_NAME_BAD = set(DATA["topic_name_bad"])
_DIGITS = {"không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "bẩy", "tám", "chín", "mười", "mốt", "tư", "lăm"}
_ABOUT_LEAD = {"đó", "thì", "còn", "rồi", "và", "à", "ờ", "ừ", "vâng", "dạ", "ok", "thế", "vậy", "tiếp", "theo", "đầu", "tiên", "nữa",
               "hai", "ba", "tư", "thứ", "chút", "riêng", "cuối", "cùng"}
NAME_WORDS = 8       # tên lấy từ lời dẫn dài nhất chừng này từ
NAME_REACH = 18      # lời dẫn phải nằm trong chừng này từ đầu câu
NAME_CHARS = 48


def _good_name(text: str) -> str:
    """Tên dùng được phải có ít nhất một từ nội dung không quá chung ("vấn đề", "phần" thì không nói lên gì)."""
    if text.lower() in _NAME_BAD:
        return ""
    words, flags = segment(tokenize(text))
    for k in range(len(words)):
        if flags[k] and words[k] not in GENERIC and len(words[k]) > 1:
            return truncate(capitalize_first(text), NAME_CHARS)
    return ""


def _take_name(words: list[str], low: list[str], j: int) -> str:
    """Cụm từ gọi tên ý bắt đầu tại j: bỏ các từ dẫn còn lại ("cái", "phần thứ hai", "là"), lấy tới từ dừng đầu tiên."""
    n = len(words)
    while j < n:
        step = match_at(low, j, _NAMERS)
        if step == 0:
            step = match_at(low, j, _NAME_SKIP)
        if step == 0:
            break
        j += step
    end = j
    while end < n and (end - j < NAME_WORDS or (end - j < NAME_WORDS + 4 and low[end] in _DIGITS and low[end - 1] in _DIGITS)):
        # từ dừng, trừ khi nó là nửa sau của một từ ghép ("thực | hiện") hay chữ số ("hai | không | hai hai")
        if match_at(low, end, _NAME_STOPS) > 0 and not (end > j and (
                (low[end - 1] + " " + low[end]) in COMPOUNDS
                or (low[end] == "không" and low[end - 1] in _DIGITS and end + 1 < n and low[end + 1] in _DIGITS))):
            break
        end += 1
        if words[end - 1][-1:] in (",", ";", ":", ".", "!", "?"):
            break
    while end > j and low[end - 1] in _NAME_TAIL:
        end -= 1
    if end == j:
        return ""
    if end - j == 1 and " " not in low[j]:
        # một âm tiết thì chưa thành tên: lấy lại danh từ vừa bỏ ("phần đọc"), không có thì thôi
        if j > 0 and low[j - 1] in _NAME_HEADS:
            return capitalize_first(low[j - 1] + " " + strip_punct(words[j]))
        if len(low[j]) < 5:
            return ""
    return _good_name(" ".join([strip_punct(w) for w in words[j:end]]))


def announced_name(text: str) -> str:
    """Tên ý mà chính người nói nêu ra ở đầu câu:
      "tiếp theo là về kết quả kinh doanh quý 1 thì..."      -> "Kết quả kinh doanh quý 1"
      "vấn đề thứ hai mình muốn nói là chi phí vận chuyển"   -> "Chi phí vận chuyển"
      "thế thì nhược điểm của nước hoa chiết là gì"          -> "Nhược điểm của nước hoa chiết"
      "vậy có nên mua nước hoa chiết hay không"              -> "Có nên mua nước hoa chiết"
    Không nêu rõ thì trả về chuỗi rỗng."""
    words = [w for w in ws_words(text) if strip_punct(w)]
    low = [strip_punct(w).lower() for w in words]
    n = len(words)
    reach = min(n, NAME_REACH)
    # câu hỏi người nói tự nêu
    for i in range(reach):
        size = match_at(low, i, _QUESTIONS)
        if size > 0:
            end = i + size
            while end < n and end - i < 11 and match_at(low, end, _QUESTION_ENDS) == 0 and low[end] not in ("thì", "vậy", "ạ"):
                end += 1
                if words[end - 1][-1:] in ("?", ",", ".", ";"):
                    break
            if end - i > size and end - i < 11:
                name = _good_name(" ".join([strip_punct(w) for w in words[i:end]]))
                if name:
                    return name
        if i > 1 and low[i - 1] == "là" and low[i] == "gì":
            start = 0
            while start < i - 1:
                step = match_at(low, start, _LEAD)
                if step == 0:
                    break
                start += step
            if start < i - 1 and low[start] in ("còn", "từ", "cái"):
                start += 1
            if 2 <= i - 1 - start <= 9 and item_at(low, start) == 0:
                name = _good_name(" ".join([strip_punct(w) for w in words[start:i - 1]]))
                if name:
                    return name
    for i in range(min(n, 4)):
        size = match_at(low, i, _WHAT_ABOUT)
        if size == 0:
            continue
        for j in range(i + size + 1, min(n, i + size + 10)):
            if match_at(low, j, _WHAT_ENDS) > 0:
                name = _good_name(" ".join([strip_punct(w) for w in words[i + size:j]]))
                if name:
                    return name
                break
        break
    i = 0
    while i < reach:
        size = item_at(low, i)
        if size > 0:
            # "điểm thứ hai (mà mình muốn nói tới) là ...": tên nằm sau chữ "là"
            for j in range(i + size, min(n, i + size + 10)):
                if low[j] in ("là", "về"):
                    name = _take_name(words, low, j + 1)
                    if name:
                        return name
                    break
            i += size
            continue
        size = match_at(low, i, _NAMERS)
        if size == 0 and low[i] == "về" and (i == 0 or low[i - 1] in _ABOUT_LEAD):
            size = 1        # "về quản trị công ty thì...", nhưng không phải "quay về nhà"
        if size > 0:
            name = _take_name(words, low, i + size)
            if name:
                return name
            i += size
            continue
        i += 1
    return ""


PHRASE_WORDS = 6
_INNER = set(DATA["phrase_inner"])
_HEADS = set(DATA["phrase_heads"])
_WEAK = set(DATA["phrase_weak"])
_OPEN_END = set(DATA["phrase_open_end"])


def phrase_counts(sentences: list[Sentence]) -> dict[str, int]:
    """Đếm các cụm 2 đến PHRASE_WORDS âm tiết đứng liền nhau: hai đầu là từ nội dung, giữa cụm được có "của", "đến", "và"...;
    không cắt đôi từ ghép ("mâu thuẫn giữa các biên tập | viên")."""
    counts: dict[str, int] = {}
    for s in sentences:
        raw = ws_words(s.text)
        low = [strip_punct(w).lower() for w in raw]
        n = len(low)
        pairs = [i + 1 < n and (low[i] + " " + low[i + 1]) in PAIRS for i in range(n)]
        ok = []
        for i in range(n):
            w = low[i]
            bound = pairs[i] or (i > 0 and pairs[i - 1])      # "tư duy": "tư" ở đây không phải là số bốn
            ok.append(w != "" and w not in STOPWORDS and not is_number(w) and (w not in _DIGITS or bound))
        for i in range(n):
            if not ok[i] or (i > 0 and pairs[i - 1] and not pairs[i]):
                continue
            phrase = low[i]
            for j in range(i + 1, min(n, i + PHRASE_WORDS)):
                if raw[j - 1][-1:] in (",", ";", ":", ".", "!", "?"):
                    break
                if not ok[j] and low[j] not in _INNER and not (pairs[j] and ok[j + 1]):
                    break           # "kế hoạch ra mắt": "ra" thuộc từ "ra mắt" nên vẫn nằm trong cụm
                phrase += " " + low[j]
                if ok[j] and not (pairs[j] and not pairs[j - 1]) and (low[j] not in _OPEN_END or pairs[j - 1]):
                    counts[phrase] = counts.get(phrase, 0) + 1
    return counts


def phrase_values(counts: dict[str, int]) -> dict[str, int]:
    """Độ "thành cụm" theo C-value (Frantzi & Ananiadou 2000): cụm càng dài và càng hay gặp càng cao, trừ đi những lần nó chỉ là một
    mảnh của cụm dài hơn ("phát huy tác" trong "phát huy tác dụng" thì bằng 0)."""
    inside: dict[str, list[int]] = {}
    for phrase, count in counts.items():
        if count < 2:
            continue
        words = phrase.split(" ")
        size = len(words)
        for i in range(size - 1):
            for j in range(i + 2, size + 1):
                if j - i == size:
                    continue
                part = " ".join(words[i:j])
                if part in counts:
                    entry = inside.setdefault(part, [0, 0])
                    entry[0] += count
                    entry[1] += 1
    values: dict[str, int] = {}
    for phrase, count in counts.items():
        if count < 2:
            continue
        weight = _ilog(phrase.count(" ") + 1)
        entry = inside.get(phrase)
        if entry is None:
            values[phrase] = weight * count
        else:
            values[phrase] = max(0, weight * (count * entry[1] - entry[0]) // entry[1])
    return values


def _with_head(phrase: str, sentences: list[Sentence]) -> str:
    """Ghép lại danh từ chỉ loại hầu như luôn đi trước cụm: "đường đến trường" -> "con đường đến trường"."""
    words = phrase.split(" ")
    size = len(words)
    total = 0
    before: dict[str, int] = {}
    for s in sentences:
        low = bare_words(s.text)
        for i in range(len(low) - size + 1):
            if low[i:i + size] == words:
                total += 1
                if i > 0 and low[i - 1] in _HEADS:
                    before[low[i - 1]] = before.get(low[i - 1], 0) + 1
    for head, count in before.items():
        if count * 4 >= total * 3:
            return head + " " + phrase
    return phrase


def _name_words(phrase: str) -> list[str]:
    return segment(tokenize(phrase))[0]


def phrase_name(part: list[Sentence], whole: dict[str, int], names: set[str], taken: set[str], floor: int = 0) -> str:
    """Cụm từ riêng của một ý: thành cụm, hay nhắc ở đây mà ít nhắc ở các ý khác."""
    counts = phrase_counts(part)
    opening = " " + " ".join([" ".join(bare_words(s.text)) for s in part[:2]]) + " "
    often: dict[str, int] = {}
    for s in part:
        for word in s.content:
            often[word] = often.get(word, 0) + 1
    best = ""
    best_value = 0
    for phrase, value in phrase_values(counts).items():
        if phrase in _WEAK or phrase in _NAME_BAD or value <= 0:
            continue
        fresh = False
        real = False
        person = False
        for word in _name_words(phrase):
            if word in names:
                person = True
            if word in GENERIC or word in STOPWORDS or word in _WEAK:
                continue
            real = True
            if word not in taken:
                fresh = True
        if not fresh or not real or person:
            continue
        value = value * counts[phrase] // max(counts[phrase], whole.get(phrase, 0))
        if (" " + phrase + " ") in opening:
            value = value * 13 // 10
        for word in _name_words(phrase):
            if word not in GENERIC:
                value += 8 * min(12, often.get(word, 0))    # hòa điểm thì nghiêng về cụm có từ hay nhắc hơn
        if value > best_value:
            best, best_value = phrase, value
    if best_value < max(floor, 2 * _ilog(2) * 8 // 10):       # gần như không nhắc lại, hoặc ý nào cũng nhắc
        return ""
    return capitalize_first(_with_head(best, part))


def distinctive_name(part: list[Sentence], total: KeyStats, language: str, names: set[str], taken: set[str]) -> str:
    """Từ khóa riêng của ý này (dùng khi không có cụm nhiều âm tiết nào nổi bật). taken: từ đã nằm trong tên bài, tên ý khác."""
    local = keyphrase_stats(part)
    early: set[str] = set()
    for s in part[:2]:
        for word in s.content:
            early.add(word)
    best = ""
    best_value = 0.0
    for phrase in pick_keywords(local, "", language, 12, names):
        parts = local.parts[phrase]
        fresh = False
        for word in parts:
            if word not in taken and word not in GENERIC:
                fresh = True
        if not fresh or phrase in _WEAK or phrase in _NAME_BAD:
            continue
        here = local.count[phrase]
        if len(parts) == 1 and " " not in phrase and (here < 4 and not phrase.isascii() or len(phrase) < 4):
            continue        # một âm tiết thì phải nhắc nhiều mới đáng làm tên ("lương"), "mil" thì không
        value = here * here / max(here, total.count.get(phrase, here)) * (1.0 + 0.4 * (len(parts) - 1))
        for word in parts:
            if word in early:
                value *= 1.3
                break
        if value > best_value:
            best, best_value = phrase, value
    return capitalize_first(best) if best else ""


TALK_SENTENCES = 20      # từ chừng này câu trở lên là một bài nói, một cuộc họp thật sự chứ không phải ghi chú
TITLE_SHARE = 3          # tên bài chỉ lấy cụm từ nổi bật từ một phần ba cụm nổi bật nhất trở lên


def _lines(sentences: list[Sentence]) -> list[str]:
    return [" " + " ".join(bare_words(s.text)) + " " for s in sentences]


def _runs_through(phrase: str, lines: list[str]) -> bool:
    """Chia bài làm bốn phần bằng nhau: cụm từ có mặt từ ba phần trở lên thì là chuyện nói suốt bài."""
    quarters: set[int] = set()
    for i in range(len(lines)):
        if (" " + phrase + " ") in lines[i]:
            quarters.add(i * 4 // len(lines))
    return len(quarters) >= 3


def main_phrase(sentences: list[Sentence], names: set[str]) -> str:
    """Tên bài khi người nói không nêu chủ đề và người dùng không đặt tên: cụm từ nổi bật nhất trong các cụm nói suốt bài ("Nước hoa
    chiết"). Cụm chỉ nằm gọn một chỗ là tên của một ý chứ không phải chủ đề chung; cả bài chỉ có những cụm như vậy thì ghép vài cụm
    nổi bật nhất theo thứ tự nói: "Máy pha cà phê, nhân viên thu ngân, thẻ tích điểm"."""
    found: list[tuple[int, int, str]] = []
    counts = phrase_counts(sentences)
    for phrase, value in phrase_values(counts).items():
        if phrase in _WEAK or phrase in _NAME_BAD or counts[phrase] < 3:
            continue
        real = False
        person = False
        for word in _name_words(phrase):
            if word in names:
                person = True
            if word not in GENERIC and word not in STOPWORDS and word not in _WEAK:
                real = True
        if real and not person and value > 0:
            found.append((value, len(found), phrase))
    if not found:
        return ""
    found.sort(key=lambda item: (-item[0], item[1]))
    found = [item for item in found if item[0] * TITLE_SHARE >= found[0][0]]
    lines = _lines(sentences)
    for _, _, phrase in found:
        if _runs_through(phrase, lines):
            return capitalize_first(_with_head(phrase, sentences))
    picked: list[tuple[int, str]] = []
    taken: set[str] = set()
    for _, order, phrase in found:
        words = _name_words(phrase)
        if len(picked) == 3 or any(word in taken for word in words):
            continue
        picked.append((order, _with_head(phrase, sentences)))
        for word in words:
            taken.add(word)
    if len(picked) < 2 and len(sentences) < TALK_SENTENCES:
        return ""
    picked.sort(key=lambda item: item[0])
    return capitalize_first(", ".join([phrase for _, phrase in picked]))


def _theme(title: str, sentences: list[Sentence]) -> str:
    """Chủ đề chung, thứ mà tên nhánh không nên nói lại. Tên bài chỉ là vài ý ghép lại ("Máy pha cà phê, thẻ tích điểm") hoặc trùng
    tên một ý nằm gọn một chỗ thì không phải chủ đề chung: nhánh nói về ý đó vẫn phải được mang tên ấy, không thì cả ý bị nhập vào
    ý bên cạnh."""
    if ", " in title:
        return ""
    phrase = " ".join(bare_words(title))
    lines = _lines(sentences)
    times = 0
    for line in lines:
        if (" " + phrase + " ") in line:
            times += 1
    return "" if times >= 3 and not _runs_through(phrase, lines) else title


class Topic:
    """Một ý: các câu liên tiếp nhau, tên, và loại ("opening", "closing" hoặc "")."""

    __slots__ = ("start", "end", "name", "kind", "given")

    def __init__(self, start: int, end: int):
        self.start = start
        self.end = end
        self.name = ""
        self.kind = ""
        self.given = False      # tên do chính người nói nêu ra


def _repeats_title(name: str, title: str) -> bool:
    """Tên nhánh chỉ nói lại tên bài: "Chuyển kho hàng sang địa điểm" dưới gốc "Chuyển kho hàng sang địa điểm mới". Nhắc lại một
    phần nhỏ thì được: "Kế hoạch quý bốn" dưới gốc "Tình hình doanh thu quý ba và kế hoạch quý bốn"."""
    short = " ".join(bare_words(name))
    whole = " ".join(bare_words(title))
    return short != "" and (" " + short + " ") in (" " + whole + " ") and (short.count(" ") + 1) * 2 > whole.count(" ") + 1


def _count_phrases(part: list[Sentence], index: dict[str, list[list[str]]]) -> int:
    count = 0
    for s in part:
        if find_phrase(s.tokens, index) >= 0:
            count += 1
    return count


def _name_topics(sentences: list[Sentence], cues: list[list[str]], cuts: list[int], whole: dict[str, int], stats: KeyStats,
                 title: str, language: str, names: set[str]) -> list[Topic]:
    n = len(sentences)
    topics: list[Topic] = []
    for k in range(len(cuts)):
        topics.append(Topic(cuts[k], cuts[k + 1] if k + 1 < len(cuts) else n))
    taken: set[str] = set()
    subject = [word for word in _name_words(title) if word not in STOPWORDS]
    if len(ws_words(title)) <= 4:
        for word in subject:
            taken.add(word)     # tên bài ngắn ("Nước hoa chiết"): nhánh "Nước hoa" không nói thêm được gì
    used: set[str] = set()
    # tên người nói nêu ra trong hai câu đầu của ý được giữ trước, tên app tự đặt phải tránh trùng
    for k in range(len(topics)):
        topic = topics[k]
        if k == 0 and len(topics) > 2 and topic.end * 4 <= n and _count_phrases(sentences[0:min(3, topic.end)], _OPENING) > 0:
            topic.kind = "opening"
            if topic.end >= 20:
                # mở bài dài mà có nội dung riêng rõ rệt ("Môn thi đầu tiên") thì gọi theo nội dung
                topic.name = phrase_name(sentences[0:topic.end], whole, names, taken, 4 * UNIT)
                if topic.name:
                    topic.kind = ""
            continue
        for i in range(topic.start, min(topic.start + 2, topic.end)):
            if "agenda" in cues[i]:
                break
            name = digits_for_words(announced_name(sentences[i].text))
            if name and name.lower() not in used and not _repeats_title(name, title):
                topic.name = name
                topic.given = True
                used.add(name.lower())
                for word in _name_words(name):
                    taken.add(word)
                break
    for k in range(len(topics)):
        topic = topics[k]
        if topic.name or topic.kind:
            continue
        part = sentences[topic.start:topic.end]
        if k == len(topics) - 1 and k > 1 and _count_phrases(part, _CLOSING) > 0:
            topic.kind = "closing"
            continue
        topic.name = phrase_name(part, whole, names, taken)
        if not topic.name or _repeats_title(topic.name, title):
            topic.name = distinctive_name(part, stats, language, names, taken)
        if _repeats_title(topic.name, title):
            topic.name = ""
        for word in _name_words(topic.name):
            taken.add(word)
    return topics


def outline(sentences: list[Sentence], stats: KeyStats, title: str, language: str, names: set[str],
            at_least: int, at_most: int) -> list[Topic]:
    """Các ý theo đúng thứ tự nói, đã có tên và không trùng tên. Đoạn nào không tìm ra tên thì chưa phải là một ý: nhập nó vào ý
    bên cạnh, qua phía ranh giới yếu hơn."""
    cues = topic_cues(sentences)
    splitter = Splitter(sentences, cues)
    whole = phrase_counts(sentences)
    title = _theme(title, sentences)
    cuts = splitter.split(at_least, at_most)
    topics = _name_topics(sentences, cues, cuts, whole, stats, title, language, names)
    while len(topics) > at_least:
        weak = -1
        for k in range(len(topics)):
            if topics[k].name or topics[k].kind:
                continue
            for at in (k, k + 1):
                if 0 < at < len(topics) and (weak < 0 or splitter.price[cuts[at]] > splitter.price[cuts[weak]]):
                    weak = at
        if weak < 0:
            break
        cuts = cuts[:weak] + cuts[weak + 1:]
        topics = _name_topics(sentences, cues, cuts, whole, stats, title, language, names)
    return topics
