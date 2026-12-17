// Reports screen: counters the report request does not return.
(function(){
  const screen=document.getElementById('reportsScreen');
  if(!screen)return;

  const put=(id,text)=>{const el=document.getElementById(id);if(el&&el.textContent!==text)el.textContent=text};
  const number=v=>Number(v||0).toLocaleString('en-US',{maximumFractionDigits:2});
  let refresh=function(){
    if(screen.hidden)return;
    let from=null,to=null;
    if(reportPeriod==='custom'){
      if(reportFrom)from=new Date(reportFrom+'T00:00:00');
      if(reportTo)to=new Date(reportTo+'T23:59:59.999');
    }else{
      const range=reportRange(reportPeriod);
      if(range.from)from=new Date(range.from);
      if(range.to)to=new Date(range.to);
    }
    const sales=(state.sales||[]).filter(sale=>{
      if(sale.status==='cancelled')return false;
      const at=new Date(sale.created_at||sale.createdAt||0);
      return (!from||at>=from)&&(!to||at<to);
    });
    const total=sales.reduce((sum,sale)=>sum+Number(sale.total||0),0);
    put('reportInvoices',number(sales.length));
    put('reportBasket',sales.length?'متوسط السلة '+number(Math.round(total/sales.length))+' دج':'');
    const net=Number(document.getElementById('reportNetSales').textContent);
    const profit=Number(document.getElementById('reportNetProfit').textContent);
    put('reportMargin',net>0?'هامش الربح '+Math.round(profit/net*100)+'%':'');
    const low=(state.products||[]).filter(p=>p.active!==false&&Number(p.current_stock||0)<=Number(p.minimum_stock||0)).length;
    put('reportLowStock',number(low));
    const alert=document.getElementById('reportStockAlert');
    // Hidden too when the inventory screen is switched off in the settings.
    alert.hidden=!low||!mobileModuleEnabledForScreen('inventoryScreen');
    const detail=alert.querySelector('small'),text=number(low)+' أصناف وصلت للحد الأدنى';
    if(detail.textContent!==text)detail.textContent=text;
  };
  screen.querySelector('[data-report-jump]').addEventListener('click',event=>{
    document.getElementById(event.currentTarget.dataset.reportJump).closest('.card').scrollIntoView({behavior:'smooth'});
  });
  const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const when=x=>new Date(x.created_at||x.createdAt||x.expense_date||x.date||0);
  let drawn='';
  function smooth(pts){
    if(pts.length<2)return '';
    let d='M'+pts[0].x.toFixed(1)+' '+pts[0].y.toFixed(1);
    for(let i=0;i<pts.length-1;i++){
      const a=pts[i],b=pts[i+1],mx=(a.x+b.x)/2;
      d+=' C'+mx.toFixed(1)+' '+a.y.toFixed(1)+' '+mx.toFixed(1)+' '+b.y.toFixed(1)+' '+b.x.toFixed(1)+' '+b.y.toFixed(1);
    }
    return d;
  }
  function charts(sales,expenses,products,ids,byHour){
    const cost=sale=>(sale.items||[]).reduce((n,i)=>{const p=products.find(x=>String(x.id)===String(i.product_id||i.productId));return n+Number(p?.purchase_price||0)*Number(i.quantity||0)},0);
    const bucket=new Map();
    for(const sale of sales){
      const d=when(sale);
      const key=byHour?String(d.getHours()):d.toISOString().slice(0,10);
      const row=bucket.get(key)||{sales:0,profit:0};
      row.sales+=Number(sale.total||0);row.profit+=Number(sale.total||0)-cost(sale);
      bucket.set(key,row);
    }
    let keys=[...bucket.keys()].sort((a,b)=>byHour?a-b:a.localeCompare(b));
    if(!byHour)keys=keys.slice(-14);
    const rows=keys.map(k=>({label:byHour?k+':00':k.slice(5).replace('-','/'),value:bucket.get(k).sales}));
    const salesColors=['#2f7fe0','#10b981','#d49a1f','#e05248','#7a63d1','#159b9b','#c56b9b'];
    const donut=(items,label)=>{const valid=items.filter(x=>x.value>0),sum=valid.reduce((n,x)=>n+x.value,0);if(!sum)return '<p class="rpEmpty">لا توجد بيانات ضمن الفترة.</p>';let offset=0;const R=42,C=2*Math.PI*R;return '<div class="rpDonutBox"><svg viewBox="0 0 120 120" class="rpDonutSvg" role="img" aria-label="'+esc(label)+'"><circle cx="60" cy="60" r="'+R+'" class="rpRing"/>'+valid.map((x,i)=>{const len=x.value/sum*C,html='<circle cx="60" cy="60" r="'+R+'" fill="none" stroke="'+salesColors[i%salesColors.length]+'" stroke-width="16" stroke-dasharray="'+len.toFixed(1)+' '+(C-len).toFixed(1)+'" stroke-dashoffset="'+(-offset).toFixed(1)+'" transform="rotate(-90 60 60)"><title>'+esc(x.label)+': '+number(x.value)+'</title></circle>';offset+=len;return html}).join('')+'<text x="60" y="64" text-anchor="middle" class="rpDonutText">'+number(sum)+'</text></svg><ul>'+valid.map((x,i)=>'<li><i style="background:'+salesColors[i%salesColors.length]+'"></i><span>'+esc(x.label)+'</span><b>'+Math.round(x.value/sum*100)+'%</b></li>').join('')+'</ul></div>'};
    document.getElementById(ids[0]).innerHTML=donut(rows,'نسب المبيعات خلال الفترة');
    const counts=new Map();
    for(const sale of sales)for(const i of (sale.items||[])){const id=String(i.product_id||i.productId||i.name);counts.set(id,(counts.get(id)||0)+Number(i.quantity||0))}
    const top=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([id,q])=>({label:products.find(p=>String(p.id)===id)?.name||id,value:q}));
    document.getElementById(ids[1]).innerHTML=donut(top,'نسب المنتجات الأكثر مبيعاً');
    const cat=new Map();
    for(const e of expenses)cat.set(e.category||'عام',(cat.get(e.category||'عام')||0)+Number(e.amount||0));
    const parts=[...cat].sort((a,b)=>b[1]-a[1]).slice(0,5),sum=parts.reduce((n,p)=>n+p[1],0);
    const colors=['#e05248','#2f7fe0','#d49a1f','#10b981','#7a63d1'];
    let acc=0;const R=42,C=2*Math.PI*R;
    document.getElementById(ids[2]).innerHTML=sum>0?'<div class="rpDonutBox"><svg viewBox="0 0 120 120" class="rpDonutSvg"><circle cx="60" cy="60" r="'+R+'" class="rpRing"/>'
      +parts.map((p,i)=>{const len=p[1]/sum*C,el='<circle cx="60" cy="60" r="'+R+'" fill="none" stroke="'+colors[i]+'" stroke-width="16" stroke-dasharray="'+len.toFixed(1)+' '+(C-len).toFixed(1)+'" stroke-dashoffset="'+(-acc).toFixed(1)+'" transform="rotate(-90 60 60)"/>';acc+=len;return el}).join('')
      +'<text x="60" y="64" text-anchor="middle" class="rpDonutText">'+number(sum)+'</text></svg><ul>'
      +parts.map((p,i)=>'<li><i style="background:'+colors[i]+'"></i><span>'+esc(p[0])+'</span><b>'+Math.round(p[1]/sum*100)+'%</b></li>').join('')+'</ul></div>':'<p class="rpEmpty">لا توجد مصاريف ضمن الفترة.</p>';
  }
  const baseRefresh=refresh;
  refresh=function(){
    baseRefresh();
    if(screen.hidden)return;
    let from=null,to=null;
    if(reportPeriod==='custom'){if(reportFrom)from=new Date(reportFrom+'T00:00:00');if(reportTo)to=new Date(reportTo+'T23:59:59.999')}
    else{const r=reportRange(reportPeriod);if(r.from)from=new Date(r.from);if(r.to)to=new Date(r.to)}
    const inside=x=>{const d=when(x);return (!from||d>=from)&&(!to||d<to)};
    const sales=(state.sales||[]).filter(s=>s.status!=='cancelled'&&inside(s));
    const expenses=(state.expenses||[]).filter(inside);
    const sig=reportPeriod+'|'+reportFrom+'|'+reportTo+'|'+sales.length+'|'+sales.reduce((n,s)=>n+Number(s.total||0),0)+'|'+expenses.length+'|'+expenses.reduce((n,e)=>n+Number(e.amount||0),0)+'|'+(state.products||[]).length;
    if(sig===drawn)return;
    drawn=sig;
    charts(sales,expenses,state.products||[],['rpCurve','rpBars','rpDonut'],reportPeriod==='today');
  };
  const home=document.getElementById('homeScreen');
  let homeDrawn='';
  function homeCharts(){
    if(!home||home.hidden||!document.getElementById('hpCurve'))return;
    const start=new Date();start.setHours(0,0,0,0);start.setDate(start.getDate()-6);
    const inside=x=>when(x)>=start;
    const sales=(state.sales||[]).filter(s=>s.status!=='cancelled'&&inside(s));
    const expenses=(state.expenses||[]).filter(inside);
    const sig=sales.length+'|'+sales.reduce((n,s)=>n+Number(s.total||0),0)+'|'+expenses.length+'|'+expenses.reduce((n,e)=>n+Number(e.amount||0),0)+'|'+(state.products||[]).length;
    if(sig===homeDrawn)return;
    homeDrawn=sig;
    charts(sales,expenses,state.products||[],['hpCurve','hpBars','hpDonut'],false);
  }
  setInterval(()=>{refresh();homeCharts()},500);
})();
