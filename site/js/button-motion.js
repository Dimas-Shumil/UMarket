const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
// Keep the two text colours aligned with the moving fill, even halfway through the wipe.
export function actionButton(label, solid, href=null) {
  const button=el(href?'a':'button','button product-action'+(solid?' product-action--solid':''));
  if(href) button.href=href; else button.type='button';
  button.setLabel = value => { text.textContent=value; fill.textContent=value; };
  const text=el('span','product-action__label',label);
  const fill=el('span','product-action__fill',label);
  fill.setAttribute('aria-hidden','true');
  button.append(text,fill);
  const left='inset(0 100% 0 0)', full='inset(0 0 0 0)', right='inset(0 0 0 100%)';
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let hovered=false, shown=solid, animation=null;
  fill.style.clipPath=solid?full:left;
  function update() {
    const active=hovered||button.matches(':focus-visible');
    const next=solid?!active:active;
    if(button.disabled || next===shown) return;
    const start=animation?getComputedStyle(fill).clipPath:(next?left:full);
    animation?.cancel();
    animation=null;
    shown=next;
    const end=next?full:right;
    fill.style.clipPath=end;
    if(reduced.matches||!fill.animate) return;
    const run=fill.animate([{clipPath:start},{clipPath:end}],{
      duration:340,easing:'cubic-bezier(.45,0,.2,1)'
    });
    animation=run;
    run.onfinish=()=>{if(animation===run) animation=null;};
  }
  button.setSolid = value => {
    if(solid===value) return;
    solid=value;
    button.classList.toggle('product-action--solid',solid);
    update();
  };
  button.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch'){hovered=true;update();}});
  button.addEventListener('pointerleave',()=>{hovered=false;update();});
  button.addEventListener('focus',update);
  button.addEventListener('blur',update);
  return button;
}
