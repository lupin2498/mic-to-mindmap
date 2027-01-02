"""Bộ máy tóm tắt + sơ đồ tư duy không cần AI: kiểm trên văn bản giống thật (kể cả văn bản do nhận dạng giọng nói
tạo ra: chữ thường, không dấu câu, lẫn từ đệm)."""
import re

import pytest

from samples import SAMPLES

from app.heuristic import analyze_heuristic, find_due, find_owner, make_task, tidy_spoken, title_for
from app.mindmap import MAX_CHILDREN, count_nodes, flatten_titles, meeting_markdown
from app.outline import outline, topic_cues
from app.textutil import analyze_sentences, digits_for_words, join_utterances, keyphrase_stats, split_sentences


def _run(name: str, **overrides) -> dict:
    sample = dict(SAMPLES[name], **overrides)
    return analyze_heuristic(sample["text"], sample["title"], sample["participants"], sample["language"],
                             sample.get("style"))


def _branch(mindmap: dict, title: str) -> list[str]:
    for child in mindmap["children"]:
        if child["title"] == title:
            return [leaf["title"] for leaf in child["children"]]
    return []


def test_speech_transcript_gives_decisions_owners_and_deadlines():
    result = _run("vi_speech")
    assert result["engine"] == "heuristic"
    assert result["decisions"] == [
        "Chúng ta thống nhất chuyển 20% ngân sách quảng cáo sang tiktok từ tháng 11.",
        "Chúng ta quyết định chạy chương trình khuyến mãi xả tồn kho trong tháng 10.",
    ]
    items = {(i["owner"], i["task"], i["due"]) for i in result["action_items"]}
    # tên viết thường sau từ xưng hô (kiểu văn bản nhận dạng giọng nói) vẫn nhận ra, bộ phận cũng là người phụ trách
    assert ("anh Hùng", "Phụ trách tìm mặt bằng", "ngày 20 tháng 10") in items
    assert ("chị Lan", "Lên kế hoạch quảng cáo tiktok và gửi cho mọi người", "vào thứ sáu tuần này") in items
    assert ("em Minh", "Tổng hợp phản hồi khách hàng về sản phẩm mới", "cuối tháng") in items
    assert ("Phòng kế toán", "Gửi báo cáo tồn kho chi tiết", "trước thứ tư") in items
    # câu hỏi, câu đồng tình, câu nêu ý kiến không phải là việc cần làm hay quyết định
    assert len(result["action_items"]) == 4
    assert 4 <= len(result["summary"]) <= 8
    for line in result["summary"]:
        low = line.lower()
        assert not low.startswith(("alo", "ok ", "ừm", "à ")), line          # từ đệm đầu câu đã được bỏ
        assert "cảm ơn" not in low and "nghe rõ không" not in low, line       # không lấy câu chào hỏi
        assert line[0].isupper() and line.endswith("."), line
    assert {"doanh thu", "quảng cáo", "tồn kho"} <= set(result["keywords"])
    # tên người và từ đệm không được thành từ khóa
    assert not {"hùng", "lan", "minh", "alo", "ok"} & set(result["keywords"])


def test_mindmap_has_topic_branches_then_decisions_and_actions():
    mindmap = _run("vi_speech")["mindmap"]
    assert mindmap["title"] == "Tình hình doanh thu quý ba và kế hoạch quý bốn"    # lấy từ câu mở đầu
    branches = [child["title"] for child in mindmap["children"]]
    assert branches[-2:] == ["Quyết định", "Việc cần làm"]
    # tên nhánh theo lời người nói: "về chi phí thì...", "về kế hoạch quý bốn thì...", "còn một vấn đề nữa là tồn kho..."
    assert branches[:-2] == ["Doanh thu", "Chi phí", "Kế hoạch quý bốn", "Tồn kho"]
    assert 4 <= len(branches) <= MAX_CHILDREN
    assert _branch(mindmap, "Quyết định") == ["Chuyển 20% ngân sách quảng cáo sang tiktok từ tháng 11",
                                               "Chạy chương trình khuyến mãi xả tồn kho trong tháng 10"]
    assert "Phụ trách tìm mặt bằng (anh Hùng, ngày 20 tháng 10)" in _branch(mindmap, "Việc cần làm")
    # mỗi ý chỉ nằm ở một nhánh, mọi nhánh đều có lá
    titles = flatten_titles(mindmap)
    assert len(titles) == len(set(titles))
    assert all(child["children"] for child in mindmap["children"])
    assert count_nodes(mindmap) >= 15


