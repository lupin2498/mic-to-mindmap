"""Bộ máy phân tích KHÔNG cần AI: tóm tắt trích xuất, quyết định, việc cần làm, sơ đồ tư duy.

Chỉ dùng thống kê từ và luật ngôn ngữ (từ điển từ ghép, từ gợi ý, mẫu ngày tháng), nên chạy tức thì trên mọi máy.
Bản JavaScript tương ứng nằm ở app/static/engine.js và phải cho kết quả giống hệt (xem ghi chú đầu textutil.py)."""
from __future__ import annotations

import math

from .engine_data import DATA
from .mindmap import normalize_mindmap
from .outline import TALK_SENTENCES, announced_name, bare_words, cues_of, item_of, main_phrase, outline
from .textutil import (
    COMPOUNDS,
    CONJUNCTIONS,
    DUE_RE,
    GENERIC,
    HONORIFICS,
    KeyStats,
    PAIRS,
    STOPWORDS,
    Sentence,
    analyze_sentences,
    build_index,
    capitalize_first,
    clause_scores,
    digits_for_words,
    edge_scores,
    find_phrase,
    is_word_char,
    item_at,
    keyphrase_stats,
    match_at,
    nfc,
    normalize_ws,
    pick_keywords,
    resolve_language,
    round_half_up,
    score_sentences,
    segment,
    segment_phrases,
    strip_punct,
    tokenize,
    truncate,
    ws_words,
)

LABELS = DATA["labels"]

# Từ gợi ý, so ở mức TỪ sau khi gộp từ ghép ("cần" không khớp trong "cần thiết", "phải" không khớp trong "không phải")
_DECISION = segment_phrases(DATA["decision_cues"])
_ACTION_STRONG = segment_phrases(DATA["action_strong"])
_ACTION_WEAK = segment_phrases(DATA["action_weak"])
_ASSIGN_VERBS_SEG = segment_phrases(DATA["assign_verbs"])
_GREETING = segment_phrases(DATA["greeting_cues"])
_INTRO = segment_phrases(DATA["intro_cues"])
_CONCLUSION = segment_phrases(DATA["conclusion_cues"])
_IMPORTANCE = segment_phrases(DATA["importance_cues"])
_QUESTION_STARTS = segment_phrases(DATA["question_starts"])
_QUESTION_ENDS = segment_phrases(DATA["question_ends"])
NEGATIONS = set(DATA["negations"])


def _plain_index(key: str) -> dict[str, list[list[str]]]:
    """Chỉ mục so trên các từ tách theo khoảng trắng (đã bỏ dấu câu, chữ thường)."""
    return build_index([phrase.split(" ") for phrase in DATA[key]])


_OWNER_VERBS = _plain_index("owner_verbs")
_MODALS = _plain_index("modals")
_ORG_UNITS = _plain_index("org_units")
_SUBJECTS = _plain_index("subject_pronouns")
_DELEGATION = _plain_index("delegation_cues")
_LEAD = _plain_index("lead_fillers")
_TRAIL = _plain_index("trail_particles")
_DECISION_SUBJECTS = _plain_index("decision_subjects")
_DECISION_VERBS = _plain_index("decision_verbs")
_DECISION_LEAD = _plain_index("decision_lead")
_TOPIC_INTRO = _plain_index("topic_intro")
TITLE_SKIP = set(DATA["title_skip"])
_TITLE_VAGUE = _plain_index("title_vague")
ORG_SUFFIXES = set(DATA["org_suffixes"])
DONE_MARKERS = set(DATA["done_markers"])
PENDING_NEAR = set(DATA["pending_near"])
PENDING_FAR = set(DATA["pending_far"])
AGREEMENT_FOLLOWERS = set(DATA["agreement_followers"])
METRIC_UNITS = set(DATA["metric_units"])
GAP_WORDS = set(DATA["gap_words"])
NOT_NAMES = set(DATA["not_names"])
NOT_NAMES_AFTER_HONORIFIC = set(DATA["not_names_after_honorific"])
STUTTER = set(DATA["stutter_words"])
DUE_PREPOSITIONS = set(DATA["due_prepositions"])
DELEGATION_FILLERS = set(DATA["delegation_fillers"])
TASK_LEADS = set(DATA["task_leads"])
GIVEN_NAMES = set(DATA["given_names"])
HONOR_NAMES = set(DATA["honor_names"])
BARE_NAMES = set(DATA["bare_names"])
ASSIGN_LEADS = set(DATA["assign_leads"])
_ASSIGN_LEADS = _plain_index("assign_leads")
_ASSIGN_FILLERS = _plain_index("assign_fillers")
_ASSIGN_HANDOVER = _plain_index("assign_handover")
_ASSIGN_VERBS = _plain_index("assign_verbs")
_ASSIGN_PAST = _plain_index("assign_past")
_ASSIGN_ROLES = _plain_index("assign_roles")
_ASSIGN_EVERYONE = _plain_index("assign_everyone")
_ASSIGN_REQUEST = _plain_index("assign_request")
_TOPIC_HEADS = _plain_index("topic_heads")
ASSIGN_HONORIFICS = HONORIFICS | set(DATA["assign_honorifics"])
ASSIGN_TELL = set(DATA["assign_tell"])
ASSIGN_NOT_AFTER = set(DATA["assign_not_after"])
ASSIGN_MOTION = set(DATA["assign_motion"])
ASSIGN_FAVOR = set(DATA["assign_favor"])
TOPIC_BLANK = set(DATA["topic_blank"])
ORDINAL_HEADS = set(DATA["ordinal_heads"])
ASSIGN_ENDINGS = set(DATA["assign_endings"])
ASSIGN_NOT_BEFORE = set(DATA["assign_not_before"])
ASSIGN_SOFT = set(DATA["assign_soft"])
ASSIGN_FAVOR_AFTER = set(DATA["assign_favor_after"])
ASSIGN_AND = set(DATA["assign_and"])
_ASSIGN_OPEN = _plain_index("assign_open")
_ASSIGN_TRAITS = _plain_index("assign_traits")
_ASSIGN_FIRST = _plain_index("assign_first")
_ASSIGN_TAKE = _plain_index("assign_take")
_ASSIGN_SELF_TALK = _plain_index("assign_self_talk")
_ASSIGN_PROPOSE = _plain_index("assign_propose")
_DUE_FIX = _plain_index("due_fix")
DUE_PAST_HEADS = set(DATA["due_past_heads"])
PAST_HOI = set(DATA["past_hoi"])
_ASSIGN_HABIT = _plain_index("assign_habit")
_FAVOR_QUESTIONS = _plain_index("favor_questions")
_EMBEDDED_QUESTIONS = _plain_index("embedded_questions")
_SETTLE_OPEN = _plain_index("settle_open")
_SETTLE_MARKS = _plain_index("settle_marks")
_SETTLE_SUBJECTS = _plain_index("settle_subjects")
SETTLE_VERBS = set(DATA["settle_verbs"])
_SETTLE_LATER = _plain_index("settle_later")
DUE_TAIL = set(DATA["due_tail"])
TRAIL_WORDS = set(DATA["trail_particles"])
_DECISION_PAST = _plain_index("decision_past")
_DECISION_OTHERS = _plain_index("decision_others")
_DECISION_PLAIN = _plain_index("decision_cues")
DECISION_NOW = set(DATA["decision_now"])
# người được gọi tên rồi giao việc: "bình ơi em...", không phải người nói tự xưng "chị lan ơi em..."
_CALLED_PRONOUNS = {"em", "bạn", "cậu", "con", "cháu", "ông", "bà", "mày", "mi"}
# người nhờ: "giúp anh", "hộ em"
_ASKERS = {"anh", "chị", "em", "tôi", "mình", "tui", "cô", "chú", "bác", "thầy", "sếp", "với", "tớ", "con", "cháu"}
# đang nói trong buổi họp "hôm nay", "tuần này" thì có thể là việc vừa làm, chưa chắc là hạn
_NOW_TIMES = {"hôm nay", "bữa nay", "sáng nay", "trưa nay", "tuần này"}
# từ đệm giữa tên và việc mà không phải lời yêu cầu: "đạt tự lên danh sách"
_QUIET_FILLERS = {"tự", "cứ"}
# lời gọi đứng sau cùng, bỏ đi mới thấy câu hỏi: "... chưa ạ", "... được không anh"
_ADDRESSED = {"ạ", "anh", "chị", "em", "bác", "cô", "chú", "thầy", "sếp", "mọi người", "các bạn", "cả nhà", "bác sĩ"}
_THIRD_PERSON = {"nó", "họ", "ổng", "bả", "ảnh", "chỉ", "cổ", "chúng"}
_DAY_PARTS = {"tiếng", "giờ", "phút", "ngày", "tuần", "tháng", "bữa", "hôm", "lần", "buổi"}
_COUNTS = {"một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín", "mười", "mỗi", "vài", "mấy"}
_SPEAKERS = {"em", "anh", "chị", "tôi", "mình", "tớ", "tui"}
# "lên kế hoạch cho tuần sau": thời gian là nội dung việc, bỏ đi thì câu cụt
_DUE_IS_OBJECT = {"cho", "của", "về", "với", "bữa"}

_DUE_RE = DUE_RE
# từ đứng ngay trước cụm thời gian cho biết đó là hạn chót ("hạn là cuối tuần", "chậm nhất thứ sáu")
_DEADLINE_WORDS = DUE_PREPOSITIONS | {"hạn", "chót", "deadline", "nhất"}
# "thứ hai", "thứ ba"... đứng đầu câu hoặc trước "là" nghĩa là "điều thứ hai", không phải ngày trong tuần
_ORDINAL_DAYS = {"thứ hai", "thứ ba", "thứ tư", "thứ năm", "thứ sáu", "thứ bảy"}
_TERMINAL = ".,;:… "
_CLOSERS = "\"'”’)]»"

TOPIC_WORDS = 12     # phần nêu việc đứng trước tên ("danh sách học sinh khối tám thì cô yến lập") dài hơn mức này là một câu khác
MAX_SUMMARY = 12
MAX_DECISIONS = 6
MAX_ACTIONS = 12     # cuộc họp giao nhiều việc: không cắt bớt việc đã rõ người hoặc hạn
SUMMARY_CHARS = 180
ITEM_CHARS = 160
LEAF_CHARS = 80
TITLE_CHARS = 60


def _dedupe(items: list, key=lambda item: item) -> list:
    seen: set[str] = set()
    out = []
    for item in items:
        k = normalize_ws(str(key(item))).lower()
        if not k or k in seen:
            continue
        seen.add(k)
        out.append(item)
    return out


# ------------------------------------------------------------- làm gọn câu
def strip_terminal(text: str) -> str:
    """Bỏ dấu chấm, phẩy... ở cuối (giữ ? và !)."""
    end = len(text)
    while end > 0 and text[end - 1] in _TERMINAL:
        end -= 1
    return text[:end]


def clean_sentence(sentence: str) -> str:
    """Bỏ từ đệm của lời nói ở đầu/cuối câu ("à thì", "nhé mọi người"), gộp từ nói vấp, viết hoa chữ đầu."""
    words = ws_words(sentence)
    n = len(words)
    if n == 0:
        return ""
    low = [strip_punct(w).lower() for w in words]
    start = 0
    for _ in range(6):
        size = match_at(low, start, _LEAD)
        if size == 0 or start + size >= n:
            break
        # "thế giới", "là do"...: âm tiết trông như từ đệm nhưng thật ra mở đầu một từ ghép
        if size == 1 and (low[start] + " " + low[start + 1]) in COMPOUNDS:
            break
        start += size
    end = n
    last = words[n - 1]
    k = len(last)
    while k > 0 and last[k - 1] in ".!?…":
        k -= 1
    tail = last[k:]
    for _ in range(3):
        cut = 0
        for size in (3, 2, 1):
            i = end - size
            if i < start + 3:
                continue  # chừa lại ít nhất ba từ
            if match_at(low, i, _TRAIL) == size:
                cut = size
                break
        if cut == 0:
            break
        end -= cut
    kept = words[start:end]
    if end < n:
        kept[len(kept) - 1] = kept[len(kept) - 1].rstrip(",;:") + tail
    out: list[str] = []
    previous = ""
    for word in kept:
        bare = strip_punct(word).lower()
        if out and bare and bare == previous and bare in STUTTER and strip_punct(out[len(out) - 1]) == out[len(out) - 1]:
            continue
        out.append(word)
        previous = bare
    return capitalize_first(" ".join(out))


# ------------------------------------------------------------------ hạn chót
def _marked_due(low: str, start: int, found: str) -> bool:
    """Cụm thời gian có dấu hiệu hạn chót ("trước thứ năm", "vào ngày 20", "hạn là cuối tuần"), khác một mốc kể chuyện
    ("hôm nay mình họp")."""
    if found.split(" ")[0] in DUE_PREPOSITIONS:
        return True
    before = [strip_punct(w) for w in ws_words(low[:start])]
    if before and before[-1] == "là":
        before.pop()
    return bool(before) and before[-1] in _DEADLINE_WORDS


def _counted(before: str) -> bool:
    """"lớp thứ hai", "vòng thứ ba": số thứ tự, không phải ngày trong tuần."""
    words = ws_words(before)
    return bool(words) and strip_punct(words[-1]) in ORDINAL_HEADS


def _after_soft(before: str) -> bool:
    """"vũ lo vụ định vị nghen | thứ hai là xe chạy": ngay sau lời nhờ thì "thứ hai" là ngày, không phải số thứ tự."""
    words = ws_words(before)
    return bool(words) and strip_punct(words[-1]) in ASSIGN_SOFT


