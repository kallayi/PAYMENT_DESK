// Payment Desk Lightweight PWA Service Worker (v12 — reliable click-through on desktop)
// No aggressive HTML caching (preserves Next.js SSR & auth isolation).
// Handles Web Push workflow notifications and deep-link navigation.

const CACHE_NAME = 'payment-desk-static-v12';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  // Never intercept API, Supabase, auth, or HTML document requests
  if (
    url.hostname.includes('supabase') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/auth/') ||
    request.mode === 'navigate'
  ) {
    return;
  }

  // Only cache immutable Next static assets and icons
  if (
    url.pathname.startsWith('/_next/static/') ||
    /\.(?:png|jpg|jpeg|svg|webp|woff2|ico)$/i.test(url.pathname)
  ) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        })
        .catch(() => caches.match(request))
    );
  }
});

// Web Push Notification Listener
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Payment Desk',
    body: 'You have a new payment workflow update.',
    url: '/',
    companyCode: 'INDFURN',
    priority: 'normal',
    actionLabel: 'Open Desk',
    tag: null,
    badgeCount: 1,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      const parsedBadgeCount = Number(parsed.badgeCount);
      const parsedTitle = parsed.title || 'Payment Desk';
      const rawCompanyCode =
        typeof parsed.companyCode === 'string' && parsed.companyCode.trim()
          ? parsed.companyCode.trim().toUpperCase()
          : '';
      const resolvedCompanyCode = rawCompanyCode
        ? rawCompanyCode.includes('VINMORE')
          ? 'VINMORE'
          : 'INDFURN'
        : /\[VINMORE\]/i.test(parsedTitle)
          ? 'VINMORE'
          : 'INDFURN';

      payload = {
        title: parsedTitle,
        body: parsed.body || payload.body,
        url: parsed.action_url || parsed.url || '/',
        companyCode: resolvedCompanyCode,
        priority: parsed.priority === 'urgent' ? 'urgent' : 'normal',
        actionLabel:
          typeof parsed.actionLabel === 'string' && parsed.actionLabel.trim()
            ? parsed.actionLabel.trim()
            : 'Open Desk',
        tag:
          typeof parsed.tag === 'string' && parsed.tag.trim()
            ? parsed.tag.trim()
            : null,
        badgeCount:
          Number.isFinite(parsedBadgeCount) && parsedBadgeCount > 0
            ? Math.floor(parsedBadgeCount)
            : 1,
      };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const isUrgent = payload.priority === 'urgent';
  const isVinmore =
    String(payload.companyCode || '').toUpperCase().includes('VINMORE') ||
    /\[VINMORE\]/i.test(payload.title || '');
  const icon = isVinmore
    ? '/notif-icon-vinmore.png?v=2'
    : '/notif-icon-indfurn.png?v=2';
  const badge = isVinmore
    ? '/notif-badge-vinmore.png?v=1'
    : '/notif-badge-indfurn.png?v=1';
  const vibrate = isUrgent ? [300, 100, 300, 100, 300] : [180, 90, 180];
  const tag = payload.tag || `payment-desk-${Date.now()}`;
  const actions = [
    { action: 'open', title: payload.actionLabel || 'Open Desk' },
    { action: 'dismiss', title: 'Dismiss' },
  ];

  const tasks = [
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon,
      badge,
      silent: false,
      data: { url: payload.url, action_url: payload.url },
      tag,
      renotify: true,
      vibrate,
      requireInteraction: isUrgent,
      actions,
    }),
  ];

  if (
    self.navigator &&
    typeof self.navigator.setAppBadge === 'function'
  ) {
    tasks.push(
      Promise.resolve(self.navigator.setAppBadge(payload.badgeCount)).catch(() => { })
    );
  }

  event.waitUntil(Promise.all(tasks));
});

// Notification Click Deep-Link Handler
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') {
    return;
  }

  const rawUrl =
    (event.notification.data &&
      (event.notification.data.action_url || event.notification.data.url)) ||
    '/';
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) {
            // navigate() rejects for a tab this worker does not control.
            return client
              .navigate(targetUrl)
              .catch(() => self.clients.openWindow(targetUrl));
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

// Auto-close OS notifications when resolved directly inside the app
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'CLOSE_RESOLVED_NOTIFICATIONS') {
    return;
  }

  event.waitUntil(
    self.registration
      .getNotifications()
      .then((notifs) => {
        for (const n of notifs) {
          if (data.clearAll) {
            n.close();
            continue;
          }
          const targetUrl = String(
            (n.data && (n.data.action_url || n.data.url)) || ''
          );
          const matchesItem =
            data.paymentItemId && targetUrl.includes(String(data.paymentItemId));
          const matchesRequest =
            data.paymentRequestId &&
            targetUrl.includes(String(data.paymentRequestId));
          const matchesVendorRequest =
            data.vendorRequestId &&
            targetUrl.includes(String(data.vendorRequestId));
          if (matchesItem || matchesRequest || matchesVendorRequest) {
            n.close();
          }
        }

        if (
          data.clearAll &&
          self.navigator &&
          typeof self.navigator.clearAppBadge === 'function'
        ) {
          return Promise.resolve(self.navigator.clearAppBadge()).catch(() => { });
        }
        return undefined;
      })
      .catch(() => { })
  );
});
