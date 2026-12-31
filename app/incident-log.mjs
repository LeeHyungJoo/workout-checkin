const operations=new Map([
  ['accountStart','login.start'],['accountPoll','login.poll'],['googleCallback','login.callback'],
  ['reviewVote','review.vote'],['reviewSubmit','record.submit'],['reviewPrepareAttachment','record.submit'],['reviewEdit','record.edit'],['soloAdd','record.solo'],
  ['finalizeDueReviews','review.finalize']
])
const expected=new Set(('login_cancelled login_expired login_required invalid_token invalid_request account_already_linked legacy_history_conflict invalid_vote voting_closed no_reviewable_submission not_in_daily_roster invalid_record invalid_submission submission_closed already_submitted attachments_changed submission_changed no_valid_attachments invalid_day invalid_room not_enrolled choose_group group_review_required photo_missing photo_type photo_too_large photo_too_old photo_before_start workout_not_open photo_future photo_no_exif photo_invalid_exif').split(' '))
const incidents=new Set(['google_not_configured','google_exchange_failed','internal_error'])

export function logFailure(action,status,reason,env,db,background){
  const operation=operations.get(action)
  if(!operation||status<400)return
  const code=incidents.has(reason)||expected.has(reason)?reason:'request_failed'
  const severe=status>=500||incidents.has(code)
  const time=new Date()
  const event={time:time.toISOString(),level:severe?'error':'warn',operation,status,code,id:crypto.randomUUID()}
  console[severe?'error':'warn'](JSON.stringify(event))
  if(severe&&env.INCIDENT_GITHUB_TOKEN&&env.INCIDENT_GITHUB_REPO){
    const task=reportIssue(event,env,db).catch(()=>{
      console.error(JSON.stringify({operation:'github.issue',code:'delivery_failed',id:event.id}))
    })
    if(background)background(task)
  }
  return event.id
}
async function reportIssue(event,env,db){
  const repo=env.INCIDENT_GITHUB_REPO
  if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('invalid_repository')
  const day=new Date(Date.parse(event.time)+9*3600000).toISOString().slice(0,10)
  const claim=await db.prepare('INSERT OR IGNORE INTO incident_reports(day,operation) VALUES(?,?)').bind(day,event.operation).run()
  if(!claim.meta.changes)return
  const response=await fetch('https://api.github.com/repos/'+repo+'/issues',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{Authorization:'Bearer '+env.INCIDENT_GITHUB_TOKEN,'User-Agent':'TVA-Fit','Content-Type':'application/json',Accept:'application/vnd.github+json'},
    body:JSON.stringify({title:'[TVA-Fit] '+day+' '+event.operation,body:'오류 코드 '+event.code+'\nHTTP '+event.status+'\n발생 시각(UTC) '+event.time+'\n로그 ID '+event.id})
  })
  if(!response.ok)throw Error('issue_failed')
}
