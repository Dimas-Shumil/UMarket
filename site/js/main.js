import {initConsultations} from './consultation.js';
import {initShoppingUI} from './shopping-ui.js';
import {buyerContext, buyerRequest, signalBuyer} from './buyer-api.js';
import { initHero } from './hero.js';

const header = document.querySelector('[data-header]');
const menu = header.querySelector('.catalog-menu');
const menuToggle = menu.querySelector('summary');
let anchorScroll = window.scrollY;

function showHeader() {
  header.classList.remove('is-away');
  anchorScroll = window.scrollY;
}

window.addEventListener('scroll', () => {
  const y = window.scrollY;
  if (y < 110 || menu.open || header.querySelector(':focus-visible') || document.querySelector('dialog[open]')) {
    showHeader();
  } else if (Math.abs(y - anchorScroll) >= 10) {
    header.classList.toggle('is-away', y > anchorScroll);
    anchorScroll = y;
  }
}, { passive: true });

header.addEventListener('focusin', showHeader);
document.addEventListener('pointerdown', (event) => {
  if (!menu.contains(event.target)) menu.open = false;
});
menu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.open) {
    menu.open = false;
    menuToggle.focus();
  }
});
menu.addEventListener('click', (event) => {
  if (event.target.closest('a')) {
    menu.open = false;
    menuToggle.focus({ preventScroll: true });
  }
});
matchMedia('(max-width: 1140px)').addEventListener('change', () => { menu.open = false; });

const topicDialog = document.querySelector('#dialog-topic');
const topicTitle = topicDialog.querySelector('#topic-title');
const topicCopy = topicDialog.querySelector('[data-topic-copy]');
const topics = {
  new: ['Новые украшения', 'На главной представлена демонстрационная галерея. Полный ассортимент появится в каталоге.'],
  history: ['Украшения с историей', 'Изделия этой подборки появятся после подключения каталога.'],
  exclusive: ['Эксклюзив', 'Пять украшений можно рассмотреть на третьем слайде. Карточки появятся после подключения каталога.'],
  gifts: ['Подарки', 'Подарочные подборки появятся вместе с каталогом.'],
  favorites: ['Избранное', 'Сохранение украшений будет доступно на этапе покупательских интерфейсов.'],
  cart: ['Корзина', 'Добавление украшений в корзину пока недоступно.'],
  installments: ['Рассрочка', 'Условия рассрочки будут опубликованы после согласования.'],
  exchange: ['Скупка и обмен', 'Информация об условиях скупки и обмена готовится.'],
  stores: ['Магазины', 'Адреса магазинов появятся после согласования списка точек «Ювелирного Маркета».'],
  delivery: ['Доставка и самовывоз', 'Условия доставки и адреса самовывоза будут опубликованы после согласования.'],
  guarantees: ['Гарантии и возврат', 'Условия гарантий и возврата будут опубликованы перед запуском.'],
  privacy: ['Политика конфиденциальности', 'Документ будет опубликован перед запуском магазина.'],
  offer: ['Публичная оферта', 'Документ будет опубликован перед запуском магазина.'],
};

function openDialog(dialog) {
  document.querySelector('dialog[open]')?.close();
  menu.open = false;
  showHeader();
  dialog.showModal();
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-dialog], [data-topic], [data-category]');
  if (!trigger) return;
  event.preventDefault();
  if (trigger.dataset.dialog) {
    openDialog(document.getElementById('dialog-' + trigger.dataset.dialog));
    return;
  }
  const [title, copy] = trigger.dataset.category
    ? [trigger.textContent.trim(), 'Украшения этой категории появятся после подключения каталога.']
    : topics[trigger.dataset.topic];
  topicTitle.textContent = title;
  topicCopy.textContent = copy;
  openDialog(topicDialog);
});

document.querySelectorAll('dialog').forEach((dialog) => {
  let backdropPress = false;
  dialog.addEventListener('pointerdown', (event) => { backdropPress = event.target === dialog; });
  dialog.addEventListener('click', (event) => {
    const anchor = event.target.closest('a[href^="#"]');
    if (anchor) {
      dialog.close();
      const target = document.querySelector(anchor.hash);
      const focus = target?.matches('body') ? header.querySelector('.wordmark') : target?.querySelector('a, button') ?? target;
      if (focus && !focus.matches('a, button')) focus.tabIndex = -1;
      focus?.focus({ preventScroll: true });
    } else if (event.target === dialog && backdropPress) {
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    }
    backdropPress = false;
  });
});

const searchDialog = document.querySelector('#dialog-search');
const search = searchDialog.querySelector('[data-search]');
const searchLinks = [...searchDialog.querySelectorAll('[data-search-results] a')];
const emptySearch = searchDialog.querySelector('[data-search-empty]');
const normalize = (value) => value.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
search.addEventListener('input', () => {
  const term = normalize(search.value);
  for (const link of searchLinks) link.hidden = !normalize(link.textContent).includes(term);
  emptySearch.hidden = searchLinks.some((link) => !link.hidden);
});

