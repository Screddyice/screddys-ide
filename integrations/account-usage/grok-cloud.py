"""Local observer. No prompt, tool data, transcript, or session ID is written."""
import hashlib,json,os,re,subprocess,tempfile,threading,time
from pathlib import Path
HOME=Path.home()
ROOT=HOME/'.local/state/account-usage'
CLI=HOME/'.grok/bin/grok'
PROFILES={'personal':HOME/'.grok/profiles/personal','team':HOME/'.grok'}
def query(profile,*args):
    p=subprocess.run([str(CLI),*args],env=dict(os.environ,GROK_HOME=str(PROFILES[profile])),
        stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=14,check=True)
    return p.stdout
def identity(profile):
    info=json.loads(query(profile,'whoami','--format','json'))
    if not info.get('isAuthenticated'):raise ValueError()
    return hashlib.sha256(str(info['userInfo']['userId']).encode()).hexdigest()
def eligible(r):
    if r.get('isArchived') or r.get('isKilled') or not re.fullmatch(r'bc-[0-9a-f-]{36}',r.get('bcId','')):return False
    return not re.search(r'rs[-_ ]?21|blurt|confidential|medical|patient|health|customer|client work', ' '.join(str(r.get(k,'')) for k in ('repoUrl','name','branchName')),re.I)
def latest(rows,encode):
    # A completed step includes multiple AI messages since the latest user input.
    tokens=0
    duration=None
    key=None
    for x in rows:
        if x.get('type')=='MESSAGE_TYPE_HUMAN':
            tokens=0
            duration=None
            key=x.get('bubbleId') or x.get('serverBubbleId')
        elif x.get('type')=='MESSAGE_TYPE_AI' and not x.get('isSimulatedMsg'):
            text=x.get('text')
            if isinstance(text,str) and text:tokens+=len(encode(text))
            duration=x.get('stepDurationMs')
    return key,tokens,duration
def measure(rows,encode,before,now,finished):
    key,n,ms=latest(rows,encode)
    sample=None
    if finished:
        if n and isinstance(ms,(float,int)) and ms>0:sample=n*1000/ms
    elif before and key and before[0]==key and 0<now-before[2]<=15 and n>before[1]:
        sample=(n-before[1])/(now-before[2])
    return (key,n,now),sample
def save(profile,payload):
    with tempfile.NamedTemporaryFile(dir=ROOT,mode='w',delete=False) as f:json.dump(payload,f)
    os.replace(f.name,ROOT/('.grok-cloud-'+profile))
def tick(profile,encode,state,pin):
    if identity(profile)!=pin:raise ValueError()
    rows=[json.loads(s) for s in query(profile,'cloud','list','--limit','25').splitlines() if s.strip()]
    now=time.time()
    active=0
    for r in rows:
        if not eligible(r):continue
        bid=r['bcId']
        finished=r['status']=='FINISHED'
        stamp=r['updatedAtMs']/1000
        if finished:
            if not -2<=now-stamp<22:continue
        elif r['status']=='RUNNING':active+=1
        else:continue
        item=state.setdefault(bid,{})
        if item.get('done')==stamp:continue
        try:
            data=json.loads(query(profile,'cloud','transcript','--format','json',bid))
            item['baseline'],speed=measure(data['conversation'],encode,item.get('baseline'),time.time(),finished)
            if finished:item.pop('sample',None)
            if speed and 0<speed<1e5:
                item['sample']=(stamp if finished else time.time(),speed,finished)
                if finished:item['done']=stamp
        except (ValueError,TypeError,KeyError,subprocess.SubprocessError):continue
        item['seen']=time.time()
    now=time.time()
    for bid,item in list(state.items()):
        if now-item.get('seen',0)>50:del state[bid]
    samples=[v['sample'] for v in state.values() if 'sample' in v]
    # Keep final averages apart from live increments and expire at the original event time.
    result={'checked':now,'active':active}
    for kind,ttl in [('live',10),('recent',22)]:
        points=[(at,speed) for at,speed,done in samples if done==(kind=='recent') and -2<=now-at<ttl]
        if points:result[kind]=dict(at=max(at for at,_ in points),rate=round(sum(v for _,v in points),2))
    save(profile,result)
    return active
def loop(profile,encode):
    pin=(ROOT/('.grok-cloud-'+profile+'-pin')).read_text().strip()
    state={}
    delay=8
    while True:
        try:
            active=tick(profile,encode,state,pin)
            delay=2 if active else 8
        except Exception:
            state.clear()
            delay=min(180,delay*2)
        time.sleep(delay)
if __name__=='__main__':
    os.umask(0o077)
    import tiktoken
    os.environ['TIKTOKEN_CACHE_DIR']=str(Path(__file__).resolve().parent/'cache')
    encode=tiktoken.get_encoding('o200k_base').encode_ordinary
    workers=[threading.Thread(target=loop,args=(profile,encode),daemon=True) for profile in PROFILES]
    for w in workers:w.start()
    while all(w.is_alive() for w in workers):time.sleep(5)