def _told_time(low: str, start: int, end: int) -> bool:
    """Mốc thời gian chỉ để kể, không phải hạn: "hôm thứ hai em soi rồi", "từ lúc chín giờ tối", "chủ nhật nào cũng phải đi"."""
    before = ws_words(low[:start])
    after = ws_words(low[end:])
    if after and strip_punct(after[0]) == "nào":
        return True
    last = strip_punct(before[-1]) if before else ""
    if low[start:end] in ("hôm nay", "bữa nay") and last in _COUNTS:
        return True   # "kêu rột rột ba bữa nay rồi"
    if low[start:end] == "mai" and last in ASSIGN_HONORIFICS:
        return True   # "chị mai anh gọi lại": Mai là tên người
    tail = low[start:end].split(" ")[-1]
    if last in DUE_PAST_HEADS and tail not in ("tới", "sau", "này", "nay", "mai", "mốt"):
        return True
    return last == "từ" and " giờ" in low[start:end] and tail != "mai"


def find_due(sentence: str) -> str:
    """Hạn chót trong câu: cụm thời gian đầu tiên có dấu hiệu hạn chót, không có thì cụm thời gian đầu tiên. Người nói tự sửa
    ("thứ ba à quên thứ tư tuần tới") thì lấy mốc sau."""
    text = normalize_ws(sentence)
    low = text.lower()
    same = len(low) == len(text)
    times: list[tuple[int, int, bool]] = []
    for match in _DUE_RE.finditer(low):
        start, end = match.start(), match.end()
        if start == end:
            continue
        if start > 0 and is_word_char(low[start - 1]):
            continue
        if end < len(low) and is_word_char(low[end]):
            continue
        found = low[start:end]
        if found in _ORDINAL_DAYS and (start == 0 or (low[end:end + 3] == " là" and not _after_soft(low[:start])) or _counted(low[:start])):
            continue
        if _told_time(low, start, end):
            continue
        times.append((start, end, _marked_due(low, start, found)))
    if not times:
        return ""
    k = 0
    for i in range(len(times)):
        if times[i][2]:
            k = i
            break
    while k + 1 < len(times):
        between = [strip_punct(w) for w in ws_words(low[times[k][1]:times[k + 1][0]])]
        if not between or len(between) > 4 or find_phrase(between, _DUE_FIX) < 0:
            break
        k += 1
    start, end = times[k][0], times[k][1]
    return text[start:end] if same else low[start:end]


# ----------------------------------------------------------- người phụ trách
def _is_name_token(token: str) -> bool:
    return len(token) >= 2 and token[0].isupper() and token.replace(".", "").replace("-", "").isalpha()


def _name_parts(name: str) -> list[str]:
    return [p for p in [strip_punct(w).lower() for w in ws_words(name)] if p]


def _delegated_to(words: list[str], bare: list[str], low: list[str], participants: list[str]) -> tuple[str, str]:
    """Người được giao việc đích danh: tên đứng ngay sau "giao cho", "phân công"... ("việc này giao cho Bình").

    Trả về (tên, loại); không có thì ("", "")."""
    n = len(words)
    for i in range(n):
        cue = match_at(low, i, _DELEGATION)
        if cue == 0:
            continue
        j = i + cue
        if j >= n:
            break
        honor = 1 if low[j] in HONORIFICS and j + 1 < n else 0
        # a) tên có trong danh sách người tham gia (có thể kèm xưng hô: "giao cho anh An")
        best, best_size = "", 0
        for name in participants:
            label = normalize_ws(name)
            parts = _name_parts(label)
            size = len(parts)
            if size == 0 or size <= best_size:
                continue
            for off in range(honor + 1):
                at = j + off
                if at + size > n:
                    continue
                ok = True
                for k in range(size):
                    if low[at + k] != parts[k]:
                        ok = False
                        break
                if not ok:
                    continue
                if at + size < n and (low[at + size - 1] + " " + low[at + size]) in COMPOUNDS:
                    continue   # "giao cho chi nhánh": "chi" ở đây không phải tên người
                best, best_size = label, size
                break
        if best:
            return best, "participant"
        # b) tên riêng viết hoa, có thể kèm xưng hô: "giao cho Bình", "phân công chị Lan"
        name_tokens: list[str] = []
        k = j + honor
        while k < n and len(name_tokens) < 3:
            if not _is_name_token(bare[k]) or low[k] in NOT_NAMES:
                break
            name_tokens.append(bare[k])
            if words[k][-1:] in (",", ";", ":", "."):
                break
            k += 1
        if name_tokens:
            return (bare[j] + " " if honor else "") + " ".join(name_tokens), "name"
        # c) xưng hô + tên viết thường (văn bản nhận dạng giọng nói thường không viết hoa): "giao cho anh hùng tìm mặt bằng"
        if honor:
            word = low[j + 1]
            if (len(word) >= 2 and word.isalpha() and word not in NOT_NAMES_AFTER_HONORIFIC and word not in NOT_NAMES
                    and word not in HONORIFICS and word not in STOPWORDS and word not in GENERIC
                    and match_at(low, j + 1, _OWNER_VERBS) == 0
                    and not (j + 2 < n and (word + " " + low[j + 2]) in COMPOUNDS)):
                return bare[j] + " " + capitalize_first(bare[j + 1]), "name"
    return "", ""


def _delegation_span(low: list[str], end: int, owner_parts: list[str]) -> tuple[int, int]:
    """Vị trí cụm "giao cho <người phụ trách>" trong câu: (đầu cụm, ngay sau tên); không có thì (-1, -1)."""
    size = len(owner_parts)
    if size == 0:
        return -1, -1
    for i in range(end):
        cue = match_at(low, i, _DELEGATION)
        if cue == 0:
            continue
        j = i + cue
        for off in range(2):
            if off == 1 and not (j < end and low[j] in HONORIFICS):
                break
            at = j + off
            if at + size > end:
                continue
            ok = True
            for k in range(size):
                if low[at + k] != owner_parts[k]:
                    ok = False
                    break
            if ok:
                return i, at + size
    return -1, -1


def _verb_follows(low: list[str], j: int) -> bool:
    """Ngay sau tên là việc phải làm: "viết bài", "đi xem mẫu", "xuống kho kiểm tra"."""
    n = len(low)
    if j >= n:
        return False
    if match_at(low, j, _ASSIGN_VERBS) > 0:
        return True
    if low[j] in ASSIGN_MOTION:
        for k in range(j + 1, min(j + 4, n)):
            if match_at(low, k, _ASSIGN_VERBS) > 0:
                return True
    return False


def _skip_fillers(low: list[str], j: int) -> tuple[int, bool]:
    """Bỏ "thì", "sẽ", "nhớ", "giúp" đứng giữa tên và việc: (vị trí mới, có lời yêu cầu hay không)."""
    asked = False
    while j < len(low):
        size = match_at(low, j, _ASSIGN_FILLERS)
        if size == 0:
            break
        if low[j] not in GAP_WORDS and low[j] not in _QUIET_FILLERS:
            asked = True
        j += size
    return j, asked


def _due_at(low: list[str], i: int) -> int:
    """Số từ của cụm thời hạn bắt đầu đúng ở vị trí i (0 nếu không có)."""
    for size in range(min(7, len(low) - i), 0, -1):
        if _DUE_RE.fullmatch(" ".join(low[i:i + size])):
            return size
    return 0


def _marked(due: str) -> bool:
    """Hạn nói rõ là hạn: "trước thứ sáu", "trong tuần này"."""
    return due != "" and ws_words(due)[0].lower() in DUE_PREPOSITIONS


def _skip_leads(low: list[str]) -> tuple[int, bool]:
    """Bỏ lời mở đầu: "thôi", "còn", "ngay tối nay", "trước thứ sáu thì": (vị trí mới, có mốc thời gian ở đầu hay không)."""
    n = len(low)
    lead = 0
    timed = False
    while lead < n:
        size = match_at(low, lead, _ASSIGN_LEADS) or match_at(low, lead, _ASSIGN_OPEN)
        if size == 0 and not timed:   # "sáng mai lan gửi báo giá", "trước thứ sáu thì phòng kế toán nộp..."
            size = _due_at(low, lead)
            if low[lead] == "mai" and lead + 1 < n and low[lead + 1] in ASSIGN_HONORIFICS:
                size = 1   # "mai anh tuấn qua lấy mẫu"
            if size > 0 and lead + size + 3 <= n:
                timed = True
            else:
                size = 0
        if size == 0:
            break
        lead += size
    return lead, timed


def _request_end(low: list[str], keep_due: bool) -> int:
    """Hết lời giao việc, phần sau chỉ là giải thích: "lên sửa máy lạnh trước mười giờ nha | khách về là phải mát rồi".
    keep_due: thời hạn nói ngay sau đó vẫn thuộc lời giao việc: "lo vụ định vị nghen thứ hai | là xe chạy rồi"."""
    n = len(low)
    for k in range(3, n - 3):
        if low[k] not in ASSIGN_SOFT:
            continue
        at = k + 2 if low[k + 1] in _ASKERS else k + 1
        if _verb_follows(low, _skip_fillers(low, at)[0]):
            continue
        after = k + 1 + (_due_at(low, k + 1) if keep_due else 0)
        if after == k + 1 or (after < n and not _verb_follows(low, _skip_fillers(low, after)[0])):
            return after
    return n


def _is_over(low: list[str]) -> bool:
    """Chuyện đã xong ("... rồi anh"), lời phủ nhận ("... có thay cái gì đâu"), chuyện vẫn thường làm."""
    low = low[:_request_end(low, False)]
    end = len(low)
    while end > 1 and (low[end - 1] in TRAIL_WORDS or low[end - 1] in ASSIGN_SOFT):
        end -= 1
    if find_phrase(low, _ASSIGN_HABIT) >= 0:
        return True   # "bình thường thì mình nộp báo cáo vào thứ hai"
    last = end - 1
    if last > 0 and low[last] in _ASKERS:
        last -= 1
    if low[last] == "rồi" or (low[last] == "đâu" and "có" in low):
        return True
    for i in range(1, end - 1):   # "bác cả xem ngày rồi bác ấy bảo ...": kể tiếp chuyện đã làm
        if low[i] == "rồi" and (low[i + 1] in _THIRD_PERSON or (i + 2 < end and low[i + 1] in HONORIFICS and low[i + 2] == "ấy")):
            return True
    return False


def _past_at(low: list[str], due: str) -> int:
    """Chỗ nhắc mốc đã qua: "hôm qua", "hồi tháng trước", "từ hôm mồng hai" (-1 nếu không có)."""
    rest = low
    parts = [p for p in [strip_punct(w).lower() for w in ws_words(due)] if p]
    for i in range(len(low) - len(parts) + 1):   # "báo cáo tuần trước thứ sáu": bỏ hạn "trước thứ sáu" thì không còn "tuần trước"
        if parts and low[i:i + len(parts)] == parts:
            rest = low[:i] + [""] * len(parts) + low[i + len(parts):]
            break
    at = find_phrase(rest, _ASSIGN_PAST)
    for i in range(len(rest) - 1):   # "hồi tết mình qua đó", không phải "phản hồi em"
        if at >= 0 and i >= at:
            break
        if rest[i] == "hồi" and rest[i + 1] in PAST_HOI and (i == 0 or (rest[i - 1] + " hồi") not in PAIRS):
            return i
    return at


