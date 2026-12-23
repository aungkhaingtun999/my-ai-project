import { calculatePosTotals } from './pos-core.js';
(() => {
 const $=id=>document.getElementById(id),token=sessionStorage.getItem('dinecloud_restaurant_session');
 let memberships=[],menu=[],tables=[],cart=new Map(),tenantId='',activeOrderId='',pendingOrderKey=null,pendingPaymentKey=null,pendingRefundKey=null,role='',openOrders=[],splitSource=null,splitBills=[],activeShift=null;
 const money=n=>Number(n||0).toLocaleString()+' MMK',isManager=()=>['restaurant_admin','manager'].includes(role);
 async function api(url,opts={}){const r=await fetch(url,{...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok){const detail=Array.isArray(d.details)?d.details.map(x=>x.message).join('; '):'';throw new Error([d.error||'Request failed ('+r.status+')',detail].filter(Boolean).join(' — '));}return d;}
 const base=()=>'/v1/tenants/'+encodeURIComponent(tenantId);
 function signOut(){sessionStorage.removeItem('dinecloud_restaurant_session');location.href='/restaurant.html';}
 function totals(){const r=calculatePosTotals([...cart.entries()],menu,$('discount').value||0,0);$('subtotal').textContent=money(r.subtotal);$('discountTotal').textContent=money(r.discount);$('total').textContent=money(r.total);return r;}
 function drawCart(){const root=$('cart');root.replaceChildren();if(!cart.size){root.textContent='No items selected.';totals();return;}for(const [id,q] of cart){const item=menu.find(x=>x.id===id);if(!item)continue;const row=document.createElement('article');row.className='pos-cart-line';const info=document.createElement('div');info.className='pos-cart-info';const title=document.createElement('strong');title.textContent=item.name;const unit=document.createElement('span');unit.textContent=money(item.price_ks)+' each';const line=document.createElement('strong');line.textContent=money(q*Number(item.price_ks));info.append(title,unit);row.append(info,line);const actions=document.createElement('div');actions.className='pos-quantity';for(const [label,delta] of [['−',-1],['+',1]]){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=label;b.addEventListener('click',()=>{const next=q+delta;if(next<1)cart.delete(id);else if(next<=100)cart.set(id,next);drawCart();});actions.append(b);}const qty=document.createElement('span');qty.textContent='Qty '+q;actions.append(qty);row.append(actions);root.append(row);}totals();}
 function updatePayForm(){const method=$('paymentMethod').value;$('received').disabled=method!=='cash';$('paymentReference').disabled=method==='cash';if(method!=='cash')$('received').value=$('paymentAmount').value||0;else if(Number($('received').value)<Number($('paymentAmount').value))$('received').value=$('paymentAmount').value||0;}
 async function loadOpenOrders(){openOrders=await api(base()+'/orders/open');const s=$('openOrderSelect');s.replaceChildren(new Option('Create a new order',''));for(const o of openOrders)s.add(new Option('#'+o.order_number+' · '+(o.table_label||o.order_type)+' · '+money(o.total_ks)+' · '+o.status,o.id));}
 async function loadSnapshot(orderId){const snap=await api(base()+'/orders/'+encodeURIComponent(orderId)+'/payments');$('paid').textContent=money(snap.order.paid_ks);$('pending').textContent=money(snap.order.pending_ks);$('due').textContent=money(snap.order.due_ks);$('paymentAmount').value=snap.order.available_ks;$('paymentList').replaceChildren();for(const p of snap.payments){const row=document.createElement('article');row.className='tenant-card';const line=document.createElement('div');line.className='tenant-heading';const label=document.createElement('strong');label.textContent=p.method.toUpperCase()+' · '+money(p.amount_ks);const state=document.createElement('span');state.className='pill';state.textContent=p.status;line.append(label,state);row.append(line);if(p.reference){const ref=document.createElement('p');ref.className='hint';ref.textContent='Ref: '+p.reference;row.append(ref);}if(p.status==='pending'&&isManager()){const actions=document.createElement('div');actions.className='actions';for(const [txt,path] of [['Confirm','confirm'],['Mark failed','fail']]){const b=document.createElement('button');b.type='button';b.className=path==='fail'?'secondary':'';b.textContent=txt;b.addEventListener('click',async()=>{b.disabled=true;try{await api(base()+'/payments/'+p.id+'/'+path,{method:'POST',body:JSON.stringify(path==='fail'?{reason:'Marked failed by manager'}:{})});await loadSnapshot(orderId);await loadPaidOrders();}catch(e){$('receipt').textContent=e.message;b.disabled=false;}});actions.append(b);}row.append(actions);} $('paymentList').append(row);}for(const f of snap.refunds){const row=document.createElement('article');row.className='tenant-card';row.textContent='Refund '+money(f.amount_ks)+' · '+f.status+' · '+f.reason;if(f.status==='pending'&&isManager()){const b=document.createElement('button');b.type='button';b.textContent='Confirm refund';b.addEventListener('click',async()=>{b.disabled=true;try{await api(base()+'/refunds/'+f.id+'/confirm',{method:'POST',body:'{}'});await loadCashShift();await loadSnapshot(orderId);await loadPaidOrders();}catch(e){$('receipt').textContent=e.message;b.disabled=false;}});row.append(b);} $('paymentList').append(row);}if(!snap.payments.length)$('paymentList').textContent='No payments recorded yet.';$('checkout').disabled=Number(snap.order.available_ks)<=0||snap.order.status==='paid';}
 function node(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;}
 function splitGuestCount(){return Math.max(2,Math.min(12,Number($('splitGuestCount').value)||2));}
 async function loadSplitSource(){
  if(!activeOrderId)throw new Error('Select an open order first.');
  const data=await api(base()+'/orders/'+encodeURIComponent(activeOrderId)+'/bill-source');
  splitSource=data;
  const existing=await api(base()+'/orders/'+encodeURIComponent(activeOrderId)+'/bills');
  splitBills=existing.bills||[];
  renderSplitAssignment();renderSplitBills();
 }
 function renderSplitAssignment(){
  const root=$('splitAssignment');root.replaceChildren();
  if(!splitSource){root.textContent='Select an open order, then load item assignment.';$('createSplit').disabled=true;return;}
  if(splitBills.length){root.textContent='This order already has split bills. Use the bill payment section below.';$('createSplit').disabled=true;return;}
  const count=splitGuestCount();const names=[];
  for(let i=0;i<count;i++){const wrap=node('div');wrap.className='tenant-card';const label=node('label','Guest '+(i+1)+' bill label');const input=node('input');input.id='splitLabel'+i;input.maxLength=80;input.value='Guest '+(i+1);label.htmlFor=input.id;wrap.append(label,input);root.append(wrap);names.push(input);}
  const table=node('div');table.className='tenant-card';
  const heading=node('p','Assign quantity of each order item to each guest. The total across guests must equal the original quantity.');
  table.append(heading);
  for(const item of splitSource.items){
   const row=node('div');row.className='pos-cart-line';
   const title=node('strong',item.name_snapshot+' · Qty '+item.quantity+' · '+money(item.unit_price_ks));
   row.append(title);
   const inputs=node('div');inputs.className='pos-form-grid';
   for(let i=0;i<count;i++){
    const box=node('div'),lab=node('label','Guest '+(i+1)+' qty');const input=node('input');input.type='number';input.min='0';input.max=String(item.quantity);input.step='1';input.value=i===0?String(item.quantity):'0';input.dataset.itemId=item.id;input.dataset.guest=String(i);input.className='split-allocation';lab.append(input);box.append(lab);inputs.append(box);
   }
   row.append(inputs);table.append(row);
  }
  root.append(table);$('createSplit').disabled=false;
 }
 function renderSplitBills(){
  const root=$('splitBillList'),select=$('billPaySelect');root.replaceChildren();select.replaceChildren(new Option('Choose bill',''));
  if(!splitBills.length){root.textContent='No split bills created for this order.';$('addBillPayment').disabled=true;return;}
  for(const bill of splitBills){
   select.add(new Option(bill.label+' · Due '+money(Number(bill.total_ks)-bill.payments.filter(p=>p.status==='confirmed').reduce((s,p)=>s+Number(p.amount_ks),0)),bill.id));
   const card=node('article');card.className='tenant-card';
   const title=node('strong',bill.label+' · '+bill.status.toUpperCase());card.append(title);
   card.append(node('p','Subtotal '+money(bill.subtotal_ks)+' · Discount '+money(bill.discount_ks)+' · Total '+money(bill.total_ks)));
   for(const item of bill.items||[])card.append(node('p',item.name_snapshot+' × '+item.quantity+' = '+money(item.total_ks)));
   for(const p of bill.payments||[]){
    const line=node('p',p.method.toUpperCase()+' '+money(p.amount_ks)+' · '+p.status+(p.reference?' · '+p.reference:''));
    card.append(line);
    if(p.status==='pending'&&isManager()){
     const confirm=node('button','Confirm');confirm.type='button';confirm.addEventListener('click',async()=>{
      confirm.disabled=true;try{await api(base()+'/bill-payments/'+p.id+'/confirm',{method:'POST',body:'{}'});await loadSplitSource();await loadSnapshot(activeOrderId);}catch(e){$('billPaymentMessage').textContent=e.message;confirm.disabled=false;}
     });card.append(confirm);
    }
   }
   root.append(card);
  }
  $('addBillPayment').disabled=false;
  if(select.value&&!splitBills.some(b=>b.id===select.value))select.value='';
  updateBillPayForm();
 }
 function updateBillPayForm(){
  const method=$('billPaymentMethod').value;
  $('billReceived').disabled=method!=='cash';$('billPaymentReference').disabled=method==='cash';
  if(method!=='cash')$('billReceived').value=$('billPaymentAmount').value||0;
  else if(Number($('billReceived').value)<Number($('billPaymentAmount').value))$('billReceived').value=$('billPaymentAmount').value||0;
 }
 async function createSplitBills(){
  if(!activeOrderId||!splitSource)throw new Error('Load an open order first.');
  const count=splitGuestCount(),bills=Array.from({length:count},(_,i)=>({label:$('splitLabel'+i)?.value.trim()||'Guest '+(i+1),allocations:[]}));
  for(const item of splitSource.items){
   const inputs=[...document.querySelectorAll('.split-allocation')].filter(x=>x.dataset.itemId===item.id);
   let sum=0;
   for(const input of inputs){const q=Number(input.value);if(!Number.isSafeInteger(q)||q<0)throw new Error('Enter whole, non-negative item quantities.');sum+=q;if(q)bills[Number(input.dataset.guest)].allocations.push({order_item_id:item.id,quantity:q});}
   if(sum!==Number(item.quantity))throw new Error(item.name_snapshot+': assigned quantity must equal '+item.quantity+'.');
  }
  if(bills.some(b=>!b.label||!b.allocations.length))throw new Error('Each guest bill needs a label and at least one item.');
  const result=await api(base()+'/orders/'+encodeURIComponent(activeOrderId)+'/bills',{method:'POST',body:JSON.stringify({bills})});
  splitBills=result.bills.map(b=>({...b,items:[],payments:[]}));
  await loadSplitSource();
  $('billPaymentMessage').textContent='Created '+splitBills.length+' guest bills. Review each bill and collect payment separately.';
 }
 async function addBillPayment(){
  const billId=$('billPaySelect').value,method=$('billPaymentMethod').value,amount=Number($('billPaymentAmount').value),received=method==='cash'?Number($('billReceived').value):amount,reference=$('billPaymentReference').value.trim();
  if(!billId||!Number.isSafeInteger(amount)||amount<1||!Number.isSafeInteger(received)||received<amount)throw new Error('Choose a bill and enter a valid payment amount / cash received.');
  if(method!=='cash'&&!reference)throw new Error('Enter the digital payment reference.');
  const key=crypto.randomUUID();
  const result=await api(base()+'/bills/'+encodeURIComponent(billId)+'/payments',{method:'POST',body:JSON.stringify({idempotency_key:key,method,amount_ks:amount,received_ks:received,reference})});
  $('billPaymentMessage').textContent=result.payment.status==='confirmed'?'Bill payment confirmed.':'Bill payment is pending manager confirmation.';
  await loadSplitSource();await loadSnapshot(activeOrderId);
 }
 async function loadPaidOrders(){if(!isManager()){$('refundOrder').replaceChildren();$('refundOrder').add(new Option('Manager/admin only',''));return;}const orders=await api(base()+'/orders/paid');const paid=orders.filter(o=>['paid','refunded'].includes(o.status));const sel=$('refundOrder');sel.replaceChildren(new Option('Choose paid order',''));for(const o of paid)sel.add(new Option('#'+o.order_number+' · '+money(o.total_ks)+' · '+o.status,o.id));}
 async function loadRefundOrder(){const id=$('refundOrder').value;$('refundPayment').replaceChildren(new Option('Choose payment',''));$('refundList').textContent='Select a paid order to view refunds.';$('requestRefund').disabled=true;if(!id)return;const s=await api(base()+'/orders/'+id+'/payments');for(const p of s.payments.filter(x=>x.status==='confirmed'))$('refundPayment').add(new Option(p.method.toUpperCase()+' · '+money(p.amount_ks),p.id));$('requestRefund').disabled=!s.payments.some(x=>x.status==='confirmed');$('refundList').replaceChildren();for(const f of s.refunds){const row=document.createElement('article');row.className='tenant-card';row.textContent=money(f.amount_ks)+' · '+f.status+' · '+f.reason;if(f.status==='pending'){const b=document.createElement('button');b.textContent='Confirm refund';b.addEventListener('click',async()=>{b.disabled=true;try{await api(base()+'/refunds/'+f.id+'/confirm',{method:'POST',body:'{}'});await loadCashShift();await loadRefundOrder();}catch(e){$('receipt').textContent=e.message;b.disabled=false;}});row.append(b);} $('refundList').append(row);}if(!s.refunds.length)$('refundList').textContent='No refunds for this order.';}
 async function loadShiftApprovals(){
  const root=$('shiftApprovals');root.replaceChildren();
  if(!isManager()){root.textContent='';return;}
  const rows=await api(base()+'/cash-drawer/approvals/pending');
  if(!rows.length){root.textContent='No shift variances awaiting approval.';return;}
  for(const shift of rows){
   const card=node('article');card.className='tenant-card';
   card.append(node('strong','Variance approval · '+shift.cashier_name));
   card.append(node('p','Expected '+money(shift.expected_cash_ks)+' · Counted '+money(shift.counted_cash_ks)+' · Variance '+money(shift.variance_ks)));
   card.append(node('p','Closed '+new Date(shift.closed_at).toLocaleString()+' · '+(shift.close_note||'No close note')));
   const approve=node('button','Approve variance');approve.type='button';
   approve.addEventListener('click',async()=>{approve.disabled=true;try{await api(base()+'/cash-drawer/shifts/'+shift.id+'/approve',{method:'POST',body:JSON.stringify({approval_note:'Reviewed by manager'})});await loadShiftApprovals();}catch(e){$('shiftStatus').textContent=e.message;approve.disabled=false;}});
   card.append(approve);root.append(card);
  }
 }
 function reportCell(doc,tag,value){const e=doc.createElement(tag);e.textContent=String(value??'—');return e;}
 async function printShiftZReport(shiftId){
  const r=await api(base()+'/cash-drawer/shifts/'+encodeURIComponent(shiftId)+'/z-report');
  const w=window.open('','_blank','noopener,noreferrer');if(!w)throw new Error('Allow pop-ups to print the Z-Report.');
  const d=w.document;d.title='DineCloud Z-Report';
  const style=d.createElement('style');style.textContent='body{font:14px Arial,sans-serif;color:#111;margin:24px}h1,h2{margin:0 0 10px}p{margin:5px 0}.meta{margin:16px 0}.totals{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:16px 0}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #bbb;padding:7px;text-align:left}th{background:#eee}.amount{text-align:right}@media print{button{display:none}}';
  d.head.append(style);const root=d.createElement('main');d.body.append(root);
  root.append(reportCell(d,'h1','DineCloud · Z-Report'));
  root.append(reportCell(d,'p','Shift: '+r.id));
  root.append(reportCell(d,'p','Cashier: '+(r.cashier_name||r.cashier_id)));
  root.append(reportCell(d,'p','Opened: '+new Date(r.opened_at).toLocaleString()+' · Closed: '+new Date(r.closed_at).toLocaleString()));
  root.append(reportCell(d,'p','Opened by: '+(r.opened_by_name||'—')+' · Closed by: '+(r.closed_by_name||'—')));
  const totals=d.createElement('section');totals.className='totals';
  const rows=[
   ['Opening cash',r.opening_cash_ks],['Cash sales',r.cash_sales_ks],['Cash refunds',r.cash_refunds_ks],
   ['Cash in',r.cash_in_ks],['Cash out',r.cash_out_ks],['Expected cash',r.expected_cash_ks],
   ['Counted cash',r.counted_cash_ks],['Variance',r.variance_ks]
  ];
  for(const [label,value] of rows){const p=d.createElement('p');p.textContent=label+': '+money(value);totals.append(p);}
  root.append(totals);
  root.append(reportCell(d,'p','Approval: '+r.approval_status+(r.approver_name?' · Approved by '+r.approver_name:'')));
  if(r.approval_note)root.append(reportCell(d,'p','Approval note: '+r.approval_note));
  if(r.close_note)root.append(reportCell(d,'p','Close note: '+r.close_note));
  root.append(reportCell(d,'h2','Cash movements'));
  const table=d.createElement('table'),head=d.createElement('tr');
  for(const label of ['Time','Type','Amount','Reason','Recorded by'])head.append(reportCell(d,'th',label));
  table.append(head);
  for(const m of r.movements||[]){const tr=d.createElement('tr');for(const value of [new Date(m.created_at).toLocaleString(),m.movement_type==='cash_in'?'Cash in':'Cash out',money(m.amount_ks),m.reason,m.created_by_name])tr.append(reportCell(d,'td',value));table.append(tr);}
  if(!(r.movements||[]).length){const tr=d.createElement('tr'),td=reportCell(d,'td','No cash movements recorded.');td.colSpan=5;tr.append(td);table.append(tr);}
  root.append(table);root.append(reportCell(d,'p','Generated: '+new Date().toLocaleString()));
  w.focus();w.print();
 }
 async function loadShiftHistory(){
  const root=$('shiftHistory');root.replaceChildren();root.textContent='Loading closed shifts…';
  const params=new URLSearchParams();if($('shiftHistoryFrom').value)params.set('from',$('shiftHistoryFrom').value);if($('shiftHistoryTo').value)params.set('to',$('shiftHistoryTo').value);params.set('limit','100');
  try{
   const result=await api(base()+'/cash-drawer/shifts?'+params.toString());root.replaceChildren();
   if(!result.shifts.length){root.textContent='No closed shifts found for this period.';return;}
   for(const shift of result.shifts){
    const card=node('article');card.className='tenant-card';
    card.append(node('strong',(shift.cashier_name||'Cashier')+' · '+new Date(shift.closed_at).toLocaleString()));
    card.append(node('p','Opening '+money(shift.opening_cash_ks)+' · Expected '+money(shift.expected_cash_ks)+' · Counted '+money(shift.counted_cash_ks)));
    card.append(node('p','Variance '+money(shift.variance_ks)+' · Approval '+shift.approval_status+(shift.approver_name?' · '+shift.approver_name:'')));
    if(shift.close_note)card.append(node('p',shift.close_note));
    const b=node('button','Print Z-Report');b.type='button';b.className='secondary';
    b.addEventListener('click',async()=>{b.disabled=true;try{await printShiftZReport(shift.id);}catch(e){$('shiftStatus').textContent=e.message;}finally{b.disabled=false;}});
    card.append(b);root.append(card);
   }
  }catch(e){root.replaceChildren();root.textContent=e.message;}
 }
 async function loadCashShift(){
  const data=await api(base()+'/cash-drawer/current');activeShift=data.shift;if(isManager())await loadShiftApprovals();
  const status=$('shiftStatus'),summary=$('shiftSummary');
  if(!activeShift){status.textContent='No open shift. Open a shift before accepting cash payments.';summary.textContent='Cash drawer is closed.';$('openShift').disabled=false;$('recordDrawerMovement').disabled=true;$('closeShift').disabled=true;return;}
  status.textContent='Shift OPEN · '+activeShift.id;
  summary.textContent='Opening '+money(activeShift.opening_cash_ks)+' · Cash sales '+money(activeShift.cash_sales_ks)+' · Cash refunds '+money(activeShift.cash_refunds_ks)+' · Cash in '+money(activeShift.cash_in_ks)+' · Cash out '+money(activeShift.cash_out_ks)+' · Expected drawer '+money(activeShift.calculated_expected_cash_ks);
  $('openShift').disabled=true;$('recordDrawerMovement').disabled=false;$('closeShift').disabled=false;
  $('shiftCountedCash').value=String(activeShift.calculated_expected_cash_ks);
 }
 async function openCashShift(){
  const opening=Number($('shiftOpeningCash').value);if(!Number.isSafeInteger(opening)||opening<0)throw new Error('Enter a valid opening cash amount.');
  await api(base()+'/cash-drawer/shifts/open',{method:'POST',body:JSON.stringify({opening_cash_ks:opening})});
  await loadCashShift();
 }
 async function recordDrawerMovement(){
  const amount=Number($('drawerMovementAmount').value),reason=$('drawerMovementReason').value.trim();
  if(!Number.isSafeInteger(amount)||amount<1||reason.length<2)throw new Error('Enter a valid amount and reason.');
  await api(base()+'/cash-drawer/movements',{method:'POST',body:JSON.stringify({idempotency_key:crypto.randomUUID(),movement_type:$('drawerMovementType').value,amount_ks:amount,reason})});
  $('drawerMovementReason').value='';await loadCashShift();
 }
 async function closeCashShift(){
  if(!activeShift)throw new Error('No open shift.');
  const counted=Number($('shiftCountedCash').value);if(!Number.isSafeInteger(counted)||counted<0)throw new Error('Enter the counted cash amount.');
  const result=await api(base()+'/cash-drawer/shifts/'+activeShift.id+'/close',{method:'POST',body:JSON.stringify({counted_cash_ks:counted,close_note:$('shiftCloseNote').value.trim()})});
  $('shiftStatus').textContent='Shift CLOSED · Variance '+money(result.variance_ks);
  activeShift=null;await loadCashShift();
  $('shiftSummary').textContent='Closed shift · Expected '+money(result.expected_cash_ks)+' · Counted '+money(result.counted_cash_ks)+' · Variance '+money(result.variance_ks);
 }
 async function load(){tenantId=$('tenant').value;const m=memberships.find(x=>x.tenant_id===tenantId);if(!m)throw new Error('Tenant membership missing.');role=m.role;if(!['restaurant_admin','manager','cashier'].includes(role))throw new Error('Your role cannot use POS.');await loadCashShift();await loadShiftHistory();[menu,tables]=await Promise.all([api(base()+'/menu'),api(base()+'/tables')]);menu=menu.filter(x=>x.is_active);$('menu').replaceChildren();if(!menu.length)$('menu').textContent='No active menu items. Add menu items in Restaurant Workspace.';for(const item of menu){const b=document.createElement('button');b.type='button';b.className='pos-menu-item';const n=document.createElement('strong');n.textContent=item.name;const p=document.createElement('span');p.textContent=money(item.price_ks);b.append(n,p);b.addEventListener('click',()=>{if(activeOrderId)return;$('receipt').textContent='Finish or clear the current order before adding another.';const next=(cart.get(item.id)||0)+1;if(next<=100)cart.set(item.id,next);drawCart();});$('menu').append(b);}const t=$('table');t.replaceChildren();for(const x of tables.filter(x=>x.is_active))t.add(new Option(x.label,x.id));if(!t.options.length)t.add(new Option('No active tables',''));$('tableHint').textContent=t.options.length?'':'Add a dining table or choose Takeaway.';$('tableWrap').classList.toggle('hidden',$('orderType').value==='takeaway');cart.clear();activeOrderId='';pendingOrderKey=null;pendingPaymentKey=null;drawCart();$('paid').textContent='0 MMK';$('pending').textContent='0 MMK';$('due').textContent='0 MMK';$('paymentList').textContent='No active order.';$('checkout').disabled=true;$('refundOrder').disabled=!isManager();$('requestRefund').classList.toggle('hidden',!isManager());await loadOpenOrders();await loadPaidOrders();$('sendKitchen').disabled=!activeOrderId;$('loadSplit').disabled=true;splitSource=null;splitBills=[];renderSplitBills();$('splitAssignment').textContent='Select an open order to prepare guest bills.';$('createSplit').disabled=true;$('status').textContent='Menu, tables and open orders loaded.';}
 $('refreshShiftHistory').addEventListener('click',()=>loadShiftHistory());
 $('openShift').addEventListener('click',async()=>{const b=$('openShift');b.disabled=true;try{await openCashShift();}catch(e){$('shiftStatus').textContent=e.message;b.disabled=false;}});
 $('recordDrawerMovement').addEventListener('click',async()=>{const b=$('recordDrawerMovement');b.disabled=true;try{await recordDrawerMovement();}catch(e){$('shiftStatus').textContent=e.message;b.disabled=false;}});
 $('closeShift').addEventListener('click',async()=>{const b=$('closeShift');b.disabled=true;try{await closeCashShift();}catch(e){$('shiftStatus').textContent=e.message;b.disabled=false;}});
 $('orderType').addEventListener('change',()=>{$('tableWrap').classList.toggle('hidden',$('orderType').value==='takeaway');});$('discount').addEventListener('input',totals);$('paymentMethod').addEventListener('change',updatePayForm);$('paymentAmount').addEventListener('input',updatePayForm);
 $('clear').addEventListener('click',()=>{if(activeOrderId){$('receipt').textContent='An existing order is selected. Clear the selection to start a new order.';return;}cart.clear();pendingOrderKey=null;$('discount').value='0';$('paymentAmount').value='0';$('received').value='0';drawCart();$('receipt').textContent='New order cleared.';});
 $('checkout').addEventListener('click',async()=>{const calc=totals(),method=$('paymentMethod').value,amount=Number($('paymentAmount').value),received=method==='cash'?Number($('received').value):amount;if(!activeOrderId&&(!cart.size||!calc.valid)){ $('receipt').textContent='Add menu items and check the discount.';return;}if(!Number.isSafeInteger(amount)||amount<1||!Number.isSafeInteger(received)||received<amount){$('receipt').textContent='Enter a valid payment amount and sufficient cash received.';return;}if(method!=='cash'&&!$('paymentReference').value.trim()){$('receipt').textContent='Enter the KPay/Wave/card/bank reference.';return;}if(!activeOrderId&&$('orderType').value==='dine_in'&&!$('table').value){$('receipt').textContent='Choose an active dining table or Takeaway.';return;}const b=$('checkout');b.disabled=true;$('receipt').textContent='Saving order and payment…';try{if(!activeOrderId){pendingOrderKey=pendingOrderKey||crypto.randomUUID();const o=await api(base()+'/orders/open',{method:'POST',body:JSON.stringify({idempotency_key:pendingOrderKey,order_type:$('orderType').value,dining_table_id:$('orderType').value==='dine_in'?$('table').value:null,discount_ks:calc.discount,items:[...cart].map(([menu_item_id,quantity])=>({menu_item_id,quantity}))})});activeOrderId=o.id;await loadOpenOrders();$('openOrderSelect').value=activeOrderId;$('sendKitchen').disabled=true;const kitchen=await api(base()+'/orders/'+activeOrderId+'/send-kitchen',{method:'POST',body:JSON.stringify({})});$('receipt').textContent='Order #'+o.order_number+' sent to kitchen ('+kitchen.added_items+' item(s)). ';}pendingPaymentKey=pendingPaymentKey||crypto.randomUUID();const p=await api(base()+'/orders/'+activeOrderId+'/payments',{method:'POST',body:JSON.stringify({idempotency_key:pendingPaymentKey,method,amount_ks:amount,received_ks:received,reference:$('paymentReference').value.trim()})});if(method==='cash')await loadCashShift();pendingPaymentKey=null;$('receipt').textContent=(p.payment.status==='confirmed'?'Payment confirmed.':'Payment pending manager confirmation.')+' Order #'+(p.order?.order_number||'')+'.';const completedOrderId=p.order?.id||activeOrderId;if(p.order?.due_ks===0){cart.clear();$('discount').value='0';activeOrderId='';pendingOrderKey=null;$('openOrderSelect').value='';await loadOpenOrders();await loadPaidOrders();$('receipt').textContent+=' Order fully paid.';}else if(activeOrderId){$('openOrderSelect').value=activeOrderId;}if(completedOrderId)await loadSnapshot(completedOrderId);}catch(e){$('receipt').textContent=e.message+' Retry without changing the current order/payment details.';if(activeOrderId)await loadSnapshot(activeOrderId).catch(()=>{});}finally{if(!activeOrderId)drawCart();else $('checkout').disabled=false;updatePayForm();}});
 $('openOrderSelect').addEventListener('change',async()=>{const id=$('openOrderSelect').value;activeOrderId=id||'';pendingOrderKey=null;pendingPaymentKey=null;cart.clear();splitSource=null;splitBills=[];$('splitAssignment').textContent='Load item assignment for this order.';$('splitBillList').textContent='No split bills loaded.';$('billPaySelect').replaceChildren(new Option('Choose bill',''));$('loadSplit').disabled=!id;$('createSplit').disabled=true;$('addBillPayment').disabled=true;if(id){const o=openOrders.find(x=>x.id===id);$('receipt').textContent='Selected existing order #'+o.order_number+'. Menu changes are locked once an order is selected; payment can continue.';$('discount').value=String(o.discount_ks||0);$('sendKitchen').disabled=false;await loadSnapshot(id);}else{$('paymentList').textContent='No active order.';$('paid').textContent='0 MMK';$('pending').textContent='0 MMK';$('due').textContent='0 MMK';$('sendKitchen').disabled=true;drawCart();}});
 $('sendKitchen').addEventListener('click',async()=>{if(!activeOrderId)return;const b=$('sendKitchen');b.disabled=true;try{const r=await api(base()+'/orders/'+activeOrderId+'/send-kitchen',{method:'POST',body:JSON.stringify({})});$('receipt').textContent='Kitchen ticket #'+r.ticket_number+' · '+r.added_items+' new item(s).';}catch(e){$('receipt').textContent=e.message;}finally{b.disabled=false;}});
 $('loadSplit').addEventListener('click',async()=>{const b=$('loadSplit');b.disabled=true;try{await loadSplitSource();}catch(e){$('billPaymentMessage').textContent=e.message;}finally{b.disabled=!activeOrderId;}});
 $('splitGuestCount').addEventListener('change',()=>{if(splitSource&&!splitBills.length)renderSplitAssignment();});
 $('createSplit').addEventListener('click',async()=>{const b=$('createSplit');b.disabled=true;try{await createSplitBills();}catch(e){$('billPaymentMessage').textContent=e.message;}finally{b.disabled=!!splitBills.length||!splitSource;}});
 $('billPaymentMethod').addEventListener('change',updateBillPayForm);$('billPaymentAmount').addEventListener('input',updateBillPayForm);
 $('billPaySelect').addEventListener('change',()=>{const b=splitBills.find(x=>x.id===$('billPaySelect').value);if(b){const paid=(b.payments||[]).filter(p=>p.status==='confirmed').reduce((s,p)=>s+Number(p.amount_ks),0);const pending=(b.payments||[]).filter(p=>p.status==='pending').reduce((s,p)=>s+Number(p.amount_ks),0);$('billPaymentAmount').value=Math.max(0,Number(b.total_ks)-paid-pending);}else $('billPaymentAmount').value='0';updateBillPayForm();});
 $('addBillPayment').addEventListener('click',async()=>{const b=$('addBillPayment');b.disabled=true;try{await addBillPayment();}catch(e){$('billPaymentMessage').textContent=e.message;}finally{b.disabled=!splitBills.length;}});
 $('refundOrder').addEventListener('change',()=>loadRefundOrder().catch(e=>$('receipt').textContent=e.message));$('requestRefund').addEventListener('click',async()=>{const paymentId=$('refundPayment').value,amount=Number($('refundAmount').value),reason=$('refundReason').value.trim();if(!paymentId||!Number.isSafeInteger(amount)||amount<1||reason.length<3){$('receipt').textContent='Choose a payment, enter a valid amount and a reason.';return;}const b=$('requestRefund');b.disabled=true;try{pendingRefundKey=pendingRefundKey||crypto.randomUUID();const r=await api(base()+'/payments/'+paymentId+'/refunds',{method:'POST',body:JSON.stringify({idempotency_key:pendingRefundKey,amount_ks:amount,reason,reference:''})});pendingRefundKey=null;$('receipt').textContent='Refund '+r.refund.status+'. Confirm it only after the money is returned.';await loadRefundOrder();}catch(e){$('receipt').textContent=e.message;}finally{b.disabled=false;}});
 $('logout').addEventListener('click',signOut);if(!token){signOut();return;}api('/v1/me').then(async r=>{if(!r.user||r.user.platform_admin)throw new Error('Restaurant account required.');memberships=(r.memberships||[]).filter(x=>x.active!==false);if(!memberships.length)throw new Error('No active restaurant membership.');$('identity').textContent='Signed in as '+(r.user.full_name||r.user.email);for(const m of memberships)$('tenant').add(new Option(m.role+' · '+m.tenant_id.slice(0,8),m.tenant_id));await load();}).catch(e=>{$('status').textContent=e.message;if(/invalid token|unavailable|Authentication/i.test(e.message))signOut();});$('tenant').addEventListener('change',()=>load().catch(e=>$('status').textContent=e.message));
})();