const subjects={
  workout:'그룹원의 운동 기록이 도착했습니다.',
  excuse:'그룹원의 쉬는 날 소명이 도착했습니다.',
  '운동 완료_인정':'운동 인증이 완료되었습니다.',
  '운동 완료_미인정':'운동 기록이 인증되지 않았습니다.',
  '운동 미수행_인정':'쉬는 날 소명이 인정되었습니다.',
  '운동 미수행_미인정':'쉬는 날 소명이 인정되지 않았습니다.'
}
export const mailReady=env=>Boolean(env.GMAIL_NOTICE_SECRET&&/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(env.GMAIL_NOTICE_URL||''))
export async function sendNoticeMail(db,env,send=fetch,clock=Date.now){
  await db.prepare("DELETE FROM notice_mail WHERE expires_at<=? OR (expires_at IS NULL AND kind IN ('workout','excuse'))").bind(clock()).run()
  if(!mailReady(env))return
  for(let i=0;i<8;i++){
    const now=clock()
    // Claim one delivery. A crashed worker's lease expires before the next batch.
    const row=await db.prepare(`UPDATE notice_mail SET next_attempt=?,attempts=attempts+1,
      first_attempt=COALESCE(first_attempt,?) WHERE id=(
        SELECT id FROM notice_mail WHERE next_attempt<=? ORDER BY next_attempt,rowid LIMIT 1)
      RETURNING id,member,kind,first_attempt,attempts,expires_at`).bind(now+120000,now,now).first()
    if(!row)return
    const remove=()=>db.prepare('DELETE FROM notice_mail WHERE id=? AND attempts=?').bind(row.id,row.attempts).run()
    // Keep the existing delivery lifetime shorter than the Gmail relay's duplicate history.
    if(now-row.first_attempt>=23*3600000){console.warn('notice.email expired');await remove();continue}
    const recipient=await db.prepare(`SELECT e.address FROM account_email e JOIN notice_mail n ON n.member=e.member
      WHERE n.id=? AND e.enabled=1`).bind(row.id).first()
    if(!recipient||(row.expires_at!==null&&clock()>=row.expires_at)){await remove();continue}
    const subject=subjects[row.kind]
    if(!subject){console.error('notice.email unknown_kind');await remove();continue}
    let status=0
    try{
      const signal=AbortSignal.timeout(20000)
      let response=await send(env.GMAIL_NOTICE_URL,{method:'POST',redirect:'manual',signal,
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({secret:env.GMAIL_NOTICE_SECRET,id:row.id,to:recipient.address,kind:row.kind})})
      if(response.status===302||response.status===303){
        const location=new URL(response.headers.get('Location'))
        if(location.origin!=='https://script.googleusercontent.com')throw new Error('unexpected redirect')
        response=await send(location.href,{method:'GET',redirect:'error',signal})
      }
      status=response.status
      if(response.ok){
        const result=await response.json()
        status=result.ok===true?200:result.code==='invalid'?400:result.code==='unauthorized'?403:503
      }
    }catch{status=0 /* Network errors may follow provider acceptance. Reuse the delivery key. */ }
    if(status>=200&&status<300){await remove();continue}
    console.warn('notice.email delivery_failed',status)
    if(status===422||status===400){await remove();continue}
    const delay=Math.min(3600000,300000*2**Math.min(row.attempts-1,4))
    await db.prepare('UPDATE notice_mail SET next_attempt=? WHERE id=? AND attempts=?').bind(now+delay,row.id,row.attempts).run()
    return
  }
}
