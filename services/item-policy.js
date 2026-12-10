import { canReleaseReservation } from './reservation-policy.js';
import { accessibleBranches } from '../middleware/roles.js';
import { reject } from './auth.service.js';
import { conflict } from './admin-catalog-policy.js';
import { publicImagePath } from './catalog.service.js';

export const editableItemStatuses = ['DRAFT', 'INSPECTION', 'AT_BRANCH'];
export const noDefects = 'Дефекты не обнаружены';
const jewellery = new Set(['rings', 'earrings', 'necklaces', 'pendants', 'bracelets', 'chains', 'brooches']);

export function itemScope(employee) {
  return employee.role === 'OWNER' ? {} : { branch: accessibleBranches(employee) };
}

export function requireItemAction(item, employee, action) {
  if(item.transfers?.length)conflict('Экземпляр заблокирован перемещением.');
  if (item.reservations?.length && !(action === 'price' && employee.role !== 'STAFF' && canReleaseReservation(item.reservations[0].paymentState))) conflict('Экземпляр зарезервирован. Сначала завершите резерв.');
  if (action === 'delete' && employee.role !== 'OWNER') reject(403);
  if (employee.role === 'STAFF' && !(
    action === 'receive' ||
    (['edit', 'media'].includes(action) && ['DRAFT', 'INSPECTION'].includes(item.status))
  )) reject(403);
  if (!item.branch?.active && !['archive', 'delete'].includes(action)) conflict('Филиал неактивен.');
  if (item.product.status === 'ARCHIVED' && !['archive', 'delete', 'inspect'].includes(action)) {
    conflict('Сначала восстановите карточку модели.');
  }
  if (['edit', 'media', 'price'].includes(action) && !editableItemStatuses.includes(item.status)) {
    conflict('Этот экземпляр нельзя редактировать в текущем статусе.');
  }
}

export function validateItemFields(item) {
  if ((item.sizeValue == null) !== (item.sizeUnit == null)) conflict('Укажите размер и единицу измерения вместе.');
}

export function requiredItemPhotos(item) {
  return item.defects && item.defects.toLowerCase() !== noDefects.toLowerCase() ? 3 : 2;
}

export function readyPhotoCount(links) {
  return new Set(links.filter(link => link.kind === 'photo' && link.asset.state === 'READY' &&
    publicImagePath(link.asset)).map(link => link.asset.id)).size;
}

export function validateIntake(item) {
  validateItemFields(item);
  const category = item.product.category.slug;
  if (jewellery.has(category) && (!item.metal || !item.fineness || !item.weightGrams)) {
    conflict('Для украшения укажите металл, пробу и вес.');
  }
  if (category === 'rings' && !item.sizeValue) conflict('Укажите размер кольца.');
  if (category === 'diamonds' && (!item.stones.length || item.stones.some(stone => !stone.carats))) {
    conflict('Для бриллиантов укажите вид, количество и массу вставок в каратах.');
  }
  if (item.priceKopecks == null || item.priceKopecks <= 0n) conflict('Попросите управляющего или владельца назначить цену.');
  const ownPhotos = readyPhotoCount(item.media);
  if (item.condition === 'USED') {
    if (!item.conditionDescription || !item.defects || !item.completeness) {
      conflict('Укажите фактическое состояние, дефекты и комплектность.');
    }
    const required = requiredItemPhotos(item);
    if (ownPhotos < required) conflict(required === 3
      ? 'Добавьте общий вид, деталь и фото дефекта.'
      : 'Сохраните минимум два фото экземпляра: общий вид и деталь.');
  } else if (!ownPhotos && !readyPhotoCount(item.product.media)) {
    conflict('Сохраните фото экземпляра или общую галерею модели.');
  }
}

export function nextItemStatus(status, action) {
  const transitions = {
    receive: { DRAFT: 'AT_BRANCH', INSPECTION: 'AT_BRANCH' },
    inspect: { AT_BRANCH: 'INSPECTION' },
    archive: { DRAFT: 'ARCHIVED', INSPECTION: 'ARCHIVED', AT_BRANCH: 'ARCHIVED' },
    restore: { ARCHIVED: 'INSPECTION' }
  };
  const next = transitions[action]?.[status];
  if (!next) conflict('Недопустимый переход статуса. Обновите экземпляр.');
  return next;
}
