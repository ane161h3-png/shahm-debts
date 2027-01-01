// Quick entry: «name amount note» + Enter saves and stays open; ambiguous names, limit, lock and duplicates stop it; undo; phone keypad; home search shortcut.
const A="http://127.0.0.1:9099",W="http://127.0.0.1:5077";
const { chromium } = await import(process.env.PW);
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const tok=(await (await fetch(`${A}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=k`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@shahm-debts.app",password:"123456",returnSecureToken:true})})).json()).idToken;
const now=Date.now(),day=new Date(Date.now()-72e5).toISOString().slice(0,10),C=(id,name,x={})=>["customers",id,{id,name,createdAt:now-1e6,...x}],T=(id,customerId,amount)=>["txns",id,{id,customerId,type:"debt",amount,date:day,createdAt:now-1e6,by:"المدير"}];
const ops=[C("qa","قحطان النجار"),T("qat","qa",20000),C("qb","قيس الحداد"),C("qc","قيس البناء"),C("qd","قدوري المحدود",{limit:10000}),T("qdt","qd",8000),C("qe","قصي الواعد",{promise:{date:day,amount:9000}}),T("qet","qe",9000),C("qw","واثق الراسل",{phone:"07701112233"}),C("qs","قاسم المورد",{kind:"supplier"})];
{const r=await fetch(`${W}/db/push?tenant=main`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+tok},body:JSON.stringify({ops})});if(!r.ok)console.log("push",r.status)}
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const open=async o=>{const p=await (await b.newContext({locale:"ar-IQ",serviceWorkers:"block",...o})).newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});
  await p.addInitScript(()=>{try{localStorage.setItem("shahm-reveal-for","300")}catch(e){}});
  await p.goto("http://127.0.0.1:5075/");await p.waitForTimeout(2000);await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForSelector("#hq",{timeout:20000});await p.waitForTimeout(3000);return p};
