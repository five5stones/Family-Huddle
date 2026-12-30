(()=>{
 const dayMs=86400000
 const move=(date,n)=>new Date(Date.parse(date)+n*dayMs).toISOString().slice(0,10)
 const monday=date=>move(date,-((new Date(date).getUTCDay()+6)%7))
 const fmt=(date,options)=>new Date(date).toLocaleDateString('en-GB',{...options,timeZone:'UTC'})
 const short=date=>fmt(date,{day:'numeric',month:'short'})
 const key=s=>s.trim().replace(/\s+/g,' ').normalize('NFKC').toLowerCase()
 const store='wall-meal-plan-v1'
 async function api(body){
  const response=await fetch('/api/meals',{method:body?'PUT':'GET',headers:{'Content-Type':'application/json','X-Wall':'1'},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:AbortSignal.timeout(12000)})
  if(!response.ok)throw Object.assign(new Error('Meal plan unavailable'),{status:response.status})
  return response.json()
 }
 window.readMealPlan=async(demo,today,samples=[])=>{
  if(!demo)return api()
  const local=JSON.parse(localStorage.getItem(store)||'null')
  if(local)return {...local,today}
  const days=samples.map((name,i)=>({date:move(monday(today),i),name,version:'initial'})).filter(d=>d.name)
  const plan={today,days,history:[...new Set(days.map(d=>d.name))]}
  localStorage.setItem(store,JSON.stringify(plan));return plan
 }
 class MealPlanner extends HTMLElement{
  connectedCallback(){
   if(this.shadowRoot)return
   const root=this.attachShadow({mode:'open'})
   root.innerHTML=`<link rel="stylesheet" href="/meals.css">
   <div class="bar"><div><small id="caption">MEAL PLAN</small><h2>Loading…</h2></div>
    <div class="tools"><button id="back" aria-label="Previous week">‹</button><button id="now">This week</button><button id="next" aria-label="Next week">›</button></div></div>
   <div class="plan" hidden><div id="days"></div><div class="edit">
    <h3></h3><label for="food">What's for dinner?</label>
    <input id="food" maxlength="140" autocomplete="off" placeholder="Type a meal or search past meals">
    <div class="actions"><button id="save">Save meal</button><button id="clear">Clear day</button></div>
    <p role="status"></p><h4>Recent meals</h4><div id="results"></div>
   </div></div><p id="offline" role="alert"></p>`
   const $=q=>root.querySelector(q),input=$('#food'),message=$('[role=status]')
   const demo=this.hasAttribute('demo')
   let plan,selected,activeVersion=null,dirty=false,busy=false,sequence=0
   const item=date=>plan.days.find(d=>d.date===date)
   function suggestions(){
    const q=key(input.value),results=$('#results')
    results.replaceChildren()
    $('h4').textContent=q?'Matching meals':'Recent meals'
    const matches=plan.history.filter(n=>key(n).includes(q)).sort((a,b)=>Number(key(b).startsWith(q))-Number(key(a).startsWith(q)))
    if(!matches.length)results.textContent=q?'Save this meal to remember it next time.':'Meals you save will appear here.'
    for(const name of matches.slice(0,12)){
     const b=document.createElement('button');b.textContent=name
     b.onclick=()=>{if(busy)return;input.value=name;dirty=true;message.textContent='';suggestions();input.focus()}
     results.append(b)
    }
   }
   function draw(){
    const first=monday(selected)
    $('h2').textContent=short(first)+' – '+short(move(first,6))+' '+move(first,6).slice(0,4)
    $('#caption').textContent=demo?'DEMO · THIS DISPLAY':'FAMILY MEAL PLAN'
    const days=$('#days');days.replaceChildren()
    for(let i=0;i<7;i++){
     const date=move(first,i),meal=item(date)
     const button=document.createElement('button'),label=document.createElement('span'),title=document.createElement('b')
     label.textContent=fmt(date,{weekday:'short',day:'numeric'})+(date===plan.today?' · Today':'')
     title.textContent=meal?.name||'＋ Add meal'
     if(!meal)title.className='empty'
     button.setAttribute('aria-pressed',String(date===selected))
     button.append(label,title);button.onclick=()=>choose(date);days.append(button)
    }
    const active=days.querySelector('[aria-pressed=true]')
    if(days.scrollWidth>days.clientWidth)days.scrollLeft=active.offsetLeft-days.firstElementChild.offsetLeft
    $('h3').textContent=fmt(selected,{weekday:'long',day:'numeric',month:'long'})
    $('#clear').disabled=busy||!item(selected)
    suggestions()
   }
   function choose(date){
    if(!plan||busy)return
    if(dirty&&!confirm('Discard the unsaved meal?'))return
    selected=date;dirty=false;message.textContent=''
    input.value=item(date)?.name||'';activeVersion=item(date)?.version??null
    draw()
    input.focus();input.select()
   }
   async function sync(){
    const id=++sequence
    try{
     const incoming=await window.readMealPlan(demo,this.today,this.sample)
     if(!this.isConnected||id!==sequence)return
     $('#offline').textContent=''
     if(JSON.stringify(incoming)===JSON.stringify(plan))return
     plan=incoming;selected??=plan.today
     if(!dirty){activeVersion=item(selected)?.version??null;input.value=item(selected)?.name||''}
     else if(activeVersion!==(item(selected)?.version??null))message.textContent='This meal changed elsewhere. Tap the day to reload.'
     $('.plan').hidden=false;draw()
     this.dispatchEvent(new CustomEvent('planchange',{detail:plan.days}))
    }catch(e){
     if(e.status===401){plan=null;$('.plan').hidden=true;input.value='';$('#days').replaceChildren();$('#results').replaceChildren()}
     $('#offline').textContent=e.status===401?'Sign in again to see your meal plan.':'Cannot refresh the plan. Retrying automatically.'
    }
   }
   this.sync=sync.bind(this)
   const storeMeal=async clear=>{
    if(!plan||busy)return
    const name=clear?'':input.value.trim().replace(/\s+/g,' ')
    if(!clear&&!name){message.textContent='Enter a meal first.';return}
    const date=selected,version=activeVersion
    busy=true;sequence++;input.disabled=$('#save').disabled=$('#clear').disabled=true
    try{
     if(demo){
      const next=await window.readMealPlan(true,this.today,this.sample)
      next.days=next.days.filter(d=>d.date!==date)
      if(name){
       next.days.push({date,name,version:String(Date.now())})
       next.history=[name,...next.history.filter(n=>key(n)!==key(name))]
      }
      localStorage.setItem(store,JSON.stringify(next))
     }else await api({date,name,version})
     dirty=false;message.textContent=clear?'Day cleared. Meal kept in history.':demo?'Saved on this display.':'Saved for the family.'
     await this.sync()
    }catch(e){
     if(e.status===409){await this.sync();message.textContent='Changed elsewhere. Tap this day to reload before saving.'}
     else message.textContent='Could not confirm the save. Check your connection.'
    }finally{busy=false;input.disabled=$('#save').disabled=false;$('#clear').disabled=!plan||!item(selected)}
   }
   $('#back').onclick=()=>{if(selected)choose(move(selected,-7))}
   $('#next').onclick=()=>{if(selected)choose(move(selected,7))}
   $('#now').onclick=()=>{if(plan)choose(plan.today)}
   input.oninput=()=>{dirty=true;message.textContent='';suggestions()}
   input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)storeMeal(false)}
   $('#save').onclick=()=>storeMeal(false)
   $('#clear').onclick=()=>storeMeal(true)
   this.sync();this.poll=setInterval(()=>{if(!busy&&!document.hidden)this.sync()},30000)
   this.onShow=()=>{if(!document.hidden&&!busy)this.sync()}
   document.addEventListener('visibilitychange',this.onShow)
  }
  disconnectedCallback(){clearInterval(this.poll);document.removeEventListener('visibilitychange',this.onShow)}
 }
 customElements.define('meal-planner',MealPlanner)
})()
