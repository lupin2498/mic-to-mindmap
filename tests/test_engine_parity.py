"""Bản JavaScript (app/static/engine.js, chạy trên điện thoại/trình duyệt) và bản Python (máy chủ) của bộ máy tóm tắt
không cần AI phải cho kết quả giống hệt nhau. Mỗi ca được chạy ở cả hai phía rồi so nguyên kết quả."""
import json
import random
import shutil
import subprocess
import unicodedata
from pathlib import Path

import pytest
from samples import SAMPLES
from spoken import LECTURE, MEETING
import test_spoken_meeting
from test_fuzz import PIECES

from app.engine_data import DATA, load_engine_data
from app.heuristic import (
    _work_spans,
    analyze_heuristic,
    classify,
    clean_sentence,
    find_due,
    find_owner,
    make_task,
    natural_cut,
    tidy_spoken,
    title_for,
)
from app.mindmap import USER_MAX_CHILDREN, USER_MAX_DEPTH, meeting_markdown, normalize_mindmap
from app.outline import announced_name, outline, topic_cues
from app.textutil import (
    analyze_sentences,
    digits_for_words,
    extract_keywords,
    join_utterances,
    keyphrase_stats,
    nfc,
    resolve_language,
    segment,
    split_sentences,
    split_sentences_with_gaps,
    tokenize,
    truncate,
)

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "tests" / "js" / "engine_cli.js"
SEED = 20261114

FILLERS = ["à", "ờ", "ừm", "à thì", "dạ", "ok", "rồi", "thì", "là", "nhé", "ạ", "nhé mọi người", "um", "well"]
EXTRA = ["🙂", "👨‍👩‍👧", "…", "?!", " – ", "(", ")", "\"", "“", "”", "’", "TP. HCM", "v.v.", "12,5%", "3.000.000 đồng", "17h30",
         "ngày 5/12/2026", "Q4", "KPI", "A/B", "e-mail", "𝒜𝒷", "ǅ", "İstanbul", "ΑΣ", "ß", "²", "½", "Ⅷ", " ", " ",
         "\x1c", "﻿", "​", "\t", "\n", "\r\n"]


def _sentences() -> list[str]:
    out = []
    for sample in SAMPLES.values():
        out.extend(split_sentences(sample["text"]))
    return out


def _mutate(rng: random.Random, sentence: str) -> str:
    kind = rng.randrange(9)
    if kind == 0:
        return sentence.lower()
    if kind == 1:
        return "".join(ch for ch in sentence if ch not in ".,!?")
    if kind == 2:
        return unicodedata.normalize("NFD", sentence)
    if kind == 3:
        return rng.choice(FILLERS) + " " + sentence
    if kind == 4:
        words = sentence.split(" ")
        words.insert(rng.randrange(len(words) + 1), rng.choice(EXTRA + PIECES))
        return " ".join(words)
    if kind == 5:
        return sentence.rstrip(".") + " " + rng.choice(FILLERS) + "."
    if kind == 6:
        return sentence.upper()
    if kind == 7:
        words = sentence.split(" ")
        i = rng.randrange(len(words))
        return " ".join(words[:i] + [words[i]] + words[i:])   # nói vấp: lặp một từ
    return sentence


def _random_text(rng: random.Random, pool: list[str]) -> str:
    parts = []
    for _ in range(rng.randint(0, 40)):
        if rng.random() < 0.8:
            parts.append(_mutate(rng, rng.choice(pool)))
        else:
            parts.append("".join(rng.choice(PIECES + EXTRA) + rng.choice(["", " "]) for _ in range(rng.randint(1, 8))))
    return rng.choice([" ", " ", "\n", ". ", " "]).join(parts)


NUMBER_WORDS = ["không", "một", "mốt", "hai", "ba", "bốn", "tư", "năm", "lăm", "nhăm", "sáu", "bảy", "tám", "chín", "mười", "mươi", "trăm",
                "linh", "lẻ", "nghìn", "ngàn", "triệu", "tỷ", "phẩy", "chấm", "phần trăm", "quý", "tháng", "tăng", "người", "nay", "thứ"]
LEADS = ["topic_shifts", "topic_openers", "topic_continuers", "topic_namers", "topic_questions", "topic_ask_leads", "topic_what_about",
         "topic_opening", "topic_closing", "topic_bare_first", "topic_bare_next", "tidy_drop", "tidy_lead", "theme_lead", "leaf_anaphora",
         "leaf_chatter", "lead_fillers", "decision_cues", "action_strong", "vi_pairs"]
