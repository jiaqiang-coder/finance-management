var editingAccountId = null;
const titles = {
  dashboard: '总览',
  data: '数据中心',
  investments: '投资与风险',
  fx:'数据中心 · 汇率',
  accounts: '资产与负债',
  transactions: '收支与现金流',
  budgets: '收支与现金流 · 预算',
  reports: '财富分析',
  ai:'AI 财富助手',
  settings:'系统设置'
};

const state = {
  accounts: [],
  transactions: [],
  budgets: [],
  entryType: 'expense'
};

const money = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  maximumFractionDigits: 0
});

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[char]);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  if (response.status === 401) {
    location.href = '/app/fm/login.html';
    throw new Error('登录已过期');
  }
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) throw new Error(payload.error || '请求失败');
  return payload;
}

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(window.hengziToastTimer);
  window.hengziToastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

function markWealthNav(name,tab){
  const active=name==='budgets'?'transactions':name==='fx'?'data':name==='reports'?({assets:'accounts',cash:'transactions',investment:'investments'}[tab]||'accounts'):name;
  document.querySelectorAll('[data-view]').forEach(button=>{
    button.classList.toggle('active',button.dataset.view===active);
    if(button.dataset.view===active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
}
function switchView(name,tab) {
  if(!titles[name])return;
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === name+'View'));
  const reportTab=tab||document.querySelector('[data-report-tab].active')?.dataset.reportTab||'assets';
  markWealthNav(name,reportTab);
  document.getElementById('pageTitle').textContent = name==='reports'?({assets:'资产与负债 · 分析',cash:'收支与现金流 · 分析',investment:'投资与风险 · 分析'}[reportTab]):titles[name];
  document.querySelector('.top-actions').hidden=name!=='transactions';
  window.scrollTo({top:0,behavior:'smooth'});
  if(name==='investments'){renderWealthStress();return loadInvestments();}
  if(name==='data')return Promise.all([loadDataCenter(),loadBalanceHistory()]).catch(e=>showToast(e.message));
  if(name==='dashboard'){renderFamilyDashboard();return loadTrend();}
  if(name==='fx')return loadFxManagement().catch(e=>showToast(e.message));
  if(name==='accounts')return loadAccounts().catch(e=>showToast(e.message));
  if(name==='transactions')return loadTransactions().catch(e=>showToast(e.message));
  if(name==='budgets')return loadBudgets().catch(e=>showToast(e.message));
  if(name==='reports')return openReport(reportTab);
}

function openModal(id) {
  document.getElementById(id).classList.add('open');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

async function loadSummary() {
  const summary = await api('/app/fm/api/summary');
  state.wealthSummary=summary;
  const values = document.querySelectorAll('#dashboardView .metric-value');
  values[0].textContent = money.format(summary.netWorth);
  values[1].textContent = money.format(summary.assets);
  values[2].textContent = money.format(summary.liabilities);
  values[3].textContent = money.format(summary.disposable);
  values[0].closest('.metric').querySelector('.metric-foot').textContent = '人民币 · 当前账户余额';
  values[1].closest('.metric').querySelector('.metric-foot').textContent = '按账户当前人民币价值汇总';
  values[2].closest('.metric').querySelector('.metric-foot').textContent = summary.assets>0?'资产负债率 '+(100*summary.liabilities/summary.assets).toFixed(1)+'%':'尚无可计算的资产负债率';
  const foot = values[3].closest('.metric').querySelector('.metric-foot');
  foot.textContent = `人民币 · 收入 ${money.format(summary.income)} · 支出 ${money.format(summary.expense)}`;
  renderFamilyDashboard();
}

function accountIcon(category) {
  if (category.includes('房产')) return ['房', ''];
  if (category.includes('股票') || category.includes('期权')) return ['股', 'blue'];
  if (category.includes('基金')) return ['基', 'amber'];
  if (category.includes('负债')) return ['贷', 'red'];
  if (category.includes('信用')) return ['卡', 'red'];
  return ['账', ''];
}

let accountChanging=false;
async function changeAccountStatus(account,restore=false){
 if(!account||accountChanging||investmentBusy)return;
 const name=account.name;
 const prompt=restore?'恢复「'+name+'」并重新计入当前资产或负债？':
  '删除「'+name+'」？\n当前'+(account.kind==='liability'?'负债':'资产')+' '+trendFormat(account.value_cny,'CNY')+' 将移出汇总。'+
  (account.investment_linked?'\n该账户的持仓与现金会一并移出投资统计，不会发生真实交易。':'')+
  '\n流水、交易与历史快照保留，可在「资产账户 → 已删除账户」恢复。';
 if(!confirm(prompt))return;
 accountChanging=true;
 try{
  await api('/app/fm/api/accounts/'+account.id+(restore?'/restore':''),{method:restore?'POST':'DELETE',body:JSON.stringify({
   confirm:true,name,valueCny:account.value_cny,deletedAt:account.deleted_at,bookVersion:account.bookVersion
  })});
  el('investmentEventPanel').hidden=true;el('investmentCreatePanel').hidden=true;
  for(const id of ['investmentEditPanel','investmentQuotePanel'])el(id)?.remove();
  await refreshInvestments();
  showToast(restore?'账户已恢复':'账户已删除，可在资产账户中恢复');
 }catch(e){showToast(e.message);}
 finally{accountChanging=false;}
}
async function loadAccounts() {
  const payload = await api('/app/fm/api/accounts');
  state.accounts = payload.accounts;
  if(payload.fxWarning)showToast(payload.fxWarning);
  if(payload.fx?.stale)showToast(payload.fx.warning||'当前使用上次汇率估值');
  const tbody = document.querySelector('#accountsTable tbody');
  tbody.innerHTML = state.accounts.map(account => {
    const [label, tone] = accountIcon(account.category);
    const value = account.kind === 'liability' ? -account.value_cny : account.value_cny;
    return `<tr>
      <td><div class="account-cell"><i class="account-icon ${tone}"><span>${label}</span></i><div><strong>${escapeHtml(account.name)}</strong><small>${escapeHtml(account.note)}</small></div></div></td>
      <td>${escapeHtml(account.institution||'未标记')}<br><small>${escapeHtml(account.owner_label||'未标记归属')}</small></td>
      <td><span class="tag ${account.kind === 'liability' ? 'warn' : ''}">${escapeHtml(account.category)}</span></td>
      <td>${escapeHtml(account.currency)}<br><small>${Number(account.original_value).toLocaleString('zh-CN')}</small></td>
      <td>${escapeHtml(account.update_method)}${account.fx_mode==='auto'&&account.fx_rate?`<br><small>汇率 ${Number(account.fx_rate).toFixed(6)} · ${escapeHtml(account.fx_updated_at||'')}</small>`:''}</td>
      <td class="num ${value < 0 ? 'down' : ''}">${money.format(value)}</td>
      <td class="num">${account.investment_linked?'<button class="btn" data-jump-investment>管理持仓</button>':`<button class="btn" data-edit-account="${account.id}">编辑</button>`} <button class="btn" data-delete-account="${account.id}">删除</button></td>
    </tr>`;
  }).join('');
  const assetTotal = state.accounts.filter(account => account.kind === 'asset').reduce((sum, account) => sum + account.value_cny, 0);
  const liabilityTotal = state.accounts.filter(account => account.kind === 'liability').reduce((sum, account) => sum + account.value_cny, 0);
  const cashTotal = state.accounts.filter(a=>a.kind==='asset' && wealthGroup(a)==='cash').reduce((n,a)=>n+Number(a.value_cny),0);
  const summaryValues = document.querySelectorAll('.accounts-summary strong');
  summaryValues[0].textContent = money.format(cashTotal);
  summaryValues[1].textContent = money.format(assetTotal-cashTotal);
  summaryValues[2].textContent = money.format(liabilityTotal);
  const removed=payload.deleted||[];
  el('deletedAccounts').hidden=!removed.length;
  el('deletedCount').textContent='已删除账户（'+removed.length+'）';
  el('deletedRows').innerHTML=removed.map(a=>`<div class="deleted-row"><div>${escapeHtml(a.name)}<small>${escapeHtml(a.category)} · ${trendFormat(a.value_cny,'CNY')} · ${aiDate(a.deleted_at)} 删除</small></div><button class="btn" data-restore-account="${a.id}">恢复</button></div>`).join('');
  document.querySelectorAll('[data-delete-account]').forEach(btn=>btn.onclick=()=>changeAccountStatus(state.accounts.find(a=>a.id===Number(btn.dataset.deleteAccount))));
  document.querySelectorAll('[data-restore-account]').forEach(btn=>btn.onclick=()=>changeAccountStatus(removed.find(a=>a.id===Number(btn.dataset.restoreAccount)),true));
  document.querySelectorAll('[data-edit-account]').forEach(btn=>btn.addEventListener('click',()=>openAccountEditor(Number(btn.dataset.editAccount))));
  document.querySelectorAll('[data-jump-investment]').forEach(b=>b.onclick=()=>switchView('investments'));
  refreshWealthOwnerFilter();
  applyAccountFilters();
  renderAllocation();
  renderFamilyDashboard();renderWealthStress();
  const read=el('youyuReadStatus');if(read)read.textContent='账本读取 '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
  fillAccountSelect();
}

function refreshWealthOwnerFilter(){
 const select=el('youyuOwnerFilter');if(!select)return;
 const old=select.value,owners=[...new Set(state.accounts.map(a=>a.owner_label||'未标记'))].sort();
 select.innerHTML='<option value="">全部归属</option>'+owners.map(owner=>'<option value="'+escapeHtml(owner)+'">'+escapeHtml(owner)+'</option>').join('');
 select.value=owners.includes(old)?old:'';
}
function applyAccountFilters(){
 const keyword=el('accountSearch').value.toLowerCase(),kind=el('accountKindFilter')?.value||'全部类型',owner=el('youyuOwnerFilter')?.value||'';
 const groups={'现金账户':'cash','投资资产':'stock','基金与理财':'fund','房产':'home','保障与养老':'pension','其他资产':'other'};
 document.querySelectorAll('#accountsTable tbody tr').forEach((row,i)=>{
   const a=state.accounts[i];if(!a){row.hidden=true;return;}
   const matches=kind==='全部类型'||(kind==='负债'?a.kind==='liability':a.kind==='asset'&&wealthGroup(a)===groups[kind]);
   row.hidden=!row.textContent.toLowerCase().includes(keyword)||!matches||Boolean(owner&&(a.owner_label||'未标记')!==owner);
 });
}

function labelForType(type) {
  return { income: '收入', expense: '支出', transfer: '转账', trade: '证券交易', repayment: '还款' }[type] || type;
}

function renderTransactions() {
  const keyword = document.getElementById('transactionSearch').value.toLowerCase();
  const type = document.getElementById('transactionType').value;
  const visible = state.transactions.filter(row => {
    return (!keyword || `${row.merchant} ${row.note} ${row.category}`.toLowerCase().includes(keyword)) && (type === 'all' || row.type === type);
  });
  document.querySelector('#transactionsTable tbody').innerHTML = visible.map(row => {
    const signedClass = row.amount > 0 ? 'up' : row.type === 'transfer' ? '' : 'down';
    const detail = row.type === 'repayment' ? `本金 ${txMoney(row.principal_amount,row.currency)} · 利息 ${txMoney(row.interest_amount,row.currency)}` : row.note;
    return `<tr data-type="${row.type}">
      <td>${escapeHtml(row.occurred_on)}</td>
      <td><strong>${escapeHtml(row.merchant)}</strong><br><small>${escapeHtml(detail)}</small></td>
      <td>${escapeHtml(row.category)}</td>
      <td>${escapeHtml(row.account_name || '未指定')}</td>
      <td><span class="tag ${row.type === 'income' ? 'good' : ''}">${labelForType(row.type)}</span></td>
      <td class="num ${signedClass}">${row.type === 'transfer' ? '' : row.amount > 0 ? '+ ' : '- '}${txMoney(Math.abs(row.amount),row.currency)}</td>
    </tr>`;
  }).join('');
}

async function loadTransactions() {
  const payload = await api('/app/fm/api/transactions');
  state.transactions = payload.transactions;
  renderTransactions();
  const recent = document.getElementById('recentActivity');
  if (recent) {
    recent.innerHTML = state.transactions.filter(r=>r.type!=='transfer').slice(0, 3).map(row => `<div class="activity">
      <div class="activity-icon"><i data-lucide="receipt"></i></div>
      <div><strong>${escapeHtml(row.merchant)}</strong><small>${escapeHtml(row.account_name || '未指定')} · ${escapeHtml(row.category)}</small></div>
      <div class="activity-amount ${row.amount > 0 ? 'up' : 'down'}">${row.amount > 0 ? '+ ' : '- '}${txMoney(Math.abs(row.amount),row.currency)}<small>${escapeHtml(row.occurred_on)}</small></div>
    </div>`).join('');
    if (!state.transactions.length) recent.textContent='暂无流水';
    refreshIcons();
  }
}

function fillAccountSelect() {
  const select = document.getElementById('entryAccount');
  if (!select) return;
  select.innerHTML = '<option value="">未指定账户</option>' + state.accounts.map(account => `<option value="${account.id}">${escapeHtml(account.name)}</option>`).join('');
}

async function saveEntry() {
  const amount = document.getElementById('entryAmount').value.trim();
  const merchant = document.getElementById('entryMerchant').value.trim();
  if (!amount || !merchant) return showToast('请填写金额和交易方');
  await api('/app/fm/api/transactions', {
    method: 'POST',
    body: JSON.stringify({
      occurredOn: document.getElementById('entryDate').value,
      merchant,
      accountId: document.getElementById('entryAccount').value || null,
      currency: state.accounts.find(a=>a.id===Number(document.getElementById('entryAccount').value))?.currency || 'CNY',
      category: document.getElementById('entryCategory').value,
      type: state.entryType,
      amount: Number(amount),
      note: document.getElementById('entryNote').value
    })
  });
  document.getElementById('entryAmount').value = '';
  document.getElementById('entryMerchant').value = '';
  document.getElementById('entryNote').value = '';
  closeModal('addModal');
  await Promise.all([loadSummary(), loadTransactions(), loadBudgets()]);
  showToast('流水已保存到数据库');
  switchView('transactions');
}

function renderBudgets() {
  const container = document.querySelector('.budget-list');
  container.innerHTML = state.budgets.map(budget => {
    const ratio = budget.monthly_limit ? budget.spent / budget.monthly_limit : 0;
    const percent = Math.round(ratio * 100);
    const tone = ratio >= 1 ? 'danger' : ratio >= budget.warning_threshold ? 'warn' : '';
    const remaining = budget.monthly_limit - budget.spent;
    return `<article class="card budget-row">
      <div class="budget-name"><i><span>${escapeHtml(budget.category.slice(0, 1))}</span></i><div><strong>${escapeHtml(budget.category)}</strong><small>达到 ${Math.round(budget.warning_threshold * 100)}% 时提醒</small></div></div>
      <div><div class="budget-meta"><span>已用 ${money.format(budget.spent)}</span><span>${percent}%</span></div><div class="progress ${tone}"><span style="width:${Math.min(percent, 100)}%"></span></div><div class="budget-meta"><span>${ratio >= 1 ? `已超支 ${money.format(-remaining)}` : ratio >= budget.warning_threshold ? '已触发预警' : '状态正常'}</span><span>${remaining >= 0 ? `剩余 ${money.format(remaining)}` : '需复盘'}</span></div></div>
      <div class="budget-number"><strong>${money.format(budget.monthly_limit)}</strong><small>月度预算</small><button class="btn" data-edit-budget="${budget.id}">编辑</button></div>
    </article>`;
  }).join('');
  container.querySelectorAll('[data-edit-budget]').forEach(btn=>btn.addEventListener('click',()=>openBudgetSettings(Number(btn.dataset.editBudget))));
  if (!state.budgets.length) container.textContent='尚未设置预算，请点击预算设置新增';
  renderAlerts();
  const total = state.budgets.reduce((sum, item) => sum + item.monthly_limit, 0);
  const spent = state.budgets.reduce((sum, item) => sum + item.spent, 0);
  const metricValues = document.querySelectorAll('#budgetsView .metric-value');
  metricValues[0].textContent = money.format(total);
  metricValues[1].textContent = money.format(spent);
  metricValues[2].textContent = money.format(total - spent);
  metricValues[3].textContent = '—';
  document.querySelectorAll('#budgetsView .metric-foot').forEach((e,i)=>e.textContent=['按已设置分类预算汇总','按对应分类实际支出汇总','预算减去已使用金额','暂无预测数据'][i]);
}

async function loadBudgets() {
  const payload = await api('/app/fm/api/budgets');
  state.budgets = payload.budgets;
  renderBudgets();
}

const activeReportPeriod=()=>document.querySelector('[data-period].active')?.dataset.period||'month';
async function loadReport(period) {
  const currency=el('reportCurrency').value;
  const report = await api(`/app/fm/api/reports?period=${period}&currency=${currency}`);
  if(currency!==el('reportCurrency').value||period!==activeReportPeriod())return;
  const format=n=>txMoney(n,currency);
  document.getElementById('reportIncome').textContent = format(report.income);
  document.getElementById('reportExpense').textContent = format(report.expense);
  document.getElementById('reportRate').textContent = `${(report.savingsRate * 100).toFixed(1)}%`;
  document.getElementById('reportSubtitle').textContent = `${report.from} — ${report.to}`;
  document.getElementById('reportSavings').textContent='结余 '+format(report.savings);
  renderCashflowChart(report);
  const list = document.querySelector('#reportsView .bar-list');
  if (!report.categories.length) list.textContent='本期暂无支出';
  const max = Math.max(...report.categories.map(item => item.amount), 1);
  if (report.categories.length) list.innerHTML = report.categories.map(item => `<div class="bar-row"><span>${escapeHtml(item.category)}</span><div class="bar-track"><div class="bar" style="width:${Math.max(4, item.amount / max * 100)}%"></div></div><span class="num">${format(item.amount)}</span></div>`).join('');
}

const el=id=>document.getElementById(id);
const txMoney=(n,c='CNY')=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:c}).format(n);
const accountOptions=(first)=>'<option value="">'+first+'</option>'+state.accounts.map(a=>'<option value="'+a.id+'">'+escapeHtml(a.name)+'</option>').join('');
const jsonWrite=(method,body)=>({method,body:JSON.stringify(body)});
let csvDraft=null, csvBusy=false;
function resetCsvPreview(){
  csvDraft=null;
  el('importPreview').classList.add('hidden');
  el('importStatus').textContent='';
  el('confirmImport').disabled=true;
}
function lockCsv(busy){
  csvBusy=busy;
  for(const id of ['importFile','importAccount','previewImport'])el(id).disabled=busy;
  el('confirmImport').disabled=busy||!csvDraft;
}
async function handleCsv(commit){
  if(csvBusy||(commit&&!csvDraft))return;
  lockCsv(true);
  try{
    if(!commit){
      resetCsvPreview();
      const file=el('importFile').files[0];
      if(!file||!/\.csv$/i.test(file.name)||file.size>900000)throw Error('请选择不超过 900 KB 的 .csv 文件');
      const bytes=await file.arrayBuffer();
      let csv;try{csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
      catch{csv=new TextDecoder('gb18030',{fatal:true}).decode(bytes)}
      const body={csv,accountId:el('importAccount').value,filename:file.name};
      const p=await api('/app/fm/api/import/preview',jsonWrite('POST',body));
      el('importStatus').textContent=p.total+' 条 · 可导入 '+p.importable+' 条 · 重复 '+p.duplicates+' 条。下方最多显示 20 条。';
      el('importPreview').querySelector('tbody').innerHTML=p.rows.map(r=>'<tr><td>'+escapeHtml(r.occurredOn)+'</td><td>'+escapeHtml(r.merchant)+'</td><td>'+txMoney(r.amount,r.currency)+'</td><td>'+(r.duplicate?'重复，跳过':'可导入')+'</td></tr>').join('');
      el('importPreview').classList.remove('hidden');
      if(p.importable)csvDraft=body;
    }else{
      const p=await api('/app/fm/api/import/commit',jsonWrite('POST',csvDraft));
      resetCsvPreview();el('importFile').value='';
      closeModal('importModal');
      showToast('已导入 '+p.imported+' 条，跳过 '+p.duplicates+' 条重复流水');
      refreshLedgerViews();
    }
  }catch(e){el('importStatus').textContent=e.message}
  finally{lockCsv(false)}
}
function refreshLedgerViews(){
  Promise.all([loadSummary(),loadTransactions(),loadBudgets()]).catch(()=>showToast('已保存，列表刷新失败，请刷新页面查看'));
}
const ledgerStatus=t=>{el('ledgerStatus').textContent=t};
function renderLedgerEditor(fields,old){
  const result=el('ledgerResult');
  const input=(label,key,value,attrs='')=>'<div class="field"><label>'+label+'<input class="input" name="'+key+'" value="'+escapeHtml(value??'')+'" '+attrs+'></label></div>';
  const option=(v,label,active)=>'<option value="'+v+'"'+(v===active?' selected':'')+'>'+label+'</option>';
  result.innerHTML='<form id="ledgerForm"><h3>'+(old?'核对修改':'核对新流水')+'</h3>'+
    (old?'<p>当前：'+escapeHtml(old.merchant)+' · '+txMoney(Math.abs(old.amount),old.currency)+' · '+escapeHtml(old.occurred_on)+'</p>':'')+
    '<div class="form-grid">'+input('交易摘要','merchant',fields.merchant,'required maxlength="120"')+input('日期','occurredOn',fields.occurredOn,'type="date" required')+
    '<div class="field"><label>类型<select name="type">'+option('expense','支出',fields.type)+option('income','收入',fields.type)+'</select></label></div>'+
    input('金额','amount',fields.amount,'type="number" min="0.01" step="0.01" required')+
    '<div class="field"><label>币种<select name="currency">'+['CNY','USD','HKD'].map(c=>option(c,c,fields.currency)).join('')+'</select></label></div>'+
    input('分类','category',fields.category,'maxlength="100"')+
    '<div class="field"><label>账户<select name="accountId">'+accountOptions('未指定账户')+'</select></label></div></div>'+
    '<div style="display:flex;gap:8px;margin-top:12px"><button class="btn primary" type="submit">'+(old?'确认修改':'保存流水')+'</button><button class="btn" type="button" id="ledgerCancel">取消</button></div></form>';
  const form=el('ledgerForm');
  if(old?.account_id&&!state.accounts.some(a=>a.id===old.account_id)){
    form.elements.accountId.add(new Option((old.account_name||'原账户')+'（已删除）',old.account_id));
  }
  form.elements.accountId.value=fields.accountId??'';
  el('ledgerCancel').onclick=()=>{result.textContent='';ledgerStatus('已取消，流水未变更')};
  form.onsubmit=async e=>{
    e.preventDefault();
    const btn=form.querySelector('[type=submit]');
    if(btn.disabled)return;
    btn.disabled=true;
    ledgerStatus('正在保存…');
    const data=Object.fromEntries(new FormData(form));
    if(old){
      data.note=old.note;data.principalAmount=old.principal_amount;data.interestAmount=old.interest_amount;
      data.version=JSON.stringify(['occurred_on','merchant','category','account_id','type','amount','expense_amount','principal_amount','interest_amount','currency','note'].map(k=>old[k]));
    }
    try{
      await api('/app/fm/api/transactions'+(old?'/'+old.id:''),jsonWrite(old?'PUT':'POST',data));
      if(form.isConnected){result.textContent='';el('ledgerText').value='';ledgerStatus(old?'流水已修改':'流水已保存')}
      refreshLedgerViews();
    }catch(e){if(form.isConnected)ledgerStatus(e.message)}
    finally{btn.disabled=false}
  };
}
function renderLedgerReply(p){
  const result=el('ledgerResult');
  if(p.mode==='unknown'){ledgerStatus('这句话没能识别。试试「昨天午饭花了 48 元」');return}
  ledgerStatus(p.source==='fallback'?'模型暂不可用，已用基础解析，请核对。':p.source==='local'?'当前使用基础解析。':'');
  if(p.mode==='create'){renderLedgerEditor(p.fields);return}
  const rows=p.rows;
  if(!rows.length){result.textContent='没有找到匹配的流水。';return}
  const edit=r=>renderLedgerEditor({occurredOn:r.occurred_on,merchant:r.merchant,category:r.category,type:r.type,amount:p.mode==='edit'?(p.amount??Math.abs(r.amount)):Math.abs(r.amount),currency:r.currency,accountId:r.account_id},r);
  if(p.mode==='edit'&&rows.length===1){edit(rows[0]);return}
  const count=p.totals.reduce((sum,x)=>sum+x.count,0);
  result.innerHTML='<h3>'+(p.mode==='edit'?'选择要修改的一笔':'查询结果 · '+count+' 笔')+'</h3>'+
    (p.mode==='query'?'<small>'+escapeHtml([p.fromDay?(p.fromDay===p.toDay?p.fromDay:p.fromDay+' — '+p.toDay):'全部日期',p.category].filter(Boolean).join(' · '))+'</small><p>'+p.totals.map(t=>labelForType(t.type)+' '+txMoney(t.amount,t.currency)).join(' · ')+'</p>':'')+
    (count>rows.length?'<small>仅显示最近 '+rows.length+' 笔，可补充日期缩小范围。</small>':'')+
    rows.map((r,i)=>'<div class="toolbar" style="margin-top:8px"><span>'+escapeHtml(r.occurred_on)+' · '+escapeHtml(r.merchant)+' · '+escapeHtml(r.account_name||'未指定账户')+' · '+txMoney(r.amount,r.currency)+'</span><button class="btn" data-ledger-edit="'+i+'" type="button">修改</button></div>').join('');
  result.querySelectorAll('[data-ledger-edit]').forEach(b=>b.onclick=()=>edit(rows[Number(b.dataset.ledgerEdit)]));
}
function bindLedger(){
  const text=el('ledgerText'), button=el('ledgerRun'), mic=el('ledgerMic');
  let revision=0,recognition=null;
  text.addEventListener('input',()=>{revision++;el('ledgerResult').textContent='';ledgerStatus('')});
  button.onclick=async()=>{
    if(button.disabled)return;
    const value=text.value.trim();
    if(!value){ledgerStatus('请先输入一句话或使用麦克风');return}
    const request=++revision;
    button.disabled=true;ledgerStatus('正在识别…');el('ledgerResult').textContent='';
    try{
      const p=await api('/app/fm/api/ledger/interpret',jsonWrite('POST',{text:value}));
      if(request===revision)renderLedgerReply(p);
    }catch(e){if(request===revision)ledgerStatus(e.message)}
    finally{button.disabled=false}
  };
  mic.onclick=()=>{
    if(recognition){recognition.stop();return}
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Recognition){ledgerStatus('当前浏览器不支持语音识别，可以直接输入文字。');return}
    try{
      recognition=new Recognition();recognition.lang='zh-CN';
      recognition.onresult=e=>{
        text.value=e.results[0][0].transcript.slice(0,500);
        text.dispatchEvent(new Event('input'));
        if(!button.disabled)button.click();
        else ledgerStatus('语音已转成文字，请点「处理这句话」。');
      };
      recognition.onerror=()=>ledgerStatus('没能完成语音识别，请检查麦克风权限，或直接输入文字。');
      recognition.onend=()=>{recognition=null;mic.querySelector('span').textContent='开始说话'};
      recognition.start();
      mic.querySelector('span').textContent='结束说话';
      ledgerStatus('正在听…');
    }catch{recognition=null;ledgerStatus('无法启动麦克风，可以直接输入文字。')}
  };
}

