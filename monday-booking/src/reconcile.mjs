import Stripe from 'stripe';
import { readConfig } from './config.mjs';
import { BookingStore } from './store.mjs';
import { createPaymentService } from './payments.mjs';
const config=readConfig();const store=new BookingStore(config.databasePath);
const stripe=new Stripe(config.secretKey,{maxNetworkRetries:2,timeout:15_000});
const service=createPaymentService({stripe,store,origin:config.origin,liveMode:config.liveMode});
let failures=0;
try{for(const booking of store.pendingRecovery(500)){try{await service.reconcileBooking(booking.id);console.log({bookingId:booking.id,status:store.get(booking.id).status})}catch(error){failures++;console.error({bookingId:booking.id,code:error.code||'FAILED'})}}}finally{store.close()}
if(failures)process.exitCode=1;