ENDS = ["topic_tail_cues", "topic_tail_fill", "topic_question_ends", "topic_ask_ends", "topic_what_ends", "trail_particles", "vi_pairs"]


def _lead(rng: random.Random) -> str:
    """Một lời dẫn hay gặp trong lời nói: "tiếp theo là", "ưu điểm thứ hai", "phần ba"."""
    kind = rng.random()
    if kind < 0.2:
        return rng.choice(DATA["topic_items"]) + " " + rng.choice(DATA["topic_ordinals"]) + rng.choice([" là", "", " đó là", " của"])
    if kind < 0.35:
        return rng.choice(DATA["topic_numbered"]) + " " + rng.choice(DATA["topic_numbers"]) + rng.choice([" là", "", " về"])
    return rng.choice(DATA[rng.choice(LEADS)])


def _spoken_sentence(rng: random.Random, pool: list[str]) -> str:
    text = rng.choice(pool)
    if rng.random() < 0.4:
        text = _mutate(rng, text)
    if rng.random() < 0.35:
        text = _lead(rng) + " " + text[:1].lower() + text[1:]
    if rng.random() < 0.15:
        text = text.rstrip(".") + " " + rng.choice(DATA[rng.choice(ENDS)]) + rng.choice([".", "", "?"])
    if rng.random() < 0.15:      # ngập ngừng: máy chấm câu vào giữa câu, có khi giữa một từ
        words = text.split(" ")
        at = rng.randrange(1, len(words) + 1)
        text = " ".join(words[:at]) + ". " + " ".join(words[at:]).capitalize()
    if rng.random() < 0.1:
        text = " ".join(rng.choice(NUMBER_WORDS) for _ in range(rng.randint(2, 7))) + " " + text
    return text


def _talk(rng: random.Random) -> str:
    """Bài nói nhiều ý: mỗi ý dùng câu của một mẫu, giữa các câu là dấu cách, xuống dòng hoặc dòng trống (quãng dừng)."""
    samples = [split_sentences(sample["text"]) for sample in SAMPLES.values()]
    dots = rng.random() < 0.7
    out = ""
    for _ in range(rng.randint(1, 7)):
        pool = rng.choice(samples)
        for _ in range(rng.randint(2, 14)):
            text = _spoken_sentence(rng, pool)
            if not dots:
                text = text.replace(",", "")
            out += text + rng.choice([" ", " ", ". ", "\n", "\n\n", " \n", "\r\n\r\n"])
        out += rng.choice(["", "\n", "\n\n"])
    return out


def _spoken_cases(rng: random.Random, pool: list[str]) -> list[dict]:
    cases: list[dict] = []
    for _ in range(160):
        text = _talk(rng)
        case = {"fn": "analyze", "text": text, "title": rng.choice(["", "", "Họp tuần", "Kế hoạch ra mắt sản phẩm mới", rng.choice(pool)[:50]]),
                "participants": rng.choice([[], [], ["An", "Hà"]]), "language": rng.choice(["vi", "vi", "en", "auto"])}
        if rng.random() < 0.3:
            case["style"] = {"branches": rng.choice([1, 2, 3, 5.5, 9])}
        cases.append(case)
        cases.append({"fn": "gaps", "text": text})
        cases.append({"fn": "cues", "text": text})
        low = rng.randint(1, 4)
        cases.append({"fn": "outline", "text": text, "title": rng.choice(["", "Doanh thu", "Kế hoạch ra mắt sản phẩm mới"]),
                      "language": rng.choice(["vi", "en"]), "at_least": low, "at_most": rng.randint(low, 9)})
    for _ in range(400):
        sentence = _spoken_sentence(rng, pool)
        for fn in ("name", "tidy", "gaps"):
            cases.append({"fn": fn, "text": sentence})
        cases.append({"fn": "cut", "text": sentence, "limit": rng.choice([10, 40, 64, 72])})
        words = [rng.choice(NUMBER_WORDS) + rng.choice(["", "", "", ",", "."]) for _ in range(rng.randint(1, 10))]
        cases.append({"fn": "digits", "text": " ".join(words)})
    for _ in range(300):         # lời hỏi để vào ý, có và không có phủ định ở gần
        words = [rng.choice(DATA[rng.choice(["topic_ask_leads", "topic_continuers", "topic_openers", "lead_fillers"])])]
        for _ in range(rng.randint(1, 8)):
            words.append(rng.choice([rng.choice(DATA["topic_ask_denials"]), rng.choice(DATA["topic_ask_ends"]), rng.choice(DATA["topic_items"]), "có", "phải", "mua nhà"]))
        cases.append({"fn": "cues", "text": " ".join(words) + rng.choice(["", ".", "?"])})
    for _ in range(200):
        items = []
        for _ in range(rng.randint(0, 40)):
            text = _spoken_sentence(rng, pool)
            if rng.random() < 0.3:
                text = " ".join(text.split(" ")[:rng.randint(0, 3)]) + rng.choice(["", "."])
            if rng.random() < 0.1:
                text = rng.choice(DATA["backchannel"])
            items.append([text, rng.choice([0, 0, round(rng.random() * 2, 2), round(rng.random() * 0.5, 3)])])
        cases.append({"fn": "join", "items": items, "glue": rng.random() < 0.8})
    return cases