function refreshIcons() {
  if(!document.createElementNS)return;
  // Local, fixed outline glyphs. No remote script executes in the authenticated app.
  const paths={
    'layout-dashboard':'M3 3h7v7H3z M14 3h7v11h-7z M3 14h7v7H3z M14 18h7v3h-7z',
    'wallet-cards':'M3 6h18v13H3z M3 9h18 M15 14h4', 'wallet':'M3 5h17v15H3z M15 10h7v5h-7z',
    'arrow-left-right':'M4 7h16m-5 -5 5 5-5 5 M20 17H4m5-5-5 5 5 5',
    'building-2':'M4 21V3h12v18 M16 9h4v12 M2 21h20 M7 7h2m3 0h1 M7 11h2m3 0h1 M7 15h2m3 0h1',
    'landmark':'M2 10L12 3l10 7H2 M4 10v9m5-9v9m6-9v9m5-9v9 M2 21h20',
    'chart-line':'M3 3v18h18 M6 15l5-5 4 3 6-7',
    'chart-no-axes-combined':'M4 17v4 M9 12v9 M14 15v6 M19 7v14 M3 11l6-5 5 3 7-6',
    'database':'M3 5c0-2 4-3 9-3s9 1 9 3-4 3-9 3-9-1-9-3z M3 5v14c0 2 4 3 9 3s9-1 9-3V5 M3 12c0 2 4 3 9 3s9-1 9-3',
    'sparkles':'M12 2l2.5 6.5L21 11l-6.5 2.5L12 20l-2.5-6.5L3 11l6.5-2.5z M20 2v4m-2-2h4 M3 18v4m-2-2h4',
    'settings':'M10 3h4l1 3 3 1 3 2-1 4 1 3-3 2-3 1-1 3h-4l-1-3-3-1-3-2 1-3-1-4 3-2 3-1z M12 9a3 3 0 1 0 .001 6A3 3 0 0 0 12 9z',
    'settings-2':'M4 7h16 M4 17h16 M8 4v6 M16 14v6',
    'log-out':'M10 3H3v18h7 M8 12h13 M16 7l5 5-5 5',
    'plus':'M12 5v14 M5 12h14','x':'M6 6l12 12 M18 6L6 18',
    'search':'M10 3a7 7 0 1 0 .001 14A7 7 0 0 0 10 3z M15 15l6 6',
    'receipt':'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h8 M8 16h5',
    'receipt-text':'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h8 M8 16h5',
    'file-up':'M5 3h9l5 5v13H5z M14 3v6h5 M12 18v-7 M9 14l3-3 3 3',
    'file-down':'M5 3h9l5 5v13H5z M14 3v6h5 M12 11v7 M9 15l3 3 3-3',
    'download':'M12 3v13 M7 11l5 5 5-5 M4 17v4h16v-4',
    'circle-dollar-sign':'M12 2a10 10 0 1 0 .001 20A10 10 0 0 0 12 2z M12 6v12 M15 8h-5a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H9',
    'target':'M12 2a10 10 0 1 0 .001 20A10 10 0 0 0 12 2z M12 6a6 6 0 1 0 .001 12A6 6 0 0 0 12 6z M12 10v4',
    'circle-gauge':'M12 2a10 10 0 1 0 .001 20A10 10 0 0 0 12 2z M6 14a6 6 0 0 1 12 0 M12 14l4-5',
    'shield-check':'M12 2l8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z M8 12l3 3 5-6',
    'scan-line':'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M4 12h16',
    'mic':'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v4 M8 22h8'
  };
  for(const item of document.querySelectorAll('i[data-lucide]')){
    const name=item.getAttribute('data-lucide'),path=paths[name]||'M5 12h14 M12 5v14';
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:'20',height:'20',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',class:'lucide lucide-'+name}))svg.setAttribute(k,v);
    const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',path);svg.append(p);item.replaceWith(svg);
  }
}

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
  document.querySelectorAll('[data-jump]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.jump)));
  document.getElementById('addBtn').addEventListener('click', () => openModal('addModal'));
  el('importBtn').addEventListener('click',()=>{
    if(csvBusy)return;
    const previous=el('importAccount').value;
    el('importAccount').innerHTML=accountOptions('按 CSV 匹配 / 未指定');
    el('importAccount').value=previous||'';
    openModal('importModal');
  });
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => closeModal(button.dataset.close)));
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click', event => { if (event.target === backdrop) closeModal(backdrop.id); }));
  document.querySelectorAll('[data-entry]').forEach(button => button.addEventListener('click', () => {
    state.entryType = button.dataset.entry;
    document.querySelectorAll('[data-entry]').forEach(item => item.classList.toggle('active', item === button));
  }));
  document.getElementById('saveEntry').addEventListener('click', () => saveEntry().catch(error => showToast(error.message)));
  document.getElementById('accountSearch').addEventListener('input', event => {
    const keyword = event.target.value.toLowerCase();
    document.querySelectorAll('#accountsTable tbody tr').forEach(row => row.hidden = !row.textContent.toLowerCase().includes(keyword));
  });
  document.getElementById('transactionSearch').addEventListener('input', renderTransactions);
  document.getElementById('transactionType').addEventListener('change', renderTransactions);
  document.getElementById('exportTransactions').addEventListener('click', () => { location.href = '/app/fm/api/export/transactions.csv'; });
  document.getElementById('exportReport').addEventListener('click', () => { location.href='/app/fm/api/export/report.csv?period='+activeReportPeriod(); });
  document.querySelectorAll('[data-period]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-period]').forEach(item => item.classList.toggle('active', item === button));
    loadReport(button.dataset.period).catch(error => showToast(error.message));
  }));
  for(const id of ['importFile','importAccount'])el(id).addEventListener('change',resetCsvPreview);
  el('reportCurrency').onchange=()=>loadReport(activeReportPeriod()).catch(e=>showToast(e.message));
  el('previewImport').onclick=()=>handleCsv(false);
  el('confirmImport').onclick=()=>handleCsv(true);
  bindLedger();
}

function bindDigest(){
 const form=document.getElementById('digestForm'),fields=form.querySelector('fieldset');
 const el=id=>document.getElementById('digest'+id);
 const hint=message=>{el('Hint').textContent=message;};
 const path='/app/fm/api/digest';
 let revision='',sender='';
 function render(c){
  revision=c.revision;
  sender=c.sender;
  el('From').value=sender;
  el('To').value=c.recipient;
  el('Time').value=c.sendTime;
  el('On').checked=c.enabled;
  el('Secret').value='';
  el('Secret').placeholder=c.hasSecret?'已加密保存，留空保留原授权码':'请勿填写邮箱登录密码';
  el('Resend').disabled=el('Test').disabled=!c.hasSecret;
  const statuses={sent:'已提交邮件服务器',missing:'无昨日快照',failed:'发送失败',unknown:'投递状态未知，请核对邮箱',sending:'发送中'};
  el('State').textContent=[c.enabled?'每日 '+c.sendTime:'未开启',c.last?c.last.day+' 日报'+statuses[c.last.status]:''].filter(Boolean).join(' · ');
  hint(c.unreadable?'原设置无法解密，请重新填写。':c.enabled?'当前收件邮箱为 '+c.recipient+'，更改后请保存。':'建议先保存并发送测试邮件，确认收到后再开启。测试邮件不含资产数据。');
  fields.disabled=false;
 }
 form.oninput=()=>{
  el('Resend').disabled=el('Test').disabled=true;
  hint(sender&&sender!==el('From').value.trim()?'更换发件邮箱需要重新填写授权码。':'请保存更改，发送时以最新保存的邮箱和时间为准。');
 };
 async function submit(test){
  fields.disabled=true;
  hint(test?'正在发送测试邮件…':'正在保存…');
  try{
   const body=test?{revision}:{revision,sender:el('From').value,recipient:el('To').value,secret:el('Secret').value,sendTime:el('Time').value,enabled:el('On').checked};
   const data=await api(path+(test?'/test':''),{method:'POST',body:JSON.stringify(body)});
   if(test)hint('测试邮件已提交，请检查 '+el('To').value+' 的收件箱和垃圾邮件。');
   else{render(data);hint(data.enabled?'已保存，下次发送至 '+data.recipient:'已保存，自动发送已关闭。');}
  }catch(e){hint(e.message);}
  finally{fields.disabled=false;}
 }
 form.onsubmit=e=>{e.preventDefault();submit(false);};
 el('Test').onclick=()=>submit(true);
 el('Resend').onclick=async()=>{
  if(!window.confirm('将昨日的完整资产负债和持仓日报补发至 '+el('To').value+'，不改变每日发送计划。确认发送？'))return;
  fields.disabled=true;
  hint('正在补发今日日报…');
  try{
   const result=await api(path+'/resend',{method:'POST',body:JSON.stringify({revision})});
   hint(result.day+' 日终报告已提交邮件服务器，请检查 '+el('To').value+' 的收件箱。');
  }catch(e){hint(e.message);}
  finally{fields.disabled=false;}
 };
 api(path).then(render).catch(()=>{el('State').textContent='设置读取失败，请刷新重试';});
}

async function start() {
  const now=new Date();
  document.querySelector('.page-kicker').textContent=now.toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',weekday:'long'});
  document.getElementById('entryDate').value=now.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  editingAccountId=null;
  setupAccountForm();
  setupBudgetForm();
  bindEvents();
  bindTrend();
  bindDigest();
  bindInvestments();
  bindAssistant();
  bindDataCenter();
  bindWealthFeatures();
  document.querySelectorAll('[data-report-tab]').forEach(b=>b.onclick=()=>openReport(b.dataset.reportTab));
  document.getElementById('accountKindFilter').addEventListener('change',applyAccountFilters);
  document.getElementById('accountSearch').addEventListener('input',applyAccountFilters);
  window.addEventListener('resize',()=>{if(document.getElementById('dashboardView').classList.contains('active'))renderTrend();});
  refreshIcons();
  await loadAccounts();
  await Promise.all([loadSummary(), loadTransactions(), loadBudgets(), loadTrend()]);
  document.querySelector('.sync').textContent='已从服务器读取数据';
}


const distributionMoney=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY',minimumFractionDigits:2,maximumFractionDigits:2});
function accountDistribution(accounts,kind){
 const palette=kind==='asset'?['#18745f','#5697cf','#85c3a2','#786ab6','#dfab4a','#3e8394','#c57993','#53844c']:['#bc5b41','#e7a349','#94536e','#e28469','#8763a7','#99743b','#c16986','#bd8962'];
 const rows=accounts.filter(a=>a.kind===kind&&!a.deleted_at).map(a=>({
  name:a.name||a.category,category:a.category,amount:Math.round(Number(a.value_cny)*100)
 })).filter(a=>Number.isFinite(a.amount)&&a.amount>=0).sort((a,b)=>b.amount-a.amount);
 const total=rows.reduce((n,r)=>n+r.amount,0);
 const byCategory=new Map();
 for(const row of rows){
  const name=row.category||row.name||'未分类';
  if(!byCategory.has(name))byCategory.set(name,{name,amount:0});
  row.group=byCategory.get(name);
  row.group.amount+=row.amount;
 }
 const groups=[...byCategory.values()].filter(g=>g.amount).sort((a,b)=>b.amount-a.amount);
 function setPercent(r){
  r.share=total?r.amount/total*100:0;
  r.percent=r.share>0&&r.share<.01?'<0.01%':r.share<100&&r.share>=99.995?'>99.99%':r.share.toFixed(2)+'%';
 }
 let offset=0;
 groups.forEach((group,i)=>{
  setPercent(group);
  group.index=i;
  group.start=offset;
  group.mid=offset+group.share/2;
  offset+=group.share;
  group.color=palette[i]||`hsl(${(i*137.508+(kind==='asset'?158:12))%360} 48% 44%)`;
 });
 for(const row of rows){
  setPercent(row);
  row.color=row.amount?row.group.color:'#c3ced2';
 }
 return {rows,total,groups};
}
function renderAllocation(){
 for(const [kind,id,title] of [['asset','assetAllocation','资产'],['liability','liabilityAllocation','负债']]){
  const root=document.getElementById(id);
  const {rows,total,groups}=accountDistribution(state.accounts,kind);
  const active=rows.filter(r=>r.amount>0),zero=rows.slice(active.length);
  const amount=cents=>distributionMoney.format(cents/100);
  const tableRow=(r,i)=>{
   const tag=r.category&&r.category!==r.name?`<small>${escapeHtml(r.category)}</small>`:'';
   return `<${r.amount?'button type="button" data-account-part="'+i+'" aria-pressed="false"':'div'} class="balance-row">
    <span class="allocation-name"><i style="background:${r.color}"></i><span>${escapeHtml(r.name)}${tag}</span></span>
    <span class="balance-number">${amount(r.amount)}</span><span class="balance-rate">${escapeHtml(r.percent)}</span>
   </${r.amount?'button':'div'}>`;
  };
  const arcs=groups.map((r,i)=>`<circle data-arc="${i}" cx="110" cy="110" r="93" pathLength="100" fill="none" stroke="${r.color}" stroke-width="23" stroke-dasharray="${r.share} 100" stroke-dashoffset="-${r.start}"><title>${escapeHtml(r.name)} · ${amount(r.amount)} · ${escapeHtml(r.percent)}</title></circle>`).join('');
  // Follow the clockwise order on the right and reverse it on the left.
  const labels=side=>{
   const items=groups.filter(g=>(g.mid<=50)===(side==='right'));
   if(side==='left')items.reverse();
   return `<div class="balance-labels ${side}">${items.map(g=>`<button type="button" data-group="${g.index}" aria-pressed="false" style="--part:${g.color}"><span>${escapeHtml(g.name)}</span><strong>${escapeHtml(g.percent)}</strong></button>`).join('')}</div>`;
  };
  const chart=`<div class="balance-chart">${labels('left')}<div class="balance-plot"><svg viewBox="0 0 220 220" role="img" aria-label="${title}分布，合计 ${amount(total)}"><g transform="rotate(-90 110 110)">${arcs}</g></svg>
   <div class="balance-center"><span>总${title}</span><strong>${amount(total)}</strong><small>${active.length} 个非零账户</small></div></div>${labels('right')}</div>`;
  const empty=`<div class="dashboard-empty"><strong>暂无${title}</strong><span>${rows.length?'所有账户余额均为零':'尚未添加'+title+'账户'}</span></div>`;
  root.innerHTML=(total?chart:empty)+(rows.length?`<div class="balance-columns"><span>账户 / 分类</span><span>金额（人民币）</span><span>占比</span></div>`:'')+
   active.map(tableRow).join('')+(zero.length?`<details class="balance-zero"><summary>零余额账户（${zero.length}）</summary>${zero.map(tableRow).join('')}</details>`:'');
  if(!total)continue;
  const center=root.querySelector('.balance-center'),arcsList=root.querySelectorAll('[data-arc]'),buttons=root.querySelectorAll('[data-account-part]');
  if(!center)return;
  const labelButtons=root.querySelectorAll('[data-group]');
  let pinned=null;
  function highlight(r){
   const group=r?.group||r;
   center.children[0].textContent=r?r.name:'总'+title;
   center.children[1].textContent=amount(r?r.amount:total);
   center.children[2].textContent=r?r.percent:active.length+' 个非零账户';
   arcsList.forEach((arc,i)=>{arc.style.opacity=r&&groups[i]!==group?'.25':'1';});
   buttons.forEach((b,i)=>{
    b.classList.toggle('part-active',active[i]===r||active[i].group===r);
    b.setAttribute('aria-pressed',String(pinned===active[i]));
   });
   labelButtons.forEach(b=>{
    const g=groups[b.dataset.group];
    b.classList.toggle('part-active',group===g);
    b.setAttribute('aria-pressed',String(pinned===g));
   });
  }
  function bind(node,item){
   node.onmouseenter=node.onfocus=()=>highlight(item);
   node.onmouseleave=node.onblur=()=>highlight(pinned);
   node.onclick=()=>{pinned=pinned===item?null:item;highlight(pinned);};
  }
  buttons.forEach((node,i)=>bind(node,active[i]));
  arcsList.forEach((node,i)=>bind(node,groups[i]));
  labelButtons.forEach(node=>bind(node,groups[node.dataset.group]));
 }
}
function renderAlerts() {
 const e=document.querySelector('#dashboardView .alert-list');
 const list=state.budgets.filter(b=>b.monthly_limit>0&&b.spent/b.monthly_limit>=b.warning_threshold).sort((a,b)=>b.spent/b.monthly_limit-a.spent/a.monthly_limit);
 e.innerHTML=list.length?list.map(b=>{const ratio=b.spent/b.monthly_limit,remaining=b.monthly_limit-b.spent;return `<article class="budget-alert ${ratio>=1?'is-over':''}"><div class="budget-alert-title"><strong>${escapeHtml(b.category)}</strong><span>${Math.round(ratio*100)}% 已使用</span></div><div class="budget-alert-track" role="progressbar" aria-label="${escapeHtml(b.category)}预算已使用" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100,Math.round(ratio*100))}"><span style="width:${Math.min(100,Math.max(0,ratio*100))}%"></span></div><div class="budget-alert-detail"><span>已用 ${money.format(b.spent)} / ${money.format(b.monthly_limit)}</span><strong>${remaining>=0?'剩余 ':'超支 '}${money.format(Math.abs(remaining))}</strong></div></article>`;}).join(''):'<div class="dashboard-empty"><strong>暂无预算预警</strong><span>达到你设置的预警阈值时，会在这里提醒。</span></div>';
}

