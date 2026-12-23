// Guessing a PIN or a reset code: the cashier's login (worker /pos/login) and «نسيت كلمة المرور» by code (/reset).
// Wrong tries are counted before the check, so many sent at the same moment can't pass the limit; locks grow longer.
const A="http://127.0.0.1:9099",F="http://127.0.0.1:8080",W="http://127.0.0.1:5077",DOCS=`${F}/v1/projects/shahm-demo/databases/(default)/documents`;
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const ip=()=>"10.9."+Math.floor(Math.random()*250)+"."+Math.floor(Math.random()*250);
const post=async(p,b)=>{const r=await fetch(W+p,{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip()},body:JSON.stringify(b)});return {s:r.status,j:await r.json().catch(()=>({}))}};
const val=v=>typeof v==="number"?{integerValue:String(v)}:{stringValue:String(v)};
const god=(p,o)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,val(v)]))})});
const suf=String(Date.now()).slice(-6);
const idt=async(op,email,pw)=>(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:${op}?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password:pw,returnSecureToken:true})})).json());

console.log("Cashier PIN");
const u1="gd"+suf,u2="ge"+suf;
let r=await post("/pos/signup",{shop:"محل الحماية "+suf,name:"حسن",phone:"0772"+suf+"11",username:u1,pin:"2468"});ok(r.s===200,"a cashier shop signs up");
r=await post("/pos/login",{username:u1,pin:"2468"});ok(r.s===200&&r.j.password,"the right PIN signs in");
for(let i=1;i<=4;i++){r=await post("/pos/login",{username:u1,pin:"1111"});if(r.s!==401)break}
ok(r.s===401,"four wrong PINs are just wrong");
r=await post("/pos/login",{username:u1,pin:"1111"});ok(r.s===429&&/5 دقيقة/.test(r.j.error||""),"the fifth locks the login for 5 minutes");
r=await post("/pos/login",{username:u1,pin:"2468"});ok(r.s===429,"even the right PIN waits while locked");
// Many at the same moment, from many addresses: at most five are checked.
r=await post("/pos/signup",{shop:"محل الحماية ب "+suf,name:"علي",phone:"0773"+suf+"22",username:u2,pin:"1357"});ok(r.s===200,"a second shop signs up");
const many=await Promise.all(Array.from({length:15},()=>post("/pos/login",{username:u2,pin:"0000"})));
const wrong=many.filter(x=>x.s===401).length,lock=many.filter(x=>x.s===429).length;
ok(wrong<=4&&wrong+lock===15,`15 wrong PINs at once: ${wrong} checked as wrong, ${lock} refused as locked (never more than 5 checked)`);
r=await post("/pos/login",{username:u2,pin:"1357"});ok(r.s===429,"and the login is locked after them");

console.log("Reset code");
const PH="0776"+suf+"5";
const su=await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:PH+"@shahm-debts.app",password:"12345678",returnSecureToken:true})})).json();
await god("shops/"+su.localId,{id:su.localId,owner:su.localId,name:"محل الرمز ب",ownerName:"علي",phone:PH,username:PH,status:"active",createdAt:Date.now()});
r=await post("/reset/start",{phone:PH});const code=r.j.code;ok(/^\d{6}$/.test(code||""),"a code is made");
const wc=code==="000000"?"111111":"000000";
const burst=await Promise.all(Array.from({length:12},()=>post("/reset/finish",{phone:PH,code:wc,pw:"guess12345"})));
const said=burst.filter(x=>/الرمز غلط/.test(x.j.error||"")).length;
ok(said<=5&&burst.every(x=>x.s===400),`12 wrong codes at once: ${said} checked (never more than 5)`);
r=await post("/reset/finish",{phone:PH,code,pw:"guess12345"});ok(r.s===400&&r.j.expired,"after them even the right code is spent");

