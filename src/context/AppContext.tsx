import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AppScreen, AuthStart, GridClipboard, Task, TaskClipboard, UserSession, UserSettings, ZoomLevel,
} from '../types';
import { DEFAULT_SETTINGS } from '../constants/categories';
import {
  deleteTask,
  deleteTasks,
  getAllTasks,
  getSettings,
  saveSettings,
  saveTask,
  saveTasks,
  replaceAllTasks,
} from '../db';
import {
  getDateStrFromTask,
  getHourFromTask,
  getTasksInHour,
  MAX_TASKS_PER_HOUR,
  rebalanceHourTasks,
} from '../utils/hourSlot';
import { getWeekDays, isLockedCreateDay, toLocalDateString } from '../utils/date';
import { planRepeatSeries, taskBelongsToRepeat } from '../utils/taskRepeat';
import {
  buildPastedTasks,
  idsInDay,
  idsInHour,
  keepRepeatsWhenPasting,
} from '../utils/gridClipboard';
import { buildThreeWeekDemoTasks } from '../data/seedTasks';
import { WEEK_ZOOM_MAX, WEEK_ZOOM_MIN } from '../constants/weekZoom';
import { afterTaskDeleted, afterTaskWritten } from '../utils/wishTaskBridge';
import { notifyCalendarCloudDirty } from '../hooks/useCalendarCloudAutoSync';
import { collapseHourTitleClones } from '../utils/dedupeHourClones';
import { markCloudDataDirty } from '../utils/cloudSyncPending';
import { CLOUD_SESSION_CHECK, fetchCloudSession, isCloudAccountEnabled } from '../utils/accountApi';
import {
  markLocaleChosen,
  readLocaleChosenFlag,
  resolveLaunchLocale,
  setRuntimeLocale,
} from '../utils/appLocale';
import { setAnalyticsConsent, trackCalendarTask, trackOnboardingComplete } from '../utils/productAnalytics';
import { tLocale } from '../i18n/catalog';
import type { OnboardingFlowId } from '../constants/onboarding';

const ONBOARDING_KEY = 'tili-onboarding-done';
const MOBILE_ONBOARDING_KEY = 'tili-onboarding-mobile-done';
const DESKTOP_ONBOARDING_KEY = 'tili-onboarding-desktop-done';
const SESSION_KEY = 'tili-session';
const MAIN_TAB_KEY = 'tili-main-tab';

function isDesktopOnboarding() {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
}

function hasCompletedOnboardingForLayout() {
  const key = isDesktopOnboarding() ? DESKTOP_ONBOARDING_KEY : MOBILE_ONBOARDING_KEY;
  // People who completed the original, phone-only tour should not see it again
  // on mobile. They still receive the new desktop tour the first time on a wide screen.
  return localStorage.getItem(key) === '1'
    || (!isDesktopOnboarding() && localStorage.getItem(ONBOARDING_KEY) === '1');
}

function markOnboardingCompletedForLayout() {
  localStorage.setItem(isDesktopOnboarding() ? DESKTOP_ONBOARDING_KEY : MOBILE_ONBOARDING_KEY, '1');
  localStorage.setItem(ONBOARDING_KEY, '1');
}

function readMainTab(): 'calendar' | 'lumi' {
  try {
    return sessionStorage.getItem(MAIN_TAB_KEY) === 'lumi' ? 'lumi' : 'calendar';
  } catch {
    return 'calendar';
  }
}

function writeMainTab(tab: 'calendar' | 'lumi') {
  try {
    sessionStorage.setItem(MAIN_TAB_KEY, tab);
  } catch {
    /* private mode */
  }
}