def test_lecture_has_no_fake_decisions_and_keeps_the_subject():
    result = _run("vi_lecture")
    assert result["decisions"] == []
    assert result["mindmap"]["title"] == "Quang hợp ở thực vật"
    assert result["keywords"][0] == "quang hợp" and {"pha sáng", "pha tối", "lục lạp"} <= set(result["keywords"])
    assert [i["due"] for i in result["action_items"]] == ["vào thứ hai tuần sau"]
    assert "Quyết định" not in [c["title"] for c in result["mindmap"]["children"]]
    assert any(line.startswith("Quang hợp là quá trình") for line in result["summary"])


def test_talk_is_drawn_topic_by_topic_in_the_order_it_was_told():
    """Bài nói nhiều ý: nhánh theo đúng thứ tự người nói đi qua, mang tên người nói gọi, và chỉ chứa điều nói trong ý đó."""
    mindmap = _run("vi_talk")["mindmap"]
    assert mindmap["title"] == "Kinh nghiệm mở quán cà phê nhỏ cho người mới bắt đầu"
    assert [child["title"] for child in mindmap["children"]] == [
        "Mở đầu", "Chọn mặt bằng", "Chi phí đầu tư ban đầu", "Nhân viên pha chế", "Làm thế nào để khách hàng quay lại quán", "Sai lầm", "Việc cần làm"]
    assert "Giá thuê không nên vượt quá 15% doanh thu dự kiến" in _branch(mindmap, "Chọn mặt bằng")
    # các mục người nói đánh số đứng đủ và đúng thứ tự
    assert _branch(mindmap, "Sai lầm") == [
        "Sai lầm thứ nhất: mở quán vào mùa mưa nên khách rất ít",
        "Sai lầm thứ hai: làm thực đơn quá dài khiến nguyên liệu bị hỏng nhiều",
        "Sai lầm thứ ba: không ghi chép sổ sách nên cuối tháng không biết lời hay lỗ"]
    # "phải", "nên" trong bài nói không biến thành việc cần làm, trừ câu có giao việc thật
    assert _branch(mindmap, "Việc cần làm") == ["Phải nhờ thợ kiểm tra máy trước khi mua"]
    # mọi ý con đều được nói trong khoảng giữa lời vào ý của nhánh nó và của nhánh sau
    text = digits_for_words(SAMPLES["vi_talk"]["text"]).lower()
    order = [text.index(cue) for cue in ("xin chào", "đầu tiên là về", "tiếp theo là", "còn về nhân viên", "làm thế nào", "phần cuối cùng")] + [len(text)]
    for k, child in enumerate(mindmap["children"][:-1]):
        for leaf in child["children"]:
            words = leaf["title"].split(": ")[-1].lower()
            assert text.find(words, order[k], order[k + 1]) >= 0, (child["title"], leaf["title"])

    mindmap = _run("en_talk")["mindmap"]
    assert mindmap["title"] == "Growing tomatoes on a small balcony"
    assert [child["title"] for child in mindmap["children"]] == ["Growing tomatoes", "Watering", "Fertilizer", "Dealing with pests"]
    assert "Uneven watering makes the fruit crack and gives it black spots at the bottom" in _branch(mindmap, "Watering")


def test_long_pause_decides_where_the_next_topic_starts():
    """Không có lời dẫn nào; câu ở giữa không nghiêng về bên nào. Người nói nghỉ lâu ở đâu thì ý mới bắt đầu ở đó."""
    lines = ["Máy pha cà phê phải vệ sinh mỗi tối", "Máy pha cà phê cũ hay bị rò nước ở vòi hơi",
             "Vòi hơi của máy pha cà phê cần thay gioăng sáu tháng một lần", "Thợ sửa máy pha cà phê lấy tiền công khá cao",
             "Nước cứng làm máy pha cà phê đóng cặn rất nhanh", "Chuyện này mình cũng mất khá nhiều công sức mới hiểu ra",
             "Nhân viên thu ngân hay nhầm tiền thừa cho khách", "Nhân viên thu ngân cần tập trung vào giờ cao điểm",
             "Mỗi ca làm việc có hai nhân viên thu ngân", "Khách phàn nàn khi nhân viên thu ngân tính nhầm hóa đơn",
             "Hóa đơn in ra phải được nhân viên thu ngân kiểm tra lại"]

    def topics(long_pause_before: int) -> list[tuple[int, str]]:
        text = join_utterances([(line + ".", 2.5 if i == long_pause_before else 0.3) for i, line in enumerate(lines)])
        sentences = analyze_sentences(text)
        assert len(sentences) == len(lines)
        return [(t.start, t.name) for t in outline(sentences, keyphrase_stats(sentences), "", "vi", set(), 1, 6)]

    assert topics(5) == [(0, "Máy pha cà phê"), (5, "Nhân viên thu ngân")]
    assert topics(6) == [(0, "Máy pha cà phê"), (6, "Nhân viên thu ngân")]
    # nghỉ lâu để nghĩ giữa một ý thì không xé ý đó ra làm đôi
    assert topics(3) == [(0, "Máy pha cà phê"), (5, "Nhân viên thu ngân")]


