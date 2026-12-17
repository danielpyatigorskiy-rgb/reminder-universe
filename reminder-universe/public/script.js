/* ============================================================
   Reminder Universe — script.js (v3.0, server-backed)
   Talks to /api/* with cookie sessions. All filtering/search/
   sorting runs client-side over the user's own task list;
   every mutation goes through the API (server enforces
   ownership). Mascot reactions ride the same `mascot:*` event
   bus as before.
   ============================================================ */

(() => {
  'use strict';

  const OLD_STORAGE_KEY = 'reminderUniverse.tasks.v1';
  const IMPORT_DISMISS_KEY = 'reminderUniverse.import.dismissed';

  const $ = (id) => document.getElementById(id);

  const els = {
    appLoader: $('appLoader'),
    searchInput: $('searchInput'),
    searchClear: $('searchClear'),
    streakCount: $('streakCount'),
    userAvatar: $('userAvatar'),
    userName: $('userName'),
    logoutButton: $('logoutButton'),
    todayDate: $('todayDate'),
    greetingTitle: $('greetingTitle'),
    heroSubtitle: $('heroSubtitle'),
    quickAdd: document.querySelector('.quick-add'),
    quickTaskTitle: $('quickTaskTitle'),
    quickAddButton: $('quickAddButton'),
    addTaskButton: $('addTaskButton'),
    progressArc: $('progressArc'),
    progressPercent: $('progressPercent'),
    progressDone: $('progressDone'),
    progressToday: $('progressToday'),
    progressActive: $('progressActive'),
    importBanner: $('importBanner'),
    importMessage: $('importMessage'),
    importApplyButton: $('importApplyButton'),
    importDismissButton: $('importDismissButton'),
    onboardingCard: $('onboardingCard'),
    onboardingConfirm: $('onboardingConfirm'),
    navItems: Array.from(document.querySelectorAll('.view-tab')),
    navAllCount: $('navAllCount'),
    navActiveCount: $('navActiveCount'),
    navCompletedCount: $('navCompletedCount'),
    categoryFilter: $('categoryFilter'),
    priorityFilter: $('priorityFilter'),
    sortSelect: $('sortSelect'),
    sortDirectionButton: $('sortDirectionButton'),
    clearCompletedButton: $('clearCompletedButton'),
    listTitle: $('listTitle'),
    taskSubtitle: $('taskSubtitle'),
    reminderBanner: $('reminderBanner'),
    reminderMessage: $('reminderMessage'),
    dismissReminder: $('dismissReminder'),
    taskList: $('taskList'),
    emptyState: $('emptyState'),
    emptyTitle: $('emptyTitle'),
    emptyText: $('emptyText'),
    emptyAddButton: $('emptyAddButton'),
    detailsDate: $('detailsDate'),
    enableNotifications: $('enableNotifications'),
    detailsEmpty: $('detailsEmpty'),
    taskDetails: $('taskDetails'),
    detailsEditButton: $('detailsEditButton'),
    detailsTitle: $('detailsTitle'),
    detailsDescription: $('detailsDescription'),
    detailsCategory: $('detailsCategory'),
    detailsDueDate: $('detailsDueDate'),
    detailsPriority: $('detailsPriority'),
    detailsStatus: $('detailsStatus'),
    detailsCompleteButton: $('detailsCompleteButton'),
    detailsCompleteText: $('detailsCompleteText'),
    detailsDeleteButton: $('detailsDeleteButton'),
    totalCount: $('totalCount'),
    activeCount: $('activeCount'),
    completedCount: $('completedCount'),
    taskDialog: $('taskDialog'),
    taskForm: $('taskForm'),
    dialogTitle: $('dialogTitle'),
    closeDialog: $('closeDialog'),
    taskTitle: $('taskTitle'),
    titleError: $('titleError'),
    taskDescription: $('taskDescription'),
    taskCategory: $('taskCategory'),
    taskPriority: $('taskPriority'),
    taskDate: $('taskDate'),
    dateHint: $('dateHint'),
    cancelDialog: $('cancelDialog'),
    saveTaskButton: $('saveTaskButton'),
    toast: $('toast'),
    appError: $('appError'),
    appErrorTitle: $('appErrorTitle'),
    appErrorText: $('appErrorText'),
    appErrorHint: $('appErrorHint'),
    appErrorRetry: $('appErrorRetry'),
  };

  /* ---------- state ---------- */

  let me = null;
  let tasks = [];
  let filter = 'all';
  let categoryFilter = '';
  let priorityFilter = '';
  let query = '';
  let sortMode = 'date';
  let sortDir = 1;
  let selectedId = null;
  let editingId = null;
  let editingOriginalDue = null; // дата задачи на момент открытия диалога правки
  let deleteArmed = null;
  let clearArmed = null;
  let toastTimer = null;
  let reminderTimer = null;
  const remindedInSession = new Set();
  const firedMilestones = new Set();

  const PRIORITIES = { low: 'Низкий', medium: 'Средний', high: 'Высокий' };
  const PRIORITY_RANK = { high: 3, medium: 2, low: 1 };
  const FILTER_META = {
    all: { title: 'Все задачи', subtitle: 'Всё важное — в одном месте' },
    active: { title: 'Активные задачи', subtitle: 'То, что ждёт твоего внимания' },
    completed: { title: 'Выполненные задачи', subtitle: 'Твои победы — большие и маленькие' },
  };

  /* ---------- api helpers ---------- */

  const API_TIMEOUT_MS = 15000; // ни один запрос не может висеть вечно
  const NETWORK_ERROR_MSG = 'Не удалось связаться с сервером. Проверьте, запущен ли сервер, и попробуйте ещё раз.';

  function networkError(message = NETWORK_ERROR_MSG) {
    const e = new Error(message);
    e.isNetworkError = true;
    return e;
  }

  async function api(url, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, {
        credentials: 'same-origin',
        headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
        ...options,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: ctrl.signal,
      });
    } catch (err) {
      // сервер недоступен (file://, сервер выключен или не ответил за 15 с)
      throw networkError();
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) {
      window.location.replace('/login.html?message=' + encodeURIComponent('Сессия истекла. Войдите снова.'));
      throw new Error('unauthorized');
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) throw new Error(data.error || 'Что-то пошло не так. Попробуйте ещё раз.');
    return data;
  }

  function emit(name, detail = {}) {
    document.dispatchEvent(new CustomEvent(`mascot:${name}`, { detail }));
  }

  function showToast(message, type = '') {
    els.toast.textContent = message;
    els.toast.className = 'toast show' + (type ? ` toast-${type}` : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2800);
  }

  function setLoadingButton(btn, loading) {
    if (!btn) return;
    const label = btn.querySelector('.btn-label');
    const spinner = btn.querySelector('.btn-spinner');
    if (label && spinner) {
      label.hidden = loading;
      spinner.hidden = !loading;
    }
    btn.disabled = loading;
  }

  const dayKey = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  function fmtDue(iso) {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const key = dayKey(d);
    const tomorrow = (() => { const t = new Date(); t.setDate(t.getDate() + 1); return dayKey(t); })();
    if (key === dayKey()) return `Сегодня, ${time}`;
    if (key === tomorrow) return `Завтра, ${time}`;
    return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${time}`;
  }

  function dueState(iso) {
    if (!iso) return 'none';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return 'none';
    if (t < Date.now()) return 'overdue';
    if (t - Date.now() < 24 * 3600 * 1000) return 'soon';
    return 'normal';
  }

  const byId = (id) => tasks.find((t) => t.id === id);

  /* ---------- derived values ---------- */

  const completedTotal = () => tasks.filter((t) => t.completed).length;

  const TASK_MILESTONES = [1, 10, 25, 50, 100];
  const STREAK_MILESTONES = [3, 7, 14, 30];

  function checkMilestones(streakNow) {
    const total = completedTotal();
    let hit = null;
    if (TASK_MILESTONES.includes(total) && !firedMilestones.has('tasks:' + total)) {
      firedMilestones.add('tasks:' + total);
      hit = { type: 'tasks', value: total };
    } else if (STREAK_MILESTONES.includes(streakNow) && !firedMilestones.has('streak:' + streakNow)) {
      firedMilestones.add('streak:' + streakNow);
      hit = { type: 'streak', value: streakNow };
    }
    if (hit) emit('milestone', hit);
    return !!hit;
  }

  /* ---------- filtering / sorting ---------- */

  function visibleTasks() {
    const q = query.trim().toLowerCase();
    let list = tasks.filter((t) => {
      if (filter === 'active' && t.completed) return false;
      if (filter === 'completed' && !t.completed) return false;
      if (categoryFilter && t.category !== categoryFilter) return false;
      if (priorityFilter && t.priority !== priorityFilter) return false;
      if (q && !(`${t.title} ${t.description} ${t.category}`.toLowerCase().includes(q))) return false;
      return true;
    });

    const rank = (t) => (t.completed ? 0 : PRIORITY_RANK[t.priority] || 2);
    list.sort((a, b) => {
      let cmp = 0;
      if (sortMode === 'date') {
        const ta = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
        const tb = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
        cmp = ta - tb;
        if (cmp === 0) cmp = b.createdAt - a.createdAt;
      } else if (sortMode === 'priority') {
        cmp = rank(b) - rank(a);
        if (cmp === 0) cmp = b.createdAt - a.createdAt;
      } else {
        cmp = b.createdAt - a.createdAt;
      }
      return cmp * sortDir;
    });
    return list;
  }

  const filteringExtras = () =>
    query.trim() !== '' || categoryFilter !== '' || priorityFilter !== '';

  /* ---------- rendering ---------- */

  function buildTaskCard(task) {
    const card = document.createElement('article');
    card.className = 'task-card' + (task.completed ? ' done' : '') + (task.id === selectedId ? ' selected' : '');
    card.dataset.id = String(task.id);

    const check = document.createElement('button');
    check.className = 'task-check';
    check.type = 'button';
    check.textContent = '✓';
    check.title = task.completed ? 'Вернуть в активные' : 'Отметить выполненной';
    check.setAttribute('aria-label', check.title);
    check.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleComplete(task.id);
    });

    const body = document.createElement('div');
    body.className = 'task-body';

    const title = document.createElement('h3');
    title.className = 'task-title';
    title.textContent = task.title;
    body.appendChild(title);

    if (task.description) {
      const desc = document.createElement('p');
      desc.className = 'task-desc';
      desc.textContent = task.description;
      body.appendChild(desc);
    }

    const meta = document.createElement('div');
    meta.className = 'task-meta';

    const cat = document.createElement('span');
    cat.className = 'chip chip-category';
    cat.textContent = '▦ ' + task.category;
    meta.appendChild(cat);

    const due = fmtDue(task.dueDate);
    if (due) {
      const chip = document.createElement('span');
      chip.className = 'chip chip-due';
      const state = task.completed ? 'normal' : dueState(task.dueDate);
      if (state === 'overdue') chip.classList.add('chip-overdue');
      if (state === 'soon') chip.classList.add('chip-soon');
      chip.textContent = (state === 'overdue' ? '⚠ ' : '◷ ') + due;
      meta.appendChild(chip);
    }

    const prio = document.createElement('span');
    prio.className = `chip chip-priority-${task.priority || 'medium'}`;
    const dot = document.createElement('i');
    dot.className = 'prio-dot';
    prio.appendChild(dot);
    prio.appendChild(document.createTextNode(PRIORITIES[task.priority || 'medium']));
    meta.appendChild(prio);

    body.appendChild(meta);
    card.appendChild(check);
    card.appendChild(body);
    card.addEventListener('click', () => selectTask(task.id));
    return card;
  }

  function groupLabel(text) {
    const el = document.createElement('div');
    el.className = 'group-label';
    el.textContent = text;
    return el;
  }

  function renderList() {
    const list = visibleTasks();
    const parts = [];
    const grouped = filter === 'all' && !filteringExtras() && list.length > 0;
    if (grouped) {
      const active = list.filter((t) => !t.completed);
      const done = list.filter((t) => t.completed);
      if (active.length) {
        parts.push(groupLabel(`АКТИВНЫЕ · ${active.length}`));
        parts.push(...active.map(buildTaskCard));
      }
      if (done.length) {
        parts.push(groupLabel(`ВЫПОЛНЕННЫЕ · ${done.length}`));
        parts.push(...done.map(buildTaskCard));
      }
    } else {
      parts.push(...list.map(buildTaskCard));
    }
    els.taskList.replaceChildren(...parts);

    // empty state (context-aware)
    const empty = list.length === 0;
    els.emptyState.hidden = !empty;
    if (empty) {
      if (filteringExtras()) {
        els.emptyTitle.textContent = 'Ничего не нашлось';
        els.emptyText.textContent = 'Попробуйте изменить поиск или фильтры — возможно, задача называется иначе.';
        els.emptyAddButton.hidden = false;
      } else if (filter === 'active') {
        els.emptyTitle.textContent = 'Все задачи выполнены!';
        els.emptyText.textContent = 'Активных задач нет — можно выдохнуть. Огненный дух гордится тобой ✦';
        els.emptyAddButton.hidden = false;
      } else if (filter === 'completed') {
        els.emptyTitle.textContent = 'Пока ничего не завершено';
        els.emptyText.textContent = 'Выполни первую задачу — и она появится здесь.';
        els.emptyAddButton.hidden = false;
      } else {
        els.emptyTitle.textContent = 'Здесь пока пусто';
        els.emptyText.textContent = 'Добавьте задачу, чтобы она появилась в списке.';
        els.emptyAddButton.hidden = false;
      }
      emit('empty-state', { filter, filtered: filteringExtras(), total: tasks.length });
    }
  }

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function renderHero() {
    const active = tasks.length - completedTotal();
    els.greetingTitle.textContent = me ? `Привет, ${me.name}! 👋` : 'Привет!';
    if (tasks.length === 0) {
      els.heroSubtitle.textContent = 'Начните с первой задачи — дух поможет!';
    } else if (active === 0) {
      els.heroSubtitle.textContent = 'Всё выполнено! Отличный день ✦';
    } else {
      els.heroSubtitle.textContent = `У тебя ${active} ${plural(active, 'активная задача', 'активные задачи', 'активных задач')} — справимся!`;
    }
  }

  function renderStats(stats) {
    const total = tasks.length;
    const done = completedTotal();
    const pct = total === 0 ? 0 : Math.round((done / total) * 100);
    els.navAllCount.textContent = String(total);
    els.navActiveCount.textContent = String(total - done);
    els.navCompletedCount.textContent = String(done);
    els.totalCount.textContent = String(total);
    els.activeCount.textContent = String(total - done);
    els.completedCount.textContent = String(done);
    els.progressDone.textContent = String(done);
    els.progressActive.textContent = String(total - done);
    els.progressToday.textContent = String(stats ? stats.completedToday : 0);
    els.progressPercent.textContent = `${pct}%`;
    els.progressArc.style.strokeDashoffset = String(257.6 * (1 - pct / 100));
    els.streakCount.textContent = String(stats ? stats.streak : 0);
    // объяснение серии показывает CSS-подсказка [data-tip] — нативный title убран,
    // чтобы поверх неё не появлялась вторая (браузерная) подсказка

    // category filter options
    const cats = stats ? stats.categories : [];
    const current = categoryFilter;
    els.categoryFilter.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: 'Все категории' }),
      ...cats.map((c) => Object.assign(document.createElement('option'), { value: c, textContent: c })),
    );
    if (cats.includes(current)) els.categoryFilter.value = current;
    else { categoryFilter = ''; els.categoryFilter.value = ''; }
  }

  function renderFilterUi() {
    els.navItems.forEach((btn) => {
      const active = btn.dataset.filter === filter;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const meta = FILTER_META[filter];
    if (filteringExtras()) {
      els.listTitle.textContent = query.trim() ? `Поиск: «${query.trim()}»` : meta.title;
      els.taskSubtitle.textContent = 'С учётом фильтров и поиска';
    } else {
      els.listTitle.textContent = meta.title;
      els.taskSubtitle.textContent = meta.subtitle;
    }
  }

  function renderDetails() {
    const task = selectedId ? byId(selectedId) : null;
    els.taskDetails.hidden = !task;
    els.detailsEmpty.hidden = !!task;
    resetDeleteArm();
    if (!task) return;
    els.detailsTitle.textContent = task.title;
    els.detailsDescription.textContent = task.description || '';
    els.detailsCategory.textContent = task.category || 'Другое';
    els.detailsDueDate.textContent = fmtDue(task.dueDate) || 'Без срока';
    els.detailsPriority.textContent = PRIORITIES[task.priority || 'medium'];
    els.detailsStatus.textContent = task.completed ? 'Выполнена' : 'Активна';
    els.detailsCompleteText.textContent = task.completed ? 'Вернуть в работу' : 'Отметить выполненной';
    els.detailsCompleteButton.classList.toggle('is-done', task.completed);
  }

  function render() {
    renderFilterUi();
    renderList();
    renderHero();
    renderDetails();
  }

  /* ---------- actions ---------- */

  async function addTask(payload) {
    const data = await api('/api/tasks', { method: 'POST', body: payload });
    tasks.unshift(data.task);
    selectedId = data.task.id;
    try { renderStats(await api('/api/stats')); } catch (e) { /* счётчики обновятся при следующем запросе статистики */ }
    render();
    emit('task-added', { title: data.task.title, priority: data.task.priority });
    showToast('Задача добавлена ✦', 'ok');
    return data.task;
  }

  async function toggleComplete(id) {
    const task = byId(id);
    if (!task) return;
    const next = !task.completed;
    try {
      const data = await api(`/api/tasks/${id}/completed`, { method: 'PATCH', body: { completed: next } });
      const idx = tasks.findIndex((t) => t.id === id);
      if (idx >= 0) tasks[idx] = data.task;
      if (next) {
        const stats = await api('/api/stats');
        renderStats(stats);
        const streakNow = stats.streak;
        const milestone = checkMilestones(streakNow);
        render();
        emit('task-completed', { title: task.title, streak: streakNow, total: completedTotal(), milestone });
        showToast('Задача выполнена! 🔥', 'ok');
      } else {
        render();
        emit('task-reopened', { title: task.title });
      }
    } catch (err) {
      if (err.message !== 'unauthorized') showToast(err.message, 'err');
    }
  }

  async function deleteTask(id) {
    try {
      await api(`/api/tasks/${id}`, { method: 'DELETE' });
      const idx = tasks.findIndex((t) => t.id === id);
      const [removed] = tasks.splice(idx, 1);
      if (selectedId === id) selectedId = null;
      render();
      renderStats(await api('/api/stats'));
      emit('task-deleted', { title: removed.title, priority: removed.priority });
      showToast('Задача удалена');
    } catch (err) {
      if (err.message !== 'unauthorized') showToast(err.message, 'err');
    }
  }

  async function clearCompleted() {
    try {
      const done = tasks.filter((t) => t.completed).length;
      await api('/api/tasks/clear-completed', { method: 'POST' });
      tasks = tasks.filter((t) => !t.completed);
      if (selectedId && !byId(selectedId)) selectedId = null;
      render();
      renderStats(await api('/api/stats'));
      emit('task-deleted', { title: `очистка выполненных (${done})`, priority: 'low' });
      showToast(`Удалено выполненных задач: ${done}`);
    } catch (err) {
      if (err.message !== 'unauthorized') showToast(err.message, 'err');
    }
  }

  function selectTask(id) {
    selectedId = id;
    render();
  }

  function resetDeleteArm() {
    clearTimeout(deleteArmed);
    deleteArmed = null;
    els.detailsDeleteButton.classList.remove('armed');
    els.detailsDeleteButton.textContent = 'Удалить задачу';
  }

  function onDeleteClick() {
    if (!selectedId) return;
    if (deleteArmed) {
      resetDeleteArm();
      deleteTask(selectedId);
      return;
    }
    els.detailsDeleteButton.classList.add('armed');
    els.detailsDeleteButton.textContent = 'Точно удалить? Нажми ещё раз';
    deleteArmed = setTimeout(resetDeleteArm, 3200);
  }

  /* ---------- dialog ---------- */

  function toLocalInputValue(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /* ---------- date validation helpers ---------- */

  function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  // value — строка datetime-local; парсится в локальном времени пользователя —
  // той же базой, что пользуются напоминания (checkReminders) и fmtDue
  function isPastDueDate(value) {
    if (!value) return false;
    const t = new Date(value);
    if (Number.isNaN(t.getTime())) return false;
    return t.getTime() < startOfToday().getTime();
  }

  function fmtFullDate(d) {
    return d.toLocaleString('ru-RU', {
      day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  // пояснение под полем даты: далёкий год — информация, прошедшая дата — ошибка.
  // Подсказка живёт в обычном потоке документа: поле и диалог растут сами,
  // текст всегда виден целиком и ничего не перекрывает
  function updateDateHint() {
    const hint = els.dateHint;
    const value = els.taskDate.value;
    if (!value) {
      hint.hidden = true;
      hint.classList.remove('is-error');
      return;
    }
    if (isPastDueDate(value)) {
      hint.hidden = false;
      hint.classList.add('is-error');
      hint.textContent = 'Эта дата уже прошла — напоминание не сработает. Выберите сегодня или любой день позже.';
      return;
    }
    hint.classList.remove('is-error');
    const when = new Date(value);
    if (when.getFullYear() > new Date().getFullYear()) {
      hint.hidden = false;
      hint.textContent = `Далёкий срок: напоминание сработает ${fmtFullDate(when)}. Задача будет спокойно ждать в списке до этого дня.`;
    } else {
      hint.hidden = true;
    }
  }

  function openDialog(mode, task) {
    editingId = mode === 'edit' && task ? task.id : null;
    els.dialogTitle.textContent = editingId ? 'Редактирование' : 'Новая задача';
    els.taskTitle.value = task ? task.title : '';
    els.taskDescription.value = task ? task.description : '';
    els.taskCategory.value = task ? (task.category === 'Другое' ? '' : task.category) : '';
    els.taskPriority.value = task ? task.priority : 'medium';
    els.taskDate.value = task && task.dueDate ? toLocalInputValue(new Date(task.dueDate)) : '';
    // прошедшие даты недоступны в календаре; существующую старую дату задачи
    // при этом можно оставить как есть — задача остаётся управляемой
    els.taskDate.min = toLocalInputValue(startOfToday());
    editingOriginalDue = els.taskDate.value;
    els.dateHint.hidden = true;
    els.dateHint.classList.remove('is-error');
    // ошибки валидации не наследуются между открытиями диалога
    els.titleError.hidden = true;
    els.taskTitle.classList.remove('is-invalid');
    els.taskDialog.showModal();
    els.taskTitle.focus();
    emit('dialog-open', { mode });
  }

  function closeDialogSilently() {
    els.taskDialog.removeEventListener('cancel', onDialogCancel);
    if (els.taskDialog.open) els.taskDialog.close();
    els.taskDialog.addEventListener('cancel', onDialogCancel);
  }

  function onDialogCancel(e) {
    e.preventDefault();
    emit('dialog-cancelled', {});
    closeDialogSilently();
  }

  async function onFormSubmit(e) {
    e.preventDefault();
    const title = els.taskTitle.value.trim();
    if (!title) {
      // сообщение прямо под полем названия: полностью видно, диалог растёт,
      // живёт, пока пользователь не начнёт вводить текст
      els.titleError.textContent = 'Название задачи не может быть пустым — напишите, что нужно сделать.';
      els.titleError.hidden = false;
      els.taskTitle.classList.add('is-invalid');
      emit('validation-error', { field: 'title' });
      els.taskTitle.focus();
      showToast('Название задачи не может быть пустым', 'err');
      return;
    }
    const dateValue = els.taskDate.value;
    const dateUnchanged = editingId !== null && dateValue === editingOriginalDue;
    if (dateValue && isPastDueDate(dateValue) && !dateUnchanged) {
      els.dateHint.hidden = false;
      els.dateHint.classList.add('is-error');
      els.dateHint.textContent = 'Эта дата уже прошла — напоминание не сработает. Выберите сегодня или любой день позже.';
      emit('validation-error', { field: 'date' });
      els.taskDate.focus();
      showToast('Нельзя ставить задачу на прошедшую дату — выберите сегодня или позже 🙂', 'err');
      return;
    }
    const payload = {
      title,
      description: els.taskDescription.value,
      category: els.taskCategory.value.trim() || 'Другое',
      priority: els.taskPriority.value,
      dueDate: dateValue || null,
      // мгновенное значение и начало «сегодня» в таймзоне пользователя —
      // сервер сверяет правило «не раньше сегодня» без сдвига по часовым поясам
      dueDateTs: dateValue ? new Date(dateValue).getTime() : null,
      clientTodayStart: startOfToday().getTime(),
    };
    setLoadingButton(els.saveTaskButton, true);
    try {
      if (editingId) {
        const data = await api(`/api/tasks/${editingId}`, { method: 'PUT', body: payload });
        const idx = tasks.findIndex((t) => t.id === editingId);
        if (idx >= 0) tasks[idx] = data.task;
        render();
        emit('task-edited', { title: data.task.title });
        showToast('Изменения сохранены ✦', 'ok');
      } else {
        await addTask(payload);
      }
      closeDialogSilently();
    } catch (err) {
      if (err.message !== 'unauthorized') showToast(err.message, 'err');
    } finally {
      setLoadingButton(els.saveTaskButton, false);
    }
  }

  /* ---------- quick add ---------- */

  async function quickAdd() {
    const title = els.quickTaskTitle.value.trim();
    if (!title) {
      els.quickAdd.classList.remove('shake');
      void els.quickAdd.offsetWidth;
      els.quickAdd.classList.add('shake');
      emit('validation-error', { field: 'quick-title' });
      els.quickTaskTitle.focus();
      showToast('Введите название задачи', 'err');
      return;
    }
    try {
      await addTask({ title, description: '', category: 'Другое', priority: 'medium', dueDate: null });
      els.quickTaskTitle.value = '';
      els.quickTaskTitle.focus();
    } catch (err) {
      if (err.message !== 'unauthorized') showToast(err.message, 'err');
    }
  }

  /* ---------- reminders ---------- */

  function checkReminders() {
    if (document.hidden) return scheduleReminders();
    const now = Date.now();
    for (const task of tasks) {
      if (task.completed || !task.dueDate || task.reminded || remindedInSession.has(task.id)) continue;
      const t = new Date(task.dueDate).getTime();
      if (Number.isNaN(t)) continue;
      if (t <= now + 60 * 1000 && t > now - 3600 * 1000) {
        remindedInSession.add(task.id);
        api(`/api/tasks/${task.id}/reminded`, { method: 'POST' }).catch(() => {});
        showReminder(task);
        break;
      }
    }
    scheduleReminders();
  }

  function scheduleReminders() {
    clearTimeout(reminderTimer);
    reminderTimer = setTimeout(checkReminders, 30 * 1000);
  }

  function showReminder(task) {
    const when = fmtDue(task.dueDate) || '';
    els.reminderMessage.textContent = `«${task.title}» — ${when}`.trim();
    els.reminderBanner.hidden = false;
    emit('reminder', { title: task.title, due: task.dueDate });
    showToast('🔔 Напоминание о задаче', 'ok');
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('Reminder Universe', { body: `Пора выполнить: ${task.title}` }); } catch (e) { /* ignore */ }
    }
    clearTimeout(showReminder._hide);
    showReminder._hide = setTimeout(() => { els.reminderBanner.hidden = true; }, 15 * 1000);
  }

  async function onEnableNotifications() {
    if (!('Notification' in window)) {
      showToast('Уведомления не поддерживаются браузером', 'err');
      emit('notifications-on', { ok: false, reason: 'unsupported' });
      return;
    }
    if (Notification.permission === 'granted') {
      showToast('Уведомления уже включены 🔔', 'ok');
      emit('notifications-on', { ok: true, reason: 'already' });
      return;
    }
    const result = await Notification.requestPermission();
    const ok = result === 'granted';
    showToast(ok ? 'Уведомления включены 🔔' : 'Уведомления отклонены', ok ? 'ok' : 'err');
    emit('notifications-on', { ok, reason: result });
  }

  /* ---------- logout / onboarding / import ---------- */

  async function onLogout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    window.location.replace('/login.html');
  }

  async function onOnboardingConfirm() {
    els.onboardingCard.hidden = true;
    try { await api('/api/auth/onboarding-complete', { method: 'POST' }); } catch (e) { /* ignore */ }
    showToast('Отлично! Удачи с задачами 🔥', 'ok');
    emit('task-added', { title: 'знакомство с духом', priority: 'medium' }); // playful ack
  }

  function checkImport() {
    let oldTasks = [];
    try { oldTasks = JSON.parse(localStorage.getItem(OLD_STORAGE_KEY) || '[]'); } catch (e) { /* ignore */ }
    if (!Array.isArray(oldTasks) || oldTasks.length === 0) return;
    if (localStorage.getItem(IMPORT_DISMISS_KEY) === '1') return;
    if (tasks.length > 0) return; // only for fresh accounts
    els.importMessage.textContent = `Нашли ${oldTasks.length} ${plural(oldTasks.length, 'задачу', 'задачи', 'задач')} из старой локальной версии. Перенести их в аккаунт?`;
    els.importBanner.hidden = false;
    els.importApplyButton.addEventListener('click', async () => {
      els.importApplyButton.disabled = true;
      try {
        for (const t of oldTasks) {
          await api('/api/tasks', {
            method: 'POST',
            body: {
              title: String(t.title || '').slice(0, 120) || 'Без названия',
              description: String(t.description || '').slice(0, 1000),
              category: 'Другое',
              priority: PRIORITIES[t.priority] ? t.priority : 'medium',
              dueDate: null,
            },
          });
        }
        tasks = (await api('/api/tasks')).tasks;
        renderStats(await api('/api/stats'));
        render();
        localStorage.removeItem(OLD_STORAGE_KEY);
        els.importBanner.hidden = true;
        showToast(`Импортировано задач: ${oldTasks.length} 📦`, 'ok');
        emit('task-added', { title: 'импорт задач', priority: 'medium' });
      } catch (err) {
        if (err.message !== 'unauthorized') showToast(err.message, 'err');
      } finally {
        els.importApplyButton.disabled = false;
      }
    });
    els.importDismissButton.addEventListener('click', () => {
      localStorage.setItem(IMPORT_DISMISS_KEY, '1');
      localStorage.removeItem(OLD_STORAGE_KEY);
      els.importBanner.hidden = true;
    });
  }

  /* ---------- search ---------- */

  let searchTimer = null;
  function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = els.searchInput.value;
      els.searchClear.hidden = query === '';
      renderFilterUi();
      renderList();
    }, 180);
  }

  /* ---------- init ---------- */

  function renderToday() {
    const text = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(new Date());
    els.todayDate.textContent = text.toUpperCase();
    els.detailsDate.textContent = text.toUpperCase();
  }

  function bind() {
    els.navItems.forEach((btn) =>
      btn.addEventListener('click', () => {
        filter = btn.dataset.filter;
        selectedId = null;
        render();
        emit('filter-changed', { filter });
      }));

    els.categoryFilter.addEventListener('change', () => { categoryFilter = els.categoryFilter.value; renderFilterUi(); renderList(); });
    els.priorityFilter.addEventListener('change', () => { priorityFilter = els.priorityFilter.value; renderFilterUi(); renderList(); });
    els.sortSelect.addEventListener('change', () => { sortMode = els.sortSelect.value; renderList(); emit('sort-changed', { sortMode, sortDir }); });
    els.sortDirectionButton.addEventListener('click', () => {
      sortDir *= -1;
      els.sortDirectionButton.textContent = sortDir === 1 ? '↕' : '⇅';
      els.sortDirectionButton.dataset.tip = sortDir === 1 ? 'По возрастанию' : 'По убыванию';
      renderList();
      emit('sort-changed', { sortMode, sortDir });
    });
    els.clearCompletedButton.addEventListener('click', () => {
      if (completedTotal() === 0) { showToast('Нет выполненных задач для очистки'); return; }
      if (clearArmed) {
        clearTimeout(clearArmed);
        clearArmed = null;
        els.clearCompletedButton.textContent = 'Очистить выполненные';
        clearCompleted();
        return;
      }
      els.clearCompletedButton.textContent = 'Точно? Ещё раз';
      clearArmed = setTimeout(() => {
        clearArmed = null;
        els.clearCompletedButton.textContent = 'Очистить выполненные';
      }, 3200);
    });

    els.searchInput.addEventListener('input', onSearchInput);
    els.searchClear.addEventListener('click', () => {
      els.searchInput.value = '';
      query = '';
      els.searchClear.hidden = true;
      renderFilterUi();
      renderList();
      els.searchInput.focus();
    });

    els.addTaskButton.addEventListener('click', () => openDialog('new'));
    els.emptyAddButton.addEventListener('click', () => openDialog('new'));
    els.quickAddButton.addEventListener('click', quickAdd);
    els.quickTaskTitle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); quickAdd(); }
    });

    els.taskForm.addEventListener('submit', onFormSubmit);
    // ошибка названия исчезает, как только пользователь начал её исправлять
    els.taskTitle.addEventListener('input', () => {
      els.titleError.hidden = true;
      els.taskTitle.classList.remove('is-invalid');
    });
    els.taskDate.addEventListener('change', updateDateHint);
    els.taskDate.addEventListener('input', updateDateHint);
    els.cancelDialog.addEventListener('click', () => { emit('dialog-cancelled', {}); closeDialogSilently(); });
    els.closeDialog.addEventListener('click', () => { emit('dialog-cancelled', {}); closeDialogSilently(); });
    els.taskDialog.addEventListener('cancel', onDialogCancel);
    els.taskDialog.addEventListener('click', (e) => {
      if (e.target === els.taskDialog) { emit('dialog-cancelled', {}); closeDialogSilently(); }
    });

    els.detailsCompleteButton.addEventListener('click', () => { if (selectedId) toggleComplete(selectedId); });
    els.detailsEditButton.addEventListener('click', () => {
      const task = selectedId ? byId(selectedId) : null;
      if (task) openDialog('edit', task);
    });
    els.detailsDeleteButton.addEventListener('click', onDeleteClick);
    els.dismissReminder.addEventListener('click', () => {
      els.reminderBanner.hidden = true;
      emit('reminder-dismissed', {});
    });
    els.enableNotifications.addEventListener('click', onEnableNotifications);
    els.logoutButton.addEventListener('click', onLogout);
    els.onboardingConfirm.addEventListener('click', onOnboardingConfirm);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkReminders();
    });
  }

  /* ---------- loader & fatal error overlay ----------
     The loader must never spin forever: every startup path either
     dismisses it or replaces it with an explanatory error card. */

  let watchdogTimer = null;

  function showLoader() {
    clearTimeout(watchdogTimer);
    els.appError.hidden = true;
    els.appLoader.hidden = false;
    els.appLoader.classList.remove('done');
    // safety net: whatever happens later, the spinner cannot outlive 20 s
    watchdogTimer = setTimeout(() => {
      if (!els.appLoader.hidden && els.appError.hidden) showFatal(networkError());
    }, 20000);
  }

  function dismissLoader() {
    clearTimeout(watchdogTimer);
    if (els.appLoader.hidden) return;
    els.appLoader.classList.add('done');
    setTimeout(() => { els.appLoader.hidden = true; }, 320);
  }

  function showFatal(err) {
    clearTimeout(watchdogTimer);
    els.appLoader.hidden = true;
    els.appLoader.classList.remove('done');

    const isFile = window.location.protocol === 'file:';
    els.appErrorTitle.textContent = isFile
      ? 'Нужен запущенный сервер'
      : 'Не удалось загрузить приложение';
    els.appErrorText.textContent = isFile
      ? 'Страница открыта как локальный файл (file://), поэтому браузер блокирует запросы к /api/*. Запустите сервер и откройте приложение по адресу http://localhost:3000.'
      : (err && err.isNetworkError)
        ? NETWORK_ERROR_MSG
        : (err && err.message) || 'Что-то пошло не так при запуске. Попробуйте ещё раз.';
    els.appErrorHint.hidden = !isFile;
    els.appError.hidden = false;
  }

  /* ---------- startup (retryable) ---------- */

  async function loadSessionAndData() {
    // 1) session check — a 401 inside api() redirects to /login.html itself
    const meData = await api('/api/auth/me');
    me = meData && meData.user ? meData.user : null;
    if (!me || !me.name) {
      // e.g. a static host answered 200 with HTML instead of the API
      throw new Error('Сервер вернул некорректный ответ для /api/auth/me. Приложению нужен Node-сервер (npm start), а не статический хостинг.');
    }
    els.userAvatar.textContent = me.name.trim().charAt(0).toUpperCase() || '·';
    els.userName.textContent = me.name;

    // 2) tasks + stats — a failure here is fatal too: an empty list would lie to the user
    const [taskData, stats] = await Promise.all([api('/api/tasks'), api('/api/stats')]);
    tasks = taskData.tasks;
    renderStats(stats);
    render();
    checkImport();
    if (!me.onboardingDone) els.onboardingCard.hidden = false;
  }

  async function startApp() {
    showLoader();
    try {
      await loadSessionAndData();
      dismissLoader();

      // mascot greeting — personal, aware of the user's history
      emit('greet', {
        name: me.name,
        isNew: !me.onboardingDone && tasks.length === 0,
        taskCount: tasks.length,
        activeCount: tasks.length - completedTotal(),
      });
      scheduleReminders();
    } catch (err) {
      if (err && err.message === 'unauthorized') return; // api() already redirected to /login.html
      showFatal(err);
    }
  }

  function bootstrapOnce() {
    renderToday();
    bind();
    els.appErrorRetry.addEventListener('click', () => startApp());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bootstrapOnce(); startApp(); });
  } else {
    bootstrapOnce();
    startApp();
  }
})();
