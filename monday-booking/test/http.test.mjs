import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import Stripe from 'stripe';
import { createApp } from '../src/app.mjs';
import { BookingStore } from '../src/store.mjs';
import { createPaymentService } from '../src/payments.mjs';
import { nextMonday } from '../public/booking-core.mjs';

const origin='http://localhost:3000', secret='whsec_unitsecret';
async function setup(t){
  const store=new BookingStore();const sessions=new Map();const sessionKeys=new Map();let count=0;
  const realStripe=new Stripe('sk_test_unit');
  const stripe={webhooks:realStripe.webhooks,checkout:{sessions:{
    async create(params,{idempotencyKey}){
      if(sessionKeys.has(idempotencyKey))return sessions.get(sessionKeys.get(idempotencyKey));
      const id=`cs_test_${++count}`;const session={id,url:`https://checkout.stripe.com/c/pay/${id}`,status:'open',payment_status:'unpaid',amount_total:params.line_items[0].price_data.unit_amount,currency:'usd',metadata:params.metadata,client_reference_id:params.client_reference_id,mode:'payment',livemode:false};
      sessions.set(id,session);sessionKeys.set(idempotencyKey,id);return session;
    },
    async retrieve(id){const session=sessions.get(id);if(!session)throw new Error('missing');return session;}
  }}};
  const payments=createPaymentService({stripe,store,origin,liveMode:false});
  const config={origin,liveMode:false,webhookSecret:secret,proxyHops:0};
  const app=createApp({config,stripe,store,payments,logger:{warn(){},error(){}}});
  const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}`;
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(()=>{store.close();resolve()})}));
  const boot=await fetch(url+'/api/bootstrap');const cookie=boot.headers.get('set-cookie').split(';')[0];
  const post=(body,headers={})=>fetch(url+'/api/checkout',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie,...headers},body:JSON.stringify(body)});
  const input=()=>({date:nextMonday(),start:540,hours:2,name:'Test Artist',email:'artist@example.test',notes:'',requestId:randomUUID()});
  return{store,stripe,sessions,post,input,url,cookie,realStripe};
}

test('bootstrap cookie and CSP protect the browser session without exposing secrets',async t=>{
 const s=await setup(t);const response=await fetch(s.url+'/api/bootstrap');
 assert.match(response.headers.get('set-cookie'),/HttpOnly/);assert.match(response.headers.get('set-cookie'),/SameSite=Lax/);
 assert.equal(response.headers.get('cache-control'),'no-store');
 const json=await response.json();assert.equal(json.testMode,true);assert.equal(json.rate,50);assert.equal('secretKey' in json,false);
 const page=await fetch(s.url+'/');assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);assert.equal(page.headers.get('x-content-type-options'),'nosniff');
});

test('checkout rejects CSRF, missing session, malformed fields, and tampered prices',async t=>{
 const s=await setup(t);assert.equal((await s.post(s.input(),{Origin:'https://evil.example'})).status,403);
 assert.equal((await s.post(s.input(),{Cookie:''})).status,401);
 assert.equal((await s.post({...s.input(),amount:1})).status,400);
 assert.equal((await s.post({...s.input(),hours:1})).status,400);
 assert.equal((await s.post({...s.input(),start:541})).status,400);
 assert.equal((await s.post({...s.input(),email:'bad\u0000@example.test'})).status,400);
 assert.equal((await s.post({...s.input(),date:'2020-01-06'})).status,400);
 assert.equal(s.store.listActive(nextMonday()).length,0);
});

test('checkout uses server price; replay is stable, overlapping request is rejected, and status is private',async t=>{
 const s=await setup(t);const body=s.input();const response=await s.post(body);assert.equal(response.status,201);const data=await response.json();
 assert.equal(data.total,10000);assert.equal(data.status,'pending');assert.match(data.checkoutUrl,/^https:\/\/checkout\.stripe\.com\//);
 const retry=await(await s.post(body)).json();assert.equal(retry.bookingId,data.bookingId);
 assert.equal((await s.post({...body,notes:'different'})).status,409);
 assert.equal((await s.post(s.input())).status,409);
 const unowned=await fetch(s.url+'/api/bookings/'+data.bookingId);assert.equal(unowned.status,404);
 const owned=await(await fetch(s.url+'/api/bookings/'+data.bookingId,{headers:{Cookie:s.cookie}})).json();assert.equal(owned.status,'pending');assert.equal('email' in owned,false);
 const recovered=await(await fetch(s.url+'/api/requests/'+body.requestId,{headers:{Cookie:s.cookie}})).json();assert.equal(recovered.id,data.bookingId);
 assert.equal((await fetch(s.url+'/api/requests/'+body.requestId)).status,404);
 // Merely opening the return URL must not confirm payment.
 await fetch(s.url+'/?booking='+data.bookingId,{headers:{Cookie:s.cookie}});assert.equal(s.store.get(data.bookingId).status,'pending');
});

test('a real signature is required; verified payment confirms once and resists out-of-order expiry',async t=>{
 const s=await setup(t);const booked=await(await s.post(s.input())).json();const booking=s.store.get(booked.bookingId);const session=s.sessions.get(booking.stripeSessionId);session.status='complete';session.payment_status='paid';
 const event={id:'evt_paid_test',type:'checkout.session.completed',livemode:false,data:{object:{id:session.id,metadata:session.metadata}}};
 const raw=JSON.stringify(event);
 const send=(body,signature)=>fetch(s.url+'/api/stripe/webhook',{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':signature},body});
 assert.equal((await send(raw,'forged')).status,400);assert.equal(s.store.get(booking.id).status,'pending');
 const signature=s.realStripe.webhooks.generateTestHeaderString({payload:raw,secret});
 assert.equal((await send(raw+' ',signature)).status,400);
 assert.equal((await send(raw,signature)).status,200);assert.equal(s.store.get(booking.id).status,'confirmed');
 assert.equal((await send(raw,signature)).status,200);assert.equal(s.store.listOutbox().length,1);
 const expired={...event,id:'evt_old_expiry',type:'checkout.session.expired'};const old=JSON.stringify(expired);
 assert.equal((await send(old,s.realStripe.webhooks.generateTestHeaderString({payload:old,secret}))).status,200);
 assert.equal(s.store.get(booking.id).status,'confirmed');assert.equal(s.store.listActive(booking.date).length,1);
});

test('only verified provider expiry releases an unpaid booking',async t=>{
 const s=await setup(t);const data=await(await s.post(s.input())).json();const booking=s.store.get(data.bookingId);
 await fetch(s.url+'/?booking='+booking.id+'&checkout=cancelled',{headers:{Cookie:s.cookie}});assert.equal(s.store.listActive(booking.date).length,1);
 const session=s.sessions.get(booking.stripeSessionId);session.status='expired';
 const event={id:'evt_expired_test',type:'checkout.session.expired',livemode:false,data:{object:{id:session.id,metadata:session.metadata}}};const raw=JSON.stringify(event);
 const signature=s.realStripe.webhooks.generateTestHeaderString({payload:raw,secret});
 const res=await fetch(s.url+'/api/stripe/webhook',{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':signature},body:raw});assert.equal(res.status,200);assert.equal(s.store.get(booking.id).status,'expired');assert.equal(s.store.listActive(booking.date).length,0);
});
