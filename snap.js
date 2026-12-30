import './public/snap-days.js'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'

export function makeSnap({directory,today,validDate,jsonBody,respond,RequestError}){
 // Keep images out of the household backup rotation. Reclaim pages on expiry.
 const db=new DatabaseSync(join(directory,'snap.sqlite'))
 db.exec(`PRAGMA auto_vacuum=FULL; PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS prompts(day TEXT PRIMARY KEY, prompt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS snaps(id TEXT PRIMARY KEY, day TEXT, player TEXT, name TEXT, stamp INTEGER, photo BLOB, caption TEXT, UNIQUE(day,player));
 CREATE TABLE IF NOT EXISTS votes(day TEXT, player TEXT, target TEXT, PRIMARY KEY(day,player));
 CREATE INDEX IF NOT EXISTS snap_expiry ON snaps(stamp) WHERE photo IS NOT NULL;
 CREATE INDEX IF NOT EXISTS snap_votes ON votes(target);`)
 const expire=db.prepare("UPDATE snaps SET photo=NULL,caption=NULL WHERE photo IS NOT NULL AND stamp<=?")
 const purge=()=>expire.run(Date.now()-12*86400000)
 purge()
 setInterval(()=>{try{purge()}catch{console.error('Snap cleanup failed, retrying in one minute')}},60000).unref()
 const counts='(SELECT count(*) FROM votes WHERE target=snaps.id)'
 const winner=db.prepare('SELECT *, '+counts+' AS points FROM snaps WHERE day=? ORDER BY points DESC,stamp,id LIMIT 1')
 const display=({photo,caption,name,id,stamp})=>({photo:photo&&Buffer.from(photo).toString('base64'),caption,name,id,expires:stamp+12*86400000})
 const prompt=day=>db.prepare('SELECT prompt FROM prompts WHERE day=?').get(day)?.prompt
 function fail(msg,status=400){throw new RequestError(status,msg)}
 return async(request,response,user,url)=>{
  const body=request.method==='PUT'?await jsonBody(request,750000):null
  const now=today(), day=body?.day||url.searchParams.get('day')||now
  const player=user.memberId?'m:'+user.memberId:'owner'
  if(typeof day!=='string'||!validDate(day))fail('Choose a valid date.')
  const reply=data=>respond(response,data,200,undefined,{'Cache-Control':'no-store'})
  purge()
  if(body){
   if(body.action==='edit'){
    const text=body.prompt?.trim?.()
    if(!text||text.length>100)fail('Enter a challenge of up to 100 characters.')
    if((prompt(day)||'')!==body.previous)fail('This prompt changed. Refresh and try again.',409)
    db.prepare('INSERT OR REPLACE INTO prompts VALUES(?,?)').run(day,text)
   }else{
    if(day!==now)fail('Entries and voting are open only today.')
    if(body.action==='submit'){
     if(typeof body.photo!=='string'||typeof body.caption!=='string'||body.caption.length>100)fail('Check your photo and caption.')
     const bytes=Buffer.from(body.photo,'base64')
     if(bytes.length>520000||bytes.length<50||bytes.readUIntBE(0,3)!==0xffd8ff||bytes.readUInt16BE(bytes.length-2)!==0xffd9)fail('Choose a smaller JPEG.')
     if(!db.prepare('INSERT OR IGNORE INTO snaps VALUES(?,?,?,?,?,?,?)').run(randomUUID(),day,player,user.username,Date.now(),bytes,body.caption.trim()).changes)fail('You already entered today.',409)
    }else if(body.action==='vote'){
     if(typeof body.id!=='string'||!db.prepare('SELECT id FROM snaps WHERE day=? AND id=? AND player<>? AND photo IS NOT NULL').get(day,body.id,player))fail('Choose another player’s photo.')
     db.prepare('INSERT OR REPLACE INTO votes VALUES(?,?,?)').run(day,player,body.id)
    }else fail('Unknown action.')
   }
   return reply({ok:true})
  }
  if(request.method!=='GET')fail('Unsupported method.',405)
  const yesterday=new Date(Date.parse(now)-86400000).toISOString().slice(0,10)
  const best=winner.get(yesterday)
  const info={today:now,prompt:prompt(now),winner:best?.photo?display(best):null}
  if(url.searchParams.has('home'))return reply(info)
  const month=day.slice(0,7)
  const edits=Object.fromEntries(db.prepare('SELECT day,prompt FROM prompts WHERE day LIKE ?').all(month+'-%').map(r=>[r.day,r.prompt]))
  const voted=db.prepare('SELECT target FROM votes WHERE day=? AND player=?').get(day,player)?.target
  const won=day<now?winner.get(day)?.id:null
  const entries=db.prepare('SELECT * FROM snaps WHERE day=? AND photo IS NOT NULL ORDER BY id').all(day).map(r=>({...display(r),mine:r.player===player,voted:voted===r.id,won:r.id===won,name:day<now?r.name:undefined}))
  const scores=db.prepare(`WITH ranked AS (SELECT player,name,day,10+5*${counts} AS score,row_number() OVER(PARTITION BY day ORDER BY ${counts} DESC,stamp,id) AS place FROM snaps WHERE day LIKE ? AND day<?)
 SELECT name,sum(score+CASE WHEN place=1 THEN 20 ELSE 0 END) AS points FROM ranked GROUP BY player ORDER BY points DESC,name`).all(month+'-%',now)
  return reply({...info,day,edits,entries,scores})
 }
}
