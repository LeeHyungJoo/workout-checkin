import {mailReady} from './notice-mail.mjs'
import {handleReview} from './review.mjs'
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
  if(data.action==='accountInfo'||data.action==='accountEmailPreference'){
    if(data.action==='accountEmailPreference'){
      if(typeof data.enabled!=='boolean')return bad(400,'invalid_request')
      if(data.enabled&&!mailReady(env))return bad(503,'email_not_configured')
      const result=await sql(db,"UPDATE account_email SET enabled=? WHERE member=? AND (address<>'' OR ?=0)",Number(data.enabled),identity.member,Number(data.enabled)).run()
      if(data.enabled&&!result.meta.changes)return bad(409,'email_verification_required')
    }
    const pref=await sql(db,'SELECT address,enabled FROM account_email WHERE member=?',identity.member).first()
    return good({linked:identity.linked,nickname:identity.nickname||'',available:googleReady(env),legacy:false,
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
    await sql(db,'UPDATE review_memberships SET nickname=? WHERE member=? AND (left_day IS NULL OR left_day>?)',value,identity.member,dayKst(now)).run()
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
  const membership=await sql(db,'SELECT joined_day,left_day FROM review_memberships WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?) ORDER BY joined_day DESC LIMIT 1',room,member,today).first()
  if(!membership)return bad(403,'not_enrolled')
  const group=await sql(db,'SELECT * FROM group_settings WHERE room=?',room).first()
  if(data.action==='groupMembers'){
    const {results}=await sql(db,'SELECT member,nickname FROM review_memberships WHERE room=? AND (left_day IS NULL OR left_day>?) ORDER BY joined_day,nickname',room,today).all()
    return good({members:results.map(m=>({...m,mine:m.member===member,owner:m.member===group?.owner}))})
  }
  if(data.action==='groupLeave'){
    if(group?.owner===member){
      const other=await sql(db,'SELECT 1 FROM review_memberships WHERE room=? AND member<>? AND (left_day IS NULL OR left_day>?) LIMIT 1',room,member,today).first()
      if(other)return bad(409,'transfer_required')
      await sql(db,'UPDATE group_settings SET owner=NULL WHERE room=? AND owner=?',room,member).run()
    }
    return handleReview(db,member,{action:'reviewLeave',room},now)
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
    await sql(db,'UPDATE group_settings SET owner=? WHERE room=? AND owner=?',data.target,room,member).run()
    return good()
  }
  return bad(400,'invalid_action')
}
