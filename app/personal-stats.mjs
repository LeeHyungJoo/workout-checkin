import {koreanDay} from './review.mjs'

const dayMs=86400000
export function timelineWindow(now){
  const today=koreanDay(now),midnight=Date.parse(today+'T00:00:00+09:00')
  const elapsed=(new Date(today+'T00:00:00Z').getUTCDay()+6)%7
  return {today,midnight,monday:midnight-elapsed*dayMs,elapsed}
}

// UNION counts each credited KST day once across all record sources.
export function creditedDays(oneMember){
  const member=oneMember?' AND member=?':'',author=oneMember?' AND author=?':''
  return `SELECT member,day FROM solo_records WHERE day BETWEEN ? AND ?${member}
    UNION SELECT author,date(time/1000,'unixepoch','+9 hours') FROM posts WHERE time>=? AND time<?${author}
    UNION SELECT member,day FROM review_records WHERE day BETWEEN ? AND ?${member}
    AND submission_kind IS NOT NULL AND (finalized_at IS NULL OR finalized_at>? OR final_status IN ('운동 완료_인정','운동 미수행_인정'))`
}

const keepEarliest=`ON CONFLICT(member,week_start) DO UPDATE SET event_day=excluded.event_day
  WHERE excluded.event_day<nexus_events.event_day`

export async function recordObservedNexus(db,member,now){
  const {today,monday}=timelineWindow(now)
  await db.prepare(`INSERT INTO nexus_events(member,week_start,event_day)
    SELECT ?,?,? FROM stats_collection WHERE id=1 AND started_at<=? ${keepEarliest}`)
    .bind(member,koreanDay(monday),today,now).run()
}

// Run after review finalization. The cursor advances atomically with each day's events.
export async function collectNexusEvents(db,now){
  const {next_day,started_at}=await db.prepare('SELECT next_day,started_at FROM stats_collection WHERE id=1').bind().first()
  const today=koreanDay(now)
  for(let day=next_day;day<=today;){
    const {elapsed,midnight,monday}=timelineWindow(Date.parse(day+'T00:00:00+09:00'))
    const next=koreanDay(midnight+dayMs),batch=[]
    // On Tuesday all of last Sunday's reviews have closed. Count the previous
    // seven dates, using Tuesday's cutoff to evaluate their final outcomes.
    const settlePreviousWeek=elapsed===1&&monday>started_at
    if(elapsed>=4||settlePreviousWeek){
      const from=settlePreviousWeek?monday-7*dayMs:monday
      const until=settlePreviousWeek?monday:midnight
      const week=koreanDay(from),last=koreanDay(until-dayMs),end=koreanDay(until)
      batch.push(db.prepare(`WITH credits AS (${creditedDays(false)}),
        members AS (SELECT member,MAX(?,date(created_at/1000,'unixepoch','+9 hours')) AS first_day
          FROM account_users WHERE created_at<?)
        INSERT INTO nexus_events(member,week_start,event_day)
        SELECT m.member,?,? FROM members m LEFT JOIN credits c ON c.member=m.member AND c.day>=m.first_day
        GROUP BY m.member,m.first_day HAVING julianday(?)-julianday(m.first_day)-COUNT(c.day)>=4
        ${keepEarliest}`).bind(week,last,from,until,week,last,midnight,week,until,week,settlePreviousWeek?last:day,end))
    }
    batch.push(db.prepare('UPDATE stats_collection SET next_day=? WHERE id=1 AND next_day=?').bind(next,day))
    await db.batch(batch)
    day=next
  }
}

export async function personalStats(db,member){
  return db.prepare(`WITH scope AS (SELECT ? AS member,started_at FROM stats_collection WHERE id=1),
    reviews AS (SELECT r.submission_kind,r.final_status FROM review_records r JOIN scope s ON r.member=s.member WHERE r.submitted_at>=s.started_at),
    votes AS (SELECT v.decision FROM review_votes v JOIN scope s ON v.voter=s.member WHERE v.voted_at>=s.started_at)
    SELECT started_at AS trackingSince,
      (SELECT COUNT(*) FROM nexus_events n WHERE n.member=s.member) AS nexusEvents,
      (SELECT COUNT(*) FROM solo_records r WHERE r.member=s.member AND r.created_at>=s.started_at)
        +(SELECT COUNT(*) FROM posts p WHERE p.author=s.member AND p.time>=s.started_at)
        +(SELECT COUNT(*) FROM reviews WHERE submission_kind='workout') AS workouts,
      (SELECT COUNT(*) FROM reviews WHERE submission_kind='excuse') AS excuses,
      (SELECT COUNT(*) FROM reviews WHERE submission_kind='excuse' AND final_status='운동 미수행_미인정') AS failedExcuses,
      (SELECT COUNT(*) FROM votes WHERE decision='approve') AS approvalsGiven,
      (SELECT COUNT(*) FROM votes WHERE decision='reject') AS rejectionsGiven
    FROM scope s`).bind(member).first()
}
