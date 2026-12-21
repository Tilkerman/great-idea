import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { Desire, Contact, DesireImage, ActionItem } from '../../types';
import { desireService, contactService, actionItemService } from '../../services/db';
import ImageGallery from '../ImageGallery/ImageGallery';
import { formatDate, getDateLocale, getTodayDateString } from '../../utils/date';
import './DesireDetail.css';
import { useI18n } from '../../i18n';
import Header from '../Header/Header';
import { useApp } from '../../../context/AppContext';
import {
  afterStepToggled,
  createLumiStepDraft,
  repairDesireLinks,
} from '../../../utils/wishTaskBridge';
import { useLumiCloudSyncRefresh } from '../../useLumiCloudSyncRefresh';

interface DesireDetailProps {
  desireId: string;
  onBack: () => void;
  onSettingsClick?: () => void;
  onGoHome?: () => void;
  onEdit?: () => void;
}

export default function DesireDetail({ desireId, onBack, onEdit }: DesireDetailProps) {
  const { t, locale } = useI18n();
  const {
    tasks, setScreen, setEditingTask, setSheetOpen, setFocusDate, setZoom, refreshTasks,
  } = useApp();
  const [desire, setDesire] = useState<Desire | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const screenRef = useRef<HTMLDivElement>(null);
  const screenReady = !isLoading && Boolean(desire);
  
  // Сегодняшние контакты
  const [todayEntry, setTodayEntry] = useState<Contact | null>(null);
  const [todayThought, setTodayThought] = useState<Contact | null>(null);
  const [entryText, setEntryText] = useState('');
  const entryInput = useRef<HTMLTextAreaElement>(null);
  const savedEntryText = useRef('');
  const entrySavePending = useRef(false);
  
  // История контактов (все, но без сегодняшних)
  const [entryHistory, setEntryHistory] = useState<Contact[]>([]);
  const [thoughtHistory, setThoughtHistory] = useState<Contact[]>([]);
  
  // Состояния для модальных окон истории
  const [showEntryHistory, setShowEntryHistory] = useState(false);
  
  const [isSaving, setIsSaving] = useState(false);
  const [saveConfirmation, setSaveConfirmation] = useState<string | null>(null);
  
  // Состояние для шагов (action items)
  const [actionItems, setActionItems] = useState<ActionItem[]>([]);
  const [newStepText, setNewStepText] = useState('');

  // IMPORTANT: хуки должны вызываться всегда, поэтому вычисления для details делаем до ранних return'ов
  const detailsText = (desire?.details || '').trim();
  const hasDetails = detailsText.length > 0;
  const detailsShouldClamp = useMemo(() => {
    if (!detailsText) return false;
    const lines = detailsText.split('\n').length;
    return lines > 6 || detailsText.length > 320;
  }, [detailsText]);

  useLayoutEffect(() => {
    const screen = screenRef.current;
    const viewport = window.visualViewport;
    if (!screen || !viewport) return;

    // Safari can leave the visual viewport panned around the textarea
    // even after blur. Keep the header above it without moving the notes.
    let frame = 0;
    const syncHeader = () => {
      frame = 0;
      const top = viewport.scale === 1
        ? Math.max(0, viewport.offsetTop - screen.getBoundingClientRect().top)
        : 0;
      screen.style.setProperty('--desire-header-offset', `${Math.ceil(top)}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(syncHeader);
    };
    syncHeader();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('scroll', schedule);
    screen.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      screen.removeEventListener('focusout', schedule);
    };
  }, [screenReady]);

  useEffect(() => {
    loadDesire();
  }, [desireId]);

  // Обновляем данные при возврате на экран (например, после переключения вкладки),
  // но НЕ во время открытых модалок — иначе выбор файла (input type="file") может не успеть обработаться.
  useEffect(() => {
    const handleFocus = () => {
      if (showEntryHistory || entrySavePending.current) {
        return;
      }
      loadDesire();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [desireId, showEntryHistory]);
  useLumiCloudSyncRefresh(() => {
    if (showEntryHistory || entrySavePending.current) return;
    void loadDesire();
  });

  const loadDesire = async () => {
    const entryBeforeLoad = savedEntryText.current;
    try {
      const loadedDesire = await desireService.getDesireById(desireId);
      if (!loadedDesire) {
        onBack();
        return;
      }

      setDesire(loadedDesire);
      
      // Загружаем шаги
      const items = await repairDesireLinks(
        await actionItemService.getActionItemsByDesire(desireId),
      );
      setActionItems(items);

      // Загружаем сегодняшние контакты
      const todayEntryContact = await contactService.getTodayContact(desireId, 'entry');
      const todayThoughtContact = await contactService.getTodayContact(desireId, 'thought');
      
      if (!entrySavePending.current && savedEntryText.current === entryBeforeLoad) {
        const nextText = todayEntryContact?.text ?? '';
        savedEntryText.current = nextText;
        setTodayEntry(todayEntryContact ?? null);
        setEntryText((draft) => draft === entryBeforeLoad ? nextText : draft);
      }
      
      setTodayThought(todayThoughtContact || null);

      // Загружаем историю контактов (все для каждого типа, исключая сегодняшние)
      const today = getTodayDateString();
      const entryContacts = await contactService.getContactsByType(desireId, 'entry');
      const thoughtContacts = await contactService.getContactsByType(desireId, 'thought');
      
      // Исключаем сегодняшние записи из истории
      setEntryHistory(entryContacts.filter(c => c.date !== today));
      setThoughtHistory(thoughtContacts.filter(c => c.date !== today));
    } catch (error) {
      console.error('Ошибка при загрузке желания:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveEntry = async () => {
    const textToSave = entryText.trim();
    if (!desire || entrySavePending.current || textToSave === savedEntryText.current.trim()) return;

    entrySavePending.current = true;
    setIsSaving(true);
    try {
      if (!textToSave && todayEntry) {
        await contactService.deleteContact(todayEntry.id);
      } else if (textToSave) {
        await contactService.createOrUpdateContact(desire.id, 'entry', textToSave);
      }
      setTodayEntry(await contactService.getTodayContact(desire.id, 'entry') ?? null);
      savedEntryText.current = textToSave;
      setEntryText(textToSave);
      setSaveConfirmation('entry');
      setTimeout(() => setSaveConfirmation(null), 2000);
    } catch (error) {
      console.error('Ошибка при сохранении записи:', error);
      alert(t('detail.error.saveNote'));
    } finally {
      entrySavePending.current = false;
      setIsSaving(false);
    }
  };

  const handleThoughtClick = async (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!desire || todayThought) return; // Уже есть контакт за сегодня
    
    setIsSaving(true);
    try {
      await contactService.createOrUpdateContact(desire.id, 'thought', null);
      setSaveConfirmation('thought');
      setTimeout(() => setSaveConfirmation(null), 2000);
      await loadDesire();
    } catch (error) {
      console.error('Ошибка при сохранении мыслей:', error);
    } finally {
      setIsSaving(false);
    }
  };



  const handleDeleteDesire = async () => {
    if (!desire) return;
    
    const confirmed = window.confirm(t('detail.deleteConfirm', { title: desire.title }));
    if (!confirmed) return;

    try {
      await desireService.deleteDesire(desire.id);
      await refreshTasks();
      onBack();
    } catch (error) {
      console.error('Ошибка при удалении желания:', error);
      alert(t('detail.error.deleteWish'));
    }
  };

  const handleMarkAsCompleted = async () => {
    if (!desire) return;
    
    const confirmed = window.confirm(t('detail.completeConfirm', { title: desire.title }));
    if (!confirmed) return;

    setIsSaving(true);
    try {
      await desireService.markAsCompleted(desire.id);
      onBack(); // Возвращаемся на главную страницу
    } catch (error) {
      console.error('Ошибка при пометке желания как выполненного:', error);
      alert(t('detail.error.completeWish'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleActionItem = async (id: string, e?: React.ChangeEvent<HTMLInputElement>) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    
    setIsSaving(true);
    try {
      await actionItemService.toggleActionItem(id);
      await afterStepToggled(id);
      await refreshTasks();
      await loadDesire();
    } catch (error) {
      console.error('Ошибка при переключении шага:', error);
      alert(t('detail.error.toggleStep'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddStep = async () => {
    if (!desire) return;
    const text = newStepText.trim();
    if (!text) return;
    setIsSaving(true);
    try {
      await actionItemService.createActionItem(desire.id, text);
      setNewStepText('');
      await loadDesire();
    } catch (error) {
      console.error('Ошибка при создании шага:', error);
      alert(t('detail.error.toggleStep'));
    } finally {
      setIsSaving(false);
    }
  };

  const openTaskInTili = (taskId: string) => {
    const task = tasks.find((row) => row.id === taskId);
    if (!task) {
      void loadDesire();
      return;
    }
    if (task.startAt) {
      setFocusDate(new Date(task.startAt));
      setZoom('week');
    }
    setEditingTask(task);
    setSheetOpen(true);
    setScreen('calendar');
  };

  const planStepInTili = (item: ActionItem) => {
    if (!desire) return;
    setEditingTask(createLumiStepDraft(item, desire.title));
    setSheetOpen(true);
    setScreen('calendar');
  };

  if (isLoading) {
    return (
      <div className="lumi-screen-message" role="status">
        <div>{t('common.loading')}</div>
      </div>
    );
  }

  if (!desire) {
    return null;
  }

  return (
    <div className="desire-detail-screen" ref={screenRef}>
      <Header
        onBack={onBack}
        title={desire.title}
      />
      <div className="desire-detail">
      {/* Визуальный якорь - галерея изображений */}
      {(() => {
        // Получаем изображения: сначала из массива images, затем из imageUrl (legacy)
        const images: DesireImage[] = desire.images || [];
        const hasLegacyImage = desire.imageUrl && images.length === 0;
        
        // Если есть legacy imageUrl, добавляем его как первое изображение
        if (hasLegacyImage && desire.imageUrl) {
          images.push({
            id: 'legacy-' + desire.id,
            url: desire.imageUrl,
            order: 0,
          });
        }

        if (images.length === 0) {
          return (
            <div className="desire-detail-visual">
              <div className="desire-detail-visual-placeholder"></div>
            </div>
          );
        }

        return <ImageGallery images={images} title={desire.title} />;
      })()}

      <div className="desire-detail-content">
        {/* Описание желания (важно по Джиканти — показываем сразу) */}
        <div className="desire-detail-section">
          <h2 className="desire-detail-section-title">{t('detail.details.title')}</h2>
          {!hasDetails && (
            <p className="desire-detail-details-hint">{t('detail.details.hint')}</p>
          )}

          <div className="desire-detail-details-box">
            <div
              className={`desire-detail-details-box-content ${detailsExpanded ? 'expanded' : 'clamped'} ${
                hasDetails ? '' : 'empty'
              }`}
            >
              {hasDetails ? detailsText : t('detail.details.notSet')}
            </div>
          </div>

          {detailsShouldClamp && (
            <button
              type="button"
              className="desire-detail-details-toggle"
              onClick={() => setDetailsExpanded((v) => !v)}
            >
              {detailsExpanded ? t('detail.details.showLess') : t('detail.details.showMore')}
            </button>
          )}
        </div>


        {/* Блок записей */}
        <div className="desire-detail-section">
          <div className="desire-detail-section-header">
            <h2 className="desire-detail-section-title">{t('detail.notes.title')}</h2>
            <button
              className="desire-detail-history-button-small"
              onClick={() => setShowEntryHistory(true)}
              title={t('detail.notes.history')}
            >
              {t('detail.notes.history')}
            </button>
          </div>
          <textarea
            ref={entryInput}
            className="desire-detail-entry-input"
            value={entryText}
            onChange={(e) => setEntryText(e.target.value)}
            onBlur={handleSaveEntry}
            placeholder={t('detail.notes.placeholder')}
            rows={4}
            readOnly={isSaving}
          />
          {entryText.trim() !== (todayEntry?.text || '').trim() && (
            <button
              type="button"
              className="desire-detail-save-button"
              onClick={() => {
                entryInput.current?.blur();
                void handleSaveEntry();
              }}
              disabled={isSaving}
            >
              {isSaving ? t('common.saving') : t('common.save')}
            </button>
          )}
          {saveConfirmation === 'entry' && (
            <div className="desire-detail-confirmation" role="status">{t('detail.saved')}</div>
          )}
        </div>

        {/* Блок мыслей */}
        <div className="desire-detail-section">
          <h2 className="desire-detail-section-title desire-detail-section-title-spaced">{t('detail.thoughts.title')}</h2>
          <button
            type="button"
            className={`desire-detail-action-button ${todayThought ? 'desire-detail-action-button-done' : ''}`}
            onClick={handleThoughtClick}
            disabled={isSaving || !!todayThought}
          >
            {todayThought ? t('detail.thoughts.done') : t('detail.thoughts.action')}
          </button>
          {saveConfirmation === 'thought' && (
            <div className="desire-detail-confirmation">{t('detail.marked')}</div>
          )}
          {thoughtHistory.length > 0 && (
            <div className="desire-detail-history">
              {thoughtHistory.map((contact) => (
                <div key={contact.id} className="desire-detail-history-item">
                  <span className="desire-detail-history-date">{formatDate(contact.date, locale)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Блок шагов действий (action items) */}
        <div className="desire-detail-section">
          <h2 className="desire-detail-section-title">{t('detail.actionItems.title')}</h2>
          {actionItems.length > 0 && (
            <p className="action-items-progress">
              {t('detail.actionItems.progress', {
                done: actionItems.filter((item) => item.isCompleted).length,
                total: actionItems.length,
              })}
            </p>
          )}
          <div className="action-items-checklist">
            {actionItems.map((item) => {
              const nextId = actionItems.find((row) => !row.isCompleted)?.id;
              const isNext = item.id === nextId;
              const linkedTask = item.linkedTaskId
                ? tasks.find((row) => row.id === item.linkedTaskId)
                : undefined;
              const when = linkedTask?.startAt
                ? new Date(linkedTask.startAt).toLocaleString(getDateLocale(locale), {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : null;
              return (
                <div
                  key={item.id}
                  className={`action-item-row ${isNext ? 'action-item-row--next' : ''}`}
                >
                  <label className="action-item-checkbox-label">
                    <input
                      type="checkbox"
                      checked={item.isCompleted}
                      onChange={(e) => handleToggleActionItem(item.id, e)}
                      disabled={isSaving}
                      className="action-item-checkbox"
                    />
                    <span className={`action-item-checkbox-text ${item.isCompleted ? 'completed' : ''}`}>
                      {item.text}
                    </span>
                  </label>
                  {item.linkedTaskId && linkedTask ? (
                      <button
                        type="button"
                        className="action-item-bridge"
                        onClick={() => openTaskInTili(item.linkedTaskId!)}
                      >
                        {when
                          ? t('detail.actionItems.scheduled', { when })
                          : t('detail.actionItems.open')}
                      </button>
                    ) : !item.isCompleted ? (
                      <button
                        type="button"
                        className="action-item-bridge"
                        onClick={() => planStepInTili(item)}
                      >
                        {t('detail.actionItems.plan')}
                      </button>
                    ) : null}
                </div>
              );
            })}
          </div>
          <div className="action-item-add">
            <input
              type="text"
              className="action-item-add-input"
              value={newStepText}
              onChange={(e) => setNewStepText(e.target.value)}
              placeholder={t('detail.actionItems.placeholder')}
              disabled={isSaving}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAddStep();
                }
              }}
            />
            <button
              type="button"
              className="action-item-add-btn"
              disabled={isSaving || !newStepText.trim()}
              onClick={() => { void handleAddStep(); }}
              title={t('detail.actionItems.submit')}
              aria-label={t('detail.actionItems.submit')}
            >
              +
            </button>
          </div>
          {actionItems.every((item) => item.isCompleted) && actionItems.length > 0 && (
            <p className="action-items-all-completed">{t('detail.actionItems.allCompleted')}</p>
          )}
        </div>


        {/* Эмоциональное описание */}
        <div className="desire-detail-section">
          <h2 className="desire-detail-section-title">{t('detail.feelings.title')}</h2>
          <p>{desire.description || t('detail.feelings.notSet')}</p>
        </div>

        {/* Ориентир по времени */}
        {desire.deadline && (
          <div className="desire-detail-section">
            <h2 className="desire-detail-section-title">{t('detail.timeHint.title')}</h2>
            <p className="desire-detail-deadline">
              {new Date(desire.deadline).toLocaleDateString(getDateLocale(locale), {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })}
            </p>
            <p className="desire-detail-deadline-hint">
              {t('detail.timeHint.notDeadline')}
            </p>
          </div>
        )}

        {/* Дополнительные действия */}
        <div className="desire-detail-section">
          <h2 className="desire-detail-section-title desire-detail-section-title-spaced">{t('detail.extra.title')}</h2>
          <div className="desire-detail-actions">
            <button
              className="desire-detail-secondary-button"
              onClick={() => onEdit && onEdit()}
            >
              {t('detail.editWish')}
            </button>
            {!desire.isCompleted && (
              <button
                className="desire-detail-complete-button"
                onClick={handleMarkAsCompleted}
                disabled={isSaving}
              >
                {isSaving ? t('common.saving') : t('detail.completeWish')}
              </button>
            )}
            <button
              className="desire-detail-delete-button"
              onClick={handleDeleteDesire}
            >
              {t('detail.deleteWish')}
            </button>
          </div>
        </div>
      </div>

      </div>

      {/* Модальное окно истории записей */}
      {showEntryHistory && (
        <div className="desire-detail-history-modal-overlay" onClick={() => setShowEntryHistory(false)}>
          <div className="desire-detail-history-modal" onClick={(e) => e.stopPropagation()}>
            <div className="desire-detail-history-modal-header">
              <h2>{t('detail.modal.notesHistory.title')}</h2>
              <button
                className="desire-detail-history-modal-close"
                onClick={() => setShowEntryHistory(false)}
                aria-label={t('common.close')}
              >
                ×
              </button>
            </div>
            <div className="desire-detail-history-modal-content">
              {entryHistory.length === 0 ? (
                <p className="desire-detail-history-empty">{t('detail.modal.empty')}</p>
              ) : (
                (() => {
                  // Группируем записи по датам
                  const grouped = entryHistory.reduce((acc, contact) => {
                    const date = contact.date;
                    if (!acc[date]) {
                      acc[date] = [];
                    }
                    acc[date].push(contact);
                    return acc;
                  }, {} as Record<string, Contact[]>);

                  // Сортируем даты по убыванию
                  const sortedDates = Object.keys(grouped).sort((a, b) => 
                    new Date(b).getTime() - new Date(a).getTime()
                  );

                  return sortedDates.map((date) => (
                    <div key={date} className="desire-detail-history-group">
                      <div className="desire-detail-history-group-date">{formatDate(date, locale)}</div>
                      {grouped[date].map((contact) => (
                        <div key={contact.id} className="desire-detail-history-modal-item">
                          {contact.text && (
                            <div className="desire-detail-history-modal-text">{contact.text}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  ));
                })()
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

