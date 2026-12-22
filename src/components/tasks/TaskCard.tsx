import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Task, TaskCategory } from '../../types';
import { CATEGORY_META } from '../../constants/categories';
import { useI18n } from '../../i18n/useI18n';
import './TaskCard.css';

const HOLD_MS = 260;
const DRAG_HOLD_MS = 400;
const DRAG_SLOP = 8;
const AXIS_X = 10;
const AXIS_Y = 12;

function swipeCommitPx(width: number) {
  if (width <= 0) return 56;
  return Math.round(Math.min(Math.max(width * 0.38, 40), width * 0.72));
}

function clearTextSelection() {
  window.getSelection()?.removeAllRanges();
}

function ImportantIcon() {
  return <span className="task-card__important-dot" aria-hidden />;
}

function ReminderIcon() {
  return (
    <svg className="task-card__mark-svg" viewBox="0 0 24 24" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        strokeLinecap="round"
        d="M6.2 16.8h11.6c.55 0 .85-.62.5-1.07l-1.35-1.75V11c0-2.55-1.7-4.72-4.15-5.4V4.55a1.8 1.8 0 0 0-3.6 0v1.05C6.75 6.28 5.05 8.45 5.05 11v2.98L3.7 15.73c-.35.45-.05 1.07.5 1.07Z"
      />
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        d="M10 19.15a2 2 0 0 0 4 0"
      />
    </svg>
  );
}

interface TaskCardProps {
  task: Task;
  compact?: boolean;
  slot?: boolean;
  density?: 'single' | 'double' | 'triple' | 'quad';
  onClick?: () => void;
  onComplete?: () => void;
  /** Свайп влево возвращает завершённое дело в активные. */
  onRestore?: () => void;
  onDelete?: () => void;
  showBadge?: boolean;
  showTitle?: boolean;
  showDesc?: boolean;
  /** Свайп вправо — завершить; влево — вернуть (если уже завершено). */
  swipeComplete?: boolean;
  /** Удержание на месте начинает перенос в другой час. */
  dragEnabled?: boolean;
  dragSource?: boolean;
  onDragArm?: (payload: {
    pointerId: number;
    x: number;
    y: number;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
  }) => void;
}

