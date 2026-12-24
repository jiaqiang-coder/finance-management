const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:');
const {Duplex}=require('node:stream');
db.exec("CREATE TABLE fx_history(quoted_on TEXT PRIMARY KEY,usd_cny REAL,hkd_cny REAL,fetched_at TEXT)");
db.exec('CREATE TABLE daily_snapshots(day TEXT PRIMARY KEY,payload TEXT)');
db.exec(`
CREATE TABLE investment_books(account_id INTEGER);
CREATE VIEW active_books AS SELECT account_id FROM investment_books;
INSERT INTO investment_books VALUES(2),(3);
CREATE TABLE investment_securities(id INTEGER,name TEXT,symbol TEXT,market TEXT,currency TEXT);
INSERT INTO investment_securities VALUES(1,'港股甲','00123','HK','HKD'),(2,'基金','000001','CN','CNY'),(3,'美股甲','ABC','US','USD'),(4,'清仓证券','DEF','US','USD'),(5,'停牌','XYZ','US','USD');
`);
const sent=[];
let reject=false;
function connect(opts){
 assert.equal(opts.host,'smtp.qq.com');assert.equal(opts.rejectUnauthorized,true);assert.equal(opts.port,465);
 const responses=['250-hello\r\n250 AUTH LOGIN','334 user','334 pass',reject?'535 denied':'235 ok','250 ok','250 ok','354 ready','250 ok'];
 const lines=[];
 const socket=new Duplex({read(){},write(data,enc,cb){
  lines.push(data.toString());
  if(lines.length===8)sent.push(lines);
  this.push(responses.shift()+'\r\n');cb();
 }});
 process.nextTick(()=>{socket.emit('secureConnect');socket.push('220 ready\r\n');});
 return socket;
}
const src=fs.readFileSync('server.js','utf8');
const ctx=vm.createContext({require:n=>n==='node:tls'?{connect}:require(n),db,APP_PASSWORD:crypto.randomUUID(),crypto,Buffer,Date,setTimeout,clearTimeout,closeTrendDays(){},invDailyQuotes:async()=>{},invQuotePending:null,invReplay:()=>({positions:[1,2,3,4,5].map(security_id=>({security_id,quantity:security_id===4?0:5}))})});
function load(){
 vm.runInContext(src.slice(src.indexOf('function shanghaiDay'),src.indexOf('\n',src.indexOf('function shanghaiDay')))+
 src.slice(src.indexOf('const DAY_MS'),src.indexOf('const stampSql'))+
 src.slice(src.indexOf('const moneyCents'),src.indexOf('function totalsFor'))+
 src.slice(src.indexOf('// Daily asset email'),src.indexOf('const digestTick')),ctx);
}
db.exec(src.slice(src.indexOf('CREATE TABLE IF NOT EXISTS digest_books'),src.indexOf('CREATE TABLE IF NOT EXISTS investment_values')));
db.exec(`INSERT INTO digest_closes VALUES(1,'2026-12-17',103,'2026-12-16',100),(2,'2026-12-17',1,'2026-12-16',1),(3,'2026-12-17',95,'2026-12-16',100),(5,'2026-12-16',99,'2026-12-15',111)`);
load();
const at=s=>Date.parse('2026-12-'+s+'+08:00');
const settings={revision:'',sender:'sender@qq.com',recipient:'a@example.com',secret:crypto.randomUUID(),enabled:true};
const save=(patch={},now=at('12T07:00'))=>ctx.saveDigest({...settings,revision:ctx.digestStatus().revision,...patch},now);
const account=(id,value_cny)=>({id,kind:'asset',category:'存款',name:'账户<'+id+'>',value_cny});
for(const [d,a,b] of [[10,60,40],[11,80,40],[12,90,50],[13,100,80],[14,100,90]]){
 db.prepare('INSERT INTO daily_snapshots VALUES(?,?)').run('2026-12-'+d,JSON.stringify({items:[account(1,a),account(2,b),{id:10,kind:'liability',category:'长期负债',name:'房贷',value_cny:30},{id:11,kind:'liability',category:'流动负债',name:'信用卡',value_cny:d===10?20:10}],totals:{CNY:{assets:a+b,liabilities:d===10?50:40}}}));
}
(async()=>{
 await ctx.dailyDigest(at('12T09:00'));assert.equal(sent.length,0);
 assert(save({recipient:'a@example.com\r\nBcc:bad@example.com'}));
 assert.equal(save(),undefined);
 assert.equal(ctx.digestStatus().sendTime,'09:00');
 for(const sendTime of ['24:00','00:60','9:00','',null,123])assert(save({sendTime}));
 assert(!JSON.stringify(ctx.digestStatus()).includes(settings.secret));
 assert(!db.prepare('SELECT payload FROM digest_settings').get().payload.includes(settings.secret));
 assert(save({sender:'other@qq.com',secret:''}));
 await ctx.dailyDigest(at('12T08:59:59'));assert.equal(sent.length,0);
 await Promise.all([ctx.dailyDigest(at('12T09:00')),ctx.dailyDigest(at('12T09:00'))]);
 assert.equal(sent.length,1);assert.match(sent[0][5],/a@example.com/);
 const html=Buffer.from(sent[0][7].split('\r\n\r\n')[1],'base64').toString();
 for(const fragment of ['2026-12-11','2026-12-10','120.00','66.67%','+20.00 (+33.33%)','账户&lt;1&gt;'])assert(html.includes(fragment),fragment);
 for(const t of ['总负债</th><td>40.00','净资产</th><td>80.00','+30.00 (+60.00%)','房贷','信用卡','流动负债','占总负债','25.00%','-10.00 (-50.00%)'])assert(html.includes(t),t);
 const snap=(day,cash,rate,book,loan)=>{
  const items=[{...account(1,cash*rate),currency:'USD',original_value:cash,fx_mode:'auto',fx_rate:rate},
   {...account(2,book),name:'美股账户'},...loan?[{id:4,name:'贷款',kind:'liability',value_cny:loan}]:[]];
  db.prepare('INSERT INTO daily_snapshots VALUES(?,?)').run(day,JSON.stringify({items,totals:{CNY:{assets:cash*rate+book,liabilities:loan}}}));
 };
 const book=(day,price,rate,total,quantity=10)=>{
  db.prepare('INSERT INTO digest_books VALUES(?,?,?)').run(day,2,JSON.stringify({total:total*100,rates:{USD:rate},cash:{USD:10},positions:[{id:3,name:'美股甲',symbol:'ABC',quantity,currency:'USD',price,close:true,day}]}));
 };
 snap('2026-12-16',100,7,770,200);book('2026-12-16',10,7,770);
 snap('2026-12-17',110,7.1,923,0);book('2026-12-17',12,7.1,923);
 const moves=ctx.digestMoves('2026-12-17',String);
 for(const t of ['【波动提醒】','+3.00%','-5.00%','上涨 1　下跌 1　持平 1　待更新 1','休市或尚未更新'])assert(moves.includes(t),t);
 assert(!moves.includes('清仓证券'));
 db.exec("DELETE FROM digest_closes WHERE security_id=3");
 const result=ctx.assetDigest('2026-12-17');
 for(const t of ['汇率影响　+24.00','股价影响　+140.00','其他及未拆分　+70.00','总资产变动　+234.00','贷款（已移出）','美股甲 ABC','净资产</th><td>1,704.00','+434.00'])assert(result.includes(t),t);
 assert(!result.includes('清仓证券'));
 snap('2026-12-18',110,7.1,497,0);book('2026-12-18',12,7.1,497,5);
 const sale=ctx.assetDigest('2026-12-18');
 assert.match(sale,/股价影响　0.00/);assert.match(sale,/其他及未拆分　-426.00/);
 assert.match(sale,/暂无负债/);assert(!sale.includes('波动提醒】'));
 snap('2026-12-19',110,7.1,500,0);
 assert.match(ctx.assetDigest('2026-12-19'),/无法完整拆分：美股账户/);

 // Historical quote fallback respects the Beijing cutoff. Same quote on weekends
 // remains visible even when no FX changes were recorded on any account.
 db.exec(`INSERT INTO fx_history VALUES
 ('2026-12-16',7,0.9,'2026-12-16T12:00:00.000Z'),
 ('2026-12-17',7.1,0.891,'2026-12-17T12:00:00.000Z'),
 ('2026-12-18',8,1,'2026-12-18T16:01:00.000Z')`);
 const rates=ctx.assetDigest('2026-12-17');
 for(const t of ['USD','HKD','7.100000','0.891000','+1.429%','-1.000%','历史参考','<td>+24.00</td>'])assert(rates.includes(t),t);
 const weekend=ctx.assetDigest('2026-12-18');
 for(const t of ['沿用','持平','汇率影响　0.00','美股账户 · USD 7.100000 → 7.100000'])assert(weekend.includes(t),t);
 assert(!weekend.includes('8.000000'));
 db.exec(`UPDATE daily_snapshots SET payload=json_set(payload,'$.fx',json('{"quotedAt":"2026-12-17","rates":{"USD":7.1,"HKD":0.899}}')) WHERE day='2026-12-17'`);
 assert.match(ctx.assetDigest('2026-12-17'),/0.899000/);
 db.exec(`UPDATE digest_books SET payload=json_set(payload,'$.positions[0].close',0) WHERE day='2026-12-17'`);
 assert.match(ctx.assetDigest('2026-12-17'),/汇率影响　\+24.00<.*股价影响　数据不足/);
 db.exec("DELETE FROM digest_books WHERE day='2026-12-16'");
 const estimated=ctx.assetDigest('2026-12-17');
 assert(estimated.includes('按前日参考汇率估算')&&estimated.includes('汇率影响　+24.00'));
 assert.match(ctx.assetDigest('2026-12-19'),/汇率影响　0.00（可拆分部分）/);
 assert.match(ctx.assetDigest('2026-12-10'),/汇率与资产折算影响/);

 assert.equal(save({recipient:'b@example.com',secret:''}),undefined);
 await ctx.dailyDigest(at('12T10:00'));assert.equal(sent.length,1);
 reject=true;await ctx.dailyDigest(at('13T09:00'));assert.equal(ctx.digestStatus().last.status,'failed');
 reject=false;await ctx.dailyDigest(at('13T09:14'));assert.equal(sent.length,1);
 await ctx.dailyDigest(at('13T09:15'));assert.equal(sent.length,2);
 assert.match(sent[1][5],/b@example.com/);assert.doesNotMatch(sent[1][7],/a@example.com/);
 assert.equal(save({enabled:false}),undefined);
 await ctx.dailyDigest(at('14T09:00'));assert.equal(sent.length,2);
 const schedule=(time,when)=>assert.equal(save({sendTime:time,secret:''},at(when)),undefined);
 schedule('06:00','14T09:01');
 await ctx.dailyDigest(at('14T09:02'));assert.equal(sent.length,2);
 schedule('13:37','14T09:03');
 assert.equal(ctx.digestStatus().sendTime,'13:37');
 await ctx.dailyDigest(at('14T13:36:59'));assert.equal(sent.length,2);
 await ctx.dailyDigest(at('14T13:37'));assert.equal(sent.length,3);
 schedule('23:59','14T14:00');
 await ctx.dailyDigest(at('14T23:59'));assert.equal(sent.length,3);
 schedule('00:00','14T23:59');
 await ctx.dailyDigest(at('15T00:00'));assert.equal(sent.length,4);
 assert.match(ctx.assetDigest('2026-12-10'),/暂无对比/);
 const snapshot=ctx.digestStatus(),count=sent.length;
 vm.runInContext(src.slice(src.indexOf('let testingDigest='),src.indexOf('async function api(req')),ctx);
 ctx.Date=class extends Date{static now(){return at('15T10:00')}};
 ctx.json=(_,status,payload)=>({status,payload});
 const copy=revision=>{
  ctx.readBody=async()=>({revision});
  return ctx.digestApi({method:'POST',headers:{'content-type':'application/json'}},null,'/api/digest/resend');
 };
 assert.equal((await copy('stale')).status,409);
 const copyResult=await copy(snapshot.revision);
 assert.equal(copyResult.status,200);assert.equal(copyResult.payload.day,'2026-12-14');
 assert.equal((await copy(snapshot.revision)).status,429);assert.equal(sent.length,count+1);
 assert.deepEqual(ctx.digestStatus(),snapshot);
 assert.match(Buffer.from(sent.at(-1)[7].split('\r\n\r\n')[1],'base64').toString(),/持仓涨跌/);
 // Both midnight snapshots have yesterday's stale marks. The morning refresh
 // supplies local closes, while the day after the cutoff must never leak in.
 for(const d of ['2026-12-22','2026-12-23']){
  snap(d,10,7,880,50);
  const positions=[['HKD',100],['CNY',20],['USD',10]].map(([currency,price],i)=>({
   currency,price,id:i+1,quantity:10,name:'测试'+i,symbol:'T'+i,close:true,day:'2026-12-21'
  }));
  // 900 HKD equivalent + 200 CNY + 700 USD equivalent minus 920 cash.
  db.prepare('INSERT INTO digest_books VALUES(?,?,?)').run(d,2,JSON.stringify({total:88000,cash:{CNY:-920},rates:{CNY:1,USD:7,HKD:0.9},positions}));
 }
 db.exec("INSERT INTO digest_market_prices VALUES(3,'2026-12-24',999)");
 const raw=()=>JSON.stringify(db.prepare("SELECT payload FROM daily_snapshots WHERE day>='2026-12-22'").all())+JSON.stringify(db.prepare("SELECT payload FROM digest_books WHERE day>='2026-12-22'").all());
 const original=raw();
 ctx.invDailyQuotes=async now=>{
  assert.equal(now,at('24T09:00'));
  ctx.invQuotePending=new Promise(resolve=>setImmediate(()=>{
   for(const [id,price,prior] of [[1,102,101],[2,23,22],[3,12,11]])
    db.prepare("INSERT OR REPLACE INTO digest_closes VALUES(?,'2026-12-23',?,'2026-12-22',?)").run(id,price,prior);
   resolve();
  }));
 };
 await ctx.dailyDigest(at('24T09:00'));
 assert.equal(sent.length,count+2);
 const report=Buffer.from(sent.at(-1)[7].split('\r\n\r\n')[1],'base64').toString();
 for(const t of ['2026-12-23 交易日','较 2026-12-22','总资产</th><td>1,138.00','净资产</th><td>1,088.00','股价影响　+89.00','其他及未拆分　0.00','上涨 3','USD 11 → 12','HKD 101 → 102','CNY 22 → 23'])assert(report.includes(t),t);
 assert.equal(raw(),original);
 assert.equal(ctx.assetDigest('2026-12-23'),report);
 db.exec("UPDATE digest_closes SET day='2026-12-22',price=11,prev_day='2026-12-21',prev_price=10 WHERE security_id=3");
 const delayed=ctx.assetDigest('2026-12-23');
 assert(delayed.includes('沿用2026-12-22收盘价')&&delayed.includes('股价影响　+19.00'));
 console.log('PASS digest: encrypted settings, 09:00 Shanghai, recipient changes, daily comparisons, duplicate prevention, retry and disable');
})().catch(e=>{console.error(e);process.exitCode=1});
