// Social accounts per customer: add Facebook/Instagram/Telegram/Snapchat in the edit form, the customer page shows a
// «تواصل» strip whose buttons open a direct chat; a bad link is refused; links only ever point at the platform's own site.
const { chromium } = await import(process.env.PW);
const U="http://127.0.0.1:5075/";let bad=0;const ok=(c,m)=>{if(!c)bad++;console.log((c?"  ok ":"  XX ")+m)};
const b=await chromium.launch({executablePath:process.env.CHROME||undefined});
for(const [w,h,tag] of [[390,844,"phone"],[1280,800,"laptop"]]){
  const ctx=await b.newContext({viewport:{width:w,height:h},locale:"ar-IQ",serviceWorkers:"block",isMobile:w<500,hasTouch:w<500,deviceScaleFactor:2});
  const p=await ctx.newPage();p.on("pageerror",x=>{bad++;console.log("PAGEERR",x.message)});
  const pops=[];ctx.on("page",x=>{pops.push(x.url());x.close().catch(()=>{})});
  await p.goto(U);await p.waitForTimeout(2000);await p.fill("#lUser","admin");await p.fill("#lPw","123456");await p.click("#lGo");await p.waitForTimeout(5000);
  await p.locator('[data-go="customers"]:visible').first().click();await p.waitForTimeout(1000);
  await p.fill("#q","أحمد علي");await p.waitForTimeout(600);await p.click('.cust-row [data-open="c1"]');await p.waitForTimeout(1500);
  if(tag==="phone"){
    const add=p.locator('#detail .soc-row [data-act="editsoc"]');
    ok(await add.count()===1&&/أضف حساباته/.test(await add.innerText()),"no accounts yet: «+ أضف حساباته» link");
    await add.click();await p.waitForTimeout(600);
    ok(await p.locator("#cSocF[open]").count()===1,"edit form opens on the accounts section");
    await p.fill("#cS_fb","https://evil.example/ahmed");await p.click('#cf button[type=submit]');await p.waitForTimeout(400);
    ok(/فيسبوك/.test(await p.locator("#cErr").innerText()),"a link to another site is refused");
    await p.fill("#cS_fb","https://www.facebook.com/ahmed.ali.77?mibextid=xyz");await p.fill("#cS_ig","@ahmed_ali");
    await p.fill("#cS_tg","07701234567");await p.fill("#cS_sc","ahmed.snap");
    await p.locator("#cSocF").screenshot({path:"soc-form.png"});
    await p.click('#cf button[type=submit]');await p.waitForTimeout(1500);
  }
  const row=p.locator("#detail .soc-row");
  const hrefs=await row.locator("a").evaluateAll(a=>a.map(x=>[x.dataset.soc,x.getAttribute("href")]));const H=Object.fromEntries(hrefs);
  ok(!H.call,tag+": no second call button (it is in the head)");ok(/^https:\/\/wa\.me\/964\d+$/.test(H.wa||""),tag+": WhatsApp chat button");
  ok(H.fb==="https://m.me/ahmed.ali.77",tag+": Messenger opens a chat ("+H.fb+")");ok(H.ig==="https://ig.me/m/ahmed_ali",tag+": Instagram DM ("+H.ig+")");
  ok(/^https:\/\/t\.me\/\+9647701234567$/.test(H.tg||""),tag+": Telegram by phone ("+H.tg+")");ok(H.sc==="https://snapchat.com/add/ahmed.snap",tag+": Snapchat ("+H.sc+")");
  await p.screenshot({path:"soc-"+tag+".png"});
  if(tag==="phone"){await row.locator('a[data-soc=ig]').click();await p.waitForTimeout(1200);ok(pops.length===1,"Instagram button opens a new tab");
    // Messages channel: switch this customer to Messenger; a new debt copies the message and opens his Messenger chat.
    await ctx.grantPermissions(["clipboard-read","clipboard-write"],{origin:U.replace(/\/$/,"")});
    await p.click('#detail .soc-row [data-act="editsoc"]');await p.waitForTimeout(600);
    ok(await p.locator('#cViaF [data-via=wa][aria-pressed=true]').count()===1,"WhatsApp is the default channel");
    await p.click('#cViaF [data-via=fb]');await p.locator("#cViaF").screenshot({path:"soc-via.png"});await p.click('#cf button[type=submit]');await p.waitForTimeout(1200);
    ok(/ماسنجر/.test(await p.locator('#detail .soc-row [data-via]').innerText().catch(()=>"")),"customer page says messages go to Messenger");
    pops.length=0;await p.click('#detail [data-act="debt"]');await p.waitForTimeout(800);
    ok(/ماسنجر/.test(await p.locator("label.wa-auto").innerText().catch(()=>"")),"debt form offers «فتح ماسنجر بعد الحفظ»");
    await p.fill("#tAmt","2500");await p.evaluate(()=>{const w=document.querySelector("#tWa");if(w)w.checked=true;document.querySelector("#tf").requestSubmit()});
    const pop=await ctx.waitForEvent("page",{timeout:5000}).catch(()=>null);await p.waitForTimeout(1500);
    ok(pops.length===1,"saving opens a new tab ("+(pops[0]||"none")+")");
    const clip=await p.evaluate(()=>navigator.clipboard.readText()).catch(e=>"ERR "+e);
    ok(/أحمد علي/.test(clip)&&/2,500/.test(clip),"the debt message is on the clipboard ready to paste");
    ok(/ماسنجر/.test(await p.locator(".toast").innerText().catch(()=>"")),"toast says paste it in Messenger");
    await p.screenshot({path:"soc-via-sent.png"});
    const re=await p.locator('#detail [data-act="resendwa"]').first().innerHTML().catch(()=>"");ok(re.includes("M12 3C7"),"resend button shows the Messenger icon");
    // back to WhatsApp: the resend opens wa.me again
    await p.click('#detail .soc-row [data-act="editsoc"]');await p.waitForTimeout(600);await p.click('#cViaF [data-via=wa]');await p.click('#cf button[type=submit]');await p.waitForTimeout(1200);
    ok(await p.locator('#detail .soc-row [data-via]').count()===0,"back to WhatsApp: no channel chip");
    await p.reload();await p.waitForTimeout(5000);await p.locator('[data-go="customers"]:visible').first().click().catch(()=>{});await p.waitForTimeout(800);
    await p.fill("#q","أحمد علي");await p.waitForTimeout(600);await p.click('.cust-row [data-open="c1"]');await p.waitForTimeout(1500);
    ok(await p.locator("#detail .soc-row a[data-soc=fb]").count()===1,"saved: still there after reload");
    await p.evaluate(()=>document.documentElement.dataset.theme="dark");await p.waitForTimeout(600);await p.screenshot({path:"soc-phone-dark.png"});
  }
  await ctx.close();
}
await b.close();console.log(bad?"FAIL "+bad:"ALL OK");process.exit(bad?1:0);