function setupAccountForm() {
 const modal=document.createElement('div');
 modal.id='accountModal'; modal.className='modal-backdrop';
 modal.setAttribute('role','dialog'); modal.setAttribute('aria-modal','true'); modal.setAttribute('aria-labelledby','accountModalTitle');
 modal.innerHTML=`<div class="modal"><div class="modal-head"><h2 id="accountModalTitle">新增账户</h2><button class="close" data-close="accountModal" aria-label="关闭">×</button></div>
 <form id="accountForm"><div class="modal-body"><div class="form-grid">
 <div class="field full"><label for="accountName">账户名称</label><input class="input" id="accountName" required maxlength="100" placeholder="例如：工资银行卡"></div>
 <div class="field"><label for="accountKind">账户性质</label><select id="accountKind"><option value="asset">资产</option><option value="liability">负债</option></select></div>
 <div class="field"><label for="accountCategory">分类</label><select id="accountCategory"><option>银行存款</option><option>支付账户</option><option>房产</option><option>股票</option><option>基金</option><option>定期存款</option><option>银行理财</option><option>现金</option><option>货币基金</option><option>债券</option><option>ETF</option><option>黄金</option><option>数字资产</option><option>汽车</option><option>房贷</option><option>信用卡</option><option>公积金</option><option>养老金</option><option>保险现金价值</option><option>企业股权</option><option>其他实物</option><option>受限资产</option><option>债权</option><option>长期负债</option><option>流动负债</option><option>其他</option></select></div>
 <div class="field"><label for="accountCurrency">币种</label><select id="accountCurrency"><option>CNY</option><option>USD</option><option>HKD</option></select></div>
 <div class="field"><label for="accountOriginal">原币金额</label><input class="input" id="accountOriginal" type="number" min="0" step="0.01" required value="0"></div>
 <div class="field full"><label for="accountFxMode">折算方式</label><select id="accountFxMode"><option value="auto">官方每日汇率自动折算</option><option value="manual">手动填写人民币价值</option></select><small id="accountFxStatus" role="status"></small></div><div class="field full"><label for="accountValue">人民币价值</label><input class="input" id="accountValue" type="number" min="0" step="0.01" required value="0"><small>资产和负债均填写正数。自动模式由服务器按官方参考汇率折算。</small></div>
 <div class="field full"><label for="accountNote">备注</label><input class="input" id="accountNote" maxlength="500"></div>
 <p id="accountError" role="alert" style="color:#aa5144"></p>
 </div></div><div class="modal-foot"><button type="button" class="btn" data-close="accountModal">取消</button><button class="btn primary" type="submit" id="saveAccountBtn">保存账户</button></div></form></div>`;
 document.body.appendChild(modal);
 document.getElementById('addAccountBtn').addEventListener('click',()=>{editingAccountId=null;document.getElementById('accountForm').reset();document.getElementById('accountModalTitle').textContent='新增账户';document.getElementById('accountError').textContent='';openModal('accountModal');updateAccountFx().catch(e=>showToast(e.message));document.getElementById('accountName').focus();});
 for(const id of ['accountOriginal','accountCurrency','accountFxMode'])document.getElementById(id).addEventListener(id==='accountOriginal'?'input':'change',()=>updateAccountFx().catch(e=>showToast(e.message)));
 document.getElementById('refreshFxBtn').addEventListener('click',refreshFxManagement);
 document.getElementById('accountForm').addEventListener('submit',saveAccount);
}
async function saveAccount(event) {
 event.preventDefault();
 const btn=document.getElementById('saveAccountBtn'),error=document.getElementById('accountError');
 if(btn.disabled)return;
 const name=document.getElementById('accountName').value.trim();
 const valueCny=Number(document.getElementById('accountValue').value), originalValue=Number(document.getElementById('accountOriginal').value);
 if(!name || !Number.isFinite(valueCny) || valueCny<0 || !Number.isFinite(originalValue) || originalValue<0){error.textContent='请填写账户名称和有效的非负金额';return;}
 btn.disabled=true;error.textContent='';
 try {
  await api('/app/fm/api/accounts'+(editingAccountId===null?'':'/'+editingAccountId),{method:editingAccountId===null?'POST':'PUT',body:JSON.stringify({name,kind:document.getElementById('accountKind').value,category:document.getElementById('accountCategory').value,currency:document.getElementById('accountCurrency').value,fxMode:document.getElementById('accountFxMode').value,valueCny,originalValue,updateMethod:'手动更新',note:document.getElementById('accountNote').value.trim()})});
  closeModal('accountModal');document.getElementById('accountForm').reset();
  await Promise.all([loadAccounts(),loadSummary()]);showToast('账户已保存到数据库');
 } catch(e){error.textContent=e.message;showToast(e.message);} finally{btn.disabled=false;}
}

function openAccountEditor(id){
 const a=state.accounts.find(a=>a.id===id);if(!a)return;
 editingAccountId=id;document.getElementById('accountModalTitle').textContent='编辑账户';
 const categorySelect=document.getElementById('accountCategory');if(!Array.from(categorySelect.options).some(o=>o.value===a.category)){const option=document.createElement('option');option.value=a.category;option.textContent=a.category;categorySelect.appendChild(option);}
 const fields={accountName:a.name,accountKind:a.kind,accountCategory:a.category,accountCurrency:a.currency,accountOriginal:a.original_value,accountValue:a.value_cny,accountNote:a.note,accountFxMode:a.fx_mode||'manual'};
 for(const [key,value] of Object.entries(fields))document.getElementById(key).value=value;
 document.getElementById('accountError').textContent='';openModal('accountModal');updateAccountFx().catch(e=>showToast(e.message));
}

var formFx=null,formFxPending=null,fxFormSequence=0;
async function updateAccountFx(){
 const seq=++fxFormSequence,c=document.getElementById('accountCurrency').value,mode=document.getElementById('accountFxMode').value;
 const input=document.getElementById('accountValue'),status=document.getElementById('accountFxStatus');input.readOnly=mode==='auto';
 if(mode==='manual'){status.textContent='使用手动填写值，不随每日汇率变化';return;}
 const amount=Number(document.getElementById('accountOriginal').value);
 if(c==='CNY'){input.value=Number.isFinite(amount)?amount:0;status.textContent='人民币无需换汇';return;}
 status.textContent='正在获取官方汇率…';
 try{
  if(!formFx||formFx.stale||new Date(formFx.fetchedAt).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})!==new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})){if(!formFxPending)formFxPending=api('/app/fm/api/fx').finally(()=>{formFxPending=null;});formFx=await formFxPending;}
  if(seq!==fxFormSequence)return;
  if(formFx.stale)throw Error(formFx.warning||'汇率更新失败，可选择手动折算');
  input.value=(amount*formFx.rates[c]).toFixed(2);status.textContent=`1 ${c} = ${formFx.rates[c].toFixed(6)} CNY；报价日期 ${formFx.quotedAt}；${formFx.source}`;
 }catch(e){if(seq===fxFormSequence)status.textContent=e.message;}
}
async function loadFxManagement(){
 const status=document.getElementById('fxStatus');status.textContent='正在同步官方数据…';
 try{
  const fx=await api('/app/fm/api/fx');formFx=fx;
  status.textContent=`${fx.stale?'同步异常，保留旧报价：'+(fx.warning||''):'已同步'}；官方报价日期 ${fx.quotedAt}；最近获取 ${new Date(fx.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}（北京时间）`;
  document.getElementById('fxRates').innerHTML=['USD','HKD'].map(c=>`<p><strong>1 ${c} = ${Number(fx.rates[c]).toFixed(6)} CNY</strong></p>`).join('');
 }catch(e){status.textContent=e.message;}
 const history=await api('/app/fm/api/fx/history');
 document.getElementById('fxHistory').innerHTML=history.history.length?`<table><thead><tr><th>报价日期</th><th>USD/CNY</th><th>HKD/CNY</th></tr></thead><tbody>${history.history.map(r=>`<tr><td>${escapeHtml(r.quoted_on)}</td><td>${Number(r.usd_cny).toFixed(6)}</td><td>${Number(r.hkd_cny).toFixed(6)}</td></tr>`).join('')}</tbody></table>`:'暂无记录';
 document.getElementById('fxJobs').innerHTML=history.jobs.length?history.jobs.map(j=>`<p>${escapeHtml(j.day)} · ${escapeHtml({running:'进行中',failed:'失败',success:'成功'}[j.status]||j.status)} · ${escapeHtml(j.message||'')}</p>`).join(''):'暂无自动同步记录';
}
async function refreshFxManagement(){
 const btn=document.getElementById('refreshFxBtn');if(btn.disabled)return;btn.disabled=true;
 try{const fx=await api('/app/fm/api/fx',{method:'POST',body:'{}'});formFx=fx;await Promise.all([loadAccounts(),loadSummary()]);await loadFxManagement();showToast(fx.stale?(fx.warning||'同步失败，保留原值'):'汇率已同步，自动折算账户已更新');}catch(e){document.getElementById('fxStatus').textContent=e.message;showToast(e.message);}finally{btn.disabled=false;}
}

var editingBudgetId=null;
function setupBudgetForm(){
 const modal=document.createElement('div');modal.id='budgetModal';modal.className='modal-backdrop';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-labelledby','budgetModalTitle');
 modal.innerHTML=`<div class="modal"><div class="modal-head"><h2 id="budgetModalTitle">预算设置</h2><button class="close" data-close="budgetModal" aria-label="关闭">×</button></div><form id="budgetForm"><div class="modal-body"><div class="field"><label for="budgetChoice">选择预算</label><select id="budgetChoice"></select></div><div class="field"><label for="budgetCategory">消费分类</label><input class="input" id="budgetCategory" list="budgetCategories" required maxlength="100" placeholder="与流水分类保持一致"><datalist id="budgetCategories"><option value="日常消费"><option value="居住"><option value="交通出行"><option value="其他"></datalist></div><div class="field"><label for="budgetLimit">月度预算（人民币元）</label><input class="input" id="budgetLimit" type="number" min="0.01" step="0.01" required></div><div class="field"><label for="budgetThreshold">预警阈值（%）</label><input class="input" id="budgetThreshold" type="number" min="1" max="100" step="1" value="90" required></div><p id="budgetError" role="alert" style="color:#aa5144"></p><small>预算按北京时间自然月统计。达到设定阈值时在总览中提醒。</small></div><div class="modal-foot"><button class="btn" type="button" data-close="budgetModal">取消</button><button class="btn primary" type="submit" id="saveBudgetBtn">保存预算</button></div></form></div>`;
 document.body.appendChild(modal);
 document.getElementById('budgetSettingsBtn').addEventListener('click',()=>openBudgetSettings(null));
 document.getElementById('budgetChoice').addEventListener('change',e=>populateBudget(e.target.value?Number(e.target.value):null));
 document.getElementById('budgetForm').addEventListener('submit',saveBudget);
}
function populateBudget(id){
 const b=state.budgets.find(b=>b.id===id);editingBudgetId=b?b.id:null;
 document.getElementById('budgetChoice').value=b?String(b.id):'';
 document.getElementById('budgetCategory').value=b?b.category:'';
 document.getElementById('budgetLimit').value=b?b.monthly_limit:'';
 document.getElementById('budgetThreshold').value=b?Math.round(b.warning_threshold*100):90;
 document.getElementById('budgetError').textContent='';
}
async function openBudgetSettings(id){
 try{await loadBudgets();document.getElementById('budgetChoice').innerHTML='<option value="">新增分类预算</option>'+state.budgets.map(b=>`<option value="${b.id}">${escapeHtml(b.category)}</option>`).join('');populateBudget(id);openModal('budgetModal');}catch(e){showToast(e.message);}
}
async function saveBudget(event){
 event.preventDefault();const btn=document.getElementById('saveBudgetBtn'),error=document.getElementById('budgetError');if(btn.disabled)return;
 const category=document.getElementById('budgetCategory').value.trim(),monthlyLimit=Number(document.getElementById('budgetLimit').value),warningThreshold=Number(document.getElementById('budgetThreshold').value)/100;
 if(!category||!Number.isFinite(monthlyLimit)||monthlyLimit<=0||!Number.isFinite(warningThreshold)||warningThreshold<.01||warningThreshold>1){error.textContent='请填写分类、正数预算及1%至100%的阈值';return;}
 btn.disabled=true;error.textContent='';try{
  await api('/app/fm/api/budgets'+(editingBudgetId===null?'':'/'+editingBudgetId),{method:editingBudgetId===null?'POST':'PUT',body:JSON.stringify({category,monthlyLimit,warningThreshold})});
  closeModal('budgetModal');await loadBudgets();showToast('预算已保存到数据库');
 }catch(e){error.textContent=e.message;showToast(e.message);}finally{btn.disabled=false;}
}

