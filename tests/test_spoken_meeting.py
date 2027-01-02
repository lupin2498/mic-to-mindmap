"""Cuộc họp nói miệng: giao việc đích danh, hạn đọc bằng chữ, chuyện cũ kể lại; và bài giảng đầy "phải", "quyết định" mà không giao việc."""
import pytest
from spoken import LECTURE, MEETING

from app.heuristic import _work_spans, analyze_heuristic, analyze_sentences, find_due
from app.textutil import split_sentences, strip_punct

LINES = MEETING.split("\n")
TASKS = [
    ("Bình", "Phụ trách phần in ấn", "ngày hai mươi tháng này"),
    ("Chị Lan", "Viết bài", "trước thứ sáu"),
    ("anh Tuấn", "Gọi cho khách", "sáng mai"),
    ("Anh Thắng", "Liên hệ trung tâm kiểm định", "trong tuần sau"),
    ("Bạn Ngọc", "Lập đề nghị mua dầu thủy lực gửi phòng vật tư", "hôm nay"),
    ("Tuấn", "Kiểm tra lại máy in ở kho", ""),
]


def _tasks(text, participants=None):
    return [(i["owner"], i["task"], i["due"]) for i in analyze_heuristic(text, "", participants or [])["action_items"]]


def _branch(text, title):
    for child in analyze_heuristic(text)["mindmap"]["children"]:
        if child["title"] == title:
            return [c["title"] for c in child["children"]]
    return []


def test_spoken_assignments_get_owner_task_and_deadline():
    # "bình ơi em phụ trách ... nhé hạn là ...", hai việc nói liền một câu, tên viết thường, "chị lan ơi em gửi rồi" không phải giao việc
    assert _tasks(MEETING) == TASKS


def test_owner_label_uses_the_participant_name():
    found = {(owner, task) for owner, task, _ in _tasks(MEETING, ["Nguyễn Bình", "Lan", "Tuấn"])}
    assert {("Lan", "Viết bài"), ("Tuấn", "Gọi cho khách"), ("Tuấn", "Kiểm tra lại máy in ở kho")} <= found


@pytest.mark.parametrize("sentence", [
    "Anh thắng liên hệ trung tâm kiểm định sáng nay.",                     # "tâm" là một phần của "trung tâm"
    "Bạn ngọc lập đề nghị mua dầu thủy lực gửi phòng vật tư hôm nay nhé.",  # "thủy lực" không phải người tên Thủy
])
def test_one_assignment_is_not_cut_in_two(sentence):
    assert len(_tasks(sentence)) == 1


@pytest.mark.parametrize("sentence", ["Chị lan ơi em gửi rồi.", "Anh tuấn gửi báo giá hôm qua.", "Chị lan đề xuất chuyển ngân sách sang kênh khác."])
def test_telling_what_happened_is_not_an_assignment(sentence):
    assert _tasks(sentence) == []


@pytest.mark.parametrize("due", ["trong tuần sau", "ngày mùng năm tháng một", "chiều thứ năm tuần sau", "ngày hai mươi tháng này"])
def test_deadline_spoken_in_words(due):
    assert find_due("Anh tuấn gửi báo giá " + due + " nhé.") == due


def test_final_decisions_win_over_old_stories():
    # sáu câu kể chuyện cũ đứng trước từng chiếm hết chỗ, hai điều chốt ở cuối buổi bị rơi
    result = analyze_heuristic(MEETING)
    assert result["decisions"] == [
        "Tuần trước khách phàn nàn nên mình quyết định đổi nhà cung cấp vận chuyển.",
        "Chốt lại là ngân sách đợt này hai trăm năm mươi triệu.",
    ]
    assert len(_branch(MEETING, "Quyết định")) == 2


def test_map_and_lists_keep_every_task_around_the_talk_threshold():
    for drop in (0, 1, 2, 3, 4):     # 22 câu xuống 18 câu, đi qua ngưỡng 20 câu
        text = "\n".join(LINES[drop:])
        assert _tasks(text) == TASKS, len(LINES) - drop
        assert len(_branch(text, "Việc cần làm")) == len(TASKS), len(LINES) - drop
        assert analyze_heuristic(text)["decisions"][-1].startswith("Chốt lại là ngân sách"), len(LINES) - drop


def test_lecture_has_no_tasks_or_decisions():
    result = analyze_heuristic(LECTURE)
    assert result["action_items"] == [] and result["decisions"] == []


def test_verb_phrase_is_not_cut_as_a_topic_change():
    sentence = "Thống nhất là ca đêm tạm chuyển sang khu lắp ráp trong hai tuần."
    assert split_sentences(sentence) == [sentence]


