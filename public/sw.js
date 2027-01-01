// Payment Desk Lightweight PWA Service Worker (v13 — cross-device badge & notification sync)
// No aggressive HTML caching (preserves Next.js SSR & auth isolation).
// Handles Web Push workflow notifications, exact launcher badge sync, and stale tray cleanup.

const CACHE_NAME = 'payment-desk-static-v13';

function syncAppBadge(count) {
  if (!self.navigator) return Promise.resolve();
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safeCount > 0) {
    if (typeof self.navigator.setAppBadge === 'function') {
      return Promise.resolve(self.navigator.setAppBadge(safeCount)).catch(() => { });
    }
  } else if (typeof self.navigator.clearAppBadge === 'function') {
    return Promise.resolve(self.navigator.clearAppBadge()).catch(() => { });
  }
  return Promise.resolve();
}

function notificationMatchesEntity(notif, entity) {
  const data = (notif && notif.data) || {};
  const targetUrl = String(data.action_url || data.url || '');
  if (entity.paymentItemId) {
    const id = String(entity.paymentItemId);
    if (String(data.paymentItemId || '') === id || targetUrl.includes(id)) {
      return true;
    }
  }
  if (entity.paymentRequestId) {
    const id = String(entity.paymentRequestId);
    if (String(data.paymentRequestId || '') === id || targetUrl.includes(id)) {
      return true;
    }
  }
  if (entity.vendorRequestId) {
    const id = String(entity.vendorRequestId);
    if (String(data.vendorRequestId || '') === id || targetUrl.includes(id)) {
      return true;
    }
  }
  return false;
}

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

// Web Push Notification Listener (ALWAYS calls showNotification — never silent pushes)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Payment Desk',
    body: 'You have a new payment workflow update.',
    url: '/',
    companyCode: 'INDFURN',
    priority: 'normal',
    actionLabel: 'Open Desk',
    tag: null,
    notificationId: null,
    paymentItemId: null,
    paymentRequestId: null,
    vendorRequestId: null,
    unreadCount: null,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      const rawUnread =
        parsed.unreadCount !== undefined && parsed.unreadCount !== null
          ? Number(parsed.unreadCount)
          : parsed.badgeCount !== undefined && parsed.badgeCount !== null
            ? Number(parsed.badgeCount)
            : NaN;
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
        notificationId:
          typeof parsed.notificationId === 'string' && parsed.notificationId.trim()
            ? parsed.notificationId.trim()
            : null,
        paymentItemId:
          typeof parsed.paymentItemId === 'string' && parsed.paymentItemId.trim()
            ? parsed.paymentItemId.trim()
            : null,
        paymentRequestId:
          typeof parsed.paymentRequestId === 'string' && parsed.paymentRequestId.trim()
            ? parsed.paymentRequestId.trim()
            : null,
        vendorRequestId:
          typeof parsed.vendorRequestId === 'string' && parsed.vendorRequestId.trim()
            ? parsed.vendorRequestId.trim()
            : null,
        unreadCount:
          Number.isFinite(rawUnread) && rawUnread >= 0
            ? Math.floor(rawUnread)
            : null,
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
  const tag = payload.tag || payload.notificationId || `payment-desk-${Date.now()}`;
  const actions = [
    { action: 'open', title: payload.actionLabel || 'Open Desk' },
    { action: 'dismiss', title: 'Dismiss' },
  ];

  // Close older OS notifications for the same item/request so prior stages never pile up
  const closeOlderTask =
    payload.paymentItemId || payload.paymentRequestId || payload.vendorRequestId
      ? self.registration
          .getNotifications()
          .then((existingNotifs) => {
            for (const n of existingNotifs) {
              if (tag && n.tag === tag) continue;
              if (
                notificationMatchesEntity(n, {
                  paymentItemId: payload.paymentItemId,
                  paymentRequestId: payload.paymentRequestId,
                  vendorRequestId: payload.vendorRequestId,
                })
              ) {
                n.close();
              }
            }
          })
          .catch(() => { })
      : Promise.resolve();

  const showTask = closeOlderTask.then(() =>
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon,
      badge,
      silent: false,
      data: {
        url: payload.url,
        action_url: payload.url,
        notificationId: payload.notificationId,
        paymentItemId: payload.paymentItemId,
        paymentRequestId: payload.paymentRequestId,
        vendorRequestId: payload.vendorRequestId,
      },
      tag,
      renotify: true,
      vibrate,
      requireInteraction: isUrgent,
      actions,
    })
  );

  const badgeTask =
    payload.unreadCount !== null ? syncAppBadge(payload.unreadCount) : Promise.resolve();

  event.waitUntil(Promise.all([showTask, badgeTask]));
});

