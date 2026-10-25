import Fastify from 'fastify';
import rawBody from 'fastify-raw-body';
import {createHmac,timingSafeEqual} from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {z} from 'zod';
import {Store,distanceKm,normalizeMedicine,SearchStatus} from '../modules/core/domain.js';
import {MockMessagingProvider,WhatsAppCloudProvider,DialMessagingProvider,MessagingProvider} from '../infrastructure/messaging/providers.js';
import {env,settings} from '../config/env.js';

const defaultStore = new Store();
let defaultMessaging: MessagingProvider;
if (env.WHATSAPP_PROVIDER === 'cloud' && env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) {
  defaultMessaging = new WhatsAppCloudProvider(env.WHATSAPP_ACCESS_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID);
} else if (env.WHATSAPP_PROVIDER === 'dial' && env.DIAL_API_KEY) {
  defaultMessaging = new DialMessagingProvider(env.DIAL_API_KEY, env.DIAL_PHONE_NUMBER, env.DIAL_BASE_URL);
} else {
  defaultMessaging = new MockMessagingProvider();
}
const auth=(req:any,reply:any)=>{if(env.ADMIN_API_KEY&&req.headers['x-admin-key']!==env.ADMIN_API_KEY)return reply.code(401).send({error:{code:'UNAUTHORIZED',message:'Unauthorized'}});};
const validDialSignature = (req: any) => {
  if (!env.DIAL_WEBHOOK_SECRET) return env.NODE_ENV !== 'production';
  const sigHeader = String(req.headers['x-dial-signature'] || '');
  if (!sigHeader) return false;

  let timestampStr = String(req.headers['x-dial-timestamp'] || '');
  let signatureHex = sigHeader;

  // Support official Dial format: "t=<unix-seconds>,v1=<hex-hmac>"
  if (sigHeader.includes('t=') && sigHeader.includes('v1=')) {
    const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.split('=')));
    timestampStr = parts.t || '';
    signatureHex = parts.v1 || '';
  }

  if (!signatureHex || !timestampStr) return false;
  const ts = Number(timestampStr);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) >= 300) return false;
  if (typeof req.rawBody !== 'string') return false;

  const payloadToSign = `${timestampStr}.${req.rawBody}`;
  const expected = createHmac('sha256', env.DIAL_WEBHOOK_SECRET).update(payloadToSign).digest('hex');

  const a = Buffer.from(signatureHex, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
};
const validSignature=(req:any)=>{if(!env.WHATSAPP_APP_SECRET)return env.NODE_ENV!=='production';const ts=Number(req.headers['x-hub-timestamp']||0);if(!ts||Math.abs(Date.now()/1000-ts)>300)return false;const signature=String(req.headers['x-hub-signature-256']||'');if(!signature.startsWith('sha256='))return false;const expected=createHmac('sha256',env.WHATSAPP_APP_SECRET).update(req.rawBody||'').digest('hex');const a=Buffer.from(signature.slice(7)),b=Buffer.from(expected);return a.length===b.length&&timingSafeEqual(a,b);};
export interface BuildAppOptions {
  messaging?: MessagingProvider;
  store?: Store;
}

