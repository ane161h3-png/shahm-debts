// Phone notifications in the cashier (/pos/push): a worker's phone registers, junk endpoints are refused, and only the
// author of a fresh saved message can ring the others. The local server has no push key, so the ring itself answers 503
// there (checked with the key-less path); the text is covered by tests/unit/pos.test.mjs. Runs after posstaff.
const W="http://127.0.0.1:5077";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const api=async(path,tok,body)=>{const r=await fetch(`${W}/pos/${path}`,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(tok?{Authorization:"Bearer "+tok}:{})},...(body?{body:JSON.stringify(body)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const tok=async(u,pin)=>{const l=await api("login",null,{username:u,pin});const r=await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:l.j.email,password:l.j.password,returnSecureToken:true})});return (await r.json()).idToken};
const boss=await tok("boss","4321");
ok(!!boss,"manager token");
let r=await api("push",boss);ok(r.s===200&&"key" in r.j,"GET /pos/push answers the key field");
r=await api("push/sub",null,{e:"https://fcm.googleapis.com/fcm/send/abc",p:"B".repeat(80),a:"auth12345"});ok(r.s===401,"no login: refused ("+r.s+")");
r=await api("push/sub",boss,{e:"https://evil.example.com/x",p:"B".repeat(80),a:"auth12345"});ok(r.s===400,"endpoint outside the push services: refused ("+r.s+")");
r=await api("push/sub",boss,{e:"https://fcm.googleapis.com/fcm/send/abc",p:"short",a:"auth12345"});ok(r.s===400,"bad key: refused ("+r.s+")");
r=await api("push/sub",boss,{e:"https://fcm.googleapis.com/fcm/send/abc",p:"B".repeat(80),a:"auth12345"});ok(r.s===200,"phone registered ("+r.s+")");
r=await api("push/sub",boss,{off:true,e:"https://fcm.googleapis.com/fcm/send/abc"});ok(r.s===200,"phone unregistered ("+r.s+")");
r=await api("push/msg",boss,{room:"team",id:"x"});ok(r.s===400,"only alerts/notice rooms ("+r.s+")");
r=await api("push/msg",boss,{room:"alerts",id:"nope"});ok(r.s===404,"a message that isn't there: refused ("+r.s+")");
r=await api("push/msg",boss,{room:"short",ids:[]});ok(r.s===400,"shortages with no ids: refused ("+r.s+")");
r=await api("push/msg",boss,{room:"short",ids:["nope"]});ok(r.s===404,"a shortage that isn't there: refused ("+r.s+")");
process.exit(bad?1:0);
