import {money} from './catalog-model.js';
import {bindFavorite} from './shopping-ui.js';
const create=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
export function productCard(product){
  const article=create('article','shop-card');
  const a=create('a','shop-card-link');
  const ret=location.pathname+location.search;
  a.href='/product/'+encodeURIComponent(product.slug)+'?from='+encodeURIComponent(ret);
  const visual=create('div','shop-card-image');
  const frames=product.cardPhotos?.length?product.cardPhotos:product.photos;
  const img=create('img');
  img.src=frames[0]; img.alt=product.name; img.loading='lazy'; img.decoding='async';
  visual.append(img);
  if(frames[1]){
    const second=create('img','shop-card-alt');
    second.src=frames[1]; second.alt=''; second.loading='lazy'; second.decoding='async';
    visual.append(second);
    visual.classList.add('has-alt');
  }
  a.append(visual,create('h2','shop-card-name',product.name),create('p','shop-card-price',product.price==null?'Цена уточняется':money(product.price)));
  if(product.condition==='used') a.append(create('p','shop-card-condition','Бывшее в употреблении'));
  const heart=create('button','shop-heart');
  heart.type='button'; bindFavorite(heart,product);
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg'); icon.setAttribute('class','icon'); icon.setAttribute('aria-hidden','true');
  const use=document.createElementNS(icon.namespaceURI,'use'); use.setAttribute('href','/site/icons/home.svg#heart'); icon.append(use); heart.append(icon);
  article.append(a,heart);
  return article;
}
