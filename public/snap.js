(()=>{
const demoEdits={},samples={}
const iso=d=>d.toISOString().slice(0,10)
const format=(day,options)=>new Date(day).toLocaleDateString('en-GB',{...options,timeZone:'UTC'})
const promptFor=window.snapPrompt=day=>{
 const [y,m,d]=day.split('-').map(Number)
 return snapDays[m-1][d-1].replace('2027',String(y))
}
const api=window.snapRead=async(demo,query='',body)=>{
 if(demo){
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/London'})
  const day=new URLSearchParams(query).get('day')||today
  if(body?.action==='edit')demoEdits[body.day]=body.prompt
  if(body?.action==='submit')samples[today]=[{...body,mine:true}]
  return {day,today,edits:demoEdits,prompt:demoEdits[today],entries:samples[day]||[],scores:[]}
 }
 const r=await fetch('/api/snap'+query,{method:body?'PUT':'GET',headers:{'Content-Type':'application/json','X-Wall':'1'},body:JSON.stringify(body),cache:'no-store'})
 const data=await r.json()
 if(!r.ok)throw Error(data.error||'Could not load Snap. Please refresh.')
 return data
}
async function photo(file){
 if(!file||!file.type.startsWith('image/')||file.size>30000000)throw Error('Choose an image under 30 MB.')
 const pic=await createImageBitmap(file)
 const canvas=document.createElement('canvas')
 const scale=Math.min(1,1200/Math.max(pic.width,pic.height))
 canvas.width=Math.round(pic.width*scale);canvas.height=Math.round(pic.height*scale)
 canvas.getContext('2d').drawImage(pic,0,0,canvas.width,canvas.height)
 pic.close()
 for(const quality of [.84,.7,.52,.36]){
  const jpg=canvas.toDataURL('image/jpeg',quality).split(',')[1]
  if(jpg.length<690000)return jpg
 }
 throw Error('Try a smaller photo.')
}
function add(parent,tag,text,cls){
 const el=document.createElement(tag)
 if(cls)el.className=cls
 el.textContent=text||''
 parent.append(el)
 return el
}
function button(p,label,fn,cls){
 const b=add(p,'button',label,cls)
 b.type='button';b.onclick=fn
 return b
}
class Snap extends HTMLElement{
 connectedCallback(){
  if(!this.shadowRoot)this.attachShadow({mode:'open'})
  this.seq=0
  queueMicrotask(()=>this.load())
 }
 disconnectedCallback(){this.seq++;clearTimeout(this.timer)}
 async load(date){
  const seq=++this.seq
  try{
   const state=await api(this.demo,date?'?day='+date:'')
   if(seq!==this.seq||!this.isConnected)return
   this.render(state)
  }catch(e){
   if(seq!==this.seq)return
   this.shadowRoot.replaceChildren()
   add(this.shadowRoot,'p',e.message)
   button(this.shadowRoot,'Retry',()=>this.load(date))
  }
 }
 render({day,today,edits,entries,scores,winner}){
  const root=this.shadowRoot
  root.replaceChildren()
  const css=add(root,'link');css.rel='stylesheet';css.href='/snap.css'
  const header=add(root,'header')
  add(header,'h2','Huddle Snap')
  button(header,'Today',()=>this.load())
  button(header,'Refresh',()=>this.load(day))
  if(this.demo)add(root,'p','Preview only · Changes last until you reload.')
  const layout=add(root,'div','','layout')
  const main=add(layout,'div')
  const hero=add(main,'section','','hero')
  const label=format(day,{weekday:'long',day:'numeric',month:'long',year:'numeric'})
  add(hero,'small',day===today?'Today · '+label:label)
  const title=edits[day]||promptFor(day)
  add(hero,'h1',title)
  const edit=button(hero,'Edit challenge',()=>{
   editor.hidden=false;edit.hidden=true;field.focus()
  })
  const editor=add(hero,'div');editor.hidden=true
  const field=add(editor,'input');field.value=title;field.maxLength=100;field.setAttribute('aria-label','Daily prompt')
  button(editor,'Save challenge',()=>save({action:'edit',prompt:field.value.trim(),previous:edits[day]||''}),'primary')
  button(editor,'Cancel',()=>{editor.hidden=true;edit.hidden=false;field.value=title})
  const msg=add(main,'p','','message');msg.setAttribute('role','status')
  let busy=false
  const save=async(body,file)=>{
   if(busy)return
   busy=true;msg.textContent='Saving…'
   try{
    if(body.action==='submit')body.photo=await photo(file)
    await api(this.demo,'',{...body,day})
    if(this.isConnected)await this.load(day)
   }catch(e){msg.textContent=e.message}finally{busy=false}
  }
  if(day===today&&!entries.some(x=>x.mine)){
   const upload=add(main,'section')
   add(upload,'h3','Your entry')
   const file=add(upload,'input');file.type='file';file.accept='image/*';file.setAttribute('aria-label','Take or choose a photo')
   const caption=add(upload,'input');caption.placeholder='Optional caption';caption.maxLength=100;caption.setAttribute('aria-label','Caption')
   const submit=button(upload,'Share with family',()=>save({action:'submit',caption:caption.value},file.files[0]),'primary')
   submit.disabled=true;file.onchange=()=>submit.disabled=!file.files.length
   add(upload,'p','One photo per day. Photos and captions are deleted after 12 days.')
  }
  if(day<=today){
   add(main,'h3',day===today?'Family vote':'Family gallery')
   add(main,'p',day===today?'Pick one favourite. You can change your vote until midnight. Names are revealed tomorrow.':!entries.length?'No photos available for this date.':'')
   const gallery=add(main,'div','','gallery')
   for(const entry of entries){
    const card=add(gallery,'section')
    const img=add(card,'img');img.alt=entry.caption||title;img.src='data:image/jpeg;base64,'+entry.photo
    if(entry.caption)add(card,'p',entry.caption)
    if(day!==today||entry.mine)add(card,'b',day===today?'Your entry':(entry.won?'🏆 ':'')+entry.name)
    else button(card,entry.voted?'♥ Your vote':'♡ Vote',()=>save({action:'vote',id:entry.id}),entry.voted?'primary':'')
   }
  }
  if(day===today&&winner){
   const card=add(main,'section','','winner')
   const img=add(card,'img');img.src='data:image/jpeg;base64,'+winner.photo;img.alt=winner.caption||'Winning photo'
   add(card,'b','Yesterday’s winner · '+winner.name)
   if(winner.caption)add(card,'p',winner.caption)
  }
  const side=add(layout,'div')
  const month=add(side,'section')
  const nav=add(month,'header')
  const date=new Date(day);date.setUTCDate(1)
  function shift(n){const d=new Date(date);d.setUTCMonth(d.getUTCMonth()+n);this.load(iso(d))}
  button(nav,'‹',()=>shift.call(this,-1)).setAttribute('aria-label','Previous month')
  add(nav,'b',format(day,{month:'long',year:'numeric'}))
  button(nav,'›',()=>shift.call(this,1)).setAttribute('aria-label','Next month')
  const grid=add(month,'div','','month')
  for(const letter of 'MTWTFSS')add(grid,'small',letter)
  for(let i=0;i<(date.getUTCDay()+6)%7;i++)add(grid,'span')
  while(iso(date).slice(0,7)===day.slice(0,7)){
   const key=iso(date)
   const b=button(grid,String(date.getUTCDate()),()=>this.load(key),key===day?'primary':key===today?'today':'')
   b.title=edits[key]||promptFor(key)
   date.setUTCDate(date.getUTCDate()+1)
  }
  add(month,'p','Choose a day to view or edit its challenge.')
  const board=add(side,'section')
  add(board,'h3',format(day,{month:'long'})+' leaderboard')
  for(const p of scores)add(board,'p',p.name+' · '+p.points+' pts')
  add(board,'p','10 points per entry · 5 per vote · 20 for winning. Scores update at midnight. Earliest entry wins a tie.')
  clearTimeout(this.timer)
  if(!this.demo){
   const expires=[...entries,winner].filter(Boolean).map(x=>x.expires)
   if(expires.length)this.timer=setTimeout(()=>this.load(day),Math.max(1000,Math.min(...expires)-Date.now()+500))
  }
 }
}
customElements.define('huddle-snap',Snap)
})()
