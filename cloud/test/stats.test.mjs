import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { request } from "node:http";
import express from "express";
import { CloudDb } from "../db.mjs";
import { clientIp, createApp } from "../server.mjs";
import { statsRouter } from "../stats/router.mjs";
import { setPassword } from "../stats/password.mjs";
import { issue, change, report } from "../stats/usage.mjs";

const at = new Date("2026-12-27T14:13:00Z");
const pw = "isolated-test-only-123";
const expiry = "2027-01-17T00:00:00+08:00";
const batch = { isPublic: true, label: "试读", count: 10, quota: 3000000, expiresOn: "2027-01-16" };

test("dashboard reports China dates, zeros, deduplicated sources, no raw identities or text", () => {
  const db = new CloudDb(":memory:");
  try {
    const [code] = issue(db, batch, at);
    assert.equal(db.getCode(code).expires_at, new Date(expiry).toISOString());
    assert.ok(db.pickPublicCode(new Date(Date.parse(expiry)-1)));
    assert.equal(db.pickPublicCode(new Date(expiry)), null);
    for (const [ts,kind] of [
      ["2026-12-20T15:59:59.999Z","guide"], ["2026-12-20T16:00:00Z","guide"],
      ["2026-12-26T15:59:59Z","translate"], ["2026-12-26T16:00:00Z","ask"],
    ]) db.recordUsage(code, {kind, inputTokens:20, outputTokens:2, ip:"192.0.2.4",model:"m"},new Date(ts));
    const r = report(db.db,7,at);
    assert.equal(r.series.length,7);
    assert.equal(r.series[0].guide,1);
    assert.equal(r.series[1].calls,0);
    assert.equal(r.series[5].translate,1);
    assert.equal(r.series[6].ask,1);
    assert.equal(r.series[6].tokens,22);
    assert.equal(r.sources,1);
    assert.equal(r.recent.length,4);
    assert.equal(JSON.stringify(r).includes(code),false);
    assert.equal(JSON.stringify(r).includes("192.0.2.4"),false);
    const future = report(db.db,30,new Date("2027-01-03T09:00:00Z"));
    assert.equal(future.series.length,30);
    assert.ok(future.codes.every(c=>c.used===0));
    assert.equal(db.getCode(code).used_tokens,88);
    assert.ok(report(db.db,7,new Date(expiry)).codes.every(c=>c.expired&&!c.available));
  } finally { db.close(); }
});

test("public / private separation, validation and batch rollback", () => {
  const db=new CloudDb(":memory:");
  try {
    for(const payload of [{count:51},{count:0},{quota:1.2},{expiresOn:""},{expiresOn:"2027-02-30"},
        {expiresOn:"2026-12-26"},{isPublic:false,label:" 公开试用-个人"},{isPublic:"true"}]) {
      assert.throws(()=>issue(db,{...batch,...payload},at));
    }
    const [code]=issue(db,{...batch,count:1,isPublic:false,expiresOn:""},at);
    assert.equal(db.getCode(code).expires_at,"");
    assert.equal(db.pickPublicCode(at),null);
    const original=db.createCode.bind(db);
    let i=0;
    db.createCode=opts=>{ if (++i===3) throw new Error("abort"); return original(opts); };
    assert.throws(()=>issue(db,batch,at));
    assert.equal(db.listCodes().length,1);
    assert.throws(()=>change(db,{id:1,action:"active",active:"false"},at));
    assert.throws(()=>change(db,{id:1,action:"quota",quota:-1},at));
  } finally { db.close(); }
});

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"zj-stats-tests-"));
  const file=join(dir,"verifier.json");
  const db=new CloudDb(":memory:");
  let clock=+at;
  const app=express();
  app.use("/stats",statsRouter({db,clientIp,file,now:()=>clock}));
  app.use(createApp({db,config:{adminToken:"local-fixture-only"}}));
  const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
  t.after(()=>{server.close();db.close();rmSync(dir,{recursive:true,force:true});});
  function http(path,body,headers={}) {
    const options={port:server.address().port,hostname:"127.0.0.1",path,method:body?"POST":"GET",
      headers:{Host:"zhijiao-reader.com","X-Forwarded-Proto":"https",...(body?{"Content-Type":"application/json",
        Origin:"https://zhijiao-reader.com","X-ZJ-Panel":"1"}:{}),...headers}};
    return new Promise((resolve,reject)=>{
      const r=request(options,res=>{
        let value="";
        res.on("data",chunk=>{value+=chunk;});
        res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,value}));
      });
      r.on("error",reject);
      r.end(body&&JSON.stringify(body));
    });
  }
  const call=(name,...args)=>http("/stats/api/"+name,...args);
  const login=()=>call("login",{password:pw});
  return {http,call,login,db,file,advance:ms=>{clock+=ms;}};
}