export function TaskCard({
  task,
  compact,
  slot,
  density = 'single',
  onClick,
  onComplete,
  onRestore,
  onDelete,
  showBadge = true,
  showTitle = true,
  showDesc: showDescProp = true,
  swipeComplete = false,
  dragEnabled = false,
  dragSource = false,
  onDragArm,
}: TaskCardProps) {
  const { t } = useI18n();
  const meta = CATEGORY_META[task.category];
  const completed = task.status === 'completed';
  const canSwipeComplete = Boolean(swipeComplete && onComplete && !completed);
  const canSwipeRestore = Boolean(swipeComplete && onRestore && completed);
  const canSwipe = canSwipeComplete || canSwipeRestore;
  const showSecondary = Boolean(showTitle && showDescProp && (slot || !compact));
  const showDesc = showSecondary && !slot && Boolean(task.description);
  const showLumiMeta = showSecondary && Boolean(task.lumiDesireId);
  const showMark = showBadge || completed;
  const hasReminder = task.reminderOffsetMinutes != null;
  const hasMarks = task.important || hasReminder;

  const cardRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const armedRef = useRef(false);
  const dxRef = useRef(0);
  const skipClick = useRef(false);
  const doneRef = useRef(false);
  const holdTimer = useRef<number | null>(null);
  const dragHoldTimer = useRef<number | null>(null);
  const dragArmedRef = useRef(false);
  const finishTimer = useRef<number | null>(null);
  const lockedRef = useRef<'none' | 'h' | 'v'>('none');
  const [armed, setArmed] = useState(false);
  const [dragArmed, setDragArmed] = useState(false);
  const [dx, setDx] = useState(0);
  const [settle, setSettle] = useState<'none' | 'back' | 'out'>('none');

  const clearHold = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  const clearDragHold = () => {
    if (dragHoldTimer.current !== null) {
      window.clearTimeout(dragHoldTimer.current);
      dragHoldTimer.current = null;
    }
  };

  const resetSwipe = () => {
    clearHold();
    clearDragHold();
    if (finishTimer.current !== null) {
      window.clearTimeout(finishTimer.current);
      finishTimer.current = null;
    }
    drag.current = null;
    armedRef.current = false;
    dragArmedRef.current = false;
    lockedRef.current = 'none';
    dxRef.current = 0;
    doneRef.current = false;
    setArmed(false);
    setDragArmed(false);
    setDx(0);
    setSettle('none');
  };

  const armTaskDrag = (pointerId: number, x: number, y: number) => {
    if (!dragEnabled || dragArmedRef.current || armedRef.current || doneRef.current) return;
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragArmedRef.current = true;
    skipClick.current = true;
    clearHold();
    clearDragHold();
    setDragArmed(true);
    clearTextSelection();
    try { cardRef.current?.setPointerCapture(pointerId); } catch { /* ignore */ }
    onDragArm?.({
      pointerId,
      x,
      y,
      width: rect.width,
      height: rect.height,
      offsetX: x - rect.left,
      offsetY: y - rect.top,
    });
  };

  const armSwipe = (pointerId: number) => {
    if (armedRef.current || doneRef.current) return;
    armedRef.current = true;
    lockedRef.current = 'h';
    skipClick.current = true;
    clearHold();
    setArmed(true);
    clearTextSelection();
    try { cardRef.current?.setPointerCapture(pointerId); } catch { /* ignore */ }
  };

  const pullTo = (rawX: number) => {
    const width = cardRef.current?.offsetWidth ?? 0;
    const next = canSwipeRestore
      ? Math.max(-width, Math.min(0, rawX))
      : Math.max(0, Math.min(width, rawX));
    dxRef.current = next;
    setDx(next);
    setSettle('none');
  };

  const swipeArmedRight = (rawX: number, rawY: number) =>
    rawX > AXIS_X && rawX > Math.abs(rawY);

  const swipeArmedLeft = (rawX: number, rawY: number) =>
    rawX < -AXIS_X && Math.abs(rawX) > Math.abs(rawY);

  useEffect(() => () => {
    clearHold();
    clearDragHold();
    if (finishTimer.current !== null) window.clearTimeout(finishTimer.current);
  }, []);

  useEffect(() => {
    const el = cardRef.current;
    if ((!canSwipe && !dragEnabled) || !el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const start = drag.current;
      if (!start) return;
      if (dragArmedRef.current) {
        e.preventDefault();
        return;
      }
      const touch = e.touches[0];
      lastPointer.current = { x: touch.clientX, y: touch.clientY };
      const rawX = touch.clientX - start.x;
      const rawY = touch.clientY - start.y;
      if (Math.abs(rawX) > DRAG_SLOP || Math.abs(rawY) > DRAG_SLOP) clearDragHold();
      if (lockedRef.current === 'v') return;
      if (!armedRef.current) {
        if (Math.abs(rawY) > AXIS_Y && Math.abs(rawY) >= Math.abs(rawX)) {
          lockedRef.current = 'v';
          clearHold();
          return;
        }
        if (rawX > AXIS_X && rawX > Math.abs(rawY)) {
          e.preventDefault();
          armSwipe(start.id);
          pullTo(rawX);
        } else if (canSwipeRestore && swipeArmedLeft(rawX, rawY)) {
          e.preventDefault();
          armSwipe(start.id);
          pullTo(rawX);
        }
        return;
      }
      e.preventDefault();
      pullTo(rawX);
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  }, [canSwipe, canSwipeRestore, dragEnabled]);

  const onPointerDown = (e: ReactPointerEvent) => {
    const hit = e.target as HTMLElement | null;
    if (hit?.closest('button')) return;
    clearTextSelection();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!canSwipe && !dragEnabled) return;
    e.stopPropagation();
    skipClick.current = false;
    armedRef.current = false;
    dragArmedRef.current = false;
    lockedRef.current = 'none';
    doneRef.current = false;
    dxRef.current = 0;
    setArmed(false);
    setDragArmed(false);
    setDx(0);
    setSettle('none');
    const id = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    drag.current = { id, x: startX, y: startY };
    lastPointer.current = { x: startX, y: startY };
    clearHold();
    clearDragHold();
    if (dragEnabled) {
      dragHoldTimer.current = window.setTimeout(() => {
        dragHoldTimer.current = null;
        if (!drag.current || drag.current.id !== id) return;
        if (lockedRef.current === 'v' || armedRef.current) return;
        const point = lastPointer.current ?? { x: startX, y: startY };
        armTaskDrag(id, point.x, point.y);
      }, DRAG_HOLD_MS);
    } else if (canSwipe) {
      holdTimer.current = window.setTimeout(() => {
        holdTimer.current = null;
        if (!drag.current || drag.current.id !== id) return;
        if (lockedRef.current === 'v') return;
        armSwipe(id);
      }, HOLD_MS);
    }
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    if (dragArmedRef.current) return;
    if (e.pointerType === 'touch') return;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    const rawX = e.clientX - start.x;
    const rawY = e.clientY - start.y;
    if (Math.abs(rawX) > DRAG_SLOP || Math.abs(rawY) > DRAG_SLOP) clearDragHold();
    if (lockedRef.current === 'v') return;
    if (!armedRef.current) {
      if (Math.abs(rawY) > AXIS_Y && Math.abs(rawY) >= Math.abs(rawX)) {
        lockedRef.current = 'v';
        clearHold();
        return;
      }
      if (swipeArmedRight(rawX, rawY)) armSwipe(e.pointerId);
      else if (canSwipeRestore && swipeArmedLeft(rawX, rawY)) armSwipe(e.pointerId);
      else return;
    }
    e.preventDefault();
    e.stopPropagation();
    skipClick.current = true;
    pullTo(rawX);
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    if (dragArmedRef.current) {
      e.stopPropagation();
      skipClick.current = true;
      drag.current = null;
      dragArmedRef.current = false;
      clearDragHold();
      setDragArmed(false);
      return;
    }
    if (armedRef.current) e.stopPropagation();
    const width = cardRef.current?.offsetWidth ?? 0;
    const pulled = dxRef.current;
    const need = swipeCommitPx(width);
    const finishComplete = Boolean(
      canSwipeComplete && armedRef.current && pulled >= need && onComplete && !doneRef.current,
    );
    const finishRestore = Boolean(
      canSwipeRestore && armedRef.current && pulled <= -need && onRestore && !doneRef.current,
    );
    drag.current = null;
    armedRef.current = false;
    clearHold();
    skipClick.current = skipClick.current || finishComplete || finishRestore || Math.abs(pulled) > 8;
    if (finishComplete) {
      doneRef.current = true;
      setArmed(false);
      setSettle('out');
      setDx(width);
      finishTimer.current = window.setTimeout(() => {
        finishTimer.current = null;
        onComplete?.();
        dxRef.current = 0;
        setDx(0);
        setSettle('none');
      }, 200);
      return;
    }
    if (finishRestore) {
      doneRef.current = true;
      setArmed(false);
      setSettle('out');
      setDx(-width);
      finishTimer.current = window.setTimeout(() => {
        finishTimer.current = null;
        onRestore?.();
        dxRef.current = 0;
        setDx(0);
        setSettle('none');
      }, 200);
      return;
    }
    if (pulled !== 0) {
      setArmed(false);
      setSettle('back');
      setDx(0);
      dxRef.current = 0;
      finishTimer.current = window.setTimeout(() => {
        finishTimer.current = null;
        setSettle('none');
      }, 200);
      return;
    }
    resetSwipe();
  };

  return (
    <div
      ref={cardRef}
      className={[
        'task-card',
        completed && 'task-card--done',
        compact && 'task-card--compact',
        slot && 'task-card--slot',
        slot && `task-card--slot-${density}`,
        slot && !showMark && 'task-card--no-badge',
        slot && !showTitle && 'task-card--no-title',
        slot && !onDelete && 'task-card--no-delete',
        hasMarks && 'task-card--has-marks',
        canSwipe && 'task-card--swipeable',
        armed && 'task-card--armed',
        (dragArmed || dragSource) && 'task-card--drag-armed',
        dragSource && 'task-card--drag-source',
        (armed || dx !== 0) && settle === 'none' && 'task-card--swiping',
        settle === 'back' && 'task-card--swipe-back',
        settle === 'out' && 'task-card--swipe-out',
      ].filter(Boolean).join(' ')}
      style={{
        ['--task-bg' as string]: meta.bg,
        ['--task-text' as string]: meta.text,
        ['--task-dot' as string]: meta.dot,
      }}
      onClick={() => {
        if (skipClick.current) return;
        onClick?.();
      }}
      role="button"
      tabIndex={0}
      aria-label={task.title}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      onContextMenu={(e) => { e.preventDefault(); }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {canSwipeComplete && (armed || dx > 0) && (
        <span className="task-card__swipe-reveal" aria-hidden>
          ✓
        </span>
      )}
      {canSwipeRestore && (armed || dx < 0) && (
        <span className="task-card__swipe-reveal task-card__swipe-reveal--restore" aria-hidden>
          ↩
        </span>
      )}
      <div
        className="task-card__swipe-inner"
        style={(armed || dx !== 0 || settle !== 'none') ? { transform: `translateX(${dx}px)` } : undefined}
      >
        <div className="task-card__row">
          {showMark && (
            <span className={`task-card__badge ${completed ? 'task-card__badge--done' : ''}`}>
              {completed ? (
                <svg className="task-card__check" viewBox="0 0 12 12" aria-hidden>
                  <path
                    d="M2.2 6.2 4.8 8.8 9.8 3.2"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                task.order
              )}
            </span>
          )}
          <div className="task-card__body">
            {showTitle && (
              <span className={`task-card__title ${completed ? 'task-card__title--strike' : ''}`}>
                {task.title}
              </span>
            )}
            {showDesc && task.description && (
              <p className="task-card__desc">{task.description}</p>
            )}
            {showLumiMeta && (
              <span className="task-card__lumi">
                ✦ {task.lumiDesireTitle?.trim() || 'Lumi'}
              </span>
            )}
          </div>
          {onDelete && (
            <button
              type="button"
              className="task-card__delete"
              onPointerDown={(e) => { e.stopPropagation(); }}
              onTouchStart={(e) => { e.stopPropagation(); }}
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                onDelete();
              }}
              aria-label={t('delete')}
            >
              <span className="task-card__delete-mark" aria-hidden>×</span>
            </button>
          )}
          {onComplete && !completed && !slot && (
            <button
              type="button"
              className="task-card__complete"
              onClick={(e) => { e.stopPropagation(); onComplete(); }}
              aria-label={t('complete')}
            >
              ✓
            </button>
          )}
          {hasMarks && (
            <span className="task-card__marks">
              {task.important && (
                <span className="task-card__important">
                  <ImportantIcon />
                </span>
              )}
              {hasReminder && (
                <span className="task-card__reminder" aria-label={t('reminderFallback')}>
                  <ReminderIcon />
                </span>
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function CategoryDot({ category }: { category: TaskCategory }) {
  return (
    <span
      className="category-dot"
      style={{ background: CATEGORY_META[category].dot }}
    />
  );
}
