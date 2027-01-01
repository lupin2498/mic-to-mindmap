"""Bản cài PWA: manifest và biểu tượng hợp lệ, bản dựng chạy độc lập có service worker lưu sẵn đủ tệp, thư mục docs/
(GitHub Pages phục vụ) khớp từng byte với bản dựng mới nhất, còn ứng dụng Capacitor thì không có service worker."""
import gzip
import json
import os
import re
import shutil
import struct
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "static"
DOCS = ROOT / "docs"
BUILD = ROOT / "mobile" / "build-web.js"


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path.name} không phải PNG"
    return struct.unpack(">II", data[16:24])


def files_of(directory: Path) -> dict[str, bytes]:
    return {p.relative_to(directory).as_posix(): p.read_bytes() for p in sorted(directory.rglob("*")) if p.is_file()}


@pytest.fixture(scope="module")
def node():
    if shutil.which("node") is None:
        pytest.skip("không có node để chạy mobile/build-web.js")
    return "node"


def build_pwa(node, out: Path, static: Path | None = None) -> Path:
    env = dict(os.environ, M2M_STATIC_DIR=str(static)) if static else None
    subprocess.run([node, str(BUILD), "--pwa", str(out)], check=True, capture_output=True, env=env)
    return out


def test_manifest_and_icons():
    manifest = json.loads((STATIC / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "Mic to Mindmap" and 0 < len(manifest["short_name"]) <= 12
    assert manifest["display"] == "standalone" and manifest["lang"] == "vi"
    assert manifest["start_url"] == manifest["scope"] == manifest["id"] == "/"   # máy chủ phục vụ ứng dụng ở "/"
    assert re.fullmatch(r"#[0-9a-f]{6}", manifest["theme_color"]) and re.fullmatch(r"#[0-9a-f]{6}", manifest["background_color"])
    sizes = {}
    for icon in manifest["icons"]:
        assert icon["src"].startswith("/static/icons/")
        path = STATIC / icon["src"][len("/static/"):]
        assert path.is_file(), icon["src"]
        if icon["type"] == "image/png":
            width, height = png_size(path)
            assert icon["sizes"] == f"{width}x{height}", icon["src"]
            sizes.setdefault(icon["purpose"], set()).add(width)
    # Chrome cần biểu tượng 192 và 512 để cho cài; Android cần bản "maskable" để không bị viền trắng
    assert {192, 512} <= sizes["any"] and 512 in sizes["maskable"]
    assert png_size(STATIC / "icons" / "apple-touch-icon.png") == (180, 180)
    for name in ("icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"):
        assert (STATIC / "icons" / name).stat().st_size < 40_000, f"{name} quá nặng cho bản cài"
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    for tag in ('<link rel="manifest" href="/static/manifest.json">', '<meta name="theme-color" content="#4f46e5">',
                '<link rel="apple-touch-icon" href="/static/icons/apple-touch-icon.png">',
                '<meta name="apple-mobile-web-app-capable" content="yes">'):
        assert tag in html, tag


def test_server_serves_manifest_and_icons(client):
    resp = client.get("/static/manifest.json")
    assert resp.status_code == 200 and resp.headers["content-type"].startswith("application/json")
    assert resp.json()["start_url"] == "/"
    for icon in resp.json()["icons"]:
        assert client.get(icon["src"]).status_code == 200, icon["src"]
    assert '<link rel="manifest"' in client.get("/").text


def test_pwa_build_is_standalone_offline_and_relative(node, tmp_path):
    out = build_pwa(node, tmp_path / "pwa")
    html = (out / "index.html").read_text(encoding="utf-8")
    assert "/static/" not in html
    flags = html.index("window.M2M_MOBILE = true; window.M2M_PWA = true;")
    assert flags < html.index('src="./engine-data.js"'), "cờ chạy độc lập phải đặt trước mọi script"
    assert '<link rel="manifest" href="./manifest.json">' in html
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    # chạy được ở thư mục con (https://<tài khoản>.github.io/mic-to-mindmap/): mọi đường dẫn tương đối
    assert manifest["start_url"] == manifest["scope"] == manifest["id"] == "./"
    for icon in manifest["icons"]:
        assert not icon["src"].startswith("/") and (out / icon["src"]).is_file(), icon["src"]
    assert (out / ".nojekyll").is_file(), "GitHub Pages phải tắt Jekyll"
    sw = (out / "sw.js").read_text(encoding="utf-8")
    version = re.search(r"const VERSION = '([0-9a-f]{12})';", sw).group(1)
    precache = json.loads(re.search(r"const FILES = (\[.*?\]);", sw, re.S).group(1))
    shipped = sorted(name for name in files_of(out) if name not in ("sw.js", ".nojekyll"))
    # bộ nhận dạng trong trang: phần nặng (mô hình, onnxruntime) chỉ máy nào cần mới tải, do asr-worker.js tự lưu
    heavy = [name for name in shipped if re.match(r"asr/(model/|ort/.*\.wasm$)", name)]
    assert "asr/ort/ort-wasm-simd-threaded.wasm" in heavy and "asr/model.json" not in heavy
    assert precache == ["./"] + [name for name in shipped if name not in heavy], \
        "service worker phải lưu sẵn mọi tệp của ứng dụng (và chỉ những tệp đó)"
    # tính theo dung lượng thật sự phải tải: GitHub Pages nén gzip các tệp chữ. Mức trần chỉ để chặn việc lỡ tay đưa tệp nặng vào phần
    # tải đầu tiên; 01/01/2027 nâng từ 230 lên 250 KB vì luật hiểu lời giao việc nói miệng làm bộ máy dài thêm (209 -> 236 KB)
    assert sum(len(gzip.compress((out / name).read_bytes(), 6)) for name in precache[1:]) < 250_000, "phần tải ngay khi mở lần đầu phải nhẹ"
    assert "key.startsWith('m2m-')" in sw and "const CACHE_PREFIX = 'm2masr-';" in (out / "asr" / "asr-worker.js").read_text(encoding="utf-8"), \
        "cập nhật ứng dụng không được xóa mô hình đã tải"
    # dựng lại y nguyên: cùng phiên bản; đổi nội dung: phiên bản khác (trình duyệt mới tải bản mới về)
    again = build_pwa(node, tmp_path / "again")
    assert re.search(r"const VERSION = '([0-9a-f]{12})';", (again / "sw.js").read_text(encoding="utf-8")).group(1) == version
    copy = tmp_path / "static"
    shutil.copytree(STATIC, copy)
    (copy / "style.css").write_bytes((copy / "style.css").read_bytes() + b"\n/* changed */\n")
    changed = build_pwa(node, tmp_path / "changed", static=copy)
    assert re.search(r"const VERSION = '([0-9a-f]{12})';", (changed / "sw.js").read_text(encoding="utf-8")).group(1) != version
    # không gọi ra ngoài: bản cài mở được khi không có mạng
    for name in ("sw.js", "app.js"):
        assert not re.search(r"https?://(?!ollama\.com)[a-z0-9.-]+\.[a-z]{2,}", (out / name).read_text(encoding="utf-8")
                             .replace("http://www.w3.org/2000/svg", "")), name


def test_pwa_build_only_drops_comment_lines(node, tmp_path):
    """Bản phát hành bỏ các dòng chú thích cho nhẹ: phần còn lại phải y nguyên từng dòng mã, và mã của onnxruntime thì không đụng tới."""
    out = build_pwa(node, tmp_path / "pwa")
    ours = [name for name in files_of(STATIC) if name.endswith(".js") and not name.startswith("asr/ort/")]
    assert {"engine.js", "app.js", "asr/asr.js"} <= set(ours)
    for name in ours:
        built = iter((out / name).read_text(encoding="utf-8").split("\n"))
        expected, inside = next(built), False
        for line in (STATIC / name).read_text(encoding="utf-8").split("\n"):
            text = line.strip()
            if inside or text.startswith(("//", "/*")):
                inside = (inside or text.startswith("/*")) and not text.endswith("*/")
                continue
            assert line == expected, f"{name}: {line}"
            expected = next(built, None)
        assert expected is None and not inside, name
        subprocess.run([node, "--check", str(out / name)], check=True, capture_output=True)
    for name in files_of(STATIC):
        if name.startswith("asr/ort/"):
            assert (out / name).read_bytes() == (STATIC / name).read_bytes(), name
    # dòng giống chú thích nằm trong chuỗi nhiều dòng, hay có mã sau dấu đóng: dừng lại chứ không dựng ra bản hỏng
    for k, broken in enumerate(("const page = `\n// giữ nguyên\n`;\n", "/* ghi chú\n   hết */ run();\n", "/* quên đóng\nrun();\n")):
        copy = tmp_path / f"static-{k}"
        shutil.copytree(STATIC, copy)
        (copy / "local.js").write_text(broken, encoding="utf-8")
        with pytest.raises(subprocess.CalledProcessError):
            build_pwa(node, tmp_path / f"broken-{k}", static=copy)


def test_docs_folder_matches_a_fresh_build(node, tmp_path):
    """docs/ là thứ GitHub Pages phục vụ: sửa app/static mà quên dựng lại thì người dùng cài phải bản cũ."""
    fresh = files_of(build_pwa(node, tmp_path / "fresh"))
    current = files_of(DOCS)
    assert sorted(current) == sorted(fresh), "docs/ thiếu hoặc thừa tệp: chạy `cd mobile && npm run build:pwa`"
    stale = [name for name in fresh if current[name] != fresh[name]]
    assert not stale, f"docs/ cũ hơn app/static ở {stale}: chạy `cd mobile && npm run build:pwa` rồi commit docs/"


def test_capacitor_app_has_no_service_worker(node):
    subprocess.run([node, str(BUILD)], check=True, capture_output=True)
    www = ROOT / "mobile" / "www"
    html = (www / "index.html").read_text(encoding="utf-8")
    assert "window.M2M_MOBILE = true;" in html and "M2M_PWA" not in html
    # Android và iOS đã có bộ nhận dạng của máy qua plugin: không gói kèm bộ nhận dạng trong trang (nặng hàng chục MB)
    assert not (www / "asr").exists() and "asr/" not in html
    assert not (www / "sw.js").exists(), "ứng dụng Capacitor không dùng service worker (làm chậm cập nhật)"
    assert (www / "icons" / "icon-512.png").is_file() and json.loads((www / "manifest.json").read_text(encoding="utf-8"))["start_url"] == "./"
    app_js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert "if (!IS_PWA || !('serviceWorker' in navigator)) return;" in app_js
