import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { InputError, isId, validateCheckout, validateDate, validateHours } from './validation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export function createApp({ config, stripe, store, payments, logger = console, publicDir = fileURLToPath(new URL('../public', import.meta.url)) }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.proxyHops) app.set('trust proxy', config.proxyHops);
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'"], styleSrcAttr: ["'unsafe-inline'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"],
      connectSrc: ["'self'"], frameSrc: ["'none'"], frameAncestors: ["'none'"], objectSrc: ["'none'"],
      baseUri: ["'none'"], formAction: ["'self'"], upgradeInsecureRequests: config.origin.startsWith('https:') ? [] : null,
    } },
    strictTransportSecurity: config.origin.startsWith('https:') ? { maxAge: 31536000, includeSubDomains: false } : false,
    referrerPolicy: { policy: 'no-referrer' },
  }));
  app.use((req,res,next) => { res.set('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()'); next(); });

  // Stripe signatures require the untouched bytes. Keep this route above express.json().
  app.post('/api/stripe/webhook', express.raw({type:'application/json',limit:'256kb'}), async (req,res) => {
    let event;
    try {
      if (!Buffer.isBuffer(req.body) || !req.get('Stripe-Signature')) return res.status(400).json({error:'INVALID_SIGNATURE'});
      event = stripe.webhooks.constructEvent(req.body, req.get('Stripe-Signature'), config.webhookSecret);
      if (event.livemode !== config.liveMode) return res.status(400).json({error:'WRONG_PAYMENT_MODE'});
    } catch { return res.status(400).json({error:'INVALID_SIGNATURE'}); }
    try { await payments.handleWebhook(event); return res.json({received:true}); }
    catch (error) {
      logger.error({code:'WEBHOOK_RETRY_REQUIRED', eventId:event.id, reason:error.code || 'INTERNAL'});
      return res.status(500).json({error:'WEBHOOK_RETRY_REQUIRED'});
    }
  });

  app.use('/api', (req,res,next) => {res.set('Cache-Control','no-store');next();});
  app.use('/api', rateLimit({windowMs:60_000,limit:150,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'RATE_LIMITED',message:'Please wait a minute and try again.'}}));
  app.use(express.json({limit:'12kb',strict:true,type:'application/json'}));
  const cookieName = config.origin.startsWith('https:') ? '__Host-kyyba_owner' : 'kyyba_owner';
  function owner(req) {
    const cookies = (req.headers.cookie || '').split(';').map(v=>v.trim());
    const matches = cookies.filter(v=>v.startsWith(cookieName+'='));
    if (matches.length !== 1) return null;
    const token = matches[0].slice(cookieName.length+1);
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? hash(token) : null;
  }
  app.get('/api/bootstrap', (req,res) => {
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('Origin') && req.get('Origin') !== config.origin)) return res.status(403).json({error:'ORIGIN_REJECTED'});
    if (!owner(req)) res.cookie(cookieName, randomBytes(32).toString('base64url'), {httpOnly:true,secure:config.origin.startsWith('https:'),sameSite:'lax',path:'/',maxAge:30*24*60*60*1000});
    res.json({testMode:!config.liveMode,currency:'usd',rate:50,minHours:2,maxHours:8,bookingHorizonDays:365});
  });
  app.get('/api/availability', (req,res,next) => {
    try {
      if (typeof req.query.date !== 'string' || typeof req.query.hours !== 'string') throw new InputError('Provide a date and hours.');
      const date = validateDate(req.query.date); const hours = validateHours(req.query.hours);
      const active = store.listActive(date);
      const slots = [];
      for(let start=540;start+hours*60<=1320;start+=30) slots.push({start,available:!active.some(b=>start<b.start+b.hours*60&&start+hours*60>b.start)});
      res.json({date,hours,slots});
    } catch(error) {next(error);}
  });
  const checkoutLimiter=rateLimit({windowMs:15*60_000,limit:12,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'RATE_LIMITED',message:'Too many payment attempts. Please wait and try again.'}});
  app.post('/api/checkout', checkoutLimiter, async (req,res,next) => {
    try {
      if (req.get('Origin') !== config.origin) throw new InputError('Open the booking page on the configured website origin.','ORIGIN_REJECTED',403);
      if (!req.is('application/json')) throw new InputError('Send application/json.','INVALID_CONTENT_TYPE',415);
      const ownerHash = owner(req);
      if (!ownerHash) throw new InputError('Reload the booking page to start a secure session.','SESSION_REQUIRED',401);
      const input = validateCheckout(req.body);
      const result = await payments.createCheckout(input,ownerHash);
      res.status(201).json(result);
    } catch(error) {next(error);}
  });
  app.get('/api/bookings/:id', async(req,res,next)=>{
    try {
      const ownerHash = owner(req);
      if (!isId(req.params.id) || !ownerHash) return res.status(404).json({error:'NOT_FOUND',message:'Booking not found for this browser.'});
      let booking=store.getOwned(req.params.id,ownerHash);
      if (!booking) return res.status(404).json({error:'NOT_FOUND',message:'Booking not found for this browser.'});
      if (['creating','pending'].includes(booking.status)) {
        try { await payments.reconcileBooking(booking.id); }
        catch(error) {logger.warn({code:'RECONCILIATION_PENDING',bookingId:booking.id,reason:error.code||'INTERNAL'});}
        booking=store.getOwned(req.params.id,ownerHash);
      }
      res.json({id:booking.id,date:booking.date,start:booking.start,hours:booking.hours,total:booking.amount,currency:booking.currency,status:booking.status,confirmedAt:booking.confirmedAt,checkoutUrl:booking.status==='pending'?booking.checkoutUrl:null});
    } catch(error) {next(error);}
  });
  app.get('/api/requests/:id', async(req,res,next)=>{
    try {
      const ownerHash=owner(req);
      if(!isId(req.params.id)||!ownerHash)return res.status(404).json({error:'NOT_FOUND',message:'Booking request not found for this browser.'});
      let booking=store.findByRequest(ownerHash,req.params.id);
      if(!booking)return res.status(404).json({error:'NOT_FOUND',message:'Booking request not found for this browser.'});
      if(['creating','pending'].includes(booking.status)){
        try{await payments.reconcileBooking(booking.id)}catch(error){logger.warn({code:'RECONCILIATION_PENDING',bookingId:booking.id,reason:error.code||'INTERNAL'})}
        booking=store.getOwned(booking.id,ownerHash);
      }
      return res.json({id:booking.id,date:booking.date,start:booking.start,hours:booking.hours,total:booking.amount,currency:booking.currency,status:booking.status,confirmedAt:booking.confirmedAt,checkoutUrl:booking.status==='pending'?booking.checkoutUrl:null});
    }catch(error){next(error)}
  });
  app.use('/api', (req,res)=>res.status(404).json({error:'NOT_FOUND'}));
  app.use(express.static(publicDir,{dotfiles:'deny',index:'index.html',etag:true,maxAge:0}));
  app.use((req,res)=>res.status(404).send('Not found'));
  app.use((error,req,res,next)=>{
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return res.status(413).json({error:'REQUEST_TOO_LARGE',message:'Request is too large.'});
    if (error instanceof SyntaxError && error.status===400) return res.status(400).json({error:'INVALID_JSON',message:'Send valid JSON.'});
    const codes={SLOT_UNAVAILABLE:[409,'That time was just reserved. Choose another start time.'],REQUEST_CONFLICT:[409,'This request ID was already used for different details. Start a new booking.'],GATEWAY_PENDING:[503,'Payment setup is being checked. Do not create another booking; check the existing booking status.'],PENDING_MANUAL_REVIEW:[503,'This payment setup needs studio review. Do not pay again.']};
    const mapped=codes[error.code];
    if (error instanceof InputError || mapped || (error.status && error.status<500)) return res.status(error.status||mapped?.[0]||400).json({error:error.code||'REQUEST_FAILED',message:mapped?.[1]||error.message,...(error.bookingId?{bookingId:error.bookingId}:{})});
    logger.error({code:'REQUEST_FAILED',reason:error.code||'INTERNAL'});
    return res.status(503).json({error:'SERVICE_UNAVAILABLE',message:'Booking service is temporarily unavailable. Please try again.'});
  });
  return app;
}