const selection = document.querySelector('[data-demo-form="selection"]');
const { min, max } = selection.elements;
function validateRange() {
  const reversed = min.value && max.value && min.valueAsNumber > max.valueAsNumber;
  max.setCustomValidity(reversed ? 'Верхняя граница должна быть не меньше нижней.' : '');
}
min.addEventListener('input', validateRange);
max.addEventListener('input', validateRange);
selection.addEventListener('submit', (event) => {
  event.preventDefault();
  const params = new URLSearchParams();
  const categories = {'Кольца':'rings','Серьги':'earrings','Колье':'necklaces','Подвесы':'pendants','Браслеты':'bracelets','Цепи':'chains','Броши':'brooches','Часы':'watches','Бриллианты':'diamonds'};
  for (const [key,value] of new FormData(selection)) if (value) params.set(key,key==='category' ? categories[value] ?? value : value);
  location.assign('/catalog?' + params);
});

initConsultations();

function initGallery(gallery) {
  const track = gallery.querySelector('[data-gallery-track]');
  const arrows = gallery.querySelector('[data-gallery-arrows]');
  const dots = gallery.querySelector('[data-gallery-dots]');
  const prev = gallery.querySelector('[data-gallery-prev]');
  const next = gallery.querySelector('[data-gallery-next]');
  let positions = [0];
  let active = 0;

  function update() {
    const left = track.scrollLeft;
    const atEnd = left >= positions.at(-1) - 2;
    active = atEnd
      ? positions.length - 1
      : Math.max(0, positions.findLastIndex((position) => left + 2 >= position));
    prev.disabled = left <= 2;
    next.disabled = atEnd;
    [...dots.children].forEach((dot, i) => {
      if (active === i) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
  }

  function go(index) {
    track.scrollTo({ left: positions[index] });
  }

  function layout() {
    const max = track.scrollWidth - track.clientWidth;
    const start = track.firstElementChild.offsetLeft;
    positions = [0];
    for (const item of track.children) {
      const left = Math.min(max, item.offsetLeft - start);
      if (left > positions.at(-1) + 2) positions.push(left);
    }
    if (dots.childElementCount !== positions.length) {
      dots.replaceChildren(...positions.map((_, i) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'dot';
        dot.setAttribute('aria-label', 'Галерея, позиция ' + (i + 1));
        dot.addEventListener('click', () => go(i));
        return dot;
      }));
    }
    const overflow = positions.length > 1;
    arrows.hidden = dots.hidden = !overflow;
    track.tabIndex = overflow ? 0 : -1;
    update();
  }

  prev.addEventListener('click', () => go(Math.max(0, positions.findLastIndex((position) => track.scrollLeft - 3 > position))));
  next.addEventListener('click', () => go(positions.findIndex((position) => position > track.scrollLeft + 2)));
  track.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(layout).observe(track);
}

const mobileNav = document.querySelector('.mobile-navigation');
const accountLink = mobileNav.querySelector('[data-account-nav]');
const accountViewport = matchMedia('(max-width: 700px)');
let accountMenuLoading = false;
accountLink?.addEventListener('click', async event => {
  if (!accountViewport.matches || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (accountMenuLoading) return;
  accountMenuLoading = true;
  try {
    const context = await buyerContext();
    if (!context.email) { location.assign(accountLink.href); return; }
    const {accountSections} = await import('./account-live.js');
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog menu-sheet';
    dialog.setAttribute('aria-labelledby', 'account-menu-title');
    const header = document.querySelector('#dialog-menu .dialog__header').cloneNode(true);
    header.querySelector('.menu-sheet__cart')?.remove();
    const title = header.querySelector('h2');
    title.id = 'account-menu-title';
    title.textContent = 'Разделы личного кабинета';
    const links = document.createElement('nav');
    links.className = 'dialog__links';
    links.setAttribute('aria-label', title.textContent);
    for (const [section, label] of Object.entries(accountSections)) {
      const link = document.createElement('a');
      link.textContent = label;
      link.href = section === 'favorites' ? '/favorites' : '/account' + (section ? '/' + section : '');
      if (link.pathname === location.pathname) link.setAttribute('aria-current', 'page');
      links.append(link);
    }
    const logout = document.createElement('button');
    logout.type = 'button';
    logout.textContent = 'Выйти';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    logout.addEventListener('click', async () => {
      logout.disabled = true;
      try {
        await buyerRequest('auth/logout', {method: 'POST', csrf: context.csrf});
        signalBuyer('session');
        location.replace('/account');
      } catch (error) {
        status.textContent = error.message;
        logout.disabled = false;
      }
    });
    links.append(logout);
    dialog.append(header, links, status);
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    document.body.append(dialog);
    openDialog(dialog);
  } catch {
    location.assign(accountLink.href);
  } finally {
    accountMenuLoading = false;
  }
});
const mobileHome = mobileNav.querySelector('a[aria-label="Главная"]');
const mobileCatalog = mobileNav.querySelector('a[aria-label="Каталог"]');
function updateMobileNavigation() {
  const inShopping = ['/favorites','/cart','/checkout'].includes(location.pathname);
  const inCatalog = ['/catalog','/collections','/exclusive','/history','/gifts'].includes(location.pathname) || location.pathname.startsWith('/product/') || location.hash === '#catalog' || location.hash.startsWith('#category-');
  mobileHome.removeAttribute('aria-current'); mobileCatalog.removeAttribute('aria-current');
  const accountLink = mobileNav.querySelector('[data-account-nav]');
  const inAccount = /^\/account(?:\/|$)/.test(location.pathname) || ['/login','/register','/forgot-password','/reset-password','/verify-contact'].includes(location.pathname);
  accountLink?.removeAttribute('aria-current');
  if(inAccount) accountLink?.setAttribute('aria-current','page');
  else if(!inShopping && (inCatalog || ['/', '/index.html'].includes(location.pathname))) (inCatalog ? mobileCatalog : mobileHome).setAttribute('aria-current','page');
}
window.addEventListener('hashchange', updateMobileNavigation);
window.addEventListener('popstate', updateMobileNavigation);
window.addEventListener('shopping:navigate', updateMobileNavigation);
updateMobileNavigation();
const hero = document.querySelector('[data-hero]');
const gallery = document.querySelector('[data-gallery]');
if (hero) initHero(hero);
if (gallery) {
  initGallery(gallery);
  fetch('/api/catalog').then(response => response.ok ? response.json() : null).then(data => {
    const available = new Set((data?.products ?? []).map(product => product.slug));
    for (const link of gallery.querySelectorAll('[data-preview-product]')) {
      if (available.has(link.dataset.previewProduct)) link.href = '/product/' + encodeURIComponent(link.dataset.previewProduct) + '?from=%2Fcatalog%3Fcollection%3Dnew';
    }
  }).catch(() => {});
}

const reveal = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add('is-entering');
    reveal.unobserve(entry.target);
  }
}, { threshold: .12 });
document.querySelectorAll('.directions, .home-section:not([hidden]), .services, .collection')
  .forEach((section) => reveal.observe(section));