# Câu viết riêng cho các quy tắc hiếm khi gặp trong ca ngẫu nhiên
AIMED = {
    "digits": ["số không chín không chín một hai ba bốn năm sáu", "gọi vào số một chín không không một một bốn năm", "gọi một một bốn", "năm hai không hai sáu ba bộ phận",
               "năm hai không hai sáu", "một nghìn không trăm linh năm", "hai trăm lẻ bốn người", "không phẩy không năm", "ba triệu hai trăm nghìn đồng",
               "mười lăm phẩy hai mươi lăm phần trăm", "một tỷ không trăm lẻ ba triệu", "hai mươi mốt nghìn rưỡi", "quý bốn năm hai nghìn không trăm hai mươi sáu",
               "tăng ba mươi phần trăm so với tháng mười một", "mười mười hai", "một trăm mười", "năm trăm năm mươi lăm", "chín chấm năm điểm"],
    "name": ["Ý một chút nữa mình nói sau.", "Bài năm ngoái thì khác.", "Phần năm 2026 còn dang dở.", "Vậy còn chi phí vận chuyển thì sao ạ?",
             "Còn tiền thuê nhà tháng tới thì thế nào nhỉ?", "Thế còn nhược điểm của máy cũ là gì?", "What about the delivery cost, how about that?",
             "Tiếp theo là về quý hai năm hai không hai sáu thì doanh thu giảm.", "Phần thứ hai là doanh thu quý ba.", "Vấn đề thứ hai mình muốn nói tới là nhân sự.",
             "Điểm thứ ba là không thực hiện được kế hoạch quý một.", "Tiếp theo là cái phần đọc.", "Về quản trị công ty thì mình xin nói ngắn gọn.",
             "Mình quay về nhà lúc tám giờ.", "Thế nào là khách hàng thân thiết ạ?", "Vậy thì tại sao khách không quay lại quán, mình cũng chưa rõ."],
}
AGENDAS = ["Hôm nay mình nói ba phần: phần một là chi phí, phần hai là nhân sự, phần ba là địa điểm.",
           "Bài gồm có phần thứ nhất đọc hiểu phần thứ hai trả lời câu hỏi và phần thứ ba là viết lại câu.",
           "Today we have part one budget, part two hiring and part three marketing."]


def _cohesive_talk(rng: random.Random, topics: int, low: int, high: int, opening: bool = False) -> str:
    """Bài nói dài mà mỗi ý có vốn từ riêng, nói lặp đi lặp lại: chia ý, đặt tên nhánh, chọn ý con đều có việc để làm."""
    syllables = [word for word in DATA["vi_lexicon"] if word.count(" ") == 1]
    shared = rng.sample(syllables, 4)
    lines = []
    for k in range(topics):
        own = rng.sample(syllables, rng.randint(4, 7)) + rng.sample(syllables, 3)[:rng.randint(0, 3)]
        for i in range(rng.randint(low, high)):
            words = [rng.choice(own if rng.random() < 0.8 else shared) for _ in range(rng.randint(2, 6))]
            words.insert(rng.randrange(len(words) + 1), rng.choice(["là", "thì", "của", "rất", "có", "và", "cũng", "không", "được", "mà"]))
            text = " ".join(words)
            if i == 0 and k > 0:
                text = _lead(rng) + " " + text
            if i < 2 and rng.random() < 0.5:
                text = rng.choice(["về ", "tiếp theo là về ", "phần này là ", "vấn đề thứ hai là ", "mình nói về ", "ưu điểm thứ nhất là "]) + words[0] + " thì " + text
            if opening and k == 0 and i == 0:
                text = rng.choice(DATA["topic_opening"]) + " " + text
            elif rng.random() < 0.06:
                text = rng.choice(AGENDAS)
            if rng.random() < 0.08:          # lời dẫn của câu sau rớt lại ở cuối câu này
                text += " " + rng.choice(DATA["topic_tail_cues"]) + "".join(" " + rng.choice(DATA["topic_tail_fill"]) for _ in range(rng.randint(0, 5)))
            if rng.random() < 0.05:          # chấm câu nhầm vào giữa một từ
                parts = text.split(" ")
                at = rng.randrange(1, len(parts))
                text = " ".join(parts[:at]) + ". " + " ".join(parts[at:])
            lines.append(text[:1].upper() + text[1:] + ".")
            lines.append(rng.choice([" ", " ", " ", "\n"]))
        lines[-1] = rng.choice([" ", "\n", "\n\n", "\n\n"])
    return "".join(lines)


