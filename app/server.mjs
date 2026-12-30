import {collectNexusEvents} from './personal-stats.mjs'
import {sendNoticeMail} from './notice-mail.mjs'
import {logFailure} from './incident-log.mjs'
import {createGroup,modeAction,guardGroupReview,ensureSingleGroup} from './mode.mjs'
import {createServer} from 'node:http'
import {handleInbox,handleReview,finalizeDueReviews} from './review.mjs'
import {accountIdentity,accountAction,googleReturnPage,groupAction,googleReady} from './accounts.mjs'
import {photoClientScript,parsePhotoSubmission,MAX_MULTIPART_BYTES} from './photo-auth.mjs'
import {sqliteAdapter} from './review-sqlite.mjs'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
const db=new DatabaseSync(process.env.DATA_FILE||'workouts.sqlite')
db.exec(`CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT,author TEXT,name TEXT,kind TEXT,minutes INTEGER,note TEXT,image TEXT,time INTEGER);
CREATE TABLE IF NOT EXISTS hearts(post INTEGER REFERENCES posts(id) ON DELETE CASCADE,author TEXT,PRIMARY KEY(post,author));`)
db.exec(readFileSync(new URL('../db/migration-006.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-review.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-review-attachments.sql',import.meta.url),'utf8'))
const photoColumns={captured_at:'INTEGER',capture_timezone:'TEXT',capture_offset_source:'TEXT',capture_format:'TEXT'}
const existingColumns=new Set(db.prepare('PRAGMA table_info(review_records)').all().map(column=>column.name))
for(const [name,type] of Object.entries(photoColumns))if(!existingColumns.has(name))db.exec('ALTER TABLE review_records ADD COLUMN '+name+' '+type)
db.exec(readFileSync(new URL('../db/migration-accounts.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-single-group.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-solo-photos.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-review-notices.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-inbox.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-email-notices.sql',import.meta.url),'utf8'))
if(!db.prepare('PRAGMA table_info(notice_mail)').all().some(column=>column.name==='expires_at')){
 db.exec(readFileSync(new URL('../db/migration-mail-expiry.sql',import.meta.url),'utf8'))
}
db.exec(readFileSync(new URL('../db/migration-personal-stats.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-account-profiles.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-group-profiles.sql',import.meta.url),'utf8'))
db.exec(readFileSync(new URL('../db/migration-profile-visibility.sql',import.meta.url),'utf8'))
const reviewDb=sqliteAdapter(db)
const accountEnv={DB:reviewDb,RESEND_API_KEY:process.env.RESEND_API_KEY,NOTICE_EMAIL_FROM:process.env.NOTICE_EMAIL_FROM,GOOGLE_CLIENT_ID:process.env.GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET:process.env.GOOGLE_CLIENT_SECRET}
db.exec(readFileSync(new URL('../db/migration-incident-reports.sql',import.meta.url),'utf8'))
const mascotIcon=readFileSync(new URL('tva-fit-icon.png',import.meta.url))
const page=readFileSync(new URL('index.html',import.meta.url))
const heicDecoder=readFileSync(new URL('heic2any.min.js.txt',import.meta.url))
export const server=createServer(async(req,res)=>{
 const receivedAt=Date.now()
    let operation='',parsed=false
    const failure=(status,reason)=>logFailure(operation,status,reason,process.env,reviewDb)
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Frame-Options','DENY')
 if(req.url==='/tva-fit-icon.png'&&req.method==='GET'){res.setHeader('Content-Type','image/png');return res.end(mascotIcon)}
 if(req.url==='/'&&req.method==='GET'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(page)}
 const url=new URL(req.url,'http://'+req.headers.host)
 if(url.pathname==='/auth/google/callback'&&req.method==='GET'){operation='googleCallback'
      const result=await googleReturnPage(accountEnv,url,receivedAt,failure)
      res.writeHead(result.status,result.headers);return res.end(result.body)
    }
    const reject=(code=400)=>{res.writeHead(code);res.end()}
 if(req.url==='/privacy'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});return res.end("<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>TVA-Fit 개인정보처리방침</title><style>body{background:#121210;color:#F2F0E6;max-width:650px;margin:30px auto;padding:20px;font:16px/1.7 system-ui}a{color:#FF9E1B}</style><h1>TVA-Fit 개인정보처리방침</h1><p>TVA-Fit은 친구와 운동 기록을 공유하고 상호 인증하는 서비스입니다.</p><h2>수집 및 이용</h2><p>Google 로그인 시 고유 계정 식별자와 기본 프로필 이름을 사용해 계정을 식별하고 기록을 복구합니다. Google이 확인한 이메일 주소를 저장하고, 웹에서 이메일을 처음 확인하면 수신이 기본으로 켜집니다. 수신 중에는 주소와 알림 종류를 발송 서비스 Resend에 전달합니다. 웹 설정에서 언제든 수신을 끌 수 있습니다. Google 비밀번호, Gmail, 연락처, 드라이브에는 접근하지 않습니다. 로그인 토큰은 해시 형태로 저장하고 Google 액세스 토큰은 프로필 확인 후 보관하지 않습니다.</p><p>같은 그룹의 현재 구성원에게 닉네임, 그룹 프로필 사진과 상태명이 표시됩니다. 성별·연 나이·자기소개는 각 항목의 그룹 공개를 선택한 경우에 표시됩니다. 본인 프로필의 성별, 출생연도, 상태명, 자기소개를 저장하며 설정에서 수정하거나 비울 수 있습니다. 사용자가 입력한 닉네임, 그룹 소속, 운동 사진·시간·메모, 소명 자료, 투표, 사진 촬영 시각 및 인증 결과를 보관합니다. 운동 사진과 인증 자료는 참여한 그룹원에게 표시됩니다. 인증용 원본 사진은 촬영 시각 검사 후 저장하지 않습니다.</p><h2>보관 및 공유</h2><p>데이터는 Cloudflare 서버에 저장합니다. 서비스 운영, 인증 및 기록 복구에 사용하며 광고 목적으로 판매하지 않습니다. 그룹 탈퇴 시 기존 인증 및 투표 기록이 보존됩니다.</p><h2>삭제 및 문의</h2><p>계정 또는 개인정보의 삭제 요청은 <a href=\"mailto:prism9411@gmail.com\">운영자 이메일</a>로 접수할 수 있습니다. 운영자는 본인 확인 후 삭제 요청을 처리합니다. 공유한 운동 기록과 투표 내역의 처리 범위도 문의할 수 있습니다.</p><p><a href=\"/\">TVA-Fit 홈</a></p></html>")}
 if(req.url==='/api/time'&&req.method==='GET'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({serverTime:receivedAt}))}
 if(req.url==='/photo-check.js'&&req.method==='GET'){res.setHeader('Content-Type','text/javascript;charset=utf-8');return res.end(photoClientScript())}
 if(req.url==='/heic2any-0.0.4.min.js'&&req.method==='GET'){res.setHeader('Content-Type','text/javascript;charset=utf-8');res.setHeader('Cache-Control','public,max-age=31536000,immutable');return res.end(heicDecoder)}
 if(req.url!='/api'||req.method!='POST')return reject(404)
 const contentType=req.headers['content-type']||''
 const multipart=contentType.startsWith('multipart/form-data;')
 if(multipart)operation='reviewSubmit'
    if(!multipart&&contentType!=='application/json')return reject(415)
 try{
  const limit=multipart?MAX_MULTIPART_BYTES:req.headers['x-photo-batch']==='solo'?3700000:1500000
  let size=0,parts=[]
  for await(const part of req){if((size+=part.length)>limit){failure(413,'photo_too_large');res.writeHead(413,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'photo_too_large'}))}parts.push(part)}
  const bytes=Buffer.concat(parts)
  const data=multipart?await parsePhotoSubmission(bytes,contentType):JSON.parse(bytes)
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('invalid_request')
  if(!multipart&&bytes.length>1500000&&data.action!=='soloAdd')return reject(413)
      parsed=true;operation=data.action
      const {room,token,action,id,name,kind,minutes,note,image,code}=data
  const send=result=>{const id=failure(result.status,result.body?.error);if(id)res.setHeader('X-Request-ID',id);res.writeHead(result.status,{'Content-Type':'application/json'});return res.end(JSON.stringify(result.body))}
  if(typeof action==='string'&&action.startsWith('account'))return send(await accountAction(accountEnv,data,url.origin,receivedAt))
  const identity=await accountIdentity(reviewDb,data,receivedAt)
  if(!identity)return send({status:401,body:{error:'login_required'}})
  const author=identity.member
  if(['inboxCount','inboxList','inboxRead','inboxReadAll'].includes(action))return send(await handleInbox(reviewDb,author,data,receivedAt))
  const today=new Date(receivedAt+9*3600000).toISOString().slice(0,10)
  if(['userMode','weeklyTimeline','personalStats','recordHistory','recordEvidence','soloAdd','groupConsolidate'].includes(action))return send(await modeAction(reviewDb,identity,data,receivedAt,googleReady(accountEnv)))
  if(['groupList','groupDirectory','groupMembers','groupLeave','groupRename','groupTransfer'].includes(action))return send(await groupAction(reviewDb,author,data,receivedAt))
  if(action==='reviewLeave')return send(await groupAction(reviewDb,author,{...data,action:'groupLeave'},receivedAt))
  if(typeof action==='string'&&action.startsWith('review')){const denied=await guardGroupReview(reviewDb,author,data,receivedAt);if(denied)return send(denied);
   const result=await handleReview(reviewDb,author,data,receivedAt)
   return send(result)
  }
  if(action==='createGroup'||action==='joinGroup'){

   const actor=createHash('sha256').update(req.socket.remoteAddress||'unknown').digest('hex')
   const window=Math.floor(Date.now()/600000)
   const limit=db.prepare('INSERT INTO group_attempts VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END,window=excluded.window RETURNING attempts').get(actor,window)
   if(limit.attempts>10)return reject(429)
   if(action==='createGroup')return send(await createGroup(reviewDb,author,data,receivedAt))
   const json=async value=>{
    const denied=await ensureSingleGroup(reviewDb,author,value.room,receivedAt);if(denied)return send(denied)
    db.prepare('INSERT OR IGNORE INTO group_settings(room,name,owner) VALUES(?,?,?)').run(value.room,'그룹 '+value.code,null)
    db.prepare('UPDATE group_settings SET owner=? WHERE room=? AND owner IS NULL').run(author,value.room)
     const result=await handleReview(reviewDb,author,{action:'reviewEnroll',room:value.room,code:value.code,nickname:typeof data.nickname==='string'?data.nickname:''})
    res.writeHead(result.status,{'Content-Type':'application/json'})
    res.end(JSON.stringify(result.status===200?value:result.body))
   }
   if(action==='joinGroup'){
    if(typeof code!=='string'||!/^[0-9]{6}$/.test(code))return reject()
    const found=db.prepare('SELECT code,room FROM groups WHERE code=?').get(code)
    return found?json(found):reject(404)
   }
  }
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return reject()
  const knownGroup=db.prepare('SELECT 1 FROM groups WHERE room=?').get(room)
  if(knownGroup&&!db.prepare('SELECT 1 FROM review_memberships WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?) LIMIT 1').get(room,author,today))return send({status:403,body:{error:'not_enrolled'}})
  if(knownGroup&&(action==='add'||action==='heart'))return send({status:409,body:{error:'use_review'}})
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
 }catch(error){
    const code=parsed?'internal_error':['photo_missing','photo_too_large','invalid_submission'].includes(error?.message)?error.message:'invalid_request'
    const status=parsed?500:400
    const id=failure(status,code)
    if(id)res.setHeader('X-Request-ID',id);res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify({error:code}))
  }
})
if(import.meta.main){
 let closing=false
 async function closeDueReviews(){
  if(closing)return
  closing=true
  try{const now=Date.now();await finalizeDueReviews(reviewDb,now);await collectNexusEvents(reviewDb,now)}catch(error){logFailure('finalizeDueReviews',500,'internal_error',process.env,reviewDb)}
  finally{closing=false}
 }
 void closeDueReviews()
 setInterval(closeDueReviews,60000).unref()
 setInterval(()=>sendNoticeMail(reviewDb,accountEnv).catch(()=>console.error('notice.email batch_failed')),300000).unref()
}
if(import.meta.main)server.listen(Number(process.env.PORT||3210),process.env.HOST||'127.0.0.1',()=>console.log('TVA-Fit 서버 실행 중',server.address()))
