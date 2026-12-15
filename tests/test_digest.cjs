const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:');
const {Duplex}=require('node:stream');
db.exec('CREATE TABLE daily_snapshots(day TEXT PRIMARY KEY,payload TEXT)');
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
const ctx=vm.createContext({require:n=>n==='node:tls'?{connect}:require(n),db,APP_PASSWORD:crypto.randomUUID(),crypto,Buffer,Date,setTimeout,clearTimeout,closeTrendDays(){}});
function load(){
 vm.runInContext(src.slice(src.indexOf('function shanghaiDay'),src.indexOf('\n',src.indexOf('function shanghaiDay')))+
 src.slice(src.indexOf('const DAY_MS'),src.indexOf('const stampSql'))+
 src.slice(src.indexOf('const moneyCents'),src.indexOf('function totalsFor'))+
 src.slice(src.indexOf('// Daily asset email'),src.indexOf('const digestTick')),ctx);
}
load();
const at=s=>Date.parse('2026-12-'+s+'+08:00');
const settings={revision:'',sender:'sender@qq.com',recipient:'a@example.com',secret:'private-test',enabled:true};
const save=(patch={},now=at('12T07:00'))=>ctx.saveDigest({...settings,revision:ctx.digestStatus().revision,...patch},now);
const account=(id,value_cny)=>({id,kind:'asset',category:'存款',name:'账户<'+id+'>',value_cny});
for(const [d,a,b] of [[10,60,40],[11,80,40],[12,90,50],[13,100,80],[14,100,90]]){
 db.prepare('INSERT INTO daily_snapshots VALUES(?,?)').run('2026-12-'+d,JSON.stringify({items:[account(1,a),account(2,b),{kind:'liability',name:'负债',value_cny:30}],totals:{CNY:{assets:a+b}}}));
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
 assert(!html.includes('负债'));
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
 const conf={provider:'resend',sender:'digest@mail.example.com',secret:'re_fake_only_123',sendTime:'08:30'};
 assert(save({...conf,secret:''}));
 assert(save({...conf,sender:'onboarding@resend.dev'}));
 assert.equal(save(conf),undefined);
 assert.equal(ctx.digestStatus().provider,'resend');
 assert(!JSON.stringify(ctx.digestStatus()).includes(conf.secret));
 assert(save({provider:'smtp',sender:conf.sender,secret:''}));
 const calls=[];
 ctx.AbortSignal=AbortSignal;
 ctx.fetch=async(url,opts)=>{
  calls.push({url,...opts});
  return calls.length===1?{ok:false,status:429}:{ok:true,json:async()=>({id:'mock'})};
 };
 db.prepare('DELETE FROM digest_jobs WHERE day=?').run('2026-12-14');
 await ctx.dailyDigest(at('15T08:30'));assert.equal(ctx.digestStatus().last.status,'failed');
 await ctx.dailyDigest(at('15T08:45'));assert.equal(ctx.digestStatus().last.status,'sent');
 assert.equal(calls.length,2);
 assert.equal(calls[0].url,'https://api.resend.com/emails');
 assert.equal(calls[0].headers.Authorization,'Bearer '+conf.secret);
 assert.equal(calls[0].headers['Idempotency-Key'],calls[1].headers['Idempotency-Key']);
 const message=JSON.parse(calls[0].body);
 assert.deepEqual(message.to,[settings.recipient]);assert.match(message.html,/2026-12-14/);
 assert(!calls[0].body.includes(conf.secret));
 console.log('PASS Resend: secret isolation, destination, scheduled delivery and idempotent retry');
 console.log('PASS digest: encrypted settings, 09:00 Shanghai, recipient changes, daily comparisons, duplicate prevention, retry and disable');
})().catch(e=>{console.error(e);process.exitCode=1});