export function buildApp(options?: BuildAppOptions){
 const store = options?.store || defaultStore;
 let messaging: MessagingProvider = options?.messaging || defaultMessaging;
 const formatResults=(b:{customerId:string;latitude:number;longitude:number;medicines:string[]})=>{const items=b.medicines.map(raw=>({rawInput:raw,medicineId:store.medicines.find(m=>m.normalizedName===normalizeMedicine(raw))?.id}));const search={id:crypto.randomUUID(),customerId:b.customerId,latitude:b.latitude,longitude:b.longitude,items,status:'SEARCHING' as SearchStatus,createdAt:Date.now()};store.searches.push(search);const results=store.pharmacies.filter(p=>p.active&&distanceKm(b.latitude,b.longitude,p.latitude,p.longitude)<=settings.searchRadiusKm).map(p=>{const matched=items.filter(i=>store.inventory.some(x=>x.pharmacyId===p.id&&x.medicineId===i.medicineId&&x.status==='IN_STOCK'&&Date.now()-x.lastConfirmedAt<=settings.inventoryFreshMs)).length;return {pharmacy:p,matched,total:items.length,distanceKm:distanceKm(b.latitude,b.longitude,p.latitude,p.longitude)};}).sort((a,b)=>b.matched/a.total-a.matched/b.total||a.distanceKm-b.distanceKm);search.status='RESULTS_AVAILABLE';return {searchId:search.id,results};};
 const app=Fastify({logger:true,bodyLimit:1024*1024});
 app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
   try {
     (req as any).rawBody = body.toString('utf8');
     const json = JSON.parse((req as any).rawBody);
     done(null, json);
   } catch (err: any) {
     done(err, undefined);
   }
 });
 app.register(cors); app.register(helmet); app.register(swagger,{openapi:{info:{title:'Medicine Finder API',version:'0.1.0'}}}); app.register(swaggerUi,{routePrefix:'/docs'});
 app.get('/health',async()=>({status:'ok'})); app.get('/ready',async()=>({status:'ready'}));
 app.post('/webhooks/dial', { config: { rawBody: true } }, async (req, reply) => {
   if (!validDialSignature(req)) {
     return reply.code(401).send({ error: { code: 'INVALID_SIGNATURE', message: 'Invalid Dial webhook signature' } });
   }
   const body = req.body as any;
   const eventType = body?.type;
   const eventId = String(req.headers['x-dial-event-id'] || body?.id || '');
   if (eventType === 'webhook.ping') {
     return reply.code(200).send({ received: true, ping: 'pong' });
   }
   if (eventType !== 'message.received') {
     return reply.code(200).send({ received: true, ignored: true });
   }
   const _now = Date.now();
   for (const [k, t] of store.processedMessages) if (_now - t > 21600000) store.processedMessages.delete(k);
   for (const [k, v] of store.sessions) if (_now - v.lastSeen > 86400000) store.sessions.delete(k);

   if (eventId && store.processedMessages.has(eventId)) {
     return reply.code(200).send({ received: true, deduplicated: true });
   }

   const from = String(body?.data?.from || '');
   const text = String(body?.data?.body || '').trim();
   if (!from || !text) {
     if (eventId) store.processedMessages.set(eventId, _now);
     return reply.code(200).send({ received: true, skipped: true });
   }

   const session = store.sessions.get(from) || { lastSeen: _now };
   session.lastSeen = _now;

   // Check if body contains coordinates (e.g. "loc: 22.5726, 88.3639" or "22.5726, 88.3639")
   const locMatch = text.match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/);
   if (locMatch) {
     session.latitude = parseFloat(locMatch[1]);
     session.longitude = parseFloat(locMatch[3]);
     store.sessions.set(from, session);
     if (session.pendingMedicineText) {
       const medicine = session.pendingMedicineText;
       const result = formatResults({ customerId: `dial:${from}`, latitude: session.latitude, longitude: session.longitude, medicines: [medicine] });
       try {
         await messaging.sendText(from, result.results.length ? `Found ${result.results.length} nearby pharmacy options for ${medicine}. Search ID: ${result.searchId}` : 'No nearby pharmacy confirmed availability.');
         session.pendingMedicineText = undefined;
       } catch (err) {
         // Rollback newly added search on failure to prevent duplicate phantom searches on retry
         const searchIdx = store.searches.findIndex(s => s.id === result.searchId);
         if (searchIdx !== -1) store.searches.splice(searchIdx, 1);
         throw err;
       }
     } else {
       await messaging.sendText(from, 'Coordinates received. Now send the medicine name.');
     }
     if (eventId) store.processedMessages.set(eventId, _now);
     return reply.send({ received: true, location: { latitude: session.latitude, longitude: session.longitude } });
   }

   if (!session.latitude || !session.longitude) {
     session.pendingMedicineText = text;
     store.sessions.set(from, session);
     await messaging.sendText(from, 'Please share your location (coordinates: lat, lng) so I can search nearby pharmacies.');
   } else {
     const result = formatResults({
       customerId: `dial:${from}`,
       latitude: session.latitude,
       longitude: session.longitude,
       medicines: text.split(/[\n,]/).map((x: string) => x.trim()).filter(Boolean),
     });
     try {
       await messaging.sendText(
         from,
         result.results.length
           ? `Found ${result.results.length} nearby pharmacies. Best match: ${result.results[0].pharmacy.name}. Search ID: ${result.searchId}`
           : 'No nearby pharmacy confirmed availability for these medicines.'
       );
     } catch (err) {
       const searchIdx = store.searches.findIndex(s => s.id === result.searchId);
       if (searchIdx !== -1) store.searches.splice(searchIdx, 1);
       throw err;
     }
   }
   if (eventId) store.processedMessages.set(eventId, _now);
   return reply.send({ received: true });
   });

 app.get('/webhooks/whatsapp',async(req,reply)=>{const q=req.query as Record<string,string>;if(q['hub.verify_token']!==env.WHATSAPP_VERIFY_TOKEN)return reply.code(403).send('forbidden');return reply.send(q['hub.challenge']||'');});
 app.post('/webhooks/whatsapp',{config:{rawBody:true}},async(req,reply)=>{if(!validSignature(req))return reply.code(401).send({error:{code:'INVALID_SIGNATURE',message:'Invalid webhook signature'}});const body=req.body as any;const message=body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];if(!message)return reply.code(200).send({received:true});const _now=Date.now();// ponytail: lazy eviction; Redis+TTL is upgrade path
for(const[k,t]of store.processedMessages)if(_now-t>21600000)store.processedMessages.delete(k);for(const[k,v]of store.sessions)if(_now-v.lastSeen>86400000)store.sessions.delete(k);    if (store.processedMessages.has(message.id)) return reply.code(200).send({ received: true, deduplicated: true });
    const from = message.from;
    const session = store.sessions.get(from) || { lastSeen: _now };
    session.lastSeen = _now;

    if (message.type === 'location') {
      session.latitude = Number(message.location.latitude);
      session.longitude = Number(message.location.longitude);
      store.sessions.set(from, session);
      if (session.pendingMedicineText) {
        const medicine = session.pendingMedicineText;
        const result = formatResults({ customerId: `wa:${from}`, latitude: session.latitude, longitude: session.longitude, medicines: [medicine] });
        try {
          await messaging.sendText(from, result.results.length ? `Found ${result.results.length} nearby pharmacy options for ${medicine}. Search ID: ${result.searchId}` : 'No nearby pharmacy confirmed availability.');
          session.pendingMedicineText = undefined;
        } catch (err) {
          const searchIdx = store.searches.findIndex(s => s.id === result.searchId);
          if (searchIdx !== -1) store.searches.splice(searchIdx, 1);
          throw err;
        }
      } else {
        await messaging.sendText(from, 'Location received. Now send the medicine name.');
      }
      store.processedMessages.set(message.id, _now);
      return reply.send({ received: true, location: { latitude: session.latitude, longitude: session.longitude } });
    }

    if (message.type === 'text') {
      const text = String(message.text?.body || '').trim();
      if (!session.latitude || !session.longitude) {
        session.pendingMedicineText = text;
        store.sessions.set(from, session);
        await messaging.sendText(from, 'Please share your current location so I can search nearby pharmacies.');
      } else {
        const result = formatResults({ customerId: `wa:${from}`, latitude: session.latitude, longitude: session.longitude, medicines: text.split(/[\n,]/).map((x: string) => x.trim()).filter(Boolean) });
        try {
          await messaging.sendText(from, result.results.length ? `Search ${result.searchId} found ${result.results.length} nearby pharmacy options.` : 'No nearby pharmacy confirmed availability.');
        } catch (err) {
          const searchIdx = store.searches.findIndex(s => s.id === result.searchId);
          if (searchIdx !== -1) store.searches.splice(searchIdx, 1);
          throw err;
        }
      }
      store.processedMessages.set(message.id, _now);
      return reply.send({ received: true });
    }
    return reply.send({ received: true });
  });
 app.post('/searches',async(req,reply)=>{const parsed=z.object({customerId:z.string(),latitude:z.number(),longitude:z.number(),medicines:z.array(z.string()).min(1)}).strict().safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:{code:'VALIDATION_ERROR',message:'Invalid request'}});return reply.send(formatResults(parsed.data));});
 app.post('/reservations',async(req,reply)=>{const p=z.object({searchId:z.string(),customerId:z.string(),pharmacyId:z.string()}).strict().safeParse(req.body);if(!p.success)return reply.code(400).send({error:{code:'VALIDATION_ERROR',message:'Invalid request'}});const s=store.searches.find(x=>x.id===p.data.searchId);if(!s)return reply.code(404).send({error:{code:'NOT_FOUND',message:'Search not found'}});if(store.reservations.some(r=>r.searchId===p.data.searchId&&r.status==='PENDING'))return reply.code(409).send({error:{code:'CONFLICT',message:'Reservation already exists'}});const stillAvailable=s.items.some(i=>i.medicineId&&store.inventory.some(x=>x.pharmacyId===p.data.pharmacyId&&x.medicineId===i.medicineId&&x.status==='IN_STOCK'&&Date.now()-x.lastConfirmedAt<=settings.inventoryFreshMs));if(!stillAvailable)return reply.code(409).send({error:{code:'CONFLICT',message:'Inventory no longer available at this pharmacy'}});const r={id:`MED-${crypto.randomUUID().slice(0,6).toUpperCase()}`,...p.data,status:'PENDING' as const,expiresAt:Date.now()+settings.reservationTtlMs};store.reservations.push(r);    const ph = store.pharmacies.find(x => x.id === p.data.pharmacyId);
    if (ph) {
      let interactiveSent = false;
      try {
        await messaging.sendInteractiveMessage(ph.phoneNumber, `New reservation ${r.id}`, ['CONFIRM', 'CANNOT_FULFILL']);
        interactiveSent = true;
      } catch (msgErr) {
        app.log.error({ err: msgErr, reservationId: r.id }, 'pharmacy interactive message failed, initiating voice fallback');
      }

      // Voice fallback triggered only when interactive messaging fails
      if (!interactiveSent && messaging.placeVoiceCall) {
        try {
          await messaging.placeVoiceCall(ph.phoneNumber, `Urgent medicine reservation ${r.id} pending confirmation in healthOS.`);
        } catch (voiceErr) {
          app.log.error({ err: voiceErr, reservationId: r.id }, 'pharmacy voice call fallback failed');
        }
      }
    }
    return reply.code(201).send(r);
  });
 app.post('/pharmacy-requests/:id/respond',async(req,reply)=>{const p=z.object({status:z.enum(['CONFIRMED','CANNOT_FULFILL'])}).safeParse(req.body);if(!p.success)return reply.code(400).send({error:{code:'VALIDATION_ERROR',message:'Use CONFIRMED or CANNOT_FULFILL'}});const r=store.reservations.find(x=>x.id===(req.params as any).id);if(!r)return reply.code(404).send({error:{code:'NOT_FOUND',message:'Reservation not found'}});if(r.expiresAt<=Date.now())r.status='EXPIRED';if(r.status!=='PENDING')return reply.code(409).send({error:{code:'CONFLICT',message:'Reservation is no longer pending'}});if(p.data.status==='CONFIRMED'){r.status='CONFIRMED';await messaging.sendText(r.customerId,`Pharmacy confirmed reservation ${r.id}. It expires at ${new Date(r.expiresAt).toISOString()}.`);}else{r.status='CANCELLED';}return reply.send(r);});
 app.get('/admin/analytics/overview',{preHandler:auth},async()=>{const completed=store.reservations.filter(r=>r.status==='CONFIRMED').length;const total=store.searches.length;return {searches:total,uniqueCustomers:new Set(store.searches.map(s=>s.customerId)).size,successfulSearches:store.searches.filter(s=>s.status==='RESULTS_AVAILABLE').length,successRate:total?store.searches.filter(s=>s.status==='RESULTS_AVAILABLE').length/total:0,reservations:store.reservations.length,completedReservations:completed};});
 app.get('/pharmacies/:id/inventory',{preHandler:auth},async(req)=>store.inventory.filter(i=>i.pharmacyId===(req.params as any).id));
 app.post('/pharmacies/:id/inventory',{preHandler:auth},async(req,reply)=>{const pharmacyId=(req.params as any).id;const p=z.object({medicineId:z.string(),status:z.enum(['IN_STOCK','OUT_OF_STOCK','UNKNOWN']),quantity:z.number().int().nonnegative().optional()}).strict().safeParse(req.body);if(!p.success)return reply.code(400).send({error:{code:'VALIDATION_ERROR',message:'Invalid inventory payload'}});if(!store.pharmacies.some(x=>x.id===pharmacyId))return reply.code(404).send({error:{code:'NOT_FOUND',message:'Pharmacy not found'}});const existing=store.inventory.find(x=>x.pharmacyId===pharmacyId&&x.medicineId===p.data.medicineId);if(existing)Object.assign(existing,p.data,{lastConfirmedAt:Date.now()});else store.inventory.push({pharmacyId,...p.data,lastConfirmedAt:Date.now()});return reply.send(store.inventory.find(x=>x.pharmacyId===pharmacyId&&x.medicineId===p.data.medicineId));});
 app.post('/admin/pharmacies',{preHandler:auth},async(req,reply)=>{const p=z.object({name:z.string(),phoneNumber:z.string(),latitude:z.number(),longitude:z.number()}).strict().safeParse(req.body);if(!p.success)return reply.code(400).send({error:{code:'VALIDATION_ERROR',message:'Invalid payload'}});const pharmacy={id:crypto.randomUUID(),...p.data,active:true,searchRadiusKm:2};store.pharmacies.push(pharmacy);return reply.code(201).send(pharmacy);});
 const expiryTimer=setInterval(()=>{for(const r of store.reservations)if(r.status==='PENDING'&&r.expiresAt<=Date.now())r.status='EXPIRED';},30_000);expiryTimer.unref();
 return app;
}
