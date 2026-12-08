import {chromium} from 'playwright-core';
import {resolveChromiumExecutable} from '../serverAudit.ts';
import {startBrowserProxy} from '../serverBrowserProxy.ts';
import {attachPublicUrlRouteFilter,CHROME_USER_AGENT,CHROMIUM_FLAGS,validatePublicTargetUrl} from '../serverShared.ts';

export async function captureVisualComparison(beforeUrl:string,afterUrl:string){
  await validatePublicTargetUrl(beforeUrl);await validatePublicTargetUrl(afterUrl);
  const executablePath=resolveChromiumExecutable();if(!executablePath)throw Error('Chromium is unavailable.');
  const proxy=await startBrowserProxy();
  const browser=await chromium.launch({executablePath,headless:true,args:[...CHROMIUM_FLAGS,...proxy.flags]});
  try{
    const samples=[];
    for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
      const context=await browser.newContext({viewport,serviceWorkers:'block',userAgent:CHROME_USER_AGENT,reducedMotion:'reduce'});
      try{
        const images:string[]=[];
        for(const url of [beforeUrl,afterUrl]){
          const page=await context.newPage();await attachPublicUrlRouteFilter(page);
          await page.goto(url,{waitUntil:'load',timeout:25000});await page.waitForLoadState('networkidle',{timeout:6000}).catch(()=>{});
          if(new URL(page.url()).origin!==new URL(url).origin)throw Error('Preview or baseline redirected to another origin. Review authentication and routing.');
          images.push('data:image/png;base64,'+(await page.screenshot({type:'png',animations:'disabled',timeout:10000})).toString('base64'));await page.close();
        }
        const blank=await context.newPage();
        const changedPixelPct=await blank.evaluate(async({before,after})=>{
          const a=await createImageBitmap(await(await fetch(before)).blob()),b=await createImageBitmap(await(await fetch(after)).blob());
          const canvas=document.createElement('canvas');canvas.width=a.width;canvas.height=a.height;const ctx=canvas.getContext('2d')!;
          ctx.drawImage(a,0,0);const first=ctx.getImageData(0,0,a.width,a.height).data;ctx.clearRect(0,0,a.width,a.height);ctx.drawImage(b,0,0);const second=ctx.getImageData(0,0,a.width,a.height).data;
          let changed=0;for(let i=0;i<first.length;i+=4)if(Math.abs(first[i]-second[i])+Math.abs(first[i+1]-second[i+1])+Math.abs(first[i+2]-second[i+2])>60)changed++;
          return Math.round(changed/(a.width*a.height)*10000)/100;
        },{before:images[0],after:images[1]});
        samples.push({...viewport,before:images[0],after:images[1],changedPixelPct});
      }finally{await context.close();}
    }
    return {samples,note:'Initial viewport comparison only. Dynamic maps, clocks and content can change pixels. A human must verify intended changes and complete the important journeys.'};
  }finally{await browser.close();await proxy.close();}
}
