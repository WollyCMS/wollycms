import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import { versionMediaUrl } from '../src/api/content/media.js';
import { env } from '../src/env.js';
import { initR2Storage, resetStorage } from '../src/media/storage.js';
import { indexPage, deindexPage } from '../src/search-index.js';
import { setupTestDatabase } from './setup.js';

let app: typeof import('../src/app.js').default;
let authToken: string;

beforeAll(async () => {
  await setupTestDatabase();
  const mod = await import('../src/app.js');
  app = mod.default;

  // Login to get auth token for preview tests
  const res = await app.request('/api/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@wollycms.local', password: 'admin123' }),
  });
  const body = await res.json();
  authToken = body.data.token;
});

function get(path: string) {
  return app.request(path, { method: 'GET' });
}

function adminJson(path: string, method: string, data: unknown) {
  return app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
  });
}

describe('Health Check', () => {
  it('GET /api/health returns ok', async () => {
    const res = await get('/api/health');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(body.version).toBe(packageJson.version);
  });
});

describe('GET /api/content/pages', () => {
  it('returns all published pages', async () => {
    const res = await get('/api/content/pages');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBeGreaterThanOrEqual(8);
    expect(body.meta.total).toBeGreaterThanOrEqual(8);
    for (const page of body.data) {
      expect(page.status).toBe('published');
      expect(page).toHaveProperty('title');
      expect(page).toHaveProperty('slug');
      expect(page).toHaveProperty('type');
    }
  });

  it('filters by content type', async () => {
    const res = await get('/api/content/pages?type=secondary_page');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBeGreaterThan(0);
    for (const page of body.data) {
      expect(page.type).toBe('secondary_page');
    }
  });

  it('returns empty for non-existent type', async () => {
    const res = await get('/api/content/pages?type=nonexistent');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);
    expect(body.meta.total).toBe(0);
  });

  it('supports pagination', async () => {
    const res = await get('/api/content/pages?limit=2&offset=0');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBe(2);
    expect(body.meta.limit).toBe(2);
    expect(body.meta.offset).toBe(0);
  });
});

describe('GET /api/content/pages/:slug', () => {
  it('returns page with resolved blocks per region', async () => {
    const res = await get('/api/content/pages/admissions');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.title).toBe('Admissions');
    expect(body.data.slug).toBe('admissions');
    expect(body.data.type).toBe('landing_page');
    expect(body.data.regions).toBeDefined();
    expect(body.data.regions.content).toBeDefined();
    expect(body.data.regions.content.length).toBeGreaterThan(0);
  });

  it('includes shared blocks with is_shared flag', async () => {
    const res = await get('/api/content/pages/admissions');
    const body = await res.json();
    const sidebar = body.data.regions.sidebar;
    expect(sidebar).toBeDefined();
    const sharedBlock = sidebar.find((b: any) => b.is_shared);
    expect(sharedBlock).toBeDefined();
    expect(sharedBlock.block_id).toBeDefined();
  });

  it('returns 404 for non-existent page', async () => {
    const res = await get('/api/content/pages/nonexistent-page');
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.errors[0].code).toBe('NOT_FOUND');
  });

  it('resolves block types correctly', async () => {
    const res = await get('/api/content/pages/admissions');
    const body = await res.json();
    const contentBlocks = body.data.regions.content;
    const blockTypes = contentBlocks.map((b: any) => b.block_type);
    expect(blockTypes).toContain('rich_text');
    expect(blockTypes).toContain('accordion');
  });

  it('normalizes missing repeater fields before rendering', async () => {
    const createRes = await adminJson('/pages', 'POST', {
      title: 'Incomplete Repeater Test',
      slug: 'incomplete-repeater-test',
      typeId: 1,
      status: 'published',
    });
    expect(createRes.status).toBe(201);
    const pageId = (await createRes.json()).data.id;

    const blockRes = await adminJson(`/pages/${pageId}/blocks`, 'POST', {
      blockTypeId: 2,
      region: 'content',
      fields: {},
    });
    expect(blockRes.status).toBe(201);

    const res = await get('/api/content/pages/incomplete-repeater-test');
    expect(res.status).toBe(200);
    const body = await res.json();
    const accordion = body.data.regions.content.find((block: any) => block.block_type === 'accordion');
    expect(accordion.fields.items).toEqual([]);
    expect(accordion.fields.default_open).toBe(false);
  });
});