let trendData, trendRequest=0;
const trendElement=id=>document.getElementById(id);
const trendFormat=(value,currency)=>value==null?'暂无数据':new Intl.NumberFormat('zh-CN',{style:'currency',currency,maximumFractionDigits:2}).format(value);
function bindTrend(){
  for(const id of ['trendCurrency','trendMetric'])trendElement(id)?.addEventListener('change',renderTrend);
  trendElement('trendDays')?.addEventListener('change',()=>loadTrend());
  trendElement('trendDate')?.addEventListener('change',event=>loadTrend(event.target.value));
}
async function loadTrend(day){
  const chart=trendElement('trendChart');
  if(!chart)return;
  const request=++trendRequest;
  try{
    const params=new URLSearchParams({days:trendElement('trendDays').value});
    if(day)params.set('day',day);
    const payload=await api('/app/fm/api/trend?'+params);
    if(request!==trendRequest)return;
    trendData=payload;
    const date=trendElement('trendDate');
    date.innerHTML=payload.points.map(point=>`<option value="${escapeHtml(point.day)}">${escapeHtml(point.day)}</option>`).join('');
    date.value=payload.detail?.day||'';
    trendElement('trendDateLabel').hidden=!payload.points.length;
    renderTrend();
    renderWealthNetChange();
  }catch(error){
    if(request!==trendRequest)return;
    trendData=null;
    chart.textContent='趋势加载失败：'+error.message;
    trendElement('trendToday').textContent='';
    trendElement('trendDetail').textContent='';
    trendElement('trendDateLabel').hidden=true;
  }
}
function changeClass(value,invert=false){if(!Number.isFinite(value)||Math.abs(value)<.005)return 'change-neutral';return (invert?-value:value)>0?'change-positive':'change-negative';}
function changeText(value,currency='CNY'){if(!Number.isFinite(value))return '暂无可比数据';if(Math.abs(value)<.005)return '— 无变化';return (value>0?'+':'−')+trendFormat(Math.abs(value),currency);}
function drawAmountTrend(chart,points,values,currency,format,title,readout,onDay){
 const available=values.filter(Number.isFinite);
  const w=Math.max(280,Math.round(chart.getBoundingClientRect?.().width||640)),h=280,left=78,right=22,top=28,bottom=37,low=Math.min(...available),high=Math.max(...available),padding=Math.max((high-low)*.14,Math.abs(high)*.005,1),min=low-padding,max=high+padding;
  const x=i=>left+(w-left-right)*(points.length===1?.5:i/(points.length-1)),y=v=>top+(h-top-bottom)*(max-v)/(max-min);
  let grid='',labels='',paths=[],segment=[],dots='';
  for(let j=0;j<5;j++){const value=min+(max-min)*j/4,yy=y(value),unit=Math.max(Math.abs(min),Math.abs(max))>=1e8?1e8:Math.max(Math.abs(min),Math.abs(max))>=1e4?1e4:1,precision=Math.max(0,Math.min(5,Math.ceil(-Math.log10((max-min)/4/unit)))),label=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:precision,maximumFractionDigits:precision}).format(value/unit)+(unit===1e8?'亿':unit===1e4?'万':'');grid+=`<line x1="${left}" x2="${w-right}" y1="${yy}" y2="${yy}" stroke="#e5e9ed"/><text x="${left-10}" y="${yy+4}" text-anchor="end" fill="#68777f" font-size="12">${label}</text>`;}
  const ticks=Math.min(points.length,w<450?3:5);for(let j=0;j<ticks;j++){const i=ticks===1?0:Math.round(j*(points.length-1)/(ticks-1));labels+=`<text x="${x(i)}" y="${h-10}" text-anchor="${ticks===1?'middle':j===0?'start':j===ticks-1?'end':'middle'}" fill="#68777f" font-size="12">${escapeHtml(points[i].day.slice(5).replace('-','/'))}</text>`;}
  values.forEach((v,i)=>{if(!Number.isFinite(v)){if(segment.length)paths.push(segment);segment=[];return;}segment.push(`${x(i)},${y(v)}`);dots+=`<circle cx="${x(i)}" cy="${y(v)}" r="${points.length>40?1.6:3.5}" fill="#fff" stroke="#19775f" stroke-width="2"/><circle cx="${x(i)}" cy="${y(v)}" r="14" fill="transparent" role="button" tabindex="0" data-trend-day="${points[i].day}" aria-label="${points[i].day} ${escapeHtml(format(v))}"><title>${points[i].day} · ${escapeHtml(format(v))}</title></circle>`;});if(segment.length)paths.push(segment);
  chart.innerHTML=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${title}，纵轴金额，横轴日期"><text x="${left}" y="15" fill="#68777f" font-size="12">金额 · ${currency}</text>${grid}${paths.map(p=>`<polyline points="${p.join(' ')}" stroke="#19775f" stroke-width="2.5" fill="none"/>`).join('')}${dots}${labels}</svg>`;
  chart.querySelectorAll('[data-trend-day]').forEach(node=>{const select=()=>onDay(node.dataset.trendDay);node.onclick=select;node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select();}};node.onfocus=node.onmouseenter=()=>{const i=points.findIndex(p=>p.day===node.dataset.trendDay);const r=readout;if(r)r.textContent=node.dataset.trendDay+' · '+format(values[i]);};});
}
function holdingSeries(books,calendar,history,days){
 const series=books.map(b=>new Map(history.filter(r=>r.account_id===b.id).map(r=>[r.day,r.amount])));
 if(!series.length)return [];
 return calendar.slice(-days).map(day=>{
  const amounts=series.map(m=>m.has(day)?m.get(day):day<m.keys().next().value?0:null);
  return {day,value:amounts.every(Number.isFinite)?Math.round(amounts.reduce((a,b)=>a+b,0)*100)/100:null};
 }).filter(p=>series.some(m=>m.keys().next().value<=p.day));
}
function openReport(tab){
 if(el('reportsView')?.classList?.contains('active')){markWealthNav('reports',tab);el('pageTitle').textContent=({assets:'资产与负债 · 分析',cash:'收支与现金流 · 分析',investment:'投资与风险 · 分析'}[tab]||titles.reports);}
 document.querySelectorAll('[data-report-tab]').forEach(b=>b.classList.toggle('active',b.dataset.reportTab===tab));
 for(const name of ['assets','cash','investment'])el(name==='assets'?'assetAnalysisPanel':name+'AnalysisPanel').hidden=name!==tab;
 if(tab==='investment')return loadPortfolioReport();
 if(tab==='assets')return loadAssetAnalysis();
 return loadReport(activeReportPeriod()).catch(e=>showToast(e.message));
}
let portfolioData=null,portfolioRequest=0;
async function loadPortfolioReport(){
 const request=++portfolioRequest,select=el('reportInvestmentAccount'),status=el('portfolioReportStatus');
 status.textContent='正在读取投资账户…';select.disabled=true;el('portfolioReportContent').hidden=true;
 try{
  const data=await api('/app/fm/api/investments');
  if(request!==portfolioRequest)return;
  portfolioData=data;
  const prior=select.value;
  select.innerHTML='<option value="">全部账户</option>'+data.books.map(b=>`<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('');
  select.value=data.books.some(b=>String(b.id)===prior)?prior:'';
  if(!data.books.length){status.textContent='暂无投资账户，请先在金融投资中添加账户。';return;}
  select.disabled=false;el('portfolioReportContent').hidden=false;
  renderPortfolioReport();
 }catch(e){if(request===portfolioRequest){portfolioData=null;status.textContent='投资分析加载失败：'+e.message;}}
}
function portfolioExposure(books){
 const positions=new Map();
 for(const b of books)for(const p of b.positions){
  if(!(p.quantity>0))continue;
  const item=positions.get(p.id)||{name:p.name,amount:0};
  item.amount+=p.marketValueCny||0;positions.set(p.id,item);
 }
 const total=books.every(b=>b.complete)?books.reduce((n,b)=>n+b.netValueCny,0):0;
 return [...positions.values()].sort((a,b)=>b.amount-a.amount).map(p=>({...p,percentage:total>0?p.amount/total*100:null}));
}
function renderPortfolioReport(){
 if(!portfolioData||el('investmentAnalysisPanel').hidden||el('portfolioReportContent').hidden)return;
 const id=Number(el('reportInvestmentAccount').value);
 const books=portfolioData.books.filter(b=>!id||b.id===id);
 const complete=books.every(b=>b.complete);
 el('portfolioReportStatus').textContent=!complete?'部分报价或汇率缺失，暂不显示合计收益和持仓比例。':books.some(b=>b.fx.stale&&(b.positions.some(p=>p.currency!=='CNY')||b.cash.USD||b.cash.HKD))?'汇率可能已过期，折算金额仅供参考。':'';
 el('reportProfits').innerHTML=[['当前持仓浮盈亏','unrealizedCny'],['累计已实现盈亏','realizedCny']].map(([label,key])=>{
  const value=complete?books.reduce((sum,b)=>sum+b[key],0):null;
  return `<div><span>${label}</span><strong class="${changeClass(value)}">${value===null?'—':trendFormat(value,'CNY')}</strong></div>`;
 }).join('');
 el('investmentRisk').innerHTML=portfolioExposure(books).map(({name,percentage})=>`<div class="investment-bar-row"><span>${escapeHtml(name)}</span><div class="investment-bar"><span style="width:${Math.min(100,percentage||0)}%"></span></div><span class="num">${percentage===null?'—':percentage.toFixed(1)+'%'}</span></div>`).join('')||'<p class="empty-state">暂无持仓数据</p>';
 const points=holdingSeries(books,portfolioData.calendar||[],portfolioData.history||[],Number(el('investmentDays').value)||30);
 const values=points.map(p=>p.value),latest=values.at(-1),chart=el('holdingChart'),readout=el('holdingReadout');
 const delta=v=>Number.isFinite(latest)&&Number.isFinite(v)&&points.length>1?latest-v:null;
 const format=v=>trendFormat(v,'CNY');
 el('holdingMetrics').innerHTML=[['当前持仓市值',latest],['较昨日',delta(values.at(-2))],['区间变动',delta(values[0])]].map(([label,v],i)=>`<div><span>${label}</span><strong class="${i?changeClass(v):''}">${i?changeText(v):format(v)}</strong></div>`).join('');
 if(!values.some(Number.isFinite)){chart.innerHTML='';readout.textContent='暂无可用估值，请检查持仓、报价及汇率。';return;}
 const show=day=>{readout.textContent=day+' · '+format(points.find(p=>p.day===day).value);};
 show(points.at(-1).day);
 drawAmountTrend(chart,points,values,'CNY',format,'每日持仓市值',readout,show);
 if(points.length===1)readout.textContent+=' · 首日记录，明天可查看变化';
}
function renderTrend(){
 if(!trendData)return;
 const currency=trendElement('trendCurrency').value,metric=trendElement('trendMetric').value,format=value=>trendFormat(value,currency),{points,detail,today,firstDay}=trendData;
 trendElement('trendToday').textContent='今日（未结算）：'+format(today.totals[currency]?.[metric]);
 const chart=trendElement('trendChart'),values=points.map(p=>p.totals[currency]?.[metric]),available=values.filter(Number.isFinite);
 if(!available.length){chart.innerHTML='<div class="trend-empty">'+escapeHtml(points.length?'缺少可用折算汇率，请先检查汇率管理。':'从 '+firstDay+' 开始记录，等待首个日终快照。')+'</div>';}
 else{
  drawAmountTrend(chart,points,values,currency,format,'日终资产趋势',trendElement('trendReadout'),day=>loadTrend(day));
 }
 const panel=trendElement('trendDetail');if(!detail){panel.textContent='';return;}
 const change=points.find(p=>p.day===detail.day)?.changes?.[currency]?.[metric],invert=metric==='liabilities',usd=detail.fx?.rates.USD;
 const rows=detail.items.filter(i=>metric==='netWorth'||i.kind===(metric==='assets'?'asset':'liability'));
 panel.innerHTML=`<div class="change-grid">${[['较前日',change?.delta],['汇率影响',change?.fxImpact],['其他变动',change?.otherChange]].map(([label,v])=>`<div><span>${label}</span><strong class="${changeClass(v,invert)}">${escapeHtml(changeText(v,currency))}</strong></div>`).join('')}</div><details class="snapshot-details"><summary>${detail.day} 日终 ${escapeHtml(format(detail.totals[currency]?.[metric]))} · 查看账户明细和估值口径</summary><div class="table-wrap"><table class="snapshot-table"><thead><tr><th>账户</th><th>原币金额</th><th class="num">折算价值</th></tr></thead><tbody>${rows.map(item=>{const sign=metric==='netWorth'&&item.kind==='liability'?-1:1,amount=currency==='CNY'?sign*item.value_cny:usd>0?sign*item.value_cny/usd:null;return `<tr><td>${escapeHtml(item.name)}</td><td>${escapeHtml(String(item.original_value))} ${escapeHtml(item.currency)}</td><td class="num">${escapeHtml(format(amount))}</td></tr>`;}).join('')}</tbody></table></div><p class="investment-small">参考报价日：${escapeHtml(detail.fx?.quotedAt||'无')}。手动估值与不可比账户变化计入其他变动，其他变动不等于投资收益。今日实时值不计入日终曲线。</p></details>`;
 const headline=document.querySelector('#dashboardView .metric .metric-foot'),last=points.at(-1);if(headline&&last?.totals.CNY&&today.totals.CNY){const diff=today.totals.CNY.netWorth-last.totals.CNY.netWorth;headline.innerHTML=`<span class="${changeClass(diff)}">${escapeHtml(changeText(diff))}</span> · 较最近日终`;}
}
let assetAnalysisData=null;
async function loadAssetAnalysis(){
 const panel=document.getElementById('assetAnalysisPanel');if(!panel)return;
 try{assetAnalysisData=await api('/app/fm/api/trend?days=30');renderAssetAnalysis();}catch(e){panel.textContent='资产分析加载失败：'+e.message;}
}
function renderAssetAnalysis(){
 const panel=document.getElementById('assetAnalysisPanel'),data=assetAnalysisData;if(!panel||!data)return;
 const first=data.points[0],last=data.points.at(-1),delta=first?.totals.CNY&&last?.totals.CNY?last.totals.CNY.netWorth-first.totals.CNY.netWorth:null;
 const assets=state.accounts.filter(a=>a.kind==='asset'),total=assets.reduce((n,a)=>n+a.value_cny,0),groups={};for(const a of assets)groups[a.category]=(groups[a.category]||0)+a.value_cny;
 const cash=assets.filter(a=>/银行|现金|支付/.test(a.category)).reduce((n,a)=>n+a.value_cny,0),debt=state.accounts.filter(a=>a.kind==='liability').reduce((n,a)=>n+a.value_cny,0);
 panel.innerHTML=`<div class="investment-summary"><article class="card investment-stat"><span class="metric-label">区间期初净资产</span><strong>${first?.totals.CNY?money.format(first.totals.CNY.netWorth):'—'}</strong><small>${first?.day||'等待日终快照'}</small></article><article class="card investment-stat"><span class="metric-label">区间期末净资产</span><strong>${last?.totals.CNY?money.format(last.totals.CNY.netWorth):'—'}</strong><small>${last?.day||'等待日终快照'}</small></article><article class="card investment-stat"><span class="metric-label">已记录区间净变动</span><strong class="${changeClass(delta)}">${changeText(delta)}</strong><small>近 30 天实际可用日终 · 不等于投资收益</small></article></div><div class="analysis-pair"><article class="card section-card"><h2>当前资产配置</h2>${Object.entries(groups).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="investment-bar-row"><span>${escapeHtml(k)}</span><div class="investment-bar"><span style="width:${total?v/total*100:0}%"></span></div><span class="num">${total?(v/total*100).toFixed(1):'0'}%</span></div>`).join('')||'<p class="empty-state">暂无资产账户</p>'}</article><article class="card section-card"><h2>流动性与负债</h2><div class="investment-cash-row"><span>银行、现金与支付账户</span><span>${money.format(cash)}</span></div><div class="investment-cash-row"><span>负债合计</span><span>${money.format(debt)}</span></div><div class="investment-cash-row"><span>负债 / 总资产</span><span>${total?(debt/total*100).toFixed(1)+'%':'—'}</span></div><p class="investment-small">投资账户内现金在金融投资页单独展示，不据此推算家庭安全垫；受限资产按账户分类识别。</p></article></div><article class="card section-card" style="margin:24px 0"><h2>币种分布</h2><p class="investment-small">投资账户为人民币汇总账户，内部币种敞口请进入金融投资查看现金与持仓，不能按账户报表币种推断。</p>${['CNY','USD','HKD'].map(c=>`<div class="investment-cash-row"><span>${c} 非投资资产</span><span>${money.format(assets.filter(a=>!a.investment_linked&&a.currency===c).reduce((n,a)=>n+a.value_cny,0))}</span></div>`).join('')}</article>`;
}
function renderCashflowChart(report){
 const node=document.getElementById('cashflowChart');if(!node)return;
 const rows=report.daily||[];const out=document.getElementById('cashflowOutflow');if(out)out.textContent='实际现金流出 '+txMoney(report.cash_outflow||0,report.currency)+'；其中消费及利息 '+txMoney(report.expense,report.currency)+'。';
 if(!rows.length){node.innerHTML='<p class="empty-state">本期暂无该币种流水</p>';return;}
 const w=Math.max(280,Math.round(node.getBoundingClientRect?.().width||640)),h=260,l=70,r=15,t=25,b=40,max=Math.max(1,...rows.flatMap(x=>[x.income,x.expense])),step=(w-l-r)/rows.length,bw=Math.min(18,step*.3);let s='';
 for(let i=0;i<5;i++){const v=max*i/4,y=h-b-(h-t-b)*i/4;s+=`<line x1="${l}" x2="${w-r}" y1="${y}" y2="${y}" stroke="#e5e9ed"/><text x="${l-8}" y="${y+4}" text-anchor="end" font-size="12" fill="#68777f">${new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1}).format(v)}</text>`;}
 rows.forEach((row,i)=>{const mid=l+step*(i+.5);[row.income,row.expense].forEach((v,j)=>{const height=(h-t-b)*v/max;s+=`<rect x="${mid+(j?1:-bw-1)}" y="${h-b-height}" width="${bw}" height="${height}" fill="${j?'#acb7bd':'#19775f'}"><title>${row.day} ${j?'支出':'收入'} ${escapeHtml(txMoney(v,report.currency))}</title></rect>`;});if(i===0||i===rows.length-1||i===Math.floor(rows.length/2))s+=`<text x="${mid}" y="${h-12}" text-anchor="${i===0?'start':i===rows.length-1?'end':'middle'}" fill="#68777f" font-size="12">${row.day.slice(5)}</text>`;});
 node.innerHTML=`<p class="investment-small">收入（绿） · 支出（灰） · ${report.currency}</p><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="本期每日收支金额，横轴日期，纵轴金额"><text x="${l}" y="14" font-size="12" fill="#68777f">金额 · ${report.currency}</text>${s}</svg>`;
}

let investmentData=null,investmentRequest=0,investmentRequestId=null,investmentBusy=false;
const investmentTypes={cash_adjustment:'现金余额修正',adjustment:'持仓修正',opening:'期初持仓',buy:'买入',sell:'卖出',cash_opening:'期初现金',deposit:'入金',withdraw:'出金'};
function investmentBooks(){const id=Number(el('investmentAccount').value);return (investmentData?.books||[]).filter(b=>!id||b.id===id);}
function investmentTab(name){document.querySelectorAll('[data-invest-tab]').forEach(b=>b.classList.toggle('active',b.dataset.investTab===name));document.querySelectorAll('[data-invest-panel]').forEach(p=>p.hidden=p.dataset.investPanel!==name);}
async function loadInvestments(){
 const request=++investmentRequest;try{
  const result=await api('/app/fm/api/investments');if(request!==investmentRequest)return;
  investmentData=result;const select=el('investmentAccount'),prior=select.value;select.innerHTML='<option value="">全部账户</option>'+result.books.map(b=>`<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('');select.value=result.books.some(b=>String(b.id)===prior)?prior:result.books.length===1?String(result.books[0].id):'';renderInvestments();
 }catch(e){if(request===investmentRequest)el('investmentStatus').textContent='投资数据加载失败：'+e.message;}
}
function investmentQuoteText(p){
 const digits=p.market==='CN'&&/^(15|5)/.test(p.symbol)?3:2;
 return new Intl.NumberFormat('zh-CN',{style:'currency',currency:p.currency,minimumFractionDigits:digits,maximumFractionDigits:Math.max(digits,p.currency==='USD'?4:3)}).format(p.price);
}
function renderInvestments(){
 if(!investmentData)return;const books=investmentBooks(),complete=books.every(b=>b.complete),sum=k=>books.reduce((n,b)=>n+(b[k]||0),0),positions=books.flatMap(b=>b.positions.map(p=>({...p,bookId:b.id,bookName:b.name}))),held=positions.filter(p=>p.quantity>0);
 const chosen=books.find(b=>b.id===Number(el('investmentAccount').value));
 el('investmentDelete').hidden=!chosen;
 el('investmentDelete').onclick=()=>chosen&&changeAccountStatus({id:chosen.id,name:chosen.name,kind:'asset',investment_linked:true,bookVersion:chosen.version,deleted_at:null,value_cny:chosen.accountValue});
 const status=[books.length?`已读取 ${books.length} 个账户；数据保存在服务器。`:'先新建投资账户，或关联现有股票资产，避免重复统计。',investmentData.providerConfigured?`每日北京时间 08:00 后更新前一天及之前最近交易日收盘价，休市沿用最近收盘价；来源：${investmentData.quoteProvider||'行情服务'}。`:'尚未更新：未配置自动行情；保留原报价，录入价格只作参考。',...books.filter(b=>!b.complete).map(b=>b.name+' 缺少 '+b.missing.join('、')+'；保留资产总览上次估值。'),...(books.some(b=>b.fx.stale)?['汇率未同步或已过期，请检查汇率管理。']:[]),investmentData.latestJob?.message||''];el('investmentStatus').textContent=status.filter(Boolean).join('\n');
 for(const [id,key] of [['investmentNet','netValueCny'],['investmentUnrealized','unrealizedCny'],['investmentRealized','realizedCny']]){const n=complete?sum(key):null;el(id).textContent=n===null?'—':id==='investmentNet'?money.format(n):changeText(n);el(id).className=id==='investmentNet'?'':changeClass(n);}
 renderInvestmentPie(books);
 el('investmentCash').innerHTML=books.map(b=>`<h3>${escapeHtml(b.name)}</h3>${Object.entries(b.cash).map(([c,v])=>`<div class="investment-cash-row"><span>${c}</span><span class="num">${txMoney(v,c)}</span><button class="link-btn" data-cash-edit="${c}" data-book="${b.id}" aria-label="编辑${escapeHtml(b.name)} ${c} 现金余额">编辑</button></div>`).join('')}`).join('')||'<p class="empty-state">尚未建立账户</p>';
 el('investmentCash').querySelectorAll('[data-cash-edit]').forEach(button=>{
  button.onclick=()=>editCashBalance(books.find(b=>b.id===Number(button.dataset.book)),button.dataset.cashEdit);
 });
 const rows=document.querySelector('#investmentHoldings tbody');rows.innerHTML=held.map(p=>`<tr><td>${escapeHtml(p.name)}<br><small>${escapeHtml(p.symbol)} · ${escapeHtml(p.exchange)}<br>${escapeHtml(p.bookName)}</small></td><td>${p.quantity.toLocaleString('zh-CN',{maximumFractionDigits:6})}</td><td>${txMoney(p.averageCost,p.currency)} / ${p.price===null?'—':investmentQuoteText(p)}<br><small>${escapeHtml(p.quoteSource||'暂无报价')}<br>${escapeHtml(p.quoteDate||'')}</small></td><td class="num">${p.marketValueCny===null?'—':money.format(p.marketValueCny)}<br><span class="${changeClass(p.unrealizedCny)}">${changeText(p.unrealizedCny)}</span></td><td><div class="investment-quote"><button class="btn" data-invest-edit="${p.id}" data-book="${p.bookId}">编辑</button><button class="btn" data-invest-buy="${p.id}" data-book="${p.bookId}">买</button><button class="btn" data-invest-sell="${p.id}" data-book="${p.bookId}">卖</button><button class="btn" data-invest-quote="${p.id}">报价</button></div></td></tr>`).join('')||'<tr><td colspan="5" class="empty-state">暂无持仓，请添加期初股票或记录买入</td></tr>';
 document.querySelectorAll('[data-invest-edit]').forEach(b=>b.onclick=()=>openInvestmentEdit(positions.find(p=>p.id===Number(b.dataset.investEdit)&&p.bookId===Number(b.dataset.book))));
 document.querySelectorAll('[data-invest-buy],[data-invest-sell]').forEach(b=>b.onclick=()=>{el('investmentAccount').value=b.dataset.book;const id=Number(b.dataset.investBuy||b.dataset.investSell),p=positions.find(p=>p.id===id&&p.bookId===Number(b.dataset.book));openInvestmentEvent(b.dataset.investBuy?'buy':'sell',p);});document.querySelectorAll('[data-invest-quote]').forEach(b=>b.onclick=()=>openInvestmentQuote(positions.find(p=>p.id===Number(b.dataset.investQuote))));
 const events=books.flatMap(b=>b.events.map((e,i)=>({...e,bookName:b.name,last:i===b.events.length-1,security:e.securityName?{name:e.securityName}:b.positions.find(p=>p.id===e.security_id)}))).sort((a,b)=>b.day.localeCompare(a.day)||b.id-a.id);
 document.querySelector('#investmentRecords tbody').innerHTML=events.map(e=>`<tr><td>${e.day}<br><small>${escapeHtml(e.bookName)}</small></td><td>${investmentTypes[e.type]}<br>${escapeHtml(e.security?.name||e.currency)}</td><td>${e.security?`${e.quantity} 股 / ${txMoney(e.price,e.currency)}<br><small>费用 ${txMoney(e.fee,e.currency)}</small>`:e.type==='cash_adjustment'?changeText(e.amount,e.currency):txMoney(e.amount,e.currency)}</td><td>${e.last?`<button class="btn" data-invest-void="${e.id}">撤销最近记录</button>`:'—'}</td></tr>`).join('')||'<tr><td colspan="4" class="empty-state">暂无交易记录</td></tr>';
 document.querySelectorAll('[data-invest-void]').forEach(b=>b.onclick=async()=>{if(investmentBusy||!confirm('确认撤销这笔记录并回算持仓和现金？历史日终快照保留。'))return;investmentBusy=true;b.disabled=true;try{await api('/app/fm/api/investments/events/'+b.dataset.investVoid+'/void',{method:'POST'});await refreshInvestments();showToast('已撤销并回算');}catch(e){showToast(e.message);}finally{investmentBusy=false;b.disabled=false;}});
}
function investmentEventFields(){
 const type=el('investmentEventType').value,isCash=['cash_opening','deposit','withdraw'].includes(type);el('investmentSecurityFields').hidden=isCash;el('investmentCashFields').hidden=!isCash;el('investmentFee').disabled=type==='opening';if(type==='opening')el('investmentFee').value='0';
 el('investmentEventNote').textContent=type==='opening'?'期初持仓只建立数量与成本，不重复扣现金；历史费用请计入平均成本。录入价格是参考价，不是实时行情。':isCash?'期初现金仅建立初始余额；入金、出金不作为投资收益，也不自动改动外部银行余额。跨账户转账请同步核对另一账户。':'记录券商已成交结果。买入扣减原币现金，卖出增加现金并确认盈亏；本版不支持卖空或融资。';
 investmentRequestId=crypto.randomUUID();
}
function openInvestmentEvent(type,p){
 const id=Number(el('investmentAccount').value);if(!id){showToast('请先选择一个投资账户');return;}
 el('investmentEventPanel').hidden=false;el('investmentCreatePanel').hidden=true;el('investmentEventType').value=type;el('investmentEventDay').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});el('investmentEventDay').max=el('investmentEventDay').value;el('investmentEventError').textContent='';
 el('investmentSymbol').value=p?.symbol||'';el('investmentSecurityName').value=p?.name||'';el('investmentQuantity').value='';el('investmentPrice').value=p?.price??'';el('investmentFee').value='0';if(p)el('investmentMarket').value=p.market+':'+p.exchange;investmentEventFields();
}
async function refreshInvestments(){await loadInvestments();await Promise.all([loadAccounts(),loadSummary(),loadTrend()]);if(el('reportsView').classList.contains('active'))await openReport(document.querySelector('[data-report-tab].active').dataset.reportTab);}
async function saveInvestmentEvent(event){
 event.preventDefault();if(investmentBusy)return;const accountId=Number(el('investmentAccount').value),error=el('investmentEventError');error.textContent='';if(!accountId){error.textContent='请先选择投资账户';return;}
 const type=el('investmentEventType').value,[market,exchange]=el('investmentMarket').value.split(':'),isCash=['cash_opening','deposit','withdraw'].includes(type),body={type,day:el('investmentEventDay').value,requestId:investmentRequestId||crypto.randomUUID()};
 if(isCash)Object.assign(body,{currency:el('investmentCashCurrency').value,amount:Number(el('investmentCashAmount').value)});else Object.assign(body,{market,exchange,symbol:el('investmentSymbol').value.trim().toUpperCase(),name:el('investmentSecurityName').value.trim(),quantity:Number(el('investmentQuantity').value),price:Number(el('investmentPrice').value),fee:type==='opening'?0:Number(el('investmentFee').value)});
 investmentBusy=true;el('investmentEventSave').disabled=true;let saved=false;
 try{await api('/app/fm/api/investments/accounts/'+accountId+'/events',{method:'POST',body:JSON.stringify(body)});saved=true;el('investmentEventPanel').hidden=true;investmentRequestId=null;await refreshInvestments();showToast('已保存，持仓、现金和账户估值已更新');}
 catch(e){if(saved)showToast('记录已保存，刷新失败，请重新加载页面');else error.textContent=e.message;}finally{investmentBusy=false;el('investmentEventSave').disabled=false;}
}
function openInvestmentQuote(p){
 let panel=el('investmentQuotePanel');if(panel)panel.remove();panel=document.createElement('article');panel.id='investmentQuotePanel';panel.className='card section-card investment-section';panel.innerHTML=`<h2>维护参考报价 · ${escapeHtml(p.name)}</h2><form id="investmentQuoteForm"><div class="form-grid" style="margin-top:18px"><div class="field"><label for="investmentQuotePrice">每股价格（${p.currency}）</label><input id="investmentQuotePrice" type="number" min="0.000001" step="any" required value="${p.price??''}"></div><div class="field"><label for="investmentQuoteTime">报价时间（浏览器本地时区）</label><input id="investmentQuoteTime" type="datetime-local" required></div></div><p id="investmentQuoteError" class="field-error" role="alert"></p><div class="toolbar-right" style="margin-top:18px"><button class="btn" type="button" id="investmentQuoteCancel">取消</button><button class="btn primary" id="investmentQuoteSave">保存参考报价</button></div></form>`;
 document.querySelector('[data-invest-panel="holdings"]').prepend(panel);const now=new Date();el('investmentQuoteTime').value=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,16);el('investmentQuoteCancel').onclick=()=>panel.remove();
 el('investmentQuoteForm').onsubmit=async e=>{e.preventDefault();if(investmentBusy)return;investmentBusy=true;el('investmentQuoteSave').disabled=true;try{const date=new Date(el('investmentQuoteTime').value);if(!Number.isFinite(+date))throw Error('请填写有效时间');await api('/app/fm/api/investments/quotes',{method:'PUT',body:JSON.stringify({securityId:p.id,price:Number(el('investmentQuotePrice').value),quotedAt:date.toISOString()})});panel.remove();await refreshInvestments();showToast('参考报价已更新；启用每日同步后将使用交易日收盘价，数量和现金不变');}catch(e){if(el('investmentQuoteError'))el('investmentQuoteError').textContent=e.message;else showToast(e.message);}finally{investmentBusy=false;if(el('investmentQuoteSave'))el('investmentQuoteSave').disabled=false;}};
}
function editCashBalance(book,currency){
 if(!book||investmentBusy)return;
 const dialog=el('cashEditor'),input=el('cashBalance'),save=el('cashSave'),cancel=el('cashCancel'),error=el('cashEditorError');
 const before=book.cash[currency],requestId=crypto.randomUUID();
 el('cashEditorAccount').textContent=book.name+' · '+currency+' · 当前余额 '+txMoney(before,currency);
 input.value=before.toFixed(2);error.textContent='';
 const preview=()=>{
  const valid=input.validity.valid&&Number.isFinite(input.valueAsNumber);
  const diff=input.valueAsNumber-before;
  el('cashDifference').textContent=valid?'调整金额 '+changeText(diff,currency):'请输入非负金额，最多两位小数';
  save.disabled=!valid||Math.abs(diff)<.005;
 };
 input.oninput=preview;preview();
 dialog.oncancel=e=>{if(investmentBusy)e.preventDefault();};
 cancel.onclick=()=>dialog.close();
 el('cashEditorForm').onsubmit=async e=>{
  e.preventDefault();if(investmentBusy||save.disabled)return;
  investmentBusy=true;save.disabled=cancel.disabled=input.disabled=true;error.textContent='';
  try{
   await api('/app/fm/api/investments/accounts/'+book.id+'/cash/'+currency,{method:'PUT',body:JSON.stringify({balance:input.valueAsNumber,expectedVersion:book.version,requestId})});
   dialog.close();
   await refreshInvestments().catch(()=>showToast('已保存，部分汇总需刷新页面查看'));
  }catch(err){error.textContent=err.message;}
  finally{investmentBusy=false;cancel.disabled=input.disabled=false;preview();}
 };
 dialog.showModal();input.select();
}
// Verified OCR assets run locally. No image or raw OCR text goes to the ledger.
let shotEngine;
async function loadShotEngine(){
 const cdn='https://cdn.jsdelivr.net/npm/';
 const files=[
  ['tesseract.js@6.0.1/dist/tesseract.min.js','10fff78484067759c43028a02a72d76d0b90eb17302bb23b58a9ec5410bc928b'],
  ['tesseract.js@6.0.1/dist/worker.min.js','38645599043239c0eb6db08a6504a92dcdc292200535f3e9339cd77c4443b842'],
  ['tesseract.js-core@6.0.0/tesseract-core-lstm.wasm.js','775a35df6f2ae100e02609443e6bd5cafcd07983dd6175454ca4a432a7730687'],
  ['@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz','45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91'],
  ['@tesseract.js-data/chi_sim@1.0.0/4.0.0_best_int/chi_sim.traineddata.gz','b8a23f10c7de500891eb458a8adc9cc58ab7f242f08b7d149f5e9aea4ad5db7c']
 ];
 const data=await Promise.all(files.map(async([path,digest])=>{
  const res=await fetch(cdn+path,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
  if(!res.ok)throw Error('识别组件加载失败');
  const bytes=await res.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  if(hash!==digest)throw Error('识别组件校验失败');
  return bytes;
 }));
 const url=bytes=>URL.createObjectURL(new Blob([bytes],{type:'text/javascript'}));
 const script=document.createElement('script');script.src=url(data[0]);
 try{await new Promise((resolve,reject)=>{script.onload=resolve;script.onerror=reject;document.head.append(script);});}
 finally{URL.revokeObjectURL(script.src);script.remove();}
 const packs=Object.fromEntries(['eng','chi_sim'].map((code,i)=>[code+'.traineddata.gz',URL.createObjectURL(new Blob([data[i+3]]))]));
 const wrapper=`const packs=${JSON.stringify(packs)};const readPack=self.fetch.bind(self);
 self.fetch=path=>readPack(packs[String(path).split('/').pop()]);
 importScripts("${url(data[1])}");`;
 return {workerPath:url(wrapper),corePath:url(data[2])+'#core.js'};
}
async function shotRecognize(file){
 const bitmap=await createImageBitmap(file);
 const canvas=document.createElement('canvas');
 const scale=Math.min(2,1800/bitmap.width,4200/bitmap.height);
 canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
 const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
 shotEngine??=loadShotEngine().catch(e=>{shotEngine=null;throw e;});
 const {workerPath,corePath}=await shotEngine;
 const worker=await Tesseract.createWorker('eng+chi_sim',1,{workerPath,corePath,cacheMethod:'none',errorHandler:()=>{}});
 try{
  await worker.setParameters({tessedit_pageseg_mode:'6',preserve_interword_spaces:'1'});
  return (await worker.recognize(canvas)).data.text;
 }finally{await worker.terminate();}
}
function shotSymbol(s){
 return String(s??'').normalize('NFKC').trim().toUpperCase().replace(/^(?:SH|SZ|HK)[.:]?(?=\d)/,'').replace(/\.(?:SS|SH|SZ|HK|US)$/,'');
}
function shotMatch(row,held){
 const symbol=shotSymbol(row.symbol);
 const candidates=held.filter(p=>symbol?(p.market==='HK'&&/^\d{1,5}$/.test(symbol)?Number(p.symbol)===Number(symbol):shotSymbol(p.symbol)===symbol):row.name&&p.name===row.name);
 return candidates.length===1?candidates[0]:null;
}
function shotParse(text,held){
 const rows=[];
 let columns=[];
 for(const line of text.normalize('NFKC').split(/\n/)){
  const clean=line.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g,'$1').replace(/(\d),(?=\d{3}(?:\D|$))/g,'$1');
  const header=clean.match(/持仓数量|持股数量|数量|持仓股数|股数|可用|现价|最新价|报价|市价|成本价?|市值|盈亏|涨跌幅|qty|quantity|price|last|cost|value/gi);
  if(header?.length>=2&&!/\d/.test(clean)){columns=header;continue;}
  const parts=clean.trim().split(/[\s|]+/).filter(Boolean);
  const matches=parts.map((v,i)=>({i,p:shotMatch({symbol:v},held)})).filter(x=>x.p);
  const unique=[...new Set(matches.map(m=>m.p))];
  if(unique.length>1){rows.push({symbol:parts[0]});continue;}
  let hit=matches[0];
  if(!hit){
   const names=held.filter(p=>p.name?.length>=2&&clean.includes(p.name));
   if(names.length===1&&!parts.some(v=>/^\d{5,6}$/.test(v)))hit={p:names[0],i:-1};
  }
  if(!hit){
   if(parts.length>=2&&/^(?:\d{4,6}|[A-Z]{1,6})$/.test(parts[0])&&/\d/.test(clean))rows.push({symbol:parts[0]});
   continue;
  }
  const nums=parts.filter((v,i)=>i!==hit.i).map(v=>v.replace(/^(?:HK|US)?[$¥￥]/,'')).filter(v=>/^[+-]?\d+(?:\.\d+)?%?$/.test(v));
  const pick=i=>i>=0&&/^\d+(?:\.\d+)?$/.test(nums[i])?Number(nums[i]):null;
  const simple=nums.length===2&&!columns.length;
  if(!simple&&columns.length!==nums.length){rows.push({symbol:hit.p.symbol,name:hit.p.name});continue;}
  const quantity=pick(simple?0:columns.findIndex(c=>/数量|股数|qty|quantity/i.test(c)));
  const price=pick(simple?1:columns.findIndex(c=>/现价|最新价|报价|市价|price|last/i.test(c)));
  rows.push({symbol:hit.p.symbol,name:hit.p.name,quantity,price});
 }
 return rows;
}
function bindShotImport(){
 const dialog=el('shotDialog'),select=el('shotAccount'),file=el('shotFile'),status=el('shotStatus'),list=el('shotRows'),save=el('shotSave'),raw=el('shotText'),day=el('shotDay'),preview=el('shotPreview');
 let books=[],token=0,busy=false,saving=false,requestId;
 const book=()=>books.find(b=>b.id===Number(select.value));
 const held=()=>book()?.positions.filter(p=>p.quantity>0)||[];
 const selected=()=>Array.from(list.children).filter(line=>line.querySelector('input').checked);
 function count(){
  const n=selected().length;
  el('shotCount').textContent='已选 '+n+' / '+list.children.length+' 行';
  save.disabled=busy||!n||!book();
 }
 function lock(value){
  busy=value;
  for(const node of [select,file,raw,day,el('shotAI'),el('shotLocal'),el('shotAdd')])node.disabled=value;
  list.inert=value;count();
 }
 function add(row={}){
  if(list.children.length>=100)return;
  const positions=held(),p=shotMatch(row,positions),line=document.createElement('div');
  line.className='shotLine';
  line.innerHTML=`<input type="checkbox" aria-label="确认第 ${list.children.length+1} 行"><label>证券<select class="select"><option value="">请选择已有持仓</option>${positions.map(v=>`<option value="${v.id}">${escapeHtml(v.symbol+' '+v.name+' · '+v.currency)}</option>`).join('')}</select><small></small></label><label>持仓数量<input class="input" type="number" min="0" step="0.000001" required inputmode="decimal"><small></small></label><label>原币报价<input class="input" type="number" min="0.00000001" step="any" required inputmode="decimal"><small></small></label>`;
  const dropdown=line.querySelector('select'),[check,qty,price]=line.querySelectorAll('input'),notes=line.querySelectorAll('small');
  const fill=(input,v)=>{if(typeof v==='number'&&Number.isFinite(v)&&v>=0)input.value=v;};
  if(p){fill(qty,row.quantity);fill(price,row.price);}
  dropdown.value=p?String(p.id):'';
  function update(){
   const match=positions.find(v=>v.id===Number(dropdown.value));
   notes[0].textContent=match?(row.symbol||row.name?'原图识别：'+String(row.symbol||row.name):'请对照原图'):String(row.symbol||row.name||'未匹配')+' · 待核对';
   notes[1].textContent=match?'原数量 '+match.quantity:'';
   notes[2].textContent=match?'原报价 '+(match.price??'—'):'';
   check.checked=false;count();
  }
  dropdown.onchange=update;check.onchange=count;
  list.append(line);update();
 }
 function render(rows){
  list.replaceChildren();rows.slice(0,100).forEach(add);count();
  status.textContent=rows.length?'识别到 '+rows.length+' 行，请逐行核对并勾选。空白字段需补填。':'未匹配到持仓。可修正识别文字、用 AI 整理或手动补一行。';
  if(rows.length>100)status.textContent='仅展示前 100 行，请将长截图分段识别。';
  if(!rows.length)el('shotDetails').open=true;
 }
 const local=()=>render(shotParse(raw.value,held()));
 el('shotOpen').onclick=()=>{
  books=investmentData?.books||[];
  if(!books.length)return showToast('请先建立投资账户');
  select.innerHTML='<option value="">请选择投资账户</option>'+books.map(b=>`<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('');
  select.value=el('investmentAccount').value;
  day.value=day.max=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  requestId=crypto.randomUUID();status.textContent='';el('shotDetails').open=false;lock(false);dialog.showModal();
 };
 select.onchange=()=>{list.replaceChildren();count();if(raw.value)local();else status.textContent=held().length?'':'请先在所选账户添加持仓。';};
 el('shotAdd').onclick=()=>{if(!held().length)return status.textContent='请选择已有持仓的投资账户';add();};
 el('shotLocal').onclick=local;
 el('shotClose').onclick=()=>{if(!saving)dialog.close();};
 dialog.oncancel=e=>{if(saving)e.preventDefault();};
 function clearImage(){if(preview.src)URL.revokeObjectURL(preview.src);preview.removeAttribute('src');preview.hidden=true;}
 dialog.onclose=()=>{token++;clearImage();list.replaceChildren();file.value=raw.value='';books=[];};
 file.onchange=async()=>{
  const image=file.files[0];if(!image)return;
  const current=++token;clearImage();list.replaceChildren();raw.value='';count();
  if(!/^image\/(jpeg|png|webp)$/.test(image.type)||image.size>12*1024*1024){file.value='';return status.textContent='请选择 12 MB 以内的 JPG、PNG 或 WebP 图片';}
  preview.src=URL.createObjectURL(image);preview.hidden=false;lock(true);status.textContent='正在本机识别，首次加载识别组件可能需要一些时间…';
  let timer;
  try{
   const text=await Promise.race([shotRecognize(image),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('识别超时')),90000);})]);
   if(current!==token)return;
   raw.value=text;local();
   if(!book())status.textContent='请先选择要更新的投资账户。';else if(!held().length)status.textContent='该账户没有持仓，请先添加期初持仓。';
  }catch{if(current===token){el('shotDetails').open=true;status.textContent='本机识别失败，请检查网络、裁剪后重试，或粘贴文字进行匹配。';}}
  finally{clearTimeout(timer);if(current===token){lock(false);file.value='';}}
 };
 el('shotAI').onclick=async()=>{
  if(!raw.value.trim())return status.textContent='请先识别或粘贴持仓文字。';
  const current=++token;lock(true);
  try{
   const c=await api('/app/fm/api/assistant/config');
   if(current!==token)return;
   if(!c.configured)throw Error('请先配置 AI 助手，或使用本地匹配。');
   if(!confirm('将文本框内全部文字发送至 '+new URL(c.url).host+'（'+c.model+'）整理并替换预览？请先删除账号等隐私信息。不会发送原图。'))return;
   status.textContent='正在整理持仓文字…';
   const result=await api('/app/fm/api/investments/screenshot/parse',{method:'POST',body:JSON.stringify({text:raw.value,share:true,provider:c.url,model:c.model})});
   if(current===token)render(result.rows);
  }catch(e){if(current===token)status.textContent=e.message;}
  finally{if(current===token)lock(false);}
 };
 save.onclick=async()=>{
  if(busy||investmentBusy||!book())return;
  const target=book(),rows=[];
  try{
   if(!day.value||!day.reportValidity())throw Error('请核对截图报价日期');
   for(const line of selected()){
    const p=held().find(v=>v.id===Number(line.querySelector('select').value));
    if(!p||rows.some(r=>r.id===p.id))throw Error('请匹配证券，同一证券只能勾选一次。');
    const [,qty,price]=line.querySelectorAll('input');
    if(!qty.reportValidity()||!price.reportValidity())throw Error('请检查数量及报价，报价必须大于零。');
    rows.push({id:p.id,symbol:p.symbol,currency:p.currency,quantity:qty.valueAsNumber,price:price.valueAsNumber,oldQuantity:p.quantity,oldPrice:p.price,oldDate:p.quoteDate});
   }
   if(!rows.length)return;
   const zero=rows.filter(r=>!r.quantity).map(r=>r.symbol);
   if(!confirm('确认更新「'+target.name+'」的 '+rows.length+' 只持仓？同一证券的报价将在其他账户同步。'+(zero.length?'\n将清零：'+zero.join('、'):'')+'\n仅核对持仓，不生成买卖记录。'))return;
   saving=investmentBusy=true;lock(true);
   const result=await api('/app/fm/api/investments/accounts/'+target.id+'/screenshot',{method:'POST',body:JSON.stringify({confirm:true,expectedVersion:target.version,quoteDay:day.value,requestId,rows})});
   dialog.close();el('investmentAccount').value=String(target.id);el('investmentAccount').onchange();investmentTab('holdings');
   await refreshInvestments().catch(()=>showToast('已导入，请刷新页面查看汇总'));
   showToast('已更新 '+result.updated+' 只持仓');
  }catch(e){status.textContent=e.message;status.scrollIntoView({block:'nearest'});}
  finally{if(saving){saving=investmentBusy=false;lock(false);}}
 };
}