def _spoken_name(bare: list[str], low: list[str], i: int, honor: int, participants: list[str], asked: bool) -> tuple[int, str, str]:
    """Người hay bộ phận nhận việc đứng ở vị trí i: (số từ, nhãn, loại); không có thì (0, "", ""). Bộ nhận dạng viết tên bằng chữ
    thường nên phải nhận bằng danh sách tên gọi, không dựa vào chữ hoa. Loại "guess": tên lạ đứng sau xưng hô, chưa chắc là tên."""
    n = len(low)
    size, label = 0, ""
    for name in participants:
        parts = _name_parts(name)
        for at in ((honor, i) if honor >= 0 else (i,)):
            after = at + len(parts)
            if after > i and after - i > size and low[at:after] == parts and not (after < n and (low[after - 1] + " " + low[after]) in COMPOUNDS):
                size, label = after - i, name   # "chi nhánh hà nội": "chi" không phải người tên Chi
    if size > 0:
        return size, label, "participant"
    prefix = bare[honor] + " " if honor >= 0 else ""
    size = match_at(low, i, _ASSIGN_ROLES)
    if size > 0:
        label = " ".join(bare[i:i + size])
        if i + size < n and low[i + size] in GIVEN_NAMES and (i + size + 1 >= n or (low[i + size] + " " + low[i + size + 1]) not in PAIRS):
            label += " " + capitalize_first(bare[i + size])   # "bác sĩ hùng"
            size += 1
        return size, prefix + label if prefix else capitalize_first(label), "org"
    if honor < 0:
        size = match_at(low, i, _ASSIGN_EVERYONE)
        if size > 0:
            return size, capitalize_first(" ".join(bare[i:i + size])), "all"
    paired = i + 1 < n and (low[i] + " " + low[i + 1]) in PAIRS   # "trung tâm", "thành lập": một từ hai tiếng, không phải tên người
    for size in (2, 1):
        if i + size > n:
            continue
        ok = low[i] in GIVEN_NAMES or (honor >= 0 and low[i] in HONOR_NAMES) or (i + 1 < n and low[i + 1] == "ơi")
        if size == 2:
            ok = low[i] in GIVEN_NAMES and (low[i + 1] in GIVEN_NAMES or low[i + 1] == "anh") and not (paired and honor < 0)
        elif ok and low[i] not in GIVEN_NAMES and (low[i] in NOT_NAMES or low[i] in STOPWORDS or low[i] in HONORIFICS):
            ok = honor >= 0 and low[i] in HONOR_NAMES
        last = i + size - 1
        if ok and last + 1 < n and (low[last] + " " + low[last + 1]) in PAIRS:
            ok = False
        if ok:
            return size, prefix + " ".join(capitalize_first(w) for w in bare[i:i + size]), "name"
    if honor < 0 and low[i] in BARE_NAMES and not paired and _verb_follows(low, i + 1):
        return 1, capitalize_first(bare[i]), "guess"   # "thơ thay giùm chị mấy bình hoa nha"
    if honor < 0:
        unit = match_at(low, i, _ORG_UNITS)
        if unit > 0:
            role = match_at(low, i + unit, _ASSIGN_ROLES) if i + unit < n else 0
            if role > 0:   # "bên tạp vụ", "phòng kế toán"
                return unit + role, capitalize_first(" ".join(bare[i:i + unit + role])), "org"
            if i + unit + 1 < n and low[i + unit] in _COUNTS and (asked or _verb_follows(low, _skip_fillers(low, i + unit + 1)[0])):   # "nhóm hai"
                return unit + 1, capitalize_first(" ".join(bare[i:i + unit + 1])), "org"
            if i + unit + 2 < n and (low[i + unit] + " " + low[i + unit + 1]) in PAIRS:   # "đội an toàn", "tổ bảo trì"
                k = _skip_fillers(low, i + unit + 2)[0]
                if asked or _verb_follows(low, k):
                    return unit + 2, capitalize_first(" ".join(bare[i:i + unit + 2])), "org"
            for more in (1, 2, 3):
                j = i + unit + more
                if j >= n or low[j - 1] in NOT_NAMES or low[j - 1] in HONORIFICS or low[j - 1] in STOPWORDS:
                    break
                k = _skip_fillers(low, j)[0]
                if _verb_follows(low, k) and (low[j - 1] + " " + low[j]) not in COMPOUNDS:
                    return unit + more, capitalize_first(" ".join(bare[i:j])), "org"
    elif not paired and len(low[i]) >= 2 and low[i].isalpha() and low[i] not in NOT_NAMES and low[i] not in STOPWORDS \
            and low[i] not in ASSIGN_HONORIFICS and low[i] not in GENERIC and (asked or low[i] not in NOT_NAMES_AFTER_HONORIFIC) \
            and match_at(low, i, _ASSIGN_VERBS) == 0 and match_at(low, i, _ASSIGN_FILLERS) == 0:
        return 1, prefix + capitalize_first(bare[i]), "guess"
    return 0, "", ""


_NO_ASSIGNMENT = ("", "", -1, False, (0, 0), (0, 0))


def _assignment_starts(low: list[str], lead: int) -> list[tuple[int, int, bool]]:
    """Những chỗ có thể nêu người nhận việc: (vị trí, hết phần nêu việc đứng trước, có lời nhờ hay giao).
    "danh sách thì | cô yến lập", "nhờ | thầy dũng làm", "việc sơn tủ để | bác thắng lo", "phần này | tuấn kiểm tra"."""
    n = len(low)
    starts = [(lead, lead, False)]
    named = lead < n and match_at(low, lead, _TOPIC_HEADS) > 0
    for p in range(lead, n - 1):
        cue = match_at(low, p, _ASSIGN_REQUEST)
        if cue > 0 and not (p > lead and (low[p - 1] + " " + low[p]) in PAIRS):
            if low[p] in ASSIGN_TELL and p > lead:
                continue   # "anh tuấn bảo lan gửi": kể lại lời người khác
            if low[p] == "để" and p > lead and (p - lead > TOPIC_WORDS or not named and low[p - 1] not in GAP_WORDS):
                continue   # "gửi sớm để lan kiểm tra": mục đích, không phải giao việc
            starts.append((p + cue, p, True))
        elif low[p] == "thì" and p > lead and (p - lead > 1 or (low[lead] not in STOPWORDS and low[lead] not in NOT_NAMES)):
            starts.append((p + 1, p, False))   # "poster thì my vẽ"
        elif low[p] == "do" and p - lead >= 2:
            starts.append((p + 1, p, False))   # "phần âm thanh do | khoa phụ trách"
        elif p - lead < 2:
            continue
        elif named and p - lead <= TOPIC_WORDS and low[p - 1] not in ASSIGN_NOT_BEFORE and (low[p - 1] + " " + low[p]) not in PAIRS:
            unit = match_at(low, p, _ORG_UNITS) > 0 and (low[p] + " " + low[p + 1]) not in PAIRS
            if low[p] in ASSIGN_HONORIFICS or unit or (low[p] in GIVEN_NAMES and match_at(low, p - 1, _ORG_UNITS) == 0):
                starts.append((p, p, False))   # "phần khảo sát | nhóm hai làm"; không cắt "môi | trường", "bên | an phát"
    return starts


def _polite(low: list[str], at: int, end: int) -> bool:
    """Có lời nhờ: câu kết bằng "nhé", "giúp", "giùm chị"; hoặc "nha", "giúp", "hộ", "đi" đứng sau việc ("dán giúp cái biển cảnh báo",
    "my vẽ nha gửi bản nháp vào nhóm", "lên danh sách đi cuối tuần này đưa bố xem")."""
    n = len(low)
    if (low[-1] in ASSIGN_ENDINGS or low[end - 1] in ASSIGN_ENDINGS
            or (end > 1 and low[end - 1] in _ASKERS and low[end - 2] in ASSIGN_FAVOR)):
        return True
    for k in range(at + 1, n):
        if low[k] in ASSIGN_SOFT:
            return True
        if low[k] == "đi" and (k + 1 == n or low[k + 1] == "để" or _due_at(low, k + 1) > 0):
            return True
        if (low[k] in ASSIGN_FAVOR and k + 1 < n and (low[k + 1] in _ASKERS or low[k + 1] in ASSIGN_FAVOR_AFTER)
                and (low[k - 1] + " " + low[k]) not in PAIRS and (low[k] + " " + low[k + 1]) not in PAIRS):
            return True
    return False


def _after_reason(low: list[str], j: int, honor: int) -> int:
    """Giữa tên và việc có lời giải thích vì sao giao cho người này; trả chỗ việc bắt đầu, không có thì -1.
    "chị nhàn | giữ sổ thì chị | đi nhắc từng nhà", "hậu | rành điện con | tháo ra coi", "quỳnh | ở hiện trường từ đầu thì | theo luôn vụ này"."""
    n = len(low)
    trait = j < n and match_at(low, j, _ASSIGN_TRAITS) > 0
    for p in range(j + 2, min(j + 12, n - 1)):
        linked = low[p] in ("thì", "nhờ")
        k = p + 1 if linked else p
        again = low[k] == low[honor] if honor >= 0 else low[k] in _CALLED_PRONOUNS
        if not (trait and (linked or again) or linked and again):
            continue
        k = _skip_fillers(low, k + 1 if again else k)[0]
        if _verb_follows(low, k):
            return k
    return -1


def _past_aside(low: list[str], j: int, honor: int, called: bool) -> tuple[int, int, int]:
    """Giữa tên và việc có lời chen: (chỗ việc bắt đầu, lời chen từ đâu, tới đâu); không tìm ra việc thì (-1, 0, 0).
    "anh chiến chịu khó | hai tiếng | đo nhiệt độ", "cô hoa | khéo tay | cô trang trí", "hà ơi | cái báo giá | em gửi lại"."""
    n = len(low)
    size = _due_at(low, j)
    if size == 0 and j < n and low[j] == "mai":
        size = 1   # "nhắn tuấn | mai | đem cái thang qua"
    if size == 0 and j + 1 < n and low[j] in _COUNTS and low[j + 1] in _DAY_PARTS:
        size = 2
    if size > 0:
        k = _skip_fillers(low, j + size)[0]
        if _verb_follows(low, k):
            return k, 0, 0
    for p in range(j + 1, min(j + 10, n - 1)):
        if low[p] != low[honor] if honor >= 0 else not (called and low[p] in _CALLED_PRONOUNS):
            continue
        k = _skip_fillers(low, p + 1)[0]
        if _verb_follows(low, k):
            until = p
            while until > j and low[until - 1] in GAP_WORDS:
                until -= 1
            return (k, j, until) if called and until - j >= 2 else (k, 0, 0)
    return -1, 0, 0


def _named_last(bare: list[str], low: list[str], lead: int, participants: list[str]) -> tuple[str, str, int, tuple[int, int]]:
    """Việc nói trước, gọi tên ở cuối: "in lại toàn bộ nhãn cho tôi nhé | nhung | chậm nhất thứ hai", "hỏi bên thiết kế đi | kiệt".
    Trả (người, loại, chỗ việc bắt đầu, chỗ gọi tên từ đâu tới đâu)."""
    n = len(low)
    at = _skip_fillers(low, lead)[0]
    if not _verb_follows(low, at):
        return "", "", -1, (0, 0)
    for p in range(at + 2, n):
        before = low[p - 1]
        if not (before in ASSIGN_SOFT or before in ("đi", "ạ") or before in ASSIGN_FAVOR
                or (before == "với" and (low[p - 2] in ASSIGN_FAVOR or (p >= 3 and low[p - 3] in ASSIGN_FAVOR)))
                or (before in _ASKERS and before not in ASSIGN_HONORIFICS and (low[p - 2] in ASSIGN_FAVOR or low[p - 2] == "cho"))):
            continue
        i, honor = p, -1
        if low[i] in ASSIGN_HONORIFICS and i + 1 < n and match_at(low, i, _ASSIGN_ROLES) == 0:
            honor = i
            i += 1
        size, label, kind = _spoken_name(bare, low, i, honor, participants, True)
        if size == 0 or kind in ("guess", "all"):
            continue
        after = i + size
        if after < n and low[after] == "ơi":
            after += 1
        if after < n and not (low[after] in TRAIL_WORDS or low[after] in ASSIGN_SOFT or low[after] in _DEADLINE_WORDS
                              or low[after] in ("trễ", "muộn", "chậm", "ngay", "luôn") or _due_at(low, after) > 0):
            continue   # "gửi cho anh bình xem": chưa hết câu
        return label, kind, at, (p, after)
    return "", "", -1, (0, 0)


