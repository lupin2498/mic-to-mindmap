"""Quãng dừng trước từng câu trên lời nói thật, câu nào mở chương mới. Dùng kết quả khớp chữ-tiếng (align-*.json) và quãng im lặng (pauses-*.json)."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import json, glob, bisect, statistics as st, math, random, sys
P = LAB + 'pause/'
def load():
    meta = {}
    for f in sorted(glob.glob(P + 'meta-*.json')):
        for m in json.load(open(f)): meta[m['id']] = m
    al, pz = {}, {}
    for f in glob.glob(P + 'align-*.json'):
        try: al.update(json.load(open(f)))
        except Exception: pass
    for f in glob.glob(P + 'pauses-*.json'): pz.update(json.load(open(f)))
    talks = []
    for vid, a in al.items():
        m = meta[vid]
        if a['match'] < 0.6 or vid not in pz: continue
        P2 = pz[vid]['pauses']; starts = [x for x, _ in P2]
        n = len(m['ref']); bins = m['bin'].replace('|=', '')
        gap = [None] * n
        rows = a['rows']
        for i in range(1, n):
            if rows[i] is None: continue
            # câu trước gần nhất có mốc
            j = i - 1
            if rows[j] is None: continue
            end = rows[j][2] + 0.3 * rows[j][3]            # cộng phần từ cuối câu chưa khớp
            begin = rows[i][0] - 0.3 * rows[i][1]
            if rows[j][3] > 3 or rows[i][1] > 3: continue    # thiếu quá nhiều từ ở mép: không tin mốc
            lo, hi = min(end, begin) - 0.25, max(end, begin) + 0.25
            best = 0.0
            k = max(0, bisect.bisect_left(starts, lo - 20))
            while k < len(P2) and P2[k][0] < hi:
                s, e = P2[k]
                if e > lo: best = max(best, e - s)
                k += 1
            gap[i] = best
        talks.append({'id': vid, 'text': m['ref'], 'new': [i > 0 and bins[i] == '1' for i in range(n)], 'gap': gap, 'n': n, 'dur': m['duration'], 'titles': m['titles'], 'match': a['match'], 'channel': m['channel']})
    return talks
def auc(a, b):
    b = sorted(b); s = 0
    for x in a: s += (bisect.bisect_left(b, x) + bisect.bisect_right(b, x)) / 2
    return s / (len(a) * len(b))
def q(v, p): v = sorted(v); return v[min(len(v) - 1, int(p * len(v)))]
if __name__ == '__main__':
    T = load()
    A, B, An, Bn, Ar, Br, Az, Bz = [[] for _ in range(8)]
    known = tot = 0
    for t in T:
        g = [x for x in t['gap'] if x is not None]
        tot += t['n'] - 1; known += len(g)
        if len(g) < 20: continue
        med = max(0.1, st.median(g)); srt = sorted(g)
        lg = [math.log(x + 0.1) for x in g]; mu, sd = st.mean(lg), st.pstdev(lg) or 1
        for x, new in zip(t['gap'], t['new']):
            if x is None: continue
            rank = (bisect.bisect_left(srt, x) + bisect.bisect_right(srt, x)) / 2 / len(srt)
            (A if new else B).append(x); (An if new else Bn).append(x / med); (Ar if new else Br).append(rank)
            (Az if new else Bz).append((math.log(x + 0.1) - mu) / sd)
    print(len(T), 'bai noi,', sum(t['dur'] for t in T) / 3600, 'gio; biet quang dung cua', known, '/', tot, 'cau')
    print('truoc cau MO CHUONG: %d cau, trung vi %.2fs (p25 %.2f, p75 %.2f) | truoc cau KHAC: %d, trung vi %.2fs (p25 %.2f, p75 %.2f)' % (len(A), q(A,.5), q(A,.25), q(A,.75), len(B), q(B,.5), q(B,.25), q(B,.75)))
    print('gap may lan binh thuong: %.2f vs %.2f' % (q(An,.5), q(Bn,.5)))
    print('AUC: giay %.3f | chia trung vi %.3f | thu hang %.3f | z cua log %.3f' % (auc(A,B), auc(An,Bn), auc(Ar,Br), auc(Az,Bz)))
    pr = len(A) / (len(A) + len(B))
    for name, X, Y, ks in (('x trung vi', An, Bn, (1.25, 1.5, 2, 2.5, 3, 4)), ('giay', A, B, (0.5, 0.7, 0.9, 1.2, 1.5, 2)), ('thu hang', Ar, Br, (.7, .8, .85, .9, .95))):
        for k in ks:
            tp = sum(x >= k for x in X); fp = sum(x >= k for x in Y)
            print('  %-10s >= %-4s: bat %.0f%% cho sang chuong, %.0f%% cho khac cung vuot; trong cac cho vuot %.0f%% la sang chuong (goc %.0f%%); ti le %.1f lan' % (name, k, 100*tp/len(X), 100*fp/len(Y), 100*tp/max(1,tp+fp), 100*pr, (tp/len(X))/max(1e-9, fp/len(Y))))