def test_pauses_are_measured_against_the_speakers_own_rhythm():
    def joined(*gaps: float) -> str:
        """Bản ghi viết gọn: mỗi câu một số, "/" là xuống dòng, "|" là dòng trống."""
        text = join_utterances([(f"Câu số {i} dài vừa phải.", gap) for i, gap in enumerate(gaps)])
        return re.sub(r" ?Câu số (\d) dài vừa phải\.", r"\1", text).replace("\n\n", "|").replace("\n", "/")

    assert joined(0, 0.3, 0.3, 1.2, 0.3) == "012|34"
    # người nói chậm, câu nào cũng nghỉ hơn một giây: chỉ chỗ lâu hẳn mới là chỗ sang ý
    assert joined(0, 1.6, 1.8, 5.0, 1.7) == "012|34"
    assert joined(0, 1.5, 1.4, 1.6, 1.5, 1.4, 1.6, 1.5, 1.4, 1.5) == "0123456789"
    assert joined(0, 0.5, 0.5, 0.5, 0.8, 0.5, 0.5, 0.5, 0.5, 2.0) == "0123/45678|9"
    # không biết quãng nghỉ (bộ nhận dạng không cho): nối như văn bản thường
    assert joined(0, 0, 0) == "012"
    # hai mẩu bị rời ra vì kéo dài giọng thì nối vào câu sau; tiếng đáp "ok" thì để yên
    drawn = [("Đầu.", 0), ("Tiên.", 0.4), ("Thì chúng ta họp.", 0.3), ("Ok.", 0.2)]
    assert join_utterances(drawn) == "Đầu tiên thì chúng ta họp. Ok."
    assert join_utterances(drawn, glue=False) == "Đầu. Tiên. Thì chúng ta họp. Ok."


def test_short_note_becomes_a_flat_map_of_main_points():
    result = _run("vi_short")
    assert result["summary"] == ["Mai nhớ mua sữa cho con.", "Gọi điện cho mẹ hỏi thăm sức khỏe.",
                                 "Chuẩn bị tài liệu cho buổi thuyết trình thứ năm."]
    assert [c["title"] for c in result["mindmap"]["children"]] == ["Ý chính"]
    assert _branch(result["mindmap"], "Ý chính") == ["Mai nhớ mua sữa cho con", "Gọi điện cho mẹ hỏi thăm sức khỏe",
                                                      "Chuẩn bị tài liệu cho buổi thuyết trình thứ năm"]
    assert result["mindmap"]["title"]


def test_english_transcript():
    result = _run("en")
    assert result["decisions"] == ["We agreed to approve the marketing budget of 50,000 dollars.",
                                   "We decided to postpone the mobile app until Q1."]
    items = {(i["owner"], i["task"], i["due"]) for i in result["action_items"]}
    assert ("Alice", "Redesign the onboarding flow", "by Friday") in items
    assert ("Marketing team", "Prepare the campaign", "next week") in items
    assert ("Bob", "Follow up with the payment vendor about the API limits", "") in items
    # câu hỏi còn bỏ ngỏ không phải việc cần làm
    assert not any("free tier" in i["task"] for i in result["action_items"])
    branches = [c["title"] for c in result["mindmap"]["children"]]
    assert branches[-2:] == ["Decisions", "Action items"]
    assert title_for(SAMPLES["en"]["text"], "en") == "Launch plan for the new product"


