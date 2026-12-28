import {createServer} from 'node:http'
import {handleReview} from './review.mjs'
import {photoClientScript,parsePhotoSubmission,MAX_MULTIPART_BYTES} from './photo-auth.mjs'
import {sqliteAdapter} from './review-sqlite.mjs'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {createHash,randomInt} from 'node:crypto'
const db=new DatabaseSync(process.env.DATA_FILE||'workouts.sqlite')
db.exec(`CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT,author TEXT,name TEXT,kind TEXT,minutes INTEGER,note TEXT,image TEXT,time INTEGER);
CREATE TABLE IF NOT EXISTS hearts(post INTEGER REFERENCES posts(id) ON DELETE CASCADE,author TEXT,PRIMARY KEY(post,author));`)
db.exec(readFileSync(new URL('migration-006.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('migration-review.sql',import.meta.url),'utf8'))
const photoColumns={captured_at:'INTEGER',capture_timezone:'TEXT',capture_offset_source:'TEXT',capture_format:'TEXT'}
const existingColumns=new Set(db.prepare('PRAGMA table_info(review_records)').all().map(column=>column.name))
for(const [name,type] of Object.entries(photoColumns))if(!existingColumns.has(name))db.exec('ALTER TABLE review_records ADD COLUMN '+name+' '+type)
const reviewDb=sqliteAdapter(db)
const page=readFileSync(new URL('index.html',import.meta.url))
export const server=createServer(async(req,res)=>{
 const receivedAt=Date.now()
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Frame-Options','DENY')
 if(req.url==='/'&&req.method==='GET'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(page)}
 const reject=(code=400)=>{res.writeHead(code);res.end()}
 if(req.url==='/api/time'&&req.method==='GET'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({serverTime:receivedAt}))}
 if(req.url==='/photo-check.js'&&req.method==='GET'){res.setHeader('Content-Type','text/javascript;charset=utf-8');return res.end(photoClientScript())}
 if(req.url!='/api'||req.method!='POST')return reject(404)
 const contentType=req.headers['content-type']||''
 const multipart=contentType.startsWith('multipart/form-data;')
 if(!multipart&&contentType!=='application/json')return reject(415)
 try{
  const limit=multipart?MAX_MULTIPART_BYTES:1500000
  let size=0,parts=[]
  for await(const part of req){if((size+=part.length)>limit){res.writeHead(413,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'photo_too_large'}))}parts.push(part)}
  const bytes=Buffer.concat(parts)
  const data=multipart?await parsePhotoSubmission(bytes,contentType):JSON.parse(bytes)
  const {room,token,action,id,name,kind,minutes,note,image,code}=data
  if(typeof token!=='string'||!/^[a-f0-9]{32}$/.test(token))return reject()
  if(typeof action==='string'&&action.startsWith('review')){
   const author=createHash('sha256').update(token).digest('hex')
   const result=await handleReview(reviewDb,author,data,receivedAt)
   res.writeHead(result.status,{'Content-Type':'application/json'})
   return res.end(JSON.stringify(result.body))
  }
  if(action==='createGroup'||action==='joinGroup'){
   const actor=createHash('sha256').update(req.socket.remoteAddress||'unknown').digest('hex')
   const window=Math.floor(Date.now()/600000)
   const limit=db.prepare('INSERT INTO group_attempts VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END,window=excluded.window RETURNING attempts').get(actor,window)
   if(limit.attempts>10)return reject(429)
   const json=async value=>{
    const author=createHash('sha256').update(token).digest('hex')
    const result=await handleReview(reviewDb,author,{action:'reviewEnroll',room:value.room,code:value.code,nickname:typeof data.nickname==='string'?data.nickname:''})
    res.writeHead(result.status,{'Content-Type':'application/json'})
    res.end(JSON.stringify(result.status===200?value:result.body))
   }
   if(action==='joinGroup'){
    if(typeof code!=='string'||!/^[0-9]{6}$/.test(code))return reject()
    const found=db.prepare('SELECT code,room FROM groups WHERE code=?').get(code)
    return found?json(found):reject(404)
   }
   if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return reject()
   const existing=db.prepare('SELECT code,room FROM groups WHERE room=?').get(room)
   if(existing)return json(existing)
   for(let i=0;i<12;i++){
    const code=String(randomInt(1000000)).padStart(6,'0')
    if(db.prepare('INSERT OR IGNORE INTO groups VALUES(?,?)').run(code,room).changes)return json({code,room})
   }
   return reject(503)
  }
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return reject()
  const author=createHash('sha256').update(token).digest('hex')
  if(action==='add'){
   if(![name,kind,note].every(v=>typeof v==='string'&&v.length<=140)||!name.trim()||name.length>16||!Number.isInteger(minutes)||minutes<1||minutes>1440||typeof image!=='string'||!/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(image))return reject()
   db.prepare('INSERT INTO posts VALUES(NULL,?,?,?,?,?,?,?,?)').run(room,author,name,kind,minutes,note,image,Date.now())
  }else if(action==='delete'){
   if(!db.prepare('DELETE FROM posts WHERE id=? AND room=? AND author=?').run(id,room,author).changes)return reject(403)
  }else if(action==='heart'){
   if(!db.prepare('SELECT 1 FROM posts WHERE room=? AND id=?').get(room,id))return reject(404)
   if(!db.prepare('DELETE FROM hearts WHERE post=? AND author=?').run(id,author).changes)db.prepare('INSERT INTO hearts VALUES(?,?)').run(id,author)
  }else if(action!=='list')return reject()
  const rows=db.prepare(`SELECT id,name,kind,minutes,note,time,image,author=? AS mine,
  (SELECT count(*) FROM hearts WHERE post=p.id) AS likes,
  EXISTS(SELECT 1 FROM hearts WHERE post=p.id AND author=?) AS liked
  FROM posts p WHERE room=? ORDER BY id DESC LIMIT 40`).all(author,author,room)
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify(rows))
 }catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:['photo_missing','photo_too_large','invalid_submission'].includes(error.message)?error.message:'invalid_request'}))}
})
if(import.meta.main)server.listen(Number(process.env.PORT||3210),process.env.HOST||'127.0.0.1',()=>console.log('오운완 서버 실행 중',server.address()))