// Notification Click Deep-Link Handler
self.addEventListener('notificationclick', (event) => {
  const clickedNotification = event.notification;
  const clickedTag = clickedNotification.tag || null;
  const clickedNotifId =
    clickedNotification.data && clickedNotification.data.notificationId
      ? String(clickedNotification.data.notificationId)
      : null;

  clickedNotification.close();

  const updateBadgeAfterClose = self.registration
    .getNotifications()
    .then((openNotifs) => {
      const remaining = openNotifs.filter((n) => {
        if (n === clickedNotification) return false;
        if (clickedTag && n.tag === clickedTag) return false;
        const nId =
          n.data && n.data.notificationId ? String(n.data.notificationId) : null;
        if (clickedNotifId && nId === clickedNotifId) return false;
        return true;
      });
      return syncAppBadge(remaining.length);
    })
    .catch(() => { });

  if (event.action === 'dismiss') {
    event.waitUntil(updateBadgeAfterClose);
    return;
  }

  const rawUrl =
    (clickedNotification.data &&
      (clickedNotification.data.action_url || clickedNotification.data.url)) ||
    '/';
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  const focusOrOpenTask = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clientList) => {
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
    });

  event.waitUntil(Promise.all([updateBadgeAfterClose, focusOrOpenTask]));
});

// Sync launcher badge & prune stale OS notifications from the tray
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') {
    return;
  }

  if (data.type === 'SYNC_NOTIFICATIONS') {
    const rawCount = Number(data.unreadCount);
    const unreadCount =
      Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
    const activeUnreadSet = new Set(
      Array.isArray(data.activeUnreadIds)
        ? data.activeUnreadIds.filter(Boolean).map(String)
        : []
    );

    event.waitUntil(
      Promise.all([
        self.registration
          .getNotifications()
          .then((notifs) => {
            for (const n of notifs) {
              if (unreadCount === 0) {
                n.close();
                continue;
              }
              const notifId =
                n.data && n.data.notificationId ? String(n.data.notificationId) : null;
              const tagId = n.tag ? String(n.tag) : null;
              const isStillActive =
                (notifId && activeUnreadSet.has(notifId)) ||
                (!notifId && tagId && activeUnreadSet.has(tagId));
              if (!isStillActive) {
                n.close();
              }
            }
          })
          .catch(() => { }),
        syncAppBadge(unreadCount),
      ])
    );
    return;
  }

  // Backward-compatible fallback for older tabs during rollout
  if (data.type === 'CLOSE_RESOLVED_NOTIFICATIONS') {
    event.waitUntil(
      self.registration
        .getNotifications()
        .then((notifs) => {
          for (const n of notifs) {
            if (data.clearAll) {
              n.close();
              continue;
            }
            if (
              notificationMatchesEntity(n, {
                paymentItemId: data.paymentItemId,
                paymentRequestId: data.paymentRequestId,
                vendorRequestId: data.vendorRequestId,
              })
            ) {
              n.close();
            }
          }

          if (data.clearAll) {
            return syncAppBadge(0);
          }
          return undefined;
        })
        .catch(() => { })
    );
  }
});