def test_negated_pending_and_finished_statements_are_not_decisions_or_tasks():
    def run(text):
        return analyze_heuristic(text, "", [], "vi")

    result = run("Chúng ta chưa thống nhất được ngân sách cho dự án. Mọi người không đồng ý tăng giá bán. "
                 "Chúng ta thống nhất lùi ngày ra mắt sang tháng một.")
    assert result["decisions"] == ["Chúng ta thống nhất lùi ngày ra mắt sang tháng một."]
    # việc đã làm xong và câu hỏi không phải việc cần làm
    result = run("An đã gửi báo cáo doanh thu hôm qua. Bình sẽ gửi báo cáo chi phí trước thứ sáu. "
                 "Ai sẽ phụ trách phần kiểm thử?")
    assert result["action_items"] == [{"task": "Gửi báo cáo chi phí", "owner": "Bình", "due": "trước thứ sáu"}]
    # "đồng ý với ai đó" chỉ là tán thành, chưa phải quyết định
    result = run("Em đồng ý với chị Lan. Mọi người đồng ý tổ chức demo tại văn phòng.")
    assert result["decisions"] == ["Mọi người đồng ý tổ chức demo tại văn phòng."]
    # "chưa có ai phụ trách" là nêu vấn đề, không phải giao việc
    result = run("Hiện tại chưa có ai phụ trách kiểm thử tự động. Tuấn cần rà soát lại phần lưu trữ dữ liệu.")
    assert result["action_items"] == [{"task": "Rà soát lại phần lưu trữ dữ liệu", "owner": "Tuấn", "due": ""}]
    # từ gợi ý nằm trong một từ ghép khác nghĩa thì không tính: "giao dịch" không phải "giao (việc)"
    assert run("Phí giao dịch qua ví điện tử khoảng 2%. Giao diện mới được khách hàng khen.")["action_items"] == []


def test_delegated_owner_comes_after_the_cue():
    """"Giao cho <ai>": người nhận việc đứng sau từ gợi ý chứ không đứng đầu câu."""
    cases = [
        ("Việc liên hệ nhà cung cấp giao cho Bình trước thứ tư.", [], "Bình", "Liên hệ nhà cung cấp"),
        ("Giao cho Bình liên hệ nhà cung cấp trước thứ tư.", [], "Bình", "Liên hệ nhà cung cấp"),
        ("Anh Hùng sẽ giao cho Bình liên hệ nhà cung cấp.", [], "Bình", "Liên hệ nhà cung cấp"),
        ("phần báo cáo tài chính thì sẽ được giao cho chị lan.", [], "chị Lan", "Phần báo cáo tài chính"),
        ("giao cho anh hùng tìm mặt bằng trước ngày 20 tháng 10.", [], "anh Hùng", "Tìm mặt bằng"),
        ("Phân công chị Lan lên kế hoạch quảng cáo tiktok.", [], "chị Lan", "Lên kế hoạch quảng cáo tiktok"),
        ("giao cho anh An chuẩn bị slide.", ["An"], "An", "Chuẩn bị slide"),
        ("giao cho chị kế toán tổng hợp chi phí.", [], "chị kế toán", "Tổng hợp chi phí"),   # gọi theo chức danh
        ("The vendor follow-up is assigned to Bob by Friday.", [], "Bob", "The vendor follow-up"),
        # không đủ chắc thì giữ nguyên câu, không đoán
        ("Việc này giao cho Bình.", [], "Bình", "Việc này giao cho Bình"),
        ("Việc này giao cho An và Bình cùng làm.", ["An", "Bình"], "An", "Việc này giao cho An và Bình cùng làm"),
        ("Giao cho Bình, Lan sẽ hỗ trợ phần số liệu.", [], "Bình", "Giao cho Bình, Lan sẽ hỗ trợ phần số liệu"),
    ]
    for sentence, participants, owner, task in cases:
        found = find_owner(sentence, participants)
        assert found == owner, sentence
        assert make_task(sentence, found, find_due(sentence)) == task, sentence
    # không phải tên người thì không điền bừa
    for sentence, participants in [("sếp giao cho em phụ trách mảng quảng cáo.", []),
                                   ("Giao cho chi nhánh Hà Nội xử lý đơn hàng tồn.", ["Chi"]),
                                   ("giao cho các bạn làm bài tập trang 45.", []),
                                   ("giao cho bạn nào rảnh thì làm báo cáo tuần.", []),
                                   ("Phí giao dịch qua ví điện tử khoảng 2%.", [])]:
        assert find_owner(sentence, participants) == "", sentence
    result = _run("vi_delegate")
    items = {(i["owner"], i["task"], i["due"]) for i in result["action_items"]}
    assert {("Bình", "Liên hệ nhà cung cấp kệ hàng", "trước thứ tư"), ("Dũng", "Kiểm kê hàng tồn", "ngày 20 tháng 12"),
            ("anh Hùng", "Tìm mặt bằng kho mới ở Thủ Đức", ""), ("Minh Quang", "Lập danh sách xe tải cần thuê", ""),
            ("chị Lan", "Phần báo cáo chi phí vận chuyển", ""), ("Bob", "The vendor follow-up", "by Friday")} <= items
    assert result["mindmap"]["title"] == "Chuyển kho hàng sang địa điểm mới"
    assert "giao" not in result["keywords"]      # từ gợi ý giao việc không phải chủ đề của buổi họp


