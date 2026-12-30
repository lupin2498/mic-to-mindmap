"""In sơ đồ cũ và mới cạnh nhau: python3 compare.py <old|new> <id bài|tên mẫu test>..."""
import os, sys; HERE = os.path.dirname(os.path.abspath(__file__)); APP = os.path.abspath(os.environ.get('M2M_APP', HERE + '/../../..')); THU = os.path.abspath(os.environ.get('M2M_THU', APP)); LAB = os.environ.get('M2M_LAB', HERE + '/du-lieu').rstrip('/') + '/'
import sys, json
which = sys.argv[1]
ROOT = {'old': APP, 'new': THU}[which]
sys.path[:0] = [ROOT, HERE]
import transcript
from app.heuristic import analyze_heuristic
def show(node, d=0):
    print('   ' * d + ('- ' if d else '') + node['title'])
    for c in node['children']: show(c, d + 1)
for name in sys.argv[2:]:
    try: text = transcript.old_text(name) if which == 'old' else transcript.new_text(name)
    except FileNotFoundError:
        data = json.load(open(ROOT + '/tests/' + 'engine_cases.json')) if False else None
        raise
    print('=' * 8, which, name)
    show(analyze_heuristic(text)['mindmap'])
