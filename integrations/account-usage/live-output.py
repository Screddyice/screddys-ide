"""Local Grok completion counts over eight seconds and remote Claude rate stream."""
import json,os,subprocess,threading,time,tempfile,collections
from pathlib import Path
home=Path.home()
root=home/'.local/state/account-usage'
prefix=b'debug @anysphere/agent: Setting token details for client token ring '
def save(name,stamp,rate):
    with tempfile.NamedTemporaryFile(dir=root,delete=False,mode='w') as f:
        json.dump(rate if isinstance(rate,list) else dict(at=stamp,rate=rate),f)
    os.replace(f.name,root/('.rate-'+name))
def count(line):
    if not line.startswith(prefix):return 0
    try:
        d=json.loads(line[len(prefix):])
        n=d['outputTokens']
        if d['loop']=='local_loop' and type(n)==int and 0<n<=1000000:return n
    except (ValueError,KeyError,TypeError):pass
    return 0
def grok(folder,name):
    # Follow appended records only. Never persist text or scan the session archive.
    offsets={}
    window=collections.deque()
    start=time.time()
    while True:
        try:
            now=time.time()
            if now-start<0:start=now
            if now-start<2 or int(now-start)%10<2:
                files=sorted(folder.glob('daemon-*.log'),key=lambda p:p.stat().st_mtime,reverse=True)[:24]
                offsets={p:offsets.get(p,0 if p.stat().st_birthtime>=start else p.stat().st_size) for p in files}
            for p,pos in list(offsets.items()):
                stat=p.stat()
                if stat.st_size==pos:continue
                if stat.st_size<pos or stat.st_mtime<now-8 or stat.st_size-pos>4194304:
                    offsets[p]=stat.st_size
                    continue
                with p.open('rb') as f:
                    f.seek(pos)
                    data=f.read(4194304)
                size=data.rfind(b'\n')+1
                offsets[p]=pos+size
                n=sum(map(count,data[:size].splitlines()))
                if n:window.append((stat.st_mtime,n))
            while window and now-window[0][0]>=8:window.popleft()
            if window:save(name,now,sum(n for t,n in window if 0<=now-t<8)/8)
        except OSError:pass
        time.sleep(1)
def claude():
    while True:
        try:
            key=(root/'.claude-personal-cloud').read_text().strip()
            with subprocess.Popen(['/usr/bin/ssh','-T','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oServerAliveInterval=10','-oServerAliveCountMax=2','-oConnectTimeout=6','src','/usr/bin/python3 -I -B -u /opt/claude-counts/stream.py'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL) as proc:
                for line in proc.stdout:
                    obj=json.loads(line)
                    if key in obj:
                        stamp,rate=obj[key]
                        if 0<=time.time()-stamp<8 and 0<rate<1e6:save('claude',stamp,rate)
        except (OSError,ValueError,TypeError):pass
        time.sleep(15)
if __name__=='__main__':
    os.umask(0o077)
    for d,n in [(home/'.grok','team'),(home/'.grok/profiles/personal','personal')]:
        threading.Thread(target=grok,args=(d/'agent-host/daemon-logs','grok-'+n),daemon=True).start()
    import runpy
    follow=runpy.run_path(str(Path(__file__).with_name("local_output.py")))["follow"]
    threading.Thread(target=follow,args=(save,),daemon=True).start()
    claude()
