// Guessing a PIN or a reset code: the cashier's login (worker /pos/login) and «نسيت كلمة المرور» by code (/reset).
// Wrong tries are counted before the check, so many sent at the same moment can't pass the limit; locks grow longer.
const A="http://127.0.0.1:9099",F="http://127.0.0.1:8080",W="http://127.0.0.1:5077",DOCS=`${F}/v1/projects/shahm-demo/databases/(default)/documents`;
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const ip=()=>"10.9."+Math.floor(Math.random()*250)+"."+Math.floor(Math.random()*250);
const post=async(p,b)=>{const r=await fetch(W+p,{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip()},body:JSON.stringify(b)});return {s:r.status,j:await r.json().catch(()=>({}))}};
const val=v=>typeof v==="number"?{integerValue:String(v)}:{stringValue:String(v)};
const god=(p,o)=>fetch(`${DOCS}/${p}`,{method:"PATCH",headers:{Authorization:"Bearer owner","Content-Type":"application/json"},body:JSON.stringify({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,val(v)]))})});
const suf=String(Date.now()).slice(-6);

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

console.log(bad?`${bad} FAILED`:"all good");process.exit(bad?1:0);
