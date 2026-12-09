import {todayInAtlanta,parseDate,isBookable,nextMonday,monthCells,timeLabel,sessionEnd,price,formatLongDate} from './booking-core.mjs';

const $ = id => document.getElementById(id);
const shortDate = key => new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).format(parseDate(key));
const money = amount => `$${amount}`;
const state = {today:todayInAtlanta(),date:nextMonday(),start:780,hours:2,custom:false,booking:null,ready:false,availability:null,availabilityKey:null,loading:false,submitting:false,requestId:null,requestPayload:null};
const first = parseDate(state.date); state.year=first.getUTCFullYear();state.month=first.getUTCMonth();
const times=[540,630,780,870];
const availabilityCache=new Map(), pendingAvailability=new Map();
let toastTimer,previousFocus,availabilityVersion=0,pollTimer,pollDeadline=0,checking=false,bootstrapPromise;
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function notify(message){$('toast').textContent=message;$('toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),4500)}
function rangeLabel(start=state.start,hours=state.hours){return `${timeLabel(start)} – ${timeLabel(sessionEnd(start,hours))}`}
function rememberBooking(id){try{sessionStorage.setItem('kyyba-booking-reference',id)}catch{}}
function forgetBooking(){try{sessionStorage.removeItem('kyyba-booking-reference')}catch{}}
function lastBooking(){try{return sessionStorage.getItem('kyyba-booking-reference')}catch{return null}}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function storedIntent(){try{const intent=JSON.parse(sessionStorage.getItem('kyyba-checkout-intent'));return intent&&UUID.test(intent.requestId)&&/^[0-9a-f]{64}$/.test(intent.fingerprint)?intent:null}catch{return null}}
function clearIntent(){state.requestId=null;state.requestPayload=null;try{sessionStorage.removeItem('kyyba-checkout-intent')}catch{}}
async function checkoutIntent(payload){
 const canonical=JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map(key=>[key,payload[key]])));
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));const fingerprint=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
 const saved=storedIntent();if(state.requestPayload!==fingerprint){state.requestPayload=fingerprint;state.requestId=saved?.fingerprint===fingerprint?saved.requestId:crypto.randomUUID();forgetBooking();const page=new URL(location.href);page.searchParams.delete('booking');page.searchParams.delete('checkout');history.replaceState(null,'',page.pathname+page.search+page.hash)}
 const intent={requestId:state.requestId,fingerprint};try{sessionStorage.setItem('kyyba-checkout-intent',JSON.stringify(intent))}catch{}return intent.requestId;
}
async function recoverIntent(){const intent=storedIntent();if(!intent)return null;try{const booking=await api(`/api/requests/${encodeURIComponent(intent.requestId)}`);if(!booking||!UUID.test(booking.id))return null;rememberBooking(booking.id);return booking}catch(error){if(error.status!==404)throw error;return null}}