def _aimed_cases(rng: random.Random) -> list[dict]:
    cases = [{"fn": fn, "text": text} for fn, texts in AIMED.items() for text in texts]
    texts = [_cohesive_talk(rng, rng.randint(2, 7), 3, 12) for _ in range(60)]
    texts += [_cohesive_talk(rng, 5, 20, 26, opening=True) for _ in range(12)]
    texts.append(_cohesive_talk(rng, 3, 170, 180))       # quá 240 câu một ý: không chia được thành 1, 2 ý
    for text in texts:
        cases.append({"fn": "gaps", "text": text})
        cases.append({"fn": "analyze", "text": text, "title": rng.choice(["", "Họp tuần"]), "participants": [], "language": "vi"})
        cases.append({"fn": "outline", "text": text, "title": "", "language": "vi", "at_least": rng.choice([1, 2, 4]), "at_most": rng.choice([4, 7, 9])})
    cases.append({"fn": "outline", "text": texts[-1], "title": "", "language": "vi", "at_least": 1, "at_most": 2})
    return cases


def _handed_out(rng: random.Random, count: int = 800) -> list[str]:
    """Câu giao việc ghép ngẫu nhiên từ các danh sách từ của chính bộ máy: lời nhờ, tên, chức danh, động từ, hạn, lời đệm."""
    dues = ["trước thứ sáu", "thứ hai", "hôm nay", "trong ngày mai", "ngày hai mươi", "hai giờ chiều mai", "hạn là thứ năm", "tuần sau", "sáng nay"]
    things = ["bài viết mới", "báo cáo quý ba", "phần in ấn", "danh sách học sinh", "trung tâm kiểm định", "lớp thứ hai", "việc đó", "số liệu tuần trước"]

    def pick(key: str) -> str:
        return rng.choice(DATA[key])

    def person() -> str:
        honor = rng.choice(["", "", "anh ", "chị ", "dì ", "bác sĩ "])
        return rng.choice([pick("assign_roles"), pick("assign_everyone"), pick("org_units") + " kế toán", "anh " + pick("honor_names"), "chị khiêm",
                           honor + pick("given_names"), honor + pick("given_names"), honor + pick("given_names"), pick("given_names") + " ơi em"])

    def clause() -> str:
        words = [pick("assign_leads") if rng.random() < .2 else "", rng.choice(dues) if rng.random() < .15 else "",
                 rng.choice([rng.choice(things), pick("topic_blank"), pick("topic_heads") + " " + rng.choice(things)]) if rng.random() < .35 else "",
                 rng.choice(["thì", "để", pick("assign_request")]) if rng.random() < .4 else "", person(),
                 pick("assign_fillers") if rng.random() < .3 else "", pick("assign_motion") if rng.random() < .15 else "",
                 pick("assign_handover") if rng.random() < .15 else "", pick("assign_verbs") if rng.random() < .85 else "",
                 rng.choice(["là", "lại là", "mà", "rồi"]) if rng.random() < .08 else "", rng.choice(things),
                 pick("assign_favor") + " chị" if rng.random() < .2 else "", rng.choice(dues) if rng.random() < .5 else "",
                 pick("assign_endings") if rng.random() < .3 else "", pick("assign_past") if rng.random() < .05 else ""]
        return " ".join(word for word in words if word)

    spoken = dues + ["sáng mốt", "trong bữa nay", "ba bữa nay", "trước rằm", "hai mươi tám này", "chiều mồng chín", "mai", "hôm thứ hai", "từ lúc chín giờ tối",
                     "chủ nhật nào", "ba ngày nữa", "trước hai mươi lăm"]
    asks = ["nhé", "nha chị", "giúp em với", "giùm tui", "cho tôi nhé", "đi", "được không em", "rồi nhé", "rồi anh", ""]

    def aside() -> str:
        """Những kiểu câu khó hơn: gọi tên ở cuối, tự nhận việc, chốt mà không nói "chốt", tự sửa hạn, kể chuyện cũ, nêu lý do, hỏi mà là nhờ..."""
        verb, thing, due = pick("assign_verbs"), rng.choice(things), rng.choice(spoken)
        topic = pick("topic_heads") + " " + rng.choice(things)
        soft = rng.choice(asks + [pick("assign_soft")])
        return " ".join(rng.choice([
            f"{verb} {thing} {soft} {person()} {rng.choice(['', 'ơi', 'nhé', due])}",
            f"{rng.choice(['', topic, pick('assign_open')])} {rng.choice(['để', 'thì', '', 'cứ để'])} {pick('assign_first')} {rng.choice([pick('assign_fillers'), 'sẽ', ''])} "
            f"{rng.choice([pick('assign_take'), verb, pick('assign_self_talk'), pick('assign_tell'), pick('assign_propose')])} {thing} {rng.choice(['', due, 'cho', 'luôn'])}",
            f"{pick('settle_open')} {rng.choice(['', 'từ ' + due, due])} {rng.choice(['', pick('settle_subjects'), 'quán mình', 'trang nhất'])} "
            f"{rng.choice([pick('settle_verbs'), 'đi xe', 'không', 'dành cho'])} {thing} {rng.choice(['', 'nữa', 'luôn nha', 'nhé', 'thôi', pick('settle_later')])}",
            f"{thing} {pick('settle_marks')} {thing} {due}",
            f"{person()} {verb} {thing} {due} {pick('due_fix')} {rng.choice(spoken)} {soft}",
            f"{rng.choice(['hồi ' + pick('past_hoi'), pick('assign_past'), 'phản hồi em', pick('assign_habit')])} {person()} {verb} {thing} {rng.choice(['', 'rồi bác ấy thôi', 'có gì đâu', due, 'nhé'])}",
            f"{person()} {pick('assign_and')} {person()} {verb} {thing} {soft}",
            f"{person()} {verb} {thing} {rng.choice(['', pick('embedded_questions')])} {rng.choice([pick('question_ends'), pick('favor_questions')])} {rng.choice(['', 'ạ', 'mọi người'])}",
            f"{person()} {pick('assign_traits')} {thing} {rng.choice(['thì', 'nhờ', ''])} {rng.choice(['anh', 'chị', 'em', ''])} {verb} {thing} {soft}",
            f"{rng.choice(['', 'mình', 'em nghĩ', 'em thấy'])} {rng.choice(['phải', 'cần phải', 'nên', 'chứ không phải', 'khỏi'])} {rng.choice([verb, 'chờ', 'tám chục', '12', 'tôi'])} {thing}",
            f"{person()} {verb} {thing} {pick('assign_soft')} {rng.choice(['khách về là phải mát rồi', 'thứ hai là xe chạy', 'để còn đăng kiểm'])}",
            f"{topic} {rng.choice(['là phần của', 'do', 'nói với', 'nhắn', 'xin giao'])} {person()} {rng.choice(['', pick('assign_handover'), verb + ' ' + thing])} {soft}",
            f"{pick('bare_names')} {verb} {thing} {soft}",
            f"{thing} {rng.choice(['', 'nếu', 'đợi'])} {pick('agreers')} {rng.choice(['', 'đều', 'cũng'])} {pick('agree_verbs')} {rng.choice(['rồi', 'hết', 'hết nổi', 'rồi mà', ''])} "
            f"{pick('agreed_tail')}",
            f"{person()} {verb} {thing} {due} nghe {rng.choice(['', 'con', 'bây', 'nói', 'hông', pick('given_names')])}",
            f"mai {rng.choice([pick('given_names'), pick('mai_names')])} {verb} {thing} {rng.choice(['', 'giùm chị', 'nghe'])}",
            f"{rng.choice(['năm con đó', thing])} {rng.choice(['cứ', ''])} để {pick('assign_first')} {rng.choice(['nhờ', '', 'lên'])} {rng.choice([verb, due])} {thing}",
            f"{pick('settle_open')} {rng.choice(['từ nay', 'từ giờ', 'từ ' + due, 'từ nay đến tết'])} ai {verb} {thing} {pick('rule_cues')} {verb}",
            f"{pick('settle_open')} {rng.choice(['buổi trưa', due])} {pick('settle_subjects')} {rng.choice([pick('settle_verbs'), 'đi ăn', verb])} {thing} {rng.choice(['liền', 'luôn', ''])}",
            f"{thing} giao {person()} {pick('assign_soft')} {rng.choice(['kêu', 'nhờ', verb])} người ta {verb} {thing} {due}",
            f"{verb} {thing} {pick('assign_soft')} {person()} {pick('or_else')} {thing}",
            f"{pick('assign_first')} {pick('stutter_words')} {pick('stutter_words')} {verb} {verb} {thing} {soft}",
        ]).split())

    out = [clause() + (" " + clause() if rng.random() < .25 else "") for _ in range(count)] + [aside() for _ in range(count)]
    return out + [" ".join(line.split()[:rng.randrange(1, 9)]) for line in out[::8]]     # câu bị ngắt giữa chừng


