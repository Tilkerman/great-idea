import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Task } from '../types';
import { isLockedCreateDay, localDateFromYmd } from '../utils/date';
import {
  getDateStrFromTask,
  getHourFromTask,
  getTasksInHour,
  MAX_TASKS_PER_HOUR,
} from '../utils/hourSlot';

export type TaskDragArm = {
  task: Task;
  pointerId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

export type TaskDropHover = {
  dateStr: string;
  hour: number;
  ok: boolean;
};

type DragSession = TaskDragArm & {
  pointerX: number;
  pointerY: number;
};

const EDGE_PX = 44;
const SCROLL_STEP = 14;

function slotFromPoint(x: number, y: number): { dateStr: string; hour: number } | null {
  const hit = document.elementFromPoint(x, y);
  const slot = hit?.closest?.('[data-drop-date][data-drop-hour]') as HTMLElement | null;
  if (!slot) return null;
  const dateStr = slot.dataset.dropDate;
  const hour = Number(slot.dataset.dropHour);
  if (!dateStr || !Number.isInteger(hour)) return null;
  return { dateStr, hour };
}

function canDropTask(task: Task, tasks: Task[], dateStr: string, hour: number): boolean {
  const day = localDateFromYmd(dateStr);
  const same = getDateStrFromTask(task) === dateStr && getHourFromTask(task) === hour;
  if (same) return true;
  if (isLockedCreateDay(day) && getDateStrFromTask(task) !== dateStr) return false;
  const others = getTasksInHour(tasks, dateStr, hour).filter((row) => row.id !== task.id);
  return others.length < MAX_TASKS_PER_HOUR;
}

export function useWeekTaskDrag({
  enabled,
  pinching,
  tasks,
  scrollerRef,
  placeTask,
}: {
  enabled: boolean;
  pinching: boolean;
  tasks: Task[];
  scrollerRef: RefObject<HTMLElement | null>;
  placeTask: (task: Task, day: Date, hour: number) => Promise<'ok' | 'full' | 'past'>;
}) {
  const [session, setSession] = useState<DragSession | null>(null);
  const [hover, setHover] = useState<TaskDropHover | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const hoverRef = useRef<TaskDropHover | null>(null);
  const tasksRef = useRef(tasks);
  const placeRef = useRef(placeTask);
  const scrollRaf = useRef<number | null>(null);
  tasksRef.current = tasks;
  placeRef.current = placeTask;
  sessionRef.current = session;
  hoverRef.current = hover;

  const stopScroll = () => {
    if (scrollRaf.current !== null) {
      cancelAnimationFrame(scrollRaf.current);
      scrollRaf.current = null;
    }
  };

  const clearDrag = useCallback(() => {
    stopScroll();
    sessionRef.current = null;
    hoverRef.current = null;
    setSession(null);
    setHover(null);
  }, []);

  const updateHover = useCallback((next: DragSession) => {
    const ghostX = next.pointerX - next.offsetX + next.width / 2;
    const ghostY = next.pointerY - next.offsetY + next.height / 2;
    const slot = slotFromPoint(ghostX, ghostY);
    if (!slot) {
      hoverRef.current = null;
      setHover(null);
      return;
    }
    const ok = canDropTask(next.task, tasksRef.current, slot.dateStr, slot.hour);
    const hoverNext = { ...slot, ok };
    hoverRef.current = hoverNext;
    setHover(hoverNext);
  }, []);

  const tickScroll = useCallback(() => {
    scrollRaf.current = null;
    const current = sessionRef.current;
    const scroller = scrollerRef.current;
    if (!current || !scroller) return;
    const rect = scroller.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    if (current.pointerY < rect.top + EDGE_PX) dy = -SCROLL_STEP;
    else if (current.pointerY > rect.bottom - EDGE_PX) dy = SCROLL_STEP;
    if (current.pointerX < rect.left + EDGE_PX) dx = -SCROLL_STEP;
    else if (current.pointerX > rect.right - EDGE_PX) dx = SCROLL_STEP;
    if (dx !== 0 || dy !== 0) {
      scroller.scrollTop += dy;
      scroller.scrollLeft += dx;
      updateHover(current);
      scrollRaf.current = requestAnimationFrame(tickScroll);
    }
  }, [scrollerRef, updateHover]);

  const armDrag = useCallback((arm: TaskDragArm) => {
    if (!enabled) return;
    const next: DragSession = { ...arm, pointerX: arm.x, pointerY: arm.y };
    sessionRef.current = next;
    setSession(next);
    updateHover(next);
  }, [enabled, updateHover]);

  const dragActive = Boolean(session);

  useEffect(() => {
    if (!dragActive) return;

    const onMove = (event: PointerEvent) => {
      const current = sessionRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      event.preventDefault();
      const next = { ...current, pointerX: event.clientX, pointerY: event.clientY };
      sessionRef.current = next;
      setSession(next);
      updateHover(next);
      if (scrollRaf.current === null) scrollRaf.current = requestAnimationFrame(tickScroll);
    };

    const finish = async (event: PointerEvent) => {
      const current = sessionRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const target = hoverRef.current;
      const task = current.task;
      clearDrag();
      if (!target || !target.ok) return;
      const same = getDateStrFromTask(task) === target.dateStr && getHourFromTask(task) === target.hour;
      if (same) return;
      await placeRef.current(task, localDateFromYmd(target.dateStr), target.hour);
    };

    const onUp = (event: PointerEvent) => {
      void finish(event);
    };

    const onCancel = (event: PointerEvent) => {
      const current = sessionRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      clearDrag();
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length >= 2) clearDrag();
    };

    window.addEventListener('pointermove', onMove, { passive: false, capture: true });
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('touchstart', onTouchStart);
      stopScroll();
    };
  }, [dragActive, clearDrag, tickScroll, updateHover]);

  useEffect(() => {
    if (pinching || !enabled) clearDrag();
  }, [pinching, enabled, clearDrag]);

  return {
    armDrag,
    draggingId: session?.task.id ?? null,
    hover,
    ghost: session
      ? {
          task: session.task,
          left: session.pointerX - session.offsetX,
          top: session.pointerY - session.offsetY,
          width: session.width,
          height: session.height,
        }
      : null,
  };
}