function shouldSmoothLink(link, event) {
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (link.target || link.hasAttribute('download')) return false;
  const href = link.getAttribute('href') || '';
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false;
  try {
    const url = new URL(link.href, location.href);
    return url.origin === location.origin;
  } catch {
    return false;
  }
}

function smoothNavigate(url, action) {
  document.documentElement.classList.add('is-page-leaving');
  setTimeout(() => {
    if (action) action();
    else location.href = url;
  }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 170);
}

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!shouldSmoothLink(link, event)) return;
  if (link.closest('dialog') || link.hasAttribute('data-account-route')) return;
  event.preventDefault();
  smoothNavigate(link.href);
});

requestAnimationFrame(() => document.documentElement.classList.add('is-page-ready'));
window.addEventListener('pageshow', () => {
  document.documentElement.classList.remove('is-page-leaving');
  requestAnimationFrame(() => document.documentElement.classList.add('is-page-ready'));
});

function bindAnimatedDetails(details) {
  const summary = details.querySelector('summary');
  if (!summary) return;
  let animation = null;
  let isClosing = false;
  let isExpanding = false;
  const content = [...details.children].slice(1);
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const onAnimationFinish = (open) => {
    details.open = open;
    animation = null;
    isClosing = false;
    isExpanding = false;
    details.style.height = '';
    details.style.overflow = '';
  };
  const close = () => {
    isClosing = true;
    const startHeight = `${details.offsetHeight}px`;
    const endHeight = `${summary.offsetHeight}px`;
    if (reduced()) return onAnimationFinish(false);
    animation?.cancel();
    animation = details.animate({ height: [startHeight, endHeight] }, { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' });
    animation.onfinish = () => onAnimationFinish(false);
    animation.oncancel = () => { isClosing = false; };
  };
  const expand = () => {
    isExpanding = true;
    const startHeight = `${details.offsetHeight}px`;
    details.open = true;
    requestAnimationFrame(() => {
      const endHeight = `${summary.offsetHeight + content.reduce((sum,node)=>sum + node.offsetHeight,0)}px`;
      if (reduced()) return onAnimationFinish(true);
      animation?.cancel();
      animation = details.animate({ height: [startHeight, endHeight] }, { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' });
      animation.onfinish = () => onAnimationFinish(true);
      animation.oncancel = () => { isExpanding = false; };
    });
  };
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    details.style.overflow = 'hidden';
    if (isClosing || !details.open) expand();
    else if (isExpanding || details.open) close();
  });
}

document.querySelectorAll('.shop-filter, .product-detail').forEach(bindAnimatedDetails);

initShoppingUI();