const p=await open({viewport:{width:1280,height:860}});
let base=0; // today's log starts with what was recorded before this screen opened
const err=()=>p.textContent("#qkErr"),n=async()=>await p.locator(".qk-side li").count()-base,enter=async t=>{if(t!=null)await p.fill("#qkLine",t);await p.keyboard.press("Enter");await p.waitForTimeout(350)};
const bal=async name=>{await p.fill("#qkLine",name);await p.waitForTimeout(150);const x=await p.locator(".qk-c >> nth=0").locator("> .num").textContent();await p.fill("#qkLine","");return Number(x.replace(/[^\d-]/g,""))};
await p.keyboard.press("F2");await p.waitForSelector("#qkLine");ok(true,"F2 opens quick entry");base=await n();ok(base>=3,"the log already has today's earlier entries ("+base+")");
await enter("قحطان 5000 خبز وحليب");ok(await n()===1&&(await p.textContent(".qk-side li")).includes("خبز وحليب")&&await p.isVisible("#qkLine")&&await p.inputValue("#qkLine")==="","one line saves the debt with its note and the screen stays open");
ok(await bal("قحطان")===25000,"balance went up by 5,000");
await enter("قحطان دفع 3000");ok(await n()===2&&await bal("قحطان")===22000,"«دفع» records a payment");
await enter("قيس 4000");ok(await n()===2&&/أكثر من زبون/.test(await err()),"two customers with the name: nothing saved, asks which");
await p.keyboard.press("ArrowDown");await p.keyboard.press("ArrowDown");await p.keyboard.press("Enter");await p.waitForTimeout(200);
const who=await p.textContent(".qk-who b");await p.keyboard.press("Enter");await p.waitForTimeout(350);ok(await n()===3&&(await p.textContent(".qk-side li:first-child b")).includes(who),"arrows and Enter pick, Enter saves ("+who+")");
await enter("قحطان 5000");ok(await n()===3&&/قبل دقائق/.test(await err()),"the same entry again asks first");await enter();ok(await n()===4,"second Enter confirms it");
await enter("قاسم المورد 5000");ok(await n()===4,"suppliers are not offered here");
await enter("قدوري 5000");ok(await n()===4&&/أكثر من حده/.test(await err()),"over the limit asks first");await enter();ok(await n()===5,"second Enter confirms it");
await enter("قصي دفع 9000");ok(await n()===6&&await bal("قصي")===0,"payment on a promised account");
await p.click('.qk-side li:first-child [data-qku]');await p.waitForTimeout(400);ok(await n()===5&&await bal("قصي")===9000,"undo removes it and the balance is back");
const day0=await p.inputValue("#qkDate");await p.click('[data-qkd="1"]');const y=await p.inputValue("#qkDate");await enter("قصي 1000");ok(y<day0&&(await p.textContent(".qk-side li:first-child small")).split("·").length>1,"«أمس» dates the entry yesterday");
await p.fill("#qkLine","قتيبة 2500");await p.click("#qkNew");await p.waitForTimeout(300);ok(await p.inputValue("#cName")==="قتيبة","new customer form has the typed name");
await p.click('#cf button[type="submit"]');await p.waitForTimeout(800);ok(await p.inputValue("#qkAmt")==="2,500","back in quick entry with the customer and amount");await p.keyboard.press("Enter");await p.waitForTimeout(400);ok((await p.textContent(".qk-side li:first-child")).includes("قتيبة"),"and it saves");
await p.keyboard.press("Escape");await p.fill("#hq","قحطان 7000");await p.waitForTimeout(300);ok(/7,000/.test(await p.textContent(".hs-go")),"home search offers to write «name amount»");await p.keyboard.press("Enter");await p.waitForTimeout(300);ok(await p.inputValue("#qkLine")==="قحطان 7000"&&await p.isEnabled("#qkSave"),"and opens it ready to save, not saved");
await p.fill("#qkLine","قدوري 1000");await p.keyboard.press("Enter");await p.waitForTimeout(400);ok(/مقفول/.test(await p.textContent("#modalRoot h3")),"past the limit the account is locked: no debt without opening it");
await p.keyboard.press("Escape");await p.keyboard.press("F2");await p.waitForSelector("#qkLine");await enter("قدوري دفع 13000");ok(await bal("قدوري")===0,"payment still goes in, and clears it"); // leaves nobody locked for the next tests
// Number pad: − payment, + debt, digits write the amount from anywhere, Num Lock off included.
const type=()=>p.getAttribute(".modal.qk","data-ty"),pad=async(...ks)=>{for(const k of ks)await p.keyboard.press(k)};
await p.keyboard.press("Escape");await p.waitForTimeout(200);const at=await p.evaluate(()=>{document.body.dispatchEvent(new KeyboardEvent("keydown",{code:"NumpadSubtract",key:"-",bubbles:true,cancelable:true}));return document.activeElement.id});
ok(at==="qkLine","the name field has the focus at once: fast typing is not lost");await p.waitForTimeout(100);ok(await type()==="pay","number pad − on the home page opens a payment");
await p.keyboard.insertText("قحطان");await pad("Numpad1","Numpad5","Numpad0","Numpad0");ok(await p.inputValue("#qkLine")==="قحطان 1500"&&await type()==="pay","digits right after the name are the amount");
await pad("NumpadAdd");ok(await type()==="debt","+ makes it a debt");await pad("NumpadSubtract");ok(await type()==="pay"&&await p.inputValue("#qkLine")==="قحطان 1500","− back to a payment, nothing lost");
const b0=await n();await pad("NumpadEnter");await p.waitForTimeout(400);ok(await n()===b0+1&&(await p.locator(".qk-side li:first-child").getAttribute("class")).split(" ")[0]==="pay","number pad Enter saves it");
await p.fill("#qkLine","قحطان");await p.keyboard.press("Enter");await p.waitForTimeout(150);await p.evaluate(()=>document.activeElement.blur());
await p.evaluate(()=>{for(const [code,key] of [["Numpad1","End"],["Numpad2","ArrowDown"],["Numpad0","Insert"],["Numpad0","Insert"]])(document.activeElement||document.body).dispatchEvent(new KeyboardEvent("keydown",{code,key,bubbles:true,cancelable:true}))});
ok(await p.inputValue("#qkAmt")==="1,200","Num Lock off and no field focused: still writes 1,200");await p.click("#qkUn");await p.fill("#qkLine","");
// WhatsApp after saving: the customer's chat opens with the message; off switch, and no number, open nothing.
await p.evaluate(()=>{window.__wa=[];window.open=(u,t)=>{window.__wa.push([u,t]);return window}});const wa=()=>p.evaluate(()=>window.__wa);
await p.click('[data-qkt="debt"]');await enter("واثق 1750");let w=await wa();ok(w.length===1&&/9647701112233/.test(w[0][0])&&decodeURIComponent(w[0][0]).includes("1,750"),"saving opens the customer's WhatsApp with the amount");
await enter("قحطان 1250");ok((await wa()).length===1,"no number: nothing opens");
await p.uncheck("#qkWa");await enter("واثق 2250");ok((await wa()).length===1,"switched off: nothing opens");await p.check("#qkWa");
await p.evaluate(()=>{window.open=()=>null});const u=p.url();await enter("واثق 3250");ok(p.url()===u&&await p.isVisible("#qkLine")&&/منع/.test(await p.textContent(".qk-side li:first-child"))&&await p.locator(".qk-side li:first-child a.wa").count()===1,"pop-up blocked: the screen stays and the row keeps its WhatsApp button");
await p.evaluate(()=>{window.__fx=0;new MutationObserver(l=>l.forEach(x=>x.addedNodes.forEach(n=>{if(/^fx-(edge|spark)/.test(n.className))window.__fx++}))).observe(document.body,{childList:true})});
await enter("واثق دفع 7250");await p.waitForTimeout(1500);ok(await p.evaluate(()=>window.__fx>1&&!document.querySelector(".fx-edge,.fx-spark")),"saving lights up the screen and cleans up after itself");
await p.evaluate(()=>{document.documentElement.setAttribute("data-fx","off");window.__fx=0});await enter("واثق 500");await enter("واثق دفع 500");ok(await p.evaluate(()=>window.__fx===0&&getComputedStyle(document.body,"::before").content==="none"),"lights off: no lights, saving still works");await p.waitForTimeout(2500);
const q=await open({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
await q.tap('[data-act="quickpay"]');await q.waitForTimeout(400);ok(await q.getAttribute('[data-qkt="pay"]',"aria-pressed")==="true"&&await q.locator(".qk-c").count()>=8,"phone: payment, recent customers");
await q.fill("#qkLine","قحطان");await q.waitForTimeout(200);await q.tap(".qk-c >> nth=0");await q.waitForTimeout(200);for(const k of ["2","000"])await q.tap(`[data-qkk="${k}"]`);
ok(await q.inputValue("#qkAmt")==="2,000"&&/26,750/.test(await q.textContent("#qkSum"))&&/24,750/.test(await q.textContent("#qkSum")),"keypad: 2,000 and the balance before and after, synced from the laptop");
await q.tap("#qkSave");await q.waitForTimeout(500);ok((await q.textContent(".qk-side li:first-child .a"))==="2,000"&&await q.isVisible(".qk-c >> nth=0"),"saved, ready for the next customer");
await p.waitForFunction(()=>document.querySelector(".qk-side li:first-child .a")?.textContent==="2,000",null,{timeout:15000}).catch(()=>{});
ok((await p.textContent(".qk-side li:first-child"))?.includes("قحطان")&&(await p.textContent(".qk-side li:first-child .a"))==="2,000","saved on the phone: shows by itself in the laptop's open log");
const id=await q.getAttribute(".qk-side li:first-child","data-qkl"),sel=`[data-qku="${id}"]`;await p.click(sel);ok((await p.textContent(sel))==="متأكد؟"&&await p.locator(`[data-qkl="${id}"]`).count()===1,"undoing another device's entry asks once more");
await p.click(sel);await q.waitForFunction(i=>!document.querySelector(`[data-qkl="${i}"]`),id,{timeout:15000}).catch(()=>{});ok(await q.locator(`[data-qkl="${id}"]`).count()===0,"and it leaves the phone's log too");
ok(await q.evaluate(()=>{const m=document.querySelector(".modal.qk"),a=document.querySelector(".qk-cust .qk-list"),b=document.querySelector(".qk-side ul");return m.scrollHeight<=m.clientHeight+1&&[a,b].every(x=>getComputedStyle(x).overflowY==="auto"&&x.clientHeight>90)}),"two boxes that scroll inside; the screen itself doesn't");
ok(await q.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector(".modal.qk").scrollWidth<=innerWidth),"no sideways scroll");
// Quick amounts: Enter right after one saves it (it used to press the button again and double the amount). Laptop, phone, and by Tab.
for(const [pg,tap,tag] of [[p,"click","laptop"],[q,"tap","phone"]]){
  const top=()=>pg.textContent(".qk-side li:first-child .a"),go=async()=>{await pg.fill("#qkLine","قيس الحداد");await pg.waitForTimeout(200);await pg[tap](".qk-c >> nth=0");await pg.waitForTimeout(200)};
  await pg[tap]('[data-qkt="debt"]');await go();await pg[tap]('[data-qkadd="1000"]');await pg[tap]('[data-qkadd="10000"]');const sum=await pg.inputValue("#qkAmt"),c0=await pg.locator(".qk-side li").count();
  if(tag==="laptop")ok(await pg.evaluate(()=>document.activeElement.id)==="qkAmt",tag+": the cursor goes to the amount after a quick amount");
  await pg.keyboard.press("Enter");await pg.waitForTimeout(500);
  if(/قبل دقائق/.test(await pg.textContent("#qkErr"))){await pg.keyboard.press("Enter");await pg.waitForTimeout(500)} // the phone repeats the laptop's amount: asked once
  ok(sum==="11,000"&&await pg.locator(".qk-side li").count()===c0+1&&await top()==="11,000",tag+": +1,000 +10,000 then Enter saves 11,000");
}
await p.fill("#qkLine","قيس الحداد");await p.waitForTimeout(200);await p.click(".qk-c >> nth=0");await p.click('[data-qkadd="1000"]');await p.focus('[data-qkadd="1000"]');await p.keyboard.press("Enter");await p.waitForTimeout(500);
ok(await p.textContent(".qk-side li:first-child .a")==="1,000","Enter on the button itself saves 1,000, not 2,000");
// The shop's day runs 2 AM to 2 AM: 00:30 still belongs to the evening before, 02:30 starts the new day.
const late=new Date();late.setHours(0,30,0,0);if(late>Date.now())late.setDate(late.getDate()-1);
const isoOf=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"),eve=new Date(late);eve.setDate(eve.getDate()-1);
await p.keyboard.press("Escape");await p.clock.setFixedTime(late);await p.keyboard.press("F2");await p.waitForSelector("#qkLine");
ok(await p.inputValue("#qkDate")===isoOf(eve)&&await p.getAttribute('[data-qkd="0"]',"aria-pressed")==="true","at 00:30 «اليوم» is still the evening's day");
const l0=await p.locator(".qk-side li").count();await enter("قحطان 1300 بعد نص الليل");const row=await p.textContent(".qk-side li:first-child small");
ok(await p.locator(".qk-side li").count()===l0+1&&/12:30 ص/.test(row)&&row.split("·").length===3,"a debt at 00:30 is in that day's log, with its hour");
// The rest of the program counts the same day: the usual debt form, and the header on every screen.
await p.keyboard.press("Escape");await p.locator('[data-go="customers"]:visible').first().click();await p.fill("#q","قحطان");await p.locator(".cust-row [data-open]").first().click();await p.waitForTimeout(500);
ok((await p.textContent("#today")).includes(String(eve.getDate())),"at 00:30 the header still shows the evening's day");
await p.locator('#detail [data-act="debt"]:visible').first().click();await p.waitForSelector("#tDate");ok(await p.inputValue("#tDate")===isoOf(eve),"at 00:30 the usual debt form is dated the evening's day");
await p.keyboard.press("Escape");await p.keyboard.press("F2");await p.waitForSelector("#qkLine");
const after=new Date(late);after.setHours(2,30);await p.clock.setFixedTime(after);await enter("قحطان 1400");
await p.waitForFunction(()=>[...document.querySelectorAll(".qk-side li .a")].some(x=>x.textContent==="1,400"),null,{timeout:5000}).catch(()=>{});
const log=await p.locator(".qk-side li").evaluateAll(L=>L.map(l=>[l.querySelector(".m b").textContent,l.querySelector(".a").textContent,l.querySelector("small").textContent].join(" | "))),qd=await p.inputValue("#qkDate"),has=a=>log.some(x=>x.includes("قحطان")&&x.split(" | ")[1]===a);
if(qd!==isoOf(late)||!has("1,400")||has("1,300"))console.log("    date",qd,"line",await p.inputValue("#qkLine"),"message",await err(),"log",JSON.stringify(log));
ok(qd===isoOf(late)&&has("1,400")&&!has("1,300"),"left open past 2 AM: the new day starts by itself, the evening's debt stays in its day");
await b.close();console.log(bad?"FAIL "+bad:"ALL OK");process.exit(bad?1:0);
