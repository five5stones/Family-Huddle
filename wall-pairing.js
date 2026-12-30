import {randomBytes,randomInt} from 'node:crypto'

export function wallPairing({currentUser,sessionToken,lookupSession,digest,ownerKey,jsonBody,respond}){
 const key=process.env.HUDDLE_WALL_SECRET
 const pending=new Map(),devices=new Map(),limits=new Map()
 const random=()=>randomBytes(32).toString('hex')
 const valid=d=>d&&d.until>Date.now()&&lookupSession.get(d.parent,Date.now())&&(!d.owner||d.owner===ownerKey)
 function device(req){
  const token=req.headers.authorization?.match(/^Wall ([a-f0-9]{64})$/)?.[1]
  const d=token&&devices.get(digest(token))
  return valid(d)?d:null
 }
 function allowed(req,path){
  const d=device(req)
  if(!d)return null
  const permitted={
   GET:/^\/api\/(calendar|household|holidays|snap|meals)$/,
   POST:/^\/api\/(entries|household\/(birthdays|lists|lists\/[\w-]+\/rows))$/,
   PUT:/^\/api\/(holidays|snap|meals|entries\/[\w-]+|series\/[\w-]+\/[0-9-]+|household\/(birthdays\/[\w-]+|lists\/[\w-]+\/rows\/[\w-]+))$/,
   PATCH:/^\/api\/household\/lists\/[\w-]+\/rows\/[\w-]+$/
  }
  return permitted[req.method]?.test(path)?{role:'member',username:d.username,memberId:d.member}:null
 }
 async function route(req,res,path){
  const reply=(data,status=200)=>respond(res,data,status,undefined,{'Cache-Control':'no-store'})
  const deny=(status=403,error='Unable to link this wall.')=>reply({error},status)
  if(!key||key.length<40)return deny(404,'Wall pairing disabled.')
  const now=Date.now()
  for(const [id,p] of pending)if(p.expires<=now)pending.delete(id)
  for(const [id,d] of devices)if(!valid(d))devices.delete(id)
  for(const [id,l] of limits)if(l.until<now)limits.delete(id)
  if(req.method==='POST'&&['/api/wall/start','/api/wall/poll'].includes(path)){
   if(req.headers['x-wall-secret']!==key)return deny()
   if(path.endsWith('/start')){
    if(pending.size>=50)return deny(429)
    const id=random(),qr=random(),code=String(randomInt(10000000,100000000)),expires=now+180000
    pending.set(id,{qr,code,expires})
    return reply({id,qr,code,expires})
   }
   const {id}=await jsonBody(req)
   const p=pending.get(id)
   if(!p)return deny(410)
   if(!p.approved)return reply({waiting:true})
   pending.delete(id)
   if(!valid(p.approved))return deny()
   const token=random()
   devices.set(digest(token),p.approved)
   return reply({token,username:p.approved.username,until:p.approved.until})
  }
  if(path==='/api/wall/disconnect'&&req.method==='DELETE'){
   const d=device(req)
   if(d)devices.delete(digest(req.headers.authorization.slice(5)))
   return reply({})
  }
  const user=currentUser(req),token=sessionToken(req)
  if(!user||!token)return deny(401)
  const parent=digest(token),member=user.memberId||null
  if(path==='/api/wall/devices'&&req.method==='GET'){
   return reply([...devices.values()].filter(d=>d.member===member||user.role==='owner').map(({id,username,until})=>({id,username,until})))
  }
  if(path==='/api/wall/revoke'&&req.method==='POST'){
   const {id}=await jsonBody(req)
   for(const [hash,d] of devices)if(d.id===id&&(d.member===member||user.role==='owner'))devices.delete(hash)
   return reply({})
  }
  if(path!=='/api/wall/approve'||req.method!=='POST')return deny(404)
  const limit=limits.get(parent)||{count:0,until:now+60000}
  limits.set(parent,limit)
  if(++limit.count>8)return deny(429,'Wait a minute before trying again.')
  const {code}=await jsonBody(req)
  const matches=[...pending.values()].filter(p=>!p.approved&&(p.qr===code||p.code===code))
  if(matches.length!==1)return deny(400,'Invalid or expired code. Check the wall and try again.')
  const session=lookupSession.get(parent,now)
  if(!session)return deny(401)
  matches[0].approved={id:random(),parent,username:user.username,member,owner:member?null:ownerKey,until:Math.min(session.expires_at,now+30*86400000)}
  return reply({approved:true})
 }
 return {route,allowed}
}
