import { tLocale } from '../i18n/catalog';
import type { Locale } from '../types';
import { tiliIconUrl } from './appIcons';
import { isAppleMobile, isStandaloneApp } from './pwaInstall';

export function reminderNoticeBody(locale: Locale) {
  return tLocale(locale, 'reminderBody');
}

export function notificationsSupported() {
  return typeof window !== 'undefined'
    && window.isSecureContext
    && 'Notification' in window;
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission;
}

/** iOS показывает системный запрос только из PWA на Домой и по HTTPS. */
export function notificationsBlockedReason(locale: Locale = 'ru'): string | null {
  if (!notificationsSupported()) {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return tLocale(locale, 'httpsNeeded');
    }
    return tLocale(locale, 'browserNoNotif');
  }
  if (isAppleMobile() && !isStandaloneApp()) {
    return tLocale(locale, 'iosHomeOnly');
  }
  return null;
}

function serviceWorkerReady(ms: number): Promise<ServiceWorkerRegistration | undefined> {
  const ready = navigator.serviceWorker?.ready;
  if (!ready) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(undefined), ms);
    ready.then(
      (reg) => {
        window.clearTimeout(timer);
        resolve(reg);
      },
      () => {
        window.clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  return Notification.requestPermission();
}

export async function showTiliNotification(title: string, body: string, tag = 'tili') {
  const icon = tiliIconUrl();
  const taskId = tag.startsWith('task-') ? tag.slice(5) : '';
  const options: NotificationOptions = {
    body,
    icon,
    badge: icon,
    tag,
    silent: false,
    data: { taskId },
  };
  const reg = await serviceWorkerReady(1500);
  if (reg?.showNotification) {
    try {
      await reg.showNotification(title, options);
      return;
    } catch {
      await reg.showNotification(title, { body, tag, data: { taskId } });
      return;
    }
  }
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    n.close();
    if (taskId) {
      window.dispatchEvent(new CustomEvent('tili-open-task', { detail: taskId }));
    }
  };
}
