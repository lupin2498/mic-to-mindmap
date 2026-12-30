# Mô hình nhận dạng tiếng Việt

Zipformer2 transducer, học từ khoảng 70.000 giờ tiếng nói, đã nén 8 bit. Lấy nguyên trạng, chỉ đổi tên file, từ
https://huggingface.co/zzasdf/viet_iter3_pseudo_label, bản `e827965a37aab92a4455566fac49c0e80a23afef`:

| File ở đây | File gốc |
| --- | --- |
| `encoder.int8.onnx` | `exp/encoder-epoch-12-avg-8.int8.onnx` |
| `decoder.int8.onnx` | `exp/decoder-epoch-12-avg-8.int8.onnx` |
| `joiner.int8.onnx` | `exp/joiner-epoch-12-avg-8.int8.onnx` |
| `tokens.txt` | `data/Vietnam_bpe_2000_new/tokens.txt` |

Giấy phép: Apache-2.0, toàn văn ở `LICENSE.txt`.

Đổi mô hình thì cập nhật `../model.json` (dung lượng, SHA-256) và đổi `id`: máy đã cài sẽ tự tải bản mới rồi xóa bản cũ.