@pytest.mark.parametrize("sentence, owner, task, due", [
    # nói việc trước, nói người sau
    ("danh sách học sinh thì cô yến lập và gửi cho tôi trước thứ năm", "cô Yến", "Danh sách học sinh: lập và gửi cho tôi", "trước thứ năm"),
    ("còn phần gạch lát nền thì chị oanh đi xem mẫu ở cửa hàng cuối tuần này", "chị Oanh", "Phần gạch lát nền: đi xem mẫu ở cửa hàng", "cuối tuần này"),
    ("việc sơn tủ để bác thắng lo", "bác Thắng", "Sơn tủ", ""),
    ("phần in ấn giao cho bình trước thứ sáu", "Bình", "Phần in ấn", "trước thứ sáu"),
    ("phần này tuấn kiểm tra lại giúp anh nhé", "Tuấn", "Kiểm tra lại", ""),
    ("nếu khách không trả lời thì chị lan gọi lại nhé", "chị Lan", "Nếu khách không trả lời: gọi lại", ""),
    # nhờ, giao, để, đề nghị
    ("nhờ thầy dũng làm phiếu đề xuất sửa chữa trong tuần này", "thầy Dũng", "Làm phiếu đề xuất sửa chữa", "trong tuần này"),
    ("nhờ chị hoa phô tô đề thi cho lớp mười hai", "chị Hoa", "Phô tô đề thi cho lớp mười hai", ""),
    ("để anh lực mang máy xay đi bảo hành trong tuần này", "anh Lực", "Mang máy xay đi bảo hành", "trong tuần này"),
    ("đề nghị phòng kế toán gửi bảng lương trước ngày hai mươi lăm", "Phòng kế toán", "Gửi bảng lương", "trước ngày hai mươi lăm"),
    ("phân công lan viết bài giới thiệu sản phẩm", "Lan", "Viết bài giới thiệu sản phẩm", ""),
    # thời gian nói trước; gọi theo chức danh; cả nhóm; tên lạ sau xưng hô
    ("sáng mai lan gửi báo giá cho khách nhé", "Lan", "Gửi báo giá cho khách", "sáng mai"),
    ("nhờ bác sĩ hùng xem lại phác đồ của bệnh nhân giường số năm", "Bác sĩ Hùng", "Xem lại phác đồ của bệnh nhân giường số năm", ""),
    ("mọi người gửi báo cáo tuần trước thứ sáu nhé", "Mọi người", "Gửi báo cáo tuần", "trước thứ sáu"),
    ("cái hợp đồng thuê kho anh khiêm gửi lại trước thứ tư nha", "anh Khiêm", "Cái hợp đồng thuê kho: gửi lại", "trước thứ tư"),
    # lời nhờ ở đuôi, hạn nằm trước lời nhờ, câu khác nói liền phía trước
    ("thảo đặt thêm năm thùng sữa trước mười giờ sáng nay giùm chị", "Thảo", "Đặt thêm năm thùng sữa", "trước mười giờ sáng nay"),
    ("khoa ơi em gọi bên chống thấm tới khảo sát trong ngày mai nhé", "Khoa", "Gọi bên chống thấm tới khảo sát", "trong ngày mai"),
    ("vậy là chỉ đủ hai tuần bạn ngọc lập đề nghị mua dầu hôm nay", "bạn Ngọc", "Lập đề nghị mua dầu", "hôm nay"),
    ("cô hạnh phụ trách lớp thứ hai", "cô Hạnh", "Phụ trách lớp thứ hai", ""),          # "lớp thứ hai": số thứ tự, không phải hạn
])
def test_ways_people_hand_out_work(sentence, owner, task, due):
    assert _tasks("hôm nay mình bàn về kế hoạch tháng tới\n" + sentence + "\ncòn lại thì vẫn như tuần trước") == [(owner, task, due)]


@pytest.mark.parametrize("sentence", [
    "nhờ anh tuấn hỗ trợ mà việc này xong sớm",                     # kể công
    "anh tú báo là chiều nay trời mưa",                             # thuật lại lời nói
    "em hỏi thì anh tuấn báo là sáng mai mới có hàng",
    "sáng nay anh tuấn gửi báo giá cho khách",                      # việc đã làm
    "cái máy anh tuấn mua bị hỏng",
    "trung tâm gửi kết quả xét nghiệm cho bệnh nhân trong ngày mai",  # "trung tâm" không phải người tên Trung Tâm
    "anh định gửi lại vào thứ sáu",                                 # "định" là dự định
    "mọi người làm việc rất vất vả tuần này",
])
def test_sentences_that_only_mention_people(sentence):
    assert _tasks("hôm nay mình bàn về kế hoạch tháng tới\n" + sentence + "\ncòn lại thì vẫn như tuần trước") == []


@pytest.mark.parametrize("due", ["trong ngày mai", "trước chiều nay", "hai giờ chiều mai", "trước ngày mùng năm tháng một"])
def test_deadline_keeps_every_word(due):
    assert find_due("anh tuấn gửi báo giá " + due + " nhé") == due


