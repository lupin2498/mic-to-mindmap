"""Bộ thử chia ý: chi phí từ vựng (Utiyama & Isahara 2001) + bằng chứng ở từng ranh giới, giải bằng quy hoạch động.
Dùng đúng phần tách từ của app (app/textutil.py)."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, math, json, random
sys.path.insert(0, APP)
from app.textutil import tokenize, segment, STOPWORDS, GENERIC

def words_of(text, stem=0, bigram=False, generic=True):
    w, f = segment(tokenize(text))
    out = []
    prev = None
    for a, flag in zip(w, f):
        if not flag or (not generic and a in GENERIC):
            prev = None
            continue
        b = a
        if stem and ' ' not in a and a.isascii() and len(a) > stem: b = a[:stem]
        out.append(b)
        if bigram and prev is not None: out.append(prev + '_' + b)
        prev = b
    return out

def seg_costs(units, vocab, cap=400, smooth=1.0):
    """cost[i][j-i]: chi phí từ vựng của đoạn units[i:j+1]"""
    n = len(units)
    out = []
    for i in range(n):
        freq = {}; total = 0; acc = 0.0; row = []
        for j in range(i, min(n, i + cap)):
            for w in units[j]:
                f = freq.get(w, 0)
                acc += (f + 1) * math.log(f + 1 + smooth) - (f * math.log(f + smooth) if f else 0.0)
                freq[w] = f + 1
                total += 1
            row.append(total * math.log(total + vocab * smooth) - acc if total else 0.0)
        out.append(row)
    return out

def dp(costs, prior, n):
    """prior[i]: chi phí đặt ranh giới trước câu i (i >= 1). Trả về danh sách vị trí bắt đầu đoạn (trừ 0)."""
    best = [0.0] + [float('inf')] * n
    back = [0] * (n + 1)
    for i in range(n):
        base = best[i] + (prior[i] if i else 0.0)
        for k, c in enumerate(costs[i]):
            v = base + c
            if v < best[i + k + 1] - 1e-12:
                best[i + k + 1] = v; back[i + k + 1] = i
    cuts = []; j = n
    while j > 0:
        i = back[j]
        if i > 0: cuts.append(i)
        j = i
    return cuts[::-1]

def dp_k(costs, prior, n, kmax):
    """tốt nhất cho từng số đoạn 1..kmax -> {k: cuts}"""
    INF = float('inf')
    best = [[INF] * (n + 1) for _ in range(kmax + 1)]
    back = [[0] * (n + 1) for _ in range(kmax + 1)]
    best[0][0] = 0.0
    for k in range(1, kmax + 1):
        for i in range(n):
            if best[k - 1][i] == INF: continue
            base = best[k - 1][i] + (prior[i] if i else 0.0)
            bk, bb = best[k], back[k]
            for d, c in enumerate(costs[i]):
                v = base + c
                if v < bk[i + d + 1] - 1e-12: bk[i + d + 1] = v; bb[i + d + 1] = i
    res = {}
    for k in range(1, kmax + 1):
        if best[k][n] == INF: continue
        cuts = []; j = n; kk = k
        while kk > 0:
            i = back[kk][j]
            if i > 0: cuts.append(i)
            j = i; kk -= 1
        res[k] = (best[k][n], cuts[::-1])
    return res

# ---------------------------------------------------------------- chấm điểm
def seg_ids(cuts, n):
    s = set(cuts); out = []; c = 0
    for i in range(n):
        if i in s: c += 1
        out.append(c)
    return out
def pk_wd(ref, hyp, n):
    m = len(ref) + 1
    k = max(1, int(round(n / m / 2)))
    r, h = seg_ids(ref, n), seg_ids(hyp, n)
    if n - k <= 0: return 0.0, 0.0
    p = w = 0
    for i in range(n - k):
        p += (r[i] == r[i + k]) != (h[i] == h[i + k])
        w += (r[i + k] - r[i]) != (h[i + k] - h[i])
    return p / (n - k), w / (n - k)
def f1(ref, hyp, tol=0):
    used = set(); tp = 0
    for h in hyp:
        cand = [r for r in ref if abs(r - h) <= tol and r not in used]
        if cand:
            used.add(min(cand, key=lambda r: abs(r - h))); tp += 1
    return tp, len(hyp), len(ref)
class Score:
    def __init__(self): self.p = self.w = 0.0; self.n = 0; self.c0 = [0, 0, 0]; self.c1 = [0, 0, 0]; self.segs = [0, 0]
    def add(self, ref, hyp, n):
        p, w = pk_wd(ref, hyp, n); self.p += p; self.w += w; self.n += 1
        for i, v in enumerate(f1(ref, hyp)): self.c0[i] += v
        for i, v in enumerate(f1(ref, hyp, 1)): self.c1[i] += v
        self.segs[0] += len(hyp) + 1; self.segs[1] += len(ref) + 1
    def __str__(self):
        def f(c): return 2 * c[0] / max(1, c[1] + c[2])
        return 'Pk %.3f WD %.3f F1 %.3f F1±1 %.3f  so doan %.1f/%.1f' % (self.p / self.n, self.w / self.n, f(self.c0), f(self.c1), self.segs[0] / self.n, self.segs[1] / self.n)
