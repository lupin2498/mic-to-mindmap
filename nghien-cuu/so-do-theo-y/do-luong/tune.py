"""Đo cách chia ý của bản thử (app/outline.py) trên bài nói tiếng Anh có mốc chương và quãng dừng thật.
python3 -I tune.py <số chế độ>   Dùng lại bảng giá từ vựng đã tính nên thử nhiều trọng số rất nhanh."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, os, json, math, statistics as st, random, time
sys.path[:0] = [THU, HERE]
from app import outline as O
from app.textutil import Sentence
import ytpause, seglab
def levels(gap, long=2.0, mid=1.4, floor_long=0.5, floor_mid=0.3):
    known = [g for g in gap if g is not None]
    med = max(0.1, st.median(known)) if known else 1
    out = []
    for g in gap:
        if g is None: out.append(0)
        elif g >= max(floor_long, long * med): out.append(2)
        elif g >= max(floor_mid, mid * med): out.append(1)
        else: out.append(0)
    return out
class Doc: pass
def prepare(talks):
    docs = []
    for t in talks:
        if t['n'] < 12 or sum(t['new']) < 2 or sum(g is not None for g in t['gap']) < 0.6 * t['n']: continue
        d = Doc(); d.id = t['id']; d.n = t['n']; d.ref = [i for i, x in enumerate(t['new']) if x]
        d.sent = [Sentence(i, s) for i, s in enumerate(t['text'])]
        d.costs, d.log = O.topic_costs([O.cohesion_words(s) for s in d.sent])
        d.cues = [O.cue_of(O.bare_words(s.text)) for s in d.sent]
        d.gap = t['gap']; d.titles = t['titles']; d.dur = t['dur']; d.channel = t['channel']
        docs.append(d)
    return docs
def run(docs, w, gaps=True, cues=True, k=None, lv=None, graded=None):
    old = dict(O.WEIGHTS); O.WEIGHTS.update(w); S = seglab.Score()
    for d in docs:
        g = levels(d.gap, **(lv or {})) if gaps else [0] * d.n
        price = O.boundary_prices(g, d.cues if cues else [''] * d.n, d.log)
        if graded:
            known = [x for x in d.gap if x is not None]; med = max(0.1, st.median(known))
            for i in range(1, d.n):
                if d.gap[i] is not None: price[i] -= int(O.UNIT * graded(d.gap[i] / med))
        cuts = O.best_split(d.costs, price) if k is None else O.best_split_into(d.costs, price, k(d))
        S.add(d.ref, [c for c in cuts if c], d.n)
    O.WEIGHTS.clear(); O.WEIGHTS.update(old)
    return S
if __name__ == '__main__':
    t0 = time.time()
    docs = prepare(ytpause.load())
    print(len(docs), 'bai,', '%.1f gio,' % (sum(d.dur for d in docs) / 3600), sum(d.n for d in docs), 'cau,', sum(len(d.ref) for d in docs), 'lan sang chuong; chuan bi %.0fs' % (time.time() - t0))
    from collections import Counter
    a, b = Counter(), Counter()
    for d in docs:
        for i in range(1, d.n): (a if i in set(d.ref) else b)[d.cues[i]] += 1
    A, B = sum(a.values()), sum(b.values())
    for c in ('open', 'shift', 'item', 'cont', ''): print('  %-6s mo chuong %.1f%%  khac %.1f%%  log-odds %+.2f' % (c or 'khong', 100*a[c]/A, 100*b[c]/B, math.log((a[c]+.5)/(A+1) / ((b[c]+.5)/(B+1)))))
    a, b = Counter(), Counter()
    for d in docs:
        g = levels(d.gap)
        for i in range(1, d.n): (a if i in set(d.ref) else b)[g[i]] += 1
    for c in (2, 1, 0): print('  quang dung muc %d: mo chuong %.1f%%  khac %.1f%%  log-odds %+.2f' % (c, 100*a[c]/A, 100*b[c]/B, math.log((a[c]+.5)/(A+1) / ((b[c]+.5)/(B+1)))))
    for split in (1.0, 1.25, 1.5, 1.75):
        print('split', split)
        print('   chi tu ngu          ', run(docs, {'split': split}, False, False))
        print('   + loi dan           ', run(docs, {'split': split}, False, True))
        print('   + quang dung        ', run(docs, {'split': split}, True, False))
        print('   + ca hai            ', run(docs, {'split': split}, True, True))
    print('%.0fs' % (time.time() - t0))
