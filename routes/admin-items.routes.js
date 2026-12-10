import { z } from 'zod';
import { createItem, historyFilters, itemFilters, itemReason, itemRevision, modelFilters, patchItem, priceItem }
  from '../controllers/admin-items.controller.js';
import { CatalogConflict } from '../services/admin-catalog-policy.js';
import { changeItem, itemDetail, itemHistory, listItemProducts, listItems } from '../services/inventory.service.js';
import { reject } from '../services/auth.service.js';

function parsed(schema, value, res) {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  res.status(400).json({ error: {
    code: 'INVALID_ITEM', message: 'Проверьте поля экземпляра.', fields: result.error.issues.map(issue => issue.path.join('.'))
  } });
  return null;
}

export function attachItems(api, db, guard, media) {
  api.param('itemId', (req, _res, next, value) => {
    if (!z.uuid().safeParse(value).success) reject(404);
    req.itemId = value.toLowerCase();
    next();
  });
  const employee = guard.requireEmployee;
  api.get('/items', employee, async (req, res) => {
    const query = parsed(itemFilters, req.query, res);
    if (query) res.json(await listItems(db, req.employee, query));
  });
  api.get('/item-products', employee, async (req, res) => {
    const query = parsed(modelFilters, req.query, res);
    if (query) res.json(await listItemProducts(db, query));
  });
  api.get('/items/:itemId', employee, async (req, res) => res.json(await itemDetail(db, req.employee, req.itemId)));
  api.get('/items/:itemId/history', employee, async (req, res) => {
    const query = parsed(historyFilters, req.query, res);
    if (query) res.json(await itemHistory(db, req.employee, req.itemId, query));
  });
  const commands = [
    ['post', '/items', 'create', createItem],
    ['patch', '/items/:itemId', 'edit', patchItem],
    ['patch', '/items/:itemId/price', 'price', priceItem],
    ['post', '/items/:itemId/receive', 'receive', itemRevision],
    ...['inspect', 'archive', 'restore'].map(action => ['post', '/items/:itemId/' + action, action, itemReason]),
    ['delete', '/items/:itemId', 'delete', itemRevision]
  ];
  for (const [method, path, action, schema] of commands) {
    api[method](path, employee, guard.requireCsrf, async (req, res) => {
      const input = parsed(schema, req.body, res);
      if (!input) return;
      try {
        const result = await changeItem(db, req.adminSession, action, req.itemId || input.id, input, req.id, media?.storage);
        res.status(action === 'create' ? 201 : 200).json(result);
      } catch (error) {
        const message = error instanceof CatalogConflict ? error.message : {
          P2002: 'Артикул, УИН или идентификатор записи уже используется.',
          P2003: 'Запись связана с другими данными. Обновите карточку.',
          P2034: 'Конфликт данных. Повторите операцию.'
        }[error.code];
        if (!message) throw error;
        res.status(409).json({ error: { code: 'ITEM_CONFLICT', message } });
      }
    });
  }
}