interface AppContextValue {
  ready: boolean;
  screen: AppScreen;
  setScreen: (s: AppScreen) => void;
  /** Календарь или желания: куда возвращать из Настроек / Профиля. */
  mainTab: 'calendar' | 'lumi';
  zoom: ZoomLevel;
  setZoom: (z: ZoomLevel) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  weekZoom: number;
  setWeekZoom: (zoom: number) => void;
  weekZoomIn: () => void;
  weekZoomOut: () => void;
  focusDate: Date;
  setFocusDate: (d: Date) => void;
  selectedDay: Date | null;
  setSelectedDay: (d: Date | null) => void;
  tasks: Task[];
  refreshTasks: () => Promise<void>;
  upsertTask: (task: Task) => Promise<void>;
  saveHourSlot: (day: Date, hour: number, slotTasks: Task[]) => Promise<void>;
  placeTask: (task: Task, day: Date, hour: number) => Promise<'ok' | 'full' | 'past'>;
  placeTaskWithRepeat: (
    task: Task,
    day: Date,
    hour: number,
    weekdays?: number[] | null,
  ) => Promise<'ok' | 'full' | 'past'>;
  deleteTaskInHour: (task: Task) => Promise<void>;
  removeTask: (id: string) => Promise<void>;
  settings: UserSettings;
  updateSettings: (s: Partial<UserSettings>) => Promise<void>;
  session: UserSession;
  setSession: (s: UserSession, reconnect?: boolean) => void;
  needsCloudLogin: boolean;
  recoveringCloudAccount: boolean;
  authStart: AuthStart;
  setAuthStart: (s: AuthStart) => void;
  authBackScreen: AppScreen;
  editingTask: Task | null;
  setEditingTask: (t: Task | null) => void;
  sheetOpen: boolean;
  setSheetOpen: (v: boolean) => void;
  pendingDelete: Task | null;
  requestDelete: (task: Task) => void;
  cancelDelete: () => void;
  confirmDelete: () => Promise<void>;
  completeOnboarding: () => void;
  onboardingFlow: OnboardingFlowId;
  openOnboarding: (flow: OnboardingFlowId, returnTo?: AppScreen) => void;
  openAuth: (start: AuthStart, back?: AppScreen) => void;
  taskClipboard: TaskClipboard | null;
  copyTaskToClipboard: (data: TaskClipboard) => void;
  gridClipboard: GridClipboard | null;
  setGridClipboard: (clip: GridClipboard | null) => void;
  pasteGridClipboard: (
    target:
      | { kind: 'week'; focusDate: Date }
      | { kind: 'day'; day: Date }
      | { kind: 'hour'; day: Date; hour: number },
  ) => Promise<boolean>;
  loadDemoThreeWeeks: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

const ZOOM_ORDER: ZoomLevel[] = ['year', 'month', 'week', 'day'];

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [screen, setScreenState] = useState<AppScreen>('onboarding');
  const [onboardingFlow, setOnboardingFlow] = useState<OnboardingFlowId>('short');
  const onboardingReturnScreenRef = useRef<AppScreen | null>(null);
  const [mainTab, setMainTab] = useState<'calendar' | 'lumi'>(readMainTab);
  const setScreen = useCallback((s: AppScreen) => {
    setScreenState(s);
    if (s === 'calendar' || s === 'lumi') {
      setMainTab(s);
      writeMainTab(s);
    }
  }, []);