def test_summary_size_follows_length_and_learned_style():
    short = _run("vi_clean")
    long = _run("vi_long_speech")
    assert 3 <= len(short["summary"]) < len(long["summary"]) <= 12
    # số ý người dùng hay giữ (học từ các lần họ sửa) quyết định cỡ tóm tắt, trong giới hạn 3-12
    assert len(_run("vi_long_speech", style={"summary_items": 4})["summary"]) == 4
    assert len(_run("vi_long_speech", style={"summary_items": 9.6})["summary"]) == 10
    assert len(_run("vi_long_speech", style={"summary_items": 500})["summary"]) == 12
    assert len(_run("vi_long_speech", style={"summary_items": 1})["summary"]) == 3
    for junk in ("x", True, None, float("nan"), -3, [4]):
        assert len(_run("vi_long_speech", style={"summary_items": junk})["summary"]) == len(long["summary"])
    # số nhánh sơ đồ cũng vậy: 3 nhánh chủ đề + Quyết định + Việc cần làm
    few = _run("vi_long_speech", style={"branches": 3})["mindmap"]["children"]
    assert len(few) < len(long["mindmap"]["children"])
    assert [c["title"] for c in few][-2:] == ["Quyết định", "Việc cần làm"]
    # tóm tắt giữ thứ tự xuất hiện trong buổi họp
    sentences = [s.lower() for s in split_sentences(SAMPLES["vi_long_speech"]["text"])]
    positions = [next(i for i, s in enumerate(sentences) if line.lower().rstrip(".") in s) for line in long["summary"]]
    assert positions == sorted(positions)


def test_long_meeting_is_bounded():
    text = " ".join(sample["text"] for sample in SAMPLES.values()) * 4
    result = analyze_heuristic(text, "Họp dài", ["Tuấn", "Hà"], "vi")
    assert len(result["summary"]) == 12 and len(result["decisions"]) <= 6 and len(result["action_items"]) <= 12
    assert len(result["keywords"]) <= 10
    assert len(result["mindmap"]["children"]) <= MAX_CHILDREN
    # nói lặp lại bốn lần cũng chỉ ghi một lần
    assert len(result["summary"]) == len({s.lower() for s in result["summary"]})
    tasks = [(i["task"], i["owner"]) for i in result["action_items"]]
    assert len(tasks) == len(set(tasks))


def test_title_for_untitled_recordings():
    assert title_for(SAMPLES["vi_clean"]["text"], "vi") == "Kế hoạch ra mắt sản phẩm mới"
    assert title_for(SAMPLES["vi_long_speech"]["text"], "vi") == "Dự án ứng dụng đặt lịch khám bệnh"
    assert title_for("Hôm nay chúng ta họp về việc chuyển kho hàng sang địa điểm mới.", "vi") == "Chuyển kho hàng sang địa điểm mới"
    assert title_for("Hello everyone. Today we will talk about the quarterly budget review.", "auto") == "Quarterly budget review"
    # không có câu mở đầu nêu chủ đề: ghép từ khóa
    assert title_for(SAMPLES["vi_short"]["text"], "vi") == "Sức khỏe, tài liệu"
    assert title_for("", "vi") == "" and title_for("   \n ", "auto") == ""
    assert len(title_for("họp về " + "kế hoạch phát triển sản phẩm " * 20, "vi")) <= 61


