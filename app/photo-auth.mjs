import {exifrFactory} from './exifr-vendor.mjs';

const exifr = exifrFactory();
export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;
export const MAX_MULTIPART_BYTES = 22 * 1024 * 1024;
const FOUR_HOURS = 4 * 60 * 60 * 1000;
const KST_OFFSET = '+09:00';
const PHOTO_TAGS = ['DateTimeOriginal','OffsetTimeOriginal','SubSecTimeOriginal','TimeZoneOffset'];

function photoFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  if (bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff) return 'jpeg';
  if ([137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b)) return 'png';
  const readText=(start,end)=>String.fromCharCode(...bytes.subarray(start,end));
  if(readText(4,8)==='ftyp') {
    const size=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0);
    const brands=[];
    for(let i=8;i+4<=Math.min(size,bytes.length,256);i+=4) {
      if(i!==12)brands.push(readText(i,i+4));
    }
    if(brands.some(brand=>['heic','heix','hevc','hevx','heim','heis','hevm','hevs','mif1','msf1'].includes(brand)))return 'heic';
  }
  return null;
}

function normalizedOffset(value) {
  if(typeof value!=='string')return null;
  const text=value.replace(/\0+$/,'').trim();
  if(text==='Z')return '+00:00';
  const match=/^([+-])(\d{2}):?(\d{2})$/.exec(text);
  if(!match)return null;
  const hours=Number(match[2]),minutes=Number(match[3]);
  if(hours>14||minutes>59||(hours===14&&minutes!==0))return null;
  return match[1]+match[2]+':'+match[3];
}

export function parseCaptureTime(tags) {
  if(!tags||typeof tags.DateTimeOriginal!=='string'||!tags.DateTimeOriginal.trim())return {ok:false,error:'photo_no_exif'};
  const raw=tags.DateTimeOriginal.replace(/\0+$/,'').trim();
  const match=/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/.exec(raw);
  if(!match)return {ok:false,error:'photo_invalid_exif'};
  const [year,month,day,hour,minute,second]=match.slice(1,7).map(Number);
  if(year<1900||month<1||month>12||day<1||day>31||hour>23||minute>59||second>59)return {ok:false,error:'photo_invalid_exif'};
  const wall=Date.UTC(year,month-1,day,hour,minute,second);
  const check=new Date(wall);
  if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return {ok:false,error:'photo_invalid_exif'};

  let offset=KST_OFFSET,offsetSource='kst_default';
  const hasOriginal=tags.OffsetTimeOriginal!==undefined&&tags.OffsetTimeOriginal!==null&&tags.OffsetTimeOriginal!=='';
  const embedded=match[7];
  if(hasOriginal||embedded){
    offset=normalizedOffset(hasOriginal?tags.OffsetTimeOriginal:embedded);
    if(!offset||(embedded&&normalizedOffset(embedded)!==offset))return {ok:false,error:'photo_invalid_exif'};
    offsetSource='exif';
  }else if(tags.TimeZoneOffset!==undefined&&tags.TimeZoneOffset!==null){
    const value=Array.isArray(tags.TimeZoneOffset)?tags.TimeZoneOffset[0]:tags.TimeZoneOffset;
    if(!Number.isInteger(value)||Math.abs(value)>14)return {ok:false,error:'photo_invalid_exif'};
    offset=(value<0?'-':'+')+String(Math.abs(value)).padStart(2,'0')+':00';
    offsetSource='exif';
  }
  let milliseconds=0;
  if(tags.SubSecTimeOriginal!==undefined&&tags.SubSecTimeOriginal!==null&&tags.SubSecTimeOriginal!==''){
    const fraction=String(tags.SubSecTimeOriginal).replace(/\0+$/,'').trim();
    if(!/^\d+$/.test(fraction))return {ok:false,error:'photo_invalid_exif'};
    milliseconds=Number(fraction.slice(0,3).padEnd(3,'0'));
  }
  const sign=offset[0]==='-'?-1:1;
  const offsetMinutes=sign*(Number(offset.slice(1,3))*60+Number(offset.slice(4,6)));
  return {ok:true,capturedAt:wall+milliseconds-offsetMinutes*60000,timezone:offset,offsetSource};
}

