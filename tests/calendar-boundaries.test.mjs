import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import test from 'node:test'

const html=readFileSync(new URL('../app/index.html',import.meta.url),'utf8')
const calendarSource=html.slice(html.indexOf('function offsetMonth('),html.indexOf('let evidenceGeneration='))
function element(tag='div'){
 const result={tag,children:[],className:'',textContent:'',dataset:{},attrs:{},
  append(...children){this.children.push(...children)},replaceChildren(){this.children=[]},
  setAttribute(key,value){this.attrs[key]=value},getAttribute(key){return this.attrs[key]}}
 result.classList={add(value){result.className+=' '+value},contains(value){return result.className.split(' ').includes(value)}}
 return result
}
function setup(today,data={},initial='2022-11'){
 const elements={},calls=[]
 const $=id=>elements[id]??=element()
 const context={
  $,document:{createElement:tag=>element(tag)},mode:{today},dayNow:()=>today,
  selectedMonth:initial,selectedDate:initial+'-01',history:[],offline:false,loginNeeded:false,
  request:async(action,{month})=>{calls.push([action,month]);if(data[month] instanceof Error)throw data[month];return data[month]??{records:[],nexusWeeks:[]}},
  variants:{workoutApproved:{meaning:'운동 인정'}},variantFor:r=>r.variant,
  applyVariant:(mark,key)=>{mark.dataset.variant=key},description:()=>'',stateBadge:()=>element('span'),
  copy:{emptyDay:'기록 없음'},loadRecordEvidence:()=>{},reportError:e=>e.message
 }
 const api=runInNewContext(calendarSource+'\n;({calendarDates,calendarHistoryMonths,loadHistory,renderCalendar})',context)
 return {api,context,elements,calls}
}
test('month grids always span complete Monday–Sunday weeks',()=>{
 const {api}=setup('2027-01-01')
 const dates=month=>Array.from(api.calendarDates(month))
 assert.deepEqual(dates('2022-11').slice(-7),['2022-11-28','2022-11-29','2022-11-30','2022-12-01','2022-12-02','2022-12-03','2022-12-04'])
 assert.deepEqual(dates('2022-12').slice(0,7),dates('2022-11').slice(-7))
 assert.equal(dates('2021-02').length,28)
 assert.equal(dates('2020-08').length,42)
 assert.ok(dates('2024-02').includes('2024-02-29'))
 assert.deepEqual(dates('2027-01').slice(0,7),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'])
 assert.deepEqual(Array.from(api.calendarHistoryMonths(dates('2027-01'))),['2026-12','2027-01'])
})
test('neighbor cells, their records and the Nexus line are continuous on both views',async()=>{
 const sharedWeek='2022-11-28'
 const record={day:'2022-12-01',source:'solo',activity:'헬스',variant:'workoutApproved'}
 const {api,context,elements,calls}=setup('2022-12-15',{
  '2022-11':{records:[{...record,day:'2022-11-30'}],nexusWeeks:[sharedWeek]},
  '2022-12':{records:[record,{...record,day:'2022-12-15'}],nexusWeeks:[sharedWeek]}
 })
 await api.loadHistory()
 const cells=()=>elements.calendarGrid.children.slice(7)
 const week=cells().slice(-7)
 assert.equal(week.length,7)
 assert.deepEqual(week.map(c=>c.classList.contains('outside-month')),[false,false,false,true,true,true,true])
 assert.ok(week.every(c=>c.classList.contains('nexus-week')))
 assert.equal(week[0].classList.contains('nexus-start'),true)
 assert.equal(week[2].classList.contains('nexus-end'),false)
 assert.equal(week[6].classList.contains('nexus-end'),true)
 assert.equal(week[3].dataset.variant,'workoutApproved')
 assert.equal(week[3].children[0].textContent,1)
 assert.ok(!context.history.some(r=>r.day==='2022-12-15'))
 assert.deepEqual(calls.map(c=>c[1]).sort(),['2022-10','2022-11','2022-12'])
 context.selectedMonth='2022-12';context.selectedDate='2022-12-01'
 await api.loadHistory()
 const first=cells().slice(0,7)
 assert.deepEqual(first.map(c=>c.classList.contains('outside-month')),[true,true,true,false,false,false,false])
 assert.ok(first.every(c=>c.classList.contains('nexus-week')))
 assert.equal(first[2].dataset.variant,'workoutApproved')
 assert.equal(first[3].classList.contains('selected'),true)
 first[2].onclick()
 assert.equal(context.selectedMonth,'2022-11')
 assert.equal(context.selectedDate,'2022-11-30')
 await new Promise(resolve=>setImmediate(resolve))
})
test('never requests future months; renders their boundary dates as muted and disabled',async()=>{
 const {api,elements,calls}=setup('2027-01-01',{},'2027-01')
 await api.loadHistory()
 assert.deepEqual(calls.map(c=>c[1]).sort(),['2026-12','2027-01'])
 const cells=elements.calendarGrid.children.slice(7)
 assert.equal(cells[0].classList.contains('outside-month'),true)
 assert.equal(cells[0].disabled,false)
 // March 2027 ends midweek; its next-month cells are still shown.
 const next=setup('2027-03-01',{},'2027-03')
 await next.api.loadHistory()
 assert.ok(!next.calls.some(c=>c[1]==='2027-04'))
 const tail=next.elements.calendarGrid.children.slice(-7)
 assert.ok(tail.slice(3).every(c=>c.classList.contains('outside-month')&&c.disabled))
})
test('adjacent lookup failure keeps selected-month records and reports partial data',async()=>{
 const {api,elements,context}=setup('2022-12-15',{
  '2022-11':{records:[{day:'2022-11-01',source:'solo',variant:'workoutApproved',activity:'헬스'}]},
  '2022-12':new Error('network')
 })
 await api.loadHistory()
 assert.equal(context.history.length,1)
 assert.match(elements.historyMessage.textContent,/인접한 달의 일부/)
})
