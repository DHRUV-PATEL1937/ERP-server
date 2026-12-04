import {Organization} from '../../models/index.js';
export const addDays=(iso,days)=>new Date(new Date(iso+'T12:00:00Z').getTime()+days*86400000).toISOString().slice(0,10);
export const businessDay=(date=new Date(),zone='UTC')=>new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
export function dayStart(iso,zone='UTC'){
  const desired=Date.parse(iso+'T00:00:00Z');let value=desired;
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  for(let i=0;i<3;i++){const parts=Object.fromEntries(formatter.formatToParts(new Date(value)).map(p=>[p.type,p.value]));const represented=Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute,+parts.second);value+=desired-represented;}
  return new Date(value);
}
export function weekRange(iso,zone='UTC'){const selected=iso||businessDay(new Date(),zone);const dow=new Date(selected+'T12:00:00Z').getUTCDay();const start=addDays(selected,-((dow+6)%7));return {week:start,start:dayStart(start,zone),end:dayStart(addDays(start,7),zone),last:addDays(start,6)};}
export function fridayDue(date,zone='UTC'){const day=businessDay(date,zone),dow=new Date(day+'T12:00:00Z').getUTCDay();return new Date(dayStart(addDays(day,(5-dow+7)%7+1),zone).getTime()-1);}
export async function nextNumber(kind,tenant,date,session){const org=await Organization.findById(tenant).session(session);const day=businessDay(date,org.timezone),month=day.slice(2,4)+day.slice(5,7),prefix={order:'SO',purchase:'PO',invoice:'INV','vendor-invoice':'VI',quote:'Q'}[kind];const key=prefix+month;const result=await Organization.findOneAndUpdate({_id:tenant},{$inc:{['documentCounters.'+key]:1}},{new:true,session});return `${prefix}-${month}-${String(result.documentCounters.get(key)).padStart(5,'0')}`;}