def _spoken_assignment(sentence: str, participants: list[str],
                       settled: bool = False) -> tuple[str, str, int, bool, tuple[int, int], tuple[int, int]]:
    """Giao việc bằng miệng: "lan viết lại bài trước thứ sáu", "bình ơi em liên hệ khách", "nhờ thầy dũng làm phiếu đề xuất",
    "danh sách học sinh thì cô yến lập", "in lại nhãn cho tôi nhé nhung".

    Trả (người nhận, loại, vị trí việc bắt đầu, chắc chắn, phần nêu việc đứng trước tên: từ vị trí nào tới vị trí nào,
    chỗ gọi tên nằm giữa hay sau việc: từ vị trí nào tới vị trí nào).
    settled: đã biết câu này giao việc cho ai, chỉ cần tìm chỗ việc bắt đầu."""
    words = ws_words(sentence)
    n = len(words)
    if n < 4:
        return _NO_ASSIGNMENT
    bare = [strip_punct(w) for w in words]
    low = [b.lower() for b in bare]
    end = n
    while end > 1 and low[end - 1] in TRAIL_WORDS:
        end -= 1
    due = find_due(sentence)
    if _is_over(low):
        return _NO_ASSIGNMENT
    past = _past_at(low, due)
    lead, timed = _skip_leads(low)
    dated = due != "" and not (timed and due.lower() in _NOW_TIMES)   # "sáng nay anh tuấn gửi báo giá": có thể là chuyện đã làm
    for at, until, asked in _assignment_starts(low, lead):
        i = at
        honor = -1
        if i < n and low[i] in ASSIGN_HONORIFICS and match_at(low, i, _ASSIGN_ROLES) == 0:   # "bác sĩ": "bác" không phải xưng hô
            honor = i
            i += 1
        if i >= n:
            continue
        size, label, kind = _spoken_name(bare, low, i, honor, participants, asked)
        if size == 0:
            continue
        j = i + size
        while j + 2 < n and low[j] in ASSIGN_AND:   # "lan và tuấn", "anh hùng với chị mai"
            k, second = j + 1, -1
            if low[k] in ASSIGN_HONORIFICS and match_at(low, k, _ASSIGN_ROLES) == 0:
                second = k
                k += 1
            more, other, other_kind = _spoken_name(bare, low, k, second, participants, asked)
            if more == 0 or other_kind in ("guess", "all"):
                break
            label = label + " " + bare[j] + " " + other
            j = k + more
        called = j < n and low[j] == "ơi"
        if called:
            j += 1
            if j < n and (low[j] in HONORIFICS or low[j] in _CALLED_PRONOUNS):
                if low[j] != low[honor] if honor >= 0 else low[j] not in _CALLED_PRONOUNS:
                    return _NO_ASSIGNMENT   # "chị lan ơi em gửi rồi": người nói tự xưng
                j += 1
        j, told = _skip_fillers(low, j)
        if asked and low[at - 1] == "nhờ" and ("mà" in low[j:] or "nên" in low[j:]):
            continue   # "nhờ anh tuấn hỗ trợ mà xong sớm": kể công, không phải nhờ việc
        topic = (lead, until)
        while topic[1] > lead and (low[topic[1] - 1] in DELEGATION_FILLERS or low[topic[1] - 1] in _SPEAKERS):
            topic = (lead, topic[1] - 1)   # "phần này thì em | nhờ anh tuấn"
        named = match_at(low, lead, _TOPIC_HEADS) > 0 or (until > lead and (low[until - 1] in GAP_WORDS or low[until] == "là"))
        least = 1 if until < n and low[until] == "thì" else 2
        if topic[1] - lead < least or topic[1] - lead > TOPIC_WORDS or (asked and not named and n - j >= 2):
            topic = (0, 0)   # "mình gửi file rồi | nhờ tuấn gọi lại cho khách": phần trước là câu khác
        later = _after_reason(low, j, honor)
        if later >= 0:
            j = later
        if until < at and low[until] == "do" and match_at(low, j, _ASSIGN_HANDOVER) == 0:
            continue   # "lỗi này do tuấn làm sai"
        if not _verb_follows(low, j) and (not asked or low[until] in ASSIGN_TELL):
            k, left, right = _past_aside(low, j, honor, called)
            if k >= 0:
                j = k
                if right > left and topic[1] == 0:
                    topic = (left, right)
        if not _verb_follows(low, j):
            if past >= 0:
                return _NO_ASSIGNMENT
            handed = asked and low[until] != "để" and low[until] not in ASSIGN_TELL and kind != "guess"
            if not handed or (j < n and (low[j] in ASSIGN_NOT_AFTER or words[j - 1][-1:] in (",", ";", ":", "."))):
                continue   # "giao cho Bình, Lan sẽ hỗ trợ": phần sau là việc của người khác
            while j < n and (low[j] in ASSIGN_SOFT or low[j] in TRAIL_WORDS):
                j += 1   # "tin xăng dầu là phần của ban kinh tế nhé | có giá mới thì đẩy lên"
            if n - j < 2 and topic[1] == 0:
                continue
            return label, kind, j, True, topic, (0, 0)
        verb = match_at(low, j, _ASSIGN_VERBS)
        if verb > 0 and j + verb < n and (low[j + verb] in ("là", "rằng") or (low[j + verb] == "lại" and j + verb + 1 < n and low[j + verb + 1] == "là")):
            return _NO_ASSIGNMENT   # "anh tú báo là chiều nay mưa": thuật lại lời nói
        if low[j] == "xin" and j + 1 < n and low[j + 1] in ("nghỉ", "về", "thôi"):
            return _NO_ASSIGNMENT   # "bé nhi xin nghỉ từ mùng tám": báo nghỉ
        if low[j] in ("báo", "nhắn") and verb == 1:
            size = _due_at(low, j + 1) if j + 1 < n else 0
            if size > 0 and end - (j + 1 + size) >= 2:
                return _NO_ASSIGNMENT   # "bên điện lực báo thứ bảy này cúp điện"
        polite = _polite(low, j, end)
        if past >= 0 and (past < j or not (polite or _marked(due))):
            return _NO_ASSIGNMENT   # "hôm qua lan gửi báo giá"; còn "kiểm lại lô nhập hôm mồng ba đi nhé" vẫn là giao việc
        if match_at(low, j, _ASSIGN_PROPOSE) > 0 and not (called or asked or polite):
            continue   # "chị lan đề xuất chuyển ngân sách": góp ý, không phải nhận việc
        if kind == "guess" and honor < 0 and not (asked or polite or called):
            continue
        if kind == "org" and low[i] == "bên" and match_at(low, i + 1, _ASSIGN_ROLES) == 0 and not (asked or polite or called or told or _marked(due)):
            continue   # "bên tỉnh đoàn gửi giấy mời dự hội trại ngày mười chín": tin từ bên ngoài
        handover = match_at(low, j, _ASSIGN_HANDOVER)
        # "khoa lo phần âm thanh" là nhận việc; "lan lo không kịp" là lo lắng
        takes = handover > 0 and (low[j] != "lo" or (j + 1 < n and match_at(low, j + 1, _TOPIC_HEADS) > 0))
        if handover > 0 and j + handover < n and _verb_follows(low, j + handover):
            j += handover   # "em phụ trách liên hệ nhà cung cấp": việc là "liên hệ nhà cung cấp"
        if n - j < 2 and topic[1] == 0:
            continue
        sure = called or ((asked or polite) and kind != "all") or (told and honor >= 0)
        if not sure and dated:
            sure = kind != "all" or due.lower() not in _NOW_TIMES
        if not sure and takes:
            sure = kind != "all"
        # "các bạn", "mọi người" kèm phần nói trước thường là lời dẫn trong bài nói ("nếu hay thì các bạn theo dõi nhé")
        if not (sure or settled) and (kind == "guess" or (kind == "all" and not ((asked or polite) and topic[1] == 0)) or (at > lead and until == at)):
            continue   # chỉ có tên lạ, hay "cái máy anh tuấn mua": chưa đủ dấu hiệu giao việc
        return label, "name" if kind == "guess" else "org" if kind == "all" else kind, j, sure, topic, (0, 0)
    label, kind, at, gap = _named_last(bare, low, lead, participants)
    if label and (past < 0 or past > at):
        return label, kind, at, True, (0, 0), gap
    return _NO_ASSIGNMENT


def _self_assignment(sentence: str) -> tuple[int, tuple[int, int]]:
    """Người nói tự nhận việc: "để tôi gọi thợ", "hồ sơ thì tui ráng làm cho xong trong tối nay", "cái đó em nhận". Không biết là ai nên
    chỉ trả (chỗ việc bắt đầu, phần nêu việc đứng trước); không phải thì (-1, (0, 0))."""
    low = [strip_punct(w).lower() for w in ws_words(sentence)]
    n = len(low)
    if n < 4:
        return -1, (0, 0)
    end = n
    while end > 1 and low[end - 1] in TRAIL_WORDS:
        end -= 1
    due = find_due(sentence)
    if _is_over(low) or _past_at(low, due) >= 0:
        return -1, (0, 0)
    lead = _skip_leads(low)[0]
    named = lead < n and match_at(low, lead, _TOPIC_HEADS) > 0
    for p in range(lead, n - 2):
        offered = low[p] == "để"
        if offered or (low[p] == "thì" and p > lead):
            k = p + 1
        elif p == lead or (named and p - lead >= 2) or _due_at(low, p) > 0:   # "ủng thì tôi biết chỗ bán | chiều mai tôi qua lấy"
            k = p
        else:
            continue
        k += _due_at(low, k)   # "thì tối nay tôi gọi điện"
        first = match_at(low, k, _ASSIGN_FIRST) if k < n else 0
        if first == 0:
            continue
        j = _skip_fillers(low, k + first)[0]
        take = match_at(low, j, _ASSIGN_TAKE) if j < n else 0
        if take > 0:
            again = match_at(low, j + take, _ASSIGN_FIRST) if j + take < n else 0
            if again > 0 and _verb_follows(low, _skip_fillers(low, j + take + again)[0]):   # "em nhận em làm cái form đăng ký"
                j = _skip_fillers(low, j + take + again)[0]
            elif _verb_follows(low, j + take):
                j += take
        elif offered and n - j >= 4 and (low[j] in ASSIGN_TELL or low[j] == "nhờ"):
            pass   # "để chị kêu bên xử lý nước qua đo"
        elif not _verb_follows(low, j) or match_at(low, j, _ASSIGN_PROPOSE) > 0:   # "em đề xuất chuyển ngân sách": góp ý
            continue
        dated = due != "" and (due.lower() not in _NOW_TIMES or "luôn" in low[j:] or "ngay" in low[j:])
        helps = low[end - 1] == "cho"   # "để em hỏi giá lại cho"
        will = "sẽ" in low[k + first:j]   # "anh sẽ làm việc với bên cung cấp"
        talk = match_at(low, j, _ASSIGN_SELF_TALK)   # "để em xem", "để mình nói thêm"; "làm việc với khách" thì không
        talk = talk > 0 and talk >= match_at(low, j, _ASSIGN_VERBS)
        if not (offered or take > 0 or dated or will) or (talk and not dated and take == 0 and not helps):
            continue
        until = p
        while until > lead and low[until - 1] in ("thì", "thôi"):
            until -= 1
        kept = until - lead >= 1 and until - lead <= TOPIC_WORDS and (named or until < p or low[p] == "thì" or _due_at(low, p) > 0)
        if offered and p > lead and not kept and not helps:
            continue   # "gửi sớm để em kiểm tra": mục đích
        if not kept and n - j < 2:
            continue
        return j, (lead, until) if kept else (0, 0)
    return -1, (0, 0)


def _known_name(who: str) -> bool:
    """Tên có trong danh sách tên gọi, không phải từ lạ đứng sau xưng hô ("gửi lại anh | file thiết kế")."""
    last = _name_parts(who)[-1]
    return last in GIVEN_NAMES or last in HONOR_NAMES


def _split_assignments(sentence: str, participants: list[str]) -> list[tuple[str, str, str]]:
    """Nhiều việc nói liền trong một câu: "lan viết bài trước thứ sáu | còn tuấn thì gọi cho khách"; hoặc câu nói trước dính vào
    lời giao việc: "vậy là chỉ đủ hai tuần | bạn ngọc lập đề nghị mua dầu hôm nay". Trả [(đoạn, người, hạn)]; cả câu chỉ là một
    việc thì trả []."""
    words = ws_words(sentence)
    n = len(words)
    low = [strip_punct(w).lower() for w in words]
    heads = {_name_parts(name)[0] for name in participants if _name_parts(name)}
    whole = _spoken_assignment(sentence, participants)
    parts: list[tuple[str, str, str]] = []
    begin = 0
    owner = ""
    for p in range(4, n - 3):
        if p - begin < 4 or (low[p - 1] in ASSIGN_NOT_BEFORE or low[p - 1] in ASSIGN_HONORIFICS or low[p - 1] in ASSIGN_LEADS):
            continue
        led = low[p] in ASSIGN_LEADS or low[p] in ASSIGN_HONORIFICS
        unit = match_at(low, p, _ORG_UNITS) > 0 or match_at(low, p, _ASSIGN_ROLES) > 0
        if not led and not unit and low[p] not in GIVEN_NAMES and low[p] not in heads:
            continue
        if (low[p - 1] + " " + low[p]) in PAIRS or (not led and (low[p - 1] in GIVEN_NAMES or match_at(low, p - 1, _ORG_UNITS) > 0)):
            continue   # "liên hệ trung | tâm kiểm định", "xuân | quỳnh chọn đề tài", "tổ | bảo vệ dán"
        who, kind, _, sure, topic, _ = _spoken_assignment(" ".join(words[p:]), participants)
        if not who or (kind == "name" and not _known_name(who)):
            continue
        before = " ".join(words[begin:p])
        head = locate_owner(before, participants)[0] or _spoken_assignment(before, participants)[0]
        if head:
            # tên trần không có "còn", "anh" đứng trước: chỉ tách khi việc trước đã nói trọn ("... trước thứ sáu | tuấn gọi cho khách"),
            # kẻo "nhờ | tuấn kiểm tra" bị coi là hai việc
            closed = low[p - 1] in TRAIL_WORDS or low[p - 1] in ASSIGN_ENDINGS
            if not closed and (not led or (kind == "org" and low[p] not in ASSIGN_LEADS)):
                due = find_due(before)
                if not due or not before.lower().endswith(due.lower()):
                    continue
            parts.append((before, head, find_due(before)))
        elif begin > 0 or not sure or topic[1] > 0 or (whole[0] and whole[4][1] > 0):
            continue   # phần đứng trước là tên việc ("phần in ấn quý ba tuấn lo nhé"), không phải câu khác
        begin = p
        owner = who
    if begin == 0:
        return []
    rest = " ".join(words[begin:])
    parts.append((rest, owner, find_due(rest)))
    return parts


def locate_owner(sentence: str, participants: list[str]) -> tuple[str, str, bool]:
    """(người phụ trách, loại, chắc chắn).

    loại: "participant" (có trong danh sách người tham gia), "org" (bộ phận/nhóm), "name" (tên riêng), "" (không có).
    chắc chắn: tên đứng ngay trước động từ giao việc ("An sẽ...", "em Minh thì cần...")."""
    named = _locate_named(sentence, participants)
    if named[2]:
        return named
    who, kind, _, sure, _, _ = _spoken_assignment(sentence, participants)   # giao việc bằng miệng, tên viết thường
    return (who, kind, True) if sure else named


