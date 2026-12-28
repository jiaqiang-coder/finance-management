"""Contract tests for Youyu account source data and reconciliation."""
from pathlib import Path
import tempfile, shutil, subprocess, os, urllib.request, urllib.error, json, time, secrets, sqlite3, socket

src=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as directory:
    app=Path(directory)/'app'
    shutil.copytree(src, app, ignore=shutil.ignore_patterns('.git','data','node_modules'))
    with socket.socket() as listener:
        listener.bind(('127.0.0.1',0))
        port=listener.getsockname()[1]
    base=f'http://127.0.0.1:{port}/app/fm'
    pw=secrets.token_urlsafe(24)
    env={**os.environ,'PORT':str(port),'APP_PASSWORD':pw}
    p=subprocess.Popen(['node','server.js'],cwd=app,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    cookie=None
    def call(path, data=None, expected=200, headers=None, auth=True):
        h={'Content-Type':'application/json'}
        if cookie and auth: h['Cookie']=cookie
        h.update(headers or {})
        request=urllib.request.Request(base+'/api/'+path,data=json.dumps(data).encode() if data is not None else None,headers=h)
        try:
            with urllib.request.urlopen(request,timeout=5) as r:
                assert r.status==expected,(path,r.status,expected)
                return json.loads(r.read()),r.headers
        except urllib.error.HTTPError as error:
            assert error.code==expected,(path,error.code,expected,error.read())
            return json.loads(error.read()),error.headers
    def row():
        return call('data-center')[0]['accounts'][0]
    def body(action, version, **kwargs):
        return {'action':action,'requestId':secrets.token_hex(16),'expectedVersion':version,'confirm':True,**kwargs}
    try:
        for attempt in range(100):
            try:
                call('session',expected=401,auth=False); break
            except OSError:
                if p.poll() is not None: raise RuntimeError('Application exited')
                time.sleep(.05)
        else: raise RuntimeError('Server not ready')
        call('data-center',expected=401,auth=False)
        _,headers=call('login',{'password':pw})
        cookie=headers['Set-Cookie'].split(';')[0]
        assert headers['X-Content-Type-Options']=='nosniff'
        assert headers['X-Frame-Options']=='DENY'
        assert call('data-center')[0]['accounts']==[]
        account=call('accounts',{'name':'Contract test bank','kind':'asset','category':'银行存款','currency':'CNY','valueCny':1234.56},expected=201)[0]['id']
        endpoint='data-center/accounts/'+str(account)
        initial=row()
        assert initial['can_reconcile'] and not initial['last_reconciled']
        metadata=body('metadata',initial['version'],institution='招商银行',ownerLabel='家庭')
        call(endpoint,metadata,expected=403,headers={'Origin':'https://example.invalid'})
        call(endpoint,metadata)
        assert row()['institution']=='招商银行' and row()['owner_label']=='家庭'
        assert row()['value_cny']==1234.56
        assert call(endpoint,metadata)[0]['repeated']
        call(endpoint,{**metadata,'institution':'other'},expected=409)
        call(endpoint,body('reconcile',initial['version'],amount='1200.01'),expected=409)
        version=row()['version']
        call(endpoint,body('reconcile',version,amount='1200.001'),expected=400)
        call(endpoint,{**body('reconcile',version,amount='1200.01'),'confirm':False},expected=400)
        reconcile=body('reconcile',version,amount='1200.01')
        call(endpoint,reconcile)
        assert call(endpoint,reconcile)[0]['repeated']
        assert row()['value_cny']==1200.01 and row()['last_reconciled']
        assert call('summary')[0]['assets']==1200.01
        assert call('transactions')[0]['transactions']==[]
        with sqlite3.connect(app/'data/hengzi.db') as db:
            assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
            assert db.execute('SELECT COUNT(*) FROM youyu_source_events').fetchone()[0]==2
            after=json.loads(db.execute("SELECT after_json FROM youyu_source_events WHERE action='reconcile'").fetchone()[0])
            assert after['submitted_minor']==120001
        call('logout',{})
        call('data-center',expected=401)
        for _ in range(8): call('login',{'password':secrets.token_hex(12)},expected=401,auth=False)
        call('login',{'password':pw},expected=429,auth=False)
    finally:
        p.terminate();p.wait(timeout=10)
print('PASS Youyu: authentication, origin, account source, stale version, decimal amount, reconciliation, audit, idempotency, logout, rate limit')
