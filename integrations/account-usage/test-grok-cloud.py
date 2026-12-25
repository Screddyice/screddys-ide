import runpy, unittest
from pathlib import Path
lib=runpy.run_path(str(Path(__file__).with_name('grok-cloud.py')))
def user(i):return {'type':'MESSAGE_TYPE_HUMAN','text':'ignore','bubbleId':i}
def reply(s,ms=None):return {'type':'MESSAGE_TYPE_AI','text':s,'thinking':'ignore','toolResults':['ignore'],'stepDurationMs':ms}
class TestRates(unittest.TestCase):
 def test_scope(self):
    rows=[user(1),reply('old'),user(2),reply('a'),reply('bc',1000)]
    self.assertEqual(lib['latest'](rows,list),(2,3,1000))
    self.assertEqual(lib['measure'](rows,list,None,100,True)[1],3)
 def test_live(self):
    f=lib['measure']
    base,v=f([user(1),reply('first')],list,None,1,False)
    self.assertIsNone(v)
    for key,t,expected in [(1,3,1),(1,20,None),(2,3,None)]:
        self.assertEqual(f([user(key),reply('firstab')],list,base,t,False)[1],expected)
 def test_privacy(self):
    for name in ['rs21','Blurt','confidential']:
        self.assertFalse(lib['eligible'](dict(name=name,bcId='bc-'+'a'*36)))
if __name__=='__main__':unittest.main()