describe('GET /api/content/menus/:slug', () => {
  it('returns menu with nested tree', async () => {
    const res = await get('/api/content/menus/main');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.name).toBe('Main Navigation');
    expect(body.data.slug).toBe('main');
    expect(body.data.items.length).toBeGreaterThan(0);
  });

  it('has 3-level deep nesting', async () => {
    const res = await get('/api/content/menus/main');
    const body = await res.json();
    const admissions = body.data.items.find((i: any) => i.title === 'Admissions');
    expect(admissions).toBeDefined();
    expect(admissions.children.length).toBeGreaterThan(0);
    const finAid = admissions.children.find((i: any) => i.title === 'Financial Aid');
    expect(finAid).toBeDefined();
    expect(finAid.children.length).toBeGreaterThan(0);
  });

  it('supports depth limiting', async () => {
    const res = await get('/api/content/menus/main?depth=1');
    const body = await res.json();
    for (const item of body.data.items) {
      expect(item.children).toEqual([]);
    }
  });

  it('returns 404 for non-existent menu', async () => {
    const res = await get('/api/content/menus/nonexistent');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/content/taxonomies/:slug/terms', () => {
  it('returns terms for a taxonomy', async () => {
    const res = await get('/api/content/taxonomies/department/terms');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBe(5);
    expect(body.data[0]).toHaveProperty('name');
    expect(body.data[0]).toHaveProperty('slug');
  });

  it('returns 404 for non-existent taxonomy', async () => {
    const res = await get('/api/content/taxonomies/nonexistent/terms');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/content/media/:id/:variant', () => {
  it('leaves media URLs unchanged when cache versioning is disabled', () => {
    expect(versionMediaUrl('/media/example.webp', '')).toBe('/media/example.webp');
    expect(versionMediaUrl('/media/example.webp', '   ')).toBe('/media/example.webp');
  });

  it('adds an encoded cache version without changing the media path', () => {
    expect(versionMediaUrl('/media/example.webp', 'svcc 2026-08-25')).toBe(
      '/media/example.webp?v=svcc%202026-08-25',
    );
    expect(versionMediaUrl('/media/example.webp?download=1', 'incident-1')).toBe(
      '/media/example.webp?download=1&v=incident-1',
    );
  });

  it('returns media info for info variant', async () => {
    const res = await get('/api/content/media/1/info');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.filename).toBeDefined();
    expect(body.data.mimeType).toBeDefined();
    expect(body.data.width).toBeDefined();
  });

  it('returns 404 for original variant when file is missing on disk', async () => {
    // Seed data has paths to files that do not exist on disk,
    // so the content API correctly returns FILE_NOT_FOUND.
    const res = await get('/api/content/media/1/original');
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.errors[0].code).toBe('FILE_NOT_FOUND');
  });

  it('falls back to original when variant is unavailable', async () => {
    // Media record 2 (test-logo.png) has empty variants {},
    // so requesting "thumbnail" falls back to the original path.
    // In tests there's no file on disk, so we get FILE_NOT_FOUND
    // (not VARIANT_NOT_FOUND — the variant fallback is transparent).
    const res = await get('/api/content/media/2/thumbnail');
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.errors[0].code).toBe('FILE_NOT_FOUND');
  });

  it('returns 404 for non-existent media', async () => {
    const res = await get('/api/content/media/999/info');
    expect(res.status).toBe(404);
  });

  it('returns 400 for invalid variant', async () => {
    const res = await get('/api/content/media/1/invalid');
    expect(res.status).toBe(400);
  });
});