def _spoken_lines() -> list[str]:
    """Mọi câu dùng trong tests/test_spoken_meeting.py (ở đó chỉ thử bản Python), cùng vài câu nhắm vào nhánh hiếm gặp."""
    lines = []
    for item in vars(test_spoken_meeting).values():
        for mark in getattr(item, "pytestmark", []):
            lines += [row if isinstance(row, str) else row[0] for row in mark.args[1]] if mark.name == "parametrize" else []
    return lines + ["đợt này chị mai anh gọi lại cho khách", "hà ơi cái báo giá em gửi lại cho khách", "cô hoa khéo tay cô trang trí sân khấu",
                    "anh chiến chịu khó hai tiếng đo nhiệt độ một lần", "bé nhi xin nghỉ từ mùng tám", "giao cho chi nhánh hà nội gửi báo cáo", "gửi cho chi",
                    "mời khách ăn cơm vào thứ sáux rồi xhôm nay", "bên điện lực báo thứ bảy này cúp điện", "em nhận em làm cái form đăng ký cho lớp",
                    "để chị kêu bên xử lý nước qua đo", "gửi sớm để em kiểm tra", "báo giá do chị kiên", "làm do phó giám đốc", "nhờ", "để tôi", "thôi", "vậy từ"]


def _cases() -> list[dict]:
    rng = random.Random(SEED)
    pool = _sentences()
    cases: list[dict] = _spoken_cases(rng, pool) + _aimed_cases(rng)
    names = ["An", "Bình", "Chi", "Tuấn", "Hà", "Phương", "Alice", "Bob", "Minh Quang", "chị Lan", " ", "A.B", "🙂"]
    for sample in SAMPLES.values():
        for language in (sample["language"], "auto"):
            cases.append({"fn": "analyze", "text": sample["text"], "title": sample["title"],
                          "participants": sample["participants"], "language": language})
        cases.append({"fn": "analyze", "text": sample["text"], "title": "", "participants": [], "language": "vi",
                      "style": {"summary_items": 5, "branches": 4}})
        cases.append({"fn": "title", "text": sample["text"], "language": sample["language"]})
        cases.append({"fn": "keywords", "text": sample["text"], "limit": 6, "language": sample["language"]})
    # văn bản rất dài: mọi mẫu nối lại rồi lặp, có và không có dấu câu
    long_text = " ".join(s["text"] for s in SAMPLES.values())
    for text in (MEETING, MEETING.replace("\n", " "), LECTURE, "\n".join(MEETING.split("\n")[2:])):
        for participants in ([], ["Nguyễn Bình", "Lan", "Tuấn"]):
            cases.append({"fn": "analyze", "text": text, "title": "", "participants": participants, "language": "vi"})
    for sentence in MEETING.split("\n"):
        cases.append({"fn": "owner", "text": sentence, "participants": []})
        cases.append({"fn": "due", "text": sentence})
    handed = _handed_out(random.Random(SEED + 5))
    for k, sentence in enumerate(handed):
        cases.append({"fn": "owner", "text": sentence, "participants": ["Lan", "Nguyễn Văn Bình", "Phòng kế toán"][:k % 4]})
        cases.append({"fn": "due", "text": sentence})
    for sentence in _spoken_lines():
        for participants in ([], ["Chi", "anh Tuấn", "Lan"]):
            cases.append({"fn": "owner", "text": sentence, "participants": participants})
            cases.append({"fn": "analyze", "text": "\n".join(["bình gửi biên bản họp cho mọi người trước thứ tư", sentence, "vân liên hệ bên vận chuyển nhé"]),
                          "title": "", "participants": participants, "language": "vi"})
        cases.append({"fn": "due", "text": sentence})
        cases.append({"fn": "task", "text": sentence, "owner": find_owner(sentence, []), "due": find_due(sentence)})
    for k in range(0, len(handed), 8):
        cases.append({"fn": "analyze", "text": "\n".join(handed[k:k + 8]), "title": "", "participants": [], "language": "vi"})
    # vài lượt nói dính vào một dòng, không dấu câu, như bộ nhận dạng hay cho ra
    mixed = random.Random(SEED + 6)
    turns = _spoken_lines() + handed[:200] + MEETING.replace(".", "").replace(",", "").lower().split("\n")
    for _ in range(260):
        lines = [" ".join(mixed.choice(turns) for _ in range(mixed.randint(1, 4))) for _ in range(mixed.randint(1, 5))]
        participants = mixed.choice([[], [], ["Chi", "anh Tuấn", "Lan"]])
        cases.append({"fn": "spans", "turns": lines, "participants": participants})
        cases.append({"fn": "analyze", "text": "\n".join(lines), "title": "", "participants": participants, "language": "vi"})
    cases.append({"fn": "analyze", "text": long_text * 3, "title": "Họp dài", "participants": ["Tuấn", "Hà"], "language": "vi"})
    cases.append({"fn": "analyze", "text": long_text.replace(".", "").replace(",", "").lower(), "title": "", "participants": [],
                  "language": "auto"})
    for _ in range(320):
        text = _random_text(rng, pool)
        title = rng.choice(["", "", "Họp tuần", _mutate(rng, rng.choice(pool))[:60]])
        participants = [rng.choice(names) for _ in range(rng.randint(0, 3))]
        style = rng.choice([None, None, {"summary_items": rng.choice([1, 4, 7.5, 50, 0, -1])}, {"branches": rng.choice([1, 3, 5.5, 9])}])
        case = {"fn": "analyze", "text": text, "title": title, "participants": participants,
                "language": rng.choice(["vi", "en", "auto", "", " VI "])}
        if style:
            case["style"] = style
        cases.append(case)
        cases.append({"fn": "sentences", "text": text})
        cases.append({"fn": "title", "text": text, "language": rng.choice(["vi", "en", "auto"])})
    for _ in range(500):
        sentence = _mutate(rng, _mutate(rng, rng.choice(pool)))
        cases.append({"fn": "clean", "text": sentence})
        cases.append({"fn": "due", "text": sentence})
        owner_case = {"fn": "owner", "text": sentence, "participants": [rng.choice(names) for _ in range(rng.randint(0, 2))]}
        cases.append(owner_case)
        cases.append({"fn": "task", "text": sentence, "owner": find_owner(sentence, owner_case["participants"]),
                      "due": find_due(sentence)})
        cases.append({"fn": "tokens", "text": sentence})
        cases.append({"fn": "segment", "text": sentence})
        cases.append({"fn": "truncate", "text": sentence, "limit": rng.choice([0, 1, 5, 10, 40, 70, 500])})
        cases.append({"fn": "language", "text": sentence, "language": rng.choice(["auto", "", "vi-VN", "EN", "fr", " vi\n"])})
    tree = {"title": "Gốc", "children": [{"title": "A", "children": [{"title": "a1"}, "a1", "a2", {"name": " x  y "}]}, "B", "b",
                                           {"label": "C", "items": ["c" * 200, {"text": "🙂" * 150}]}]}
    deep = {"title": "0"}
    node = deep
    for i in range(20):
        node["children"] = [{"title": str(i + 1)}, {"title": f"nhánh {i}"}]
        node = node["children"][0]
    for raw in (tree, deep, ["a", "b", "A"], {"title": "rộng", "children": [{"title": f"n{i}"} for i in range(150)]}, None, "chỉ một chuỗi"):
        cases.append({"fn": "mindmap", "tree": raw, "root": "Cuộc họp"})
        cases.append({"fn": "mindmap", "tree": raw, "root": "Gốc khác", "user": True})
    for sample in SAMPLES.values():
        analysis = analyze_heuristic(sample["text"], sample["title"], sample["participants"], sample["language"])
        for meeting in ({"title": sample["title"] or "Cuộc họp", "created_at": "2026-11-14T08:00:00+00:00",
                         "participants": sample["participants"], "analysis": analysis, "transcript": sample["text"]},
                        {"title": "Chưa xử lý", "created_at": "2026-11-14T08:00:00+00:00", "participants": [], "analysis": None,
                         "transcript": ""}):
            cases.append({"fn": "markdown", "meeting": meeting})
    return cases