export async function inspectPhoto(bytes) {
  if(!(bytes instanceof Uint8Array)||!bytes.length)return {ok:false,error:'photo_missing'};
  if(bytes.length>MAX_ORIGINAL_BYTES)return {ok:false,error:'photo_too_large'};
  const format=photoFormat(bytes);
  if(!format)return {ok:false,error:'photo_type'};
  try{
    const tags=await exifr.parse(bytes,{
      tiff:true,ifd0:false,exif:true,gps:false,interop:false,ifd1:false,xmp:false,iptc:false,icc:false,jfif:false,ihdr:false,
      pick:PHOTO_TAGS,reviveValues:false,translateKeys:true,translateValues:false,mergeOutput:true
    });
    return {...parseCaptureTime(tags),format};
  }catch(error){return {ok:false,error:'photo_invalid_exif',format};}
}
export function assessCapture(photo,serverTime,workoutDay) {
  if(!photo.ok)return photo;
  if(!Number.isFinite(serverTime)||!Number.isFinite(photo.capturedAt))return {ok:false,error:'photo_invalid_exif'};
  const age=serverTime-photo.capturedAt;
  if(age<0)return {...photo,ok:false,error:'photo_future'};
  if(age>FOUR_HOURS)return {...photo,ok:false,error:'photo_too_old'};
  const day=workoutDay||new Date(serverTime+9*3600000).toISOString().slice(0,10);
  const earliest=Date.parse(day+'T04:00:00'+KST_OFFSET);
  if(photo.capturedAt<earliest)return {...photo,ok:false,error:'photo_before_start'};
  if(serverTime<earliest+3600000)return {...photo,ok:false,error:'workout_not_open'};
  return {...photo,ok:true,ageMs:age};
}

// The browser executes the same parser and pure date validation as the server.
// A vendored, pinned MIT package avoids sending images to a third-party parser.
export function photoClientScript(){
  return '/* exifr 7.1.3 (MIT) */\n(function(){\n'+
    // Wrangler/esbuild keepNames injects __name into serialized function bodies.
    'const __name=(target,value)=>Object.defineProperty(target,"name",{value,configurable:true});\nconst exifr=('+exifrFactory.toString()+')();\n'+
    'const MAX_ORIGINAL_BYTES='+MAX_ORIGINAL_BYTES+',FOUR_HOURS='+FOUR_HOURS+',KST_OFFSET='+JSON.stringify(KST_OFFSET)+
    ',PHOTO_TAGS='+JSON.stringify(PHOTO_TAGS)+';\n'+
    [photoFormat,normalizedOffset,parseCaptureTime,inspectPhoto,assessCapture].map(fn=>fn.toString()).join('\n')+
    '\nwindow.OunwanPhoto=window.TVAFitPhoto={inspectPhoto,assessCapture,photoFormat,MAX_ORIGINAL_BYTES};\n})();';
}

export async function parsePhotoSubmission(bytes,contentType){
  if(bytes.byteLength>MAX_MULTIPART_BYTES)throw new Error('photo_too_large');
  const form=await new Response(bytes,{headers:{'Content-Type':contentType}}).formData();
  const metadata=form.get('metadata'),original=form.get('original');
  if(typeof metadata!=='string'||metadata.length>1500000||!(original instanceof Blob)||!original.size)
    throw new Error('photo_missing');
  if(original.size>MAX_ORIGINAL_BYTES)throw new Error('photo_too_large');
  const data=JSON.parse(metadata);
  if(!['reviewSubmit','reviewPrepareAttachment'].includes(data.action)||data.kind!=='workout')throw new Error('invalid_submission');
  return {...data,originalPhoto:new Uint8Array(await original.arrayBuffer())};
}
