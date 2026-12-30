import json, sys, random, statistics as st, glob, bisect
random.seed(7)
meta = json.load(open(sys.argv[1]))
pz = {}
for f in sys.argv[2:]: pz.update(json.load(open(f)))
def auc(a, b):
    b = sorted(b); s = 0
    for x in a: s += (bisect.bisect_left(b, x) + bisect.bisect_right(b, x)) / 2
    return s / (len(a) * len(b))
def q(v, p): v = sorted(v); return v[min(len(v) - 1, int(p * len(v)))]
for W in (1.5, 2.5):
    chap, ctrl, chapn, ctrln = [], [], [], []
    ratios = []
    per = []
    for m in meta:
        if m['speaker'] != 'single' or m['id'] not in pz: continue
        P = [(a, b) for a, b in pz[m['id']]['pauses'] if b - a >= 0.2]
        if len(P) < 40: continue
        D = pz[m['id']]['duration']
        starts = [a for a, b in P]
        def longest(t):
            best = 0
            i = bisect.bisect_left(starts, t - W - 30)
            while i < len(P) and P[i][0] < t + W:
                a, b = P[i]
                if b > t - W: best = max(best, b - a)
                i += 1
            return best
        med = st.median(b - a for a, b in P)
        T = [t for t in m['chapters'] if 8 < t < D - 8]
        if not T: continue
        C = [longest(t) for t in T]
        far = [((a + b) / 2) for a, b in P if all(abs((a + b) / 2 - t) > 8 for t in m['chapters']) and 8 < a < D - 8]
        if len(far) < 30: continue
        R = [longest(random.choice(far) + random.uniform(-1, 1)) for _ in range(len(T) * 12)]
        chap += C; ctrl += R
        chapn += [c / med for c in C]; ctrln += [c / med for c in R]
        # xếp hạng: quãng dừng ở chỗ sang chương dài hơn bao nhiêu phần trăm quãng khác của chính người đó
        allp = sorted(b - a for a, b in P)
        per += [bisect.bisect_left(allp, c) / len(allp) for c in C]
    print(f'cua so ±{W}s  chuong {len(chap)}, doi chung {len(ctrl)}')
    print('  quang dung dai nhat (giay) o cho sang chuong: trung vi %.2f  p25 %.2f p75 %.2f | cho khac: trung vi %.2f p25 %.2f p75 %.2f' % (q(chap,.5),q(chap,.25),q(chap,.75),q(ctrl,.5),q(ctrl,.25),q(ctrl,.75)))
    print('  so voi quang dung thuong cua nguoi noi: chuong x%.1f, cho khac x%.1f' % (q(chapn,.5), q(ctrln,.5)))
    print('  AUC giay %.3f, AUC chuan hoa theo nguoi noi %.3f' % (auc(chap, ctrl), auc(chapn, ctrln)))
    print('  hang phan vi trong chinh nguoi do: trung vi %.2f, ti le >0.9: %.2f, >0.95: %.2f, >0.98: %.2f' % (q(per,.5), sum(x>.9 for x in per)/len(per), sum(x>.95 for x in per)/len(per), sum(x>.98 for x in per)/len(per)))
    for k in (1.5, 2, 2.5, 3, 4):
        print('   nguong x%.1f: bat duoc %.0f%% cho sang chuong, bao nham o %.0f%% cho khac' % (k, 100*sum(x>=k for x in chapn)/len(chapn), 100*sum(x>=k for x in ctrln)/len(ctrln)))
