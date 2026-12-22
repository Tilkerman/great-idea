import type { Task } from '../../types';
import { useI18n } from '../../i18n/useI18n';
import { isLockedCreateDay } from '../../utils/date';
import { canAddToHour, createDraftTask, MAX_TASKS_PER_HOUR } from '../../utils/hourSlot';
import { TaskCard } from './TaskCard';
import './HourSlot.css';

interface HourSlotProps {
  day: Date;
  hour: number;
  tasks: Task[];
  compact?: boolean;
  onTaskClick: (task: Task) => void;
  onTaskDelete?: (task: Task) => void;
  onTaskComplete?: (task: Task) => void;
  onTaskRestore?: (task: Task) => void;
  showDelete?: boolean;
  swipeComplete?: boolean;
  dragEnabled?: boolean;
  draggingId?: string | null;
  onTaskDragArm?: (task: Task, payload: {
    pointerId: number;
    x: number;
    y: number;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
  }) => void;
  showBadge?: boolean;
  showTitle?: boolean;
  showDesc?: boolean;
  showAddStrip?: boolean;
  onAdd: (draft: Task) => void;
}

export function HourSlot({
  day,
  hour,
  tasks,
  compact,
  onTaskClick,
  onTaskDelete,
  showDelete = true,
  swipeComplete = false,
  dragEnabled = false,
  draggingId = null,
  onTaskDragArm,
  onTaskComplete,
  onTaskRestore,
  showBadge = true,
  showTitle = true,
  showDesc = true,
  showAddStrip = true,
  onAdd,
}: HourSlotProps) {
  const { t } = useI18n();
  const count = tasks.length;
  const createLocked = isLockedCreateDay(day);
  const showAdd = canAddToHour(count) && showAddStrip && !createLocked;
  const density = count <= 1 ? 'single' : count <= 2 ? 'double' : count <= 3 ? 'triple' : 'quad';

  const addDraft = () => {
    if (createLocked) return;
    onAdd(createDraftTask(day, hour, tasks));
  };

  if (count === 0) {
    if (createLocked) {
      return (
        <div
          className={`hour-slot hour-slot--empty hour-slot--locked ${compact ? 'hour-slot--compact' : ''}`}
        />
      );
    }
    return (
      <button
        type="button"
        className={`hour-slot hour-slot--empty ${compact ? 'hour-slot--compact' : ''}`}
        onClick={addDraft}
        aria-label={t('addTask')}
      >
        <span className="hour-slot__add-icon" aria-hidden />
      </button>
    );
  }

  return (
    <div className={`hour-slot hour-slot--filled ${compact ? 'hour-slot--compact' : ''} ${showAdd ? 'hour-slot--with-add' : ''}`}>
      <div className={`hour-slot__stack hour-slot__stack--${density}`}>
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            slot
            density={density}
            onClick={() => onTaskClick(task)}
            onDelete={showDelete && onTaskDelete ? () => onTaskDelete(task) : undefined}
            onComplete={onTaskComplete ? () => onTaskComplete(task) : undefined}
            onRestore={onTaskRestore ? () => onTaskRestore(task) : undefined}
            swipeComplete={swipeComplete}
            dragEnabled={dragEnabled}
            dragSource={draggingId === task.id}
            onDragArm={onTaskDragArm ? (payload) => onTaskDragArm(task, payload) : undefined}
            showBadge={showBadge}
            showTitle={showTitle}
            showDesc={showDesc}
          />
        ))}
      </div>
      {showAdd && (
        <button
          type="button"
          className="hour-slot__add-strip"
          onClick={addDraft}
          aria-label={`${t('addTask')} (${count}/${MAX_TASKS_PER_HOUR})`}
        >
          <span className="hour-slot__add-strip-plus" aria-hidden>+</span>
        </button>
      )}
    </div>
  );
}
