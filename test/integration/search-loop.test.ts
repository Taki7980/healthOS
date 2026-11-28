import {describe,it,expect} from 'vitest';
import {buildApp} from '../../src/app/build-app.js';
import {MockMessagingProvider} from '../../src/infrastructure/messaging/providers.js';

describe('search loop',()=>{
  it('returns full matches before partial',async()=>{
    const app=buildApp();
    await app.ready();
    const r=await app.inject({
      method:'POST',
      url:'/searches',
      payload:{customerId:'c1',latitude:22.5726,longitude:88.3639,medicines:['Telma 40','Ecosprin 75']}
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().results[0].matched).toBe(2);
  }, 10000);

  it('deduplicates webhook',async()=>{
    const app=buildApp();
    await app.ready();
    const body={entry:[{changes:[{value:{messages:[{id:'x',from:'1',type:'text',text:{body:'hi'}}]}}]}]};
    await app.inject({method:'POST',url:'/webhooks/whatsapp',payload:body});
    const r=await app.inject({method:'POST',url:'/webhooks/whatsapp',payload:body});
    expect(r.json().deduplicated).toBe(true);
  }, 10000);

  it('handles dial inbound webhook and deduplication', async () => {
    const messaging = new MockMessagingProvider();
    const app = buildApp({ messaging });
    await app.ready();
    const dialBody = {
      id: 'dial-evt-1',
      type: 'message.received',
      data: {
        from: '+919876543210',
        body: '22.5726, 88.3639',
      },
    };
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/dial',
      headers: {
        'x-dial-event-id': 'dial-evt-1',
      },
      payload: dialBody,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().received).toBe(true);
    expect(messaging.messages).toEqual([{ to: '+919876543210', text: 'Location received. Now send the medicine name.' }]);

    // Deduplication check
    const dupRes = await app.inject({
      method: 'POST',
      url: '/webhooks/dial',
      headers: {
        'x-dial-event-id': 'dial-evt-1',
      },
      payload: dialBody,
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json().deduplicated).toBe(true);
    expect(messaging.messages).toHaveLength(1);
  }, 10000);
});
