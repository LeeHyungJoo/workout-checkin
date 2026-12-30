import {mailReady} from './notice-mail.mjs'
const sql=(db,query,...args)=>db.prepare(query).bind(...args)
const good=(body={})=>({status:200,body})
const bad=(status,error)=>({status,body:{error}})
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
const secret=()=>hex(crypto.getRandomValues(new Uint8Array(32)))
export const digestAccount=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))))
const validToken=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value)
const validSecret=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const nickname=value=>typeof value==='string'?value.trim().slice(0,16):''
const dayKst=now=>new Date(now+9*3600000).toISOString().slice(0,10)
const callbackPath='/auth/google/callback'
export const googleReady=env=>Boolean(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET)

export async function accountIdentity(db,data,now){
  if(validSecret(data.session)){
    const account=await sql(db,'SELECT u.member,u.nickname FROM account_sessions s JOIN account_users u ON u.member=s.member WHERE s.digest=? AND s.expires_at>?',await digestAccount(data.session),now).first()
    return account?{...account,linked:true}:null
  }
  return null
}
export async function accountAction(env,data,origin,now){
  const db=env.DB
  if(data.action==='accountStart'){
    if(!googleReady(env))return bad(503,'google_not_configured')
    if(!validToken(data.token))return bad(400,'invalid_token')
    const web=data.platform==='web'
    const state=secret(),proof=secret(),member=await digestAccount(data.token)
    await db.batch([
      sql(db,'DELETE FROM account_login WHERE expires_at<=?',now),
      sql(db,'INSERT INTO account_login(state,proof,legacy_member,nickname,expires_at) VALUES(?,?,?,?,?)',state,await digestAccount(proof),member,nickname(data.nickname),now+600000),
      ...(web?[sql(db,'INSERT INTO web_email_logins(state) VALUES(?)',state)]:[])
    ])
    const url=new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:origin+callbackPath,response_type:'code',scope:web?'openid profile email':'openid profile',state,prompt:'select_account'}).toString()
    return good({url:url.href,state,proof})
  }
  if(data.action==='accountPoll'){
    if(!validSecret(data.state)||!validSecret(data.proof)||!validToken(data.token))return bad(400,'invalid_request')
    const row=await sql(db,'SELECT * FROM account_login WHERE state=? AND proof=? AND legacy_member=? AND expires_at>?',data.state,await digestAccount(data.proof),await digestAccount(data.token),now).first()
    if(!row)return bad(410,'login_expired')
    if(row.error)return bad(409,row.error)
    if(!row.member)return good({pending:true})
    const session=secret()
    // Consume the login intent and issue a session atomically. Only one poll can succeed.
    const sessionDigest=await digestAccount(session)
    const results=await db.batch([
      sql(db,'INSERT INTO account_sessions(digest,member,expires_at) SELECT ?,member,? FROM account_login WHERE state=? AND proof=? AND member IS NOT NULL AND expires_at>?',sessionDigest,now+90*86400000,row.state,row.proof,now),
      sql(db,'DELETE FROM account_login WHERE state=? AND proof=?',row.state,row.proof)
    ])
    if(!(results[0].meta?.changes??results[0].changes))return bad(410,'login_expired')
    return good({session})
  }
  const identity=await accountIdentity(db,data,now)
  if(!identity)return bad(401,'login_required')
  const currentYear=Number(dayKst(now).slice(0,4))
  if(data.action==='accountSaveProfile'){
    const {gender,birthYear,statusName,bio}=data
    if(!['','male','female','other'].includes(gender)||
      (birthYear!==null&&!Number.isInteger(birthYear))||
      typeof statusName!=='string'||statusName.length>40||typeof bio!=='string'||bio.length>200)return bad(400,'invalid_profile')
    if(birthYear!==null&&(birthYear<1950||birthYear>2025)){
      const prior=await sql(db,'SELECT birth_year FROM account_profiles WHERE member=?',identity.member).first()
      if(prior?.birth_year!==birthYear)return bad(400,'invalid_profile')
    }
    const writes=[sql(db,`INSERT INTO account_profiles(member,gender,birth_year,status_name,bio) VALUES(?,?,?,?,?)
      ON CONFLICT(member) DO UPDATE SET gender=excluded.gender,birth_year=excluded.birth_year,
      status_name=excluded.status_name,bio=excluded.bio`,identity.member,gender,birthYear,statusName.trim(),bio.trim())]
    if(data.groupProfile!==undefined){
      const {photo,shareDetails}=data.groupProfile??{}
      if(typeof shareDetails!=='boolean'||typeof photo!=='string'||photo.length>32000||
        (photo!==''&&!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(photo)))return bad(400,'invalid_profile')
      writes.push(sql(db,`INSERT INTO group_profile_settings(member,photo,share_details) VALUES(?,?,?)
        ON CONFLICT(member) DO UPDATE SET photo=excluded.photo,share_details=excluded.share_details`,
        identity.member,photo,Number(shareDetails)))
      const {shareAge=shareDetails,shareGender=shareDetails}=data.groupProfile
      if(typeof shareAge!=='boolean'||typeof shareGender!=='boolean')return bad(400,'invalid_profile')
      writes.push(sql(db,`INSERT INTO profile_visibility(member,share_age,share_gender) VALUES(?,?,?)
        ON CONFLICT(member) DO UPDATE SET share_age=excluded.share_age,share_gender=excluded.share_gender`,
        identity.member,Number(shareAge),Number(shareGender)))
    }
    await db.batch(writes)
    return good()
  }
  if(data.action==='accountInfo'||data.action==='accountEmailPreference'){
    if(data.action==='accountEmailPreference'){
      if(typeof data.enabled!=='boolean')return bad(400,'invalid_request')
      if(data.enabled&&!mailReady(env))return bad(503,'email_not_configured')
      const result=await sql(db,"UPDATE account_email SET enabled=? WHERE member=? AND (address<>'' OR ?=0)",Number(data.enabled),identity.member,Number(data.enabled)).run()
      if(data.enabled&&!result.meta.changes)return bad(409,'email_verification_required')
    }
    const pref=await sql(db,'SELECT address,enabled FROM account_email WHERE member=?',identity.member).first()
    const profile=await sql(db,'SELECT gender,birth_year AS birthYear,status_name AS statusName,bio FROM account_profiles WHERE member=?',identity.member).first()
    const sharing=await sql(db,'SELECT photo,share_details FROM group_profile_settings WHERE member=?',identity.member).first()
    const visibility=await sql(db,'SELECT share_age,share_gender FROM profile_visibility WHERE member=?',identity.member).first()
    return good({needsProfileSetup:!profile,groupProfile:{photo:sharing?.photo||'',shareDetails:!!sharing?.share_details,
      shareAge:!!(visibility?.share_age??sharing?.share_details??!profile),shareGender:!!(visibility?.share_gender??sharing?.share_details??!profile)},
      profile:profile??{gender:'male',birthYear:1994,statusName:'',bio:''},currentYear,linked:identity.linked,nickname:identity.nickname||'',available:googleReady(env),legacy:false,
      email:pref?.address||'',emailEnabled:Boolean(pref?.enabled),emailAvailable:mailReady(env)})
  }
  if(data.action==='accountLogout'){
    if(identity.linked)await sql(db,'DELETE FROM account_sessions WHERE digest=?',await digestAccount(data.session)).run()
    return good()
  }
  if(data.action==='accountNickname'){
    const value=nickname(data.nickname)
    if(!value)return bad(400,'invalid_nickname')
    if(identity.linked)await sql(db,'UPDATE account_users SET nickname=? WHERE member=?',value,identity.member).run()
    await sql(db,'UPDATE review_memberships SET nickname=? WHERE member=? AND (left_day IS NULL OR (left_day>? AND left_day>joined_day))',value,identity.member,dayKst(now)).run()
    return good()
  }
  return bad(400,'invalid_action')
}
export async function googleCallback(env,url,now,fetchGoogle=fetch,onFailure=()=>{}){
  const db=env.DB
  const state=url.searchParams.get('state')
  const fail=async reason=>{onFailure(reason);await sql(db,'UPDATE account_login SET error=? WHERE state=? AND member IS NULL',reason,state).run();return false}
  if(!googleReady(env)||!validSecret(state))return false
  const row=await sql(db,'SELECT * FROM account_login WHERE state=? AND expires_at>? AND member IS NULL AND error IS NULL',state,now).first()
  if(!row)return false
  if(url.searchParams.has('error')||!url.searchParams.get('code'))return fail('login_cancelled')
  try{
    const exchange=await fetchGoogle('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:url.searchParams.get('code'),client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:url.origin+callbackPath,grant_type:'authorization_code'})})
    if(!exchange.ok)return fail('google_exchange_failed')
    const tokens=await exchange.json()
    if(typeof tokens.access_token!=='string')return fail('google_exchange_failed')
    const profile=await fetchGoogle('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+tokens.access_token}})
    if(!profile.ok)return fail('google_exchange_failed')
    const info=await profile.json()
    if(typeof info.sub!=='string'||!info.sub)return fail('google_exchange_failed')
    let account=await sql(db,'SELECT member FROM account_users WHERE google_sub=?',info.sub).first()
    if(!account){
      await sql(db,'INSERT OR IGNORE INTO account_users(member,google_sub,nickname,created_at) VALUES(?,?,?,?)',secret(),info.sub,row.nickname||nickname(info.name)||'그룹원',now).run()
      account=await sql(db,'SELECT member FROM account_users WHERE google_sub=?',info.sub).first()
      if(!account)return fail('google_exchange_failed')
    }
    // Only the authenticated Google userinfo response may supply the delivery address.
    const web=await sql(db,'SELECT state FROM web_email_logins WHERE state=?',state).first()
    const address=typeof info.email==='string'&&info.email_verified===true&&/^[^\s@]+@[^\s@]+$/.test(info.email)?info.email:null
    await db.batch([
      ...(web?[address?sql(db,`INSERT INTO account_email(member,address,enabled) VALUES(?,?,1)
        ON CONFLICT(member) DO UPDATE SET address=excluded.address`,account.member,address)
        :sql(db,"UPDATE account_email SET address='' WHERE member=?",account.member)]:[]),
      sql(db,'UPDATE account_login SET member=? WHERE state=? AND error IS NULL',account.member,state)
    ])
    return true
  }catch{return fail('google_exchange_failed')}
}
export async function googleReturnPage(env,url,now,onFailure,fetchGoogle=fetch){
  const state=url.searchParams.get('state')
  const intent=validSecret(state)&&await sql(env.DB,`SELECT EXISTS(SELECT 1 FROM web_email_logins w
    WHERE w.state=l.state) AS web FROM account_login l WHERE l.state=?`,state).first()
  let reason='login_expired',success=false
  try{success=await googleCallback(env,url,now,fetchGoogle,code=>{reason=code})}
  catch{reason='internal_error'}
  if(!success)onFailure(reason==='internal_error'?500:400,reason)
  if(!intent||intent.web){
    const fragment=new URLSearchParams({login:success?'complete':reason,state:validSecret(state)?state:''})
    return {status:303,headers:{Location:'/#'+fragment,'Referrer-Policy':'no-referrer'},body:''}
  }
  const title=success?'Google 인증을 완료했습니다':reason==='login_cancelled'?'로그인을 취소했습니다':'로그인을 다시 시도해 주세요'
  return {status:success?200:400,headers:{'Content-Type':'text/html;charset=utf-8','Referrer-Policy':'no-referrer'},
    body:`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TVA-Fit 로그인</title>
    <body style="font:17px system-ui;background:#121210;color:#f2f0e6;padding:24px"><main style="max-width:28rem;margin:10vh auto"><h1 style="font-size:24px">${title}</h1>
    <a href="intent://login-return#Intent;scheme=tvafit;package=kr.oww.workout;end" style="display:inline-block;padding:12px 18px;background:#ff9e1b;color:#171510;border-radius:10px;text-decoration:none">TVA-Fit으로 돌아가기</a>
    <p>버튼으로 열리지 않으면 최근 앱에서 TVA-Fit을 선택하세요.</p></main></body></html>`}
}
export async function groupList(db,member,today){
  const {results}=await sql(db,`SELECT g.room,g.code,COALESCE(s.name,'그룹 '||g.code) AS name,s.owner,
    m.joined_day AS joinedDay,m.left_day AS leftDay
    FROM groups g JOIN review_memberships m ON m.room=g.room
    LEFT JOIN group_settings s ON s.room=g.room
    WHERE m.member=? AND (m.left_day IS NULL OR (m.left_day>? AND m.left_day>m.joined_day))
    ORDER BY m.joined_day DESC,g.code`,member,today).all()
  return results.map(({owner,...group})=>({...group,owner:owner===member}))
}
export async function groupAction(db,member,data,now){
  const today=dayKst(now)
  if(data.action==='groupList')return good({groups:await groupList(db,member,today)})
  const {room}=data
  if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return bad(400,'invalid_room')
  if(data.action==='groupDirectory'){
    const active=`m.room=? AND (m.left_day IS NULL OR (m.left_day>? AND m.left_day>m.joined_day))`
    const requester=await sql(db,`SELECT 1 FROM review_memberships m WHERE ${active} AND m.member=?`,room,today,member).first()
    if(!requester)return bad(403,'not_enrolled')
    if(data.countOnly)return good(await sql(db,`SELECT COUNT(DISTINCT m.member) AS count FROM review_memberships m WHERE ${active}`,room,today).first())
    const detail=typeof data.target==='string'
    const {results}=await sql(db,`SELECT m.member,COALESCE(NULLIF(u.nickname,''),m.nickname) AS nickname,
      m.member=? AS mine,m.member=s.owner AS owner,COALESCE(p.status_name,'') AS statusName,COALESCE(g.photo,'') AS photo
      ${detail?',p.gender,p.birth_year AS birthYear,p.bio,g.share_details AS shared,COALESCE(v.share_age,g.share_details) AS shareAge,COALESCE(v.share_gender,g.share_details) AS shareGender':''}
      FROM review_memberships m LEFT JOIN account_users u ON u.member=m.member
      LEFT JOIN group_settings s ON s.room=m.room LEFT JOIN account_profiles p ON p.member=m.member
      LEFT JOIN group_profile_settings g ON g.member=m.member
      ${detail?'LEFT JOIN profile_visibility v ON v.member=m.member':''}
      WHERE ${active} AND EXISTS(SELECT 1 FROM review_memberships viewer WHERE viewer.room=m.room
        AND viewer.member=? AND (viewer.left_day IS NULL OR (viewer.left_day>? AND viewer.left_day>viewer.joined_day)))
      ${detail?'AND m.member=?':''} GROUP BY m.member ORDER BY mine DESC,nickname,m.member`,
      member,room,today,member,today,...(detail?[data.target]:[])).all()
    if(!detail)return good({members:results})
    if(!results.length)return bad(404,'invalid_member')
    const {birthYear,gender,bio,shared,shareAge,shareGender,...summary}=results[0]
    return good({profile:{...summary,...(summary.mine||shareGender?{gender}:{}),
      ...(summary.mine||shareAge?{age:birthYear?Number(today.slice(0,4))-birthYear:null}:{}),
      ...(summary.mine||shared?{bio}:{})}})
  }
  const membership=await sql(db,'SELECT joined_day,left_day FROM review_memberships WHERE room=? AND member=? AND (left_day IS NULL OR (left_day>? AND left_day>joined_day)) ORDER BY joined_day DESC LIMIT 1',room,member,today).first()
  if(!membership)return bad(403,'not_enrolled')
  const group=await sql(db,'SELECT * FROM group_settings WHERE room=?',room).first()
  if(data.action==='groupMembers'){
    const {results}=await sql(db,'SELECT member,nickname FROM review_memberships WHERE room=? AND (left_day IS NULL OR (left_day>? AND left_day>joined_day)) ORDER BY joined_day,nickname',room,today).all()
    return good({members:results.map(m=>({...m,mine:m.member===member,owner:m.member===group?.owner}))})
  }
  if(data.action==='groupLeave'){
    const effectiveDay=dayKst(now+86400000)
    const [,left]=await db.batch([
      sql(db,`UPDATE group_settings SET owner=NULL WHERE room=? AND owner=?
        AND NOT EXISTS(SELECT 1 FROM review_memberships WHERE room=? AND member<>?
          AND (left_day IS NULL OR (left_day>? AND left_day>joined_day)))`,room,member,room,member,today),
      sql(db,`UPDATE review_memberships SET left_day=MAX(joined_day,?)
        WHERE room=? AND member=? AND joined_day=? AND (left_day IS NULL OR left_day>?)
        AND NOT EXISTS(SELECT 1 FROM group_settings WHERE room=? AND owner=?)`,
        effectiveDay,room,member,membership.joined_day,today,room,member)
    ])
    return (left.meta?.changes??left.changes)?good({effectiveDay}):bad(409,'transfer_required')
  }
  if(group?.owner!==member)return bad(403,'owner_required')
  if(data.action==='groupRename'){
    const name=typeof data.name==='string'?data.name.trim():''
    if(!name||name.length>30)return bad(400,'invalid_group_name')
    await sql(db,'UPDATE group_settings SET name=? WHERE room=? AND owner=?',name,room,member).run()
    return good()
  }
  if(data.action==='groupTransfer'){
    if(data.target===member)return bad(400,'invalid_member')
    const target=await sql(db,'SELECT 1 FROM review_memberships WHERE room=? AND member=? AND left_day IS NULL',room,data.target).first()
    if(!target)return bad(400,'invalid_member')
    const changed=await sql(db,`UPDATE group_settings SET owner=? WHERE room=? AND owner=?
      AND EXISTS(SELECT 1 FROM review_memberships WHERE room=? AND member=? AND left_day IS NULL)`,data.target,room,member,room,data.target).run()
    if(!changed.meta.changes)return bad(409,'invalid_member')
    return good()
  }
  return bad(400,'invalid_action')
}
