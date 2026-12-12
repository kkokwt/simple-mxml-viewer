/// <reference lib="webworker" />
// オフラインで動かすための service worker と、Android の「共有」から受け取る窓口
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

self.skipWaiting();
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// 楽器の音のサンプル（ピアノ・ドラムは smpldsnds、その他の楽器は gleitz の soundfont）。
// 初回に鳴らしたときに取ってきて、以後は端末から読む
registerRoute(
  ({ url }) => url.hostname === 'smpldsnds.github.io' || url.hostname === 'gleitz.github.io',
  new CacheFirst({ cacheName: 'instrument-samples', plugins: [new CacheableResponsePlugin({ statuses: [0, 200] })] }),
);

function putInbox(files: File[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('musicxml-viewer', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { autoIncrement: true });
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const t = req.result.transaction('inbox', 'readwrite');
      for (const f of files) t.objectStore('inbox').add(f);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    };
  });
}

// manifest の share_target が POST してくる
registerRoute(
  ({ url, request }) => request.method === 'POST' && url.pathname.endsWith('/share'),
  async ({ request }) => {
    const form = await request.formData();
    const files = form.getAll('score').filter((f): f is File => f instanceof File);
    await putInbox(files);
    return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
  },
  'POST',
);