// A number with no account must answer like one that has: same start, same wrong-code words, same hourly limit.
const strip=x=>{const j={...x.j};delete j.code;return x.s+JSON.stringify(j)};
const seen=[];for(const p of ["0776"+suf+"6","0779"+suf+"9"]){
  if(p.startsWith("0776"))await idt("signUp",p+"@shahm-debts.app","12345678");
  const a=[];let c="";
  for(let i=0;i<2;i++){const x=await post("/reset/start",{phone:p});c=x.j.code||c;a.push(strip(x))}
  const w=c==="000000"?"111111":"000000";
  for(let i=0;i<6;i++)a.push(strip(await post("/reset/finish",{phone:p,code:w,pw:"guess12345"})));
  for(let i=0;i<2;i++)a.push(strip(await post("/reset/start",{phone:p})));
  seen.push(a.join("|"))}
ok(seen[0]===seen[1]&&/^200/.test(seen[0])&&/429[^|]*$/.test(seen[0]),"a stranger can't tell from the answers which number has an account");

console.log("Unlock code (رمز الفتح) on the server");
const OPH="0778"+suf+"7",own=await idt("signUp",OPH+"@shahm-debts.app","12345678"),ed=await idt("signUp","ed"+suf+"@x.com","12345678");
const S=own.localId,now=Date.now();
await god("shops/"+S,{id:S,owner:S,name:"محل القفل",ownerName:"علي",phone:OPH,username:OPH,status:"active",createdAt:now});
await god(`shops/${S}/users/${ed.localId}`,{id:ed.localId,name:"سامي",username:"sami"+suf,role:"editor",status:"active",createdAt:now});
const lk=async(p,tok,b)=>{const r=await fetch(`${W}/lock${p}?tenant=${S}`,{method:b?"POST":"GET",headers:{"Content-Type":"application/json",Authorization:"Bearer "+tok},...(b?{body:JSON.stringify(b)}:{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
const sha=async(code,salt)=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(salt+":"+code)))].map(x=>x.toString(16).padStart(2,"0")).join("");
r=await lk("",ed.idToken);ok(r.s===200&&r.j.set===false,"no code on the server yet");
r=await lk("/set",ed.idToken,{code:"9999"});ok(r.s===403,"a worker can't set the code");
r=await lk("/check",ed.idToken,{code:"1234"});ok(r.s===404&&r.j.none,"checking with no code: none");
r=await lk("/set",own.idToken,{salt:"s1",hash:await sha("1234","s1")});ok(r.s===200&&r.j.set,"the owner's app moves the old code (hash only)");
r=await lk("/check",ed.idToken,{code:"1234"});ok(r.s===200&&r.j.ok,"the old code still opens");
r=await lk("/set",own.idToken,{salt:"s2",hash:await sha("0000","s2")});ok(r.s===200&&r.j.kept,"moving again never replaces the code on the server");
for(let i=0;i<4;i++)r=await lk("/check",ed.idToken,{code:"1111"});ok(r.s===401&&r.j.left===1,"wrong codes say how many tries are left");
r=await lk("/check",ed.idToken,{code:"1111"});ok(r.s===429,"the fifth wrong code makes the worker wait");
r=await lk("/check",ed.idToken,{code:"1234"});ok(r.s===429,"even the right code waits");
r=await lk("/set",own.idToken,{code:"٥٦٧٨"});ok(r.s===200,"the owner sets a new code (Arabic digits)");
r=await lk("/check",ed.idToken,{code:"5678"});ok(r.s===200&&r.j.ok,"a new code starts the tries again, and opens");
r=await lk("/check",ed.idToken,{code:"1234"});ok(r.s===401,"the old one no longer does");
const many2=await Promise.all(Array.from({length:12},()=>lk("/check",ed.idToken,{code:"0000"})));
ok(many2.filter(x=>x.s===401).length<=4,"12 wrong codes at once: never more than 5 checked");
r=await lk("/set",own.idToken,{clear:true});r=await lk("",ed.idToken);ok(r.j.set===false,"the owner removes the code");
r=await lk("/set",own.idToken,{code:"12"});ok(r.s===400,"a code shorter than 4 is refused");

console.log("Cloud copies: a worker's copy never takes the owner's place");
const vw=await idt("signUp","vw"+suf+"@x.com","12345678"),out=await idt("signUp","out"+suf+"@x.com","12345678");
await god(`shops/${S}/users/${vw.localId}`,{id:vw.localId,name:"مشاهد",username:"vw"+suf,role:"viewer",status:"active",createdAt:now});
const gz=async t=>new Uint8Array(await new Response(new Blob([t]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
const bk=async(tok,text,by)=>(await fetch(`${W}/backup?tenant=${S}&c=1&t=1&by=${by}`,{method:"POST",headers:{Authorization:"Bearer "+tok},body:await gz(text)})).status;
const bget=(tok,q="")=>fetch(`${W}/backup?tenant=${S}${q}`,{headers:{Authorization:"Bearer "+tok}});
ok(await bk(vw.idToken,"forged by a viewer","v")===403,"a viewer can't store a copy");
ok(await bk(out.idToken,"forged by a stranger","x")===403,"a stranger can't either");
ok(await bk(ed.idToken,"the worker's copy, first of the day","sami")===200,"an editor's copy is stored");
ok(await bk(own.idToken,"the owner's true copy of the book","ali")===200,"the owner's copy the same day too");
ok((await bget(ed.idToken)).status===403,"a worker can't list the copies");
const its=(await (await bget(own.idToken)).json()).items;
ok(its.length===4&&its.filter(x=>x.w).length===2,"the owner sees both, the worker's marked");
const txt=async x=>new Response((await bget(own.idToken,"&key="+encodeURIComponent(x.key))).body.pipeThrough(new DecompressionStream("gzip"))).text();
ok((await Promise.all(its.filter(x=>!x.w).map(txt))).every(x=>x.startsWith("the owner's")),"the owner's day and month copies hold the owner's data");

console.log("Debt book app moves an old code off the settings");
const { chromium } = await import(process.env.PW);
const U="http://127.0.0.1:5075/",br=await chromium.launch({executablePath:process.env.CHROME||undefined});
const ctx=await br.newContext({viewport:{width:1280,height:860},locale:"ar-IQ",serviceWorkers:"block"});const pg=await ctx.newPage();
await pg.addInitScript(()=>{try{localStorage.setItem("shahm-intro","1")}catch(e){}});
await fetch(`${DOCS}/settings/main?updateMask.fieldPaths=lockCode`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:{lockCode:{mapValue:{fields:{salt:{stringValue:"m1"},hash:{stringValue:await sha("4321","m1")}}}}}})});
await pg.goto(U);await pg.waitForTimeout(2000);await pg.fill("#lUser","admin");await pg.fill("#lPw","123456");await pg.click("#lGo");await pg.waitForTimeout(9000);
const sm=await (await fetch(`${DOCS}/settings/main`,{headers:{Authorization:"Bearer owner"}})).json();
ok(sm.fields&&sm.fields.lockCodeSet&&sm.fields.lockCodeSet.booleanValue===true&&(!sm.fields.lockCode||"nullValue" in sm.fields.lockCode),"the owner's app moved it: settings keep only «lockCodeSet»");
const adm=await idt("signInWithPassword","admin@shahm-debts.app","123456");
const chk=await (await fetch(`${W}/lock/check?tenant=main`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+adm.idToken},body:JSON.stringify({code:"4321"})})).json();
ok(chk.ok===true,"and the same code opens through the server");

