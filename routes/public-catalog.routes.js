import { Router } from 'express';
import { catalogPreview } from '../services/catalog-preview.service.js';
import { safeErrorType } from '../lib/logger.js';
import { selectProducts } from '../site/js/catalog-model.js';

function getParams(req) {
  const start = req.url.indexOf('?');
  return new URLSearchParams(start < 0 ? '' : req.url.slice(start + 1));
}

export function previewCatalog(env) {
  const data = catalogPreview(env);
  return {
    list(params) {
      return { ...data, products: selectProducts(data.products, params) };
    },
    detail(slug, item) {
      const product = item === null ? data.products.find(row => row.slug === slug) : null;
      const related = product ? data.products.filter(row => row.slug !== slug &&
        (row.category === product.category || row.collections.some(group => product.collections.includes(group)))).slice(0, 4) : [];
      return { demo: data.demo, product: product ?? null, branches: data.branches, related, alternative: false };
    },
  };
}

export function publicCatalogRoutes(catalog, htmlFile) {
  const router = Router();
  function read(handler, html = false) {
    return async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const params = getParams(req);
      const items = params.getAll('item');
      const values = req.params.slug ? items : [...params.values()];
      const valid = items.length <= (req.params.slug ? 1 : 12)
        && values.every(value => value.length <= 512 && !value.includes('\0'))
        && !req.params.slug?.includes('\0');
      if (!valid) {
        if (html) return res.status(400).sendFile(htmlFile);
        return res.status(400).json({ error: { code: 'INVALID_CATALOG_QUERY', message: 'Некорректные параметры каталога.' } });
      }
      try {
        return await handler(req, res, params);
      } catch (error) {
        req.log.error({ errorType: safeErrorType(error) }, 'Public catalog read failed');
        if (html) return res.status(503).sendFile(htmlFile);
        return res.status(503).json({ error: { code: 'CATALOG_UNAVAILABLE', message: 'Каталог временно недоступен. Попробуйте ещё раз.' } });
      }
    };
  }
  router.get('/api/catalog', read(async (_req, res, params) => res.json(await catalog.list(params))));
  router.get('/api/catalog/:slug', read(async (req, res, params) => {
    const data = await catalog.detail(req.params.slug, params.get('item'));
    return res.status(data.product ? 200 : 404).json(data);
  }));
  router.get('/product/:slug', read(async (req, res, params) => {
    const data = await catalog.detail(req.params.slug, params.get('item'), { related: false });
    return res.status(data.product ? 200 : 404).sendFile(htmlFile);
  }, true));
  return router;
}