def _python(case: dict):
    fn = case["fn"]
    if fn == "analyze":
        return analyze_heuristic(case["text"], case["title"], case["participants"], case["language"], case.get("style"))
    if fn == "title":
        return title_for(case["text"], case["language"])
    if fn == "keywords":
        return extract_keywords(case["text"], case["limit"], case["language"])
    if fn == "sentences":
        return split_sentences(case["text"])
    if fn == "gaps":
        return split_sentences_with_gaps(case["text"])
    if fn == "spans":
        return _work_spans(case["turns"], case["participants"])
    if fn == "join":
        return join_utterances(case["items"], case["glue"])
    if fn == "digits":
        return digits_for_words(case["text"])
    if fn == "name":
        return announced_name(case["text"])
    if fn == "cues":
        return topic_cues(analyze_sentences(nfc(case["text"])))
    if fn == "tidy":
        return tidy_spoken(case["text"])
    if fn == "cut":
        return natural_cut(case["text"], case["limit"])
    if fn == "outline":
        sentences = analyze_sentences(nfc(case["text"]))
        names = classify(sentences, [])
        topics = outline(sentences, keyphrase_stats(sentences), case["title"], case["language"], names, case["at_least"], case["at_most"])
        return [{"start": t.start, "end": t.end, "name": t.name, "kind": t.kind, "given": t.given} for t in topics]
    if fn == "tokens":
        return tokenize(case["text"])
    if fn == "segment":
        words, flags = segment(tokenize(case["text"]))
        return {"words": words, "flags": flags}
    if fn == "clean":
        return clean_sentence(case["text"])
    if fn == "due":
        return find_due(case["text"])
    if fn == "owner":
        return find_owner(case["text"], case["participants"])
    if fn == "task":
        return make_task(case["text"], case["owner"], case["due"])
    if fn == "truncate":
        return truncate(case["text"], case["limit"])
    if fn == "language":
        return resolve_language(case["language"], case["text"])
    if fn == "mindmap":
        if case.get("user"):
            return normalize_mindmap(case["tree"], root_title=case["root"], max_depth=USER_MAX_DEPTH, max_children=USER_MAX_CHILDREN)
        return normalize_mindmap(case["tree"], root_title=case["root"])
    if fn == "markdown":
        return meeting_markdown(case["meeting"])
    raise AssertionError(fn)


