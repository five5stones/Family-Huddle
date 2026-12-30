import assert from 'node:assert/strict'
import {test} from 'node:test'
import {makeSnap} from './snap.js'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
test('365 prompts, leap day, votes, winner and 12-day purge',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'snap-test-'))
 const start=Date.parse('2027-01-01T12:00Z')
 let now=start
 t.mock.method(Date,'now',()=>now)
 const today=()=>new Date(now).toISOString().slice(0,10)
 const handle=makeSnap({directory,today,validDate:()=>true,jsonBody:r=>r.body,respond:(_,v)=>v,RequestError:Error})
 const call=(player,body,query='')=>handle({method:body?'PUT':'GET',body},null,{username:player,memberId:player},new URL('http://localhost/api/snap'+query))
 assert.deepEqual(snapDays.map(m=>m.length),[31,29,31,30,31,30,31,31,30,31,30,31])
 assert.equal(new Set(snapDays.flat()).size,366)
 const day=today(),photo=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(50000),Buffer.from([255,217])]).toString('base64')
 await call('a',{action:'submit',day,caption:'Gone soon',photo})
 const id=(await call('b')).entries[0].id
 await call('b',{action:'vote',day,id})
 now+=86400000
 assert.equal((await call('a')).winner.photo,photo)
 await call('b',{action:'submit',day:today(),caption:'Newer',photo})
 const history=()=>call('b',null,'?day='+day)
 now=start+12*86400000-1
 assert.equal((await history()).entries.length,1)
 now++
 const result=await history()
 assert.equal(result.entries.length,0)
 assert.equal(result.scores[0].points,35)
 const db=new DatabaseSync(join(directory,'snap.sqlite'))
 assert.equal(db.prepare('SELECT photo IS NULL AND caption IS NULL AS gone FROM snaps WHERE id=?').get(id).gone,1)
 assert.equal(db.prepare('SELECT count(*) AS kept FROM snaps WHERE photo IS NOT NULL').get().kept,1)
 db.close()
})