def _around(sentence):
    """Câu đặt giữa một cuộc họp nhỏ đã có hai lời giao việc; trả ([(người, việc, hạn)] của riêng câu đó, quyết định)."""
    result = analyze_heuristic("\n".join(["hôm nay mình họp về kế hoạch tháng tới", "bình gửi biên bản họp cho mọi người trước thứ tư", sentence,
                                          "vân liên hệ bên vận chuyển nhé", "còn lại thì vẫn như tuần trước"]))
    tasks = [(i["owner"], i["task"], i["due"]) for i in result["action_items"]]
    framing = [("Bình", "Gửi biên bản họp cho mọi người", "trước thứ tư"), ("Vân", "Liên hệ bên vận chuyển", "")]
    assert [t for t in framing if t in tasks] == framing
    return [t for t in tasks if t not in framing], result["decisions"]


@pytest.mark.parametrize("sentence, owner, task, due", [
    # gọi tên ở cuối câu
    ("gửi lại anh file thiết kế nhé hùng", "Hùng", "Gửi lại anh file thiết kế", ""),
    ("in lại toàn bộ nhãn cho tôi nhé nhung chậm nhất thứ hai", "Nhung", "In lại toàn bộ nhãn cho tôi", "thứ hai"),
    # nêu lý do giao cho người này rồi mới nói việc
    ("quang thạo máy tính em cài lại cái máy chiếu giúp chị nhé", "Quang", "Cài lại cái máy chiếu", ""),
    ("hạnh ở gần đó thì ghé lấy chìa khóa giùm anh nha", "Hạnh", "Ghé lấy chìa khóa", ""),
    ("cô nga quen bên in ấn nhờ cô hỏi giá banner trước thứ năm", "cô Nga", "Hỏi giá banner", "trước thứ năm"),
    # lời giải thích nói liền sau lời nhờ không lẫn vào đầu việc
    ("sơn dán lại cái biển đó nha khách đi qua cứ hỏi hoài", "Sơn", "Dán lại cái biển đó", ""),
    ("nga khóa kho cẩn thận nhé hôm trước quên suýt mất đồ rồi", "Nga", "Khóa kho cẩn thận", ""),
    # "là phần của", "do ... phụ trách", "nói với", "nhắn"
    ("phần trang trí là việc của tổ ba nhé", "Tổ ba", "Phần trang trí", ""),
    ("phần âm thanh do khoa phụ trách", "Khoa", "Phần âm thanh", ""),
    ("nói với hải kiểm tra lại bình chữa cháy nhé", "Hải", "Kiểm tra lại bình chữa cháy", ""),
    ("nhắn tuấn mai đem cái thang qua nha", "Tuấn", "Đem cái thang qua", "mai"),
    ("nhắc lan gửi báo giá trước thứ sáu", "Lan", "Gửi báo giá", "trước thứ sáu"),
    # hai người cùng làm; bộ phận, tổ, nhóm; mốc thời gian nói giữa chừng
    ("lan với tuấn chuẩn bị phòng họp nhé", "Lan với Tuấn", "Chuẩn bị phòng họp", ""),
    ("phần khảo sát nhóm hai làm nhé", "Nhóm hai", "Phần khảo sát", ""),
    ("thu ngân đối chiếu lại tiền ca tối giùm chị", "Thu ngân", "Đối chiếu lại tiền ca tối", ""),
    ("báo cáo thuế quý này hạn là ngày ba mươi hằng làm nhé", "Hằng", "Báo cáo thuế quý này", "ngày ba mươi"),
    ("tuấn ơi vụ hợp đồng thuê kho em hỏi lại chủ nhà nhé", "Tuấn", "Vụ hợp đồng thuê kho: hỏi lại chủ nhà", ""),
    ("chị hiền gọi cho đoàn khách chốt số phòng sáng mốt nhé", "chị Hiền", "Gọi cho đoàn khách chốt số phòng", "sáng mốt"),
    # hỏi mà là nhờ
    ("trâm soạn giùm chị mấy câu trả lời khách được không em", "Trâm", "Soạn giùm chị mấy câu trả lời khách được không em", ""),
    # người nói tự nhận: không biết là ai nên để trống
    ("em sẽ liên hệ nhà trường xin mượn sân", "", "Liên hệ nhà trường xin mượn sân", ""),
    ("bên em sẽ gửi báo giá trong tuần này", "", "Gửi báo giá", "trong tuần này"),
    ("em đặt bánh trong bữa nay luôn nha chị", "", "Đặt bánh", "trong bữa nay"),
])
def test_more_ways_people_hand_out_work(sentence, owner, task, due):
    tasks, decisions = _around(sentence)
    assert tasks == [(owner, task, due)] and decisions == []


@pytest.mark.parametrize("sentence, tasks", [
    ("anh bảy lo xe còn chị út lo đồ ăn", [("anh Bảy", "Lo xe", ""), ("chị Út", "Lo đồ ăn", "")]),
    ("tổ một trực nhật sáng thứ hai tổ hai trực nhật sáng thứ ba", [("Tổ một", "Trực nhật", "sáng thứ hai"), ("Tổ hai", "Trực nhật", "sáng thứ ba")]),
])
def test_two_jobs_in_one_breath(sentence, tasks):
    assert _around(sentence)[0] == tasks