  const [zoom, setZoom] = useState<ZoomLevel>('week');
  const [weekZoom, setWeekZoom] = useState(WEEK_ZOOM_MIN);
  const [focusDate, setFocusDate] = useState(new Date());
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [settings, setSettingsState] = useState<UserSettings>(() => {
    const base: UserSettings = { ...DEFAULT_SETTINGS };
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('theme') === 'light') {
      base.theme = 'light';
    }
    return base;
  });
  const [session, setSessionState] = useState<UserSession>({ isGuest: true });
  const [rejectedCloudAccount, setRejectedCloudAccount] = useState('');
  const [recoveringCloudAccount, setRecoveringCloudAccount] = useState(false);
  const needsCloudLogin = !session.isGuest && !!rejectedCloudAccount
    && rejectedCloudAccount === session.email?.trim().toLowerCase();
  const setSession = useCallback((next: UserSession, reconnect = false) => {
    setRecoveringCloudAccount(reconnect);
    setRejectedCloudAccount('');
    setSessionState(next);
  }, []);
  const [authStart, setAuthStart] = useState<AuthStart>('choice');
  const [authBackScreen, setAuthBackScreen] = useState<AppScreen>('calendar');
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Task | null>(null);
  const [taskClipboard, setTaskClipboard] = useState<TaskClipboard | null>(null);
  const [gridClipboard, setGridClipboard] = useState<GridClipboard | null>(null);

  const refreshTasks = useCallback(async () => {
    setTasks(await getAllTasks());
  }, []);

  useEffect(() => {
    const listener = (event: Event) => {
      const { email, authorized } = (event as CustomEvent<{ email: string; authorized: boolean }>).detail;
      setRejectedCloudAccount((current) => !authorized ? email : current === email ? '' : current);
    };
    window.addEventListener(CLOUD_SESSION_CHECK, listener);
    return () => window.removeEventListener(CLOUD_SESSION_CHECK, listener);
  }, []);

  useEffect(() => {
    let finished = false;

    const openLocalScreen = () => {
      const onboardingDone = hasCompletedOnboardingForLayout();
      setScreen(onboardingDone ? readMainTab() : 'onboarding');
    };

    const watchdog = window.setTimeout(() => {
      if (!finished) {
        console.warn('TiLi init exceeded deadline — showing UI anyway');
        // Without this, a hung cloud session left the initial screen = onboarding
        // and users saw the welcome tour again whenever the API was offline.
        openLocalScreen();
        setReady(true);
      }
    }, 12_000);

    (async () => {
      try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('seed') === 'demo3') {
        await replaceAllTasks(buildThreeWeekDemoTasks());
        params.delete('seed');
        const q = params.toString();
        const next = `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', next);
      }
      let s = await getSettings();
      const migrated = localStorage.getItem('tili-analytics-on-by-default');
      if (migrated !== '1') {
        s = { ...s, analyticsEnabled: true };
        setAnalyticsConsent(true);
        await saveSettings(s);
        localStorage.setItem('tili-analytics-on-by-default', '1');
      }
      const resolved = resolveLaunchLocale({
        stored: s.locale,
        localeChosen: readLocaleChosenFlag(),
        search: window.location.search,
        navigatorLanguage: navigator.language,
      });
      if (resolved !== s.locale) {
        s = { ...s, locale: resolved };
        await saveSettings(s);
      }
      markLocaleChosen();
      setRuntimeLocale(s.locale);
      const launch = new URLSearchParams(window.location.search);
      let launchUrlDirty = false;
      if (launch.get('open') === 'lumi') {
        writeMainTab('lumi');
        launch.delete('open');
        launchUrlDirty = true;
      }
      if (launch.get('theme') === 'light') {
        if (s.theme !== 'light') {
          s = { ...s, theme: 'light' };
          await saveSettings(s);
        }
        launch.delete('theme');
        launchUrlDirty = true;
      }
      if (launchUrlDirty) {
        const q = launch.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`);
      }
      setSettingsState(s);
      await refreshTasks();
      const savedSession = localStorage.getItem(SESSION_KEY);
      let parsedSession: UserSession | null = null;
      if (savedSession) {
        try {
          parsedSession = JSON.parse(savedSession) as UserSession;
          setSession(parsedSession);
        } catch {
          /* ignore */
        }
      }
      const collapsed = collapseHourTitleClones(await getAllTasks());
      if (collapsed.removedIds.length > 0) {
        await replaceAllTasks(collapsed.tasks);
        await refreshTasks();
        if (parsedSession?.email) markCloudDataDirty('calendar', parsedSession.email);
        notifyCalendarCloudDirty();
      }
      // Decide calendar vs tour from localStorage BEFORE waiting on the API.
      // cloudFetch tries several hosts × 8s; a dead VPS used to outrun the
      // watchdog and leave the welcome screen up as if onboarding never finished.
      openLocalScreen();
      finished = true;
      window.clearTimeout(watchdog);
      setReady(true);
      if (isCloudAccountEnabled()) {
        void fetchCloudSession(parsedSession?.isGuest ? undefined : parsedSession?.email).then((cloudSession) => {
          if (cloudSession) setSession(cloudSession);
        });
      }
      } catch (err) {
        console.error('TiLi init failed', err);
        openLocalScreen();
        finished = true;
        window.clearTimeout(watchdog);
        setReady(true);
      }
    })();

    return () => {
      finished = true;
      window.clearTimeout(watchdog);
    };
  }, [refreshTasks, setScreen, setSession]);

  const zoomIn = useCallback(() => {
    setZoom((z) => {
      const i = ZOOM_ORDER.indexOf(z);
      return ZOOM_ORDER[Math.min(i + 1, ZOOM_ORDER.length - 1)] ?? z;
    });
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => {
      const i = ZOOM_ORDER.indexOf(z);
      return ZOOM_ORDER[Math.max(i - 1, 0)] ?? z;
    });
  }, []);

  const weekZoomIn = useCallback(() => {
    setWeekZoom((w) => Math.min(w + 0.1, WEEK_ZOOM_MAX));
  }, []);

  const weekZoomOut = useCallback(() => {
    setWeekZoom((w) => Math.max(w - 0.1, WEEK_ZOOM_MIN));
    setZoom((z) => (z === 'day' ? 'week' : z));
  }, []);

  useEffect(() => {
    if (zoom === 'day') setWeekZoom(WEEK_ZOOM_MAX);
    if (zoom === 'month' || zoom === 'year') setWeekZoom(WEEK_ZOOM_MIN);
  }, [zoom]);

  const upsertTask = useCallback(async (task: Task) => {
    await saveTask({ ...task, updatedAt: new Date().toISOString() });
    await afterTaskWritten(task);
    await refreshTasks();
    notifyCalendarCloudDirty();
  }, [refreshTasks]);

  const saveHourSlot = useCallback(async (day: Date, hour: number, slotTasks: Task[]) => {
    const rebalanced = rebalanceHourTasks(day, hour, slotTasks);
    await saveTasks(rebalanced);
    await refreshTasks();
    notifyCalendarCloudDirty();
  }, [refreshTasks]);

  const placeTask = useCallback(async (task: Task, day: Date, hour: number): Promise<'ok' | 'full' | 'past'> => {
    const all = await getAllTasks();
    const newDateStr = toLocalDateString(day);
    const existing = all.find((t) => t.id === task.id);
    if (isLockedCreateDay(day) && (!existing || getDateStrFromTask(existing) !== newDateStr)) {
      return 'past';
    }
    const same = Boolean(
      existing
      && getDateStrFromTask(existing) === newDateStr
      && getHourFromTask(existing) === hour,
    );
    const others = getTasksInHour(all, newDateStr, hour).filter((t) => t.id !== task.id);
    if (!same && others.length >= MAX_TASKS_PER_HOUR) return 'full';

    if (existing && !same) {
      const oldDateStr = getDateStrFromTask(existing);
      const oldHour = getHourFromTask(existing);
      const remaining = getTasksInHour(all, oldDateStr, oldHour).filter((t) => t.id !== task.id);
      const oldDay = new Date(existing.startAt);
      oldDay.setHours(0, 0, 0, 0);
      if (remaining.length > 0) {
        await saveTasks(rebalanceHourTasks(oldDay, oldHour, remaining));
      }
    }

    const merged = same
      ? getTasksInHour(all, newDateStr, hour).map((t) => (t.id === task.id ? task : t))
      : [...others, task];
    await saveTasks(rebalanceHourTasks(day, hour, merged));
    await afterTaskWritten(task);
    await refreshTasks();
    trackCalendarTask(settings.analyticsEnabled, {
      isNew: !existing,
      completed: task.status === 'completed',
      category: task.category,
    });
    notifyCalendarCloudDirty();
    return 'ok';
  }, [refreshTasks, settings.analyticsEnabled]);

  const placeTaskWithRepeat = useCallback(async (
    task: Task,
    day: Date,
    hour: number,
    weekdays?: number[] | null,
  ): Promise<'ok' | 'full' | 'past'> => {
    const all = await getAllTasks();
    const newDateStr = toLocalDateString(day);
    const existing = all.find((t) => t.id === task.id);
    if (isLockedCreateDay(day) && (!existing || getDateStrFromTask(existing) !== newDateStr)) {
      return 'past';
    }
    const same = Boolean(
      existing
      && getDateStrFromTask(existing) === newDateStr
      && getHourFromTask(existing) === hour,
    );
    const others = getTasksInHour(all, newDateStr, hour).filter((t) => t.id !== task.id);
    if (!same && others.length >= MAX_TASKS_PER_HOUR) return 'full';

    const start = new Date(day);
    start.setHours(hour, 0, 0, 0);
    const origin: Task = {
      ...task,
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    };
    const plan = planRepeatSeries({
      tasks: all,
      origin,
      hour,
      weekdays: weekdays ?? task.repeatWeekdays,
    });
    const deleteSet = new Set(plan.deleteIds);
    const upsertById = new Map(plan.upsert.map((row) => [row.id, row]));
    const working = [
      ...all.filter((row) => !deleteSet.has(row.id)).map((row) => upsertById.get(row.id) ?? row),
      ...plan.upsert.filter((row) => !all.some((x) => x.id === row.id) && !deleteSet.has(row.id)),
    ];

    const hoursToSave = new Map<string, { day: Date; hour: number }>();
    const mark = (row: Task | undefined) => {
      if (!row?.startAt) return;
      const slotDay = new Date(row.startAt);
      const slotHour = slotDay.getHours();
      slotDay.setHours(0, 0, 0, 0);
      hoursToSave.set(`${toLocalDateString(slotDay)}-${slotHour}`, { day: slotDay, hour: slotHour });
    };
    mark(origin);
    if (existing) mark(existing);
    for (const row of plan.upsert) mark(row);
    for (const id of plan.deleteIds) mark(all.find((row) => row.id === id));

    const toSave: Task[] = [];
    for (const slot of hoursToSave.values()) {
      const dateStr = toLocalDateString(slot.day);
      toSave.push(...rebalanceHourTasks(slot.day, slot.hour, getTasksInHour(working, dateStr, slot.hour)));
    }

    if (plan.deleteIds.length > 0) {
      const removed = all.filter((row) => deleteSet.has(row.id));
      await deleteTasks(plan.deleteIds);
      for (const row of removed) await afterTaskDeleted(row);
    }
    if (toSave.length > 0) await saveTasks(toSave);
    const written = toSave.find((row) => row.id === task.id) ?? origin;
    await afterTaskWritten(written);
    await refreshTasks();
    trackCalendarTask(settings.analyticsEnabled, {
      isNew: !existing,
      completed: task.status === 'completed',
      category: task.category,
    });
    notifyCalendarCloudDirty();
    return 'ok';
  }, [refreshTasks, settings.analyticsEnabled]);

  const deleteTaskInHour = useCallback(async (task: Task) => {
    const day = new Date(task.startAt);
    const hour = getHourFromTask(task);
    const dateStr = getDateStrFromTask(task);
    const remaining = getTasksInHour(await getAllTasks(), dateStr, hour)
      .filter((t) => t.id !== task.id);
    await deleteTask(task.id);
    await afterTaskDeleted(task);
    if (remaining.length > 0) {
      await saveTasks(rebalanceHourTasks(day, hour, remaining));
    }
    await refreshTasks();
    notifyCalendarCloudDirty();
  }, [refreshTasks]);

  const requestDelete = useCallback((task: Task) => {
    setPendingDelete(task);
  }, []);

  const cancelDelete = useCallback(() => {
    setPendingDelete(null);
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    const task = pendingDelete;
    setPendingDelete(null);
    setSheetOpen(false);
    setEditingTask(null);
    await deleteTaskInHour(task);
  }, [pendingDelete, deleteTaskInHour]);

  const removeTask = useCallback(async (id: string) => {
    const task = (await getAllTasks()).find((row) => row.id === id);
    await deleteTask(id);
    if (task) await afterTaskDeleted(task);
    await refreshTasks();
    notifyCalendarCloudDirty();
  }, [refreshTasks]);

  const updateSettings = useCallback(async (partial: Partial<UserSettings>) => {
    const next = { ...settings, ...partial };
    if (partial.locale) {
      markLocaleChosen();
      setRuntimeLocale(next.locale);
    }
    setSettingsState(next);
    await saveSettings(next);
  }, [settings]);

  const openOnboarding = useCallback((flow: OnboardingFlowId, returnTo?: AppScreen) => {
    setOnboardingFlow(flow);
    onboardingReturnScreenRef.current = returnTo ?? null;
    setScreenState('onboarding');
  }, []);

  const completeOnboarding = useCallback(() => {
    markOnboardingCompletedForLayout();
    trackOnboardingComplete(settings.analyticsEnabled, settings.locale);
    const back = onboardingReturnScreenRef.current;
    onboardingReturnScreenRef.current = null;
    setScreen(back ?? readMainTab());
  }, [setScreen, settings.analyticsEnabled, settings.locale]);

  const openAuth = useCallback((start: AuthStart, back: AppScreen = 'calendar') => {
    markOnboardingCompletedForLayout();
    setAuthStart(start);
    setAuthBackScreen(back);
    setScreen('auth');
  }, [setScreen]);

  const copyTaskToClipboard = useCallback((data: TaskClipboard) => {
    setTaskClipboard(data);
  }, []);

  const pasteGridClipboard = useCallback(async (
    target:
      | { kind: 'week'; focusDate: Date }
      | { kind: 'day'; day: Date }
      | { kind: 'hour'; day: Date; hour: number },
  ): Promise<boolean> => {
    if (!gridClipboard || gridClipboard.items.length === 0) return false;
    const weekStartsOn = settings.weekStartsOn;
    try {
      if (target.kind === 'week') {
        const days = getWeekDays(target.focusDate, weekStartsOn);
        const liveDates = new Set(days.filter((d) => !isLockedCreateDay(d)).map(toLocalDateString));
        if (liveDates.size === 0) return false;
        const drafted = buildPastedTasks(
          gridClipboard,
          { kind: 'week', focusDate: target.focusDate, weekStartsOn },
        ).filter((task) => liveDates.has(toLocalDateString(new Date(task.startAt))));
        const all = await getAllTasks();
        const onLive = all.filter((task) => liveDates.has(toLocalDateString(new Date(task.startAt))));
        const { incoming } = keepRepeatsWhenPasting(onLive, drafted);
        const removeRows = onLive.filter((task) => !taskBelongsToRepeat(task));
        if (incoming.length === 0 && removeRows.length === 0) return false;
        const removeIds = removeRows.map((task) => task.id);
        for (const row of removeRows) await afterTaskDeleted(row);
        await deleteTasks(removeIds);
        await saveTasks(incoming);
        await refreshTasks();
        notifyCalendarCloudDirty();
        return true;
      }
      if (isLockedCreateDay(target.day)) return false;
      const drafted = buildPastedTasks(gridClipboard, { ...target, weekStartsOn });
      const all = await getAllTasks();
      const removeIdsRaw = target.kind === 'day'
        ? idsInDay(all, target.day)
        : idsInHour(all, target.day, target.hour);
      const onTarget = all.filter((task) => removeIdsRaw.includes(task.id));
      const { incoming } = keepRepeatsWhenPasting(onTarget, drafted);
      const removeRows = onTarget.filter((task) => !taskBelongsToRepeat(task));
      if (incoming.length === 0 && removeRows.length === 0) return false;
      const removeIds = removeRows.map((task) => task.id);
      for (const row of removeRows) await afterTaskDeleted(row);
      await deleteTasks(removeIds);
      await saveTasks(incoming);
      await refreshTasks();
      notifyCalendarCloudDirty();
      return true;
    } catch (err) {
      console.warn('[paste]', err);
      return false;
    }
  }, [gridClipboard, refreshTasks, settings.weekStartsOn]);

  const loadDemoThreeWeeks = useCallback(async () => {
    await replaceAllTasks(buildThreeWeekDemoTasks());
    await refreshTasks();
    notifyCalendarCloudDirty();
  }, [refreshTasks]);

  useEffect(() => {
    if (!ready) return;
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }, [session, ready]);

  useEffect(() => {
    if (!ready) return;
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');

    if (screen === 'onboarding') {
      root.dataset.theme = 'light';
      root.style.colorScheme = 'light';
      if (meta) meta.setAttribute('content', '#ffffff');
      root.lang = settings.locale;
      document.title = tLocale(settings.locale, 'headerLogoAlt');
      setRuntimeLocale(settings.locale);
      return;
    }

    root.style.colorScheme = '';
    const fromOpen = new URLSearchParams(window.location.search).get('theme') === 'light';
    const theme = fromOpen ? 'light' : settings.theme;
    if (theme === 'dark') root.dataset.theme = 'dark';
    else if (theme === 'light') root.dataset.theme = 'light';
    else {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = prefersDark ? 'dark' : 'light';
    }
    if (meta) meta.setAttribute('content', root.dataset.theme === 'dark' ? '#0f1117' : '#ffffff');
    root.lang = settings.locale;
    document.title = tLocale(settings.locale, 'headerLogoAlt');
    setRuntimeLocale(settings.locale);
  }, [ready, screen, settings.theme, settings.locale]);

  const value = useMemo(
    () => ({
      ready,
      screen,
      setScreen,
      mainTab,
      zoom,
      setZoom,
      zoomIn,
      zoomOut,
      weekZoom,
      setWeekZoom,
      weekZoomIn,
      weekZoomOut,
      focusDate,
      setFocusDate,
      selectedDay,
      setSelectedDay,
      tasks,
      refreshTasks,
      upsertTask,
      saveHourSlot,
      placeTask,
      placeTaskWithRepeat,
      deleteTaskInHour,
      removeTask,
      settings,
      updateSettings,
      session,
      setSession,
      needsCloudLogin,
      recoveringCloudAccount,
      authStart,
      setAuthStart,
      authBackScreen,
      editingTask,
      setEditingTask,
      sheetOpen,
      setSheetOpen,
      pendingDelete,
      requestDelete,
      cancelDelete,
      confirmDelete,
      completeOnboarding,
      onboardingFlow,
      openOnboarding,
      openAuth,
      taskClipboard,
      copyTaskToClipboard,
      gridClipboard,
      setGridClipboard,
      pasteGridClipboard,
      loadDemoThreeWeeks,
    }),
    [
      ready, screen, mainTab, setScreen, zoom, zoomIn, zoomOut, weekZoom, setWeekZoom, weekZoomIn, weekZoomOut,
      focusDate, selectedDay, tasks,
      refreshTasks, upsertTask, saveHourSlot, placeTask, placeTaskWithRepeat, deleteTaskInHour, removeTask, settings, updateSettings,
      session, setSession, needsCloudLogin, recoveringCloudAccount, authStart, authBackScreen, editingTask, sheetOpen, pendingDelete, requestDelete, cancelDelete, confirmDelete, completeOnboarding, onboardingFlow, openOnboarding, openAuth, taskClipboard, copyTaskToClipboard, gridClipboard, pasteGridClipboard, loadDemoThreeWeeks,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside provider');
  return ctx;
}