describe('R2 media cache recovery redirects', () => {
  const originalCacheVersion = env.MEDIA_CACHE_VERSION;

  beforeAll(() => {
    initR2Storage({});
  });

  afterAll(() => {
    env.MEDIA_CACHE_VERSION = originalCacheVersion;
    resetStorage();
  });

  it('preserves existing redirect behavior when cache versioning is disabled', async () => {
    env.MEDIA_CACHE_VERSION = '';

    const res = await get('/api/content/media/1/original');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^\/media\/[^?]+$/);
    expect(res.headers.get('cache-control')).toBeNull();
  });

  it('uses a fresh cache key and disables redirect caching when enabled', async () => {
    env.MEDIA_CACHE_VERSION = 'svcc-20260825-incident-1';

    const res = await get('/api/content/media/1/original');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(
      /^\/media\/[^?]+\?v=svcc-20260825-incident-1$/,
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('versions media URLs returned by the info endpoint', async () => {
    env.MEDIA_CACHE_VERSION = 'svcc-20260825-incident-1';

    const res = await get('/api/content/media/1/info');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.url).toMatch(/\?v=svcc-20260825-incident-1$/);
  });
});

describe('GET /api/content/redirects', () => {
  it('returns all active redirects', async () => {
    const res = await get('/api/content/redirects');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBe(4);
    expect(body.data[0]).toHaveProperty('fromPath');
    expect(body.data[0]).toHaveProperty('toPath');
    expect(body.data[0]).toHaveProperty('statusCode');
  });
});

describe('GET /api/content/config', () => {
  it('returns site config', async () => {
    const res = await get('/api/content/config');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.siteName).toBeDefined();
    expect(body.data.tagline).toBeDefined();
  });
});

describe('GET /api/content/schemas', () => {
  it('returns content type and block type schemas', async () => {
    const res = await get('/api/content/schemas');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.contentTypes.length).toBe(3);
    expect(body.data.blockTypes.length).toBe(12);
    expect(body.data.contentTypes[0]).toHaveProperty('fieldsSchema');
    expect(body.data.blockTypes[0]).toHaveProperty('fieldsSchema');
  });
});

// --- Content Search ---
describe('GET /api/content/search', () => {
  it('returns empty for short queries', async () => {
    const res = await get('/api/content/search?q=a');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);
  });

  it('finds published pages by title', async () => {
    const res = await get('/api/content/search?q=Home');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.meta.query).toBe('Home');
  });

  it('finds a published page by a term present only in its indexed body', async () => {
    const page = (await (await get('/api/content/pages/admissions')).json()).data;
    await indexPage(page.id, page.title, page.slug, 'quartzneedle', null);
    try {
      const res = await get('/api/content/search?q=quartzneedle');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.map((result: { id: number }) => result.id)).toEqual([page.id]);
    } finally {
      await deindexPage(page.id);
    }
  });

  it('respects limit parameter', async () => {
    const res = await get('/api/content/search?q=page&limit=2');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.length).toBeLessThanOrEqual(2);
  });
});

// --- SEO ---
describe('Content API SEO', () => {
  it('page response includes seo object', async () => {
    const res = await get('/api/content/pages/home');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.seo).toBeDefined();
    expect(body.data.seo).toHaveProperty('meta_title');
    expect(body.data.seo).toHaveProperty('meta_description');
    expect(body.data.seo).toHaveProperty('og_image');
    expect(body.data.seo).toHaveProperty('canonical_url');
    expect(body.data.seo).toHaveProperty('robots');
  });
});

// --- Sitemap ---
describe('GET /api/content/sitemap', () => {
  it('returns XML sitemap', async () => {
    const res = await get('/api/content/sitemap');
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('<?xml');
    expect(body).toContain('<urlset');
    expect(body).toContain('<url>');
    expect(body).toContain('<loc>');
  });
});

// --- ETag ---
describe('Content API ETag', () => {
  it('returns ETag header on GET', async () => {
    const res = await get('/api/content/pages/home');
    expect(res.status).toBe(200);
    expect(res.headers.get('ETag')).toBeTruthy();
  });

  it('returns 304 for matching If-None-Match', async () => {
    const res1 = await get('/api/content/pages/home');
    const etag = res1.headers.get('ETag');
    expect(etag).toBeTruthy();

    const res2 = await app.request('/api/content/pages/home', {
      headers: { 'If-None-Match': etag! },
    });
    expect(res2.status).toBe(304);
  });
});