def _locate_named(sentence: str, participants: list[str]) -> tuple[str, str, bool]:
    words = ws_words(sentence)
    n = len(words)
    if n == 0:
        return "", "", False
    bare = [strip_punct(w) for w in words]
    low = [b.lower() for b in bare]
    # 0) Giao việc đích danh: người nhận việc mới là người phụ trách ("anh Hùng sẽ giao cho Bình liên hệ...")
    delegated, kind = _delegated_to(words, bare, low, participants)
    if delegated:
        return delegated, kind, True
    verb_at = -1
    for i in range(n):
        if match_at(low, i, _OWNER_VERBS) > 0 and not (i > 0 and (low[i - 1] + " " + low[i]) in PAIRS):   # "đội hậu cần lo"
            verb_at = i
            break
    # tên có thể cách động từ một từ đệm: "em Minh thì cần ..."
    name_end = verb_at
    if verb_at >= 2 and low[verb_at - 1] in GAP_WORDS:
        name_end = verb_at - 1
    # 1) Người tham gia được nêu tên: lấy tên đứng gần nhất phía trước động từ giao việc, không có thì tên nhắc đầu tiên
    before_pos, before_size, before_name = -1, 0, ""
    first_pos, first_size, first_name = -1, 0, ""
    for name in participants:
        label = normalize_ws(name)
        parts = [p for p in [strip_punct(w).lower() for w in ws_words(label)] if p]
        size = len(parts)
        if size == 0:
            continue
        for i in range(n - size + 1):
            ok = True
            for k in range(size):
                if low[i + k] != parts[k]:
                    ok = False
                    break
            if not ok:
                continue
            # "phương án", "chi nhánh": trùng tên người tham gia nhưng là một phần của từ ghép
            if i + size < n and (low[i + size - 1] + " " + low[i + size]) in COMPOUNDS:
                continue
            if i > 0 and (low[i - 1] + " " + low[i]) in COMPOUNDS:
                continue
            if first_pos < 0 or i < first_pos or (i == first_pos and size > first_size):
                first_pos, first_size, first_name = i, size, label
            if verb_at >= 0 and i < verb_at and (i > before_pos or (i == before_pos and size > before_size)):
                before_pos, before_size, before_name = i, size, label
    if before_pos >= 0:
        return before_name, "participant", before_pos + before_size == name_end
    if first_pos >= 0:
        return first_name, "participant", False
    if verb_at <= 0:
        return "", "", False
    # 2) Đơn vị/nhóm: "bộ phận marketing cần...", "phòng kế toán sẽ...", "the marketing team should..."
    for j in range(max(0, name_end - 5), name_end):
        size = match_at(low, j, _ORG_UNITS)
        if size == 0:
            continue
        rest = name_end - (j + size)
        if rest < 1 or rest > 3:
            continue
        if j > 0 and low[j - 1] not in STOPWORDS and low[j - 1] not in NOT_NAMES and words[j - 1][-1:] not in (",", ";", ":", "."):
            continue  # "văn phòng công ty": chữ "phòng" ở đây không mở đầu tên đơn vị
        ok = True
        for k in range(j + size, name_end):
            word = low[k]
            if not word or word in NOT_NAMES or word in GENERIC or word in STOPWORDS or word in HONORIFICS:
                ok = False
                break
        if ok:
            return capitalize_first(" ".join(bare[j:name_end])), "org", True
    if name_end >= 2 and low[name_end - 1] in ORG_SUFFIXES:
        j = name_end - 2
        if low[j] and low[j] not in STOPWORDS and low[j] not in NOT_NAMES:
            if j >= 1 and low[j - 1] and low[j - 1] not in STOPWORDS and low[j - 1] not in NOT_NAMES:
                j -= 1
            return capitalize_first(" ".join(bare[j:name_end])), "org", True
    # 3) Tên riêng viết hoa đứng ngay trước động từ giao việc ở đầu mệnh đề (vd: "An sẽ ...", "Sau đó Bình sẽ ...")
    if verb_at <= 7:
        name: list[str] = []
        k = name_end - 1
        while k >= 0 and len(name) < 3:
            token = words[k].strip(",;:")
            # str.isupper thay cho dải ký tự [À-Ỹ]: dải đó chứa cả chữ thường như "đ", "ó"
            if not _is_name_token(token):
                break
            name.insert(0, token)
            k -= 1
        if name:
            honorific = name[0].rstrip(".").lower() in HONORIFICS
            core = name[1:] if honorific else name
            valid = len(core) > 0
            for part in core:
                if part.lower() in NOT_NAMES:
                    valid = False
                    break
            if valid:
                return " ".join(name), "name", True
    # 4) Xưng hô + tên viết thường (văn bản nhận dạng giọng nói thường không viết hoa): "anh an sẽ ..."
    for size in (2, 1):
        h = name_end - size - 1
        if h < 0 or low[h] not in HONORIFICS:
            continue
        ok = True
        for k in range(h + 1, name_end):
            word = low[k]
            if (len(word) < 2 or not word.isalpha() or word in NOT_NAMES_AFTER_HONORIFIC or word in NOT_NAMES
                    or word in HONORIFICS):
                ok = False
                break
        if ok:
            return bare[h] + " " + " ".join([capitalize_first(bare[k]) for k in range(h + 1, name_end)]), "name", True
    return "", "", False


def find_owner(sentence: str, participants: list[str]) -> str:
    return locate_owner(sentence, participants)[0]


# ------------------------------------------------------------- phân loại câu
def _close_by(words: list[str], pos: int, reach: int, markers: set[str]) -> bool:
    """Một trong reach từ đứng ngay trước mở đầu hay kết thúc bằng tiếng trong markers: "chứ không | phải", "em nghĩ | nên"."""
    for k in range(pos - 1, pos - 1 - reach, -1):
        if k < 0:
            break
        parts = words[k].split(" ")
        if parts[0] in markers or parts[len(parts) - 1] in markers:
            return True
    return False


def _negated(words: list[str], pos: int, reach: int) -> bool:
    return _close_by(words, pos, reach, NEGATIONS)


def _nobody(words: list[str], pos: int) -> bool:
    """"chưa có ai <làm>", "không ai <làm>": chưa có người nhận việc."""
    if pos < 2 or words[pos - 1] != "ai":
        return False
    k = pos - 2
    if words[k] == "có" and k > 0:
        k -= 1
    return words[k].split(" ")[0] in NEGATIONS


def _is_question(sentence: Sentence) -> bool:
    text = sentence.text
    end = len(text)
    while end > 0 and text[end - 1] in _CLOSERS:
        end -= 1
    if end > 0 and text[end - 1] == "?":
        return True
    words = sentence.words
    n = len(words)
    if n == 0:
        return False
    if match_at(words, 0, _QUESTION_STARTS) > 0:
        return True
    while n > 1 and words[n - 1] in _ADDRESSED:   # "... chưa ạ", "... được không anh"
        n -= 1
    for i in range(max(0, n - 3), n):
        size = match_at(words, i, _QUESTION_ENDS)
        if size > 0 and i + size == n:
            return True
    return False


def _asks_for_work(text: str) -> bool:
    """Hỏi mà là nhờ: "trâm soạn giùm chị ... được hông em"; hay câu hỏi nằm trong việc: "bình hỏi xem họ có nhận bốn mươi mâm không"."""
    low = [w for w in bare_words(text) if w]
    n = len(low)
    while n > 1 and low[n - 1] in _ADDRESSED:
        n -= 1
    for i in range(max(0, n - 3), n):
        size = match_at(low, i, _FAVOR_QUESTIONS)
        if size > 0 and i + size == n:
            return True
    return find_phrase(low, _EMBEDDED_QUESTIONS) > 0


def _settle_verb(low: list[str], i: int) -> bool:
    return low[i] in SETTLE_VERBS or (low[i] == "đi" and i + 1 < len(low) and low[i + 1] in ("bằng", "xe", "tàu", "theo"))


def _settles(text: str) -> bool:
    """Chốt mà không nói "chốt": "thôi chủ nhật này không tăng ca nữa", "vậy lấy phương án hai luôn nha", "là thông qua từ tháng mười"."""
    low = [w for w in bare_words(text) if w]
    n = len(low)
    if n < 5 or find_phrase(low, _SETTLE_LATER) >= 0:
        return False
    if find_phrase(low, _SETTLE_MARKS) >= 0:
        return True
    at = match_at(low, 0, _SETTLE_OPEN)
    if at == 0:
        return False
    enough = "thôi" in low[:at]
    size = 1 + _due_at(low, at + 1) if at + 1 < n and low[at] == "từ" else 1
    since = size > 1   # "vậy từ mùng một mình cho nhận phòng sớm": quy định mới
    if not since:
        size = _due_at(low, at)
        since = size > 0 and low[at] == "từ"
    at += size
    if at < n and low[at] == "thì":
        at += 1
    for i in range(at, n):
        if low[i] == "khỏi" or (low[i] in ("không", "hông", "thôi") and "nữa" in low[i:]):
            return True   # "khỏi mướn", "không ký tiếp với bên ấy nữa"
    size = match_at(low, at, _SETTLE_SUBJECTS) if at < n else 0
    if size == 0 and at + 1 < n and low[at + 1] in ("mình", "ta") and low[at] not in _ASKERS:
        size = 2   # "làng ta", "quán mình"
    at += size
    last = low[n - 1]
    if size == 0 and at < n and not _settle_verb(low, at) and low[at] not in _ASKERS and low[at] not in _THIRD_PERSON and last in ASSIGN_SOFT:
        for i in range(at + 1, min(at + 5, n)):   # "thôi | trang nhất | dành cho vụ cháy nhé"
            if low[i] == "rồi":
                break
            if _settle_verb(low, i):
                return True
    if at >= n or not _settle_verb(low, at):
        return False
    if enough or since or last in ASSIGN_SOFT or last in ("đi", "luôn", "thôi", "vậy"):
        return True
    for i in range(at, n - 1):
        if low[i] == "luôn" and (low[i + 1] in ASSIGN_SOFT or low[i + 1] == "đi"):
            return True
    return False


def _preceded(words: list[str], pos: int, reach: int, markers: set[str]) -> bool:
    for k in range(pos - 1, pos - 1 - reach, -1):
        if k >= 0 and words[k].split(" ")[0] in markers:
            return True
    return False


def _is_decision(sentence: Sentence) -> bool:
    if sentence.question or sentence.greeting or sentence.ntok < 5:
        return False
    words = sentence.words
    n = len(words)
    for i in range(n):
        size = match_at(words, i, _DECISION)
        if size == 0 or _negated(words, i, 2):
            continue
        # "cần giám đốc phê duyệt", "sẽ quyết định sau": việc còn treo, chưa phải quyết định
        if _preceded(words, i, 1, PENDING_NEAR) or _preceded(words, i, 3, PENDING_FAR):
            continue
        # "em đồng ý với chị Lan": tán thành một người, không chốt việc gì
        if i + size < n and words[i + size].split(" ")[0] in AGREEMENT_FOLLOWERS:
            continue
        return True
    return False


def _must_do(words: list[str], i: int) -> int:
    """Sau "phải" có việc để làm không: 2 có ("phải gửi lại"), 1 không rõ ("phải chịu"), 0 chỉ là con số ("phải tám chục đứa")."""
    n = len(words)
    if i < n and (words[i].split(" ")[0] in _COUNTS or "0" <= words[i][0] <= "9"):
        return 0
    if i < n and words[i].split(" ")[0] in ("chờ", "đợi", "chịu"):
        return 1
    for k in range(i, min(i + 4, n)):
        if match_at(words, k, _ASSIGN_VERBS_SEG) > 0 or (match_at(words, k, _ACTION_WEAK) > 0 and words[k] not in _MODAL_WORDS):
            return 2
    return 1


def _action_strength(words: list[str]) -> tuple[int, int]:
    """(số từ gợi ý mạnh, số từ gợi ý yếu khác nhau) không bị phủ định."""
    strong = 0
    weak: set[str] = set()
    i, n = 0, len(words)
    while i < n:
        size = match_at(words, i, _ACTION_STRONG)
        kind = 2
        if size == 0:
            size = match_at(words, i, _ACTION_WEAK)
            kind = 1
        if size == 0:
            i += 1
            continue
        if kind == 2 and words[i] in ("phải", "cần phải"):   # "phải gửi báo giá" là việc; "phải chịu", "phải tám chục đứa" thì không
            kind = _must_do(words, i + size)
        if words[i] == "nên" and i + 1 < n and (words[i + 1] in _SPEAKERS or words[i + 1] in _THIRD_PERSON or words[i + 1] in HONORIFICS):
            kind = 0   # "... nên tôi không nghe thấy": cho nên
        if words[i] == "nên" and _close_by(words, i, 2, {"nghĩ", "thấy"}):
            kind = 0   # "em nghĩ nên bỏ phần báo cáo": góp ý
        # "không cần gửi", "đã hoàn thành", "chưa có ai phụ trách": bị phủ định hoặc đã xong thì không phải việc cần làm
        if kind > 0 and not _negated(words, i, 1) and not _preceded(words, i, 1, DONE_MARKERS) and not _nobody(words, i):
            if kind == 2:
                strong += 1
            else:
                weak.add(" ".join(words[i:i + size]))
        i += size
    return strong, len(weak)


def has_metric(text: str) -> bool:
    """Có con số kèm đơn vị ("12 tỷ", "15%", "20 triệu"): câu mang số liệu."""
    n = len(text)
    i = 0
    while i < n:
        if not ("0" <= text[i] <= "9"):
            i += 1
            continue
        j = i
        while j < n and (("0" <= text[j] <= "9") or text[j] in ".,"):
            j += 1
        k = j
        if k < n and text[k] == " ":
            k += 1
        if k < n and text[k] == "%":
            return True
        m = k
        while m < n and text[m].isalpha():
            m += 1
        if m > k and text[k:m].lower() in METRIC_UNITS:
            return True
        i = j
    return False


