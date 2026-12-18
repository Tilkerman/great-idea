import { useEffect, useLayoutEffect, useRef } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { LumiHostProvider } from './lumi/LumiHost';
import { Onboarding } from './components/onboarding/Onboarding';
import { Header } from './components/layout/Header';
import { BottomNav } from './components/layout/BottomNav';
import { CalendarCanvas } from './components/calendar/CalendarCanvas';
import { TaskSheet } from './components/tasks/TaskSheet';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { AuthScreen } from './components/auth/AuthScreen';
import {
  SettingsHub,
  SettingsProfile,
  SettingsPassword,
  SettingsCalendar,
  SettingsAppearance,
  SettingsData,
  SettingsPrivacy,
  SettingsTransfer,
  SettingsAbout,
} from './components/settings/Settings';
import { SettingsStatistics } from './components/settings/SettingsStatistics';
import { SettingsInstall } from './components/settings/SettingsInstall';
import { SettingsNotifications } from './components/settings/SettingsNotifications';
import { SettingsSupport } from './components/settings/SettingsSupport';
import { SettingsFeedback } from './components/settings/SettingsFeedback';
import { useTaskReminders } from './hooks/useTaskReminders';
import { taskRemindersFullyOn } from './utils/reminderNoticeHint';
import { useOpenTaskFromNotification } from './hooks/useOpenTaskFromNotification';
import { useI18n } from './i18n/useI18n';
import { LumiEmbed } from './lumi/LumiEmbed';
import { persistUtmFromUrl, trackAppOpenOnce } from './utils/productAnalytics';
import { startAppMetrika } from './utils/yandexMetrika';
import { pingPushHello } from './utils/webPush';
import { useAppViewportHeight } from './hooks/useAppViewportHeight';
import { useDesktopLayoutClass } from './hooks/useDesktopLayoutClass';
import { useLayoutMode } from './hooks/useLayoutMode';
import { SideNav } from './components/layout/SideNav';
import { IosInstallBanner } from './components/pwa/IosInstallBanner';
import { CalendarCloudSyncBridge } from './components/sync/CalendarCloudSyncBridge';
import logoMark from './assets/logo-tili-header.png';

function DeleteConfirm() {
  const { pendingDelete, cancelDelete, confirmDelete } = useApp();
  const { t } = useI18n();
  if (!pendingDelete) return null;
  return (
    <ConfirmDialog
      title={t('deleteTitle')}
      message={pendingDelete.title
        ? t('deleteNamed', { title: pendingDelete.title })
        : t('deleteUnnamed')}
      confirmLabel={t('delete')}
      cancelLabel={t('cancel')}
      onCancel={cancelDelete}
      onConfirm={() => { void confirmDelete(); }}
    />
  );
}

function SettingsScreens({ screen }: { screen: string }) {
  switch (screen) {
    case 'settings':
      return <SettingsHub />;
    case 'settings-profile':
      return <SettingsProfile />;
    case 'settings-password':
      return <SettingsPassword />;
    case 'settings-calendar':
      return <SettingsCalendar />;
    case 'settings-appearance':
      return <SettingsAppearance />;
    case 'settings-data':
      return <SettingsData />;
    case 'settings-privacy':
      return <SettingsPrivacy />;
    case 'settings-transfer':
      return <SettingsTransfer />;
    case 'settings-stats':
      return <SettingsStatistics />;
    case 'settings-install':
      return <SettingsInstall />;
    case 'settings-notifications':
      return <SettingsNotifications />;
    case 'settings-about':
      return <SettingsAbout />;
    case 'settings-support':
      return <SettingsSupport />;
    case 'settings-feedback':
      return <SettingsFeedback />;
    default:
      return null;
  }
}

function AppRouter() {
  const { ready, screen, settings, tasks, sheetOpen, needsCloudLogin, openAuth, setScreen } = useApp();
  const { isDesktopLayout } = useLayoutMode();
  const settingsOverlayRef = useRef<HTMLDivElement>(null);
  useTaskReminders();
  useOpenTaskFromNotification();

  useLayoutEffect(() => {
    if (screen.startsWith('settings')) {
      settingsOverlayRef.current?.scrollTo({ top: 0, left: 0 });
    }
  }, [screen]);

  useLayoutEffect(() => {
    const onboarding = ready && screen === 'onboarding';
    document.documentElement.classList.toggle('is-onboarding', onboarding);
    return () => document.documentElement.classList.remove('is-onboarding');
  }, [ready, screen]);

  useEffect(() => {
    if (sheetOpen) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [sheetOpen]);

  useEffect(() => {
    if (!ready) return;
    persistUtmFromUrl();
    void pingPushHello();
    if (settings.analyticsEnabled) {
      startAppMetrika(true);
      trackAppOpenOnce(true, settings.locale);
    }
  }, [ready, settings.analyticsEnabled, settings.locale]);

  const { t } = useI18n();
  if (!ready) {
    return (
      <div className="app-viewport app-viewport--center">
        <div className="app-loading" role="status" aria-label={t('loading')}>
          <img className="app-loading__logo" src={logoMark} alt="" draggable={false} />
        </div>
      </div>
    );
  }

  if (screen === 'onboarding') {
    return (
      <div className="app-viewport app-viewport--onboarding">
        <Onboarding />
      </div>
    );
  }
  if (screen === 'auth') {
    return (
      <div className="app-viewport app-viewport--scroll app-viewport--auth">
        <AuthScreen />
      </div>
    );
  }

  const inSettings = screen.startsWith('settings');
  const showCalendar = screen === 'calendar';
  const showLumi = screen === 'lumi';

  return (
    <div
      className={[
        'app-viewport',
        isDesktopLayout && sheetOpen ? 'app-viewport--task-open' : '',
      ].filter(Boolean).join(' ')}
    >
      <SideNav />
      <div className="app-viewport__main">
        {showCalendar && (
          <div className={`app-shell${screen === 'calendar' ? '' : ' app-shell--off'}`}>
            <Header />
            <main className="app-shell__main">
              <CalendarCanvas />
            </main>
          </div>
        )}
        {showLumi && (
          <div className="app-shell app-shell--lumi">
            <main className="app-shell__main">
              <LumiEmbed />
            </main>
          </div>
        )}
        {inSettings && (
          <div ref={settingsOverlayRef} className="settings-overlay">
            <SettingsScreens screen={screen} />
          </div>
        )}
        <BottomNav />
      </div>
      {showCalendar && !sheetOpen && tasks.some((task) => task.reminderOffsetMinutes != null) && !taskRemindersFullyOn(settings) && (
        <aside className="cloud-reconnect" aria-label={t('devicePushOff')}>
          <span role="status">{t('devicePushOff')}</span>
          <button type="button" className="btn btn--primary" onClick={() => setScreen('settings-notifications')}>
            {t('devicePushOffAction')}
          </button>
        </aside>
      )}
      {needsCloudLogin && !sheetOpen && !inSettings && (
        <aside className="cloud-reconnect" aria-label={t('cloudSyncPaused')}>
          <span role="status">{t('cloudSyncPaused')}</span>
          <button type="button" className="btn btn--primary" onClick={() => openAuth('login', screen)}>
            {t('cloudSyncSignInAgain')}
          </button>
        </aside>
      )}
      <TaskSheet />
    </div>
  );
}

export default function App() {
  useAppViewportHeight();
  useDesktopLayoutClass();
  return (
    <AppProvider>
      <LumiHostProvider>
        <CalendarCloudSyncBridge />
        <IosInstallBanner />
        <AppRouter />
        <DeleteConfirm />
      </LumiHostProvider>
    </AppProvider>
  );
}
