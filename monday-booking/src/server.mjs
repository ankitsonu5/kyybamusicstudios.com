import Stripe from 'stripe';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { readConfig } from './config.mjs';
import { BookingStore } from './store.mjs';
import { createPaymentService } from './payments.mjs';
import { createApp } from './app.mjs';

const config = readConfig();
mkdirSync(dirname(config.databasePath), {recursive:true,mode:0o700});
process.umask(0o077);
const store = new BookingStore(config.databasePath);
const stripe = new Stripe(config.secretKey, {maxNetworkRetries:2,timeout:15_000});
const payments = createPaymentService({stripe,store,origin:config.origin,liveMode:config.liveMode});
const app = createApp({config,stripe,store,payments});
const server = app.listen(config.port,()=>console.log(`KYYBA booking server started in ${config.liveMode?'LIVE':'TEST'} mode on port ${config.port}.`));
server.requestTimeout=30_000;server.headersTimeout=15_000;
let reconciling=false;
const timer=setInterval(async()=>{
  if(reconciling)return;reconciling=true;
  try {for(const b of store.pendingRecovery(25)){try{await payments.reconcileBooking(b.id)}catch(e){console.warn({code:'BOOKING_RECONCILIATION_PENDING',bookingId:b.id,reason:e.code||'INTERNAL'})}}}
  finally{reconciling=false}
},60_000);
timer.unref();
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{clearInterval(timer);server.close(()=>{store.close();process.exit(0)});setTimeout(()=>process.exit(1),10_000).unref()});