function bindInvestments(){
 bindShotImport();
 el('investmentDays').onchange=el('reportInvestmentAccount').onchange=renderPortfolioReport;
 window.addEventListener('resize',()=>{if(el('reportsView').classList.contains('active'))renderPortfolioReport();});
 document.querySelectorAll('[data-invest-tab]').forEach(b=>b.onclick=()=>investmentTab(b.dataset.investTab));el('investmentAccount').onchange=()=>{el('investmentEventPanel').hidden=true;for(const id of ['investmentQuotePanel','investmentEditPanel']){const panel=el(id);if(panel)panel.remove();}renderInvestments();};
 el('investmentCreate').onclick=()=>{el('investmentCreatePanel').hidden=false;el('investmentEventPanel').hidden=true;el('investmentExisting').innerHTML='<option value="">创建新账户</option>'+state.accounts.filter(a=>a.kind==='asset'&&!a.investment_linked).map(a=>`<option value="${a.id}">${escapeHtml(a.name)} · ${money.format(a.value_cny)}</option>`).join('');el('investmentReplace').checked=false;el('investmentCreateError').textContent='';};
 el('investmentCreateClose').onclick=()=>el('investmentCreatePanel').hidden=true;el('investmentEventClose').onclick=()=>el('investmentEventPanel').hidden=true;el('investmentOpening').onclick=()=>openInvestmentEvent('opening');el('investmentTrade').onclick=()=>openInvestmentEvent('buy');el('investmentEventType').onchange=investmentEventFields;el('investmentEventForm').onsubmit=saveInvestmentEvent;
 el('investmentEventForm').addEventListener('input',()=>{investmentRequestId=crypto.randomUUID();});
 el('investmentCreateForm').onsubmit=async e=>{e.preventDefault();if(investmentBusy)return;investmentBusy=true;el('investmentCreateSave').disabled=true;try{const r=await api('/app/fm/api/investments/accounts',{method:'POST',body:JSON.stringify({name:el('investmentName').value.trim(),existingAccountId:el('investmentExisting').value?Number(el('investmentExisting').value):null,confirmReplace:el('investmentReplace').checked})});el('investmentCreatePanel').hidden=true;await refreshInvestments();el('investmentAccount').value=String(r.id);renderInvestments();openInvestmentEvent('cash_opening');showToast('账户已建立，请核对期初现金和股票');}catch(e){el('investmentCreateError').textContent=e.message;}finally{investmentBusy=false;el('investmentCreateSave').disabled=false;}};
 const button=el('investmentRefresh');
 button.title='更新全部账户截至昨天的最近交易日收盘价';
 button.onclick=async()=>{
  if(investmentBusy)return;
  investmentBusy=true;button.disabled=true;button.textContent='正在获取收盘价…';
  try{
   const r=await api('/app/fm/api/investments/quotes/refresh',{method:'POST'});
   await loadInvestments();
   showToast(r.message);
   await Promise.allSettled([loadAccounts(),loadSummary(),loadTrend(),...(el('reportsView').classList.contains('active')?[openReport(document.querySelector('[data-report-tab].active').dataset.reportTab)]:[])]);
  }catch(e){el('investmentStatus').textContent='行情尚未更新：'+e.message;showToast(e.message);}
  finally{investmentBusy=false;button.disabled=false;button.textContent='刷新行情';}
 };
}

