// オフラインで起動できるよう、アプリ本体を端末に保存しておく。
// アプリを更新したら VERSION を上げる（端末側に「更新があります」と表示される）。
const VERSION = '1.17.0';
// 旧アドレス（/pomera-tab/）の版と同じ場所に保存領域があるので、名前を分けて互いに消し合わないようにする
const CACHE = `pomnote-${VERSION}`;
const FONT_CACHE = 'pomera-tab-fonts';
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/db.js', 'js/text.js', 'js/sync.js', 'js/dict.js', 'js/proof.js', 'js/dictview.js', 'js/qr.js', 'js/print.js', 'js/speech.js', 'js/localfs.js', 'js/formats.js', 'js/bookview.js', 'js/notify.js', 'js/onedrive.js', 'js/androidfs.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('pomnote-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
  if (e.data === 'version') e.source.postMessage({ version: VERSION });
});

// 通知（新しい原稿のボタン・クリップ）を押したとき。開いている画面があればそれを使う
self.addEventListener('notificationclick', (e) => {
  const data = e.notification.data || {};
  const n = e.notification;
  const url = e.action === 'new' || e.action === 'memo' ? './?new=doc' : e.action === 'app' ? './' : data.url || './';
  e.notification.close();
  e.waitUntil((async () => {
    const target = new URL(url, self.registration.scope).href;
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = clients.find((c) => c.url.startsWith(self.registration.scope));
    if (open) {
      await open.focus();
      open.postMessage({ type: 'open', url: target });
    } else {
      await self.clients.openWindow(target);
    }
    // 留めておく通知は、押して消えたあとに出し直す
    if (data.clip || data.keep) {
      await self.registration.showNotification(n.title, {
        body: n.body, tag: n.tag, silent: true, requireInteraction: true,
        icon: n.icon, badge: n.badge, data, actions: n.actions,
      });
    }
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    if (url.pathname.includes('/dict/')) return; // 辞書は IndexedDB に取り込むので保存しない
    if (req.mode === 'navigate') {
      e.respondWith(caches.match('index.html').then((r) => r || fetch(req)));
      return;
    }
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
    return;
  }

  // Web フォントは一度読んだら端末に残す
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONT_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
  }
});