@pytest.mark.parametrize("sentence", [
    "hôm qua linh gửi bản thiết kế cho khách",        # đã làm
    "hồi tết chị hoa đặt bánh ở chỗ đó",
    "tuấn làm xong phần của mình rồi",
    "anh tuấn nói là mai mới có hàng",                # thuật lại lời nói
    "chị mai bảo anh tuấn gửi nhầm file",
    "chị lan đang làm báo cáo",                       # đang làm
    "bình thường thì mình nộp báo cáo vào thứ hai",   # thói quen
    "sáng thứ hai nào lan cũng đi chợ",
    "chị lan gửi báo giá chưa",                       # hỏi
    "lỗi này do tuấn làm sai cấu hình",               # đổ lỗi, không phải giao việc
    "cái bánh này do mẹ làm đấy",
    "phần âm thanh do chị kiên",                      # câu cụt ngay sau tên
    "bên điện lực gửi thông báo cắt điện sáng thứ năm",   # tin từ bên ngoài
    "em phải chịu tiền phạt tháng trước",             # "phải" mà không có việc
    "phải chờ sếp ký xong đã",
    "anh hùng ở gần cơ quan nên đi bộ đi làm",        # "nên" là cho nên
    "em nghĩ nên bỏ phần báo cáo",                    # góp ý
    "thôi em đi đón con đây nhé",                     # chào về
    "thôi trời tối rồi đi ăn đi",
    "hoa héo hết rồi còn đâu",                        # tên người trùng từ thường
    "an toàn lao động là quan trọng nhất",
    "hà nội mưa to lắm",
    "việt nam thắng ba không",
])
def test_talk_around_the_work_is_not_work(sentence):
    assert _around(sentence) == ([], [])


@pytest.mark.parametrize("sentence, decision", [
    ("vậy từ tháng sau mình đóng cửa lúc chín giờ tối nha", "Từ tháng sau mình đóng cửa lúc chín giờ tối"),
    ("thôi lớp ta đi bằng xe khách nhé", "Thôi lớp ta đi bằng xe khách"),
    ("thôi mình hông làm áo đồng phục nữa", "Thôi mình hông làm áo đồng phục nữa"),
    ("thôi tiết mục múa chuyển lên đầu chương trình nhé", "Thôi tiết mục múa chuyển lên đầu chương trình"),
])
def test_settled_without_saying_so(sentence, decision):
    # chốt mà không có chữ "chốt", "quyết định", "thống nhất"
    assert _around(sentence) == ([], [decision])


@pytest.mark.parametrize("sentence, due", [
    ("tiền điện thì sơn đóng trước rằm nha", "trước rằm"),
    ("thùy gửi lại hợp đồng trước mười lăm nhé", "trước mười lăm"),
    ("lập danh sách trước hai mươi này nhé", "trước hai mươi này"),
    ("lan nộp hồ sơ thứ ba à quên thứ tư tuần tới nhé", "thứ tư tuần tới"),      # người nói tự sửa
    ("vũ lo vụ định vị nghen thứ hai là xe chạy", "thứ hai"),
    ("máy lạnh kêu rột rột ba bữa nay rồi", ""),                                # kể chuyện, không phải hạn
    ("hôm thứ hai em soi rồi", ""),
    ("cúp nước từ lúc chín giờ tối", ""),
    ("chủ nhật nào cũng phải đi", ""),
])
def test_deadlines_people_actually_say(sentence, due):
    assert find_due(sentence) == due


def test_talk_keeps_its_own_offers_out_of_the_task_list():
    # "để mình giới thiệu", "thôi không nói nữa" trong bài nói một người: không phải tự nhận việc hay quyết định
    talk = "\n".join(["xin chào các bạn hôm nay mình nói về cách pha cà phê", "trước tiên để mình giới thiệu dụng cụ", "thôi phần này không nói nữa",
                      "mình sẽ pha thử một ly cho các bạn xem", "vậy là xong ly cà phê đầu tiên"])
    result = analyze_heuristic(talk)
    assert result["action_items"] == [] and result["decisions"] == []