function investmentPieData(books){
 if(!books.every(b=>b.complete))return {complete:false,items:[],total:0};
 const groups=new Map();let cash=0;
 for(const b of books){cash+=b.cashValueCny||0;for(const p of b.positions){if(!(p.quantity>0)||!(p.marketValueCny>0))continue;const key=String(p.id),old=groups.get(key);if(old)old.value+=p.marketValueCny;else groups.set(key,{key,name:p.name,symbol:p.symbol,value:p.marketValueCny,color:['#19775f','#507fa8','#ab7f38','#8676a5','#b96f65','#5c989d'][p.id%6]});}}
 let items=[...groups.values()].sort((a,b)=>b.value-a.value);if(items.length>6){const other=items.slice(6).reduce((s,p)=>s+p.value,0);items=items.slice(0,6);items.push({key:'other',name:'其他持仓',symbol:'',value:other,color:'#8e9ba7'});}if(cash>0)items.push({key:'cash',name:'账户现金',symbol:'',value:cash,color:'#bdc6cd'});
 return {complete:true,items,total:items.reduce((s,p)=>s+p.value,0)};
}
function investmentPieLabels(data){
 let angle=-Math.PI/2;
 const labels=data.items.map((p,i)=>{const share=p.value/data.total,mid=angle+share*Math.PI;angle+=share*2*Math.PI;return {i,p,share,right:Math.cos(mid)>=0,x:210+88*Math.cos(mid),y:140+88*Math.sin(mid)};});
 for(const right of [false,true]){const side=labels.filter(p=>p.right===right).sort((a,b)=>a.y-b.y);side.forEach((p,i)=>p.labelY=Math.max(i?side[i-1].labelY+30:28,p.y));for(let i=side.length-1;i>=0;i--)side[i].labelY=Math.min(side[i].labelY,i<side.length-1?side[i+1].labelY-30:248);}
 return labels;
}
function renderInvestmentPie(books){
 const node=el('investmentAllocation'),data=investmentPieData(books);
 if(!data.complete){node.innerHTML='<p class="empty-state">部分持仓缺少报价或汇率，补齐后展示分布，避免比例失真。</p>';return;}
 if(!(data.total>0)){node.innerHTML='<p class="empty-state">暂无资产，请先录入现金或股票持仓。</p>';return;}
 const circumference=2*Math.PI*72;let offset=0;
 const arcs=data.items.map((p,i)=>{const length=p.value/data.total*circumference,arc=`<circle cx="210" cy="140" r="72" fill="none" stroke="${p.color}" stroke-width="28" stroke-dasharray="${length} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 210 140)" role="button" tabindex="0" data-pie-index="${i}" aria-label="${escapeHtml(p.name)} ${money.format(p.value)} ${(p.value/data.total*100).toFixed(1)}%"><title>${escapeHtml(p.name)} · ${money.format(p.value)} · ${(p.value/data.total*100).toFixed(1)}%</title></circle>`;offset+=length;return arc;}).join('');
 const labels=investmentPieLabels(data).map(({p,share,right,x,y,labelY})=>{const name=Array.from(p.name),shortName=name.length>7?name.slice(0,7).join('')+'…':p.name;return `<g class="pie-direct-label" aria-hidden="true"><path d="M ${x} ${y} L ${right?305:115} ${labelY} L ${right?311:109} ${labelY}" fill="none" stroke="${p.color}" stroke-width="1"/><text x="${right?316:104}" y="${labelY-4}" text-anchor="${right?'start':'end'}"><tspan class="pie-direct-name">${escapeHtml(shortName)}</tspan><tspan class="pie-direct-percent" x="${right?316:104}" dy="17">${share*100<.1?'&lt;0.1':(share*100).toFixed(1)}%</tspan></text><title>${escapeHtml(p.name)} · ${(share*100).toFixed(2)}%</title></g>`;}).join('');
 node.innerHTML=`<div class="investment-pie-layout"><svg class="investment-pie" viewBox="0 0 420 280" role="group" aria-label="股票持仓和现金的环形饼图">${arcs}${labels}<text x="210" y="131" text-anchor="middle" class="pie-center-label">投资净值</text><text x="210" y="155" text-anchor="middle" class="pie-center-value">${escapeHtml(new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:2}).format(data.total))}</text></svg><div class="investment-pie-legend">${data.items.map((p,i)=>`<button type="button" class="pie-legend-row" data-pie-index="${i}" aria-pressed="false"><span class="pie-swatch" style="background:${p.color}"></span><span class="pie-legend-name">${escapeHtml(p.name)}${p.symbol?`<small>${escapeHtml(p.symbol)}</small>`:''}</span><span class="pie-legend-value">${money.format(p.value)}<small>${(p.value/data.total*100).toFixed(1)}%</small></span></button>`).join('')}</div></div><p class="investment-small pie-detail" role="status" aria-live="polite">分母为所选账户的股票市值与现金合计 · 点击图形或图例查看</p>`;
 node.querySelectorAll('[data-pie-index]').forEach(b=>{const choose=()=>{const i=Number(b.dataset.pieIndex),p=data.items[i];node.querySelectorAll('circle[data-pie-index]').forEach(c=>c.style.opacity=Number(c.dataset.pieIndex)===i?'1':'.35');node.querySelectorAll('button[data-pie-index]').forEach(c=>c.setAttribute('aria-pressed',String(Number(c.dataset.pieIndex)===i)));node.querySelector('.pie-detail').textContent=p.name+' · '+money.format(p.value)+' · '+(p.value/data.total*100).toFixed(2)+'%';};b.onclick=choose;if(b.tagName.toLowerCase()==='circle')b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};});
}
function openInvestmentEdit(p){
 let panel=el('investmentEditPanel');if(panel)panel.remove();const book=investmentData.books.find(b=>b.id===p.bookId);if(!book)return;const version=book.version,requestId=crypto.randomUUID();panel=document.createElement('article');panel.id='investmentEditPanel';panel.className='card section-card investment-section';
 panel.innerHTML=`<div class="section-head"><div><h2>编辑持仓 · ${escapeHtml(p.name)}</h2><p>${escapeHtml(p.bookName)} · ${escapeHtml(p.symbol)} · ${escapeHtml(p.exchange)} · ${p.currency}</p></div></div><form id="investmentEditForm"><div class="form-grid"><div class="field full"><label for="investmentEditName">持仓显示名称</label><input id="investmentEditName" maxlength="80" required value="${escapeHtml(p.name)}"></div><div class="field"><label for="investmentEditQuantity">当前持有数量（股／份）</label><input id="investmentEditQuantity" type="number" min="0" step="any" required value="${p.quantity}"></div><div class="field"><label for="investmentEditCost">平均成本（${p.currency}，含已计入的买入费用）</label><input id="investmentEditCost" type="number" min="0" step="any" required value="${p.averageCost}"></div></div><p class="app-notice">用于核对、修正持仓：只更新本账户的数量、成本与显示名称，不改现金、历史成交或已实现盈亏。真实买卖请用“买／卖”。证券代码、市场与账户保持固定。设为 0 会将当前持仓清零。</p><p id="investmentEditPreview" class="status-line" aria-live="polite"></p><p id="investmentEditError" class="field-error" role="alert"></p><div class="toolbar-right"><button class="btn" id="investmentEditCancel" type="button">取消</button><button class="btn primary" id="investmentEditSave">保存持仓修正</button></div></form>`;
 document.querySelector('[data-invest-panel="holdings"]').prepend(panel);el('investmentEventPanel').hidden=true;const preview=()=>{const quantity=Number(el('investmentEditQuantity').value),cost=Number(el('investmentEditCost').value);el('investmentEditPreview').textContent='数量 '+p.quantity+' → '+quantity+'；总成本 '+txMoney(p.cost,p.currency)+' → '+txMoney(quantity*cost,p.currency)+'。保存后市值、浮盈亏和饼图同步更新。';};preview();el('investmentEditForm').oninput=preview;el('investmentEditCancel').onclick=()=>panel.remove();
 el('investmentEditForm').onsubmit=async event=>{event.preventDefault();if(investmentBusy)return;const b={name:el('investmentEditName').value.trim(),quantity:Number(el('investmentEditQuantity').value),averageCost:Number(el('investmentEditCost').value),expectedVersion:version,requestId};const error=el('investmentEditError');error.textContent='';if(!b.name||!Number.isFinite(b.quantity)||b.quantity<0||!Number.isFinite(b.averageCost)||b.averageCost<0){error.textContent='请填写名称、非负数量及平均成本';return;}investmentBusy=true;el('investmentEditSave').disabled=true;let saved=false;try{await api('/app/fm/api/investments/accounts/'+p.bookId+'/holdings/'+p.id,{method:'PUT',body:JSON.stringify(b)});saved=true;panel.remove();await refreshInvestments();showToast('持仓已修正；现金和已实现盈亏保持不变，可在交易记录撤销');}catch(e){if(saved)showToast('持仓已保存，请刷新列表');else if(el('investmentEditError'))el('investmentEditError').textContent=e.message;}finally{investmentBusy=false;if(el('investmentEditSave'))el('investmentEditSave').disabled=false;}};
}

// Assistant UI keeps secrets out of browser storage and renders model text as escaped text.
let aiThreadId='',aiThreadList=[],aiConversation={messages:[],actions:[]},aiConfigured=false,aiPollTimer=null,aiRendered='',aiPendingRequest=null,aiFocusReturn=null;
const aiSuggestions=['帮我做一次资产体检，先核对资产、负债和现金流，列出需要关注的问题。','近三个月净资产为什么变化？请说明数据依据和缺失部分。','本月各类支出是多少？和我的预算比较一下。','我的现金可以覆盖多久的必要开支？信息不足请先问我。'];
function aiDate(value){return new Date(value.includes('T')?value:value.replace(' ','T')+'Z').toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});}
function aiInline(text){return escapeHtml(text).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>');}
function aiTableCells(line){return line.trim().replace(/^\|/,'').replace(/\|$/,'').split(/(?<!\\)\|/).map(c=>c.trim().replace(/\\\|/g,'|'));}
function aiText(text){
 const lines=String(text||'').replace(/\r\n?/g,'\n').split('\n');let html='',i=0;
 while(i<lines.length){const line=lines[i];if(!line.trim()){i++;continue;}
  if(/^\s*```/.test(line)){const code=[];i++;while(i<lines.length&&!/^\s*```/.test(lines[i]))code.push(lines[i++]);if(i<lines.length)i++;html+='<pre><code>'+escapeHtml(code.join('\n'))+'</code></pre>';continue;}
  if(i+1<lines.length&&line.includes('|')&&/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i+1])){
   const head=aiTableCells(line).slice(0,10);i+=2;const rows=[];while(i<lines.length&&lines[i].trim()&&lines[i].includes('|'))rows.push(aiTableCells(lines[i++]));html+='<div class="ai-table-wrap"><table><thead><tr>'+head.map(c=>'<th>'+aiInline(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+head.map((_,j)=>'<td>'+aiInline(row[j]||'')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';continue;
  }
  const heading=line.match(/^\s*(#{1,6})\s+(.+)$/);if(heading){const tag='h'+Math.min(6,heading[1].length+1);html+='<'+tag+'>'+aiInline(heading[2])+'</'+tag+'>';i++;continue;}
  if(/^\s*[-*+]\s+/.test(line)){html+='<ul>';while(i<lines.length&&/^\s*[-*+]\s+/.test(lines[i]))html+='<li>'+aiInline(lines[i++].replace(/^\s*[-*+]\s+/,''))+'</li>';html+='</ul>';continue;}
  if(/^\s*\d+[.)、]\s+/.test(line)){html+='<ol>';while(i<lines.length&&/^\s*\d+[.)、]\s+/.test(lines[i]))html+='<li>'+aiInline(lines[i++].replace(/^\s*\d+[.)、]\s+/,''))+'</li>';html+='</ol>';continue;}
  if(/^\s*>\s?/.test(line)){html+='<blockquote>'+aiInline(line.replace(/^\s*>\s?/,''))+'</blockquote>';i++;continue;}
  html+='<p>'+aiInline(line)+'</p>';i++;
 }
 return html;
}
function aiRunView(run){
 if(!run||!run.deep&&!run.diagnosis)return '';
 const names={portfolio:'持仓风险分析',cashflow:'收支分析',wealth:'综合资产分析',general:'财务分析'},phases={planning:'识别问题与安排查询',collecting:'读取相关账本',analyzing:'分析计算结果',checking:'校验事实与建议',revising:'根据校验反馈修订',continuing:'补完回答',complete:'分析与校验已完成',partial:'结果尚未完整',failed:'分析未完成',interrupted:'服务中断，可重新分析'};
 return `<div class="ai-run"><div><strong>${names[run.domain]||'财务分析'}</strong><span>${phases[run.phase]||run.phase}</span></div>${run.report?.conclusion?`<p class="ai-run-conclusion">${escapeHtml(run.report.conclusion)}</p>`:''}<details><summary>查看分析计划与校验</summary><ol>${(run.steps||[]).map(s=>`<li>${escapeHtml(s)}</li>`).join('')}</ol>${run.checks?.length?`<p>${run.phase==='complete'?'✓ ':''}${escapeHtml(run.checks.at(-1))}</p>`:''}</details></div>`;
}
function aiDiagnosisCard(d){
 if(!d)return '';const values=new Map(d.facts.map(f=>[f.id,f]));const value=id=>{const f=values.get(id);return f?.value===null||!f?'未取得':f.unit==='CNY'?money.format(f.value):String(f.value)+' '+f.unit;};
 if(d.domain==='portfolio')return `<div class="ai-data-grid"><div><small>证券市值${d.complete?'':'（已估值部分）'}</small><strong>${value('securities_value')}</strong></div><div><small>投资账户现金</small><strong>${value('portfolio_cash')}</strong></div><div><small>最大单只证券权重</small><strong>${value('top_security_weight')}</strong></div></div>${d.holdings.length?`<div class="ai-table-wrap"><table><thead><tr><th>主要持仓</th><th>市值</th><th>占证券市值</th></tr></thead><tbody>${d.holdings.slice(0,5).map(p=>`<tr><td>${escapeHtml(p.name)}<small>${escapeHtml(p.symbol)} · ${escapeHtml(p.market)}</small></td><td>${money.format(p.value)}</td><td>${p.weightPct}%</td></tr>`).join('')}</tbody></table></div>`:'<p class="ai-evidence-note">暂无可估值持仓，请先补录股票与报价。</p>'}<p class="ai-evidence-note">持仓口径 · ${escapeHtml(aiDate(d.asOf))} · 不含房产等家庭资产${d.warnings.length?' · 有 '+d.warnings.length+' 项数据需核对':''}</p>`;
 if(d.domain==='cashflow')return `<div class="ai-data-grid"><div><small>本月已录入收入</small><strong>${value('current_income')}</strong></div><div><small>本月已录入支出</small><strong>${value('current_expense')}</strong></div><div><small>本月已录入结余</small><strong>${value('current_balance')}</strong></div></div><p class="ai-evidence-note">仅人民币 · 本月未结束 · 没有记录不等于实际金额为零</p>`;
 return `<div class="ai-data-grid"><div><small>净资产</small><strong>${value('net_worth')}</strong></div><div><small>账本现金</small><strong>${value('known_cash')}</strong></div><div><small>流动负债</small><strong>${value('current_debt')}</strong></div></div><p class="ai-evidence-note">资产＋负债＋收入支出＋持仓 · ${escapeHtml(aiDate(d.asOf))}</p>`;
}

