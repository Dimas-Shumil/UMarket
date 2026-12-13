import { createHash } from 'node:crypto';
import { assertProductionTarget } from './bootstrap-target.js';

export const CONSENT_CODE = 'personal-data-consent';
const title = 'Согласие на обработку персональных данных';
export const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const fail = code => { throw new Error(code); };
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—' };

// Deliberately narrow grammar for the existing static consent page. Reject unfamiliar
// markup rather than guessing which text is visible or silently dropping legal text.
function plainText(raw) {
  if (/[<>]/u.test(raw)) fail('LEGAL_MARKUP');
  const text = raw.replace(/&([^;\s&]+);|&/gu, (match, entity) => {
    if (entity && Object.hasOwn(entities, entity)) return entities[entity];
    if (entity && /^#(?:[0-9]+|x[0-9a-f]+)$/iu.test(entity)) {
      const n = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (Number.isInteger(n) && n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) return String.fromCodePoint(n);
    }
    fail('LEGAL_MARKUP');
  }).replace(/\s+/gu, ' ').trim();
  if (!text || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text)) fail('LEGAL_MARKUP');
  return text;
}

export function extractConsent(html) {
  if (typeof html !== 'string' || html.length > 500000) fail('LEGAL_MARKUP');
  const mains = [...html.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/giu)];
  if (mains.length !== 1) fail('LEGAL_MARKUP');
  const main = mains[0][1];
  if (/\binfo-notice\b|\[\s*(?:УТОЧНИТЬ|УКАЗАТЬ|TODO)|проект\s+(?:для согласования|документа|согласия)|не вступил[ао]?\s+в действие/iu.test(main)) fail('LEGAL_DRAFT');
  const hero = main.match(/<section class="info-hero">\s*<div>\s*<h1>([^<]+)<\/h1>\s*<p class="info-lead">([^<]+)<\/p>\s*<\/div>\s*<\/section>/u);
  if (!hero || plainText(hero[1]) !== title) fail('LEGAL_MARKUP');
  const lead = plainText(hero[2]);
  if (/проект|черновик|не вступил/iu.test(lead)) fail('LEGAL_DRAFT');
  const revision = Number(lead.match(/^Интернет-магазин «Ювелирный Маркет»\. Редакция № (\d+)\.?$/u)?.[1]);
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) fail('LEGAL_REVISION');
  const articles = [...main.matchAll(/<article class="info-doc-body">([\s\S]*?)<\/article>/gu)];
  if (articles.length !== 1) fail('LEGAL_MARKUP');
  // Only the existing breadcrumb, hero and contents navigation may surround the article.
  const shell = main.replace(hero[0], '').replace(articles[0][0], '');
  if (!/^\s*<nav class="info-crumb" aria-label="Хлебные крошки">[\s\S]*?<\/nav>\s*<div class="info-document">\s*<nav class="info-toc" aria-label="Содержание">[\s\S]*?<\/nav>\s*<\/div>\s*$/u.test(shell)) fail('LEGAL_MARKUP');
  const body = articles[0][1];
  const sections = [...body.matchAll(/<section class="info-section" id="doc-(\d+)">([\s\S]*?)<\/section>/gu)];
  if (!sections.length || body.replace(/<section class="info-section" id="doc-\d+">[\s\S]*?<\/section>/gu, '').trim()) fail('LEGAL_MARKUP');
  const blocks = sections.map((section, index) => {
    if (Number(section[1]) !== index + 1) fail('LEGAL_MARKUP');
    const inner = section[2];
    const tags = [...inner.matchAll(/<(h2|p)>([\s\S]*?)<\/\1>/gu)];
    if (tags.length < 2 || tags[0][1] !== 'h2' || tags.slice(1).some(t => t[1] !== 'p') || inner.replace(/<(h2|p)>[\s\S]*?<\/\1>/gu, '').trim()) fail('LEGAL_MARKUP');
    return tags.map(t => plainText(t[2])).join('\n');
  });
  const content = [title, lead, ...blocks].join('\n\n');
  if (content.length > 30000) fail('LEGAL_MARKUP');
  if (/\[\s*(?:УТОЧНИТЬ|УКАЗАТЬ|TODO)|проект\s+(?:для согласования|документа|согласия)|не вступил[ао]?\s+в действие/iu.test(content)) fail('LEGAL_DRAFT');
  return Object.freeze({ revision, content, contentHash: sha256(content), sourceHash: sha256(html) });
}

export async function publishConsent(db, env, html) {
  const source = extractConsent(html);
  return db.$transaction(async tx => {
    // Verify the actual database inside the write transaction, then serialize CLI runs.
    await assertProductionTarget(tx, env);
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:legal:personal-data-consent', 601))`;
    let doc = await tx.legalDocument.findUnique({ where: { code: CONSENT_CODE } });
    const versions = doc ? await tx.legalVersion.findMany({ where: { documentId: doc.id }, orderBy: { revision: 'desc' } }) : [];
    const current = versions.find(v => v.status === 'PUBLISHED');
    if (current && current.revision === source.revision && current.content === source.content && current.contentHash === source.contentHash && current.publishedAt) {
      return { changed: false, revision: current.revision, contentHash: current.contentHash };
    }
    if (versions.some(v => v.status === 'DRAFT')) fail('LEGAL_EXISTING_DRAFT');
    if (source.revision !== (versions[0]?.revision ?? 0) + 1) fail('LEGAL_REVISION');
    if (!doc) doc = await tx.legalDocument.create({ data: { code: CONSENT_CODE, title } });
    if (current) await tx.legalVersion.update({ where: { id: current.id }, data: { status: 'ARCHIVED' } });
    const row = await tx.legalVersion.create({ data: { documentId: doc.id, revision: source.revision, content: source.content, contentHash: source.contentHash, status: 'PUBLISHED', publishedAt: new Date() } });
    await tx.auditEvent.create({ data: { action: 'LEGAL_PUBLISH', objectType: 'LegalVersion', objectId: row.id,
      changes: { code: CONSENT_CODE, revision: row.revision, contentHash: source.contentHash, sourceHash: source.sourceHash, previousVersionId: current?.id ?? null, source: 'CLI' } } });
    return { changed: true, revision: row.revision, contentHash: source.contentHash };
  });
}
