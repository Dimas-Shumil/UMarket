export class CatalogConflict extends Error {}
export const conflict = message => { throw new CatalogConflict(message); };
const alphabet = Object.fromEntries([... 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'].map((c,i) => [c,['a','b','v','g','d','e','e','zh','z','i','y','k','l','m','n','o','p','r','s','t','u','f','kh','ts','ch','sh','shch','','y','','e','yu','ya'][i]]));
export function slugify(name) {
  return [...name.toLowerCase()].map(c => alphabet[c] ?? c).join('').normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,120).replace(/-+$/,'') || 'izdelie';
}
export function nextStatus(status, action) {
  const transitions = { publish:{DRAFT:'PUBLISHED'}, unpublish:{PUBLISHED:'DRAFT'}, archive:{DRAFT:'ARCHIVED',PUBLISHED:'ARCHIVED'}, restore:{ARCHIVED:'DRAFT'} };
  const next = transitions[action]?.[status];
  if (!next) conflict('Недопустимый переход статуса. Обновите карточку.');
  return next;
}

// JSONB does not preserve key order; arrays are sorted before comparison.
export function same(a,b) { if(a===b)return true; if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  return Array.isArray(a)===Array.isArray(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])); }

// Deletion is deliberately limited to unused, non-system directory records.
export function assertDirectoryDeletable(kind, row) {
  if (!['category','collection'].includes(kind)) conflict('Удаление карточек изделий недоступно.');
  if (row.isSystem) conflict('Системную запись удалить нельзя.');
  if (row._count.products !== 0) conflict(kind === 'category'
    ? 'Перенесите все связанные изделия в другую категорию, включая черновики и архивные карточки.'
    : 'Сначала исключите все связанные изделия из коллекции, включая черновики и архивные карточки.');
}

// A Product is not a disposable directory once it has any physical or customer references.
export function assertProductDeletable(row) {
  if (row._count?.items !== 0) conflict('У изделия есть физические экземпляры. Используйте архивирование.');
  if (row._count?.favorites !== 0) conflict('Изделие есть в избранном покупателей. Используйте архивирование.');
}
