import {money, productHref} from './catalog-model.js';
import {bindCart, bindFavorite} from './shopping-ui.js';
import {actionButton} from './button-motion.js';

let preview;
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
  const view = create('button', 'shop-quick-button', 'Быстрый просмотр');
  view.type = 'button';
  view.setAttribute('aria-haspopup', 'dialog');
  view.setAttribute('aria-label', 'Быстрый просмотр: ' + product.name);
  view.addEventListener('click', () => openPreview(product, from, view));
  article.append(a, heart, view);
  return article;
}

function openPreview(product, from, trigger) {
  if (!preview) {
    preview = create('dialog', 'shop-quick-view');
    preview.setAttribute('aria-labelledby', 'shop-quick-title');
    document.body.append(preview);
  }
  const close = create('button', 'shopping-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть быстрый просмотр');
  close.addEventListener('click', () => preview.close());
  const title = create('h2', '', product.name);
  title.id = 'shop-quick-title';
  const visual = create('div', 'shop-quick-photo');
  const photos = product.photos?.length ? product.photos : product.cardPhotos || [];
  const labels = product.photoLabels || [];
  if (photos.length) {
    const image = create('img');
    let index = 0;
    function frame() {
      image.src = photos[index];
      image.alt = labels[index] || product.name;
    }
    image.addEventListener('error', () => { image.hidden = true; });
    image.addEventListener('load', () => { image.hidden = false; });
    frame();
    visual.append(image);
    if (photos.length > 1) {
      const controls = create('div', 'shop-quick-controls');
      for (const [label, delta] of [['Предыдущее фото', -1], ['Следующее фото', 1]]) {
        const button = create('button', 'shop-quick-button', label);
        button.type = 'button';
        button.addEventListener('click', () => { index = (index + delta + photos.length) % photos.length; frame(); });
        controls.append(button);
      }
      visual.append(controls);
    }
  } else visual.textContent = 'Нет фото';
  const content = create('div', 'shop-quick-content');
  content.append(title);
  if (product.condition === 'used') content.append(create('p', 'shop-card-condition', 'Бывшее в употреблении'));
  const info = [product.sku && 'Арт. ' + product.sku, product.metal, product.fineness].filter(Boolean).join(' · ');
  if (info) content.append(create('p', '', info));
  content.append(create('p', '', product.price == null ? 'Цена уточняется' : money(product.price)));
  const actions = create('div', 'product-actions');
  const cart = actionButton('В корзину', true);
  bindCart(cart, product);
  actions.append(cart, actionButton('Открыть карточку', false, productHref(product, from)));
  content.append(actions);
  preview.replaceChildren(close, visual, content);
  preview.addEventListener('close', () => {
    if (trigger.isConnected && !document.querySelector('dialog[open]')) trigger.focus();
    preview.replaceChildren();
  }, { once: true });
  preview.showModal();
  close.focus();
}
