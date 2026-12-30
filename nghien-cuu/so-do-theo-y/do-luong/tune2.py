"""Chỉnh trọng số chia ý trên nửa số bài tiếng Anh + văn bản tiếng Việt (tập dev); kiểm lại trên nửa còn lại. Bài tiếng Việt tôi tự đánh dấu chỉ để xem, không dùng để chỉnh.
python3 -I tune2.py [search]"""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json, math, random, statistics as st, time
import numpy as np
S0 = LAB
sys.path[:0] = [THU, HERE, HERE]
from app import outline as O, heuristic as H
from app.textutil import Sentence, analyze_sentences
import ytpause, seglab
from tune import levels
UNIT = O.UNIT
class D: pass
def mk(id, sents, ref, gap=None):
    H.classify(sents, []); d = D(); d.id = id; d.sent = sents; d.n = len(sents); d.ref = ref
    costs, d.log = O.topic_costs([O.cohesion_words(s) for s in sents])
    n = d.n; d.C = np.full((n, n), 1e15)
    for i, row in enumerate(costs): d.C[i, i:i + len(row)] = row
    d.words = np.array([len(s.text.split()) for s in sents]); cum = np.concatenate([[0], np.cumsum(d.words)])
    d.len = cum[1:][None, :] - cum[:-1][:, None]          # số từ của đoạn i..j
    d.cues = O.topic_cues(sents); d.gap = gap
    return d
def price(d, w, use_gap=True, use_cue=True):
    p = np.full(d.n, w['split'] * d.log)
    if use_gap and d.gap is not None:
        g = np.array(d.gap); p -= UNIT * (w['blank'] * (g == 2) + w['line'] * (g == 1))
    if use_cue:
        ev = np.array([sum(w.get(c, 0) for c in cs) for cs in d.cues], float); p -= UNIT * ev
        both = (ev[:-1] > 0) & (ev[1:] > 0); p[:-1] -= UNIT * .5 * both * ev[1:]
    p[0] = 0
    return p
def solve(d, w, k=None, lo=None, hi=None, **kw):
    p = price(d, w, **kw); n = d.n
    short = w.get('short', 0); target = w.get('least', 40)
    M = d.C + UNIT * short * np.clip(1 - d.len / target, 0, None) + p[:, None]
    def free():
        best = np.zeros(n + 1); back = np.zeros(n + 1, int)
        for e in range(1, n + 1):
            v = best[:e] + M[:e, e - 1]; i = int(v.argmin()); best[e] = v[i]; back[e] = i
        c = []; j = n
        while j > 0: j = back[j]; c.append(j)
        return c[::-1]
    def fixed(m):
        prev = np.full(n + 1, 1e18); prev[0] = 0; backs = []
        for _ in range(m):
            T = prev[:n, None] + M; T[np.tril_indices(n, -1)] = 1e18
            cur = np.full(n + 1, 1e18); b = T.argmin(0); cur[1:] = T[b, np.arange(n)]; backs.append(b); prev = cur
        c = []; j = n
        for b in reversed(backs): j = int(b[j - 1]); c.append(j)
        return c[::-1]
    if k: return fixed(min(k, n))
    c = free()
    if hi and len(c) > hi: c = fixed(min(hi, n))
    if lo and len(c) < lo: c = fixed(min(lo, n))
    return c
def english():
    out = []
    for t in ytpause.load():
        if t['n'] < 12 or sum(t['new']) < 2 or sum(g is not None for g in t['gap']) < .6 * t['n']: continue
        out.append(mk(t['id'], [Sentence(i, s) for i, s in enumerate(t['text'])], [i for i, x in enumerate(t['new']) if x], levels(t['gap'])))
    return out
def vietnamese(limit=150, split='dev', seed=5):
    rows = [json.loads(l) for l in open(S0 + f'vsmrc/data/{split}.jsonl', encoding='utf-8')]
    random.Random(seed).shuffle(rows); out = []
    for i, r in enumerate(rows):
        n = len(r['sentences']); ref = [j + 1 for j, l in enumerate(r['labels'][:-1]) if l]
        if not 14 <= n <= 120 or len(ref) < 2: continue
        out.append(mk(str(i), [Sentence(k, x) for k, x in enumerate(r['sentences'])], ref))
        if len(out) >= limit: break
    return out
def marked(which=1):
    import vigold
    out = []
    for vid, marks in (vigold.gold if which == 1 else json.load(open(HERE + '/moc-y-bo-2.json'))).items():
        import transcript
        sents = analyze_sentences(transcript.new_text(vid)); t = vigold.times(vid, sents)
        d = mk(vid, sents, [], [s.gap for s in sents]); d.t = t
        d.main = [x for x, l, _ in marks if l == 1]; d.all = [x for x, l, _ in marks]
        out.append(d)
    return out