def test_keywords_and_titles_never_split_a_compound_word():
    """"cà phê" hầu như luôn đi liền: không có từ khóa "máy pha cà"; người nói không nêu chủ đề thì tên bài là cả cụm nổi bật nhất."""
    text = ("Máy pha cà phê phải vệ sinh mỗi tối. Máy pha cà phê cũ hay bị rò nước ở vòi hơi. Vòi hơi của máy pha cà phê cần thay gioăng "
            "sáu tháng một lần. Nước cứng làm máy pha cà phê đóng cặn rất nhanh.")
    result = analyze_heuristic(text, "", [], "vi")
    assert "pha cà phê" in result["keywords"] and not any(k.endswith(" cà") or k.startswith("phê ") for k in result["keywords"])
    assert result["mindmap"]["title"] == title_for(text) == "Máy pha cà phê"


def test_topic_that_shares_its_name_with_the_title_keeps_its_own_branch():
    """Tên một ý không phải chủ đề chung. Trước đây tên bài tự đặt lấy luôn tên của ý nổi bật nhất, ý đó mất tên nên bị nhập vào
    nhánh bên cạnh: chuyện máy pha cà phê nằm dưới nhánh "Nhân viên thu ngân"."""
    parts = {
        "Máy pha cà phê": "Máy pha cà phê phải vệ sinh mỗi tối. Máy pha cà phê cũ hay bị rò nước ở vòi hơi. Vòi hơi của máy pha cà phê cần "
                          "thay gioăng sáu tháng một lần. Nước cứng làm máy pha cà phê đóng cặn rất nhanh.",
        "Nhân viên thu ngân": "Nhân viên thu ngân hay nhầm tiền thừa cho khách. Mỗi ca làm việc có hai nhân viên thu ngân. Khách phàn nàn "
                              "khi nhân viên thu ngân tính nhầm hóa đơn. Hóa đơn in ra phải được nhân viên thu ngân kiểm tra lại.",
        "Thẻ tích điểm": "Thẻ tích điểm giúp khách quen quay lại thường xuyên. Khách quen mua mười ly thì thẻ tích điểm tặng một ly. Thẻ "
                         "tích điểm làm bằng giấy cứng cho rẻ. Khách quen quên mang thẻ tích điểm thì đọc số điện thoại.",
    }
    names = list(parts)
    for order in (names, names[1:] + names[:1], names[2:] + names[:2]):
        text = "\n\n".join(parts[name] for name in order)
        joined = ", ".join([order[0]] + [name[0].lower() + name[1:] for name in order[1:]])
        assert title_for(text) == joined, "không có chủ đề chung thì tên bài gồm tên các ý, theo thứ tự nói"
        for title in ("", joined, "Họp quán", *order):
            branches = [b for b in analyze_heuristic(text, title, [], "vi")["mindmap"]["children"] if b["title"] != "Việc cần làm"]
            assert [b["title"] for b in branches] == order, (title, [b["title"] for b in branches])
            for branch in branches:
                key = branch["title"].lower().split(" ")[-1]
                assert any(key in leaf["title"].lower() for leaf in branch["children"]), branch


def test_only_real_questions_open_a_topic():
    """Người nói hay tự hỏi để vào ý mới; câu phủ định có chữ "gì" và câu mở bằng "thế nên" thì vẫn đang nói tiếp ý cũ."""
    def asks(text):
        return "ask" in topic_cues(analyze_sentences(text))[0]
    for text in ["Vậy thì nhược điểm của nước hoa chiết là gì", "Thế thì có nên mua nước hoa chiết hay không", "Vậy nghề này có gì hay",
                 "Vậy thì nếu không có nhiều vốn thì mình phải làm những gì", "Tại sao khách không quay lại quán"]:
        assert asks(text), text
    for text in ["Thế nên là chị nghĩ không có lý do gì các bạn không làm được", "Vậy thì không có vấn đề gì phải lo", "Thế thì chẳng có gì khó cả",
                 "Thế nên các bạn đâu có gì cần phải hối hận", "Vậy nên kết quả ra sao thì mình cũng vui"]:
        assert not asks(text), text


