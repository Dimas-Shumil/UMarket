export function contrastRatio(a,b){const lum=rgb=>rgb.map(v=>{const x=v/255;return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4;}).reduce((n,x,i)=>n+x*[0.2126,0.7152,0.0722][i],0);const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
// Deliberately only test opaque, solid-color text/background pairs. Complex overlays,
// gradients and images require manual review, not a manufactured automated PASS.
export async function waitForContrastPage(page){
 // The storefront fades in after main.js marks the document ready. A visible
 // Playwright locator may still have opacity 0 or be in the middle of this transition.
 await page.waitForFunction(()=>{
  const body=document.body;
  return body?.classList.contains('shop-body')&&document.documentElement.classList.contains('is-page-ready')&&!document.documentElement.classList.contains('is-page-leaving')&&getComputedStyle(body).opacity==='1';
 },undefined,{timeout:10000});
}
export async function solidTextPairs(page){await waitForContrastPage(page);return page.evaluate(()=>{
 const rgb=s=>{const m=/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(s);return m?m.slice(1).map(Number):null;};const result=[];
 for(const n of document.querySelectorAll('main h1,main h2,main label,main button,main a[href],main p')){
  const s=getComputedStyle(n);if(!n.getClientRects().length||s.visibility!=='visible'||n.closest('[hidden],[inert],:disabled,[aria-disabled=true]')||!n.textContent.trim())continue;
  const fg=rgb(s.color);if(!fg)continue;let bg;
  for(let e=n;e;e=e.parentElement){const cs=getComputedStyle(e);if(cs.backgroundImage!=='none'||Number(cs.opacity)!==1){bg=null;break;}if(cs.backgroundColor==='rgba(0, 0, 0, 0)')continue;bg=rgb(cs.backgroundColor);break;}
  if(bg){const size=parseFloat(s.fontSize),bold=Number(s.fontWeight)>=700;result.push({fg,bg,min:size>=24||bold&&size>=18.667?3:4.5});}
 }
 return result;
});}
