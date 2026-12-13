import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractConsent, publishConsent, sha256, CONSENT_CODE } from '../services/legal-publication.js';

const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://umarket:password@127.0.0.1:5432/jewelry_market?schema=public' };
const html = (revision = 1, text = 'Условный текст для автоматизированного теста &amp; проверка.') => `<main class="info-page shell" id="main">
<nav class="info-crumb" aria-label="Хлебные крошки">Главная</nav>
<section class="info-hero"><div><h1>Согласие на обработку персональных данных</h1><p class="info-lead">Интернет-магазин «Ювелирный Маркет». Редакция № ${revision}.</p></div></section>
<div class="info-document"><nav class="info-toc" aria-label="Содержание">Содержание</nav>
<article class="info-doc-body"><section class="info-section" id="doc-1"><h2>1. Оператор</h2><p>${text}</p></section></article></div></main>`;

// A transactional fake checks the production boundary, mutation order and rollback;
// it does not replace a real PostgreSQL integration test.
function fake(initial = {}, wrongTarget = false, failAudit = false) {
  let state = structuredClone({ doc: null, versions: [], events: [], ...initial });
  let calls = [];
  const db = { async $transaction(fn) {
    const s = structuredClone(state);
    const tx = {
      async $queryRaw(parts) {
        if (parts[0].includes('current_database')) return [{ name: wrongTarget ? 'other' : 'jewelry_market', username: 'umarket', address: '127.0.0.1', port: 5432, schema: 'public' }];
        assert.match(parts[0], /pg_advisory_xact_lock/); calls.push('lock'); return [{ locked: 1 }];
      },
      legalDocument: { async findUnique({ where }) { assert.equal(where.code, CONSENT_CODE); return s.doc; }, async create({ data }) { calls.push('document'); return s.doc = { id: 'doc', ...data }; } },
      legalVersion: {
        async findMany({ where }) { assert.equal(where.documentId, s.doc.id); return [...s.versions].sort((a,b) => b.revision-a.revision); },
        async update({ where, data }) { assert.deepEqual(data, { status: 'ARCHIVED' }); calls.push('archive'); Object.assign(s.versions.find(v => v.id === where.id), data); },
        async create({ data }) { assert.ok(!s.versions.some(v => v.status === 'PUBLISHED')); calls.push('publish'); const v = { id: 'v'+data.revision, ...data }; s.versions.push(v); return v; }
      },
      auditEvent: { async create({ data }) { calls.push('audit'); if (failAudit) throw new Error('audit failed'); s.events.push(data); } }
    };
    const result = await fn(tx); state = s; return result;
  } };
  return { db, calls, state: () => structuredClone(state) };
}

test('extracts plain text, revision and deterministic hash across line endings', () => {
  const a = extractConsent(html()), b = extractConsent(html().replaceAll('\n', '\r\n'));
  assert.equal(a.revision, 1); assert.match(a.content, /теста & проверка/);
  assert.equal(a.contentHash, sha256(a.content)); assert.equal(a.contentHash, b.contentHash);
  assert.notEqual(a.sourceHash, b.sourceHash);
});
test('refuses draft markers, incomplete revision and unsupported HTML', () => {
  assert.throws(() => extractConsent(html(1, '[УТОЧНИТЬ: оператор]')), /LEGAL_DRAFT/);
  assert.throws(() => extractConsent(html().replace('Редакция № 1.', 'Редакция № 1 — проект для согласования.')), /LEGAL_DRAFT/);
  assert.throws(() => extractConsent(html(0)), /LEGAL_REVISION/);
  assert.throws(() => extractConsent(html(1, '<span hidden>secret</span>')), /LEGAL_MARKUP/);
  assert.throws(() => extractConsent(html().replace('</article>', '<p>omitted</p></article>')), /LEGAL_MARKUP/);
  assert.throws(() => extractConsent(html().replace('</article>', '</article><p>omitted</p>')), /LEGAL_MARKUP/);
});
test('actual project page is either rejected as draft or extractable without loss of structure', async () => {
  const source = await readFile(new URL('../public/personal-data-consent.html', import.meta.url), 'utf8');
  if (/info-notice|проект для согласования/iu.test(source.match(/<main\b[^>]*>([\s\S]*?)<\/main>/u)[1])) assert.throws(() => extractConsent(source), /LEGAL_DRAFT/);
  else assert.ok(extractConsent(source).content.length > 1000);
});
test('publishes first revision, writes audit, identical repeat is a no-op', async () => {
  const f = fake();
  assert.equal((await publishConsent(f.db, env, html())).changed, true);
  assert.deepEqual(f.calls, ['lock','document','publish','audit']);
  const first = f.state();
  assert.equal(first.versions[0].status, 'PUBLISHED');
  assert.equal(first.events[0].changes.contentHash, first.versions[0].contentHash);
  assert.equal((await publishConsent(f.db, env, html())).changed, false);
  assert.deepEqual(f.state(), first);
});
test('archives old revision without editing it; blocks same-revision changes and skips', async () => {
  const f = fake(); await publishConsent(f.db, env, html()); const before = f.state();
  await assert.rejects(publishConsent(f.db, env, html(1,'Другой текст.')), /LEGAL_REVISION/);
  await assert.rejects(publishConsent(f.db, env, html(3)), /LEGAL_REVISION/);
  assert.deepEqual(f.state(), before);
  await publishConsent(f.db, env, html(2,'Новая редакция.'));
  const after = f.state();
  assert.deepEqual(after.versions[0], { ...before.versions[0], status: 'ARCHIVED' });
  assert.equal(after.versions[1].status, 'PUBLISHED');
  assert.equal(after.events[1].changes.previousVersionId, before.versions[0].id);
  assert.deepEqual(f.calls.slice(-3), ['archive','publish','audit']);
});
test('rejects wrong database, development, existing draft and rolls back audit failure', async () => {
  const wrong = fake({}, true); await assert.rejects(publishConsent(wrong.db, env, html()), /PRODUCTION_TARGET/); assert.deepEqual(wrong.calls, []);
  const dev = fake(); await assert.rejects(publishConsent(dev.db, {...env, NODE_ENV:'development'}, html()), /PRODUCTION_TARGET/); assert.deepEqual(dev.calls, []);
  const draft = fake({doc:{id:'doc'},versions:[{id:'draft',revision:1,status:'DRAFT'}]}); await assert.rejects(publishConsent(draft.db,env,html(2)), /LEGAL_EXISTING_DRAFT/);
  const failed = fake({}, false, true); const before = failed.state(); await assert.rejects(publishConsent(failed.db,env,html()), /audit failed/); assert.deepEqual(failed.state(), before);
});