def classify(sentences: list[Sentence], participants: list[str]) -> set[str]:
    """Gắn nhãn câu hỏi/chào hỏi/quyết định/việc cần làm. Trả về các từ là tên người (để không lấy làm từ khóa)."""
    names: set[str] = set()
    for name in participants:
        for word in ws_words(name):
            bare = strip_punct(word).lower()
            if bare:
                names.add(bare)
    known = {_name_parts(name)[-1] for name in participants if _name_parts(name)}   # người đã chắc là có trong cuộc họp
    loose: list[tuple[Sentence, str, str]] = []
    assigned = 0
    for s in sentences:
        s.question = _is_question(s)
        s.greeting = s.ntok <= 10 and find_phrase(s.words, _GREETING) >= 0
        s.has_number = False
        for ch in s.text:
            if "0" <= ch <= "9":
                s.has_number = True
                break
        s.decision = _is_decision(s)
        s.action = False
        s.owner = ""
        s.due = ""
        s.parts = []
        if s.greeting or s.ntok < 4 or (s.question and not _asks_for_work(s.text)):
            continue
        who, who_kind, at, who_sure, _, _ = _spoken_assignment(s.text, participants)
        if s.question:
            if not who_sure:
                continue
            s.question = False   # "trâm soạn giùm chị mấy câu trả lời được không em": nhờ, không phải hỏi
        pieces: list[tuple[str, str, str]] = []
        if not who:   # lời giao việc nằm sau một câu khác nói liền
            pieces = _split_assignments(s.text, participants)
            if pieces:
                who = pieces[0][1]
                who_kind = _spoken_assignment(pieces[0][0], participants)[1]
                who_sure = True
        if who_sure and not pieces and s.decision and find_phrase(bare_words(s.text), _DECISION_PLAIN) >= at:
            s.decision = False   # "chị hiền gọi khách chốt số phòng": việc được giao, không phải quyết định
        if who_sure:
            assigned += 1
            known.add(_name_parts(who)[-1])
        strong, weak = _action_strength(s.words)
        if strong == 0 and weak == 0 and not who_sure:
            if who:
                loose.append((s, who, who_kind))
            continue
        owner, kind, sure = locate_owner(s.text, participants)
        if pieces and not sure:
            owner, kind, sure = who, who_kind, True
        if not (strong > 0 or weak >= 2 or sure) and who:
            loose.append((s, who, who_kind))
        if not sure and not who:
            low = bare_words(s.text)
            if _is_over(low) or (_past_at(low, find_due(s.text)) >= 0 and not _marked(find_due(s.text))):
                continue   # "hồi tôi còn ở công ty cũ có lần ... phải trả về hết"
        if strong > 0 or weak >= 2 or sure:
            if not owner and who:
                owner, kind = who, who_kind
            s.action = True
            s.owner = owner
            s.due = pieces[0][2] if pieces else find_due(s.text)
            s.parts = pieces or (_split_assignments(s.text, participants) if owner else [])
            if kind == "name":
                for word in ws_words(owner):
                    bare = strip_punct(word).lower()
                    if bare and bare not in HONORIFICS:
                        names.add(bare)
    # "tuấn kiểm tra lại máy in" có thể là giao việc mà cũng có thể là lời kể: chỉ nhận khi người đó đã được giao việc chắc chắn,
    # hoặc cả bản ghi rõ là một cuộc họp đang chia việc
    meeting = assigned >= 2 and assigned * 25 >= len(sentences)
    for s, who, who_kind in loose:
        if not meeting and _name_parts(who)[-1] not in known:
            continue
        s.action = True
        s.owner = who
        s.due = find_due(s.text)
        s.parts = _split_assignments(s.text, participants)
        if who_kind == "name":
            for bare in _name_parts(who):
                if bare not in HONORIFICS:
                    names.add(bare)
    if meeting:   # trong bài nói, "để mình giới thiệu", "thôi không nói nữa" chẳng phải việc hay quyết định
        for s in sentences:
            if s.action or s.question or s.greeting or s.ntok < 4:
                continue
            if not s.decision and _settles(s.text):
                s.decision = True
            elif _self_assignment(s.text)[0] >= 0:
                s.action = True
                s.due = find_due(s.text)
    return names


def apply_bonuses(sentences: list[Sentence]) -> None:
    """Cộng điểm cho câu mang quyết định, việc cần làm, con số, câu mở đầu/kết luận; trừ điểm câu hỏi và chào hỏi."""
    total = len(sentences)
    for s in sentences:
        if s.ntok < 4:
            s.score = 0.0
            continue
        bonus = 0.0
        if s.decision:
            bonus += 0.5
        if s.action:
            bonus += 0.3
        if has_metric(s.text):
            bonus += 0.35
        elif s.has_number:
            bonus += 0.15
        if s.idx < 3 and total >= 4 and find_phrase(s.words, _INTRO) >= 0:
            bonus += 0.4
        if find_phrase(s.words, _CONCLUSION) >= 0:
            bonus += 0.4
        if find_phrase(s.words, _IMPORTANCE) >= 0:
            bonus += 0.25
        score = s.score + bonus
        if s.question:
            score *= 0.5
        if s.greeting:
            score *= 0.15
        s.score = score


# -------------------------------------------------------------------- ý chính
def _similarity(a: Sentence, b: Sentence) -> float:
    """Jaccard trên tập từ nội dung (hai câu đều không có từ nội dung coi như trùng nhau)."""
    if not a.cset and not b.cset:
        return 1.0
    shared = 0
    for word in a.cset:
        if word in b.cset:
            shared += 1
    return shared / (len(a.cset) + len(b.cset) - shared)


def pick_summary(sentences: list[Sentence], limit: int) -> list[Sentence]:
    """Chọn các câu điểm cao nhưng không lặp ý (MMR), trả về theo thứ tự xuất hiện."""
    ranked = [s for s in sentences if s.ntok >= 4 and not s.greeting and not s.repeat]
    ranked.sort(key=lambda s: (-s.score, s.idx))
    ranked = ranked[:200]
    if not ranked:
        return []
    top = ranked[0].score
    chosen: list[Sentence] = []
    remaining = ranked
    while remaining and len(chosen) < limit:
        best = None
        best_value = 0.0
        keep: list[Sentence] = []
        for s in remaining:
            sim = 0.0
            for c in chosen:
                value = _similarity(s, c)
                if value > sim:
                    sim = value
            if sim >= 0.6:
                continue  # gần trùng với ý đã chọn: loại hẳn
            keep.append(s)
            relevance = s.score / top if top > 0 else 0.0
            value = 0.7 * relevance - 0.3 * sim
            if best is None or value > best_value:
                best, best_value = s, value
        if best is None:
            break
        chosen.append(best)
        remaining = [s for s in keep if s is not best]
    chosen.sort(key=lambda s: s.idx)
    return chosen


def summary_limit(sentences: list[Sentence], style: dict | None) -> int:
    wanted = (style or {}).get("summary_items")
    if isinstance(wanted, (int, float)) and not isinstance(wanted, bool) and wanted == wanted and 1 <= wanted <= 1000:
        return max(3, min(MAX_SUMMARY, round_half_up(wanted)))
    count = 0
    for s in sentences:
        if s.ntok >= 4 and not s.greeting and not s.repeat:
            count += 1
    return max(3, min(MAX_SUMMARY, round_half_up(1.25 * math.sqrt(count))))


# ------------------------------------------------------------ việc cần làm
def _cut_favor(low: list[str], start: int, end: int, least: int = 2) -> int:
    """Bỏ lời nhờ ở cuối, chừa lại ít nhất least từ: "gửi lại file | giúp anh nhé", "đặt thêm sữa | giùm chị"."""
    while end - start > least:
        last = low[end - 1]
        if last in ASSIGN_FAVOR or last in ASSIGN_ENDINGS or last in TRAIL_WORDS or last == "với":   # "trang trí hộ cháu cái phòng cưới | với"
            end -= 1
        elif last in _ASKERS and (low[end - 2] in ASSIGN_FAVOR or low[end - 2] in ASSIGN_SOFT):
            end -= 2   # "giùm chị", "nha chị"
        else:
            break
    return end


def _join_topic(topic: list[str], body: list[str], due: str) -> str:
    """Việc nói trước, người nhận nói sau: "danh sách học sinh thì cô yến lập" -> "Danh sách học sinh: lập";
    "việc sơn tủ để bác thắng lo" -> "Sơn tủ". Trả "" nếu không ghép được."""
    low = [strip_punct(w).lower() for w in body]
    head = [strip_punct(w).lower() for w in topic]
    parts = [p for p in [strip_punct(w).lower() for w in ws_words(due)] if p]
    if parts and len(head) - len(parts) >= 2 and head[len(head) - len(parts):] == parts:   # "báo cáo thuế hạn là ngày ba mươi | hằng làm nhé"
        keep = len(head) - len(parts)
        while keep > 1 and (head[keep - 1] in DUE_PREPOSITIONS or head[keep - 1] in DUE_TAIL):
            keep -= 1
        topic, head = topic[:keep], head[:keep]
    if not head or " ".join(head) in TOPIC_BLANK or " ".join(head) in due.lower() or " ".join(head[-2:]) in ("thế này", "như sau", "như này", "như vầy"):
        return " ".join(body) if len(body) >= 2 else ""
    if head[0] in TASK_LEADS and len(head) > 2:
        topic = topic[1:]
    size = match_at(low, 0, _ASSIGN_HANDOVER) if low else 0
    if size == len(low) or (len(low) == 1 and low[0] in ("làm", "xử", "nhận")) or low == ["xử", "lý"]:
        return " ".join(topic)
    return " ".join(topic) + ": " + " ".join(body)


def make_task(sentence: str, owner: str, due: str) -> str:
    """Rút câu giao việc thành đầu việc: bỏ "<ai> sẽ/cần/phải" ở đầu, cụm "giao cho <ai>" và hạn chót ở cuối
    (người phụ trách và hạn đã có cột riêng)."""
    cleaned = clean_sentence(sentence)
    words = ws_words(cleaned)
    n = len(words)
    low = [strip_punct(w).lower() for w in words]
    start = 0
    owner_parts = _name_parts(owner) if owner else []
    if owner:
        parts = owner_parts
        size = len(parts)
        if size > 0:
            for i in range(0, min(n - size, 5) + 1):
                ok = True
                for k in range(size):
                    if low[i + k] != parts[k]:
                        ok = False
                        break
                if ok:
                    j = i + size
                    if j + 1 < n and low[j] in GAP_WORDS:
                        j += 1
                    if j < n:
                        modal = match_at(low, j, _MODALS)
                        if modal > 0:
                            start = j + modal
                    break
    topic: list[str] = []
    gap = (0, 0)
    spoken = False
    if owner and start == 0:
        who, _, at, _, (left, right), gap = _spoken_assignment(cleaned, [owner], True)   # "bình ơi em phụ trách ...", "còn anh tuấn thì gọi ..."
        if who and _name_parts(who) == owner_parts:
            start, spoken = at, True
            topic = words[left:right]
        else:
            gap = (0, 0)
    elif not owner:
        at, (left, right) = _self_assignment(cleaned)   # "hồ sơ nghiệm thu thì tui ráng làm cho xong"
        if at >= 0:
            start, spoken = at, True
            topic = words[left:right]
    if start == 0 and n > 0:
        j = match_at(low, 0, _SUBJECTS)
        if j < n:
            modal = match_at(low, j, _MODALS)
            if modal > 0:
                start = j + modal
    stop = n if gap[1] > 0 else _request_end(low, True)
    if stop <= start:   # "tin xăng dầu là phần của ban kinh tế nhé | có giá mới thì đẩy lên": lời giao việc đã hết trước chỗ này
        stop = start if topic else n
    else:
        stop = min(n, max(start + 2, stop))
    end = _cut_favor(low, start, stop)
    if due:
        parts = [p for p in [strip_punct(w).lower() for w in ws_words(due)] if p]
        size = len(parts)
        if spoken and low[start:end] == parts:
            end = start   # "phần in ấn giao cho bình trước thứ sáu": sau tên chỉ có hạn
        elif size > 0 and end - size > start and low[end - size - 1] not in _DUE_IS_OBJECT:
            ok = True
            for k in range(size):
                if low[end - size + k] != parts[k]:
                    ok = False
                    break
            if ok:
                end -= size
                # đuôi câu còn lại sau khi bỏ hạn: "... quà tặng nhé hạn là", "... chậm nhất vào", "... hạn chót là"
                while end - 1 > start + 1:
                    if end - 2 > start + 1 and low[end - 2] == "hạn" and low[end - 1] in ("chót", "cuối"):
                        end -= 2
                    elif (low[end - 1] in DUE_PREPOSITIONS or low[end - 1] in DUE_TAIL) and (low[end - 2] + " " + low[end - 1]) not in COMPOUNDS:
                        end -= 1
                    else:
                        break
    if spoken:
        for size in range(len(owner_parts) if gap[1] == 0 else 0, 0, -1):   # gọi lại tên ở cuối: "anh lành tập huấn giùm tui nghen | anh lành"
            before = end - size - 1
            if before > start and low[end - size:end] == owner_parts[len(owner_parts) - size:] \
                    and (low[before] in ASSIGN_SOFT or low[before] in ASSIGN_FAVOR or low[before] in TRAIL_WORDS):
                end -= size
                break
        least = 1 if topic else 2   # "ghế với đèn dây thì đội hậu cần lo | nha"
        end = _cut_favor(low, start, end, least)
        body = words[start:end]
        if gap[1] > 0:   # "in lại nhãn cho tôi nhé | nhung |": bỏ chỗ gọi tên
            body = words[start:_cut_favor(low, start, min(gap[0], end), least)] + (words[gap[1]:end] if gap[1] < end else [])
        joined = _join_topic(topic, body, due)
        if joined:
            return truncate(capitalize_first(strip_terminal(joined)), ITEM_CHARS)
    if owner_parts and start == 0:
        cue, after = _delegation_span(low, end, owner_parts)
        if cue >= 0:
            if (end - after >= 2 and low[after] not in CONJUNCTIONS
                    and words[after - 1][-1:] not in (",", ";", ":", ".")):
                start = after   # việc đứng sau tên: "giao cho Bình liên hệ nhà cung cấp"
            elif after == end:
                # việc đứng trước: "việc liên hệ nhà cung cấp (thì sẽ được) giao cho Bình"
                cut = cue
                while cut > 0 and low[cut - 1] in DELEGATION_FILLERS:
                    cut -= 1
                lead = 1 if low[0] in TASK_LEADS else 0
                if cut - lead >= 3:
                    start, end = lead, cut
    if end - start < 2:
        start, end = 0, n
    return truncate(capitalize_first(strip_terminal(" ".join(words[start:end]))), ITEM_CHARS)


