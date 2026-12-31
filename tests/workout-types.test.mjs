import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import test from 'node:test'
const html=readFileSync(new URL('../app/index.html',import.meta.url),'utf8')
const select=html.match(/<select id="activity">([\s\S]+?)<\/select>/)[1]
const options=Array.from(select.matchAll(/<option(?: value="([^"]+)")?>([^<]+)<\/option>/g),m=>({value:m[1]||m[2],label:m[2]}))
test('exercise selector keeps existing types and puts direct input last',()=>{
 assert.deepEqual(options.map(o=>o.label),['산책','걷기','러닝','헬스','자전거','수영','등산','스텝밀','요가','필라테스','크로스핏','복싱','클라이밍','직접 입력'])
 assert.match(html,/<input id="customActivity"[^>]*maxlength="30"[^>]*disabled/)
})
test('custom field is required only for direct entry and restores existing names',()=>{
 const fields={
  activity:{options,value:options[0].value},
  activityFields:{hidden:false},
  customActivityLabel:{hidden:true},
  customActivity:{value:'',disabled:true,required:false,focus(){this.focused=true}}
 }
 const source=html.slice(html.indexOf("const customActivityOption="),html.indexOf('function openForm('))
 const {syncCustomActivity,selectActivity}=runInNewContext(source+'\n;({syncCustomActivity,selectActivity})',{$:id=>fields[id]})
 assert.equal(syncCustomActivity(),false)
 fields.activity.value=options.at(-1).value
 fields.activity.onchange()
 assert.equal(fields.customActivityLabel.hidden,false)
 assert.equal(fields.customActivity.required,true)
 assert.equal(fields.customActivity.disabled,false)
 assert.equal(fields.customActivity.focused,true)
 selectActivity('배드민턴')
 assert.equal(fields.activity.value,options.at(-1).value)
 assert.equal(fields.customActivity.value,'배드민턴')
 selectActivity('헬스')
 assert.equal(fields.activity.value,'헬스')
 assert.equal(fields.customActivityLabel.hidden,true)
 assert.equal(fields.customActivity.disabled,true)
 assert.equal(fields.customActivity.required,false)
 selectActivity('기타')
 assert.equal(fields.customActivity.value,'기타')
 fields.activityFields.hidden=true
 assert.equal(syncCustomActivity(),false)
 assert.equal(fields.customActivity.required,false)
})