# ---- bộ nhận dạng không cho dấu câu và hay dính vài lượt nói vào một dòng
@pytest.mark.parametrize("sentence, owner, task, due", [
    ("nhờ anh tuấn lên danh sách toàn bộ khách hàng cũ ở khu vực phía nam rồi gọi hỏi từng người xem có đặt tiếp không trước ngày mùng năm tháng một nhé",
     "anh Tuấn", "Lên danh sách toàn bộ khách hàng cũ ở khu vực phía nam rồi gọi hỏi từng người xem có đặt tiếp không", "trước ngày mùng năm tháng một"),
    ("anh bình kiểm tra lại toàn bộ hệ thống điện ở tầng hai và tầng ba xem chỗ nào cần thay rồi lập danh sách gửi cho tôi trước thứ hai tuần sau nhé",
     "anh Bình", "Kiểm tra lại toàn bộ hệ thống điện ở tầng hai và tầng ba xem chỗ nào cần thay rồi lập danh sách gửi cho tôi", "trước thứ hai tuần sau"),
    ("chị hoa soạn lại hợp đồng với bên cung cấp bao bì theo mức giá mới mà hôm qua hai bên đã trao đổi qua điện thoại rồi gửi cho giám đốc ký trước thứ sáu",
     "chị Hoa", "Soạn lại hợp đồng với bên cung cấp bao bì theo mức giá mới mà hôm qua hai bên đã trao đổi qua điện thoại rồi gửi cho giám đốc ký", "trước thứ sáu"),
    ("để chuẩn bị cho hội nghị khách hàng tháng tới thì bạn linh liên hệ khách sạn đặt phòng họp cho năm mươi người có máy chiếu và loa trước ngày hai mươi tháng này nhé",
     "bạn Linh", "Liên hệ khách sạn đặt phòng họp cho năm mươi người có máy chiếu và loa", "trước ngày hai mươi tháng này"),
])
def test_long_assignment_keeps_its_deadline(sentence, owner, task, due):
    # từng bị cắt theo độ dài ngay giữa câu: việc còn một nửa, hạn chót rơi sang câu sau
    assert _tasks(sentence) == [(owner, task, due)]


@pytest.mark.parametrize("line, tasks, decisions", [
    ("doanh thu tuần này giảm nhẹ nhờ chị thu gọi lại mấy khách quen giùm em nha trời mưa nên ít người ghé", [("chị Thu", "Gọi lại mấy khách quen", "")], []),
    ("cái cửa kho bị kẹt rồi anh hải kiếm thợ tới sửa trước thứ bảy nhé hôm bữa em kéo muốn gãy tay", [("anh Hải", "Kiếm thợ tới sửa", "trước thứ bảy")], []),
    ("còn vụ áo đồng phục giao cho chị thảo nhé năm ngoái may hơi chật nên nhiều bạn không mặc", [("chị Thảo", "Vụ áo đồng phục", "")], []),
    ("gửi lại bảng giá cho khách trước trưa mai nhé phúc dạ em gửi liền", [("Phúc", "Gửi lại bảng giá cho khách", "trước trưa mai")], []),
    ("hôm qua họp phụ huynh đông lắm phần trang trí lớp thì cô liên lo nhé mấy tờ giấy màu còn trong tủ", [("cô Liên", "Phần trang trí lớp", "")], []),
    ("à nhắc đội bảo vệ khóa cổng sau lúc mười giờ tối nha dạo này hay mất đồ lắm", [("Đội bảo vệ", "Khóa cổng sau", "lúc mười giờ tối")], []),
    ("nếu hàng chưa về thì anh khôi gọi hỏi bên kho giúp em nhé hôm trước họ hứa thứ hai có", [("anh Khôi", "Nếu hàng chưa về: gọi hỏi bên kho", "")], []),
    ("tiền quỹ còn có ba triệu hai bữa liên hoan đợt trước xài hơi lố chị thủy tổng kết lại thu chi rồi dán lên bảng tin nha",
     [("chị Thủy", "Tổng kết lại thu chi rồi dán lên bảng tin", "")], []),
    # "phòng y tế" là nơi đến, không phải người nhận việc; "trước ba mươi phút" không phải ngày ba mươi
    ("bé na sốt từ tối qua nên cô hạnh đưa bé xuống phòng y tế đi rồi gọi cho mẹ bé luôn nha", [("cô Hạnh", "Đưa bé xuống phòng y tế đi rồi gọi cho mẹ bé", "")], []),
    ("khách hẹn chín giờ mà tới mười giờ xe mới về nên họ bực lắm từ giờ tài xế phải báo trước ba mươi phút nếu trễ nha",
     [("Tài xế", "Báo trước ba mươi phút nếu trễ", "")], []),
    # hai lời giao việc, hay một lời giao việc với một lời chốt, trong cùng một dòng
    ("vậy là đủ người rồi chị lan đặt phòng họp cho thứ sáu nhé còn máy chiếu thì bình mượn bên phòng kỹ thuật trước chiều mai",
     [("chị Lan", "Đặt phòng họp cho thứ sáu", "thứ sáu"), ("Bình", "Máy chiếu: mượn bên phòng kỹ thuật", "trước chiều mai")], []),
    ("đợt này lúa bị rầy nhiều quá chú ba đi phun thuốc ruộng trên trước còn ruộng dưới để tui lo",
     [("chú Ba", "Đi phun thuốc ruộng trên trước", ""), ("", "Ruộng dưới", "")], []),
    ("mấy cái ghế nhựa thì anh tâm chở qua giùm còn khăn bàn để em lo cho", [("anh Tâm", "Mấy cái ghế nhựa: chở qua", ""), ("", "Khăn bàn", "")], []),
    ("em thấy giá đó hơi cao thôi mình không thuê bên đó nữa để em hỏi thêm hai chỗ khác", [("", "Hỏi thêm hai chỗ khác", "")],
     ["Thôi mình không thuê bên đó nữa"]),
    ("poster thì my vẽ nha gửi bản nháp vô nhóm trước tối chủ nhật dạ vậy giá vé thì thống nhất năm mươi nghìn một người nhé",
     [("My", "Poster: vẽ nha gửi bản nháp vô nhóm", "trước tối chủ nhật")], ["Giá vé thì thống nhất năm mươi nghìn một người"]),
])
def test_several_turns_glued_into_one_line(line, tasks, decisions):
    found, settled = _around(line)
    assert sorted(found) == sorted(tasks) and settled == decisions