def strip_decision_prefix(cleaned: str) -> str:
    """"Vậy chúng ta thống nhất chốt ngân sách..." -> "Chốt ngân sách..." (dùng cho nhánh Quyết định của sơ đồ)."""
    words = ws_words(cleaned)
    n = len(words)
    if n == 0:
        return cleaned
    low = [strip_punct(w).lower() for w in words]
    i = 0
    # chỉ bỏ khi phía trước động từ toàn là từ nối và chủ ngữ chung ("vậy", "sau khi thảo luận thì", "mọi người")
    for _ in range(4):
        if i >= n:
            break
        size = match_at(low, i, _DECISION_LEAD)
        if size == 0:
            break
        i += size
    if i < n:
        i += match_at(low, i, _DECISION_SUBJECTS)
    if i >= n:
        return cleaned
    verb = match_at(low, i, _DECISION_VERBS)
    if verb == 0:
        return cleaned
    i += verb
    while i < n and low[i] in ("là", "rằng", "việc", "that"):
        i += 1
    if n - i < 3:
        return cleaned
    return capitalize_first(" ".join(words[i:]))


_VERB_NEEDS_SUBJECT = {"is", "are", "was", "were", "has", "have", "had", "will", "can", "could", "would", "should", "là"}


def compress_leaf(cleaned: str, phrase_parts: list[str]) -> str:
    """Bỏ cụm từ khóa ở đầu nhãn khi tên nhánh đã nói thay: "Khách hàng đã phản hồi tốt" dưới nhánh "Khách hàng" -> "Đã phản hồi
    tốt"."""
    text = strip_terminal(cleaned)
    size = len(phrase_parts)
    words = ws_words(text)
    if size == 0 or len(words) - size < 3:
        return capitalize_first(text)
    # chỉ bỏ khi sau cụm từ khóa là hư từ ("đã", "thì"): nếu là danh từ thì cụm chưa hết ("dữ liệu bệnh nhân")
    follow = strip_punct(words[size]).lower()
    if follow not in STOPWORDS or follow in _VERB_NEEDS_SUBJECT:
        return capitalize_first(text)
    for k in range(size):
        if words[k].lower() != phrase_parts[k]:
            return capitalize_first(text)
    rest = strip_terminal(clean_sentence(" ".join(words[size:])))
    return capitalize_first(rest or text)


def topic_from_intro(sentences: list[Sentence]) -> str:
    """"Hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới" -> "Kế hoạch ra mắt sản phẩm mới"."""
    seen = 0
    for s in sentences:
        if s.greeting or s.ntok < 4:
            continue
        seen += 1
        if seen > 4:
            break
        words = ws_words(strip_terminal(clean_sentence(s.text)))
        n = len(words)
        low = [strip_punct(w).lower() for w in words]
        for i in range(n):
            size = match_at(low, i, _TOPIC_INTRO)
            if size == 0:
                continue
            j = i + size
            while j < n and low[j] in TITLE_SKIP:
                j += 1
            end = j
            while end < n and end - j < 12:
                end += 1
                if words[end - 1][-1:] in (",", ";", ".", "!", "?", ":"):
                    break
            if end - j < 2 or low[j] in STOPWORDS:
                continue
            if len(sentences) >= TALK_SENTENCES and find_phrase(low[j:end], _TITLE_VAGUE) >= 0:
                continue        # "talk about how they operate": bài dài thì lấy cụm từ nổi bật nhất còn rõ hơn
            return truncate(capitalize_first(strip_terminal(" ".join(words[j:end]))), TITLE_CHARS)
    return ""


def suggest_title(keywords: list[str], sentences: list[Sentence], names: set[str] | None = None) -> str:
    """Tiêu đề gợi ý khi người dùng không đặt: chủ đề nêu ở câu mở đầu; không có thì cụm từ nói suốt bài, hoặc vài ý nổi bật nhất ghép
    lại; ghi chú ngắn không nhắc lại gì thì hai từ khóa đầu; không có nữa thì câu đầu tiên."""
    title = topic_from_intro(sentences)
    if title:
        return title
    title = main_phrase(sentences, names or set())
    if title:
        return truncate(title, TITLE_CHARS)
    if keywords:
        title = capitalize_first(keywords[0])
        if len(keywords) > 1:
            title += ", " + keywords[1]
        return truncate(title, TITLE_CHARS)
    for s in sentences:
        if s.ntok >= 2 and not s.greeting:
            return truncate(strip_terminal(clean_sentence(s.text)), TITLE_CHARS)
    return ""


# -------------------------------------------------------------- sơ đồ tư duy
_TIDY_FILLERS = set(DATA["tidy_fillers"])
_TIDY_KEEP = set(DATA["tidy_keep_cai"])
_TIDY_DROP = _plain_index("tidy_drop")
_TIDY_LEAD = _plain_index("tidy_lead")
_TIDY_VERY = set(DATA["tidy_very"])
NODE_CHARS = 64          # nhãn của một ý con: vừa hai dòng trên màn hình điện thoại
NODE_WORDS = 5           # ngắn nhất khi cắt ở chỗ ngắt tự nhiên
NODE_SPARE = 14          # được dài hơn chừng này ký tự nếu nhờ vậy mà trọn ý


def tidy_spoken(text: str) -> str:
    """Bỏ phần thừa của lời nói để nhãn trên sơ đồ gọn lại mà không đổi ý: từ đệm ("ờ", "ạ"), "cái" thừa, "rất là" -> "rất",
    câu hỏi đuôi ("đúng không ạ"), từ nói lặp, từ nối ở đầu câu ("nên là", "và")."""
    words = [w for w in ws_words(text) if strip_punct(w)]
    low = [strip_punct(w).lower() for w in words]
    n = len(words)
    out: list[str] = []
    i = 0
    while i < n:
        word = low[i]
        size = match_at(low, i, _TIDY_DROP)
        if size > 0:
            i += size
            continue
        if word in _TIDY_FILLERS and not (i + 1 < n and (word + " " + low[i + 1]) in PAIRS):
            i += 1
            continue
        if word == "cái" and i + 1 < n and low[i + 1] not in _TIDY_KEEP:
            i += 1
            continue
        if word == "là" and i > 0 and low[i - 1] in _TIDY_VERY and i + 1 < n:
            i += 1
            continue
        out.append(words[i])
        # nói lặp 1-4 từ liền nhau: "liên quan đến liên quan đến", "không đáng kể không đáng kể"
        for size in range(4, 0, -1):
            if len(out) >= 2 * size:
                same = True
                for k in range(size):
                    if strip_punct(out[len(out) - 1 - k]).lower() != strip_punct(out[len(out) - 1 - k - size]).lower():
                        same = False
                        break
                if same and not (size == 1 and strip_punct(out[len(out) - 1]).lower() not in STUTTER):
                    del out[len(out) - size:]
                    break
        i += 1
    low = [strip_punct(w).lower() for w in out]
    start = 0
    for _ in range(4):
        size = match_at(low, start, _TIDY_LEAD) if start < len(low) else 0
        if size == 0 or len(low) - start - size < 4 or (size == 1 and (low[start] + " " + low[start + 1]) in COMPOUNDS):
            break
        start += size
    return " ".join(out[start:])


_CUT_CLAUSE = _plain_index("cut_before_clause")
_CUT_PHRASE = _plain_index("cut_before_phrase")
_THEME_LEAD = _plain_index("theme_lead")
_THEME_BAD = set(DATA["theme_bad"])
_ANAPHORA = _plain_index("leaf_anaphora")
_CHATTER = _plain_index("leaf_chatter")
THEME_WORDS = 7          # "X thì Y": X dài nhất


def natural_cut(text: str, limit: int) -> str:
    """Nhãn dài thì dừng trước một từ nối ("và", "nhưng", "để"...) sao cho phần giữ lại vẫn trọn ý; không có chỗ nào như vậy mới
    cắt ngang và thêm "…"."""
    if len(text) <= limit + NODE_SPARE:
        return text
    words = ws_words(text)
    low = [strip_punct(w).lower() for w in words]
    scores = clause_scores(words)
    length = 0
    best = 0
    best_value = 0
    for i in range(len(words) - 1):
        length += len(words[i]) + (1 if i > 0 else 0)
        if length > limit + NODE_SPARE:
            break
        k = i + 1
        if k < NODE_WORDS or (low[i] + " " + low[k]) in PAIRS or low[i] in STOPWORDS:
            continue
        if words[i][-1:] in (",", ";"):
            value = 40
        elif match_at(low, k, _CUT_CLAUSE) > 0:
            value = 30
        elif match_at(low, k, _CUT_PHRASE) > 0:
            value = 10
        elif scores[k] >= 20:
            value = 20
        else:
            continue
        value += k
        if value > best_value:
            best, best_value = k, value
    if best == 0:
        return truncate(text, limit)
    return strip_terminal(" ".join(words[:best]))


_LOOSE_NOUNS = set(DATA["topic_loose_items"]) | set(DATA["topic_main_items"])


def _item_label(text: str) -> str:
    """"Cái ưu điểm thứ hai của nước hoa chiết đó chính là vì giá nó khá là rẻ" -> "Ưu điểm thứ hai: giá nó khá rẻ";
    "còn một vấn đề nữa là tồn kho đang khá cao" -> "tồn kho đang khá cao" ("vấn đề", "cái" không nói lên gì)."""
    words = [w for w in ws_words(text) if strip_punct(w)]
    low = [strip_punct(w).lower() for w in words]
    n = len(words)
    for i in range(min(n, 8)):
        size = item_at(low, i)
        if size == 0:
            continue
        for j in range(i + size, min(n - 2, i + size + 14)):
            if low[j] != "là" and not (low[j] in ("is", "are") and j == i + size):
                continue
            k = j + 1
            while k < n - 2 and low[k] in ("vì", "về", "việc", "cái", "do", "ở", "là", "những", "các"):
                k += 1
            if n - k < 2:
                return ""
            rest = " ".join(words[k:])
            noun = low[i] if low[i] in _LOOSE_NOUNS else low[i] + " " + low[min(i + 1, n - 1)]
            if noun in _LOOSE_NOUNS:
                return capitalize_first(rest) if n - k >= 4 else ""
            return capitalize_first(" ".join([strip_punct(w) for w in words[i:i + size]])) + ": " + rest
        return ""
    return ""


def _theme_label(text: str, parent: str) -> str:
    """Câu tiếng Việt hay có dạng "đề thì thuyết": "Về vàng miếng thì cũng tăng 61%" -> "Vàng miếng: cũng tăng 61%". Phần đề trùng
    tên nhánh hoặc bị nhắc lại ngay sau đó thì bỏ."""
    words = [w for w in ws_words(text) if strip_punct(w)]
    low = [strip_punct(w).lower() for w in words]
    n = len(words)
    start = match_at(low, 0, _THEME_LEAD) if n else 0
    if start >= n:
        return ""
    for i in range(start, min(n - 2, start + THEME_WORDS + 1)):
        if low[i] == "thì":
            if i == start:
                return ""
            real = False
            for word in low[start:i]:
                if word not in STOPWORDS and word not in GENERIC:
                    real = True
            if not real or (i - start == 1 and start == 0):
                return ""
            theme = " ".join(low[start:i])
            rest = words[i + 1:]
            if theme == parent or low[i + 1:i + 1 + i - start] == low[start:i]:
                return capitalize_first(" ".join(rest)) if len(rest) >= 4 else ""
            return capitalize_first(strip_terminal(" ".join(words[start:i]))) + ": " + " ".join(rest)
        if low[i] in _THEME_BAD or words[i][-1:] in (",", ";", ":"):
            return ""
    return ""


def _special_label(text: str, limit: int) -> str:
    """Nhãn của một quyết định, một việc cần làm: bỏ phần thừa của lời nói ("nhưng mà phải nhờ thợ..."). Dài quá thì cắt kèm "…" chứ
    không cắt êm như ý con, để người đọc biết là còn nữa."""
    return truncate(capitalize_first(digits_for_words(tidy_spoken(text))) or text, limit)


def _leaf(sentence: Sentence, syllables: list[str] | None = None) -> dict:
    parts = syllables or []
    tidy = digits_for_words(tidy_spoken(sentence.text)) or sentence.text     # câu chỉ toàn từ đệm: để nguyên
    label = _item_label(tidy) or _theme_label(clean_sentence(tidy), " ".join(parts))
    if label:
        return {"title": natural_cut(strip_terminal(label), NODE_CHARS + 8), "children": []}
    return {"title": natural_cut(compress_leaf(clean_sentence(tidy), parts), NODE_CHARS), "children": []}


def _fresh_words(sentence: Sentence, known: set[str]) -> int:
    """Số từ nội dung của câu nằm ngoài tên bài và tên nhánh."""
    fresh = 0
    for word in sentence.cset:
        if word not in GENERIC and word not in known:
            fresh += 1
    return fresh


