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

_DUE_RE = DUE_RE
# từ đứng ngay trước cụm thời gian cho biết đó là hạn chót ("hạn là cuối tuần", "chậm nhất thứ sáu")
_DEADLINE_WORDS = DUE_PREPOSITIONS | {"hạn", "chót", "deadline", "nhất"}
# "thứ hai", "thứ ba"... đứng đầu câu hoặc trước "là" nghĩa là "điều thứ hai", không phải ngày trong tuần
_ORDINAL_DAYS = {"thứ hai", "thứ ba", "thứ tư", "thứ năm", "thứ sáu", "thứ bảy"}
_TERMINAL = ".,;:… "
_CLOSERS = "\"'”’)]»"

MAX_SUMMARY = 12
MAX_DECISIONS = 6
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


def find_due(sentence: str) -> str:
    """Hạn chót trong câu: cụm thời gian đầu tiên có dấu hiệu hạn chót, không có thì cụm thời gian đầu tiên."""
    text = normalize_ws(sentence)
    low = text.lower()
    same = len(low) == len(text)
    first = ""
    for match in _DUE_RE.finditer(low):
        start, end = match.start(), match.end()
        if start == end:
            continue
        if start > 0 and is_word_char(low[start - 1]):
            continue
        if end < len(low) and is_word_char(low[end]):
            continue
        found = low[start:end]
        if found in _ORDINAL_DAYS and (start == 0 or low[end:end + 3] == " là"):
            continue
        result = text[start:end] if same else found
        if _marked_due(low, start, found):
            return result
        if not first:
            first = result
    return first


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


def locate_owner(sentence: str, participants: list[str]) -> tuple[str, str, bool]:
    """(người phụ trách, loại, chắc chắn).

    loại: "participant" (có trong danh sách người tham gia), "org" (bộ phận/nhóm), "name" (tên riêng), "" (không có).
    chắc chắn: tên đứng ngay trước động từ giao việc ("An sẽ...", "em Minh thì cần...")."""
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
        if match_at(low, i, _OWNER_VERBS) > 0:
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
def _negated(words: list[str], pos: int, reach: int) -> bool:
    for k in range(pos - 1, pos - 1 - reach, -1):
        if k >= 0 and words[k].split(" ")[0] in NEGATIONS:
            return True
    return False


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
    for i in range(max(0, n - 3), n):
        size = match_at(words, i, _QUESTION_ENDS)
        if size > 0 and i + size == n:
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
        # "không cần gửi", "đã hoàn thành", "chưa có ai phụ trách": bị phủ định hoặc đã xong thì không phải việc cần làm
        if not _negated(words, i, 1) and not _preceded(words, i, 1, DONE_MARKERS) and not _nobody(words, i):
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
        if s.question or s.greeting or s.ntok < 4:
            continue
        strong, weak = _action_strength(s.words)
        if strong == 0 and weak == 0:
            continue
        owner, kind, sure = locate_owner(s.text, participants)
        if strong > 0 or weak >= 2 or sure:
            s.action = True
            s.owner = owner
            s.due = find_due(s.text)
            if kind == "name":
                for word in ws_words(owner):
                    bare = strip_punct(word).lower()
                    if bare and bare not in HONORIFICS:
                        names.add(bare)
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
    if start == 0 and n > 0:
        j = match_at(low, 0, _SUBJECTS)
        if j < n:
            modal = match_at(low, j, _MODALS)
            if modal > 0:
                start = j + modal
    end = n
    if due:
        parts = [p for p in [strip_punct(w).lower() for w in ws_words(due)] if p]
        size = len(parts)
        if size > 0 and end - size > start:
            ok = True
            for k in range(size):
                if low[end - size + k] != parts[k]:
                    ok = False
                    break
            if ok:
                end -= size
                if end - 1 > start and low[end - 1] in DUE_PREPOSITIONS:
                    end -= 1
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


def _firm_action(sentence: Sentence, item: dict) -> bool:
    """Bài giảng, bài nói chuyện đầy câu có "phải", "cần", "hoàn thành" mà chẳng giao việc cho ai. Lên sơ đồ khi có hạn, có người
    nhận, hoặc có ít nhất hai dấu hiệu giao việc."""
    if item["due"]:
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
def extract_decisions(sentences: list[Sentence], limit: int = MAX_DECISIONS) -> list[tuple[Sentence, str]]:
    found = [(s, truncate(clean_sentence(s.text), ITEM_CHARS)) for s in sentences if s.decision]
    return _dedupe(found, key=lambda pair: pair[1])[:limit]


def extract_action_items(sentences: list[Sentence], limit: int = 8) -> list[tuple[Sentence, dict]]:
    items: list[tuple[Sentence, dict]] = []
    for s in sentences:
        if not s.action:
            continue
        items.append((s, {"task": make_task(s.text, s.owner, s.due), "owner": s.owner, "due": s.due}))
    # việc đã rõ người và hạn xếp trước
    items.sort(key=lambda pair: -((1 if pair[1]["owner"] else 0) + (1 if pair[1]["due"] else 0)))
    return _dedupe(items, key=lambda pair: pair[1]["task"] + " | " + pair[1]["owner"])[:limit]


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
    decisions = extract_decisions(sentences)
    actions = extract_action_items(sentences, 12 if len(sentences) >= 60 else 8)
    mindmap = build_mindmap(title, labels, sentences, keywords, stats, [s for s, _ in decisions], actions, style, lang, names)
    return {
        "summary": summary,
        "decisions": [text for _, text in decisions],
        "action_items": [item for _, item in actions],
        "keywords": keywords,
        "mindmap": mindmap,
        "engine": "heuristic",
    }
