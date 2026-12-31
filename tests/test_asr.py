"""Bộ nhận dạng giọng nói chạy ngay trong trang của bản cài PWA (app/static/asr): phần tính toán và đọc file kiểm bằng
Node, còn ở đây kiểm các tệp đi kèm. Chạy thật trong trình duyệt thì xem các bước iphone-* của tests/e2e/run.js."""
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
ASR = ROOT / "app" / "static" / "asr"
FIXTURE = ROOT / "tests" / "e2e" / "asr-fixture"
ROLES = {"runtime", "encoder", "decoder", "joiner", "tokens"}


@pytest.mark.parametrize("name, at_least", [("asr_test.js", 22), ("speech_test.js", 5)])
def test_speech_code_in_node(name, at_least):
    if shutil.which("node") is None:
        pytest.skip("không có node")
    done = subprocess.run(["node", "--test", str(ROOT / "tests" / "js" / name)], capture_output=True, text=True, encoding="utf-8")
    assert done.returncode == 0, done.stdout[-6000:] + done.stderr[-2000:]
    assert int(re.search(r"^(?:#|ℹ) pass (\d+)$", done.stdout, re.M).group(1)) >= at_least


def check_manifest(manifest: dict, resolve) -> int:
    """Kiểm model.json: đủ thành phần; file nằm trong repo thì đúng dung lượng và SHA-256. Trả về tổng dung lượng."""
    assert set(manifest["files"]) == ROLES and manifest["language"] == "vi" and manifest["contextSize"] == 2
    assert re.fullmatch(r"[a-z0-9.-]+", manifest["id"])
    for role, item in manifest["files"].items():
        assert item["bytes"] > 0 and re.fullmatch(r"[0-9a-f]{64}", item["sha256"]), role
        path = resolve(item["url"])
        if path is None:
            continue
        data = path.read_bytes()
        assert len(data) == item["bytes"] and hashlib.sha256(data).hexdigest() == item["sha256"], f"{role}: {path.name} khác với model.json"
    return sum(item["bytes"] for item in manifest["files"].values())


def test_toy_model_manifest():
    manifest = json.loads((FIXTURE / "model.json").read_text(encoding="utf-8"))
    check_manifest(manifest, lambda url: ASR / url if url.startswith("ort/") else FIXTURE / url.removeprefix("model/"))


def test_shipped_model_manifest():
    manifest = json.loads((ASR / "model.json").read_text(encoding="utf-8"))

    def resolve(url):
        assert ".." not in url and not url.startswith("/")
        if url.startswith("https://"):
            return None
        return ASR / url

    total = check_manifest(manifest, resolve)
    assert manifest["id"] != "test-tones", "bản phát hành phải dùng mô hình tiếng Việt thật, không phải mô hình thử của tests/e2e"
    assert 20_000_000 < total < 200_000_000, "dung lượng tải lần đầu trên điện thoại"


def test_runtime_is_the_licensed_single_build():
    names = {p.name for p in (ASR / "ort").iterdir()}
    assert names == {"ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm", "LICENSE.txt"}
    assert "MIT License" in (ASR / "ort" / "LICENSE.txt").read_text(encoding="utf-8")
    assert (ASR / "ort" / "ort-wasm-simd-threaded.wasm").read_bytes()[:4] == b"\0asm"


def test_worker_protocol_matches_the_page():
    """Mọi loại tin nhắn trang gửi thì worker phải xử lý, và ngược lại."""
    page = (ASR / "asr.js").read_text(encoding="utf-8")
    worker = (ASR / "asr-worker.js").read_text(encoding="utf-8")
    sent = set(re.findall(r"post\(\{ type: '([\w-]+)'", page))
    handled = set(re.findall(r"case '([\w-]+)':", worker[worker.index("self.onmessage"):]))
    assert sent == handled == {"check", "prepare", "open", "audio", "pause", "end", "cancel"}
    replies = set(re.findall(r"postMessage\(\{ type: '([\w-]+)'", worker))
    received = set(re.findall(r"case '([\w-]+)':", page))
    assert replies == received
    # âm thanh không rời khỏi máy: chỉ có worker gọi fetch, và chỉ để tải mô hình
    assert "fetch(" not in page and "XMLHttpRequest" not in page + worker and "WebSocket" not in page + worker
    assert re.findall(r"fetch\(([^,)]+)", worker) == ["`${BASE}model.json`", "part.url"]


def test_error_codes_have_messages():
    speech = (ROOT / "app" / "static" / "speech.js").read_text(encoding="utf-8")
    worker = (ASR / "asr-worker.js").read_text(encoding="utf-8")
    codes = set(re.findall(r"fail\('([\w-]+)'", worker)) | set(re.findall(r"codedError\('([\w-]+)'", (ASR / "asr.js").read_text(encoding="utf-8")))
    messages = speech[speech.index("const MESSAGES"):speech.index("};", speech.index("const MESSAGES"))]
    for code in codes:
        assert re.search(rf"^\s+'?{re.escape(code)}'?:", messages, re.M), f"thiếu câu báo lỗi cho mã {code}"