PARTY = ["hôm nay mình họp về buổi liên hoan cuối năm của công ty", "số người đăng ký tới giờ là bốn mươi hai người", "anh tuấn đặt nhà hàng trước thứ năm nhé",
         "dạ vâng em có quen một chỗ gần công ty", "chị lan thu tiền mỗi người hai trăm nghìn trong tuần này nha", "quà tặng thì bình lo giúp anh",
         "thôi năm nay mình không thuê ca sĩ nữa", "văn nghệ thì để phòng kinh doanh tập hai tiết mục", "còn ai có ý kiến gì nữa không"]


@pytest.mark.parametrize("glue", ["\n", " "])
def test_whole_meeting_in_one_line_gives_the_same_tasks(glue):
    result = analyze_heuristic(glue.join(PARTY))
    assert sorted((i["owner"], i["task"], i["due"]) for i in result["action_items"]) == [
        ("Bình", "Quà tặng", ""), ("Phòng kinh doanh", "Văn nghệ: tập hai tiết mục", ""), ("anh Tuấn", "Đặt nhà hàng", "trước thứ năm"),
        ("chị Lan", "Thu tiền mỗi người hai trăm nghìn", "trong tuần này")]
    assert result["decisions"] == ["Thôi năm nay mình không thuê ca sĩ nữa"]


def test_cutting_glued_turns_keeps_every_word():
    lines = [row[0] for row in test_several_turns_glued_into_one_line.pytestmark[0].args[1]] + PARTY + LINES
    for size in (1, 2, 3, 5, len(lines)):
        for start in range(0, len(lines), size):
            text = " ".join(lines[start:start + size])
            kept = " ".join(s.text for s in analyze_sentences(text, lambda turns: _work_spans(turns, [])))
            assert [strip_punct(w) for w in kept.split()] == [strip_punct(w) for w in text.split()]


@pytest.mark.parametrize("sentence, decisions", [
    ("Chốt giảm giá 10%.", ["Chốt giảm giá 10%."]),
    ("Duyệt chi 20 triệu.", ["Duyệt chi 20 triệu."]),
    ("Đồng ý anh 2.", []),
    ("Không chốt giá 200 triệu.", []),
    ("thu gấp đôi là tôi không đồng ý đâu nhé", []),
    ("giá đó tôi có đồng ý đâu nhé các bác", []),
])
def test_short_or_denied_decisions(sentence, decisions):
    assert analyze_heuristic(sentence)["decisions"] == decisions


@pytest.mark.parametrize("sentence", [
    "hân với thy tập bài mở màn nghe hay lắm",                       # lời khen
    "năm nay thầy tâm cho mượn hội trường lớn rồi khỏi tốn tiền thuê",   # kể chuyện đã xong
    "thương lái trả có mười hai ngàn một ký hà",                     # "thương lái" là người buôn, không phải ai tên Thương
])
def test_praise_and_news_are_not_work(sentence):
    assert _around(sentence) == ([], [])


@pytest.mark.parametrize("sentence, due", [
    ("mai đoàn xuống lúc tám giờ nên phải dọn xong trước bảy rưỡi", "trước bảy rưỡi"),    # mốc "trước" mới là hạn
    ("họp lúc bảy rưỡi sáng mai nhé", "lúc bảy rưỡi sáng mai"),
    ("tài xế phải báo trước ba mươi phút nếu trễ nha", ""),
    ("em gửi họ ký từ thứ năm mà chưa thấy trả lời", ""),
])
def test_clock_times_and_counts(sentence, due):
    assert find_due(sentence) == due


def test_story_with_groups_doing_things_has_no_tasks():
    story = "\n".join(["xin chào các bạn hôm nay mình kể về chuyến đi của trường mình", "sáng hôm đó toàn trường tập trung ở sân từ sáu giờ",
                       "cô hiệu trưởng dặn cả lớp mang theo nước và mũ", "xe chạy khoảng hai tiếng thì tới nơi", "tổ hai dựng trại còn tổ ba nấu cơm vui lắm",
                       "chiều thì các bạn nam đá bóng", "tối đến cả trường đốt lửa trại và hát"])
    for text in (story, story.replace("\n", " ")):
        result = analyze_heuristic(text)
        assert result["action_items"] == [] and result["decisions"] == []


