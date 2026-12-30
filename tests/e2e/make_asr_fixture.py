"""Tạo mô hình nhận dạng "đồ chơi" cho bài test bộ nhận dạng chạy trên máy (tests/test_asr.py, tests/e2e/run.js).

Mô hình thật nặng hàng chục MB; mô hình này vài KB nhưng cùng giao diện (encoder, decoder, joiner ONNX + tokens.txt) và
đi qua đúng mọi khâu: giải mã file, đổi tần số lấy mẫu, fbank, cắt đoạn, giải mã transducer, ghép câu. "Giọng nói" của
nó là hai âm sin phát cùng lúc (như bàn phím điện thoại): mỗi cặp tần số ứng với một tiếng Việt trong VOCAB, nên bài
test biết chắc phải ra chữ gì.

    pip install onnx numpy && python tests/e2e/make_asr_fixture.py      # ghi lại tests/e2e/asr-fixture/

Có ffmpeg thì ghi lại cả các bản ghi âm mẫu speech.mp3 và speech-*.m4a, đọc các câu trong SPEECH.
"""
import hashlib
import json
import math
import shutil
import struct
import subprocess
from pathlib import Path

OUT = Path(__file__).resolve().parent / "asr-fixture"
RUNTIME = Path(__file__).resolve().parents[2] / "app" / "static" / "asr" / "ort" / "ort-wasm-simd-threaded.wasm"
LOW_BINS = [21, 24, 27, 30, 33, 36, 39, 42]          # dải mel của âm trầm (khoảng 550-1600 Hz)
HIGH_BINS = [47, 50, 53, 56, 59, 62, 65, 68]         # dải mel của âm cao (khoảng 1900-4700 Hz)
VOCAB = ("họp kế hoạch ra mắt sản phẩm mới mục tiêu là hoàn thành trong quý bốn anh bình phụ trách thiết giao diện trước "
         "ngày mười lăm tháng chị lan chuẩn bị nội dung truyền thông tuần này quyết định chọn phương án hai chi phí dự "
         "kiến ba trăm triệu cần kiểm thử").split()
SPEECH = [
    "họp kế hoạch ra mắt sản phẩm mới",
    "mục tiêu là hoàn thành trong quý bốn",
    "anh bình phụ trách thiết kế giao diện trước ngày mười lăm tháng mười",
    "chị lan chuẩn bị nội dung truyền thông trong tuần này",
    "quyết định chọn phương án hai",
]


def mel_center(index: int) -> float:
    """Tần số (Hz) ở giữa dải mel thứ index của fbank 80 dải, 20-7600 Hz."""
    mel = lambda f: 1127 * math.log(1 + f / 700)  # noqa: E731
    low, high = mel(20), mel(7600)
    center = low + (index + 1) * (high - low) / 81
    return 700 * (math.exp(center / 1127) - 1)


def tokens() -> list[str]:
    words = list(dict.fromkeys(VOCAB))
    assert len(words) <= 64, len(words)
    return ["<blk>", "<unk>"] + ["▁" + w.upper() for w in words]