// --- Preview API ---
describe('GET /api/content/preview/pages/:slug', () => {
  it('returns 401 without token', async () => {
    const res = await get('/api/content/preview/pages/home');
    expect(res.status).toBe(401);
  });

  it('rejects query-param token (security: prevents URL leakage)', async () => {
    const res = await get(`/api/content/preview/pages/home?token=${authToken}`);
    expect(res.status).toBe(401);
  });

  it('returns page data with valid token (Authorization header)', async () => {
    const res = await app.request('/api/content/preview/pages/home', {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.slug).toBe('home');
  });

  it('returns page data with valid preview cookie', async () => {
    const res = await app.request('/api/content/preview/pages/home', {
      method: 'GET',
      headers: { Cookie: `wolly_preview=${authToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.slug).toBe('home');
  });

  it('returns 404 for non-existent page', async () => {
    const res = await app.request('/api/content/preview/pages/does-not-exist', {
      method: 'GET',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status).toBe(404);
  });

  describe('locale disambiguation', () => {
    // Slugs are only unique per locale, so a slug can exist in several
    // locales at once. Preview must be able to target a specific one.
    beforeAll(async () => {
      const res = await adminJson('/pages', 'POST', {
        title: 'Accueil',
        slug: 'home',
        typeId: 1,
        status: 'draft',
        locale: 'fr',
      });
      expect(res.status).toBe(201);
    });

    function preview(path: string) {
      return app.request(`/api/content/preview/pages/${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${authToken}` },
      });
    }

    it('includes the page locale in the response', async () => {
      const res = await preview('home?locale=en');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.locale).toBe('en');
    });

    it('filters by ?locale= for slugs shared across locales', async () => {
      const res = await preview('home?locale=fr');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.locale).toBe('fr');
      expect(body.data.title).toBe('Accueil');
      expect(body.data.status).toBe('draft');
    });

    it('keeps slug-only matching when locale is omitted (back-compat)', async () => {
      const res = await preview('home');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.slug).toBe('home');
    });

    it('returns 404 when the slug does not exist in the requested locale', async () => {
      const res = await preview('home?locale=de');
      expect(res.status).toBe(404);
    });
  });
});

// --- Content API Tracking Scripts ---
describe('GET /api/content/tracking-scripts', () => {
  // Create test scripts via admin API first
  beforeAll(async () => {
    const headers = { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' };

    // Global head script
    await app.request('/api/admin/tracking-scripts', {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'GA4', code: '<script>ga4()</script>', position: 'head', scope: 'global', priority: 0 }),
    });

    // Global body script
    await app.request('/api/admin/tracking-scripts', {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'ChatWidget', code: '<script>chat()</script>', position: 'body', scope: 'global', priority: 10 }),
    });

    // Targeted script for admissions only
    await app.request('/api/admin/tracking-scripts', {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'AdmissionPixel', code: '<script>pixel()</script>', position: 'head', scope: 'targeted', targetPages: ['admissions'], priority: 5 }),
    });

    // Inactive script (should not appear)
    await app.request('/api/admin/tracking-scripts', {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'Inactive', code: '<script>nope()</script>', position: 'head', scope: 'global', isActive: false }),
    });
  });

  it('returns scripts grouped by position', async () => {
    const res = await get('/api/content/tracking-scripts');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveProperty('head');
    expect(body.data).toHaveProperty('body');
  });

  it('returns global scripts without page filter', async () => {
    const res = await get('/api/content/tracking-scripts');
    const body = await res.json();
    const headNames = body.data.head.map((s: any) => s.name);
    expect(headNames).toContain('GA4');
    expect(body.data.body.some((s: any) => s.name === 'ChatWidget')).toBe(true);
  });

  it('excludes inactive scripts', async () => {
    const res = await get('/api/content/tracking-scripts');
    const body = await res.json();
    const allNames = [...body.data.head, ...body.data.body].map((s: any) => s.name);
    expect(allNames).not.toContain('Inactive');
  });

  it('targeted script appears for matching page', async () => {
    const res = await get('/api/content/tracking-scripts?page=admissions');
    const body = await res.json();
    const headNames = body.data.head.map((s: any) => s.name);
    expect(headNames).toContain('AdmissionPixel');
  });

  it('targeted script does NOT appear for non-matching page', async () => {
    const res = await get('/api/content/tracking-scripts?page=about');
    const body = await res.json();
    const headNames = body.data.head.map((s: any) => s.name);
    expect(headNames).not.toContain('AdmissionPixel');
  });

  it('scripts are sorted by priority', async () => {
    const res = await get('/api/content/tracking-scripts?page=admissions');
    const body = await res.json();
    // GA4 (priority 0) should come before AdmissionPixel (priority 5)
    const headNames = body.data.head.map((s: any) => s.name);
    const ga4Idx = headNames.indexOf('GA4');
    const pixelIdx = headNames.indexOf('AdmissionPixel');
    expect(ga4Idx).toBeLessThan(pixelIdx);
  });
});