def test_meeting_markdown_export():
    sample = SAMPLES["vi_clean"]
    analysis = _run("vi_clean")
    meeting = {"title": "Họp kế hoạch", "created_at": "2026-11-14T08:00:00+00:00", "participants": sample["participants"],
               "analysis": analysis, "transcript": sample["text"]}
    markdown = meeting_markdown(meeting)
    assert markdown.startswith("# Họp kế hoạch\n")
    order = [markdown.index(h) for h in ("## Ý chính", "## Quyết định", "## Việc cần làm", "## Từ khóa", "## Sơ đồ tư duy",
                                         "## Văn bản")]
    assert order == sorted(order)
    assert "- [ ] Phụ trách liên hệ khách hàng lớn (An, trước thứ sáu)" in markdown
    assert "- [ ] Chuẩn bị chiến dịch quảng cáo cho sản phẩm mới (Bộ phận marketing)" in markdown
    assert "## Từ khóa\nkhách hàng, kế hoạch ra mắt, sản phẩm mới" in markdown
    assert "## Sơ đồ tư duy\n\n# Họp kế hoạch\n- Kế hoạch ra mắt\n  - " in markdown
    assert "- Người tham gia: An, Bình, Chi" in markdown
    assert markdown.endswith(sample["text"] + "\n")
    # chưa xử lý: vẫn xuất được, không có mục rỗng
    bare = meeting_markdown({"title": "Chưa xử lý", "created_at": "", "participants": [], "analysis": None, "transcript": ""})
    assert bare == "# Chưa xử lý\n\n- Thời gian: \n"


def test_run_on_speech_keeps_deadlines_whole_and_prefers_real_deadlines():
    # câu dài không dấu câu bị cắt ở 28 từ: trước đây cắt đúng giữa "thứ năm | tuần sau" và "cuối | tuần này"
    result = _run("vi_speech_run_on")
    sentences = [s.lower() for s in split_sentences(SAMPLES["vi_speech_run_on"]["text"])]
    assert any(s.endswith("trước thứ năm tuần sau") for s in sentences), sentences
    assert any(s.endswith("hạn là cuối tuần này") for s in sentences), sentences
    dues = {item["owner"]: item["due"] for item in result["action_items"]}
    assert dues.get("Tuấn") == "trước thứ năm tuần sau", result["action_items"]   # không phải "hôm nay" của "hôm nay mình họp"
    assert "cuối tuần này" in [item["due"] for item in result["action_items"]], result["action_items"]


def test_due_prefers_a_marked_deadline_over_a_narrative_time():
    assert find_due("hôm nay mình họp anh tuấn sẽ lo phần âm thanh trước thứ năm tuần sau") == "trước thứ năm tuần sau"
    assert find_due("tuần này chị lan gửi báo cáo, hạn là ngày 20 tháng 11") == "ngày 20 tháng 11"
    assert find_due("sáng nay Bình nhận việc, chậm nhất thứ sáu phải xong") == "thứ sáu"
    # chỉ có một mốc thời gian: vẫn lấy như trước
    assert find_due("Bình gửi báo cáo tuần sau") == "tuần sau"
    assert find_due("hôm nay An gửi báo cáo") == "hôm nay"


@pytest.mark.parametrize("spoken, written", [
    ("số không chín không chín một hai ba bốn năm sáu", "số 0909123456"),           # cặp chữ số lặp lại không phải nói vấp
    ("gọi vào số một chín không không một một bốn năm", "gọi vào số 19001145"),
    ("máy bàn là không hai tám ba tám hai hai một một hai hai", "máy bàn là 02838221122"),
    ("có cháy thì gọi một một bốn", "có cháy thì gọi 114"),
    ("năm hai không hai sáu ba bộ phận", "năm 2026 ba bộ phận"),
])
def test_phone_numbers_keep_every_digit(spoken, written):
    assert digits_for_words(tidy_spoken(spoken)) == written


def test_phone_numbers_survive_in_tasks_and_map():
    talk = ["hôm nay mình họp về tổng đài khách hàng", "khách hàng than phiền tổng đài hay bận", "bình gọi lại cho khách theo số không chín không chín một hai ba bốn năm sáu nhé",
            "lan kiểm tra tổng đài khách hàng trong tuần này", "có cháy thì gọi một một bốn"]
    result = analyze_heuristic("\n".join(talk))
    assert any("không chín không chín một hai ba bốn năm sáu" in item["task"] for item in result["action_items"])
    assert "0909123456" in str(result["mindmap"])
    assert "một một bốn" in str(result) or "114" in str(result)