function aiShowError(message){el('aiError').textContent=message||'';el('aiError').hidden=!message;}
function aiTab(name){document.querySelectorAll('[data-ai-tab]').forEach(b=>b.classList.toggle('active',b.dataset.aiTab===name));document.querySelectorAll('[data-ai-panel]').forEach(p=>p.hidden=p.dataset.aiPanel!==name);if(name==='reports')aiLoadReports().catch(e=>showToast(e.message));}
function aiSetModalMode(){const modal=window.innerWidth<1500;el('aiDrawer').setAttribute('role',modal?'dialog':'complementary');if(modal)el('aiDrawer').setAttribute('aria-modal','true');else el('aiDrawer').removeAttribute('aria-modal');el('aiBackdrop').hidden=!modal||el('aiDrawer').hidden;}
async function aiOpen(prompt){
 aiFocusReturn=document.activeElement;el('aiDrawer').hidden=false;document.body.classList.add('ai-open');aiSetModalMode();aiTab('chat');if(prompt)el('aiInput').value=prompt;aiCount();
 try{await aiLoadConfig();await aiLoadThreads();await aiLoadMessages();}catch(e){aiShowError(e.message);}
 el('aiInput').focus({preventScroll:true});
}
function aiClose(){el('aiDrawer').hidden=true;el('aiBackdrop').hidden=true;document.body.classList.remove('ai-open');clearTimeout(aiPollTimer);aiFocusReturn?.focus();}
async function aiLoadConfig(){const c=await api('/app/fm/api/assistant/config');aiConfigured=c.configured;el('aiConnection').textContent=c.configured?'已配置 · '+c.model:'尚未连接大模型 · 请先打开 AI 设置';el('aiUrl').value=c.url||'';el('aiModel').value=c.model||'';el('aiKey').value='';el('aiKey').required=!c.hasKey;el('aiShareData').checked=c.configured;el('aiKeyHint').textContent=c.hasKey?'已保存密钥，留空保持不变；更换服务商须重新填写。':c.source==='unreadable'?'原配置无法解密，请重新填写模型与密钥。':'密钥加密保存在服务器，不写入代码或浏览器存储。';return c;}
async function aiLoadThreads(){const r=await api('/app/fm/api/assistant/threads');aiThreadList=r.threads;if(!aiThreadId&&aiThreadList.length)aiThreadId=aiThreadList[0].id;el('aiThreads').innerHTML='<option value="">新对话</option>'+aiThreadList.map(t=>`<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)}</option>`).join('');el('aiThreads').value=aiThreadId;}
function aiCount(){el('aiInputCount').textContent=el('aiInput').value.length+' / 2000';}
function aiWelcome(){return `<div class="ai-welcome"><div class="ai-spark" aria-hidden="true">✧</div><h3>看见数字背后的原因。</h3><p>结合真实账户、持仓与流水为你分析。先核对数据，再比较方案；需要改账时，由你确认。</p>${!aiConfigured?'<p>还未连接大模型，请在「AI 设置」中填写接口、模型名称与密钥。</p>':''}<div class="ai-suggestions">${aiSuggestions.map((s,i)=>`<button type="button" data-ai-suggestion="${i}">${escapeHtml(s)}</button>`).join('')}</div></div>`;}
function aiEvidence(details){details=details.filter(d=>d.name!=='submit_analysis');if(!details.length)return '';return `<details class="ai-evidence" data-ai-detail-key="evidence"><summary>${details.some(d=>d.ok)?'✓ 已查询账本':'查询未完成'} · ${details.length} 项依据</summary>${details.map(d=>`<div class="ai-tool-evidence"><strong>${d.ok?'✓':'!'} ${escapeHtml(d.label)}</strong><p class="ai-evidence-note">查询时间：${escapeHtml(aiDate(d.queriedAt))}</p><pre>${escapeHtml(JSON.stringify(d.data,null,2))}</pre></div>`).join('')}</details>`;}
function aiDataCard(details,run){
 if(run?.diagnosis)return aiDiagnosisCard(run.diagnosis);
 const a=details.find(d=>d.name==='asset_summary'&&d.ok)?.data;if(a)return `<div class="ai-data-grid">${[['净资产',a.netWorth],['总资产',a.assets],['全部负债',a.liabilities]].map(([k,v])=>`<div><small>${k}</small><strong>${money.format(v)}</strong></div>`).join('')}</div><p class="ai-evidence-note">账本快照 · 人民币 · ${escapeHtml(aiDate(a.asOf))}${a.classificationWarnings?.length?' · 存在分类矛盾，请先核对':''}</p>`;
 const reserve=details.find(d=>d.name==='reserve_scenarios'&&d.ok)?.data;if(reserve)return `<p class="ai-evidence-note">现金储备方案 · 人民币 · ${escapeHtml(aiDate(reserve.asOf))}</p><div class="ai-data-grid"><div><small>账本现金</small><strong>${money.format(reserve.cash)}</strong></div><div><small>每月必要开支</small><strong>${money.format(reserve.monthlyExpense)}</strong></div><div><small>可覆盖</small><strong>${reserve.coverageMonths} 个月</strong></div></div>${reserve.scenarios.map(r=>`<div class="ai-source-bar"><div><strong>${r.months}个月储备</strong><span>${money.format(r.reserve)}</span></div><p class="ai-evidence-note">${r.shortfall>0?'尚缺 '+money.format(r.shortfall):'可保留现金 '+money.format(r.remainingCash)}</p></div>`).join('')}<p class="ai-evidence-note">${escapeHtml(reserve.note)}</p>`;
 const f=details.find(d=>d.name==='cashflow'&&d.ok)?.data;if(!f)return '';const rows=f.categories.filter(r=>r.expense>0).slice(0,5),max=Math.max(1,...rows.map(r=>r.expense));return `<p class="ai-evidence-note">支出分类 · ${escapeHtml(f.currency)} · ${f.from} 至 ${f.to}<br>查询时快照 · ${escapeHtml(aiDate(f.asOf))}，修改后请重新查询。</p>${rows.map(r=>`<div class="ai-source-bar"><div><span>${escapeHtml(r.category)}</span><span>${escapeHtml(txMoney(r.expense,f.currency))}</span></div><div class="ai-source-track"><span style="width:${r.expense/max*100}%"></span></div></div>`).join('')}`;
}
function aiActionCard(a){const labels={category:'分类',merchant:'摘要',amount:'金额'},status={confirmed:'已写入账本',cancelled:'已取消',pending:'待你确认'};return `<article class="ai-action-card"><h4>${status[a.status]||a.status} · ${a.kind==='account_category'?'账户分类':'流水修改'}</h4><p>${escapeHtml(a.name)} · 编号 ${a.entityId}</p>${a.changes.map(c=>`<div class="ai-change-row"><small>${labels[c.field]||escapeHtml(c.field)}</small>${escapeHtml(String(c.before))} → <strong>${escapeHtml(String(c.after))}</strong>${c.field==='amount'?' '+escapeHtml(a.currency):''}</div>`).join('')}${a.status==='pending'?`<p>尚未修改。确认后写入，保留本次变更记录；草案24小时内有效。</p><div class="ai-answer-actions"><button class="btn primary" data-ai-action="${a.id}" data-ai-decision="confirm">确认写入账本</button><button class="btn" data-ai-action="${a.id}" data-ai-decision="cancel">取消</button></div>`:''}</article>`;}
function aiRenderConversation(){
 const container=el('aiMessages'),key=JSON.stringify(aiConversation)+aiConfigured;if(key===aiRendered)return;aiRendered=key;const previousAnswers=new Map([...container.querySelectorAll('[data-ai-message]')].map(n=>[n.dataset.aiMessage,n.dataset.aiState]));const nearEnd=container.scrollHeight-container.scrollTop-container.clientHeight<100,open=new Set([...container.querySelectorAll('details[open]')].map(n=>n.closest('[data-ai-message]')?.dataset.aiMessage));
 container.innerHTML=aiConversation.messages.length?aiConversation.messages.map(m=>m.role==='user'?`<article class="ai-message user"><div class="ai-user-bubble">${escapeHtml(m.content)}</div></article>`:`<article class="ai-message assistant" data-ai-message="${m.id}" data-ai-state="${m.status}"><div class="ai-answer-header">✧ 有鱼 AI 助手</div>${m.status==='processing'?'<p class="ai-status ai-loading">'+(m.details.length?'已完成 '+m.details.length+' 项查询，正在整理分析…':'正在理解问题并查询相关账本…')+'</p>':''}${aiRunView(m.run)}${aiDataCard(m.details,m.run)}${m.status==='complete'&&!m.details.some(d=>d.ok)?'<p class="ai-evidence-note">本次未查询账本，以下为一般性说明，不代表你的当前资产。</p>':''}<div class="${m.status==='failed'?'ai-error':'ai-answer-text'}">${aiText(m.content)}</div>${aiEvidence(m.details)}${aiConversation.actions.filter(a=>a.messageId===m.id).map(aiActionCard).join('')}${m.status==='complete'&&m.details.some(d=>d.ok)?`<div class="ai-answer-actions"><button class="btn" data-ai-save-report="${m.id}">保存为报告</button></div>`:''}${['failed','partial'].includes(m.status)?'<p class="ai-status">本次分析未完整完成。已生成的草案不会自动执行。</p><button class="btn" data-ai-retry="'+m.id+'">重新分析本问题</button>':''}</article>`).join(''):aiWelcome();
 container.querySelectorAll('[data-ai-message]').forEach(n=>{if(open.has(n.dataset.aiMessage)){const d=n.querySelector('details');if(d)d.open=true;}});
 container.querySelectorAll('[data-ai-suggestion]').forEach(b=>b.onclick=()=>{el('aiInput').value=aiSuggestions[Number(b.dataset.aiSuggestion)];aiCount();el('aiInput').focus();});
 container.querySelectorAll('[data-ai-save-report]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/app/fm/api/assistant/reports',{method:'POST',body:JSON.stringify({messageId:Number(b.dataset.aiSaveReport)})});b.textContent='已保存';showToast('已保存到 AI 助手的「已存报告」');}catch(e){aiShowError(e.message);b.disabled=false;}});
 container.querySelectorAll('[data-ai-action]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/app/fm/api/assistant/actions/'+b.dataset.aiAction,{method:'POST',body:JSON.stringify({decision:b.dataset.aiDecision})});await aiLoadMessages();if(b.dataset.aiDecision==='confirm'){await Promise.all([loadAccounts(),loadSummary(),loadTransactions(),loadBudgets(),loadTrend()]);showToast('已写入账本，变更记录保留在对话中');}}catch(e){aiShowError(e.message);b.disabled=false;}});
 container.querySelectorAll('[data-ai-retry]').forEach(b=>b.onclick=()=>{const i=aiConversation.messages.findIndex(m=>m.id===Number(b.dataset.aiRetry)),question=aiConversation.messages.slice(0,i).reverse().find(m=>m.role==='user');if(question){el('aiInput').value=question.content;aiCount();aiSend();}});
 const busy=aiConversation.messages.some(m=>m.status==='processing');el('aiSend').disabled=busy;el('aiSend').textContent=busy?'分析中…':'发送 ↑';if(nearEnd||!aiConversation.messages.length){const answer=aiConversation.messages.filter(m=>m.role==='assistant').at(-1),node=answer?container.querySelector('[data-ai-message=\"'+answer.id+'\"]'):null;if(node&&answer.status==='complete'&&previousAnswers.get(String(answer.id))!=='complete')container.scrollTop=node.offsetTop-container.offsetTop;else container.scrollTop=container.scrollHeight;}
}
async function aiLoadMessages(){clearTimeout(aiPollTimer);const id=aiThreadId;if(!id){aiConversation={messages:[],actions:[]};aiRenderConversation();return;}const r=await api('/app/fm/api/assistant/threads/'+id+'/messages');if(id!==aiThreadId)return;aiConversation=r;aiRenderConversation();if(!el('aiDrawer').hidden&&r.messages.some(m=>m.status==='processing'))aiPollTimer=setTimeout(()=>aiLoadMessages().catch(e=>{aiShowError('分析结果刷新失败：'+e.message+'，可重新打开助手查看。');}),1800);}
async function aiSend(event){
 event?.preventDefault();const content=el('aiInput').value.trim();if(!content||el('aiSend').disabled)return;aiShowError('');
 if(!aiConfigured){aiTab('settings');el('aiConfigStatus').textContent='先保存并测试模型连接，再返回对话提问。';return;}
 el('aiSend').disabled=true;
 try{
  if(!aiThreadId){const t=await api('/app/fm/api/assistant/threads',{method:'POST',body:'{}'});aiThreadId=t.id;}
  if(!aiPendingRequest||aiPendingRequest.content!==content||aiPendingRequest.threadId!==aiThreadId)aiPendingRequest={requestId:crypto.randomUUID(),content,threadId:aiThreadId};
  const id=aiThreadId,r=await api('/app/fm/api/assistant/threads/'+id+'/messages',{method:'POST',body:JSON.stringify(aiPendingRequest)});aiPendingRequest=null;
  if(id===aiThreadId){el('aiInput').value='';aiCount();aiConversation=r;aiRenderConversation();await aiLoadThreads();await aiLoadMessages();}
 }catch(e){aiShowError(e.message);el('aiSend').disabled=false;try{if(aiThreadId)await aiLoadMessages();}catch{} }
}
async function aiLoadReports(){const r=await api('/app/fm/api/assistant/reports');el('aiReportList').innerHTML=r.reports.map(p=>`<button class="ai-report-row" data-ai-report="${p.id}">${escapeHtml(p.title)}<small>${escapeHtml(aiDate(p.created_at))} 北京时间 · 查看分析与数据依据 →</small></button>`).join('')||'<p class="empty-state">还没有报告。在完成的分析下点击「保存为报告」。</p>';el('aiReportDetail').hidden=true;el('aiReportList').hidden=false;el('aiReportList').querySelectorAll('[data-ai-report]').forEach(b=>b.onclick=()=>aiOpenReport(b.dataset.aiReport).catch(e=>showToast(e.message)));}
async function aiOpenReport(id){const r=await api('/app/fm/api/assistant/reports/'+id),node=el('aiReportDetail');el('aiReportList').hidden=true;node.hidden=false;node.innerHTML=`<button class="btn" id="aiReportBack">← 返回列表</button><h3>${escapeHtml(r.title)}</h3><p class="ai-evidence-note">保存时间 ${escapeHtml(aiDate(r.created_at))} 北京时间 · 以下为当时数据，非实时估值</p><div class="ai-answer-text">${aiText(r.content)}</div>${aiEvidence(r.details)}<button class="btn" id="aiReportDownload">下载文本报告</button>`;el('aiReportBack').onclick=()=>aiLoadReports().catch(e=>showToast(e.message));el('aiReportDownload').onclick=()=>{const blob=new Blob([r.title+'\n保存时间 '+r.created_at+' UTC\n\n'+r.content+'\n\n数据依据（生成时快照）\n'+JSON.stringify(r.details,null,2)],{type:'text/plain;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='有鱼资产分析-'+r.id.slice(0,8)+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};}
function bindAssistant(){
 document.querySelectorAll('[data-ai-open]').forEach(b=>b.onclick=()=>aiOpen());document.querySelectorAll('[data-ai-prompt]').forEach(b=>b.onclick=()=>aiOpen(b.dataset.aiPrompt));document.querySelectorAll('[data-ai-tab]').forEach(b=>b.onclick=()=>aiTab(b.dataset.aiTab));el('aiClose').onclick=aiClose;el('aiBackdrop').onclick=aiClose;el('aiForm').onsubmit=aiSend;el('aiInput').oninput=aiCount;
 el('aiInput').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();aiSend();}};
 el('aiNewChat').onclick=()=>{clearTimeout(aiPollTimer);aiThreadId='';aiConversation={messages:[],actions:[]};el('aiThreads').value='';aiShowError('');aiRenderConversation();el('aiInput').focus();};el('aiThreads').onchange=()=>{aiThreadId=el('aiThreads').value;aiShowError('');aiLoadMessages().catch(e=>aiShowError(e.message));};
 el('aiSettingsForm').onsubmit=async e=>{e.preventDefault();el('aiConfigSave').disabled=true;el('aiConfigStatus').textContent='正在保存…';try{await api('/app/fm/api/assistant/config',{method:'PUT',body:JSON.stringify({url:el('aiUrl').value.trim(),model:el('aiModel').value.trim(),key:el('aiKey').value.trim(),shareData:el('aiShareData').checked})});await aiLoadConfig();el('aiConfigStatus').textContent='配置已保存。请测试连接，再返回「对话分析」提问。';}catch(e){el('aiConfigStatus').textContent=e.message;}finally{el('aiConfigSave').disabled=false;}};
 el('aiConfigTest').onclick=async()=>{el('aiConfigTest').disabled=true;el('aiConfigStatus').textContent='正在测试已保存的模型配置…';try{const r=await api('/app/fm/api/assistant/config/test',{method:'POST',body:'{}'});el('aiConfigStatus').textContent=r.message;el('aiConnection').textContent='连接成功 · '+el('aiModel').value;}catch(e){el('aiConfigStatus').textContent=e.message;}finally{el('aiConfigTest').disabled=false;}};
 el('aiDrawer').addEventListener('keydown',e=>{if(e.key==='Escape'){aiClose();return;}if(e.key==='Tab'&&window.innerWidth<1500){const focusable=[...el('aiDrawer').querySelectorAll('button,input,textarea,select,summary')].filter(n=>!n.disabled&&n.getClientRects().length),first=focusable[0],last=focusable.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});
 window.addEventListener('resize',()=>{if(!el('aiDrawer').hidden)aiSetModalMode();});
}


let dataCenterRows=[], dataCenterPending=null, dataCenterBusy=false;
function updateDataCenterForm() {
  const row=dataCenterRows.find(a=>String(a.id)===el('youyuAccount').value);
  el('youyuInstitution').value=row?.institution||'';
  el('youyuOwner').value=row?.owner_label||'';
  el('youyuAmount').value='';
  el('youyuConfirm').checked=false;
  el('youyuAmount').disabled=!row?.can_reconcile;
  el('youyuMetadata').disabled=!row;
  el('youyuReconcile').disabled=!row?.can_reconcile;
  el('youyuAmountHelp').textContent=row ? ('当前原币：'+row.currency+' '+Number(row.original_value).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+(row.can_reconcile?'。可核对当前余额。':'。外币及投资账本请使用原有流程。')):'请先新增账户。';
}
async function loadDataCenter() {
  const previous=el('youyuAccount').value;
  const result=await api('/app/fm/api/data-center');
  dataCenterRows=result.accounts;
  const options=dataCenterRows.map(a=>'<option value="'+escapeHtml(a.id)+'">'+escapeHtml(a.name+' · '+a.category)+'</option>').join('');
  el('youyuAccount').innerHTML='<option value="">请选择账户</option>'+options;
  el('youyuAccount').value=dataCenterRows.some(a=>String(a.id)===previous)?previous:'';
  el('youyuSourceRows').innerHTML=dataCenterRows.map(a=>'<tr><td><strong>'+escapeHtml(a.name)+'</strong><small style="display:block">'+escapeHtml(a.category+' · '+a.currency)+'</small></td><td>'+escapeHtml(a.institution||'未标记')+'<small style="display:block">'+escapeHtml(a.owner_label||'未分配归属')+'</small></td><td>'+escapeHtml((a.kind==='liability'?'−':'')+Number(a.value_cny).toLocaleString('zh-CN',{style:'currency',currency:'CNY'}))+'</td><td>'+escapeHtml(a.last_reconciled?new Date(a.last_reconciled).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'尚未核对')+'</td></tr>').join('')||'<tr><td colspan="4">暂无账户，请先新增。</td></tr>';
  updateDataCenterForm();
}
async function saveDataCenter(action) {
  if(dataCenterBusy)return;
  const status=el('youyuStatus'),row=dataCenterRows.find(a=>String(a.id)===el('youyuAccount').value);
  if(!row||!el('youyuConfirm').checked){status.textContent='请选择账户，并勾选核对确认。';return;}
  const body={action,expectedVersion:row.version,confirm:true};
  if(action==='metadata'){body.institution=el('youyuInstitution').value.trim();body.ownerLabel=el('youyuOwner').value.trim();}
  else{
    if(!row.can_reconcile){status.textContent='此账户不能直接核对余额。';return;}
    body.amount=el('youyuAmount').value.trim();
    if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(body.amount)){status.textContent='请输入非负金额，最多两位小数。';return;}
  }
  const key=JSON.stringify([row.id,body]);
  if(!dataCenterPending||dataCenterPending.key!==key) {
    const bytes=crypto.getRandomValues(new Uint8Array(16));
    dataCenterPending={key,requestId:Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')};
  }
  body.requestId=dataCenterPending.requestId;
  dataCenterBusy=true;el('youyuMetadata').disabled=true;el('youyuReconcile').disabled=true;status.textContent='正在保存…';
  try {
    await api('/app/fm/api/data-center/accounts/'+row.id,{method:'POST',body:JSON.stringify(body)});
    dataCenterPending=null;
    status.textContent='已保存。';
    await loadDataCenter();await loadAccounts();await loadSummary();
  } catch(error) {status.textContent=error.message+'（如账户已变化，请刷新后重新确认。）';}
  finally {dataCenterBusy=false;const active=dataCenterRows.find(a=>String(a.id)===el('youyuAccount').value);el('youyuMetadata').disabled=!active;el('youyuReconcile').disabled=!active?.can_reconcile;}
}
function bindDataCenter() {
  el('youyuAccount').addEventListener('change',updateDataCenterForm);
  el('youyuReload').addEventListener('click',()=>loadDataCenter().catch(error=>showToast(error.message)));
  el('youyuForm').addEventListener('submit',event=>{event.preventDefault();saveDataCenter('reconcile');});
  el('youyuMetadata').addEventListener('click',()=>saveDataCenter('metadata'));
  document.querySelectorAll('[data-youyu-import]').forEach(button=>button.addEventListener('click',async()=>{
    const action=button.dataset.youyuImport;
    if(action==='csv'){el('importBtn').click();}
    if(action==='account'){switchView('accounts');el('addAccountBtn').click();}
    if(action==='holding'){await switchView('investments');el('shotOpen').click();}
  }));
  document.querySelectorAll('[data-youyu-logout]').forEach(button=>button.addEventListener('click',async()=>{
    try{await api('/app/fm/api/logout',{method:'POST'});location.href='/app/fm/login.html';}catch(error){showToast(error.message);}
  }));
}


/* Production wealth dashboard, group mapping, read-only stress calculator. */
const wealthGroups=[
 {id:'cash',name:'现金与存款',color:'#83bbaa'},
 {id:'stock',name:'股票与投资账户',color:'#4e87bb'},
 {id:'fund',name:'基金与理财',color:'#bbac6e'},
 {id:'home',name:'房产',color:'#246354'},
 {id:'pension',name:'保障与养老',color:'#9689b3'},
 {id:'other',name:'其他资产',color:'#aab6b6'}
];
function wealthGroup(a){
 if(wealthGroups.some(g=>g.id===a.wealth_group))return a.wealth_group;
 const c=String(a.category||'');
 if(a.investment_linked)return 'stock';
 if(/公积金|养老金|保险|养老|保障/.test(c))return 'pension';
 if(/房产|不动产|住宅|住房/.test(c))return 'home';
 if(/银行存款|活期|定期存款|现金|支付账户|微信|支付宝|货币基金/.test(c))return c.includes('货币基金')?'fund':'cash';
 if(/股票|证券|ETF|etf|期权|投资账户|金融投资|投资资产/.test(c))return 'stock';
 if(/基金|理财|债券/.test(c))return 'fund';
 return 'other';
}
function wealthMetrics(accounts){
 const groups=wealthGroups.map(g=>({...g,amount:0,count:0}));
 let assets=0,liabilities=0,missingSource=0,needVerify=0,assetCount=0,foreign=0;
 for(const a of accounts){
  const v=Number(a.value_cny);if(!Number.isFinite(v)||v<0||a.deleted_at)continue;
  if(!a.institution)missingSource++;
  if(a.currency==='CNY'&&!a.investment_linked&&!a.last_reconciled)needVerify++;
  if(a.kind==='liability'){liabilities+=v;continue;}
  if(a.kind!=='asset')continue;
  assets+=v;assetCount++;if(a.currency&&a.currency!=='CNY')foreign+=v;
  const g=groups.find(x=>x.id===wealthGroup(a));g.amount+=v;g.count++;
 }
 return {groups,assets,liabilities,net:assets-liabilities,assetCount,missingSource,needVerify,foreign};
}
function renderWealthNetChange(){
 const root=el('dashboardView');if(!root)return;
 const foot=root.querySelector('.youyu-kpis .metric:first-child .metric-foot');if(!foot)return;
 const point=trendData?.points?.at(-1),today=trendData?.today;
 if(point&&today&&Number.isFinite(point.totals?.CNY?.netWorth)&&Number.isFinite(today.totals?.CNY?.netWorth)){
  const diff=today.totals.CNY.netWorth-point.totals.CNY.netWorth;
  foot.textContent=(diff>0?'+ ':'')+money.format(diff)+' · 较 '+point.day+' 日终';
 }else foot.textContent='人民币 · 尚无可比日终快照';
}
function renderFamilyDashboard(){
 const mix=el('youyuAllocation');if(!mix)return;
 const m=wealthMetrics(state.accounts),total=m.assets;
 let offset=0;
 const segments=m.groups.filter(g=>g.amount>0).map(g=>{const from=offset;offset+=g.amount/total*100;return g.color+' '+from+'% '+offset+'%'});
 const ring=segments.length?'conic-gradient('+segments.join(',')+')':'#e8efed';
 const legend=m.groups.map(g=>'<div class="youyu-legend-row"><i style="background:'+g.color+'"></i><span>'+escapeHtml(g.name)+'</span><strong>'+((total?g.amount/total*100:0).toFixed(1))+'%</strong></div>').join('');
 const property=m.groups.find(g=>g.id==='home').amount;
 mix.innerHTML='<div class="youyu-allocation-layout"><div class="youyu-ring" style="background:'+ring+'" role="img" aria-label="总资产 '+escapeHtml(money.format(total))+' 的分类占比"><div class="youyu-ring-center"><span>总资产</span><strong>'+escapeHtml(total>=10000?(total/10000).toLocaleString('zh-CN',{maximumFractionDigits:1})+'万':money.format(total))+'</strong></div></div><div class="youyu-legend">'+legend+'</div></div><div class="youyu-mix-foot"><span>非房产资产</span><strong>'+escapeHtml(money.format(total-property))+'</strong></div>'+(m.assetCount?'<p class="youyu-data-note">投资账户包含其现金余额，计入投资账户而不重复计入现金。</p>':'<p class="youyu-data-note">尚无资产记录，请通过智能导入或手动添加。</p>');
 const health=el('youyuHealth');if(health){
  const cash=m.groups.find(g=>g.id==='cash').amount,top=m.groups.reduce((best,g)=>g.amount>best.amount?g:best,m.groups[0]);
  const metrics=[['资产负债率',total>0?(m.liabilities/total*100).toFixed(1)+'%':'—'],['现金与存款',money.format(cash)],['最大资产类别占比',total>0?(top.amount/total*100).toFixed(1)+'%':'—']];
  health.innerHTML='<div class="youyu-health-grid">'+metrics.map(([k,v])=>'<div><small>'+k+'</small><strong>'+escapeHtml(v)+'</strong></div>').join('')+'</div><p class="youyu-data-note">现金与存款包含定期存款，并非全部即时可用；'+(total>0?'最大类别：'+escapeHtml(top.name)+'。':'数据不足。')+'</p>';
 }
 const quality=el('youyuQuality');if(quality)quality.innerHTML='<p class="youyu-data-note">'+escapeHtml(m.missingSource+' 个账户未标记来源 · '+m.needVerify+' 个人民币非投资账户尚无余额核对记录。')+'</p><button class="link-btn" id="youyuQualityLink">检查数据中心</button>';
 if(el('youyuQualityLink'))el('youyuQualityLink').onclick=()=>switchView('data');
 const metricValues=document.querySelectorAll('#dashboardView .metric-value');
 if(metricValues[1]){const foot=metricValues[1].closest('.metric')?.querySelector('.metric-foot');if(foot)foot.textContent='包含 '+m.assetCount+' 项已登记资产';}
 renderWealthNetChange();
}
function calculateWealthStress(accounts,shocks){
 let currentAssets=0,currentDebt=0,assets=0,debt=0,marketChange=0,fxChange=0;
 for(const a of accounts){
  const v=Number(a.value_cny);if(!Number.isFinite(v)||v<0||a.deleted_at||!['asset','liability'].includes(a.kind))continue;
  const sign=a.kind==='asset'?1:-1;
  const group=wealthGroup(a);
  const local=a.kind==='asset'?Number(shocks[group]||0)/100:0;
  const fx=a.currency&&a.currency!=='CNY'?Number(shocks.fx||0)/100:0;
  const afterLocal=v*(1+local),after=afterLocal*(1+fx);
  marketChange+=sign*(afterLocal-v);fxChange+=sign*(after-afterLocal);
  if(sign===1){currentAssets+=v;assets+=after;}else{currentDebt+=v;debt+=after;}
 }
 const net=assets-debt,previous=currentAssets-currentDebt;
 return {previous,net,delta:net-previous,assets,debt,marketChange,fxChange};
}
function renderWealthStress(){
 const root=el('youyuStressResults');if(!root)return;
 const shocks={};
 for(const [id,key] of [['Stock','stock'],['Fund','fund'],['Home','home'],['Fx','fx']]){
  const value=Number(el('youyuShock'+id).value);
  shocks[key]=Number.isFinite(value)?value:0;
  el('youyuShock'+id+'Value').textContent=(shocks[key]>0?'+':'')+shocks[key]+'%';
 }
 const result=calculateWealthStress(state.accounts,shocks),sign=result.delta>0?'+':'';
 const rows=[['当前净资产',money.format(result.previous)],['模拟资产变化',money.format(result.marketChange)],['模拟汇率影响（含负债）',money.format(result.fxChange)],['情景下资产负债率',result.assets>0?(100*result.debt/result.assets).toFixed(1)+'%':'—']];
 root.innerHTML='<div class="youyu-stress-result"><small>情景下家庭净资产</small><strong>'+escapeHtml(money.format(result.net))+'</strong><b class="'+(result.delta<0?'down':'up')+'">'+escapeHtml(sign+money.format(result.delta))+' · 相比当前</b><div class="youyu-stress-detail">'+rows.map(([k,v])=>'<div><span>'+k+'</span><b>'+escapeHtml(v)+'</b></div>').join('')+'</div></div><p class="youyu-data-note">仅影响对应资产类别及外币折算价值；其他资产及人民币负债保持原值，不考虑成交成本、利率、税费或杠杆的非线性影响。</p>';
}

/* User-provided balance table adapter; server revalidates every value. */
const balanceTemplate='账户名称,类型,分类,机构,归属,人民币余额';
function parseBalanceText(input,defaults={}){
 if(typeof input!=='string'||input.length>160000)throw Error('余额表格最多 16 万字符');
 const value=input.replace(/^\uFEFF/,'').trim();
 if(!value)throw Error('请提供含表头的余额表格');
 const delimiter=value.split(/\r?\n/,1)[0].includes('\t')?'\t':',';
 const table=[];let row=[],field='',quoted=false,ended=false;
 const cell=()=>{row.push(field);field='';ended=false};
 const line=()=>{cell();if(row.some(v=>v.trim()))table.push(row);row=[];};
 for(let i=0;i<value.length;i++){
  const c=value[i];
  if(quoted){if(c==='"'){if(value[i+1]==='"'){field+='"';i++;}else{quoted=false;ended=true;}}else field+=c;}
  else if(c===delimiter)cell();
  else if(c==='\n'||c==='\r'){if(c==='\r'&&value[i+1]==='\n')i++;line();}
  else if(c==='"'&&!field&&!ended)quoted=true;
  else if(ended||c==='"')throw Error('表格引号格式错误');
  else field+=c;
 }
 if(quoted)throw Error('表格引号未闭合');line();
 const headers=table.shift()?.map(v=>v.normalize('NFKC').trim().toLowerCase())||[];
 const aliases={name:['账户名称','账户','资产名称','名称','name','account'],kind:['类型','性质','资产负债','kind','type'],category:['分类','类别','资产类别','category'],institution:['机构','来源机构','来源','institution'],ownerLabel:['归属','家庭归属','owner','ownerlabel'],amount:['人民币余额','余额(元)','余额','人民币金额','金额(元)','amount','value'],currency:['币种','currency']};
 const columns=Object.fromEntries(Object.entries(aliases).map(([k,v])=>[k,headers.findIndex(h=>v.includes(h))]));
 if(['name','kind','category','amount'].some(k=>columns[k]<0))throw Error('需要账户名称、类型、分类、人民币余额四列，请下载模板');
 if(table.length<1||table.length>200)throw Error('每批须包含 1 至 200 条余额记录');
 return table.map((r,i)=>{
  const fail=msg=>{throw Error('第 '+(i+2)+' 行：'+msg)};
  if(r.length!==headers.length)fail('列数与表头不一致；带逗号的字段请用双引号括起');
  const get=k=>columns[k]<0?'':r[columns[k]].trim();
  const kind={'资产':'asset','负债':'liability',asset:'asset',liability:'liability'}[get('kind').toLowerCase()];
  if(!kind||!get('name')||!get('category'))fail('账户名称、类别或资产/负债类型无效');
  if(get('currency')&&!['CNY','RMB','人民币'].includes(get('currency').toUpperCase()))fail('仅支持人民币余额，外币请使用原有账户流程');
  let amount=get('amount').normalize('NFKC').replace(/^(?:¥|\uFFE5|CNY)\s*/i,'').trim();
  if(/^(?:[1-9]\d{0,2})(?:,\d{3})+(?:\.\d{1,2})?$/.test(amount))amount=amount.replace(/,/g,'');
  if(!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(amount))fail('余额必须为非负数值，最多两位小数');
  return {name:get('name'),kind,category:get('category'),institution:get('institution')||defaults.institution||'',ownerLabel:get('ownerLabel')||defaults.ownerLabel||'',amount};
 });
}
let balanceDraft=null,balanceBusy=false,balanceHistorySeq=0;
function resetBalanceDraft(clearStatus=true){
 balanceDraft=null;el('youyuBatchConfirm').checked=false;el('youyuBalanceConfirmPanel').hidden=true;el('youyuBalanceCommit').disabled=true;
 el('youyuImportSteps').querySelectorAll('span').forEach((node,i)=>node.classList.toggle('active',i===0));
 if(clearStatus)el('youyuImportStatus').textContent='';
}
function lockBalance(busy){
 balanceBusy=busy;
 for(const id of ['youyuImportSource','youyuImportOwner','youyuBalanceText','youyuBalanceFile','youyuBalanceImage','youyuReadImage','youyuBalancePreview','youyuBalanceClear','youyuBatchConfirm'])el(id).disabled=busy;
 el('youyuBalanceCommit').disabled=busy||!balanceDraft||!el('youyuBatchConfirm').checked;
}
function displayBalancePreview(p){
 const labels={create:'新建账户',update:'更新余额',duplicate:'重复 / 无变化',conflict:'待处理冲突'};
 const counts=[['新建',p.counts.created],['更新',p.counts.updated],['重复',p.counts.duplicates],['冲突',p.counts.conflicts]];
 el('youyuImportCounts').innerHTML=counts.map(([k,v])=>'<div><small>'+k+'</small><strong>'+escapeHtml(v)+'</strong></div>').join('');
 el('youyuImportRows').innerHTML=p.rows.map(row=>'<tr><td><strong>'+escapeHtml(row.name)+'</strong><br><small>'+escapeHtml((row.kind==='liability'?'负债':'资产')+' · '+row.category)+'</small></td><td>'+escapeHtml(row.institution||'未标记')+'<br><small>'+escapeHtml(row.ownerLabel||'未标记')+'</small></td><td>'+escapeHtml(row.beforeMinor===null?'—':txMoney(row.beforeMinor/100))+'</td><td>'+escapeHtml(txMoney(row.minor/100))+'</td><td><span class="tag '+(row.action==='conflict'?'warn':row.action==='duplicate'?'':'good')+'">'+labels[row.action]+'</span><br><small>'+escapeHtml(row.reason||'')+'</small></td></tr>').join('');
 el('youyuBalanceConfirmPanel').hidden=false;
 el('youyuBatchConfirm').checked=false;
 el('youyuImportSteps').querySelectorAll('span').forEach((node,i)=>node.classList.toggle('active',i===1));
 el('youyuImportStatus').textContent=p.counts.conflicts?'存在冲突，请修改表格或先核对原账户后重新预览。本批未写入。':p.counts.created+p.counts.updated?'预览完成，请认真核对后确认。':'所有余额及来源均未变化，无需写入。';
}
async function previewBalance(){
 if(balanceBusy)return;
 resetBalanceDraft();
 lockBalance(true);el('youyuImportStatus').textContent='正在匹配已有账户…';
 try{
  const rows=parseBalanceText(el('youyuBalanceText').value,{institution:el('youyuImportSource').value.trim(),ownerLabel:el('youyuImportOwner').value.trim()});
  const p=await api('/app/fm/api/data-center/imports/preview',jsonWrite('POST',{rows}));
  displayBalancePreview(p);
  if(!p.counts.conflicts&&p.counts.created+p.counts.updated>0){
   const bytes=crypto.getRandomValues(new Uint8Array(16));
   balanceDraft={rows,previewHash:p.previewHash,requestId:Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join(''),confirm:true};
  }
 }catch(e){el('youyuImportStatus').textContent=e.message;}
 finally{lockBalance(false);}
}
async function commitBalance(){
 if(balanceBusy||!balanceDraft||!el('youyuBatchConfirm').checked)return;
 lockBalance(true);el('youyuImportStatus').textContent='正在原子入账…';
 try{
  const result=await api('/app/fm/api/data-center/imports/commit',jsonWrite('POST',balanceDraft));
  resetBalanceDraft(false);
  el('youyuBalanceText').value='';el('youyuBalanceFile').value='';
  const message='已入账：新建 '+result.created+' 项，更新 '+result.updated+' 项，跳过 '+result.duplicates+' 项。没有生成收支流水。';
  el('youyuImportStatus').textContent=message;
  el('youyuImportSteps').querySelectorAll('span').forEach((node,i)=>node.classList.toggle('active',i===2));
  showToast(message);
  try{await loadAccounts();await Promise.all([loadSummary(),loadTrend(),loadDataCenter(),loadBalanceHistory()]);}
  catch(error){showToast('已入账，部分视图刷新失败，请重新打开页面核对');}
 }catch(e){el('youyuImportStatus').textContent=e.message+'。如预览已过期请重新预览；网络错误可重试同一次请求。';}
 finally{lockBalance(false);}
}
async function loadBalanceHistory(){
 const root=el('youyuImportHistory');if(!root)return;
 const seq=++balanceHistorySeq;
 try{
  const payload=await api('/app/fm/api/data-center/imports');
  if(seq!==balanceHistorySeq)return;
  root.innerHTML=payload.batches.length?'<div class="table-wrap"><table><thead><tr><th>确认时间</th><th>新建</th><th>更新</th><th>重复</th></tr></thead><tbody>'+payload.batches.map(b=>'<tr><td>'+escapeHtml(new Date(b.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))+'</td><td>'+escapeHtml(b.created)+'</td><td>'+escapeHtml(b.updated)+'</td><td>'+escapeHtml(b.duplicates)+'</td></tr>').join('')+'</tbody></table></div>':'暂无余额导入记录。';
 }catch(error){if(seq===balanceHistorySeq)root.textContent='导入记录加载失败：'+error.message;}
}
function bindWealthFeatures(){
 document.querySelectorAll('[data-wealth-report]').forEach(button=>button.addEventListener('click',()=>switchView('reports',button.dataset.wealthReport)));
 el('youyuOwnerFilter').addEventListener('change',applyAccountFilters);
 for(const id of ['Stock','Fund','Home','Fx'])el('youyuShock'+id).addEventListener('input',renderWealthStress);
 el('youyuStressReset').addEventListener('click',()=>{for(const id of ['Stock','Fund','Home','Fx'])el('youyuShock'+id).value='0';renderWealthStress();});
 el('youyuRiskJump').addEventListener('click',()=>{el('youyuStressPanel').open=true;el('youyuStressPanel').scrollIntoView({behavior:'smooth',block:'start'});});
 el('youyuAiSettings').addEventListener('click',async()=>{await aiOpen();aiTab('settings');});
 document.querySelectorAll('[data-youyu-source]').forEach(button=>button.addEventListener('click',()=>{
  if(balanceBusy)return;
  if(!el('youyuImportSource').value.trim())el('youyuImportSource').value=button.dataset.youyuSource;
  resetBalanceDraft();el('youyuImportPanel').scrollIntoView({behavior:'smooth',block:'start'});el('youyuImportSource').focus({preventScroll:true});
 }));
 for(const id of ['youyuImportSource','youyuImportOwner','youyuBalanceText'])el(id).addEventListener('input',()=>resetBalanceDraft());
 el('youyuBalanceFile').addEventListener('change',async()=>{
  const file=el('youyuBalanceFile').files[0];if(!file||balanceBusy)return;
  resetBalanceDraft();lockBalance(true);
  try{if(file.size>500000||!/\.(csv|tsv|txt)$/i.test(file.name))throw Error('请选择不超过 500 KB 的 CSV、TSV 或文本文件');const bytes=await file.arrayBuffer();let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{content=new TextDecoder('gb18030',{fatal:true}).decode(bytes);}if(content.length>160000)throw Error('表格过长，请分批导入');el('youyuBalanceText').value=content;el('youyuImportStatus').textContent='表格已载入，可修改后预览。';}catch(e){el('youyuImportStatus').textContent=e.message;}finally{lockBalance(false);}
 });
 el('youyuReadImage').addEventListener('click',async()=>{
  if(balanceBusy)return;
  const file=el('youyuBalanceImage').files[0],status=el('youyuOcrStatus');
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>12*1024*1024){status.textContent='请选择 12 MB 以内 PNG、JPG 或 WebP 图片';return;}
  lockBalance(true);status.textContent='正在本机识别，图片不上传…';
  try{const result=await shotRecognize(file);el('youyuOcrText').hidden=false;el('youyuOcrText').value=String(result).slice(0,20000);status.textContent='识别完成，请把需要的账户、类别和金额整理成下方标准表格，再预览；不会自动写入。';}
  catch(e){status.textContent='识别失败，可手动填写余额表格。';}finally{lockBalance(false);}
 });
 el('youyuBalanceTemplate').addEventListener('click',()=>{
  const url=URL.createObjectURL(new Blob(['\uFEFF'+balanceTemplate+'\r\n'],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');
  link.href=url;link.download='有鱼余额导入模板.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 el('youyuBalancePreview').addEventListener('click',previewBalance);
 el('youyuBalanceCommit').addEventListener('click',commitBalance);
 el('youyuBatchConfirm').addEventListener('change',()=>lockBalance(balanceBusy));
 el('youyuBalanceClear').addEventListener('click',()=>{if(balanceBusy)return;el('youyuBalanceText').value='';el('youyuBalanceFile').value='';el('youyuBalanceImage').value='';el('youyuOcrText').value='';el('youyuOcrText').hidden=true;el('youyuOcrStatus').textContent='';resetBalanceDraft();});
 el('youyuImportHistoryRefresh').addEventListener('click',loadBalanceHistory);
}

start().catch(error => { document.querySelector('.sync').textContent='数据加载失败，请重试'; showToast(error.message); });
