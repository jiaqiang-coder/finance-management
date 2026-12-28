// Real-browser smoke test with synthetic data only. No network provider, user
// balance, credential, or live production file is used. Chrome is installed on CI.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(fn,label,ms=30000)=>{const deadline=Date.now()+ms;let last;while(Date.now()<deadline){try{const value=await fn();if(value)return value;}catch(e){last=e;}await sleep(100);}throw Error(label+(last?': '+last.message:''));};
const freePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
async function main(){
 const chrome=['google-chrome','google-chrome-stable','chromium','chromium-browser'].find(v=>spawnSync('which',[v],{stdio:'ignore'}).status===0);
 assert(chrome,'Chrome/Chromium missing; browser QA must not be skipped');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'youyu-browser-'));let service,chromeProcess,ws;
 try{
  fs.copyFileSync('server.js',path.join(tmp,'server.js'));fs.cpSync('public',path.join(tmp,'public'),{recursive:true});
  const port=await freePort(),password=crypto.randomBytes(24).toString('hex'),base='http://127.0.0.1:'+port+'/app/fm';
  service=spawn(process.execPath,['server.js'],{cwd:tmp,env:{...process.env,PORT:String(port),APP_PASSWORD:password},stdio:'ignore'});
  await until(async()=>{const r=await fetch(base+'/api/session');return r.status===401;},'server did not start');
  const logged=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
  assert.equal(logged.status,200);
  const cookie=logged.headers.get('set-cookie').split(';')[0];
  async function api(route,body){
   const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
   const payload=await r.json();assert(r.ok,route+': '+JSON.stringify(payload));return payload;
  }
  // Fixture is explicitly fictional; all numbers stay in a disposable DB.
  for(const [name,category,value,kind='asset'] of [
    ['示例自住房','房产',6500000],['示例指数持仓','股票',1100000],
    ['示例银行活期','银行存款',750000],['示例债券基金','基金',260000],
    ['示例公积金','公积金',220000],['示例其他资产','黄金',120000],
    ['示例商业房贷','房贷',2220000,'liability']
  ])await api('accounts',{name,category,kind,currency:'CNY',valueCny:value});
  const before=await api('summary'),initial=await api('accounts');
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const sql=new DatabaseSync(path.join(tmp,'data','hengzi.db'));
  try{
    for(let n=14;n>=1;n--){
      const day=new Date(Date.parse(today+'T00:00:00Z')-n*86400000).toISOString().slice(0,10);
      const items=initial.accounts.map(a=>{const delta=a.name==='示例银行活期'?-n*12000:0;return {...a,value_cny:a.value_cny+delta,original_value:a.original_value+delta};});
      const assets=items.filter(a=>a.kind==='asset').reduce((v,a)=>v+a.value_cny,0),liabilities=items.filter(a=>a.kind==='liability').reduce((v,a)=>v+a.value_cny,0);
      sql.prepare('INSERT OR IGNORE INTO daily_snapshots(day,cutoff_ms,generated_at,payload) VALUES(?,?,?,?)').run(day,Date.parse(day+'T16:00:00Z'),new Date().toISOString(),JSON.stringify({items,fx:null,totals:{CNY:{assets,liabilities,netWorth:assets-liabilities},USD:null}}));
    }
  }finally{sql.close();}
  const profile=path.join(tmp,'chrome');
  chromeProcess=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--remote-allow-origins=*','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  const devPort=await until(()=>{const p=path.join(profile,'DevToolsActivePort');return fs.existsSync(p)&&fs.readFileSync(p,'utf8').split('\n')[0];},'Chrome did not start');
  const tab=await until(async()=>{const tabs=await (await fetch('http://127.0.0.1:'+devPort+'/json/list')).json();return tabs.find(t=>t.type==='page');},'Chrome page not found');
  ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  let seq=0;const pending=new Map(),errors=[];
  ws.addEventListener('message',ev=>{const msg=JSON.parse(ev.data);if(msg.id&&pending.has(msg.id)){const cb=pending.get(msg.id);pending.delete(msg.id);clearTimeout(cb.timer);if(msg.error)cb.reject(Error(msg.error.message));else cb.resolve(msg.result);}if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails?.exception?.description||msg.params.exceptionDetails?.text);});
  function cdp(method,params={}){
    return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  }
  async function evaluate(expression){const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
  async function waitExpr(expression,label){return until(()=>evaluate(expression),label);}
  async function click(selector){assert(await evaluate('(()=>{const b=document.querySelector('+JSON.stringify(selector)+');if(!b)return false;b.click();return true;})()'),selector);}
  const out=process.env.YOUYU_QA_DIR||path.join(tmp,'screenshots');
  fs.mkdirSync(out,{recursive:true});
  async function screenshot(filename){const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,filename),Buffer.from(r.data,'base64'));}
  await cdp('Runtime.enable');await cdp('Page.enable');await cdp('Network.enable');
  // Use an authenticated HTTP-only browser session issued by the disposable server.
  await cdp('Network.setCookie',{name:'hz_session',value:cookie.slice(cookie.indexOf('=')+1),url:base+'/',path:'/app/fm',httpOnly:true,secure:true,sameSite:'Strict'});
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:base+'/'});
  await waitExpr("document.querySelector('#dashboardView .metric-value')?.textContent.includes('6,730') || (document.querySelector('#dashboardView .metric-value')?.textContent.includes('6,') && document.querySelector('#youyuAllocation .youyu-ring')) || (document.querySelector('#youyuAllocation .youyu-ring') && document.querySelector('#youyuReadStatus')?.textContent.includes('账本读取'))",'dashboard did not load');
  await waitExpr("document.querySelector('#trendChart svg') && document.querySelector('#youyuAllocation .youyu-ring')",'trend/allocation did not render');
  const layout=await evaluate("(()=>{const k=document.querySelectorAll('.youyu-kpis .metric'),a=document.querySelector('.dashboard-trend').getBoundingClientRect(),b=document.querySelector('.youyu-allocation-card').getBoundingClientRect();return {nav:document.querySelectorAll('.sidebar .nav [data-view]').length,kpis:k.length,netW:k[0].getBoundingClientRect().width,assetW:k[1].getBoundingClientRect().width,chartY:a.top,allocationY:b.top,chartRight:a.right,allocationLeft:b.left,sidebar:getComputedStyle(document.querySelector('.sidebar')).backgroundColor,scroll:document.documentElement.scrollWidth,width:innerWidth};})()");
  assert.equal(layout.nav,6);assert.equal(layout.kpis,3);assert(layout.netW>layout.assetW);assert(Math.abs(layout.chartY-layout.allocationY)<3);assert(layout.chartRight<=layout.allocationLeft);assert.equal(layout.sidebar,'rgb(255, 255, 255)');assert(layout.scroll<=layout.width+2,'desktop overflow');
  await screenshot('youyu-desktop.png');
  await click('.sidebar [data-view="data"]');
  await waitExpr("document.querySelector('#dataView')?.classList.contains('active') && document.querySelector('#youyuSourceRows').textContent.includes('示例银行活期')",'data center did not load');
  await evaluate("(()=>{const e=document.querySelector('#youyuBalanceText');e.value='账户名称,类型,分类,机构,归属,人民币余额\\n浏览器测试基金,资产,基金,示例机构,家庭,100.25';e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()");
  await click('#youyuBalancePreview');
  await waitExpr("!document.querySelector('#youyuBalanceConfirmPanel').hidden && document.querySelector('#youyuImportRows').textContent.includes('新建账户')",'import preview missing');
  await screenshot('youyu-import-preview.png');
  assert.equal((await api('summary')).assets,before.assets);
  await click('#youyuBatchConfirm');await waitExpr("!document.querySelector('#youyuBalanceCommit').disabled",'commit not enabled');await click('#youyuBalanceCommit');
  await waitExpr("document.querySelector('#youyuImportStatus')?.textContent.includes('已入账')",'import did not commit');
  await until(async()=>Math.abs((await api('summary')).assets-before.assets-100.25)<.00001,'real account was not created');
  assert.equal((await api('transactions')).transactions.length,0);
  await click('.sidebar [data-view="investments"]');
  await waitExpr("document.querySelector('#investmentsView')?.classList.contains('active') && document.querySelector('#youyuStressResults .youyu-stress-result')",'stress test not rendered');
  await click('#youyuStressReset');
  assert((await evaluate("document.querySelector('#youyuStressResults').textContent")).includes('¥0'));
  await screenshot('youyu-investment-risk.png');
  await click('.sidebar [data-view="transactions"]');await click('#transactionsView [data-wealth-report="cash"]');
  await waitExpr("document.querySelector('#reportsView').classList.contains('active') && !document.querySelector('#cashAnalysisPanel').hidden",'cash report route');
  assert(await evaluate("document.querySelector('.sidebar [data-view=\"transactions\"]').classList.contains('active')"));
  await click('.sidebar [data-view="dashboard"]');
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await waitExpr("innerWidth===390 && getComputedStyle(document.querySelector('.mobile-nav')).display==='flex' && document.querySelector('#dashboardView').classList.contains('active')",'mobile layout');
  assert(await evaluate("document.documentElement.scrollWidth<=innerWidth+2"),'mobile document overflow');
  await screenshot('youyu-mobile.png');
  assert.deepEqual(errors,[],'unexpected browser JS exceptions');
  console.log('PASS browser: actual authenticated dashboard, prototype desktop and mobile layout, preview and commit with real data, pressure test, report navigation, no JS exceptions');
 }finally{
  if(ws)ws.close();if(chromeProcess)chromeProcess.kill('SIGTERM');if(service)service.kill('SIGTERM');
  await sleep(200);fs.rmSync(tmp,{recursive:true,force:true});
 }
}
main().catch(err=>{console.error(err);process.exitCode=1});
