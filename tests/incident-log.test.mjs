import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {logFailure} from '../app/incident-log.mjs'
import {sqliteAdapter} from '../app/review-sqlite.mjs'

test('request failures stay local and repeated incidents reserve a single issue',async t=>{
  const sqlite=new DatabaseSync(':memory:')
  t.after(()=>sqlite.close())
  sqlite.exec(readFileSync(new URL('../db/migration-incident-reports.sql',import.meta.url),'utf8'))
  const db=sqliteAdapter(sqlite),tasks=[],events=[],issues=[]
  for(const level of ['warn','error'])t.mock.method(console,level,line=>events.push(JSON.parse(line)))
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://api.github.com/repos/example/private/issues')
    issues.push(JSON.parse(options.body))
    return new Response(null,{status:201})
  })
  const env={INCIDENT_GITHUB_TOKEN:'test-token',INCIDENT_GITHUB_REPO:'example/private'}
  const log=(action,status,code)=>logFailure(action,status,code,env,db,task=>tasks.push(task))
  assert.equal(log('reviewVote',200),undefined)
  log('reviewVote',409,'voting_closed')
  log('reviewSubmit',400,'untrusted photo contents')
  assert.equal(tasks.length,0)
  const id=log('accountStart',503,'google_not_configured')
  log('accountStart',503,'google_not_configured')
  await Promise.all(tasks)
  assert.equal(issues.length,1)
  assert.ok(issues[0].body.includes(id))
  assert.equal(events.length,4)
  assert.equal(events[0].level,'warn')
  assert.equal(events[2].level,'error')
  assert.doesNotMatch(JSON.stringify([events,issues]),/test-token|untrusted photo contents/)
  globalThis.fetch.mock.mockImplementation(async()=>{throw Error('test-token')})
  log('soloAdd',500,'internal_error')
  await Promise.all(tasks)
  assert.equal(events.at(-1).code,'delivery_failed')
})