def score(docs, w, k=None, lo=3, hi=8, **kw):
    s = seglab.Score()
    for d in docs: s.add(d.ref, [c for c in solve(d, w, (len(d.ref) + 1) if k == 'true' else k, lo, hi, **kw) if c], d.n)
    return s
def score_marked(docs, w, tol=8.0, lo=4, hi=8, **kw):
    hit = got = want = near = 0
    for d in docs:
        used = set()
        for c in solve(d, w, None, lo, hi, **kw)[1:]:
            got += 1; near += any(abs(d.t[c] - t) <= tol for t in d.all)
            m = [t for t in d.main if abs(d.t[c] - t) <= tol and t not in used]
            if m: used.add(min(m, key=lambda t: abs(d.t[c] - t))); hit += 1
        want += len(d.main)
    return 'moc lon %d/%d, cat %d (F1 %.2f), trung moc lon/nho %d' % (hit, want, got, 2 * hit / max(1, got + want), near)
W0 = {'split': 0.6, 'blank': 3.0, 'line': 1.5, 'main': 5.0, 'shift': 3.0, 'ask': 5.0, 'open': 3.0, 'sub': 0.0, 'agenda': -3.0, 'cont': -5.0, 'answer': -1.5, 'short': 12.0, 'least': 60}
def goal(s):
    """một con số để chỉnh: trung bình của F1 đúng câu, F1 lệch 1 câu và (1 - WindowDiff)"""
    g = lambda c: 2 * c[0] / max(1, c[1] + c[2]); return (g(s.c0) + g(s.c1) + (1 - s.w / s.n)) / 3
def loss(sets, w): return sum(m * goal(score(d, w)) for d, m in sets)
def search(sets, w, rounds=2, frozen=()):
    grid = {'split': (.75, 1.0, 1.25, 1.5, 2.0, 2.5), 'blank': (1, 2, 3, 4, 6, 8), 'line': (0, 1, 2, 3, 4), 'shift': (1, 2, 3, 4, 6, 8), 'open': (1, 2, 3, 4, 6), 'ask': (0, 2, 4, 6), 'main': (2, 4, 6, 8), 'sub': (-4, -2, 0, 2), 'cont': (-8, -6, -4, -2, 0), 'answer': (-4, -1.5, 0), 'short': (0, 2, 4, 8, 12), 'least': (25, 40, 60)}
    best = loss(sets, w)
    for _ in range(rounds):
        moved = False
        for key, vals in grid.items():
            if key in frozen: continue
            for v in vals:
                if v == w[key]: continue
                t = dict(w); t[key] = v; x = loss(sets, t)
                if x > best + 1e-4: best, w, moved = x, t, True
        if not moved: break
    return w, best
if __name__ == '__main__':
    t0 = time.time()
    en = english(); vi = vietnamese(120); mk4 = marked()
    print('%d bai Anh (%d cau, %d moc), %d bai viet Viet, %d bai noi Viet; %.0fs' % (len(en), sum(d.n for d in en), sum(len(d.ref) for d in en), len(vi), len(mk4), time.time() - t0))
    def show(name, w):
        print(name, {k: v for k, v in w.items()})
        print('   Anh: tu ngu', score(en, w, use_gap=False, use_cue=False)); print('   Anh: +loi dan', score(en, w, use_gap=False)); print('   Anh: +quang dung', score(en, w, use_cue=False)); print('   Anh: ca hai', score(en, w))
        print('   Viet viet:', score(vi, w)); print('   Viet noi, khong quang dung:', score_marked(mk4, w, use_gap=False)); print('   Viet noi, co quang dung  :', score_marked(mk4, w))
    show('hien tai', W0)
    if len(sys.argv) > 1:
        en.sort(key=lambda d: d.id); half = (en[::2], en[1::2]); vh = (vi[::2], vi[1::2])
        for a, b in ((0, 1), (1, 0)):
            w, v = search([(half[a], 1.0), (vh[a], 0.5)], dict(W0))
            print('chinh tren nua', a, '->', {k: x for k, x in w.items() if x != W0[k]}, '| nua kia: truoc', score(half[b], W0), '| sau', score(half[b], w), '| Viet viet truoc', score(vh[b], W0), 'sau', score(vh[b], w), '| noi Viet', score_marked(mk4, w), '%.0fs' % (time.time() - t0), flush=True)
