import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useI18n } from '../../i18n/useI18n';
import {
  addMonths,
  getMonthCalendarCells,
  isToday,
  localDateFromYmd,
  toLocalDateString,
} from '../../utils/date';
import './TiliDateField.css';

type TiliDateFieldProps = {
  value: string;
  min?: string;
  onChange: (ymd: string) => void;
  native: boolean;
};

function formatFieldDate(ymd: string, monthsGen: string[]) {
  const d = localDateFromYmd(ymd);
  return `${d.getDate()} ${monthsGen[d.getMonth()]} ${d.getFullYear()}`;
}

export function TiliDateField({ value, min, onChange, native }: TiliDateFieldProps) {
  const { settings } = useApp();
  const { t, months, monthsGen, weekdaysShort } = useI18n();
  const [open, setOpen] = useState(false);
  const selected = value ? localDateFromYmd(value) : null;
  const [view, setView] = useState(() => selected ?? new Date());

  useEffect(() => {
    if (!open) return;
    setView(value ? localDateFromYmd(value) : new Date());
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const cells = useMemo(
    () => getMonthCalendarCells(view.getFullYear(), view.getMonth(), settings.weekStartsOn),
    [view, settings.weekStartsOn],
  );

  const weekdayLabels = settings.weekStartsOn === 1
    ? weekdaysShort
    : [weekdaysShort[6], ...weekdaysShort.slice(0, 6)];

  if (native) {
    return (
      <span className="task-sheet__date-wrap task-sheet__date-wrap--native">
        <input
          type="date"
          className="task-sheet__select tili-date__native"
          min={min}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    );
  }

  const pick = (date: Date) => {
    const ymd = toLocalDateString(date);
    if (min && ymd < min) return;
    onChange(ymd);
    setOpen(false);
  };

  return (
    <div className="tili-date">
      <button
        type="button"
        className={`tili-date__field${value ? '' : ' tili-date__field--empty'}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        {value ? formatFieldDate(value, monthsGen) : t('sheetDate')}
      </button>
      {open && (
        <div className="tili-date__cal" role="dialog" aria-label={t('sheetDate')}>
          <div className="tili-date__nav">
            <button
              type="button"
              className="tili-date__nav-btn"
              onClick={() => setView((d) => addMonths(d, -1))}
              aria-label={t('headerBack')}
            >
              ‹
            </button>
            <span className="tili-date__month">
              {months[view.getMonth()]} {view.getFullYear()}
            </span>
            <button
              type="button"
              className="tili-date__nav-btn"
              onClick={() => setView((d) => addMonths(d, 1))}
              aria-label={t('headerForward')}
            >
              ›
            </button>
          </div>
          <div className="tili-date__weekdays">
            {weekdayLabels.map((label) => (
              <span key={label} className="tili-date__weekday">{label}</span>
            ))}
          </div>
          <div className="tili-date__grid">
            {cells.map(({ date, inMonth }) => {
              const ymd = toLocalDateString(date);
              const disabled = Boolean(min && ymd < min);
              const selectedDay = value === ymd;
              const today = isToday(date);
              return (
                <button
                  key={ymd}
                  type="button"
                  disabled={disabled}
                  className={[
                    'tili-date__day',
                    !inMonth && 'tili-date__day--outside',
                    today && 'tili-date__day--today',
                    selectedDay && 'tili-date__day--selected',
                  ].filter(Boolean).join(' ')}
                  onClick={() => pick(date)}
                >
                  {date.getDate()}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="tili-date__today"
            disabled={Boolean(min && toLocalDateString(new Date()) < min)}
            onClick={() => pick(new Date())}
          >
            {t('goToday')}
          </button>
        </div>
      )}
    </div>
  );
}
