"""HTTP investment regressions against a temporary on-disk SQLite database."""
import json, os, secrets, shutil, socket, sqlite3, subprocess, tempfile, time, uuid
from pathlib import Path
from datetime import datetime, timezone, timedelta
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from zoneinfo import ZoneInfo

root=Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as tmp:
 app=Path(tmp);shutil.copy(root/'server.js',app)
 (app/'fetch-test.cjs').write_text("""
 const fs=require('fs');global.fetch=async url=>{
 if(String(url).includes('ecb.europa.eu'))return {ok:true,text:async()=>`<Cube time='${new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})}'><Cube currency='USD' rate='1'/><Cube currency='HKD' rate='8'/><Cube currency='CNY' rate='7.1'/></Cube>`};
 const p=JSON.parse(fs.readFileSync('quotes.json','utf8'));if(p.fail)throw Error('offline');
 const u=new URL(url);if(p.multi){const markets={'AAPL':['NASDAQ','USD'],'600519':['SSE','CNY'],'000001':['SZSE','CNY'],'00700':['HKEX','HKD'],'IBM':['NYSE','USD']};const m=markets[u.searchParams.get('symbol')];if(!m||u.searchParams.get('exchange')!==m[0]||u.searchParams.get('end_date')!==p.target+' 23:59:59'||u.searchParams.get('adjust')!=='none')throw Error('wrong code, exchange or target');return {ok:true,json:async()=>({meta:{symbol:u.searchParams.get('symbol'),exchange:m[0],currency:m[1]},values:[{datetime:p.today,close:'999'},{datetime:p.target,close:'17'}]})};}if(u.pathname!=='/time_series'||u.searchParams.get('interval')!=='1day'||u.searchParams.get('adjust')!=='none')throw Error('unexpected quote request');return {ok:true,json:async()=>({meta:{symbol:u.searchParams.get('symbol'),exchange:u.searchParams.get('exchange'),currency:p.currency||'USD'},values:p.values||[{datetime:p.datetime,close:p.price}]})};};
 """)
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 env={**os.environ,'PORT':str(port),'APP_PASSWORD':secrets.token_urlsafe(24),'HENGZI_MARKET_API_KEY':secrets.token_urlsafe(24)}
 cookie='';proc=None
 today=datetime.now(ZoneInfo('Asia/Shanghai')).date().isoformat()
 now=datetime.now(timezone.utc).replace(microsecond=0)
 def quotes(**values):(app/'quotes.json').write_text(json.dumps(values))
 previous=(datetime.now(ZoneInfo('Asia/Shanghai')).date()-timedelta(days=1)).isoformat()
 quotes(values=[{'datetime':today,'close':'999'},{'datetime':previous,'close':'13'}])
 def call(path,body=None,method=None,expected=200,auth=True):
  request=Request(f'http://127.0.0.1:{port}/app/fm/api/'+path,data=None if body is None else json.dumps(body).encode(),method=method,headers={'Content-Type':'application/json','Cookie':cookie if auth else ''})
  try:response=urlopen(request,timeout=10)
  except HTTPError as error:response=error
  with response:
   data=json.loads(response.read());assert response.status==expected,(path,response.status,data)
   assert not env['HENGZI_MARKET_API_KEY'] or env['HENGZI_MARKET_API_KEY'] not in json.dumps(data)
   return data,response.headers
 def start():
  global proc,cookie
  proc=subprocess.Popen(['node','--require','./fetch-test.cjs','server.js'],cwd=app,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
  for _ in range(120):
   if proc.poll() is not None:raise AssertionError(proc.stderr.read().decode())
   try:call('session',expected=401);break
   except OSError:time.sleep(.025)
  _,h=call('login',{'password':env['APP_PASSWORD']});cookie=h['Set-Cookie'].split(';')[0]
 def stop():proc.terminate();proc.wait(timeout=5);proc.stderr.close()
 def event(kind,**fields):
  body={'type':kind,'day':today,'requestId':str(uuid.uuid4()),**fields};return body
 def book():return call('investments')[0]['books'][0]
 def record(body,expected=201):return call(f'investments/accounts/{ident}/events',body,expected=expected)[0]
 try:
  start();call('investments',expected=401,auth=False)
  old=call('accounts',{'name':'原有银行','kind':'asset','category':'银行存款','valueCny':100},expected=201)[0]['id']
  manual=call('accounts',{'name':'旧证券','kind':'asset','category':'股票','valueCny':999},expected=201)[0]['id']
  call('investments/accounts',{'name':'投资账户','existingAccountId':manual},expected=400)
  assert call('summary')[0]['assets']==1099
  ident=call('investments/accounts',{'name':'投资账户','existingAccountId':manual,'confirmReplace':True},expected=201)[0]['id']
  assert ident==manual and len(call('accounts')[0]['accounts'])==2
  call('accounts/'+str(ident),{'name':'非法覆盖'},method='PUT',expected=409)
  # Remove startup reference quote to exercise the no-FX rollback path.
  with sqlite3.connect(app/'data/hengzi.db') as db:db.execute('DELETE FROM fx_cache')
  # Missing FX must roll back the event and any newly created security.
  record(event('cash_opening',currency='USD',amount=1000),expected=400)
  assert not book()['events']
  with sqlite3.connect(app/'data/hengzi.db') as db:
   db.execute('INSERT INTO fx_cache VALUES(1,?)',(json.dumps({'rates':{'CNY':1,'USD':7.1,'HKD':.8875},'quotedAt':today,'fetchedAt':int(time.time()*1000),'stale':False}),))
  call('fx')
  record(event('cash_opening',currency='USD',amount=1000))
  security={'market':'US','exchange':'NASDAQ','symbol':'AAPL','name':'苹果','quantity':10,'price':10,'fee':0}
  record(event('opening',**security));assert book()['netValueCny']==7810
  assert call('summary')[0]['assets']==7910
  record(event('opening',**security),expected=400)
  buy=event('buy',**{**security,'quantity':5,'price':12,'fee':1})
  original=record(buy);assert record(buy)['repeated']
  record({**buy,'price':13},expected=409)
  b=book();assert b['cash']['USD']==939 and b['positions'][0]['quantity']==15
  assert len(b['events'])==3 and abs(b['positions'][0]['averageCost']-161/15)<1e-7
  sid=b['positions'][0]['id']
  call('investments/quotes',{'securityId':sid,'price':12,'quotedAt':now.isoformat()},method='PUT')
  assert book()['netValueCny']==7944.9
  sell=record(event('sell',**{**security,'quantity':6,'price':15,'fee':2}))
  b=book();assert b['cash']['USD']==1027 and b['positions'][0]['quantity']==9
  assert abs(b['realized']['USD']-23.6)<1e-8 and b['netValueCny']==8058.5
  record(event('sell',**{**security,'quantity':10}),expected=400)
  record(event('withdraw',currency='USD',amount=2000),expected=400)
  record(event('buy',**{**security,'quantity':1000}),expected=400)
  record(event('buy',**{**security,'price':-1}),expected=400)
  record({**event('buy',**security),'day':'2026-02-30'},expected=400)
  record({**event('buy',**security),'day':'2099-01-01'},expected=400)
  assert len(book()['events'])==4
  call('investments/events/'+str(original['id'])+'/void',{},expected=409)
  call('investments/events/'+str(sell['id'])+'/void',{})
  assert book()['cash']['USD']==939 and book()['positions'][0]['quantity']==15
  # Undoing an opening does not delete its audit row, and re-recording is supported.
  call('investments/events/'+str(original['id'])+'/void',{})
  assert book()['netValueCny']==7952
  # Provider updates and failures: always preserve the last verified quote.
  result=call('investments/quotes/refresh',{})[0];assert result['updated']==1
  assert book()['positions'][0]['price']==13 and book()['positions'][0]['quoteDate']==previous
  call('investments/quotes/refresh',{},expected=429)
  assert not call('transactions')[0]['transactions']  # buys and funding aren't household expenses
  stop();quotes(fail=True);start()
  b=book();assert b['positions'][0]['quantity']==10 and b['cash']['USD']==1000
  previous_quote=book()['positions'][0]['quoteDate']
  result=call('investments/quotes/refresh',{})[0];assert result['updated']==0 and '尚未更新' in result['message']
  assert book()['positions'][0]['quoteDate']==previous_quote and book()['netValueCny']>0
  assert book()['positions'][0]['price']==13
  call('investments/quotes',{'securityId':sid,'price':1,'quotedAt':'2020-01-01T00:00:00Z'},method='PUT',expected=400)
  assert call('summary')[0]['assets']==book()['netValueCny']+100
  with sqlite3.connect(app/'data/hengzi.db') as db:
   assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
   assert db.execute('SELECT COUNT(*) FROM investment_events WHERE voided=1').fetchone()[0]==2
  # Edits are account-scoped correction events: cash and realised gains remain intact.
  before=book();edit={'name':'自定义 <苹果>','quantity':12,'averageCost':11,'expectedVersion':before['version'],'requestId':str(uuid.uuid4())}
  route=f'investments/accounts/{ident}/holdings/{sid}'
  call(route,edit,method='PUT',expected=401,auth=False)
  corrected=call(route,edit,method='PUT')[0]
  assert call(route,edit,method='PUT')[0]['repeated']
  after=book();assert after['cash']==before['cash'] and after['realized']==before['realized']
  assert after['positions'][0]['name']=='自定义 <苹果>' and after['positions'][0]['quantity']==12
  assert after['positions'][0]['cost']==132 and after['netValueCny']==8207.6
  assert after['events'][-1]['type']=='adjustment'
  following=record(event('sell',**{**security,'quantity':2,'price':13,'fee':1}))
  assert book()['realized']['USD']==before['realized']['USD']+3
  assert book()['positions'][0]['quantity']==10 and book()['cash']['USD']==1025
  call('investments/events/'+str(following['id'])+'/void',{})
  assert book()['positions'][0]['quantity']==12 and book()['cash']==before['cash']
  call(route,{**edit,'requestId':str(uuid.uuid4()),'quantity':99},method='PUT',expected=409)
  invalid={**edit,'expectedVersion':after['version'],'requestId':str(uuid.uuid4()),'quantity':-1}
  call(route,invalid,method='PUT',expected=400)
  call(route,{**invalid,'quantity':1.1234567},method='PUT',expected=400)
  assert book()['positions'][0]['quantity']==12
  # The same security in another account must retain its own name, quantity and cost.
  other=call('investments/accounts',{'name':'第二投资账户'},expected=201)[0]['id']
  call(f'investments/accounts/{other}/events',event('opening',**{**security,'quantity':2}),expected=201)
  second=next(b for b in call('investments')[0]['books'] if b['id']==other)
  assert second['positions'][0]['name']=='苹果' and second['positions'][0]['quantity']==2
  stop();start();assert book()['positions'][0]['quantity']==12
  assert book()['positions'][0]['name']=='自定义 <苹果>'
  call('investments/events/'+str(corrected['id'])+'/void',{})
  assert book()['positions'][0]['quantity']==10 and book()['positions'][0]['name']=='苹果'
  # An ABA-style stale form (edit then undo) is still rejected by the version guard.
  call(route,{**edit,'requestId':str(uuid.uuid4())},method='PUT',expected=409)
  zero={**edit,'name':'已核对清零','quantity':0,'averageCost':0,'expectedVersion':book()['version'],'requestId':str(uuid.uuid4())}
  zero_id=call(route,zero,method='PUT')[0]['id'];assert not book()['positions'] and book()['events'][-1]['securityName']=='已核对清零'
  assert book()['cash']==before['cash']
  call('investments/events/'+str(zero_id)+'/void',{})
  assert book()['positions'][0]['quantity']==10
  # Resolve each code together with its exchange across CN/US/HK, rejecting today's bar.
  for market,exchange,symbol in [('CN','SSE','600519'),('CN','SZSE','000001'),('HK','HKEX','00700'),('US','NYSE','IBM')]:
   call(f'investments/accounts/{other}/events',event('opening',market=market,exchange=exchange,symbol=symbol,name='测试证券',quantity=1,price=10),expected=201)
  stop();quotes(multi=True,today=today,target=previous);start()
  result=call('investments/quotes/refresh',{})[0];assert result['updated']==5 and result['failed']==0,result
  for b in call('investments')[0]['books']:
   for p in b['positions']:
    assert p['price']==17 and p['quoteDate']==previous,p
  # Without a private key the public daily-bar adapter updates the same persisted quotes.
  stop();env['HENGZI_MARKET_API_KEY']=''
  with (app/'fetch-test.cjs').open('a') as f:f.write('''
 const originalFetch=global.fetch;global.fetch=async url=>{
 if(!String(url).includes('query1.finance.yahoo.com'))return originalFetch(url);
 const symbols={'AAPL':['NMS','USD'],'600519.SS':['SHH','CNY'],'000001.SZ':['SHZ','CNY'],'0700.HK':['HKG','HKD'],'IBM':['NYQ','USD']},u=new URL(url),symbol=decodeURIComponent(u.pathname.split('/').pop()),m=symbols[symbol];
 if(!m||u.searchParams.get('includePrePost')!=='false'||u.searchParams.get('interval')!=='1d')throw Error('wrong public quote request');
 const p=JSON.parse(fs.readFileSync('quotes.json','utf8'));if(p.fail)throw Error('offline');
 return {ok:true,json:async()=>({chart:{error:null,result:[{meta:{symbol,currency:m[1],exchangeName:m[0]},timestamp:[Date.parse(p.target+'T14:30:00Z')/1000-86400,Date.parse(p.target+'T14:30:00Z')/1000,Date.parse(p.today+'T14:30:00Z')/1000],indicators:{quote:[{close:[18,19,999]}],adjclose:[{adjclose:[1,1]}]}}]}})};};
 ''')
  quotes(target=previous,today=today);start()
  result=call('investments/quotes/refresh',{})[0];assert result['updated']==5,result
  for b in call('investments')[0]['books']:
   for p in b['positions']:assert p['price']==19 and p['quoteDate']==previous and 'Yahoo' in p['quoteSource'],p
  with sqlite3.connect(app/'data/hengzi.db') as db:
   assert db.execute("SELECT count(*) FROM digest_closes WHERE day=? AND price=19 AND prev_price=18 AND prev_day=date(day,'-1 day')",(previous,)).fetchone()[0]==5
   assert any(p['price']==19 and p['close'] for (payload,) in db.execute("SELECT payload FROM digest_books WHERE day=?",(today,)) for p in json.loads(payload)['positions'])
  stop();quotes(fail=True);start()
  result=call('investments/quotes/refresh',{})[0];assert result['updated']==0 and result['failed']==5 and '尚未更新' in result['message'],result
  for b in call('investments')[0]['books']:
   for p in b['positions']:assert p['price']==19 and p['quoteDate']==previous,p
  # An existing A500 lot keeps its id and basis across the correction and a partial refresh.
  record(event('opening',market='CN',exchange='SSE',symbol='12345',name='A500',quantity=1000,price=1.05))
  original_id=next(p for p in book()['positions'] if p['symbol']=='12345')['id']
  stop()
  import hashlib,re
  server=app/'server.js'
  fixture=hashlib.sha256(b'CN|SSE|12345|A500').hexdigest()
  server.write_text(re.sub(r"const legacyFundFingerprint='[a-f0-9]+'",f"const legacyFundFingerprint='{fixture}'",server.read_text()))
  with (app/'fetch-test.cjs').open('a') as f:f.write('''
 const fallbackFetch=global.fetch;global.fetch=async url=>{
  const u=new URL(url);
  if(u.hostname==='quotes.sina.cn'&&u.searchParams.get('symbol')==='sh563360'){
   const p=JSON.parse(fs.readFileSync('quotes.json','utf8'));
   return {ok:true,json:async()=>[{day:p.today,close:2,low:1,high:3},{day:p.target,close:1.123,low:1,high:2}]};
  }
  return fallbackFetch(url);
 };
 ''')
  quotes(fail=True,today=today,target=previous);start()
  result=call('investments/quotes/refresh',{})[0]
  assert result['updated']==1 and result['failed']==5,result
  overview=call('investments')[0]
  b=book();holding=next(p for p in b['positions'] if p['symbol']=='563360')
  assert holding['id']==original_id and holding['quantity']==1000 and holding['cost']==1050
  assert holding['price']==1.123 and holding['quoteDate']==previous
  assert overview['calendar'][-1]==today
  rows=[r for r in overview['history'] if r['day']==today and r['account_id']==ident]
  assert len(rows)==1 and rows[0]['amount']==sum(p['marketValueCny'] for p in b['positions'])
  assert rows[0]['amount']<b['netValueCny']
  # Absolute cash edits post only the delta. Replays, stale forms, reversals and zero are safe.
  cash_route=f'investments/accounts/{ident}/cash/USD'
  before=book()
  edit_cash={'balance':1200.25,'expectedVersion':before['version'],'requestId':str(uuid.uuid4())}
  call(cash_route,edit_cash,method='PUT',expected=401,auth=False)
  for value in [-1,1.111,None,'0',False]:
   call(cash_route,{**edit_cash,'balance':value},method='PUT',expected=400)
  first=call(cash_route,edit_cash,method='PUT')[0]
  assert call(cash_route,edit_cash,method='PUT')[0]['repeated']
  after=book()
  assert after['cash']['USD']==1200.25 and after['events'][-1]['amount']==200.25
  assert after['positions']==before['positions'] and after['realized']==before['realized']
  assert abs(after['netValueCny']-before['netValueCny']-round(200.25*7.1,2))<.011
  call(cash_route,{**edit_cash,'requestId':str(uuid.uuid4())},method='PUT',expected=409)
  zero_cash={'balance':0,'expectedVersion':after['version'],'requestId':str(uuid.uuid4())}
  last=call(cash_route,zero_cash,method='PUT')[0]
  stop();start()
  assert book()['cash']['USD']==0 and book()['events'][-1]['amount']==-1200.25
  call('investments/events/'+str(last['id'])+'/void',{})
  assert book()['cash']==after['cash']
  call('investments/events/'+str(first['id'])+'/void',{})
  assert book()['cash']==before['cash'] and not call('transactions')[0]['transactions']
  # Base account and preexisting values survive additive migration and restart.
  assert any(a['id']==old and a['value_cny']==100 for a in call('accounts')[0]['accounts'])
  tx={'type':'expense','occurredOn':today,'merchant':'测试','amount':5,'accountId':old}
  call('transactions',tx,expected=201)
  def lifecycle(a):
   return dict(confirm=True,name=a['name'],valueCny=a['value_cny'],deletedAt=a['deleted_at'],bookVersion=a.get('bookVersion'))
  debt=call('accounts',{'name':'借款','kind':'liability','category':'流动负债','valueCny':50},expected=201)[0]['id']
  for aid in (old,debt,ident):
   route=f'accounts/{aid}'
   a=next(a for a in call('accounts')[0]['accounts'] if a['id']==aid)
   original=call('summary')[0]
   data=lifecycle(a)
   call(route,data,method='DELETE',auth=False,expected=401)
   call(route,{},method='DELETE',expected=400)
   call(route,{**data,'valueCny':-1},method='DELETE',expected=409)
   call(route,data,method='DELETE')
   call(route,data,method='DELETE',expected=404)
   stop();start()
   listing=call('accounts')[0]
   assert not any(x['id']==aid for x in listing['accounts'])
   assert call('transactions')[0]['transactions'][0]['account_name']=='原有银行'
   call('transactions',{**tx,'accountId':aid},expected=400)
   key='liabilities' if aid==debt else 'assets'
   assert abs(call('summary')[0][key]-original[key]+a['value_cny'])<.01
   assert abs(call('trend')[0]['today']['totals']['CNY'][key]-call('summary')[0][key])<.01
   if aid==ident:
    assert not any(b['id']==ident for b in call('investments')[0]['books'])
    call(f'investments/accounts/{aid}/events',event('deposit',currency='CNY',amount=10),expected=400)
   call(route+'/restore',lifecycle(listing['deleted'][0]))
   assert abs(call('summary')[0][key]-original[key])<.01
  assert book()['cash']==before['cash'] and book()['positions']==before['positions']
  print('PASS archive and restore: asset, liability, investment, auth, stale forms, snapshots, ledger and restart')
  # Screenshot reconciliation is atomic. Prices are shared, quantities are not.
  before=book();first,second=before['positions'][:2]
  def shotrow(p):
   return dict(id=p['id'],symbol=p['symbol'],currency=p['currency'],quantity=p['quantity']+2,price=23.456,oldPrice=p['price'],oldDate=p['quoteDate'],oldQuantity=p['quantity'])
  shotpath=f'investments/accounts/{ident}/screenshot'
  one,two=shotrow(first),shotrow(second)
  payload=dict(confirm=True,requestId=str(uuid.uuid4()),quoteDay=today,expectedVersion=before['version'],rows=[one,two])
  call(shotpath,payload,auth=False,expected=401)
  for change,status in [({'confirm':False},400),({'rows':[one,one]},400),({'rows':[one,{**two,'price':0}]},400),({'quoteDay':'2020-01-02'},400),({'rows':[{**one,'oldPrice':42}]},409),({'rows':[{**one,'id':9999}]},400),({'rows':[{**one,'quantity':-1}]},400),({'rows':[{**one,'quantity':None}]},400)]:
   call(shotpath,{**payload,**change},expected=status)
   assert book()['positions']==before['positions'] and book()['version']==before['version']
  assert call(shotpath,payload)[0]['updated']==2
  assert call(shotpath,payload)[0]['repeated']
  call(shotpath,{**payload,'requestId':str(uuid.uuid4())},expected=409)
  stop();start()
  updated=book()
  assert updated['cash']==before['cash'] and updated['realized']==before['realized']
  for oldpos,newpos in zip(before['positions'],updated['positions']):
   assert newpos['quantity']==oldpos['quantity']+2 and newpos['price']==23.456
   assert abs(newpos['averageCost']-oldpos['averageCost'])<.000001
  shared=next(b for b in call('investments')[0]['books'] if b['id']==other)
  apple=next(p for p in shared['positions'] if p['symbol']=='AAPL')
  assert apple['quantity']==2 and apple['price']==23.456
  print('PASS screenshot updates, duplicate rejection, atomic rollback, stale quotes, cost, cash and shared prices')
 finally:
  if proc and proc.poll() is None:stop()
print('PASS investments: auth, explicit account linkage, migration, FX rollback, weighted costs, cash, sell P&L, idempotency, validation, undo audit, quotes, failed-provider retention and restart persistence')
