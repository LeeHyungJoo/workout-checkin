import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {digestAccount} from '../app/accounts.mjs'
const dir=mkdtempSync(join(tmpdir(),'tva-http-'))
process.env.DATA_FILE=join(dir,'http.sqlite')
const {server}=await import('../app/server.mjs')
const fixtures=new DatabaseSync(process.env.DATA_FILE)
for(const user of ['a','b']){
 fixtures.prepare('INSERT INTO account_users VALUES(?,?,?,?)').run(user,user,user,Date.now())
 fixtures.prepare('INSERT INTO account_sessions VALUES(?,?,?)').run(await digestAccount(user.repeat(64)),user,Date.now()+60000)
}
fixtures.close()
process.on('exit',()=>{try{rmSync(dir,{recursive:true,force:true})}catch{}})
server.listen(0,'127.0.0.1',async()=>{
 try{
 const call=async(action,user='a',group='c',status=200)=>{
 const res=await fetch('http://127.0.0.1:'+server.address().port+'/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,session:user==='guest'?undefined:user.repeat(64),token:'a'.repeat(32),room:group.repeat(32),name:'Lee',kind:'Run',minutes:30,note:'',image:'data:image/jpeg;base64,/9j/AA==',id:1})})
 assert.equal(res.status,status)
 if(res.ok)return res.json()
 }
 for(const action of ['list','add','userMode','recordHistory','reviewDaily','createGroup','accountInfo'])await call(action,'guest','c',401)
 assert.equal((await call('add'))[0].mine,1)
 assert.equal((await call('list','b'))[0].mine,0)
 assert.equal((await call('list','b','d')).length,0)
 assert.equal((await call('heart','b'))[0].likes,1)
 assert.equal((await call('list'))[0].likes,1)
 assert.equal((await call('heart','b'))[0].likes,0)
 await call('delete','b','c',403)
 assert.equal((await call('delete')).length,0)
 const audit=new DatabaseSync(process.env.DATA_FILE)
 try{
  const counts=()=>['groups','group_settings','review_memberships'].map(t=>audit.prepare('SELECT COUNT(*) AS n FROM '+t).get().n)
  const before=counts()
  audit.exec("CREATE TRIGGER fail_membership BEFORE INSERT ON review_memberships BEGIN SELECT RAISE(ABORT,'test failure'); END")
  await call('createGroup','a','e',500)
  assert.deepEqual(counts(),before)
  audit.exec('DROP TRIGGER fail_membership')
  const created=await call('createGroup','a','e')
  assert.deepEqual(await call('createGroup','a','e'),created)
  assert.deepEqual(counts(),before.map(n=>n+1))
 }finally{audit.close()}
 console.log('PASS')
 }finally{server.close()}
})
