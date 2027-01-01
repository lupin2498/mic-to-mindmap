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