def _pick_leaves(part: list[Sentence], used: set[int], stats: KeyStats, limit: int, known: set[str]) -> list[Sentence]:
    """Vài câu tiêu biểu nhất của một ý, theo đúng thứ tự nói. Ưu tiên câu nhiều từ riêng của ý đó, câu mở ý, câu nêu mục."""
    local: dict[str, int] = {}
    for s in part:
        for word in s.content:
            local[word] = local.get(word, 0) + 1
    ranked: list[tuple[float, Sentence]] = []
    for s in part:
        if s.idx in used or s.ntok < 4 or s.greeting or s.question or s.repeat:
            continue
        fresh = _fresh_words(s, known)
        named = announced_name(s.text) != ""
        if fresh == 0 or (fresh == 1 and named):
            continue            # câu dẫn chỉ nhắc lại tên nhánh: "thứ hai là vấn đề thanh toán", "moving on to fertilizer"
        own = 0.0
        seen: set[str] = set()
        for word in s.content:
            if word in seen or word in GENERIC:
                continue
            seen.add(word)
            if local[word] >= 2:
                own += local[word] / max(local[word], stats.count.get(word, 0))
        value = s.score + own / math.sqrt(s.ntok)
        bare = bare_words(s.text)
        if item_of(bare)[0]:
            value += 1.5        # "ưu điểm thứ hai là...": mục của liệt kê, đúng thứ cần giữ lại
        elif "cont" in cues_of(bare):
            value -= 0.1
        elif match_at(bare, 0, _ANAPHORA) > 0:
            value -= 0.4        # "nó rất là khó chịu": tách khỏi câu trước thì không ai hiểu "nó" là gì
        for i in range(len(bare)):
            if match_at(bare, i, _CHATTER) > 0:
                value -= 0.8    # chào hỏi, xin đăng ký kênh
                break
        value += max(-60, min(0, edge_scores(bare))) / 100
        if s.idx == part[0].idx:
            value += 0.2
        if s.idx < part[0].idx + 2 and fresh >= 3 and named:
            value += 0.6        # vừa nêu tên ý vừa nói luôn điều chính: "về ưu điểm thì nước hoa chiết có giá khá rẻ"
        if len(bare) < 7 and not item_of(bare)[0]:
            value -= 0.4        # mẩu câu cụt: "một chai nước hoa phun"
        ranked.append((value, s))
    ranked.sort(key=lambda pair: (-pair[0], pair[1].idx))
    chosen: list[Sentence] = []
    for _, s in ranked:
        if len(chosen) >= limit:
            break
        double = False
        for c in chosen:
            if _similarity(s, c) >= 0.5:
                double = True
                break
        if not double:
            chosen.append(s)
    chosen.sort(key=lambda s: s.idx)
    return chosen


# từ TALK_SENTENCES câu trở lên thì sơ đồ chỉ nhận quyết định, việc cần làm có dấu hiệu chắc chắn
_NEVER_OWNER = set(DATA["owner_never"])
_NOUN_BEFORE = set(DATA["decision_noun_before"])
_MODAL_WORDS = {"phải", "cần", "sẽ", "nên", "cần phải", "sẽ phải", "hoàn thành", "must", "will", "should", "have to", "need to"}
_AFTER_LOOSE = {"rồi", "không", "chưa", "nhé", "nha", "nhá", "ạ", "thì", "đúng", "của", "đâu", "gì", "of"}
_NOT_YET = {"sẽ", "phải", "tự", "will"}


def _past_decision(sentence: Sentence) -> bool:
    """Quyết định được kể lại hay của bên khác: "quý trước mình đã chốt...", "bên đó họ quyết định...". Còn "tuần trước khách
    phàn nàn nên mình quyết định..." là quyết định của buổi này."""
    low = bare_words(sentence.text)
    at = find_phrase(low, _DECISION_PLAIN)
    past = -1
    for i in range(at):
        size = match_at(low, i, _DECISION_PAST)
        if size == 0:
            size = match_at(low, i, _DECISION_OTHERS)
            if size > 0 and at - i - size > 1:   # "khách họ muốn giảm giá ... mình chốt": người quyết không phải "họ"
                size = 0
        if size > 0:
            past = i + size
    if past < 0:
        return False
    for i in range(past, at):
        if low[i] in DECISION_NOW:
            return False
    return True


def _firm_action(sentence: Sentence, item: dict) -> bool:
    """Bài giảng, bài nói chuyện đầy câu có "phải", "cần", "hoàn thành" mà chẳng giao việc cho ai. Lên sơ đồ khi có hạn, có người
    nhận, hoặc có ít nhất hai dấu hiệu giao việc."""
    if item["due"]:
        return True
    who, _, _, sure, topic, _ = _spoken_assignment(sentence.text, [item["owner"]] if item["owner"] else [])
    if who and (sure or topic[1] == 0):
        return True
    words = sentence.words
    strong, weak = _action_strength(words)
    # "sẽ phải", "cần phải" chỉ là một dấu hiệu; phải có thêm động từ giao việc ("gửi", "chuẩn bị", "phụ trách")
    verbs = 0
    for i in range(len(words)):
        if (match_at(words, i, _ACTION_STRONG) > 0 or match_at(words, i, _ACTION_WEAK) > 0) and match_at(words, i, _MODALS) == 0 \
                and words[i] not in _MODAL_WORDS:
            verbs += 1
    asked = False
    for word in words:
        if word.split(" ")[0] in ("hãy", "nhớ", "đừng", "please", "remember"):
            asked = True
    if not asked:
        for word in words[:4]:
            if word.split(" ")[0] in ("nếu", "khi", "if", "when"):
                return False    # "khi có bản thảo gửi đến thì chị phải đọc duyệt": kể việc thường làm, không giao việc
    owner = ws_words(item["owner"].lower())
    if owner and owner[len(owner) - 1] not in _NEVER_OWNER and (verbs > 0 or owner[0] in HONORIFICS):
        return True
    return strong >= 1 and verbs > 0 and strong + weak >= 2


def _firm_decision(sentence: Sentence) -> bool:
    """"Chúng ta thống nhất giảm giá" là quyết định; "cái khâu duyệt bản thảo", "quyết định của biên tập viên" chỉ là nhắc tới."""
    if _settles(sentence.text):
        return True
    words = sentence.words
    n = len(words)
    for i in range(n):
        size = match_at(words, i, _DECISION)
        if size == 0 or _negated(words, i, 2):
            continue
        if i > 0 and words[i - 1] in _NOUN_BEFORE:
            continue
        if i + size >= n or words[i + size].split(" ")[0] in _AFTER_LOOSE:
            continue
        if _preceded(words, i, 3, _NOT_YET):
            continue
        return True
    return False


def build_mindmap(title: str, labels: dict, sentences: list[Sentence], keywords: list[str], stats: KeyStats,
                  decisions: list[Sentence], actions: list[tuple[Sentence, dict]], style: dict | None = None,
                  language: str = "vi", names: set[str] | None = None) -> dict:
    """Gốc -> các ý theo mạch nói (outline.py) -> vài câu tiêu biểu của ý đó; cộng nhánh Quyết định và Việc cần làm."""
    long_text = len(sentences) >= 60
    max_topics = 8 if long_text else 6
    max_leaves = 4 if long_text else 3
    if len(sentences) >= TALK_SENTENCES:
        decisions = [s for s in decisions if _firm_decision(s)]
        actions = [pair for pair in actions if _firm_action(pair[0], pair[1])]
    shown_decisions = decisions[:6]
    shown_actions = actions[:6]
    special = (1 if shown_decisions else 0) + (1 if shown_actions else 0)
    wanted = (style or {}).get("branches")
    if isinstance(wanted, (int, float)) and not isinstance(wanted, bool) and wanted == wanted and 1 <= wanted <= 1000:
        max_topics = max(2, min(8, round_half_up(wanted) - special))
    used: set[int] = set()
    for s in shown_decisions:
        used.add(s.idx)
    for s, _ in shown_actions:
        used.add(s.idx)
    root = title or suggest_title(keywords, sentences, names) or labels["meeting"]
    usable = 0
    for s in sentences:
        if s.ntok >= 4 and not s.greeting and not s.repeat:
            usable += 1
    branches: list[dict] = []
    if usable < 6:
        # ghi chú vài câu: chia ý chỉ làm rối, gom hết vào nhánh "Ý chính"
        rest = [s for s in sentences if s.idx not in used and s.ntok >= 2 and not s.greeting and not s.repeat]
        if rest:
            branches.append({"title": labels["main"], "children": [_leaf(s) for s in rest[:5]]})
    else:
        at_least = 4 if usable >= 40 else (3 if usable >= 14 else 2)
        for topic in outline(sentences, stats, root, language, names or set(), min(at_least, max_topics), max_topics):
            part = sentences[topic.start:topic.end]
            known: set[str] = set()
            for word in segment(tokenize(root + " " + topic.name))[0]:
                known.add(word)
            picked = _pick_leaves(part, used, stats, max_leaves, known)
            if not picked:
                # cả ý chỉ toàn quyết định, việc cần làm: vẫn phải có mặt trong sơ đồ
                picked = _pick_leaves(part, set(), stats, max_leaves, known)
            if not picked:
                continue
            name = topic.name
            if topic.kind and not topic.given:
                name = labels[topic.kind]
            if not name:
                name = truncate(strip_terminal(clean_sentence(picked[0].text)), 48)
                picked = picked[1:]
            syllables = name.lower().split(" ")
            branches.append({"title": name, "children": [_leaf(s, syllables) for s in picked]})
    if shown_decisions:
        leaves = [{"title": _special_label(strip_terminal(strip_decision_prefix(clean_sentence(s.text))), LEAF_CHARS), "children": []}
                  for s in shown_decisions]
        branches.append({"title": labels["decisions"], "children": leaves})
    if shown_actions:
        leaves = []
        for _, item in shown_actions:
            meta = ", ".join([x for x in (item["owner"], item["due"]) if x])
            label = _special_label(item["task"], 60) + ((" (" + meta + ")") if meta else "")
            leaves.append({"title": label, "children": []})
        branches.append({"title": labels["actions"], "children": leaves})
    return normalize_mindmap({"title": root, "children": branches}, root_title=root)


# ------------------------------------------------------------------ đầu vào
def _top_decisions(found: list[tuple[Sentence, str]], limit: int) -> list[tuple[Sentence, str]]:
    """Quá `limit` mục thì bỏ câu kể chuyện cũ hay chỉ nhắc tới trước, không bỏ câu cuối buổi: điều chốt lại thường nói sau cùng."""
    if len(found) <= limit:
        return found
    scores = [(1 if _firm_decision(s) else 0) + (0 if _past_decision(s) else 2) for s, _ in found]
    kept = sorted(range(len(found)), key=lambda k: (-scores[k], k))[:limit]
    return [found[k] for k in sorted(kept)]


def extract_decisions(sentences: list[Sentence], limit: int = MAX_DECISIONS) -> list[tuple[Sentence, str]]:
    found = [(s, truncate(clean_sentence(s.text), ITEM_CHARS)) for s in sentences if s.decision]
    return _top_decisions(_dedupe(found, key=lambda pair: pair[1]), limit)


def extract_action_items(sentences: list[Sentence], limit: int = 8) -> list[tuple[Sentence, dict]]:
    items: list[tuple[Sentence, dict]] = []
    for s in sentences:
        if not s.action:
            continue
        for text, owner, due in s.parts or [(s.text, s.owner, s.due)]:
            items.append((s, {"task": make_task(text, owner, due), "owner": owner, "due": due}))
    # việc đã rõ người và hạn xếp trước
    items.sort(key=lambda pair: -((1 if pair[1]["owner"] else 0) + (1 if pair[1]["due"] else 0)))
    return _dedupe(items, key=lambda pair: pair[1]["task"] + " | " + pair[1]["owner"])[:limit]


def pick_items(sentences: list[Sentence]) -> tuple[list[tuple[Sentence, str]], list[tuple[Sentence, dict]]]:
    """Quyết định và việc cần làm của cả buổi. Bài nói, bài giảng đầy "cần phải", "quyết định" nhưng không giao việc cho ai:
    khi phần lớn mục tìm được đều mơ hồ thì chỉ giữ mục chắc chắn. Cuộc họp thì giữ cả mục mơ hồ, và không cắt bớt việc đã giao."""
    limit = 12 if len(sentences) >= 60 else 8
    decisions = extract_decisions(sentences, len(sentences))
    actions = extract_action_items(sentences, len(sentences) * 4)
    if len(sentences) >= TALK_SENTENCES:
        decisions = [pair for pair in decisions if not _past_decision(pair[0])]
        firm_decisions = [pair for pair in decisions if _firm_decision(pair[0])]
        firm_actions = [pair for pair in actions if _firm_action(pair[0], pair[1])]
        if (len(firm_decisions) + len(firm_actions)) * 2 < len(decisions) + len(actions):
            decisions, actions = firm_decisions, firm_actions
        limit = max(limit, min(MAX_ACTIONS, len(firm_actions)))
    return _top_decisions(decisions, MAX_DECISIONS), actions[:limit]


def title_for(transcript: str, language: str = "vi") -> str:
    """Tiêu đề gợi ý cho một bản ghi chưa đặt tên."""
    transcript = nfc(transcript)
    lang = resolve_language(language, transcript)
    sentences = analyze_sentences(transcript)
    names = classify(sentences, [])
    return suggest_title(pick_keywords(keyphrase_stats(sentences), "", lang, 3, names), sentences, names)


def analyze_heuristic(transcript: str, title: str = "", participants: list[str] | None = None,
                      language: str = "vi", style: dict | None = None) -> dict:
    participants = [p for p in (participants or []) if isinstance(p, str)]
    transcript = nfc(transcript)
    title = normalize_ws(title or "")
    lang = resolve_language(language, transcript)
    labels = LABELS[lang]
    sentences = analyze_sentences(transcript)
    names = classify(sentences, participants)
    stats = keyphrase_stats(sentences)
    keywords = pick_keywords(stats, title, lang, 10, names)
    score_sentences(sentences, stats, keywords)
    apply_bonuses(sentences)
    chosen = pick_summary(sentences, summary_limit(sentences, style))
    summary = _dedupe([truncate(clean_sentence(s.text), SUMMARY_CHARS) for s in chosen])
    decisions, actions = pick_items(sentences)
    mindmap = build_mindmap(title, labels, sentences, keywords, stats, [s for s, _ in decisions], actions, style, lang, names)
    return {
        "summary": summary,
        "decisions": [text for _, text in decisions],
        "action_items": [item for _, item in actions],
        "keywords": keywords,
        "mindmap": mindmap,
        "engine": "heuristic",
    }
