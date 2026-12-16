import test from "node:test";
import assert from "node:assert/strict";
import { device, parseEvents, identify, preference } from "../lib/analytics/server.ts";

test("analytics only accepts bounded client actions, never claimed successes or raw fields",()=>{
  const session=crypto.randomUUID();
  const event={id:crypto.randomUUID(),name:"view",page:"overview",account:"aoying-okx",at:Date.now()};
  const parse=fields=>parseEvents({session,events:[{...event,...fields}]});
  assert.equal(parse({}).rows[0].trader,"aoying");
  assert.equal(parse({channel:"btc7875"}).rows[0].trader,"btc_xingchen");
  assert.equal(parse({channel:"mute"}).rows[0].trader,null);
  assert.ok(!("text" in parse({text:"sensitive"}).rows[0]));
  for(const name of ["follow_success","request_success","subscribe_success"])assert.equal(parse({name}),undefined);
  assert.equal(parse({at:0}),undefined);
  assert.equal(parse({account:"invalid"}),undefined);
  assert.equal(parseEvents({session,events:Array(9).fill(event)}),undefined);
});
test("automation, prefetch and unsigned visitors are excluded",async()=>{
  const request=headers=>new Request("https://example.org",{headers});
  assert.equal(device(request({"user-agent":"Googlebot"})),null);
  assert.equal(device(request({"sec-purpose":"prefetch"})),null);
  assert.equal(device(request({"user-agent":"iPhone"})),"mobile");
  assert.equal(identify(request({cookie:"__Host-pw_usage=forged"})),undefined);
  assert.match(await preference(request({}),"reject"),/Max-Age=0;.*HttpOnly/);
});
