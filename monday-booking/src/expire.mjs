// Staff-only command. Never expose this file as a public HTTP cancellation API.
import Stripe from 'stripe';
import { readConfig } from './config.mjs';
import { BookingStore } from './store.mjs';
import { createPaymentService } from './payments.mjs';
import { isId } from './validation.mjs';
const id=process.argv[2];if(!isId(id))throw new Error('Usage: npm run expire -- BOOKING_UUID');
const config=readConfig();const store=new BookingStore(config.databasePath);
const stripe=new Stripe(config.secretKey,{maxNetworkRetries:2,timeout:15_000});
const service=createPaymentService({stripe,store,origin:config.origin,liveMode:config.liveMode});
try{
 const booking=store.get(id);if(!booking)throw new Error('Booking not found.');
 if(booking.status==='confirmed')throw new Error('Already paid. Handle cancellation and any refund under the studio policy; this command will not release it.');
 if(booking.status==='payment_review')throw new Error('Manual review required. Resolve the payment in Stripe before any inventory changes.');
 await service.reconcileBooking(id);
 const current=store.get(id);
 if(current.status==='pending'){
  await stripe.checkout.sessions.expire(current.stripeSessionId);
  await service.reconcileBooking(id);
 }
 console.log({bookingId:id,status:store.get(id).status});
}finally{store.close()}
