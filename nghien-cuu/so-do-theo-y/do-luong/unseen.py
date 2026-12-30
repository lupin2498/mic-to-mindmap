"""Chấm riêng các bài khớp xong sau khi đã chốt trọng số (chưa từng dùng để chỉnh)."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import json, glob, sys; sys.path.insert(0, HERE)
import tune2 as T
seen, late = set(), set()
for f in sorted(glob.glob(T.S0 + 'pause/align-00-*.json')):
    ids = list(json.load(open(f)))
    print(f[-6], len(ids))
    seen |= set(ids[:7]); late |= set(ids[7:])
en = T.english()
A, B = [d for d in en if d.id in seen], [d for d in en if d.id in late]
for name, docs in (('da dung de chinh', A), ('CHUA TUNG DUNG', B), ('tat ca', en)):
    print(name, len(docs), 'bai,', sum(d.n for d in docs), 'cau,', sum(len(d.ref) for d in docs), 'cho sang chuong')
    for label, kw in (('tu ngu', dict(use_gap=False, use_cue=False)), ('+loi dan', dict(use_gap=False)), ('+quang dung', dict(use_cue=False)), ('ca hai', {})):
        print('   %-12s' % label, T.score(docs, T.W0, **kw))
# may rủi: cùng số lát, cắt ngẫu nhiên / chia đều
import random, seglab
rnd = random.Random(1); s = seglab.Score(); e = seglab.Score()
for d in en:
    k = len(T.solve(d, T.W0, None, 3, 8)) - 1
    for _ in range(20): s.add(d.ref, sorted(rnd.sample(range(1, d.n), k)), d.n)
    e.add(d.ref, [round(d.n * (i + 1) / (k + 1)) for i in range(k)], d.n)
print('cat ngau nhien', s); print('chia deu', e)
