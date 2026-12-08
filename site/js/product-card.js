import {money, productHref} from './catalog-model.js';
import {bindFavorite} from './shopping-ui.js';
const create=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
export function productCard(product, from = location.pathname + location.search){
  const article=create('article','shop-card');
  const a=create('a','shop-card-link');
  a.href = productHref(product, from);
  const visual=create('div','shop-card-image');
  const frames=product.cardPhotos?.length?product.cardPhotos:product.photos;
  if (frames[0]) {
    const img=create('img');
    img.src=frames[0]; img.alt=product.photoLabels?.[0]||product.name; img.loading='lazy'; img.decoding='async';
    img.addEventListener('error', () => { visual.classList.remove('has-alt'); visual.replaceChildren(create('span','shop-photo-placeholder','Нет фото')); }, { once: true });
    visual.append(img);
  } else visual.append(create('span','shop-photo-placeholder','Нет фото'));
  if(frames[1]){
    const second=create('img','shop-card-alt');
    second.src=frames[1]; second.alt=''; second.loading='lazy'; second.decoding='async';
    second.addEventListener('error', () => { second.remove(); visual.classList.remove('has-alt'); }, { once: true });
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
