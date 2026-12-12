import {browserHealth} from './browser-health.mjs';

// A responsive <picture> can cancel its previous image request when an existing
// document is resized. Measure each viewport on a fresh document instead, while
// keeping the same authenticated context and its network restrictions.
export async function withViewportPage(context, viewport, check) {
  const page = await context.newPage();
  let health;
  try {
    await page.setViewportSize(viewport);
    health = browserHealth(page);
    await check(page);
    health.assert();
  } finally {
    // Closing a page can legitimately cancel outstanding lazy resources. Those
    // teardown events must not be attributed to the next viewport's document.
    try { health?.dispose(); } finally { await page.close(); }
  }
}
