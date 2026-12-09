import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.mjs';
const base={APP_ORIGIN:'http://localhost:3000',STRIPE_SECRET_KEY:'sk_test_unit',STRIPE_WEBHOOK_SECRET:'whsec_unit',STRIPE_LIVE_MODE:'false'};
test('configuration refuses missing or mode-mismatched secrets and live insecure origins',()=>{
 assert.equal(readConfig(base).liveMode,false);
 for(const changes of [{STRIPE_SECRET_KEY:''},{STRIPE_WEBHOOK_SECRET:'whsec_REPLACE_ME'},{STRIPE_LIVE_MODE:'true'},{APP_ORIGIN:'http://example.com'},{NODE_ENV:'production'},{APP_ORIGIN:'https://example.com/success'},{TRUST_PROXY_HOPS:'true'}])assert.throws(()=>readConfig({...base,...changes}));
 assert.equal(readConfig({...base,APP_ORIGIN:'https://studio.example',NODE_ENV:'production'}).origin,'https://studio.example');
});
