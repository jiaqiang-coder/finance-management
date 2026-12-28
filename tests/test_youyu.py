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
        # Unified balance import: previews never write; conflicts and stale versions
        # reject the entire batch; retries do not create a second account or cashflow.
        prefix='data-center/imports'
        def batchrow(name, category, amount, kind='asset', institution='招商银行', owner='家庭'):
            return {'name':name,'kind':kind,'category':category,'amount':amount,'institution':institution,'ownerLabel':owner}
        rows=[batchrow('Contract test bank','银行存款','1200.11'),batchrow('Contract fund','基金','700.25'),batchrow('Contract mortgage','房贷','500.00','liability','银行')]
        call(prefix+'/preview',{'rows':rows},expected=401,auth=False)
        preview=call(prefix+'/preview',{'rows':rows})[0]
        assert preview['counts']=={'created':2,'updated':1,'duplicates':0,'conflicts':0}
        assert len(call('data-center')[0]['accounts'])==1
        call(prefix+'/preview',{'rows':[rows[0],rows[0]]},expected=409)
        call(prefix+'/preview',{'rows':[{**rows[0],'amount':'1.001'}]},expected=400)
        call(prefix+'/preview',{'rows':[{**rows[2],'kind':'asset'}]},expected=400)
        def confirm(rows,plan):
            return {'rows':rows,'previewHash':plan['previewHash'],'requestId':secrets.token_hex(16),'confirm':True}
        stale_request=confirm(rows,preview)
        call(endpoint,body('reconcile',row()['version'],amount='1200.02'))
        call(prefix+'/commit',stale_request,expected=409)
        assert len(call('data-center')[0]['accounts'])==1
        preview=call(prefix+'/preview',{'rows':rows})[0]
        request=confirm(rows,preview)
        call(prefix+'/commit',{**request,'confirm':False},expected=400)
        result=call(prefix+'/commit',request)[0]
        assert result['created']==2 and result['updated']==1
        assert call(prefix+'/commit',request)[0]['repeated']
        call(prefix+'/commit',{**request,'rows':[{**rows[0],'amount':'999.00'},*rows[1:]]},expected=409)
        accounts=call('accounts')[0]['accounts']
        assert len(accounts)==3
        assert next(a for a in accounts if a['name']=='Contract fund')['wealth_group']=='fund'
        assert next(a for a in accounts if a['name']=='Contract fund')['institution']=='招商银行'
        summary=call('summary')[0]
        assert abs(summary['assets']-1900.36)<0.000001 and summary['liabilities']==500
        assert abs(summary['netWorth']-1400.36)<0.000001
        assert call('transactions')[0]['transactions']==[]
        assert call(prefix+'/preview',{'rows':rows})[0]['counts']['duplicates']==3
        conflict_rows=[batchrow('Contract fund','银行存款','5'),batchrow('Must not be created','银行存款','2')]
        conflict=call(prefix+'/preview',{'rows':conflict_rows})[0]
        assert conflict['counts']['conflicts']==1
        call(prefix+'/commit',confirm(conflict_rows,conflict),expected=409)
        assert len(call('accounts')[0]['accounts'])==3
        assert len(call(prefix)[0]['batches'])==1
        with sqlite3.connect(app/'data/hengzi.db') as db:
            assert db.execute('SELECT COUNT(*) FROM youyu_balance_imports').fetchone()[0]==1
            assert db.execute("SELECT COUNT(*) FROM youyu_source_events WHERE request_id LIKE 'batch:%'").fetchone()[0]==3
            assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
        print('PASS balance import: preview, atomic conflict rollback, stale version, explicit confirmation, exact amount, retry, scope and no synthetic cashflow')
        call('logout',{})
        call('data-center',expected=401)
        for _ in range(8): call('login',{'password':secrets.token_hex(12)},expected=401,auth=False)
        call('login',{'password':pw},expected=429,auth=False)
    finally:
        p.terminate();p.wait(timeout=10)
print('PASS Youyu: authentication, origin, account source, stale version, decimal amount, reconciliation, audit, idempotency, logout, rate limit')
