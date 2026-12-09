import {todayInAtlanta,parseDate,dateKey,isBookable,nextMonday,monthCells,timeLabel,sessionEnd,price,formatLongDate} from './booking-core.mjs';

const $ = id => document.getElementById(id);
const shortDate = key => new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).format(parseDate(key));
const money = amount => `$${amount}`;
const state = {today:todayInAtlanta(),date:nextMonday(),start:780,hours:2,custom:false,booking:null};
const first = parseDate(state.date); state.year=first.getUTCFullYear();state.month=first.getUTCMonth();
const times=[540,630,780,870];
let toastTimer,previousFocus;
function notify(message){$('toast').textContent=message;$('toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),3500)}
function rangeLabel(start=state.start,hours=state.hours){return `${timeLabel(start)} – ${timeLabel(sessionEnd(start,hours))}`}
function renderCalendar(animate=false){
 state.today=todayInAtlanta();
 const cells=monthCells(state.year,state.month,state.today);
 $('month-heading').textContent=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(state.year,state.month,1)) ).replace(' ', ', ');
 const grid=$('days');grid.replaceChildren();grid.style.setProperty('--rows',cells.length/7);
 for(const cell of cells){const button=document.createElement('button');button.type='button';button.className='day';button.textContent=cell.day;button.dataset.date=cell.key;button.disabled=!cell.bookable;button.setAttribute('aria-label',`${formatLongDate(cell.key)}${cell.bookable?', available Monday':', unavailable'}`);button.setAttribute('aria-pressed',String(cell.key===state.date));
  if(!cell.inMonth)button.classList.add('outside');if(cell.key===state.today)button.classList.add('today-marker');
  if(cell.bookable){button.classList.add('available');const dot=document.createElement('i');dot.className='availability-dot';dot.setAttribute('aria-hidden','true');button.append(dot);button.addEventListener('click',()=>selectDate(cell.key))}
  if(cell.key===state.date)button.classList.add('selected');grid.append(button);
 }
 $('selected-date').textContent=`Selected: ${shortDate(state.date)}`;
 $('previous').disabled=state.year===Number(state.today.slice(0,4))&&state.month===Number(state.today.slice(5,7))-1;
 $('previous').style.opacity=$('previous').disabled?'.3':'1';
 if(animate){grid.classList.remove('month-enter');void grid.offsetWidth;grid.classList.add('month-enter')}
}
function renderTimes(){
 const focusedStart=document.activeElement?.dataset?.start;
 $('time-heading').textContent=formatLongDate(state.date);$('time-slots').replaceChildren();
 for(const start of times){const b=document.createElement('button');b.type='button';b.className='time-slot';b.dataset.start=start;b.textContent=rangeLabel(start,2);b.setAttribute('aria-pressed',String(!state.custom&&state.start===start));if(!state.custom&&state.start===start)b.classList.add('active');b.addEventListener('click',()=>{state.start=start;state.custom=false;state.hours=Math.min(state.hours,Math.floor((1320-start)/60));$('custom-fields').hidden=true;$('custom-toggle').setAttribute('aria-expanded','false');renderTimes()});$('time-slots').append(b)}
 $('time-popover').hidden=false;
 $('custom-toggle').classList.toggle('active',state.custom);
 $('apply').disabled=false;
 if(focusedStart)$('time-slots').querySelector(`[data-start="${focusedStart}"]`)?.focus({preventScroll:true});
}
function selectDate(key){
 const restoreFocus=document.activeElement?.dataset?.date===key;
 if(!isBookable(key,todayInAtlanta())){notify('Please choose an upcoming Monday.');return}
 state.date=key;renderCalendar();renderTimes();
 if(restoreFocus)$('days').querySelector(`[data-date="${key}"]`)?.focus({preventScroll:true});
 $('time-popover').animate([{opacity:.45,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:matchMedia('(prefers-reduced-motion: reduce)').matches?0:220,easing:'ease-out'});
 if(innerWidth<=900)$('time-popover').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'nearest'});
}
function moveMonth(delta){const d=new Date(Date.UTC(state.year,state.month+delta,1));state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true)}
function nextAvailable(){state.date=nextMonday(todayInAtlanta());const d=parseDate(state.date);state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true);renderTimes();const cal=document.querySelector('.calendar');cal.classList.remove('attention');void cal.offsetWidth;cal.classList.add('attention');cal.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});setTimeout(()=>$('days').querySelector('.selected')?.focus({preventScroll:true}),250)}
$('previous').addEventListener('click',()=>moveMonth(-1));$('next').addEventListener('click',()=>moveMonth(1));$('today').addEventListener('click',()=>{const d=parseDate(todayInAtlanta());state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true)});
for(const id of ['add','check-availability','mobile-availability'])$(id).addEventListener('click',nextAvailable);
$('cancel-time').addEventListener('click',()=>{$('time-popover').hidden=true;document.querySelector('#days .selected')?.focus();notify('Choose a Monday to see session times.')});
$('custom-toggle').addEventListener('click',()=>{const open=$('custom-fields').hidden;$('custom-fields').hidden=!open;$('custom-toggle').setAttribute('aria-expanded',String(open));if(open){state.custom=true;updateCustom();$('custom-start').focus()}else{state.custom=false;state.start=780;renderTimes()}});
function updateCustom(){const value=$('custom-start').value;const [h,m]=value.split(':').map(Number);const n=h*60+m;try{sessionEnd(n,2);if(!value)throw new RangeError();state.start=n;state.hours=Math.min(state.hours,Math.floor((1320-n)/60));$('custom-error').textContent='';$('apply').disabled=false;for(const button of $('time-slots').children){button.classList.remove('active');button.setAttribute('aria-pressed','false')}return true}catch{$('custom-error').textContent='Choose a half-hour start between 9 AM and 8 PM.';$('apply').disabled=true;return false}}
$('custom-start').addEventListener('input',updateCustom);
function updateSummary(){
 $('summary-date').textContent=formatLongDate(state.date);$('summary-time').textContent=`${rangeLabel()} · Atlanta time`;
 $('duration-output').textContent=`${state.hours} hours`;$('total').replaceChildren(document.createTextNode(money(price(state.hours))));const usd=document.createElement('span');usd.textContent='USD';$('total').append(usd);
 $('less').disabled=state.hours<=2;$('more').disabled=state.hours>=8||state.start+(state.hours+1)*60>1320;
}
function step(name){for(const n of ['details','review','success'])$(`${n}-step`).hidden=n!==name;for(const [id,n] of [['step-one','details'],['step-two','review'],['step-three','success']])$(id).classList.toggle('active',name===n);$('booking-dialog').scrollTop=0}
function openBooking(){if(!isBookable(state.date,todayInAtlanta())){nextAvailable();return}if(state.custom&&!updateCustom())return;sessionEnd(state.start,state.hours);updateSummary();step('details');$('save-booking').disabled=false;previousFocus=document.activeElement;$('booking-dialog').showModal();$('edit-date').focus()}
$('apply').addEventListener('click',openBooking);
$('less').addEventListener('click',()=>{if(state.hours>2){state.hours--;updateSummary()}});$('more').addEventListener('click',()=>{if(state.hours<8&&state.start+(state.hours+1)*60<=1320){state.hours++;updateSummary()}});
function closeBooking(){$('booking-dialog').close();previousFocus?.focus()}
$('close-dialog').addEventListener('click',closeBooking);$('done').addEventListener('click',closeBooking);
$('edit-date').addEventListener('click',()=>{closeBooking();document.querySelector('#days .selected')?.focus();notify('Choose a different Monday or start time.')});
function addReview(label,value){const dt=document.createElement('dt');dt.textContent=label;const dd=document.createElement('dd');dd.textContent=value;$('review-list').append(dt,dd)}
$('booking-form').addEventListener('submit',event=>{event.preventDefault();if(!$('booking-form').reportValidity())return;
 if(!$('guest-name').value.trim()){$('guest-name').setCustomValidity('Enter your name.');$('guest-name').reportValidity();return}
 if(!isBookable(state.date,todayInAtlanta())){closeBooking();nextAvailable();notify('Please choose an upcoming Monday.');return}
 $('review-list').replaceChildren();addReview('Session','Monday Madness');addReview('Date',formatLongDate(state.date));addReview('Time',`${rangeLabel()} · Atlanta`);addReview('Duration',`${state.hours} hours · engineer support`);addReview('Name',$('guest-name').value.trim());addReview('Email',$('guest-email').value.trim());if($('guest-notes').value.trim())addReview('Notes',$('guest-notes').value.trim());$('review-total').textContent=`${money(price(state.hours))} USD`;step('review');$('save-booking').focus();
});
$('guest-name').addEventListener('input',()=>$('guest-name').setCustomValidity(''));
$('back-details').addEventListener('click',()=>{step('details');$('guest-name').focus()});
$('save-booking').addEventListener('click',()=>{
 if($('save-booking').disabled)return;
 if(!isBookable(state.date,todayInAtlanta())){closeBooking();nextAvailable();return}
 $('save-booking').disabled=true;
 const booking={id:`KYYBA-${crypto.randomUUID().slice(0,8).toUpperCase()}`,date:state.date,start:state.start,hours:state.hours,total:price(state.hours),name:$('guest-name').value.trim(),email:$('guest-email').value.trim(),notes:$('guest-notes').value.trim(),savedAt:new Date().toISOString(),status:'sample-only'};
 let stored=true;try{localStorage.setItem('kyyba-sample-booking',JSON.stringify(booking))}catch{stored=false}
 state.booking=booking;step('success');$('success-summary').textContent=`${formatLongDate(booking.date)} · ${rangeLabel(booking.start,booking.hours)} · Atlanta time`;$('save-reference').textContent=booking.id;
 $('success-step').querySelector('.preview-note').textContent=stored?'Saved on this device. This sample booking is not a confirmed studio reservation.':'Your sample is ready to download. Browser storage is unavailable, so it will not remain after closing this page. This is not a confirmed reservation.';
 $('download-calendar').focus();
});
function icsLocal(key,minutes){return key.replaceAll('-','')+`T${String(Math.floor(minutes/60)).padStart(2,'0')}${String(minutes%60).padStart(2,'0')}00`}
function foldIcs(text){return text.split('\r\n').map(line=>{let result='',width=0;for(const char of line){const size=new TextEncoder().encode(char).length;if(width+size>75){result+='\r\n ';width=1}result+=char;width+=size}return result}).join('\r\n')}
$('download-calendar').addEventListener('click',()=>{
 const b=state.booking;if(!b)return;
 const text=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//KYYBA//Monday Madness Preview//EN','CALSCALE:GREGORIAN','BEGIN:VTIMEZONE','TZID:America/New_York','BEGIN:STANDARD','DTSTART:19701101T020000','RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU','TZOFFSETFROM:-0400','TZOFFSETTO:-0500','TZNAME:EST','END:STANDARD','BEGIN:DAYLIGHT','DTSTART:19700308T020000','RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU','TZOFFSETFROM:-0500','TZOFFSETTO:-0400','TZNAME:EDT','END:DAYLIGHT','END:VTIMEZONE','BEGIN:VEVENT',`UID:${b.id}@kyyba-preview`,`DTSTAMP:${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'')}`,`DTSTART;TZID=America/New_York:${icsLocal(b.date,b.start)}`,`DTEND;TZID=America/New_York:${icsLocal(b.date,sessionEnd(b.start,b.hours))}`,'SUMMARY:KYYBA Monday Madness - SAMPLE ONLY','LOCATION:Atlanta\\, Georgia','DESCRIPTION:Sample booking only. This session has not been sent to or confirmed by KYYBA Music Studios. No payment taken.','STATUS:TENTATIVE','END:VEVENT','END:VCALENDAR',''].join('\r\n');
 const url=URL.createObjectURL(new Blob([foldIcs(text)],{type:'text/calendar;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`${b.id}.ics`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notify('Sample calendar event downloaded.');
});
for(const id of ['talk-team','mobile-team'])$(id).addEventListener('click',()=>{$('help-dialog').showModal()});$('close-help').addEventListener('click',()=>$('help-dialog').close());$('help-choose').addEventListener('click',()=>{$('help-dialog').close();nextAvailable()});
for(const dialog of document.querySelectorAll('dialog'))dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()});
$('days').addEventListener('keydown',e=>{if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;const buttons=[...$('days').querySelectorAll('button:not(:disabled)')];const i=buttons.indexOf(document.activeElement);if(i<0||!buttons.length)return;e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[n].focus()});
renderCalendar();renderTimes();
