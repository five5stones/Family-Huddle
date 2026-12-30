(()=>{
const labels=window.holidayLabels={family:'Family holiday',leave:'Annual leave',school:'School holiday',closure:'School closure / INSET',other:'Multi-day event'}
const iso=d=>d.toISOString().slice(0,10)
const shift=(d,n)=>iso(new Date(Date.parse(d)+n*86400000))
const dow=d=>(new Date(d).getUTCDay()+6)%7
const dateLabel=(d,opts={day:'numeric',month:'short'})=>new Date(d).toLocaleDateString('en-GB',{...opts,timeZone:'UTC'})
const london=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/London'})
const range=e=>dateLabel(e.date)+(e.date===e.endDate?'':' – '+dateLabel(e.endDate))
window.holidayCountdown=(list,today)=>{
 const choices=list.filter(e=>labels[e.category]&&e.category!=='other'&&e.date>today).sort((a,b)=>a.date.localeCompare(b.date))
 const next=choices.find(e=>e.category==='family')||choices[0]
 if(!next)return ''
 const days=(Date.parse(next.date)-Date.parse(today))/86400000
 return next.title+' · '+(days===1?'tomorrow':days+' days')
}
function el(p,tag,text='',cls=''){
 const x=document.createElement(tag);x.textContent=text;x.className=cls;p.append(x);return x
}
function btn(p,t,fn,c){
 const b=el(p,'button',t,c);b.type='button';b.onclick=fn;return b
}
function select(p,label,options,value,change){
 const s=el(p,'select');s.setAttribute('aria-label',label)
 for(const [key,name] of Object.entries(options))el(s,'option',name).value=key
 s.value=value;s.onchange=()=>change?.(s.value);return s
}
function input(p,label,type,value){
 const l=el(p,'label',label),field=el(l,'input');field.type=type;field.value=value;return field
}
function marked(p,text,checked,color){
 const l=el(p,'label','','check'),c=el(l,'input');c.type='checkbox';c.checked=checked
 if(color)el(l,'i').style.background=color
 el(l,'span',text);return c
}
function calculate(data,year){
 const {members,holidays,off,busy,config}=data
 const profiles=members.filter(m=>m.id!=='family').map(m=>({...m,...(config.people[m.id]||{role:/^(bertie|isaac)$/i.test(m.name)?'pupil':'parent',allowance:null,work:[0,1,2,3,4],exempt:[]}),booked:0}))
 const active=profiles.filter(m=>m.role!=='skip')
 const days=new Map()
 for(let date=year+'-01-01';date<=year+'-12-31';date=shift(date,1)){
  const events=holidays.filter(e=>e.date<=date&&e.endDate>=date)
  const relevant=ids=>ids.includes('family')||active.some(m=>ids.includes(m.id))
  const clash=busy.some(([d,ids])=>date===d&&relevant(ids))||events.some(e=>e.category==='other'&&relevant(e.people))
  let shared=active.length>0
  for(const m of active){
   const includes=ids=>ids.includes(m.id)||ids.includes('family')
   const has=kind=>events.some(e=>e.category===kind&&includes(e.people))
   const work=m.work.includes(dow(date))&&!m.exempt.includes(date)&&!off.some(([d,ids])=>date===d&&includes(ids))
   if(m.role==='parent'&&work&&has('leave'))m.booked++
   if(work&&!has('family')&&!(m.role==='parent'?has('leave'):has('school')||has('closure')))shared=false
  }
  days.set(date,{events,shared,clash})
 }
 return {profiles,days}
}
window.holidayStats=calculate
class HolidayBoard extends HTMLElement{
 constructor(){super();this.attachShadow({mode:'open'});this.year=+london().slice(0,4);this.month=0;this.filter='';this.type='';this.seq=0}
 connectedCallback(){
  if(this.id==='holiday-board'&&location.pathname!=='/holidays')return
  queueMicrotask(()=>{if(this.isConnected)this.reload()})
  this.timer=setInterval(()=>{if(!this.shadowRoot.querySelector('dialog[open]')&&!document.hidden)this.reload(true)},60000)
 }
 disconnectedCallback(){this.seq++;clearInterval(this.timer)}
 sync(y,f){
  if(this.year!==y){this.year=y;this.filter=f;this.reload()}
  else if(this.filter!==f){this.filter=f;if(this.data)this.draw()}
 }
 changeYear(y){
  if(y<2000||y>2099)return
  this.year=y;this.dispatchEvent(new CustomEvent('planyear',{detail:y}));this.reload()
 }
 async request(body){
  if(this.preview){
   const today=london(),key='holiday-demo-'+this.year
   const sample=JSON.parse(localStorage.getItem(key)||'null')||{today,members:[{id:'family',name:'Whole family',color:'#8361c8'},{id:'a',name:'Alex',color:'#2589b6'},{id:'b',name:'Sam',color:'#e77639'}],config:{people:{b:{role:'pupil',work:[0,1,2,3,4],allowance:null,exempt:[]}}},holidays:[{title:'Coast trip',date:this.year+'-08-09',endDate:this.year+'-08-16',category:'family',id:'trip',people:['family']}],off:[],busy:[]}
   if(body){
    if(body.action==='settings')sample.config.people=body.people
    else sample.holidays=sample.holidays.filter(e=>e.id!==body.id).concat({...body,id:body.id||String(Date.now())})
    localStorage.setItem(key,JSON.stringify(sample))
   }
   return sample
  }
  const r=await fetch('/api/holidays'+(body?'':'?year='+this.year),{method:body?'PUT':'GET',cache:'no-store',headers:{'Content-Type':'application/json','X-Wall':'1'},body:body?JSON.stringify({...body,year:this.year}):undefined})
  const data=await r.json()
  if(!r.ok)throw Error(data.error||'Unable to load holiday planner. Check your connection.')
  return data
 }
 async reload(quiet=false){
  const seq=++this.seq
  try{
   const data=await this.request()
   if(seq!==this.seq||!this.isConnected||this.shadowRoot.querySelector('dialog[open]'))return
   if(quiet&&JSON.stringify(data)===JSON.stringify(this.data))return
   this.data=data;this.draw()
  }catch(e){
   if(seq!==this.seq||!this.isConnected||this.shadowRoot.querySelector('dialog[open]'))return
   this.shadowRoot.replaceChildren();el(this.shadowRoot,'p',e.message);btn(this.shadowRoot,'Retry',()=>this.reload())
  }
 }
 matches(e){return (this.type?e.category===this.type:e.category!=='other')&&(!this.filter||e.people.includes(this.filter)||e.people.includes('family'))}
 colour(id){return this.data.members.find(m=>m.id===id)?.color||'#888'}
 draw(){
  const root=this.shadowRoot,{members,today,holidays}=this.data
  const {profiles,days}=calculate(this.data,this.year)
  this.days=days;root.replaceChildren()
  const style=el(root,'link');style.rel='stylesheet';style.href='/holidays.css'
  const bar=el(root,'div','','bar')
  const move=n=>{if(!this.month)return this.changeYear(this.year+n)
   if(this.month+n<1||this.month+n>12){this.month=n>0?1:12;this.changeYear(this.year+n)}else{this.month+=n;this.draw()}}
  btn(bar,'‹',()=>move(-1)).setAttribute('aria-label','Previous')
  el(bar,'h2',(this.month?dateLabel(this.key(this.month),{month:'long'})+' ':'')+this.year)
  btn(bar,'›',()=>move(1)).setAttribute('aria-label','Next')
  btn(bar,this.month?'Year view':'This month',()=>{this.month=this.month?0:+today.slice(5,7);this.draw()})
  const start=this.month?this.key(this.month):this.year+'-01-01'
  const focus=today.startsWith(start.slice(0,this.month?7:4))?today:start
  btn(bar,'+ Add',()=>this.edit(null,focus),'primary')
  btn(bar,'Leave settings',()=>this.settings(profiles))
  const filters=el(root,'div','','bar')
  select(filters,'Holiday category',{'':'All holidays',...labels},this.type,v=>{this.type=v;this.draw()})
  for(const m of [{id:'',name:'Everyone'},...members]){
   const b=btn(filters,'',()=>{this.filter=m.id;this.dispatchEvent(new CustomEvent('planfilter',{detail:m.id}));this.draw()},this.filter===m.id?'selected':'')
   if(m.color)el(b,'i').style.background=m.color
   el(b,'span',m.name)
  }
  const stats=el(root,'div','','stats')
  for(const p of profiles.filter(m=>m.role==='parent')){
   const item=btn(stats,p.name+' · '+p.booked+' booked · '+(p.allowance===null?'Set allowance':(p.allowance-p.booked)+' left of '+p.allowance),()=>this.settings(profiles))
   item.style.borderLeft='6px solid '+p.color
  }
  const next=window.holidayCountdown(holidays,today)
  if(next)el(stats,'b',next)
  const legend=el(root,'div','','legend')
  el(legend,'span','Everyone off','free');el(legend,'span','Off · plans to check','clash')
  el(legend,'small','Based on working days, day-off reminders and holidays. Only annual leave uses allowance.')
  if(this.preview)el(root,'small','Preview · Saved only in this browser')
  const grid=el(root,'div','',this.month?'large':'year')
  for(let m=1;m<=12;m++){
   if(this.month&&this.month!==m)continue
   const key=this.key(m),card=el(grid,this.month?'div':'button','','card')
   if(!this.month){
    card.type='button';card.onclick=()=>{this.month=m;this.draw()}
    el(card,'b',dateLabel(key,{month:'long'}))
   }
   const cells=el(card,'div','','cells')
   for(const letter of 'MTWTFSS')el(cells,'small',letter)
   for(let i=0;i<dow(key);i++)el(cells,'span')
   for(let d=key;d.slice(0,7)===key.slice(0,7);d=shift(d,1)){
    const info=days.get(d),items=info.events.filter(e=>this.matches(e))
    const c=el(cells,this.month?'button':'span',String(+d.slice(-2)),'cell'+(info.shared?info.clash?' clash':' free':'')+(d===today?' now':''))
    c.title=[dateLabel(d),...items.map(e=>e.title)].join(' · ')
    if(this.month){c.onclick=()=>this.day(d,items);c.setAttribute('aria-label',c.title)}
    const marks=el(c,'span','','marks')
    for(const id of new Set(items.flatMap(e=>e.people)))el(marks,'i').style.background=this.colour(id)
   }
  }
  if(this.month){
   const agenda=el(grid,'div','','agenda')
   el(agenda,'h3','This month')
   const end=shift(this.month===12?(this.year+1)+'-01-01':this.key(this.month+1),-1)
   const list=holidays.filter(e=>e.date<=end&&e.endDate>=start&&this.matches(e))
   if(!list.length)el(agenda,'p','No matching entries. Tap a date to add one.')
   for(const e of list)this.row(agenda,e)
  }
 }
 key(m){return this.year+'-'+String(m).padStart(2,'0')+'-01'}
 row(p,e){
  const b=btn(p,'',()=>this.edit(e),'row')
  b.style.borderLeft='6px solid '+this.colour(e.people[0])
  el(b,'b',e.title);el(b,'small',range(e)+' · '+labels[e.category])
 }
 dialog(title){
  this.shadowRoot.querySelector('dialog')?.remove()
  const d=el(this.shadowRoot,'dialog'),head=el(d,'div','','bar')
  el(head,'h3',title);btn(head,'Close',()=>d.close())
  d.onclose=()=>d.remove();d.showModal();return d
 }
 day(date,items){
  const d=this.dialog(dateLabel(date,{weekday:'short',day:'numeric',month:'long'}))
  const info=this.days.get(date)
  if(info.shared)el(d,'p',info.clash?'Everyone off · check other calendar plans':'Everyone off')
  for(const e of items)this.row(d,e)
  btn(d,'Add from this day',()=>this.edit(null,date),'primary')
 }
 saveButton(d,build){
  const error=el(d,'p','','error');error.setAttribute('role','alert')
  const save=btn(d,'Save',async()=>{
   save.disabled=true
   try{
    const body=build()
    await this.request(body)
    d.close();d.remove()
    if(body.date){this.filter='';this.type=body.category==='other'?'other':'';this.month=+body.date.slice(5,7);this.changeYear(+body.date.slice(0,4))}
    else await this.reload()
    this.dispatchEvent(new CustomEvent('plansaved'))
   }catch(e){error.textContent=e.message;save.disabled=false}
  },'primary')
 }
 edit(e,start){
  const d=this.dialog(e?'Edit entry':'Add entry')
  const title=input(d,'Title','text',e?.title||'');title.maxLength=100
  const category=select(d,'Category',labels,e?.category||this.type||'family')
  const dates=el(d,'div','','dates')
  const first=input(dates,'First day','date',e?.date||start),last=input(dates,'Last day','date',e?.endDate||start)
  first.onchange=()=>{if(last.value<first.value)last.value=first.value}
  const box=el(d,'div','','bar')
  const checks=this.data.members.map(m=>[m.id,marked(box,m.name,(e?.people||[this.filter||'family']).includes(m.id),m.color)])
  for(const [id,c] of checks)c.onchange=()=>{if(c.checked)for(const [other,b] of checks)if((id==='family')!==(other==='family'))b.checked=false}
  this.saveButton(d,()=>{
   const people=checks.filter(([,c])=>c.checked).map(([id])=>id)
   if(!title.value.trim()||!people.length||!first.value||last.value<first.value||first.value<'2000-01-01'||last.value>'2099-12-31')throw Error('Enter a title, a valid date range and at least one person.')
   return {action:'save',id:e?.id,updatedAt:e?.updatedAt,title:title.value.trim(),category:category.value,date:first.value,endDate:last.value,people}
  })
 }
 settings(profiles){
  const d=this.dialog('Leave settings · '+this.year)
  el(d,'p','Select usual working or school days. Enter annual allowances in days. Exclude bank holidays or other non-working dates as YYYY-MM-DD, separated by commas.')
  const read=profiles.map(m=>{
   const box=el(d,'section');el(box,'b',m.name)
   const role=select(box,'Role for '+m.name,{parent:'Parent',pupil:'Pupil',skip:'Exclude from availability'},m.role)
   const cap=input(box,'Annual allowance','number',m.allowance??'');cap.min=0;cap.max=366;cap.step='0.5'
   role.onchange=()=>cap.parentNode.hidden=role.value!=='parent';role.onchange()
   const bar=el(box,'div','','bar')
   const work=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((n,i)=>marked(bar,n,m.work.includes(i)))
   const exempt=input(box,'Extra days off','text',m.exempt.join(', '))
   return ()=>[m.id,{role:role.value,work:work.flatMap((c,i)=>c.checked?[i]:[]),allowance:cap.value===''?null:Number(cap.value),exempt:exempt.value.split(',').map(s=>s.trim()).filter(Boolean)}]
  })
  this.saveButton(d,()=>({action:'settings',people:Object.fromEntries(read.map(fn=>fn())),version:this.data.config.version}))
 }
}
customElements.define('holiday-board',HolidayBoard)
})()