console.log("The server's gate account");
const raw=(p,o={})=>fetch(`${DOCS}/${p}`,o),gateDoc=async()=>(await raw("settings/gate",{headers:{Authorization:"Bearer owner"}})).json();
for(let i=0;i<20&&!(await gateDoc()).fields;i++)await new Promise(r=>setTimeout(r,500));
const gu=(await gateDoc()).fields;ok(gu&&gu.uid.stringValue,"the owner's app had it made by itself");
const acc=async(p,tok,b)=>{const r=await fetch(W+"/acc/"+p,{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip(),...(tok?{Authorization:"Bearer "+tok}:{})},body:JSON.stringify(b||{})});return {s:r.status,j:await r.json().catch(()=>({}))}};
ok((await acc("gate",out.idToken)).s===403,"a stranger can't make one");
ok((await acc("gate",adm.idToken)).s===200&&(await gateDoc()).fields.uid.stringValue===gu.uid.stringValue,"asking again keeps the same one");
const PM="0778"+suf+"6",mm="moved"+suf+"@example.com",mu=await idt("signUp",mm,"moved-pass-1");
await god("logins/"+PM,{email:mm,uid:mu.localId,at:Date.now()});
ok((await raw("logins/"+PM)).status===403,"nobody reads the e-mail behind a number");
ok((await raw("logins/"+PM,{headers:{Authorization:"Bearer "+mu.idToken}})).status===200,"its own account does");
let al=await acc("login","",{phone:PM,pw:"wrong-pass"});ok(al.s===200&&!al.j.email,"a wrong password learns nothing");
al=await acc("login","",{phone:"07790000001",pw:"wrong-pass"});ok(al.s===200&&!al.j.email,"a number nobody moved answers the same");
al=await acc("login","",{phone:"+964 "+PM.slice(1),pw:"moved-pass-1"});ok(al.s===200&&al.j.email===mm,"the right password gets the login");
r=await post("/acc/forgot",{phone:PM});ok(r.s===200&&r.j.mail==="mo•••@example.com","forgot by number: the link is sent, the e-mail mostly hidden");
const oobs=(await (await fetch(`${A}/emulator/v1/projects/shahm-demo/oobCodes`)).json()).oobCodes.filter(x=>x.email===mm&&x.requestType==="PASSWORD_RESET");ok(oobs.length===1,"one reset link went to it");
r=await post("/acc/forgot",{phone:"07790000001"});ok(r.s===200&&!r.j.mail,"a number with no e-mail: none sent");
// A trial shop straight through the public key, as an attacker would, without the server's limits.
const ge="fake"+suf+"@pos.shahm-debts.app",gf=await idt("signUp",ge,"12345678"),fid=gf.localId,enc=v=>typeof v==="boolean"?{booleanValue:v}:val(v),fl=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,enc(v)])),base="projects/shahm-demo/databases/(default)/documents/";
const fake=await fetch(`${DOCS}:commit`,{method:"POST",headers:{Authorization:"Bearer "+gf.idToken,"Content-Type":"application/json"},body:JSON.stringify({writes:[
  {update:{name:base+"shops/"+fid,fields:fl({id:fid,owner:fid,kind:"pos",name:"وهمي",ownerName:"وهمي",phone:"07700000000",username:"fk",status:"active",trial:true,until:Date.now()+13*864e5,pos:true,book:false,createdAt:Date.now()})}},
  {update:{name:base+`shops/${fid}/posStaff/${fid}`,fields:{...fl({id:fid,name:"وهمي",username:"fk",role:"owner",status:"active",createdAt:Date.now(),by:""}),perms:{mapValue:{fields:{}}}}}}]})});
