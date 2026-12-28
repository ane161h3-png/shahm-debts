// Quick entry → tap a name in today's log: the customer's page opens in a window over it; × / Esc close only that window
// and the quick entry keeps what was typed. Laptop and phone.
const A="http://127.0.0.1:9099",W="http://127.0.0.1:5077";
const { chromium } = await import(process.env.PW);
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const tok=(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@shahm-debts.app",password:"123456",returnSecureToken:true})})).json()).idToken;
const now=Date.now(),day=new Date(Date.now()-72e5).toISOString().slice(0,10);
const ops=[["customers","pk1",{id:"pk1",name:"بكر الشباك",phone:"07701234567",createdAt:now-1e6}],["txns","pk1a",{id:"pk1a",customerId:"pk1",type:"debt",amount:13000,note:"رز وزيت",date:day,createdAt:now-6e4,by:"المدير"}],
  ["txns","pk1b",{id:"pk1b",customerId:"pk1",type:"debt",amount:4000,note:"خبز قديم",date:"2026-01-05",createdAt:now-9e9,by:"المدير"}]];
const push=async ops=>{const r=await fetch(`${W}/db/push?tenant=main`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+tok},body:JSON.stringify({ops})});if(!r.ok)console.log("push",r.status)};
await push(ops);
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const open=async o=>{const p=await (await b.newContext({locale:"ar-IQ",serviceWorkers:"block",...o})).newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});
  await p.addInitScript(()=>{try{localStorage.setItem("shahm-reveal-for","300")}catch(e){}});
  await p.goto("http://127.0.0.1:5075/");await p.waitForTimeout(2000);await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForSelector("#hq",{timeout:20000});await p.waitForTimeout(3000);return p};
const shots=process.env.SHOTS;
for(const [tag,o] of [["laptop",{viewport:{width:1280,height:860}}],["phone",{viewport:{width:390,height:844},isMobile:true,hasTouch:true}]]){
  const p=await open(o),tap=s=>o.hasTouch?p.tap(s):p.click(s);
  await tap('[data-act="quick"]');await p.waitForSelector("#qkLine");await p.fill("#qkLine","سعد 2500 شاي");await p.waitForTimeout(300);
  const row='.qk-side li:has([data-qkp="pk1"]) [data-qkp]';
  ok(await p.locator(row).count()>0,tag+": the name in today's log is a button");
  if(o.hasTouch){await p.fill("#qkLine","");await p.evaluate(()=>document.activeElement.blur());await p.waitForTimeout(200)} // phone: the log hides while the name field has the keyboard
  await tap(row);await p.waitForSelector("#peekRoot .pk .detail");
  const t=await p.textContent("#peekRoot .pk");
  ok(t.includes("بكر الشباك")&&t.includes("17,000")&&t.includes("رز وزيت")&&t.includes("خبز قديم"),tag+": the window shows the customer's page: name, balance and all movements");
  ok(await p.locator("#modalRoot .modal.qk").count()===1,tag+": quick entry is still open underneath");
  ok(await p.locator('#peekRoot [data-act="debt"],#peekRoot [data-act="deltx"],#peekRoot [data-act="back"]').count()===0,tag+": read-only, no back button");
  if(shots){await p.waitForTimeout(1200);await p.screenshot({path:`${shots}/peek-${tag}.png`})}
  await p.selectOption("#pkPeriod","all").catch(()=>{});await p.waitForTimeout(200);ok(await p.locator("#peekRoot .pk .detail").count()===1,tag+": period still works inside the window");
  await tap("#peekRoot [data-pkx]");await p.waitForTimeout(200);
  ok(await p.locator("#peekRoot *").count()===0&&await p.locator("#modalRoot .modal.qk").count()===1,tag+": × closes the window, quick entry stays");
  if(!o.hasTouch){ok(await p.inputValue("#qkLine")==="سعد 2500 شاي",tag+": what was typed is still there");
    await p.click(row);await p.waitForSelector("#peekRoot .pk");await p.keyboard.press("Escape");await p.waitForTimeout(200);
    ok(await p.locator("#peekRoot *").count()===0&&await p.locator("#modalRoot .modal.qk").count()===1,tag+": Esc closes only the window");
    await p.keyboard.press("Escape");await p.waitForTimeout(200);ok(await p.locator("#modalRoot *").count()===0,tag+": a second Esc closes the quick entry")}
  await p.context().close();
}
// The old unpaid debt would show as late / locked in the next tests: take this customer away again.
await push(ops.map(([k,id])=>[k,id,null]).reverse());
await b.close();console.log(bad?"FAIL "+bad:"ALL OK");process.exit(bad?1:0);
