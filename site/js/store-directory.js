import { demoCatalog } from './catalog-mode.js';

const host = document.querySelector('[data-directory]');
const serviceNames = { PICKUP:'Самовывоз', FITTING:'Бесплатная примерка' };
const days = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
function node(tag, value, className) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (className) el.className = className;
  return el;
}
function card(branch) {
  const root = node('article', '', 'info-card');
  let el = root;
  if (location.pathname === '/stores') {
    root.classList.add('info-store');
    const photo = node('div', 'Фото магазина ожидается', 'info-store-photo');
    el = node('div', '', 'info-store-copy');
    root.append(photo, el);
  }
  root.id = branch.id;
  el.append(node('h3', branch.name), node('p', [branch.city, branch.address].join(', ')));
  const daily = days.map((_, i) => branch.hours.filter(h => h.weekday === i + 1).map(h => h.opensAt + '–' + h.closesAt).join(', '));
  if (daily.every(text => text === daily[0])) el.append(node('p', daily[0] ? 'Ежедневно ' + daily[0] : 'График уточняется'));
  else daily.forEach((text, i) => el.append(node('p', days[i] + ' · ' + (text || 'Закрыто'))));
  for (const contact of branch.contacts) {
    const link = node('a', contact.value);
    link.href = contact.kind === 'phone' ? 'tel:' + contact.value.replace(/[^\d+]/g,'') : 'mailto:' + contact.value;
    const line = node('p',''); line.append(link); el.append(line);
  }
  if (branch.services.length) el.append(node('p', branch.services.map(s => serviceNames[s]).join(' · ')));
  if (branch.description) el.append(node('p', branch.description));
  const map = node('a', 'Построить маршрут', 'button button--outline');
  const target = branch.latitude == null ? branch.city + ', ' + branch.address : branch.latitude + ',' + branch.longitude;
  map.href = 'https://yandex.ru/maps/?rtt=auto&rtext=~' + encodeURIComponent(target);
  const actions = node('div','','info-actions');
  if (location.pathname === '/stores' && branch.services.includes('FITTING')) {
    const fitting = node('a', 'Примерка', 'button button--solid');
    fitting.href = '/fitting#' + encodeURIComponent(branch.id); actions.append(fitting);
  }
  actions.append(map); el.append(actions);
  return root;
}
async function load() {
  const service = host.dataset.directory, status = host.querySelector('[role=status]'), list = host.querySelector('.info-grid');
  if (service && demoCatalog) { host.hidden = true; return; }
  status.textContent = 'Загрузка филиалов…';
  try {
    const res = await fetch('/api/branches' + (service ? '?service=' + service : ''), { cache:'no-store' });
    if (!res.ok) throw Error();
    const { branches } = await res.json();
    list.replaceChildren(...branches.map(card));
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    status.textContent = branches.length ? '' : (service ? 'Сейчас нет точек с этой услугой.' : 'Сейчас нет доступных магазинов.');
  } catch {
    const retry = node('button','Повторить'); retry.type = 'button'; retry.addEventListener('click', load);
    status.replaceChildren('Не удалось загрузить филиалы. ', retry);
  }
}
if (host) void load();
