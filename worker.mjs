import page from './index.html'
import {handleReview,finalizeDueReviews} from './review.mjs'
import {photoClientScript,parsePhotoSubmission,MAX_MULTIPART_BYTES} from './photo-auth.mjs'
export default {
  async scheduled(event,env,ctx){ctx.waitUntil(finalizeDueReviews(env.DB,event.scheduledTime))},
  async fetch(request, env) {
    const receivedAt=Date.now()
    const headers = {'Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'}
    const response = (status, body=null, type='text/plain') => new Response(body,{status,headers:{...headers,'Content-Type':type}})
    const url = new URL(request.url)
    if (url.pathname==='/' && request.method==='GET') return response(200,page,'text/html;charset=utf-8')
    if(url.pathname==='/api/time'&&request.method==='GET')return response(200,JSON.stringify({serverTime:receivedAt}),'application/json')
    if(url.pathname==='/photo-check.js'&&request.method==='GET')return response(200,photoClientScript(),'text/javascript;charset=utf-8')
    if(url.pathname!=='/api'||request.method!=='POST')return response(404)
    const contentType=request.headers.get('Content-Type')||''
    const multipart=contentType.startsWith('multipart/form-data;')
    if(!multipart&&contentType!=='application/json')return response(415)
    try {
      const limit=multipart?MAX_MULTIPART_BYTES:1500000
      const length=Number(request.headers.get('Content-Length')||0)
      if(length>limit)return response(413,JSON.stringify({error:'photo_too_large'}),'application/json')
      const reader=request.body?.getReader()
      if(!reader)return response(400)
      const chunks=[];let total=0
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        total+=value.length
        if(total>limit){await reader.cancel();return response(413,JSON.stringify({error:'photo_too_large'}),'application/json')}
        chunks.push(value)
      }
      const bytes=new Uint8Array(total);let offset=0
      for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
      const data=multipart?await parsePhotoSubmission(bytes,contentType):JSON.parse(new TextDecoder().decode(bytes))
      const {room,token,action,id,name,kind,minutes,note,image,code}=data
      if(typeof token!=='string'||!/^[a-f0-9]{32}$/.test(token))return response(400)
      const author=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,'0')).join('')
      const db=env.DB
      if(typeof action==="string" && action.startsWith("review")){const result=await handleReview(db,author,data,receivedAt);return response(result.status,JSON.stringify(result.body),"application/json")}
      if(action==='createGroup'||action==='joinGroup'){
        const ip = request.headers.get('CF-Connecting-IP')||'unknown'
        const actor=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip))),b=>b.toString(16).padStart(2,'0')).join('')
        const window=Math.floor(Date.now()/600000)
        const limit=await db.prepare('INSERT INTO group_attempts VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END,window=excluded.window RETURNING attempts').bind(actor,window).first()
        if(limit.attempts>10)return response(429)
        const json=async value=>{
          const result=await handleReview(db,author,{action:'reviewEnroll',room:value.room,code:value.code,nickname:typeof data.nickname==='string'?data.nickname:''})
          return result.status===200?response(200,JSON.stringify(value),'application/json'):response(result.status,JSON.stringify(result.body),'application/json')
        }
        if(action==='joinGroup'){
          if(typeof code!=='string'||!/^[0-9]{6}$/.test(code))return response(400)
          const found=await db.prepare('SELECT code,room FROM groups WHERE code=?').bind(code).first()
          return found?json(found):response(404)
        }
        if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return response(400)
        for(let i=0;i<12;i++){
          const existing=await db.prepare('SELECT code,room FROM groups WHERE room=?').bind(room).first()
          if(existing)return json(existing)
          const generated=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0')
          const inserted=await db.prepare('INSERT OR IGNORE INTO groups VALUES(?,?)').bind(generated,room).run()
          if(inserted.meta.changes)return json({code:generated,room})
        }
        return response(503)
      }
      if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return response(400)
      if(action==='add'){
        if(![name,kind,note].every(v=>typeof v==='string'&&v.length<=140)||!name.trim()||name.length>16||!Number.isInteger(minutes)||minutes<1||minutes>1440||typeof image!=='string'||!/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(image))return response(400)
        await db.prepare('INSERT INTO posts VALUES(NULL,?,?,?,?,?,?,?,?)').bind(room,author,name,kind,minutes,note,image,Date.now()).run()
      }else if(action==='delete'){
        const result=await db.prepare('DELETE FROM posts WHERE id=? AND room=? AND author=?').bind(id,room,author).run()
        if(!result.meta.changes)return response(403)
      }else if(action==='heart'){
        if(!await db.prepare('SELECT 1 FROM posts WHERE room=? AND id=?').bind(room,id).first())return response(404)
        const result=await db.prepare('DELETE FROM hearts WHERE post=? AND author=?').bind(id,author).run()
        if(!result.meta.changes)await db.prepare('INSERT OR IGNORE INTO hearts VALUES(?,?)').bind(id,author).run()
      }else if(action!=='list')return response(400)
      const {results}=await db.prepare(`SELECT id,name,kind,minutes,note,time,image,author=? AS mine,
      (SELECT count(*) FROM hearts WHERE post=p.id) AS likes,
      EXISTS(SELECT 1 FROM hearts WHERE post=p.id AND author=?) AS liked
      FROM posts p WHERE room=? ORDER BY id DESC LIMIT 40`).bind(author,author,room).all()
      return response(200,JSON.stringify(results),'application/json')
    }catch(error){console.error('API failure',error.name);return response(400,JSON.stringify({error:['photo_missing','photo_too_large','invalid_submission'].includes(error.message)?error.message:'invalid_request'}),'application/json')}
  }
}
