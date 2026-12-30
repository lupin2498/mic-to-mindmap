import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
# nghe -> chu co moc thoi gian (CTC tham lam) -> khop voi ban go lai -> moc dau/cuoi tung cau
# python3 -I align.py <meta.json> <out.json> <part> <parts> [gioi han giay moi video]
import json, sys, subprocess, numpy as np, onnxruntime as ort, re, difflib, time
meta, outf, part, parts = json.load(open(sys.argv[1])), sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
M = LAB + 'w2v/'
vocab = {v: k for k, v in json.load(open(M + 'vocab.json')).items()}
so = ort.SessionOptions(); so.intra_op_num_threads = 1; so.inter_op_num_threads = 1
sess = ort.InferenceSession(M + 'model_quantized.onnx', so, providers=['CPUExecutionProvider'])
CH, PAD = 16000 * 16, 16000 * 2
def words_of(file):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True).stdout
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
    toks = []
    for a in range(0, len(x), CH):
        lo, hi = max(0, a - PAD), min(len(x), a + CH + PAD)
        s = x[lo:hi]
        if len(s) < 4000: continue
        s = (s - s.mean()) / np.sqrt(s.var() + 1e-7)
        lg = sess.run(None, {sess.get_inputs()[0].name: s[None]})[0][0]
        best = lg.argmax(-1)
        for t, k in enumerate(best):
            sec = (lo + t * 320 + 200) / 16000
            if a / 16000 <= sec < (a + CH) / 16000: toks.append((sec, int(k)))
    out, cur, prev = [], None, -1
    for sec, k in toks:
        c = vocab[k]
        if k != prev:
            if c == '|': 
                if cur: out.append(cur); cur = None
            elif len(c) == 1:
                if cur is None: cur = [c.lower(), sec, sec]
                else: cur[0] += c.lower(); cur[2] = sec
        elif c != '|' and len(c) == 1 and cur: cur[2] = sec
        prev = k
    if cur: out.append(cur)
    return out, len(x) / 16000
sel = [m for m in meta if m['speaker'] == 'single' and 5*60 <= m['duration'] <= 22*60 and len(m['chapters']) >= 4]
res = {}
t0 = time.time()
for m in sel[part::parts]:
    hyp, dur = words_of(m['file'])
    ref, sent = [], []
    for i, s in enumerate(m['ref']):
        for w in re.findall(r"[a-z']+", s.lower()): ref.append(w); sent.append(i)
    sm = difflib.SequenceMatcher(None, ref, [w[0] for w in hyp], autojunk=False)
    first, last, n = {}, {}, 0
    for a, b, size in sm.get_matching_blocks():
        for k in range(size):
            i = sent[a + k]; n += 1
            w = hyp[b + k]
            if i not in first: first[i] = [w[1], a + k]
            last[i] = [w[2], a + k]
    cnt = {}
    for i in sent: cnt[i] = cnt.get(i, 0) + 1
    start = {}
    for idx, i in enumerate(sent): start.setdefault(i, idx)
    rows = []
    for i in range(len(m['ref'])):
        if i in first:
            rows.append([round(first[i][0], 2), first[i][1] - start[i], round(last[i][0], 2), start[i] + cnt[i] - 1 - last[i][1], cnt[i]])
        else: rows.append(None)
    res[m['id']] = {'match': n / max(1, len(ref)), 'rows': rows, 'words': len(ref), 'dur': dur}
    json.dump(res, open(outf, 'w'))
    print(part, m['id'], round(n / max(1, len(ref)), 2), round(time.time() - t0), flush=True)