@pytest.fixture(scope="module")
def node():
    if shutil.which("node") is None:
        pytest.skip("không có node để chạy bản JavaScript của bộ máy")
    return "node"


def test_data_file_is_shared_and_strict_json():
    data = load_engine_data()
    assert data == DATA and data["version"] >= 1
    for key, value in data.items():
        if isinstance(value, list):
            assert value, key
            assert all(isinstance(item, str) and item == unicodedata.normalize("NFC", item) for item in value), key
            if key != "due_patterns":
                assert all(item == " ".join(item.lower().split()) for item in value), f"{key}: viết thường, một dấu cách"
                assert len(value) == len(set(value)), f"{key}: có mục trùng"
    # mẫu hạn chót phải chạy được ở cả hai máy biểu thức chính quy: không \b, không lookbehind, không \d
    for pattern in data["due_patterns"]:
        assert "\\" not in pattern and "(?<" not in pattern, pattern


def test_javascript_engine_matches_python(node):
    cases = _cases()
    assert len(cases) > 4000
    proc = subprocess.run([node, str(CLI)], input=json.dumps(cases), capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert proc.returncode == 0, proc.stderr[-2000:]
    results = json.loads(proc.stdout)
    assert len(results) == len(cases)
    mismatches = []
    for case, result in zip(cases, results):
        assert "ok" in result, (case, result.get("error"))
        expected = json.loads(json.dumps(_python(case)))   # qua JSON để bộ ba/tuple thành mảng như bên JavaScript
        if result["ok"] != expected:
            mismatches.append((case, expected, result["ok"]))
    if mismatches:
        case, expected, got = mismatches[0]
        detail = json.dumps({"case": case, "python": expected, "javascript": got}, ensure_ascii=False)[:3000]
        pytest.fail(f"{len(mismatches)}/{len(cases)} ca lệch giữa Python và JavaScript. Ca đầu tiên: {detail}")
