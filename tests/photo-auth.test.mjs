import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {runInNewContext} from 'node:vm';
import {inspectPhoto,parseCaptureTime,assessCapture,parsePhotoSubmission,photoClientScript} from '../app/photo-auth.mjs';

// Tiny generated TIFF/EXIF directory with DateTimeOriginal and optional timezone.
function makeTiff(tags){
 const entries=[[0x9003,tags.date],[0x9011,tags.offset],[0x9291,tags.subsec]].filter(([,value])=>value!==undefined)
 const exifOffset=26, dataStart=exifOffset+2+entries.length*12+4
 const values=entries.map(([,value])=>Buffer.from(value+'\0','ascii'))
 const total=dataStart+values.reduce((n,v)=>n+(v.length>4?v.length:0),0)
 const buffer=Buffer.alloc(total)
 buffer.write('II',0);buffer.writeUInt16LE(42,2);buffer.writeUInt32LE(8,4)
 buffer.writeUInt16LE(1,8);buffer.writeUInt16LE(0x8769,10);buffer.writeUInt16LE(4,12)
 buffer.writeUInt32LE(1,14);buffer.writeUInt32LE(exifOffset,18)
 buffer.writeUInt16LE(entries.length,exifOffset)
 let offset=dataStart
 entries.forEach(([tag],i)=>{
  const at=exifOffset+2+i*12,value=values[i]
  buffer.writeUInt16LE(tag,at);buffer.writeUInt16LE(2,at+2);buffer.writeUInt32LE(value.length,at+4)
  if(value.length<=4)value.copy(buffer,at+8)
  else{buffer.writeUInt32LE(offset,at+8);value.copy(buffer,offset);offset+=value.length}
 })
 return buffer
}
export function makeJpegExif(date,offset,subsec){
 const tiff=makeTiff({date,offset,subsec})
 const payload=Buffer.concat([Buffer.from('Exif\0\0','ascii'),tiff])
 const len=Buffer.alloc(2);len.writeUInt16BE(payload.length+2)
 return new Uint8Array(Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe1]),len,payload,Buffer.from([0xff,0xd9])]))
}
function crc32(buf){
 let crc=0xffffffff
 for(const b of buf){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
 return (crc^0xffffffff)>>>0
}
function chunk(name,data){
 const type=Buffer.from(name),length=Buffer.alloc(4),crc=Buffer.alloc(4)
 length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])))
 return Buffer.concat([length,type,data,crc])
}
export function makePngExif(date,offset){
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1,0);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=2
 return new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),
  ...(date?[chunk('eXIf',makeTiff({date,offset}))]:[]),
  chunk('IDAT',deflateSync(Buffer.from([0,0,0,0]))),chunk('IEND',Buffer.alloc(0))]))
}
export function dateExifAt(time,offsetMinutes=540){
 const local=new Date(time+offsetMinutes*60000)
 const yyyy=local.getUTCFullYear(),mo=String(local.getUTCMonth()+1).padStart(2,'0'),d=String(local.getUTCDate()).padStart(2,'0')
 const h=String(local.getUTCHours()).padStart(2,'0'),m=String(local.getUTCMinutes()).padStart(2,'0'),s=String(local.getUTCSeconds()).padStart(2,'0')
 return yyyy+':'+mo+':'+d+' '+h+':'+m+':'+s
}
if(import.meta.main){
 const now=Date.parse('2026-12-28T08:00:00+09:00')
 for(const [seconds,expected] of [[0,true],[3600,true],[14399,true],[14400,true],[14401,false],[-1,false]]){
  const result=assessCapture(await inspectPhoto(makeJpegExif(dateExifAt(now-seconds*1000))),now)
  assert.equal(result.ok,expected,JSON.stringify(result))
 }
 const foreign=await inspectPhoto(makeJpegExif(dateExifAt(now-3600000,-300),'-05:00'))
 assert.equal(foreign.capturedAt,now-3600000);assert.equal(foreign.offsetSource,'exif')
 const png=await inspectPhoto(makePngExif(dateExifAt(now-1000),'+09:00'))
 assert.equal(png.format,'png');assert.equal(png.capturedAt,now-1000)
 assert.equal((await inspectPhoto(makePngExif())).error,'photo_no_exif')
 assert.equal(parseCaptureTime({DateTimeOriginal:'2026:02:30 12:00:00'}).error,'photo_invalid_exif')
 assert.equal(parseCaptureTime({DateTimeOriginal:'2026:01:01 12:00:00',OffsetTimeOriginal:'+25:00'}).error,'photo_invalid_exif')
 assert.equal(parseCaptureTime({DateTimeOriginal:'2026:12:28 08:00:00',SubSecTimeOriginal:'123'}).capturedAt,now+123)
 const form=new FormData()
 form.set('metadata',JSON.stringify({action:'reviewSubmit',kind:'workout'}))
 form.set('original',new Blob([makeJpegExif(dateExifAt(now))],{type:'image/jpeg'}),'test.jpg')
 const req=new Request('http://example.test/api',{method:'POST',body:form})
 const parsed=await parsePhotoSubmission(new Uint8Array(await req.arrayBuffer()),req.headers.get('Content-Type'))
 assert.equal(assessCapture(await inspectPhoto(parsed.originalPhoto),now).ok,true)
 const browser={window:{},TextDecoder,TextEncoder,Uint8Array,DataView,ArrayBuffer,Date,Blob}
 browser.self=browser
 runInNewContext(photoClientScript(),browser)
 const client=browser.window.TVAFitPhoto
 assert.ok(client)
 assert.equal(client.photoFormat(makeJpegExif(dateExifAt(now-1000))), 'jpeg')
 assert.equal(client.photoFormat(makePngExif(dateExifAt(now-1000))), 'png')
 const browserPhoto=await client.inspectPhoto(makeJpegExif(dateExifAt(now-1000),'+09:00'))
 assert.equal(client.assessCapture(browserPhoto,now).ok,true)
 assert.equal(client.assessCapture(browserPhoto,now+14400000).error,'photo_too_old')
 const five=Date.parse('2026-12-28T05:00:00+09:00')
 for(const check of [assessCapture,client.assessCapture]){
  const photo={ok:true,capturedAt:five-3600000}
  assert.equal(check(photo,five-1).error,'workout_not_open')
  assert.equal(check(photo,five).ok,true)
  assert.equal(check(photo,now).ok,true)
  assert.equal(check(photo,now+1).error,'photo_too_old')
  for(const minutes of [61,70,180])assert.equal(check({ok:true,capturedAt:five-minutes*60000},five).error,'photo_before_start')
 }
 console.log('PASS: exact 4-hour boundary, 04:00 capture and 05:00 submission, future, midnight, offset, KST fallback, valid/invalid EXIF, JPEG, PNG, missing EXIF, multipart')
}