def tones(word: str) -> tuple[float, float]:
    index = tokens().index("▁" + word.upper()) - 2
    return mel_center(LOW_BINS[index // 8]), mel_center(HIGH_BINS[index % 8])


def synth(sentences: list[str], rate: int = 16000, pause: float = 1.0, amplitude: float = 0.2) -> list[float]:
    """Âm thanh của các câu, mỗi tiếng 130 ms + 90 ms nghỉ, giữa hai câu ngừng `pause` giây."""
    out = [0.0] * int(0.4 * rate)
    for sentence in sentences:
        for word in sentence.split():
            f1, f2 = tones(word)
            n = int(0.13 * rate)
            for i in range(n):
                fade = min(1.0, i / (0.008 * rate), (n - i) / (0.008 * rate))
                out.append(amplitude * fade * (math.sin(2 * math.pi * f1 * i / rate) + math.sin(2 * math.pi * f2 * i / rate)))
            out.extend([0.0] * int(0.09 * rate))
        out.extend([0.0] * int(pause * rate))
    return out


def wav_bytes(samples: list[float], rate: int, channels: int = 1) -> bytes:
    pcm = b"".join(struct.pack("<h", max(-32768, min(32767, round(v * 32767)))) * channels for v in samples)
    return (b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, channels, rate, rate * 2 * channels, 2 * channels, 16)
            + b"data" + struct.pack("<I", len(pcm)) + pcm)


def build() -> None:
    import numpy as np
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    names = tokens()
    vocab = len(names)
    # Conv theo thời gian (nhân 4, bước 4): lấy năng lượng log trung bình của 16 dải mang âm
    bins = LOW_BINS + HIGH_BINS
    conv = np.zeros((16, 80, 4), dtype=np.float32)
    for row, b in enumerate(bins):
        conv[row, b, :] = 0.25
    # điểm mỗi tiếng = 12 + log_softmax(nhóm trầm) + log_softmax(nhóm cao): đúng cặp âm được gần 12, im lặng (tám dải
    # bằng nhau) được 12 - 2*log(8) = 7,8; trống (blank) = 10 nằm giữa hai mức đó
    mix = np.zeros((16, vocab), dtype=np.float32)
    for k in range(vocab - 2):
        mix[k // 8, k + 2] = 1
        mix[8 + k % 8, k + 2] = 1
    bias = np.full((vocab,), 12, dtype=np.float32)
    bias[0], bias[1] = 10, -100
    # tiếng nhỏ hơn hẳn mức phát (nhiễu của mp3/aac giữa hai tiếng) bị trừ điểm, để không ra chữ thừa
    spoken = np.ones((1, vocab), dtype=np.float32)
    spoken[0, 0] = 0
    init = lambda name, value: numpy_helper.from_array(np.asarray(value), name)  # noqa: E731
    info = helper.make_tensor_value_info
    F, I = TensorProto.FLOAT, TensorProto.INT64
    opset = [helper.make_opsetid("", 17)]

    def save(name, graph, meta):
        model = helper.make_model(graph, opset_imports=opset, producer_name="mic-to-mindmap test fixture")
        model.ir_version = 8
        for key, value in meta.items():
            entry = model.metadata_props.add()
            entry.key, entry.value = key, str(value)
        onnx.checker.check_model(model)
        (OUT / name).write_bytes(model.SerializeToString())

    OUT.mkdir(parents=True, exist_ok=True)
    save("encoder.onnx", helper.make_graph([
        helper.make_node("Transpose", ["x"], ["t"], perm=[0, 2, 1]),
        helper.make_node("Conv", ["t", "conv"], ["c"], kernel_shape=[4], strides=[4]),
        helper.make_node("Split", ["c", "halves"], ["low", "high"], axis=1),
        helper.make_node("LogSoftmax", ["low"], ["lows"], axis=1),
        helper.make_node("LogSoftmax", ["high"], ["highs"], axis=1),
        helper.make_node("Concat", ["lows", "highs"], ["cc"], axis=1),
        helper.make_node("Transpose", ["cc"], ["ct"], perm=[0, 2, 1]),
        helper.make_node("MatMul", ["ct", "mix"], ["m"]),
        helper.make_node("Add", ["m", "bias"], ["scores"]),
        helper.make_node("ReduceLogSumExp", ["c"], ["loud"], axes=[1], keepdims=1),
        helper.make_node("Sub", ["loud", "enough"], ["over"]),
        helper.make_node("Clip", ["over", "minus", "zero"], ["gate"]),
        helper.make_node("Transpose", ["gate"], ["gt"], perm=[0, 2, 1]),
        helper.make_node("MatMul", ["gt", "spoken"], ["gates"]),
        helper.make_node("Add", ["scores", "gates"], ["encoder_out"]),
        helper.make_node("Div", ["x_lens", "four"], ["encoder_out_lens"]),
    ], "encoder", [info("x", F, ["N", "T", 80]), info("x_lens", I, ["N"])],
        [info("encoder_out", F, ["N", "U", vocab]), info("encoder_out_lens", I, ["N"])],
        [init("conv", conv), init("mix", mix), init("bias", bias), init("halves", np.array([8, 8], dtype=np.int64)),
         init("enough", np.float32(1)), init("minus", np.float32(-20)), init("zero", np.float32(0)), init("spoken", spoken),
         init("four", np.array([4], dtype=np.int64))]), {"model_type": "zipformer2", "version": 1, "model_author": "test"})
    # decoder: tiếng vừa ra bị trừ điểm nặng, để một tiếng kéo dài nhiều khung không bị lặp
    table = np.zeros((vocab, vocab), dtype=np.float32)
    for k in range(2, vocab):
        table[k, k] = -1000
    save("decoder.onnx", helper.make_graph([
        helper.make_node("Gather", ["y", "last"], ["yl"], axis=1),
        helper.make_node("Gather", ["table", "yl"], ["decoder_out"], axis=0),
    ], "decoder", [info("y", I, ["N", 2])], [info("decoder_out", F, ["N", vocab])],
        [init("table", table), init("last", np.array(1, dtype=np.int64))]), {"vocab_size": vocab, "context_size": 2})
    save("joiner.onnx", helper.make_graph([helper.make_node("Add", ["encoder_out", "decoder_out"], ["logit"])], "joiner",
         [info("encoder_out", F, ["N", vocab]), info("decoder_out", F, ["N", vocab])], [info("logit", F, ["N", vocab])]),
         {"joiner_dim": vocab})
    (OUT / "tokens.txt").write_text("".join(f"{piece} {i}\n" for i, piece in enumerate(names)), encoding="utf-8")
    files = {}
    for role, path, url in (("runtime", RUNTIME, f"ort/{RUNTIME.name}"), ("encoder", OUT / "encoder.onnx", "model/encoder.onnx"),
                            ("decoder", OUT / "decoder.onnx", "model/decoder.onnx"), ("joiner", OUT / "joiner.onnx", "model/joiner.onnx"),
                            ("tokens", OUT / "tokens.txt", "model/tokens.txt")):
        data = path.read_bytes()
        files[role] = {"url": url, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    (OUT / "model.json").write_text(json.dumps({"id": "test-tones", "language": "vi", "contextSize": 2, "files": files}, indent=2) + "\n", encoding="utf-8")


def record() -> None:
    """Các bản ghi âm mẫu: mp3, m4a chứa AAC (như ứng dụng Ghi âm của iPhone) và m4a chứa Opus (Chromium dùng để kiểm
    thử không giải mã được AAC, nhưng vẫn phải tách được file MP4)."""
    source = OUT / "speech.wav"
    source.write_bytes(wav_bytes(synth(SPEECH, 48000), 48000))
    for name, codec in (("speech.mp3", ["libmp3lame", "-b:a", "48k"]), ("speech-aac.m4a", ["aac", "-b:a", "48k"]),
                        ("speech-opus.m4a", ["libopus", "-b:a", "32k", "-f", "mp4"])):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source), "-c:a", *codec, "-map_metadata", "-1", str(OUT / name)], check=True)
    source.unlink()


if __name__ == "__main__":
    build()
    if shutil.which("ffmpeg"):
        record()
    for item in sorted(OUT.iterdir()):
        print(item.name, item.stat().st_size)