test("remote panel closed without configuration; typed password, trusted host, same-origin and session lifecycle",async t=>{
  const {http,call,login,file,advance}=await fixture(t);
  assert.equal((await http("/stats/")).status,404);
  assert.equal((await login()).status,404);
  await assert.rejects(setPassword("short",file));
  await setPassword(pw,file);
  assert.equal(statSync(file).mode & 0o777,0o600);
  assert.ok(!readFileSync(file,"utf8").includes(pw));
  for(const path of ["/stats/","/stats/panel.js","/stats/panel.css"]){
    const r=await http(path);
    assert.equal(r.status,200);
    assert.match(r.headers["cache-control"],/no-store/);
    assert.match(r.headers["content-security-policy"],/frame-ancestors 'none'/);
    assert.ok(!r.value.includes(pw));
  }
  assert.equal((await http("/stats/","",{"X-Forwarded-Proto":"http"})).status,404);
  assert.equal((await http("/stats/",null,{Host:"api.zhijiao-reader.com"})).status,404);
  assert.equal((await call("report")).status,401);
  assert.equal((await call("issue",batch)).status,401);
  assert.equal((await call("login",{password:pw},{Origin:"https://example.org"})).status,403);
  assert.equal((await call("login",{password:pw},{"X-ZJ-Panel":""})).status,403);
  const loginReply=await login();
  assert.equal(loginReply.status,200);
  const cookie=loginReply.headers["set-cookie"][0];
  for(const att of ["__Host-zj-stats=", "HttpOnly","Secure","SameSite=Strict","Path=/"]) assert.ok(cookie.includes(att));
  const auth={Cookie:cookie.split(";")[0]};
  assert.equal((await http("/admin/api/codes",null,auth)).status,401);
  assert.equal((await call("issue",batch,{...auth,Origin:"https://example.org"})).status,403);
  assert.equal((await call("report",null,auth)).status,200);
  advance(30*60000);
  assert.equal((await call("report",null,auth)).status,401);
  const again={Cookie:(await login()).headers["set-cookie"][0].split(";")[0]};
  await setPassword("replacement-password-only",file);
  assert.equal((await call("report",null,again)).status,401);
  assert.equal((await login()).status,401);
});

test("issue, reveal, disable, enable, adjust quota and expiry; logout revokes access",async t=>{
  const {http,db,call,login,file}=await fixture(t);
  await setPassword(pw,file);
  const auth={Cookie:(await login()).headers["set-cookie"][0].split(";")[0]};
  const grant=await call("issue",batch,auth);
  assert.equal(grant.status,200);
  const {codes}=JSON.parse(grant.value);
  assert.equal(new Set(codes).size,10);
  const view=JSON.parse((await call("report?days=30",null,auth)).value);
  assert.equal(view.series.length,30);
  assert.equal(view.codes.length,10);
  const {id}=view.codes[0];
  const update=body=>call("change",{id,...body},auth);
  const {code}=JSON.parse((await update({action:"reveal"})).value);
  assert.ok(codes.includes(code));
  assert.ok(!JSON.stringify(view).includes(code));
  await update({action:"active",active:false});
  assert.equal(db.authenticate(code,at),null);
  await update({action:"active",active:true});
  assert.ok(db.authenticate(code,at));
  assert.equal((await update({action:"quota",quota:0})).status,400);
  await update({action:"quota",quota:1000});
  assert.equal(db.getCode(code).quota_tokens,1000);
  assert.equal((await update({action:"expiry",expiresOn:""})).status,400);
  await update({action:"expiry",expiresOn:"2027-02-14"});
  assert.equal(db.getCode(code).expires_at,"2027-02-14T16:00:00.000Z");
  assert.equal((await call("logout",{},auth)).status,200);
  assert.equal((await update({action:"active",active:false})).status,401);
  assert.equal((await http("/v1/health")).status,200);
});

test("throttle wrong passwords per address, recover at end of window",async t=>{
  const {file,call,login,advance}=await fixture(t);
  await setPassword(pw,file);
  for(let i=0;i<5;i++) assert.equal((await call("login",{password:""})).status,401);
  assert.equal((await login()).status,429);
  advance(300000);
  assert.equal((await login()).status,200);
});
