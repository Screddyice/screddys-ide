#!/opt/homebrew/bin/python3 -I
"""Fetch account activity using the signed-in CLI. Never infer cloud-only counts."""
import hashlib, json, os, signal, subprocess, sys, tempfile
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

os.umask(0o077)
root = Path.home()/'.local/state/account-usage'
root.mkdir(exist_ok=True, parents=True)
pin = root/'.codex-personal-identity'
def rpc(i, method, params):
    print(json.dumps(dict(id=i, method=method, params=params)), file=p.stdin, flush=True)
    for line in p.stdout:
        msg=json.loads(line)
        if msg.get('id') == i:
            if 'error' in msg:
                raise RuntimeError('Codex usage read unavailable')
            return msg['result']
    raise RuntimeError('Codex closed')

def identity(i):
    a=rpc(i,'account/read',{}).get('account') or {}
    if a.get('type')!='chatgpt' or not a.get('email') or a.get('workspaceName') or a.get('planType') not in ('prolite','pro','plus','free'):
        raise RuntimeError('Expected an individual Codex plan')
    return hashlib.sha256(a['email'].lower().encode()).hexdigest()

def summarize(rows,today):
    first=today.replace(day=1)
    days={}
    for item in rows:
        day=date.fromisoformat(item['startDate'])
        n=item['tokens']
        if type(n)!=int or n<0 or day in days:
            raise ValueError('Invalid daily usage')
        if first<=day<=today:
            days[day]=n
    if not days:
        raise ValueError('No reported days this month')
    return (sum(days.values()),f'{first}/{max(days)}')

if __name__=='__main__':
    def timeout(*_):
        raise TimeoutError('Codex usage read timed out')
    signal.signal(signal.SIGALRM,timeout)
    p=subprocess.Popen(['/opt/homebrew/bin/codex','app-server'],stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,cwd=root)
    signal.alarm(40)
    try:
        rpc(1,'initialize',dict(clientInfo=dict(name='account_usage',title='Account Usage',version='1.0'),capabilities=dict(experimentalApi=True)))
        print(json.dumps({'method':'initialized'}),file=p.stdin,flush=True)
        key=identity(2)
        if sys.argv[1:]==['--bind-personal']:
            with pin.open('x') as f: f.write(key)
        if key!=pin.read_text():
            raise RuntimeError('Different signed-in Codex account')
        rows=rpc(3,'account/usage/read',{})['dailyUsageBuckets']
        if identity(4)!=key:
            raise RuntimeError('Account changed')
    finally:
        signal.alarm(0)
        p.terminate()
        try: p.wait(timeout=4)
        except subprocess.TimeoutExpired: p.kill();p.wait()
    now=datetime.now(ZoneInfo('America/Los_Angeles'))
    n,period=summarize(rows,now.date())
    record=dict(account='codex-personal',unit='tokens',value=n,period=period,observed=now.isoformat(timespec='seconds'))
    with tempfile.NamedTemporaryFile(dir=root,mode='w',delete=False) as tmp:
        json.dump(record,tmp)
    os.replace(tmp.name,root/'codex-personal-tokens.json')
    print(period,n)