ok(fake.status===403,"a trial shop can't be opened around the sign-up");
r=await post("/pos/signup",{shop:"محل بعد البوابة "+suf,name:"سعد",phone:"0774"+suf+"33",username:"gg"+suf,pin:"8642"});ok(r.s===200,"and the sign-up itself still opens one");

console.log("A stopped worker");
const pull=async()=>(await fetch(`${W}/db/pull?tenant=${S}&since=0`,{headers:{Authorization:"Bearer "+ed.idToken}})).status;
ok(await pull()===200,"an active worker reads the book");
await god(`shops/${S}/users/${ed.localId}`,{id:ed.localId,name:"سامي",username:"sami",role:"editor",status:"disabled",createdAt:now});
ok(await pull()===200,"stopped, but the server still remembers the role");
ok((await acc("roles?tenant="+S,ed.idToken)).s===403,"the worker can't touch the memory");
ok((await acc("roles?tenant="+S,own.idToken)).s===200&&await pull()===403,"the owner's app tells the server: refused at once");
await god(`shops/${S}/users/${ed.localId}`,{id:ed.localId,name:"سامي",username:"sami",role:"editor",status:"active",createdAt:now});
await acc("roles?tenant="+S,adm.idToken);ok(await pull()===200,"the app's owner can say so too (a shop stopped or opened)");
await br.close();

console.log(bad?`${bad} FAILED`:"all good");process.exit(bad?1:0);
