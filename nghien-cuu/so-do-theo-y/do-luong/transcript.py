"""Câu nhận dạng của app + quãng dừng -> bản ghi. old: nối bằng dấu cách như app đang làm; new: giữ chỗ nghỉ lâu bằng xuống dòng / dòng trống."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import json, statistics as st
D = LAB + 'vitalk/'
def fmt(t): t = ' '.join(t.split()); t = t[:1].upper() + t[1:]; return t if t[-1:] in '.!?…' else t + '.'
def load(vid): return json.load(open(D + f'sent-{vid}.json'))
def old_text(vid): return ' '.join(fmt(s['text']) for s in load(vid) if s['text'].strip())
def new_text(vid):
    import sys
    if THU not in sys.path: sys.path.insert(0, THU)
    from app.textutil import join_utterances
    return join_utterances([(fmt(s['text']), s['gap']) for s in load(vid) if s['text'].strip()])
