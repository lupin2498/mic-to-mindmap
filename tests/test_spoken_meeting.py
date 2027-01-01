"""Cuộc họp nói miệng: giao việc đích danh, hạn đọc bằng chữ, chuyện cũ kể lại; và bài giảng đầy "phải", "quyết định" mà không giao việc."""
import pytest
from spoken import LECTURE, MEETING

from app.heuristic import analyze_heuristic, find_due
from app.textutil import split_sentences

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
