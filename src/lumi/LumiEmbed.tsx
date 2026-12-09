import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { I18nProvider } from './i18n';
import LumiApp from './App';
import { useApp } from '../context/AppContext';
import type { Locale } from '../types';
import './index.css';

export function LumiEmbed() {
  const { settings, updateSettings } = useApp();
  const [syncKey, setSyncKey] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const frame = root?.parentElement;
    const nav = root?.closest('.app-viewport__main')?.querySelector('.bottom-nav');
    if (!root || !frame || !nav) return;

    // Browser layouts already reserve a band for the menu. Subtract only
    // the part it actually covers (including iPhone Home's fixed menu).
    const fitAboveNav = () => {
      const { top, height } = nav.getBoundingClientRect();
      const overlap = height ? Math.max(0, frame.getBoundingClientRect().bottom - top) : 0;
      root.style.setProperty('--lumi-nav-overlap', `${Math.ceil(overlap)}px`);
    };
    fitAboveNav();
    const observer = new ResizeObserver(fitAboveNav);
    observer.observe(frame);
    observer.observe(nav, { box: 'border-box' });
    window.addEventListener('resize', fitAboveNav);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fitAboveNav);
    };
  }, []);

  useEffect(() => {
    const onSynced = () => setSyncKey((k) => k + 1);
    window.addEventListener('tili-lumi-cloud-sync', onSynced);
    return () => window.removeEventListener('tili-lumi-cloud-sync', onSynced);
  }, []);

  const onLocaleChange = useCallback(
    (next: Locale) => {
      void updateSettings({ locale: next });
    },
    [updateSettings],
  );

  return (
    <div className="lumi-root" ref={rootRef}>
      <I18nProvider locale={settings.locale} onLocaleChange={onLocaleChange}>
        <LumiApp key={syncKey} />
      </I18nProvider>
    </div>
  );
}