@pytest.mark.parametrize("sentence, decision", [
    ("thôi buổi tối mình đóng cửa luôn chỉ bán ban ngày cả nhà chịu hết rồi ha", "Thôi buổi tối mình đóng cửa luôn chỉ bán ban ngày cả nhà chịu hết rồi ha"),
    ("áo đội thì lấy màu xanh như năm ngoái ai cũng nhất trí rồi hỉ", "Áo đội thì lấy màu xanh như năm ngoái ai cũng nhất trí rồi"),
    ("giờ tập thì lùi lại nửa tiếng ai cũng ưng cách đó hén", "Giờ tập thì lùi lại nửa tiếng ai cũng ưng cách đó"),
    ("ngày liên hoan là mười bảy âm ai cũng chịu ngày đó hết rồi", "Ngày liên hoan là mười bảy âm ai cũng chịu ngày đó hết rồi"),
    ("từ chuyến này cấm hút thuốc trên xe ai vi phạm thì tự về", "Từ chuyến này cấm hút thuốc trên xe ai vi phạm thì tự về"),
    ("thôi từ rày đồ hỏng để riêng một chỗ", "Thôi từ rày đồ hỏng để riêng một chỗ"),
    ("mình từ đợt này lỗ hoài", ""),
    ("thế thì từ đầu tháng sau ai nghỉ phép cũng phải báo trên nhóm", "Từ đầu tháng sau ai nghỉ phép cũng phải báo trên nhóm"),   # quy định, không phải việc của riêng ai
    ("từ tuần sau mọi người phải đeo thẻ nhé", "Từ tuần sau mọi người phải đeo thẻ"),
    ("thế là thứ bảy này cả phòng đi ăn lẩu", "Thế là thứ bảy này cả phòng đi ăn lẩu"),
    ("rứa từ tuần sau đội mình tập sáu giờ tối thứ ba", "Rứa từ tuần sau đội mình tập sáu giờ tối thứ ba"),
    ("thôi vầy vụ này mình trồng dưa liền", "Thôi vầy vụ này mình trồng dưa liền"),
    ("nếu không ai ý kiến gì thì thống nhất lấy mẫu thứ hai", "Nếu không ai ý kiến gì thì thống nhất lấy mẫu thứ hai"),
    ("từ nay đến tết còn hai mươi ngày nữa thôi", ""),
    ("nóng quá ai cũng chịu hết nổi", ""),
    ("bữa trước cũng thống nhất sáu giờ rồi mà có ai tới đúng giờ đâu", ""),
    ("nếu cả nhà đồng ý hết thì mai mới đặt cọc được", ""),
])
def test_everyone_agreed_and_house_rules(sentence, decision):
    assert _around(sentence) == ([], [decision] if decision else [])


@pytest.mark.parametrize("sentence, owner, task, due", [
    ("chiều thứ tư này anh phong đứng lớp hướng dẫn cho mấy bạn mới giúp em", "anh Phong", "Đứng lớp hướng dẫn cho mấy bạn mới", "chiều thứ tư này"),
    ("mai lộc gọi mối rau giùm chị", "Lộc", "Gọi mối rau", "mai"),
    ("mai lan gọi khách giùm chị", "Mai Lan", "Gọi khách", ""),
    ("thọ soạn hồ sơ trước thứ sáu", "Thọ", "Soạn hồ sơ", "trước thứ sáu"),
    ("phước chở mấy đứa nhỏ lên phường chiều thứ tư nghe", "Phước", "Chở mấy đứa nhỏ lên phường", "chiều thứ tư"),
    ("quý nhớ vá lại mấy trái bóng trước buổi tập tới nghe", "Quý", "Vá lại mấy trái bóng", "trước buổi tập tới"),
    ("file hôm qua tâm nhớ chép hết sang ổ cứng tối nay nhé", "Tâm", "File hôm qua: chép hết sang ổ cứng", "tối nay"),
    ("năm con đó cứ để tui chích thuốc", "", "Năm con đó: chích thuốc", ""),
    ("bản tiếng anh thì để chị nhờ cô bạn dịch cho", "", "Bản tiếng anh: nhờ cô bạn dịch cho", ""),
    ("vụ hầm đó giao hậu nghen kêu người ta lại trám chỗ xì trong tháng này", "Hậu", "Vụ hầm đó: kêu người ta lại trám chỗ xì", "trong tháng này"),
    ("dán nhãn từng thùng vô giùm chị nhé hiếu không có ngày lấy nhầm", "Hiếu", "Dán nhãn từng thùng vô", ""),
    ("bảng giá mới để em em đem ra tiệm in cho rẻ", "", "Bảng giá mới: đem ra tiệm in cho rẻ", ""),                                # nói vấp "em em"
    ("giấy của em hết hạn rồi thôi sáng mai em chạy đi làm lại", "", "Chạy đi làm lại", "sáng mai"),
    ("chị lan nấu cơm cho cả đội tối ni nhé", "chị Lan", "Nấu cơm cho cả đội", "tối ni"),                                     # giọng Trung
    ("bình chở hàng qua kho trong bữa ni nghe", "Bình", "Chở hàng qua kho", "trong bữa ni"),
    ("tổ may ngồi sửa lại mấy cái áo lỗi trước hôm mười sáu hỉ", "Tổ may", "Ngồi sửa lại mấy cái áo lỗi", "trước hôm mười sáu"),
    ("phông nền thì nhờ tổ kỹ thuật làm nghe xong trước hôm hai mươi mốt để còn treo thử", "Tổ kỹ thuật", "Phông nền", "trước hôm hai mươi mốt"),
    ("dán lại nhãn kho thiếu nhi thì giao cho my nghe", "My", "Dán lại nhãn kho thiếu nhi", ""),
    ("vụ xếp bao thì giao tổ ủi làm xong trước trưa thứ sáu nghen", "Tổ ủi", "Vụ xếp bao: làm xong", "trước trưa thứ sáu"),      # tên tổ trùng động từ
    ("bình làm chương trình khuyến mãi trước thứ sáu nhé", "Bình", "Làm chương trình khuyến mãi", "trước thứ sáu"),           # "mãi" trong "khuyến mãi"
    ("chị hoài gọi khách giúp em nhé", "chị Hoài", "Gọi khách", ""),                                                           # Hoài là tên người
])
def test_names_deadlines_and_offers_in_everyday_speech(sentence, owner, task, due):
    assert _around(sentence) == ([(owner, task, due)], [])


