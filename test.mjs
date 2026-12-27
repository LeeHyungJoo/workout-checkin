import assert from 'node:assert/strict'
process.env.DATA_FILE=':memory:'
const {server}=await import('./server.mjs')
server.listen(0,'127.0.0.1',async()=>{
 try{
 const call=async(action,user='a',group='c',status=200)=>{
 const res=await fetch('http://127.0.0.1:'+server.address().port+'/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,token:user.repeat(32),room:group.repeat(32),name:'Lee',kind:'Run',minutes:30,note:'',image:'data:image/jpeg;base64,/9j/AA==',id:1})})
 assert.equal(res.status,status)
 if(res.ok)return res.json()
 }
 assert.equal((await call('add'))[0].mine,1)
 assert.equal((await call('list','b'))[0].mine,0)
 assert.equal((await call('list','b','d')).length,0)
 assert.equal((await call('heart','b'))[0].likes,1)
 assert.equal((await call('list'))[0].likes,1)
 assert.equal((await call('heart','b'))[0].likes,0)
 await call('delete','b','c',403)
 assert.equal((await call('delete')).length,0)
 console.log('PASS')
 }finally{server.close()}
})