async function api(path,options={}){
 const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),12000);
 try{const response=await fetch(path,{credentials:'same-origin',cache:'no-store',...options,signal:controller.signal});const body=await response.json().catch(()=>({}));if(!response.ok){const error=new Error(body.message||'The booking service is unavailable. Please try again.');error.code=body.error;error.status=response.status;error.bookingId=body.bookingId;throw error}return body}
 catch(error){if(error.name==='AbortError')throw new Error('The booking service took too long to respond. Please try again.');throw error}finally{clearTimeout(timeout)}
}
async function bootstrap(){
 if(state.ready)return;if(bootstrapPromise)return bootstrapPromise;
 bootstrapPromise=api('/api/bootstrap').then(config=>{state.ready=true;document.querySelector('.preview-badge').textContent=config.testMode?'TEST PAYMENT':'SECURE PAYMENT'}).catch(error=>{state.ready=false;throw error}).finally(()=>{bootstrapPromise=null});return bootstrapPromise;
}
function selectionKey(date=state.date,hours=state.hours){return `${date}|${hours}`}
function slotAvailable(start=state.start){return state.ready&&!state.loading&&state.availabilityKey===selectionKey()&&state.availability?.some(slot=>slot.start===start&&slot.available)===true}
function updatePaymentControls(){const allowed=slotAvailable()&&!state.submitting;$('apply').disabled=!allowed;$('save-booking').disabled=!allowed;const submit=$('booking-form').querySelector('[type="submit"]');submit.disabled=!allowed}
function renderCalendar(animate=false){
 state.today=todayInAtlanta();const cells=monthCells(state.year,state.month,state.today);
 $('month-heading').textContent=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(state.year,state.month,1))).replace(' ', ', ');
 const focusedDate=document.activeElement?.dataset?.date;const grid=$('days');grid.replaceChildren();grid.style.setProperty('--rows',cells.length/7);
 for(const cell of cells){const cached=availabilityCache.get(selectionKey(cell.key,2));const knownAvailable=cached?.some(slot=>slot.available);const available=cell.bookable&&knownAvailable!==false;const b=document.createElement('button');b.type='button';b.className='day';b.textContent=cell.day;b.dataset.date=cell.key;b.disabled=!available;b.setAttribute('aria-label',`${formatLongDate(cell.key)}${available?(knownAvailable?', available Monday':', check Monday availability'):', unavailable'}`);b.setAttribute('aria-pressed',String(cell.key===state.date));if(!cell.inMonth)b.classList.add('outside');if(cell.key===state.today)b.classList.add('today-marker');if(available){b.classList.add('available');if(knownAvailable){const dot=document.createElement('i');dot.className='availability-dot';dot.setAttribute('aria-hidden','true');b.append(dot)}b.addEventListener('click',()=>selectDate(cell.key))}if(cell.key===state.date)b.classList.add('selected');grid.append(b)}
 $('selected-date').textContent=`Selected: ${shortDate(state.date)}`;
 $('previous').disabled=state.year===Number(state.today.slice(0,4))&&state.month===Number(state.today.slice(5,7))-1;$('previous').style.opacity=$('previous').disabled?'.3':'1';
 if(focusedDate)grid.querySelector(`[data-date="${focusedDate}"]:not(:disabled)`)?.focus({preventScroll:true});if(animate){grid.classList.remove('month-enter');void grid.offsetWidth;grid.classList.add('month-enter')}
}
function renderTimes(){
 const focusedStart=document.activeElement?.dataset?.start;$('time-heading').textContent=formatLongDate(state.date);$('time-slots').replaceChildren();
 for(const start of times){const b=document.createElement('button');b.type='button';b.className='time-slot';b.dataset.start=start;let valid=true;try{b.textContent=rangeLabel(start,state.hours)}catch{b.textContent=timeLabel(start);valid=false}b.disabled=!valid||!state.availability?.some(slot=>slot.start===start&&slot.available)||state.loading;b.setAttribute('aria-pressed',String(!state.custom&&state.start===start));if(!state.custom&&state.start===start)b.classList.add('active');b.addEventListener('click',()=>{state.start=start;state.custom=false;$('custom-fields').hidden=true;$('custom-toggle').setAttribute('aria-expanded','false');renderTimes();updateSummary()});$('time-slots').append(b)}
 $('time-popover').hidden=false;$('custom-toggle').classList.toggle('active',state.custom);updatePaymentControls();if(focusedStart)$('time-slots').querySelector(`[data-start="${focusedStart}"]:not(:disabled)`)?.focus({preventScroll:true});
}
async function fetchAvailability(date,hours,{fresh=false}={}){
 const key=selectionKey(date,hours);if(!fresh&&availabilityCache.has(key))return availabilityCache.get(key);if(pendingAvailability.has(key))return pendingAvailability.get(key);
 const promise=api(`/api/availability?date=${encodeURIComponent(date)}&hours=${hours}`).then(data=>{if(!Array.isArray(data.slots))throw new Error('Availability could not be verified.');availabilityCache.set(key,data.slots);return data.slots}).finally(()=>pendingAvailability.delete(key));pendingAvailability.set(key,promise);return promise;
}
async function refreshAvailability({fresh=true,announce=true}={}){
 const version=++availabilityVersion,date=state.date,hours=state.hours;state.loading=true;state.availability=null;state.availabilityKey=null;renderTimes();$('availability-status').classList.add('sr-only');$('availability-status').textContent='Checking session availability.';
 try{await bootstrap();const slots=await fetchAvailability(date,hours,{fresh});if(version!==availabilityVersion)return false;state.availability=slots;state.availabilityKey=selectionKey(date,hours);state.loading=false;renderTimes();renderCalendar();const available=slotAvailable();$('availability-status').textContent=available?'Selected session is currently available.': 'This time is unavailable for the selected duration. Choose another time.';if(!available&&announce)notify('This time is unavailable for that duration. Choose another start time.');return available}
 catch(error){if(version!==availabilityVersion)return false;state.loading=false;state.availability=null;state.availabilityKey=null;renderTimes();$('availability-status').classList.remove('sr-only');$('availability-status').classList.add('preview-note');$('availability-status').textContent=error.message+' Choose a Monday to retry.';if(announce)notify(error.message);return false}
}
async function loadMonthAvailability(){
 const year=state.year,month=state.month;await Promise.allSettled(monthCells(year,month,state.today).filter(cell=>cell.bookable).map(async cell=>{await fetchAvailability(cell.key,2);if(year===state.year&&month===state.month)renderCalendar()}));
}
function selectDate(key){if(!isBookable(key,todayInAtlanta())){notify('Please choose an upcoming Monday.');return}state.date=key;renderCalendar();refreshAvailability();$('time-popover').animate([{opacity:.45,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:reducedMotion()?0:220,easing:'ease-out'});if(innerWidth<=900)$('time-popover').scrollIntoView({behavior:reducedMotion()?'auto':'smooth',block:'nearest'})}
function moveMonth(delta){const d=new Date(Date.UTC(state.year,state.month+delta,1));state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true);if(state.ready)loadMonthAvailability()}
async function nextAvailable(){
 try{await bootstrap();let candidate=nextMonday(todayInAtlanta()),chosen=null;for(let week=0;week<52;week++){const slots=await fetchAvailability(candidate,state.hours,{fresh:true});const available=slots.filter(slot=>slot.available);if(available.length){chosen={date:candidate,slots:available};break}candidate=nextMonday(candidate)}if(!chosen){notify('No sessions are available in the current booking window.');return}state.date=chosen.date;if(!chosen.slots.some(slot=>slot.start===state.start))state.start=chosen.slots[0].start;state.custom=!times.includes(state.start);$('custom-fields').hidden=!state.custom;$('custom-toggle').setAttribute('aria-expanded',String(state.custom));if(state.custom)$('custom-start').value=`${String(Math.floor(state.start/60)).padStart(2,'0')}:${String(state.start%60).padStart(2,'0')}`;const d=parseDate(state.date);state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true);await refreshAvailability({fresh:false});loadMonthAvailability();const cal=document.querySelector('.calendar');cal.classList.remove('attention');void cal.offsetWidth;cal.classList.add('attention');cal.scrollIntoView({block:'center',behavior:reducedMotion()?'auto':'smooth'});$('days').querySelector('.selected')?.focus({preventScroll:true})}catch(error){notify(error.message)}
}
$('previous').addEventListener('click',()=>moveMonth(-1));$('next').addEventListener('click',()=>moveMonth(1));$('today').addEventListener('click',()=>{const d=parseDate(todayInAtlanta());state.year=d.getUTCFullYear();state.month=d.getUTCMonth();renderCalendar(true);if(state.ready)loadMonthAvailability()});
for(const id of ['add','check-availability','mobile-availability'])$(id).addEventListener('click',nextAvailable);
$('cancel-time').addEventListener('click',()=>{$('time-popover').hidden=true;document.querySelector('#days .selected')?.focus();notify('Choose a Monday to see session times.')});
$('custom-toggle').addEventListener('click',()=>{const open=$('custom-fields').hidden;$('custom-fields').hidden=!open;$('custom-toggle').setAttribute('aria-expanded',String(open));if(open){state.custom=true;updateCustom();$('custom-start').focus()}else{state.custom=false;state.start=780;renderTimes()}});
function updateCustom(){const value=$('custom-start').value;const [h,m]=value.split(':').map(Number);const n=h*60+m;try{sessionEnd(n,state.hours);if(!value)throw new RangeError();state.start=n;const allowed=slotAvailable(n);$('custom-error').textContent=allowed?'':state.loading?'Checking availability…':'This start time is unavailable for the selected duration.';renderTimes();updateSummary();return allowed}catch{$('custom-error').textContent='Choose a half-hour start after 9 AM that finishes by 10 PM.';$('apply').disabled=true;$('save-booking').disabled=true;return false}}
$('custom-start').addEventListener('input',updateCustom);
function updateSummary(){
 $('summary-date').textContent=formatLongDate(state.date);let range='Choose an available start time';try{range=rangeLabel()}catch{}$('summary-time').textContent=`${range} · Atlanta time`;$('duration-output').textContent=`${state.hours} hours`;$('total').replaceChildren(document.createTextNode(money(price(state.hours))));const usd=document.createElement('span');usd.textContent='USD';$('total').append(usd);$('less').disabled=state.hours<=2;$('more').disabled=state.hours>=8||state.start+(state.hours+1)*60>1320;updatePaymentControls();
}
function step(name){for(const n of ['details','review','payment','success'])$(`${n}-step`).hidden=n!==name;for(const [id,n] of [['step-one','details'],['step-two','review'],['step-three',name==='success'?'success':'payment']])$(id).classList.toggle('active',name===n);$('booking-dialog').scrollTop=0}
function showDialog(){if(!$('booking-dialog').open){previousFocus=document.activeElement;$('booking-dialog').showModal()}}
async function openBooking(){if(!isBookable(state.date,todayInAtlanta())){nextAvailable();return}if(!await refreshAvailability({fresh:true}))return;if(state.custom&&!updateCustom())return;updateSummary();step('details');showDialog();$('edit-date').focus()}
$('apply').addEventListener('click',openBooking);
async function changeHours(delta){if(state.submitting)return;const hours=state.hours+delta;if(hours<2||hours>8||state.start+hours*60>1320)return;state.hours=hours;updateSummary();await refreshAvailability();updateSummary()}
$('less').addEventListener('click',()=>changeHours(-1));$('more').addEventListener('click',()=>changeHours(1));
function stopPolling(){clearTimeout(pollTimer);pollTimer=null}
function closeBooking(){stopPolling();$('booking-dialog').close();previousFocus?.focus()}
for(const id of ['close-dialog','done','payment-done'])$(id).addEventListener('click',closeBooking);$('booking-dialog').addEventListener('close',stopPolling);
$('edit-date').addEventListener('click',()=>{closeBooking();document.querySelector('#days .selected')?.focus();notify('Choose a different Monday or start time.')});
function addReview(label,value){const dt=document.createElement('dt');dt.textContent=label;const dd=document.createElement('dd');dd.textContent=value;$('review-list').append(dt,dd)}
$('booking-form').addEventListener('submit',async event=>{event.preventDefault();if(!$('booking-form').reportValidity())return;if(!$('guest-name').value.trim()){$('guest-name').setCustomValidity('Enter your name.');$('guest-name').reportValidity();return}if(!isBookable(state.date,todayInAtlanta())){closeBooking();nextAvailable();return}if(!await refreshAvailability({fresh:true}))return;$('review-list').replaceChildren();addReview('Session','Monday Madness');addReview('Date',formatLongDate(state.date));addReview('Time',`${rangeLabel()} · Atlanta`);addReview('Duration',`${state.hours} hours · engineer support`);addReview('Name',$('guest-name').value.trim());addReview('Email',$('guest-email').value.trim());if($('guest-notes').value.trim())addReview('Notes',$('guest-notes').value.trim());$('review-total').textContent=`${money(price(state.hours))} USD`;step('review');$('save-booking').focus()});
$('guest-name').addEventListener('input',()=>$('guest-name').setCustomValidity(''));
$('back-details').addEventListener('click',()=>{step('details');$('guest-name').focus()});
function checkoutRedirect(value){const url=new URL(value);if(url.origin!=='https://checkout.stripe.com'||url.username||url.password)throw new Error('The payment destination could not be verified.');location.assign(url.href)}
$('save-booking').addEventListener('click',async()=>{
 if(state.submitting||!slotAvailable())return;state.submitting=true;updatePaymentControls();
 const payload={date:state.date,start:state.start,hours:state.hours,name:$('guest-name').value.trim(),email:$('guest-email').value.trim(),notes:$('guest-notes').value.trim()};
 try{await bootstrap();await checkoutIntent(payload);const result=await api('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,requestId:state.requestId})});rememberBooking(result.bookingId);if(result.status==='confirmed'){await checkBooking(result.bookingId,{restart:true});return}if(!result.checkoutUrl){await checkBooking(result.bookingId,{restart:true});return}checkoutRedirect(result.checkoutUrl)}
 catch(error){if(error.bookingId){rememberBooking(error.bookingId);await checkBooking(error.bookingId,{restart:true});return}if(!error.status||error.status>=500){try{const recovered=await recoverIntent();if(recovered){await checkBooking(recovered.id,{restart:true});return}}catch{}}notify(error.message);if(error.status===409)await refreshAvailability({fresh:true})}
 finally{state.submitting=false;updatePaymentControls()}
});
function showBooking(booking){
 state.booking=booking;showDialog();$('payment-reference').textContent=booking.id;$('payment-session').textContent=`${formatLongDate(booking.date)} · ${rangeLabel(booking.start,booking.hours)}`;
 if(booking.status==='confirmed'){stopPolling();step('success');$('success-summary').textContent=`${formatLongDate(booking.date)} · ${rangeLabel(booking.start,booking.hours)} · Atlanta time · ${money(booking.total/100)} USD`;$('save-reference').textContent=booking.id;$('download-calendar').disabled=false;return}
 step('payment');$('resume-checkout').hidden=!booking.checkoutUrl||!['creating','pending'].includes(booking.status);
 const statuses={creating:['Preparing secure Checkout.','The booking server is recovering the payment session. Your booking is not confirmed yet. Please check again shortly.'],pending:['Awaiting payment confirmation.','Your session is held while Stripe Checkout is open. Complete payment or check again if you have already paid. Your booking is not confirmed yet.'],expired:['Checkout expired.','This unpaid Checkout session has expired. The reserved time has been released. Choose a session to start a new booking.'],payment_review:['Payment needs review.','The booking server detected a payment detail that needs studio review. Do not pay again. Keep this booking reference for the studio.']};const [heading,message]=statuses[booking.status]||['Payment status unavailable.','Your booking has not been confirmed. Please check again.'];$('payment-heading').textContent=heading;$('payment-message').textContent=message;$('check-payment').hidden=booking.status==='expired';if(booking.status==='expired'){forgetBooking();clearIntent();availabilityCache.clear();refreshAvailability({fresh:true,announce:false})}
}
async function checkBooking(id,{restart=false}={}){
 if(checking)return;checking=true;if(restart){stopPolling();pollDeadline=Date.now()+60000}try{const booking=await api(`/api/bookings/${encodeURIComponent(id)}`);showBooking(booking);if(['creating','pending'].includes(booking.status)&&Date.now()<pollDeadline&&$('booking-dialog').open)pollTimer=setTimeout(()=>checkBooking(id),3000)}catch(error){showDialog();step('payment');$('payment-heading').textContent='Payment status unavailable.';$('payment-message').textContent=error.status===404?'This booking is unavailable in this browser. Return using the same browser that started Checkout, or keep your booking reference for the studio.':`${error.message} Your booking is not confirmed on this screen. Please check again.`;$('payment-reference').textContent=id;$('payment-session').textContent='';$('resume-checkout').hidden=true;$('check-payment').hidden=false;state.booking={id,status:'unknown'};if(error.status===404)forgetBooking()}finally{checking=false}
}
$('check-payment').addEventListener('click',()=>{if(state.booking?.id)checkBooking(state.booking.id,{restart:true})});
$('resume-checkout').addEventListener('click',()=>{try{if(state.booking?.checkoutUrl)checkoutRedirect(state.booking.checkoutUrl)}catch(error){notify(error.message)}});
function icsLocal(key,minutes){return key.replaceAll('-','')+`T${String(Math.floor(minutes/60)).padStart(2,'0')}${String(minutes%60).padStart(2,'0')}00`}
function foldIcs(text){return text.split('\r\n').map(line=>{let result='',width=0;for(const char of line){const size=new TextEncoder().encode(char).length;if(width+size>75){result+='\r\n ';width=1}result+=char;width+=size}return result}).join('\r\n')}
$('download-calendar').addEventListener('click',()=>{
 const b=state.booking;if(!b||b.status!=='confirmed')return;
 const text=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//KYYBA//Monday Madness Booking//EN','CALSCALE:GREGORIAN','BEGIN:VTIMEZONE','TZID:America/New_York','BEGIN:STANDARD','DTSTART:19701101T020000','RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU','TZOFFSETFROM:-0400','TZOFFSETTO:-0500','TZNAME:EST','END:STANDARD','BEGIN:DAYLIGHT','DTSTART:19700308T020000','RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU','TZOFFSETFROM:-0500','TZOFFSETTO:-0400','TZNAME:EDT','END:DAYLIGHT','END:VTIMEZONE','BEGIN:VEVENT',`UID:${b.id}@kyyba-booking`,`DTSTAMP:${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'')}`,`DTSTART;TZID=America/New_York:${icsLocal(b.date,b.start)}`,`DTEND;TZID=America/New_York:${icsLocal(b.date,sessionEnd(b.start,b.hours))}`,'SUMMARY:KYYBA Monday Madness','LOCATION:112 Centennial Olympic Park Dr SW\\, Atlanta\\, GA 30313',`DESCRIPTION:Booking reference ${b.id}. Payment verified by the booking server.`,'STATUS:CONFIRMED','END:VEVENT','END:VCALENDAR',''].join('\r\n');
 const url=URL.createObjectURL(new Blob([foldIcs(text)],{type:'text/calendar;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`KYYBA-${b.id}.ics`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notify('Confirmed session calendar event downloaded.');
});
$('close-help').addEventListener('click',()=>$('help-dialog').close());$('help-choose').addEventListener('click',()=>{$('help-dialog').close();nextAvailable()});
for(const dialog of document.querySelectorAll('dialog'))dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()});
$('days').addEventListener('keydown',e=>{if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;const buttons=[...$('days').querySelectorAll('button:not(:disabled)')];const i=buttons.indexOf(document.activeElement);if(i<0||!buttons.length)return;e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;buttons[n].focus()});
renderCalendar();renderTimes();updateSummary();
(async()=>{try{await bootstrap();refreshAvailability({fresh:true,announce:false});loadMonthAvailability();const params=new URLSearchParams(location.search);const reference=params.get('booking')||lastBooking();if(reference&&UUID.test(reference)){rememberBooking(reference);await checkBooking(reference,{restart:true})}else{const recovered=await recoverIntent();if(recovered)await checkBooking(recovered.id,{restart:true})}}catch(error){notify(error.message)}})();
