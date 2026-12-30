const subjects={
  workout:'그룹원의 운동 기록이 도착했습니다.',
  excuse:'그룹원의 쉬는 날 소명이 도착했습니다.',
  '운동 완료_인정':'운동 인증이 완료되었습니다.',
  '운동 완료_미인정':'운동 기록이 인증되지 않았습니다.',
  '운동 미수행_인정':'쉬는 날 소명이 인정되었습니다.',
  '운동 미수행_미인정':'쉬는 날 소명이 인정되지 않았습니다.'
}
export const mailReady=env=>Boolean(env.RESEND_API_KEY&&env.NOTICE_EMAIL_FROM)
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
    // Keep ambiguous retries within the provider's 24-hour idempotency window.
    if(now-row.first_attempt>=23*3600000){console.warn('notice.email expired');await remove();continue}
    const recipient=await db.prepare(`SELECT e.address FROM account_email e JOIN notice_mail n ON n.member=e.member
      WHERE n.id=? AND e.enabled=1`).bind(row.id).first()
    if(!recipient||(row.expires_at!==null&&clock()>=row.expires_at)){await remove();continue}
    const subject=subjects[row.kind]
    if(!subject){console.error('notice.email unknown_kind');await remove();continue}
    let status=0
    try{
      const response=await send('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'tva-notice/'+row.id},
        body:JSON.stringify({from:env.NOTICE_EMAIL_FROM,to:[recipient.address],subject:'[TVA-Fit] '+subject,
          text:subject+'\n\nTVA-Fit 알림함에서 확인하세요.\nhttps://ounwan-workout.prism9411.workers.dev/\n\n이메일 알림은 웹 설정에서 끌 수 있습니다.'})})
      status=response.status
    }catch{ /* Network errors may follow provider acceptance. Reuse the delivery key. */ }
    if(status>=200&&status<300){await remove();continue}
    console.warn('notice.email delivery_failed',status)
    if(status===422||status===400){await remove();continue}
    const delay=Math.min(3600000,300000*2**Math.min(row.attempts-1,4))
    await db.prepare('UPDATE notice_mail SET next_attempt=? WHERE id=? AND attempts=?').bind(now+delay,row.id,row.attempts).run()
    return
  }
}
