import {creditedDays,personalStats,confirmedNexus,timelineWindow} from './personal-stats.mjs'
import {groupList} from './accounts.mjs'
import {finalizeRange,handleReview,koreanDay,expandReviewEvidence} from './review.mjs'
const modeSql=(db,query,...args)=>db.prepare(query).bind(...args)
const modeOk=(body={})=>({status:200,body})
const modeError=(status,error)=>({status,body:{error}})
const tomorrowMode=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10)
const validRoom=room=>typeof room==='string'&&/^[a-f0-9]{32}$/.test(room)
const approval='운동 완료_인정'

export async function currentMode(db,member,now){
  const today=koreanDay(now)
  const all=await groupList(db,member,today)
  const active=all.filter(group=>group.joinedDay<=today)
  const future=all.filter(group=>group.joinedDay>today)
  const preferred=await modeSql(db,'SELECT room FROM single_group_choices WHERE member=?',member).first()
  const choice=all.find(group=>group.room===preferred?.room)
  if(all.length>1&&!choice)return {today,kind:'choose',choices:all,group:null,pending:null}
  const application=await modeSql(db,'SELECT r.room,s.name,r.request_id AS requestId FROM group_join_requests r JOIN group_settings s ON s.room=r.room WHERE r.member=?',member).first()
  const selected=choice||active[0]||future[0]||null
  return {today,kind:selected&&selected.joinedDay<=today?'group':selected&&active.length?'transition':'solo',
    group:selected&&selected.joinedDay<=today?selected:null,
    pending:selected&&(selected.joinedDay>today||selected.leftDay)?selected:null,
    application,
    requests:selected?.owner?(await modeSql(db,'SELECT r.request_id AS requestId,r.nickname FROM group_join_requests r JOIN group_settings s ON s.room=r.room WHERE r.room=? AND s.owner=? ORDER BY r.requested_at,r.request_id',selected.room,member).all()).results:[],
    choices:[]}
}
export async function createGroup(db,member,data,now){
  const {room}=data
  if(!validRoom(room))return modeError(400,'invalid_room')
  const nickname=(typeof data.nickname==='string'?data.nickname.trim():'')||'그룹원 '+member.slice(-6)
  if(nickname.length>16)return modeError(400,'invalid_nickname')
  if(await modeSql(db,'SELECT 1 FROM group_join_requests WHERE member=?',member).first())return modeError(409,'join_pending')
  const denied=await ensureSingleGroup(db,member,room,now)
  if(denied)return denied
  const findRoom=()=>modeSql(db,`SELECT g.code,g.room,s.owner FROM groups g
    LEFT JOIN group_settings s ON s.room=g.room WHERE g.room=?`,room).first()
  const existingResult=g=>g.owner===member?modeOk({room,code:g.code}):modeError(409,'invalid_room')
  const existing=await findRoom()
  if(existing)return existingResult(existing)
  const name=typeof data.groupName==='string'?data.groupName.trim().slice(0,30):''
  for(let i=0;i<12;i++){
    const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0')
    try{
      await db.batch([
        modeSql(db,'INSERT INTO groups(code,room) VALUES(?,?)',code,room),
        modeSql(db,'INSERT INTO group_settings(room,name,owner) VALUES(?,?,?)',room,name||'그룹 '+code,member),
        modeSql(db,'INSERT INTO review_memberships(room,member,nickname,joined_day) VALUES(?,?,?,?)',room,member,nickname,tomorrowMode(koreanDay(now)))
      ])
      return modeOk({room,code})
    }catch(error){
      const concurrent=await findRoom()
      if(concurrent)return existingResult(concurrent)
      if(await ensureSingleGroup(db,member,room,now))return modeError(409,'single_group_limit')
      if(String(error).includes('join_pending'))return modeError(409,'join_pending')
      if(!await modeSql(db,'SELECT 1 FROM groups WHERE code=?',code).first())throw error
    }
  }
  return modeError(503,'code_unavailable')
}
export async function ensureSingleGroup(db,member,room,now){
  const today=koreanDay(now),all=await groupList(db,member,today)
  if(all.some(group=>group.room!==room))return modeError(409,'single_group_limit')
  return null
}
async function consolidateGroups(db,member,room,now){
  if(!validRoom(room))return modeError(400,'invalid_room')
  const today=koreanDay(now),effective=tomorrowMode(today)
  const all=await groupList(db,member,today)
  if(!all.some(group=>group.room===room))return modeError(403,'not_enrolled')
  const updates=[]
  for(const group of all.filter(group=>group.room!==room)){
    if(group.owner){
      const successor=await modeSql(db,`SELECT member FROM review_memberships WHERE room=? AND member<>?
        AND (left_day IS NULL OR left_day>?) ORDER BY joined_day,member LIMIT 1`,group.room,member,effective).first()
      updates.push(modeSql(db,'UPDATE group_settings SET owner=? WHERE room=? AND owner=?',successor?.member??null,group.room,member))
    }
    updates.push(modeSql(db,`UPDATE review_memberships SET left_day=MAX(joined_day,?)
      WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?)`,effective,group.room,member,effective))
  }
  updates.push(modeSql(db,'UPDATE review_memberships SET left_day=NULL WHERE room=? AND member=? AND (left_day IS NULL OR left_day>?)',room,member,today))
  updates.push(modeSql(db,`INSERT INTO single_group_choices(member,room) VALUES(?,?)
     ON CONFLICT(member) DO UPDATE SET room=excluded.room`,member,room))
  await db.batch(updates)
  return modeOk({effectiveDay:effective,...await currentMode(db,member,now)})
}
function validActivity(data){
  return typeof data.activity==='string'&&data.activity.trim().length>0&&data.activity.trim().length<=30
    &&Number.isInteger(data.minutes)&&data.minutes>=1&&data.minutes<=1440
    &&typeof data.note==='string'&&data.note.length<=140
}
async function myRecords(db,member,month,now){
  const today=koreanDay(now)
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month>today.slice(0,7)||month<'2000-01')return modeError(400,'invalid_month')
  const first=month+'-01',date=new Date(first+'T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth()+1)
  const end=date.toISOString().slice(0,10)
  const {results:rooms}=await modeSql(db,`SELECT DISTINCT room FROM review_memberships
    WHERE member=? AND joined_day<? AND (left_day IS NULL OR left_day>?)`,member,end,first).all()
  // Reuse the normal monthly finalization and roster logic for each historical group.
  for(const {room} of rooms)await handleReview(db,member,{action:'reviewMonth',room,month},now)
  const {results:solo}=await modeSql(db,`SELECT r.day,r.entry_id AS entryId,r.activity,r.minutes,r.note,
    EXISTS(SELECT 1 FROM solo_record_photos p WHERE p.member=r.member AND p.entry_id=r.entry_id) AS hasPhoto
    FROM solo_records r WHERE r.member=? AND r.day>=? AND r.day<? ORDER BY r.day DESC,r.created_at DESC`,member,first,end).all()
  const {results:review}=await modeSql(db,`SELECT r.room,r.day,r.submitted_at,r.submission_kind,r.reason,r.final_status,r.finalized_at,
    COALESCE(s.name,'그룹 '||g.code) AS groupName,COALESCE(v.revision,0) AS revision
    FROM review_records r JOIN groups g ON g.room=r.room LEFT JOIN group_settings s ON s.room=r.room
    LEFT JOIN review_revisions v ON v.room=r.room AND v.day=r.day AND v.member=r.member
    WHERE r.member=? AND r.day>=? AND r.day<? ORDER BY r.day DESC`,member,first,end).all()
  const from=Date.parse(first+'T00:00:00+09:00'),until=Date.parse(end+'T00:00:00+09:00')
  const {results:posts}=await modeSql(db,`SELECT p.id AS entryId,time,kind AS activity,minutes,note,
    COALESCE(s.name,'그룹 '||g.code,'이전 기록') AS groupName
    FROM posts p LEFT JOIN groups g ON g.room=p.room LEFT JOIN group_settings s ON s.room=p.room
    WHERE p.author=? AND p.time>=? AND p.time<? ORDER BY p.time DESC`,member,from,until).all()
  const {results:weeks}=await modeSql(db,`SELECT week_start FROM nexus_events
    WHERE member=? AND week_start BETWEEN date(?,'-6 days') AND date(?,'-1 day') AND ${confirmedNexus}`,member,first,end).all()
  return modeOk({today,month,nexusWeeks:weeks.map(row=>row.week_start),records:[
    ...solo.map(row=>({...row,source:'solo',status:approval,final:true})),
    ...review.map(row=>({day:row.day,room:row.room,submitted_at:row.submitted_at,revision:row.revision,source:'group',groupName:row.groupName,activity:row.submission_kind==='excuse'?'소명':row.submission_kind==='workout'?'운동 인증':'미제출',note:row.reason||'',status:row.final_status||'검증 중',final:row.finalized_at!==null})),
    ...posts.map(row=>({...row,day:koreanDay(row.time),source:'legacy',status:'이전 기록',final:true}))
  ].sort((a,b)=>b.day.localeCompare(a.day))})
}
async function weeklyTimeline(db,member,now){
  const {today,midnight,monday}=timelineWindow(now)
  const account=await modeSql(db,'SELECT created_at FROM account_users WHERE member=?',member).first()
  if(!account)return modeError(401,'login_required')
  const start=Math.max(monday,Date.parse(koreanDay(account.created_at)+'T00:00:00+09:00'))
  const first=koreanDay(start)
  const {results:rooms}=await modeSql(db,`SELECT DISTINCT room FROM review_records
    WHERE member=? AND day BETWEEN ? AND ? AND submission_kind IS NOT NULL AND finalized_at IS NULL`,member,first,today).all()
  for(const {room} of rooms)await finalizeRange(db,room,first,today,now)
  const {results}=await modeSql(db,creditedDays(true),first,today,member,start,now+1,member,first,today,member,now).all()
  const previous=(midnight-start)/86400000-results.filter(row=>row.day!==today).length
  const todayMissed=now>=midnight+5*3600000&&!results.some(row=>row.day===today)
  const missed=previous+Number(todayMissed)
  const active=previous>=4||(missed>=4&&now>=midnight+15*3600000)
  return modeOk({today,missed,todayMissed,active,seed:(account.created_at^monday)>>>0})
}
export async function modeAction(db,identity,data,now,googleConfigured){
  const member=identity.member
  if(data.action==='personalStats')return modeOk(await personalStats(db,member))
  if(data.action==='weeklyTimeline')return weeklyTimeline(db,member,now)
  if(data.action==='userMode')return modeOk(await currentMode(db,member,now))
  if(data.action==='groupConsolidate')return consolidateGroups(db,member,data.room,now)
  if(data.action==='recordHistory')return myRecords(db,member,data.month,now)
  if(data.action==='recordEvidence'){
    const day=data.day
    if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return modeError(400,'invalid_day')
    const from=Date.parse(day+'T00:00:00+09:00')
    if(!Number.isFinite(from)||koreanDay(from)!==day||day>koreanDay(now))return modeError(400,'invalid_day')
    const {results:posts}=await modeSql(db,'SELECT id AS entryId,image AS evidence FROM posts WHERE author=? AND time>=? AND time<? ORDER BY time DESC',member,from,from+86400000).all()
    const {results:reviews}=await modeSql(db,'SELECT room,evidence FROM review_records WHERE member=? AND day=? AND evidence IS NOT NULL',member,day).all()
    const {results:solo}=await modeSql(db,`WITH photos AS (
      SELECT member,entry_id,0 AS slot,image FROM solo_record_photos WHERE member=?
      UNION ALL SELECT member,entry_id,slot,image FROM solo_extra_photos WHERE member=?
    ) SELECT p.entry_id AS entryId,p.image AS evidence FROM photos p JOIN solo_records r ON r.member=p.member AND r.entry_id=p.entry_id
      WHERE r.member=? AND r.day=? ORDER BY r.created_at DESC,r.entry_id,p.slot`,member,member,member,day).all()
    await expandReviewEvidence(db,reviews)
    if(data.byRecord===true){
      const albums=new Map()
      for(const row of solo){
        if(!albums.has(row.entryId))albums.set(row.entryId,[])
        albums.get(row.entryId).push(row.evidence)
      }
      return modeOk({records:[
        ...Array.from(albums,([key,files])=>({source:'solo',key,files})),
        ...reviews.map(row=>({source:'group',key:row.room,files:[row.evidence,...(row.additionalEvidence||[])].filter(Boolean)})),
        ...posts.filter(row=>row.evidence).map(row=>({source:'legacy',key:row.entryId,files:[row.evidence]}))
      ]})
    }
    return modeOk({evidence:[...solo,...reviews,...posts].flatMap(row=>[row.evidence,...(row.additionalEvidence||[])]).filter(Boolean)})
  }
  if(data.action==='soloAdd'){

    const mode=await currentMode(db,member,now)
    if(mode.kind!=='solo')return modeError(409,mode.kind==='choose'?'choose_group':'group_review_required')
    if(!validActivity(data)||typeof data.entryId!=='string'||!/^[a-f0-9]{32}$/.test(data.entryId))return modeError(400,'invalid_record')
    const images=data.images===undefined?(data.image===undefined?[]:[data.image]):data.images
    if(!Array.isArray(images)||images.length>3||images.some(image=>typeof image!=='string'||image.length>1200000||
      !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(image)))return modeError(400,'invalid_record')
    const record=modeSql(db,`INSERT INTO solo_records(member,entry_id,day,activity,minutes,note,created_at)
      VALUES(?,?,?,?,?,?,?)`,member,data.entryId,mode.today,data.activity.trim(),data.minutes,data.note.trim(),now)
    const photos=images.map((image,i)=>i===0
      ?modeSql(db,'INSERT INTO solo_record_photos(member,entry_id,image) VALUES(?,?,?)',member,data.entryId,image)
      :modeSql(db,'INSERT INTO solo_extra_photos(member,entry_id,slot,image) VALUES(?,?,?,?)',member,data.entryId,i,image))
    try{await db.batch([record,...photos])}catch(error){
      const existing=await modeSql(db,'SELECT day FROM solo_records WHERE member=? AND entry_id=?',member,data.entryId).first()
      if(!existing)throw error
      return modeOk({day:existing.day,status:approval})
    }
    return modeOk({day:mode.today,status:approval})
  }
  return modeError(400,'invalid_action')
}
export async function guardGroupReview(db,member,data,now){
  if(data.action==='reviewEnroll')return modeError(403,'approval_required')
  if(!validRoom(data.room)||!(await groupList(db,member,koreanDay(now))).some(g=>g.room===data.room))return modeError(403,'not_enrolled')
  if(['reviewSubmit','reviewEdit','reviewPrepareAttachment'].includes(data.action)){
    const mode=await currentMode(db,member,now)
    if(mode.kind==='choose')return modeError(409,'choose_group')
    if(mode.kind!=='group'||mode.group.room!==data.room)return modeError(403,'group_review_required')
    if(data.kind==='workout'&&data.activity!==undefined){
      if(!validActivity(data))return modeError(400,'invalid_record')
      data.reason=data.activity.trim()+' '+data.minutes+'분'+(data.note.trim()?' · '+data.note.trim():'')
    }
  }
  return null
}
