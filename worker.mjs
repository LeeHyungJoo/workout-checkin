import {logFailure} from './incident-log.mjs'
import {modeAction,guardGroupReview,ensureSingleGroup} from './mode.mjs'
import page from './index.html'
import mascotIcon from './tva-fit-icon.png'
import {accountIdentity,accountAction,googleCallback,groupAction,groupList,googleReady} from './accounts.mjs'
import {handleInbox,handleReview,finalizeDueReviews} from './review.mjs'
import {photoClientScript,parsePhotoSubmission,MAX_MULTIPART_BYTES} from './photo-auth.mjs'
export default {
  async scheduled(event,env,ctx){ctx.waitUntil(finalizeDueReviews(env.DB,event.scheduledTime).catch(error=>{logFailure('finalizeDueReviews',500,'internal_error',env,env.DB,task=>ctx.waitUntil(task));throw error}))},
  async fetch(request, env, ctx) {
    const receivedAt=Date.now()
    let operation='',parsed=false
    const failure=(status,reason)=>logFailure(operation,status,reason,env,env.DB,task=>ctx?.waitUntil(task))
    const headers = {'Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'}
    const response = (status, body=null, type='text/plain') => new Response(body,{status,headers:{...headers,'Content-Type':type}})
    const url = new URL(request.url)
    if(url.pathname==='/tva-fit-icon.png'&&request.method==='GET')return response(200,mascotIcon,'image/png')
    if (url.pathname==='/' && request.method==='GET') return response(200,page,'text/html;charset=utf-8')
    if(url.pathname==='/auth/google/callback'&&request.method==='GET'){
      operation='googleCallback';let success,callbackCode='request_failed'
      try{success=await googleCallback(env,url,receivedAt,fetch,reason=>{callbackCode=reason})}catch{failure(500,'internal_error');return response(500,'로그인 실패')}
      if(!success)failure(400,callbackCode);
      return response(success?200:400,'<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#121210;color:#F2F0E6;font:18px system-ui;padding:30px"><h2>'+ (success?'로그인 완료':'로그인 실패')+'</h2><p>TVA-Fit 앱으로 돌아가세요.</p></body></html>','text/html;charset=utf-8')
    }
    if(url.pathname==='/privacy'&&request.method==='GET')return response(200,"<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>TVA-Fit 개인정보처리방침</title><style>body{background:#121210;color:#F2F0E6;max-width:650px;margin:30px auto;padding:20px;font:16px/1.7 system-ui}a{color:#FF9E1B}</style><h1>TVA-Fit 개인정보처리방침</h1><p>TVA-Fit은 친구와 운동 기록을 공유하고 상호 인증하는 서비스입니다.</p><h2>수집 및 이용</h2><p>Google 로그인 시 고유 계정 식별자와 기본 프로필 이름을 사용해 계정을 식별하고 기록을 복구합니다. Google 비밀번호, Gmail, 연락처, 드라이브에는 접근하지 않습니다. 로그인 토큰은 해시 형태로 저장하고 Google 액세스 토큰은 프로필 확인 후 보관하지 않습니다.</p><p>사용자가 입력한 닉네임, 그룹 소속, 운동 사진·시간·메모, 소명 자료, 투표, 사진 촬영 시각 및 인증 결과를 보관합니다. 운동 사진과 인증 자료는 참여한 그룹원에게 표시됩니다. 인증용 원본 사진은 촬영 시각 검사 후 저장하지 않습니다.</p><h2>보관 및 공유</h2><p>데이터는 Cloudflare 서버에 저장합니다. 서비스 운영, 인증 및 기록 복구에 사용하며 광고 목적으로 판매하지 않습니다. 그룹 탈퇴 시 기존 인증 및 투표 기록이 보존됩니다.</p><h2>삭제 및 문의</h2><p>계정 또는 개인정보의 삭제 요청은 <a href=\"mailto:prism9411@gmail.com\">운영자 이메일</a>로 접수할 수 있습니다. 운영자는 본인 확인 후 삭제 요청을 처리합니다. 공유한 운동 기록과 투표 내역의 처리 범위도 문의할 수 있습니다.</p><p><a href=\"/\">TVA-Fit 홈</a></p></html>",'text/html;charset=utf-8')
    if(url.pathname==='/api/time'&&request.method==='GET')return response(200,JSON.stringify({serverTime:receivedAt}),'application/json')
    if(url.pathname==='/photo-check.js'&&request.method==='GET')return response(200,photoClientScript(),'text/javascript;charset=utf-8')
    if(url.pathname!=='/api'||request.method!=='POST')return response(404)
    const contentType=request.headers.get('Content-Type')||''
    const multipart=contentType.startsWith('multipart/form-data;')
    if(multipart)operation='reviewSubmit'
    if(!multipart&&contentType!=='application/json')return response(415)
    try {
      const limit=multipart?MAX_MULTIPART_BYTES:1500000
      const length=Number(request.headers.get('Content-Length')||0)
      if(length>limit){failure(413,'photo_too_large');return response(413,JSON.stringify({error:'photo_too_large'}),'application/json')}
      const reader=request.body?.getReader()
      if(!reader)return response(400)
      const chunks=[];let total=0
      while(true){
        const {done,value}=await reader.read()
        if(done)break
        total+=value.length
        if(total>limit){failure(413,'photo_too_large');await reader.cancel();return response(413,JSON.stringify({error:'photo_too_large'}),'application/json')}
        chunks.push(value)
      }
      const bytes=new Uint8Array(total);let offset=0
      for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
      const data=multipart?await parsePhotoSubmission(bytes,contentType):JSON.parse(new TextDecoder().decode(bytes))
      if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('invalid_request')
      parsed=true;operation=data.action
      const {room,token,action,id,name,kind,minutes,note,image,code}=data
      const db=env.DB
      const send=result=>{const id=failure(result.status,result.body?.error);if(id)headers['X-Request-ID']=id;return response(result.status,JSON.stringify(result.body),'application/json')}
      if(typeof action==='string'&&action.startsWith('account'))return send(await accountAction(env,data,url.origin,receivedAt))
      const identity=await accountIdentity(db,data,receivedAt)
      if(!identity)return send({status:401,body:{error:'login_required'}})
      const author=identity.member
  if(['inboxCount','inboxList','inboxRead','inboxReadAll'].includes(action))return send(await handleInbox(db,author,data,receivedAt))
      const today=new Date(receivedAt+9*3600000).toISOString().slice(0,10)
  if(['userMode','weeklyTimeline','recordHistory','recordEvidence','soloAdd','groupConsolidate'].includes(action))return send(await modeAction(db,identity,data,receivedAt,googleReady(env)))
      if(typeof action==='string'&&['groupList','groupMembers','groupLeave','groupRename','groupTransfer'].includes(action))return send(await groupAction(db,author,data,receivedAt))
      if(action==='reviewLeave')return send(await groupAction(db,author,{...data,action:'groupLeave'},receivedAt))
      if(typeof action==="string" && action.startsWith("review")){const denied=await guardGroupReview(db,author,data,receivedAt);if(denied)return send(denied);const result=await handleReview(db,author,data,receivedAt);return send(result)}
      if(action==='createGroup'||action==='joinGroup'){

        const ip = request.headers.get('CF-Connecting-IP')||'unknown'
        const actor=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip))),b=>b.toString(16).padStart(2,'0')).join('')
        const window=Math.floor(Date.now()/600000)
        const limit=await db.prepare('INSERT INTO group_attempts VALUES(?,?,1) ON CONFLICT(actor) DO UPDATE SET attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END,window=excluded.window RETURNING attempts').bind(actor,window).first()
        if(limit.attempts>10)return response(429)
        const active=await groupList(db,author,today)
        const json=async value=>{
          const denied=await ensureSingleGroup(db,author,value.room,receivedAt);if(denied)return send(denied)
          await db.prepare('INSERT OR IGNORE INTO group_settings(room,name,owner) VALUES(?,?,?)').bind(value.room,'그룹 '+value.code,null).run()
          await db.prepare('UPDATE group_settings SET owner=? WHERE room=? AND owner IS NULL').bind(author,value.room).run()
          const result=await handleReview(db,author,{action:'reviewEnroll',room:value.room,code:value.code,nickname:typeof data.nickname==='string'?data.nickname:''})
          return result.status===200?response(200,JSON.stringify(value),'application/json'):response(result.status,JSON.stringify(result.body),'application/json')
        }
        if(action==='joinGroup'){
          if(typeof code!=='string'||!/^[0-9]{6}$/.test(code))return response(400)
          const found=await db.prepare('SELECT code,room FROM groups WHERE code=?').bind(code).first()
          return found?json(found):response(404)
        }
        if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return response(400)
        const denied=await ensureSingleGroup(db,author,room,receivedAt);if(denied)return send(denied)
        const name=typeof data.groupName==='string'?data.groupName.trim().slice(0,30):''
        for(let i=0;i<12;i++){
          const existing=await db.prepare('SELECT code,room FROM groups WHERE room=?').bind(room).first()
          if(existing)return json(existing)
          const generated=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0')
          const inserted=await db.prepare('INSERT OR IGNORE INTO groups VALUES(?,?)').bind(generated,room).run()
          if(inserted.meta.changes){await db.prepare('INSERT INTO group_settings(room,name,owner) VALUES(?,?,?)').bind(room,name||'그룹 '+generated,author).run();return json({code:generated,room})}
        }
        return response(503)
      }
      if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return response(400)
      const membership=await db.prepare('SELECT 1 FROM review_memberships WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?) LIMIT 1').bind(room,author,today).first()
      if(!membership)return send({status:403,body:{error:'not_enrolled'}})
      if(action==='add'||action==='heart')return send({status:409,body:{error:'use_review'}})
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
    }catch(error){
    const code=parsed?'internal_error':['photo_missing','photo_too_large','invalid_submission'].includes(error?.message)?error.message:'invalid_request'
    const status=parsed?500:400
    const id=failure(status,code)
    if(id)headers['X-Request-ID']=id;return response(status,JSON.stringify({error:code}),'application/json')
  }
  }
}
