// Reports screen: theme switch and the two counters the report request does not return.
(function(){
  const screen=document.getElementById('reportsScreen');
  const button=document.getElementById('reportThemeBtn');
  if(!screen||!button)return;
  const KEY='bazaar_reports_dark';
  const apply=dark=>{document.body.classList.toggle('appDark',dark);button.setAttribute('aria-pressed',String(dark));try{document.querySelector('meta[name=theme-color]')?.setAttribute('content',dark?'#0e1626':'#082b52')}catch{}};
  let dark=false;
  try{dark=localStorage.getItem(KEY)==='1'}catch{}
  apply(dark);
  button.addEventListener('click',()=>{dark=!dark;apply(dark);try{localStorage.setItem(KEY,dark?'1':'0')}catch{}});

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
    const curve=document.getElementById(ids[0]);
    if(keys.length<2){
      curve.innerHTML='<p class="rpEmpty">'+(keys.length?'يلزم يومان أو ساعتان على الأقل لرسم المنحنى.':'لا توجد مبيعات ضمن الفترة.')+'</p>';
    }else{
      const rows=keys.map(k=>bucket.get(k));
      const max=Math.max(1,...rows.map(r=>Math.max(r.sales,r.profit)));
      const min=Math.min(0,...rows.map(r=>r.profit));
      const y=v=>150-((v-min)/(max-min||1))*120;
      const x=i=>30+i*(570/(rows.length-1));
      const ps=rows.map((r,i)=>({x:x(i),y:y(r.sales)})),pp=rows.map((r,i)=>({x:x(i),y:y(r.profit)}));
      const label=k=>byHour?k+':00':k.slice(5).replace('-','/');
      const step=Math.ceil(keys.length/5);
      curve.innerHTML='<svg viewBox="0 0 630 185" class="rpSvg" role="img" aria-label="منحنى المبيعات والأرباح"><defs><linearGradient id="rpFill_'+ids[0]+'" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2f7fe0" stop-opacity=".28"/><stop offset="1" stop-color="#2f7fe0" stop-opacity="0"/></linearGradient></defs>'
        +[0,1,2,3].map(n=>'<line x1="30" x2="600" y1="'+(30+n*40)+'" y2="'+(30+n*40)+'" class="rpGrid"/>').join('')
        +'<path d="'+smooth(ps)+' L'+ps[ps.length-1].x+' 150 L30 150Z" fill="url(#rpFill_'+ids[0]+')"/>'
        +'<path d="'+smooth(ps)+'" class="rpLine" stroke="#2f7fe0"/><path d="'+smooth(pp)+'" class="rpLine" stroke="#10b981"/>'
        +ps.map((p,i)=>'<circle cx="'+p.x+'" cy="'+p.y+'" r="3.5" fill="#2f7fe0"><title>'+label(keys[i])+': '+number(rows[i].sales)+' دج</title></circle>').join('')
        +pp.map((p,i)=>'<circle cx="'+p.x+'" cy="'+p.y+'" r="3.5" fill="#10b981"><title>'+label(keys[i])+': ربح '+number(rows[i].profit)+' دج</title></circle>').join('')
        +keys.map((k,i)=>i%step===0||i===keys.length-1?'<text x="'+x(i)+'" y="174" text-anchor="middle" class="rpAxis">'+label(k)+'</text>':'').join('')
        +'</svg><div class="rpLegend"><span><i style="background:#2f7fe0"></i>المبيعات</span><span><i style="background:#10b981"></i>الأرباح</span></div>';
    }
    const counts=new Map();
    for(const sale of sales)for(const i of (sale.items||[])){const id=String(i.product_id||i.productId||i.name);counts.set(id,(counts.get(id)||0)+Number(i.quantity||0))}
    const top=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([id,q])=>({name:products.find(p=>String(p.id)===id)?.name||id,q}));
    const topMax=Math.max(1,...top.map(t=>t.q));
    document.getElementById(ids[1]).innerHTML=top.length?top.map(t=>'<div class="rpBar"><span>'+esc(t.name)+'</span><div><i style="width:'+Math.max(4,t.q/topMax*100)+'%"></i></div><b>'+number(t.q)+'</b></div>').join(''):'<p class="rpEmpty">لا توجد مبيعات.</p>';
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
