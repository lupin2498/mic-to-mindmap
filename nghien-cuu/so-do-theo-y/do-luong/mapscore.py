"""Chấm sơ đồ theo mục lục chương thật: python3 mapscore.py mq-old.json mq-new.json ..."""
import json, sys, re, random
from collections import Counter
STOP = set('the a an of and to in on for with your you how what why is are it this that my our we i from at by vs intro introduction conclusion outro part chapter'.split())
def stem(w): return re.sub(r'(ing|ed|es|s|ion|er)$', '', w) if len(w) > 4 else w
def words(t): return {stem(w) for w in re.findall(r"[a-z0-9']+", t.lower()) if w not in STOP and len(w) > 1}
def run(path):
    R = json.load(open(path)); same = pairs = cov = 0; spread = []; order = [0, 0]; name = [0, 0]; nb = nl = 0; covs = []; chance = 0; anyname = [0, 0]
    rnd = random.Random(3)
    for r in R:
        B = [b for b in r['branches'] if not b['special']]
        got = set(); allp = []
        for b in B:
            L = [(p, c) for _, p, c in b['leaves']]
            nb += 1; nl += len(L); got |= {c for _, c in L}
            for i in range(len(L)):
                for j in range(i): pairs += 1; same += L[i][1] == L[j][1]
            if len(L) > 1: spread.append((max(p for p, _ in L) - min(p for p, _ in L)) / r['words'])
        for b in r['branches']:       # phủ chương: tính cả nhánh mở đầu, kết luận
            if b['title'] in ('Introduction', 'Wrap-up', 'Mở đầu', 'Kết luận'): got |= {c for _, _, c in b['leaves']}
        covs.append(len(got) / r['chapters'])
        first = [sorted(p for _, p, _ in b['leaves'])[len(b['leaves']) // 2] for b in B if b['leaves']]
        for x, y in zip(first, first[1:]): order[0] += y > x; order[1] += 1
        if len(r['titles']) == r['chapters']:
            for b in B:
                if not b['leaves']: continue
                c = Counter(c for _, _, c in b['leaves']).most_common(1)[0][0]
                w = words(b['title']); name[1] += 1; name[0] += bool(w & words(r['titles'][c]))
                anyname[1] += 1; anyname[0] += any(w & words(t) for t in r['titles'])
    print('%-18s %d bai, %d nhanh, %d y con | hai y con cung nhanh thuoc cung chuong: %.0f%% | mot nhanh trai rong %.0f%% bai (trung vi %.0f%%) | nhanh dung thu tu noi: %.0f%% | chuong co mat tren so do: %.0f%% | ten nhanh trung tu voi ten chuong do: %.0f%% (%d/%d), voi chuong bat ky: %.0f%%' % (
        path, len(R), nb, nl, 100 * same / pairs, 100 * sum(spread) / len(spread), 100 * sorted(spread)[len(spread) // 2], 100 * order[0] / order[1], 100 * sum(covs) / len(covs), 100 * name[0] / max(1, name[1]), name[0], name[1], 100 * anyname[0] / max(1, anyname[1])))
for p in sys.argv[1:]: run(p)
