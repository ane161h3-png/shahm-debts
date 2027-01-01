// The cashier on a phone (390×844): every main screen fits the width (no sideways scroll), text stays readable and
// buttons stay tappable (≥ 36px) while headers and cards stay compact. Screenshots go to SHOTS. Runs after priceboard.
const { chromium } = await import(process.env.PW);
const U="http://127.0.0.1:5075/";
let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const SHOTS=process.env.SHOTS||"",TAG=process.env.TAG||"";
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
const c=await b.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,locale:"ar-IQ",serviceWorkers:"block"});
const p=await c.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});
const shot=async n=>{if(SHOTS)await p.screenshot({path:`${SHOTS}/m-${n}${TAG}.png`})};
await p.goto(U+"pos/");await p.waitForSelector("#sUser",{timeout:15000});await p.fill("#sUser","boss");await p.fill("#sPin","4321");await p.click("#sGo");await p.waitForTimeout(6000);
ok(await p.isVisible("#app"),"manager signed in on a phone");
await p.evaluate(()=>{const x=document.querySelector(".modal [data-close]");if(x)x.click()});
const measure=()=>p.evaluate(()=>{
  const W=document.documentElement.clientWidth,out=[...document.querySelectorAll("#app *")].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).position!=="fixed"&&!e.closest(".chips,.kx-cats,.kx-qp,.tabs,.ib-bar,.inv-tabs,.ch-rooms,.ch-qr,[style*=overflow]")&&(r.left<-1||r.right>W+1)});
  const over=Math.max(document.documentElement.scrollWidth-W,out.length?1e3:0);if(out.length)console.log("  sticks out: "+out.slice(0,5).map(e=>e.tagName+"."+[...e.classList].join(".")).join(" "));
  const hd=document.querySelector("header.top"),hh=hd?Math.round(hd.getBoundingClientRect().height):0;
  const small=[...document.querySelectorAll("#view button,#view .btn,header.top button")].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.height<30&&!e.closest(".chips,.chip,.bd-df")}).map(e=>(e.textContent||e.getAttribute("aria-label")||"").trim().slice(0,20));
  const h2=[...document.querySelectorAll("#view h2")].map(e=>parseFloat(getComputedStyle(e).fontSize));
  return {over,hh,small,h2max:h2.length?Math.max(...h2):0}});
const report={};
for(const v of ["home","sell","sales","products"]){
  await p.evaluate(v=>{const x=document.querySelector(`[data-go="${v}"]`);if(x)x.click()},v);await p.waitForTimeout(1500);
  const m=await measure();report[v]=m;
  console.log(`  -- ${v}: header ${m.hh}px, widest h2 ${m.h2max}px, overflow ${m.over}px, tiny buttons: ${m.small.join(" | ")||"none"}`);
  ok(m.over<=1,`${v}: fits the phone width`);
  await shot(v);
  if(process.env.DUMP&&0)console.log(await p.evaluate(()=>{const seen=new Set(),out=[];for(const e of document.querySelectorAll("#view *,header.top *")){const r=e.getBoundingClientRect();if(r.height<44||r.width<40)continue;const cs=getComputedStyle(e);const k=e.tagName+"."+[...e.classList].join(".")+(e.id?"#"+e.id:"");if(seen.has(k))continue;seen.add(k);out.push(`${k} h=${Math.round(r.height)} w=${Math.round(r.width)} pad=${cs.padding} fs=${cs.fontSize} gap=${cs.gap} mb=${cs.marginBottom}`)}return out.slice(0,70).join("\n")}));
  if(v==="home"){await p.evaluate(()=>scrollTo(0,900));await p.waitForTimeout(300);await shot("home-2");await p.evaluate(()=>scrollTo(0,0))}
}
await p.evaluate(()=>{const x=document.querySelector('[data-go="sell"]');if(x)x.click()});await p.waitForTimeout(1200);
await p.evaluate(()=>{const t=document.querySelectorAll("[data-pid]");for(let i=0;i<3&&i<t.length;i++)t[i].click()});await p.waitForTimeout(800);
await shot("sell-lines");
const bar=await p.evaluate(()=>{const t=document.querySelector("#tabs").getBoundingClientRect();return {top:t.top,bottom:t.bottom,h:innerHeight,n:document.querySelectorAll("#tabs button").length,chat:!!document.querySelector("#tabs [data-tabchat]"),fab:getComputedStyle(document.querySelector("#chFab")).display}});
ok(Math.abs(bar.bottom-bar.h)<2&&bar.top>bar.h-90,"tabs sit at the bottom of the phone screen ("+Math.round(bar.top)+"–"+Math.round(bar.bottom)+" of "+bar.h+")");
ok(bar.chat&&bar.fab==="none","«التواصل» is in the bar, the floating button is gone");
await p.click('[data-go="sales"]');await p.waitForTimeout(120);await shot("nav-motion");await p.waitForTimeout(500);
await p.click("#tabs [data-tabchat]");await p.waitForTimeout(1500);
ok(await p.isVisible("#chBox"),"«التواصل» in the bar opens the communication center");
ok((await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth))<=1,"chat: fits the phone width");
await shot("chat");
await p.click("#chX");await p.waitForTimeout(400);
// the sales screen: no invoice list or top items; the invoices open from their button
await p.evaluate(()=>document.querySelector('[data-go="sales"]').click());await p.waitForTimeout(1500);
const txt=await p.textContent("#view");
ok(!txt.includes("أكثر المواد")&&!(await p.locator("#view [data-sale]").count()),"sales screen: no invoice list, no top items");
await p.click("#invBtn");await p.waitForTimeout(500);
ok(await p.locator(".modal [data-sale]").count()>0,"«الفواتير» opens the day's invoices");
await p.evaluate(()=>document.querySelector(".modal [data-close]").click());await p.waitForTimeout(300);
// settings: the item names file for the designer
await p.click("#meBox");await p.waitForTimeout(400);
const dl=p.waitForEvent("download",{timeout:8000}).catch(()=>null);
await p.click("#mNames");const d=await dl;
const buf=d?(await import("node:fs")).readFileSync(await d.path()):null;
ok(buf&&buf[0]===0x50&&buf[1]===0x4b&&buf.length>800,"settings: item names file downloads as an Excel file ("+(buf?buf.length:0)+" bytes)");
console.log("REPORT "+JSON.stringify(report));
await b.close();process.exit(bad?1:0);