@pytest.mark.parametrize("sentence", [
    "nhựt rửa máng ăn mà nó trốn đi đá gà",                 # kể tội
    "thím tám nấu nồi canh chua thơm tới đây nè",           # lời khen
    "sáng thứ năm em mở ra thấy nó lên bốn mươi độ",        # kể lại
    "chị kể chuyện cho con nít nghe",                       # nghe thật, không phải "nhé"
    "bà năm nấu ngon mà bữa nay cá kho mặn quá trời",
    "anh khoa gọi chị ba cuộc từ sáng tới giờ hỏi hàng hoài",
    "con thắm may lẹ thiệt một buổi ra tám chục cái cổ áo",
    "cô huyền phun khử khuẩn ba phòng từ chiều thứ bảy rồi còn gì",
    "bọn trẻ ngồi đọc quên cả ăn trưa cô giáo phải gọi mãi",
])
def test_gossip_is_not_work(sentence):
    assert _around(sentence) == ([], [])


@pytest.mark.parametrize("sentence", ["thôi buổi trưa cả nhà", "vậy thứ sáu mọi người", "thôi vầy lứa này mình", "rứa từ tuần sau đội mình", "thế là cả phòng", "mai lan", "cứ để", "nghe"])
def test_sentence_that_stops_halfway_does_not_crash(sentence):
    found, settled = _around(sentence)
    assert found == []


@pytest.mark.parametrize("glue", ["\n", " "])
def test_one_assignment_and_two_volunteers_make_a_meeting(glue):
    lines = ["hôm nay mình bàn chuyện trang trí lớp", "mấy tấm bìa cũ phai màu hết rồi", "chị lan mua thêm giấy màu trước thứ năm nhé", "năm ngoái treo đèn nhìn cũng đẹp",
             "để em viết tờ thông báo dán ngoài cổng", "phụ huynh hỏi suốt từ tuần trước", "còn cái quạt hỏng thì để tôi gọi thợ chiều mai"]
    found = sorted((i["owner"], i["task"], i["due"]) for i in analyze_heuristic(glue.join(lines))["action_items"])
    assert [(who, due) for who, _, due in found] == [("", "chiều mai"), ("", ""), ("chị Lan", "trước thứ năm")]
    assert found[0][1] == "Cái quạt hỏng: gọi thợ" and found[2][1] == "Mua thêm giấy màu"
    assert found[1][1].startswith("Viết tờ thông báo dán")   # nói liền một mạch thì chỗ hết câu chỉ là ước lượng


def test_speaker_offering_to_explain_is_still_a_talk():
    lines = ["xin chào các bạn hôm nay mình nói về cách trồng rau", "để mình giải thích vì sao đất cần tơi xốp", "chị lan gửi hạt giống cho mình tuần trước nhé",
             "để mình làm thử một chậu cho các bạn xem", "rau cải cần nắng khoảng sáu tiếng một ngày", "tưới nhiều quá thì rễ bị thối"]
    assert all(not item["task"].startswith("Giải thích") for item in analyze_heuristic("\n".join(lines))["action_items"])


@pytest.mark.parametrize("mark", ["…", "-", "(", "...", "\"", "/"])
def test_lone_punctuation_before_calling_word_is_not_a_name(mark):
    for line in (f"{mark} ơi gửi báo cáo giúp em trước thứ sáu nhé", f"anh {mark} ơi gọi khách giúp chị nhé", f"nhờ {mark} ơi kiểm tra máy in hộ tôi"):
        result = analyze_heuristic("lan gửi biên bản cho mọi người nhé\nbình đặt phòng họp trước thứ tư nhé\n" + line)
        assert all(item["owner"].strip(" .…-(\"/") == item["owner"] for item in result["action_items"])
