/* ============================================================
   Reminder Universe — mascot.js (v2.1)
   «Огненный дух» — living companion system.

   Architecture:
   - Centralized state machine (single active state, priorities,
     durations, auto-return to idle, conflict protection).
   - Gaze layer: pupil tracking + side-view swap (does not fight
     the state machine — it only overlays on front-view states).
   - Blink scheduler (art-native blink sprite).
   - Idle antic scheduler (random life: bob, look around, stretch,
     playful blips, tips) with anti-repetition.
   - Inactivity: exactly 30s of no interaction → sleeping; any
     interaction plays a wake-up animation back to idle. Important
     animations are never interrupted (graceful wait).
   - Event bus: listens to `mascot:*` CustomEvents dispatched by
     script.js (drop-in compatible with any app code).
   - Effects layer (emoji particles) + speech bubble.
   - Honors prefers-reduced-motion (no continuous movement,
     no particles; state changes and messages remain).

   Public API: window.Mascot.play(name, opts), .say(text), .fx(type)
   ============================================================ */

(() => {
  'use strict';

  const ART = 'assets/mascot/';
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const REDUCED = () => reducedQuery.matches;

  /* ---------- DOM ---------- */

  const root = document.getElementById('fireMascot');
  if (!root) return;
  const bubble = document.getElementById('mascotBubble');
  const art = document.getElementById('mascotArt');
  const motion = art.querySelector('.mascot-motion');
  const img = document.getElementById('mascotImage');
  const shadow = art.querySelector('.mascot-shadow');
  const effects = document.getElementById('mascotEffects');
  const eyesBox = document.getElementById('mascotEyes');
  const pupilEls = [
    document.getElementById('mascotLeftPupil').closest('.mascot-eye'),
    document.getElementById('mascotRightPupil').closest('.mascot-eye'),
  ];

  /* ---------- sprite registry ---------- */

  const SPRITES = [
    'front', 'front-blink', 'left', 'right', 'back', 'top', 'bottom',
    'happy', 'surprised', 'sad', 'angry', 'embarrassed', 'scared',
    'thinking', 'bored', 'sleepy', 'excited', 'shocked', 'love',
    'run', 'jump', 'fly', 'power', 'sit', 'playful',
  ];
  SPRITES.forEach((n) => { const i = new Image(); i.src = ART + n + '.png'; });

  /* ---------- state machine table ----------
     eyes: pupil overlay allowed on this state's sprite
     sticky: stays until user activity (sleeping)          */

  const STATES = {
    /* eyes:true only for states whose sprite is the front view
       (overlay pupils must exactly cover the drawn eyes). Sprites
       with their own closed/big eyes (happy, surprised, sleepy, sit…)
       keep the hand-drawn face — no overlay there. */
    idle:        { sprite: 'front',       anim: 'anim-breathe',      prio: 0, eyes: true },
    calm:        { sprite: 'front',       anim: 'anim-breathe-deep', prio: 1, dur: 6000, eyes: true },
    sit:         { sprite: 'sit',         anim: 'anim-breathe-deep', prio: 1, dur: 8000 },
    happy:       { sprite: 'happy',       anim: 'anim-bounce',       prio: 2, dur: 3200 },
    excited:     { sprite: 'excited',     anim: 'anim-excited',      prio: 3, dur: 3800, fx: 'stars' },
    celebrating: { sprite: 'jump',        anim: 'anim-jump',         prio: 4, dur: 4300, fx: 'confetti' },
    celebratingFly: { sprite: 'fly',      anim: 'anim-float',        prio: 4, dur: 3800, fx: 'confetti' },
    greeting:    { sprite: 'happy',       anim: 'anim-wave',         prio: 3, dur: 3600 },
    sad:         { sprite: 'sad',         anim: 'anim-slump',        prio: 2, dur: 4200 },
    surprised:   { sprite: 'surprised',   anim: 'anim-pop',          prio: 3, dur: 2600 },
    scared:      { sprite: 'scared',      anim: 'anim-tremble',      prio: 3, dur: 2800 },
    angry:       { sprite: 'angry',       anim: 'anim-shake',        prio: 3, dur: 3200, fx: 'steam' },
    embarrassed: { sprite: 'embarrassed', anim: 'anim-shy',          prio: 2, dur: 3800 },
    sleepy:      { sprite: 'sleepy',      anim: 'anim-drowse',       prio: 2, dur: 6500, fx: 'zzz' },
    sleeping:    { sprite: 'sleepy',      anim: 'anim-sleep',        prio: 2, sticky: true, fx: 'zzzLoop' },
    bored:       { sprite: 'bored',       anim: 'anim-bored',        prio: 2, dur: 6500 },
    curious:     { sprite: 'front',       anim: 'anim-tilt',         prio: 3, dur: 4200, eyes: true, scan: true },
    thinking:    { sprite: 'thinking',    anim: 'anim-think',        prio: 3, dur: 4600, fx: 'thought' },
    confused:    { sprite: 'thinking',    anim: 'anim-wobble',       prio: 2, dur: 4200, fx: 'question' },
    confident:   { sprite: 'power',       anim: 'anim-power',        prio: 2, dur: 3800 },
    love:        { sprite: 'love',        anim: 'anim-float',        prio: 3, dur: 3800, fx: 'hearts' },
    shocked:     { sprite: 'shocked',     anim: 'anim-pop',          prio: 4, dur: 2800, fx: 'alert' },
    playful:     { sprite: 'playful',     anim: 'anim-bounce',       prio: 2, dur: 3200 },
    run:         { sprite: 'run',         anim: 'anim-dash',         prio: 3, dur: 2200 },
  };

  /* ---------- phrase pools (RU, anti-repetition bags) ---------- */

  const PHRASES = {
    greetNew: ['Добро пожаловать, {name}! Я твой огненный помощник 🔥', '{name}, рад знакомству! Добавь первую задачу — я помогу!', 'Привет, {name}! Вместе мы всё подожжём! 🔥'],
    greetEmpty: ['Список пуст — идеальное начало! С чего начнём?', 'Привет! Давай спланируем день вместе!'],
    greetTasks: ['С возвращением! Задач в списке: {n}. Погнали! 🔥', 'Привет! Задач на сегодня: {n}. Справимся!', 'Я готов помогать. Твой план ждёт!'],
    greetActive: ['Активных задач: {n}. Начнём с первой?', 'План на день готов? Я подскажу, с чего начать!'],
    encourage: ['У тебя {n} задач в ожидании. По одной — и готово! 💪', 'Пара задач — и день закрыт!', 'Задачки сами себя не сделают 🙂 Подкреплю огоньком!', 'Немного прогресса — и серия вырастет 🔥'],
    taskAdded: ['Записал! Не подведу 🔥', 'Новая задача — новый шаг!', 'Вношу в список! ✍️', 'Отличный план, поддержу огоньком!'],
    taskAddedHigh: ['Задача с огнём 🌶️ — берёмся сразу!', 'Высокий приоритет? Серьёзно!'],
    completed: ['Готово? Ты супер! 🎉', 'Плюс один к победе!', 'Так держать! 🔥', 'Сгорело с блеском! ✨', 'Ещё одна задачка позади!', 'Маленькая победа — большое пламя!'],
    milestoneTasks: ['{n} задач выполнено! Ты легенда! 🏆', 'Целых {n} побед! Я горжусь! 🎇'],
    milestoneFirst: ['Первая выполненная задача! Начало положено! 🔥', 'Первая победа! Я так рад! 🎉'],
    milestoneStreak: ['🔥 {n} {p} подряд! Серия — огонь!', '{n} {p} без пропусков! Неудержимо!'],
    reopened: ['Ой, вернули задачу? Бывает!', 'Задача снова в деле. Ничего!'],
    deleted: ['Убрал. Чистота — это тоже прогресс!', 'Удалено! Меньше шума в плане.', 'Иногда удалить — тоже решение 🙂'],
    deletedHigh: ['Ой, важная задача удалена... Ладно, твоё право!'],
    mistake: ['Ничего страшного, попробуй ещё раз!', 'Ошибки — часть пути 🙂', 'Всё поправимо! Заполни название и вперёд!', 'Так, что-то пропущено. Я подожду 🙂'],
    filter: ['Смотрю на «{f}»!', 'Переключаюсь! 🔥', 'Другой ракурс — приятно!'],
    reminder: ['🔔 Напоминание! Смотри баннер', 'Тик-так! Задача зовёт!', 'Пора! Не прозевай ⏰'],
    dialogNew: ['Что за задача? Расскажи!', 'Создаём что-то крутое? 👀', 'Диктуй — запишу!'],
    dialogEdit: ['Уточняем детали?', 'Хм, что изменим?'],
    dialogCancel: ['Подумай, я подожду 🙂', 'Ничего, потом вернёмся!'],
    emptyAll: ['Тут пока пусто... Добавь первую задачу?', 'Пустота — простор для планов!'],
    emptyActive: ['Всё сделано! Я так горд! ✨', 'Активных задач нет — заслужил отдых!'],
    emptyCompleted: ['Пока ничего не завершено. Начнём?', 'Завершённые появятся здесь!'],
    bored: ['Пузико остывает... Скучновато.', 'Полежу-ка я на бочке...', 'Может, добавим задачку? 🥺'],
    sleepy: ['Реснички тяжелеют 💤', 'Я чуть-чуть прилягу...'],
    wake: ['А?! Я не спал! 👀', 'Я тут! Что пропустил?', 'Растормошил! 🔥'],
    poke1: ['Хи-хи, щекотно!', 'Ня! Тёпленький я 🔥', 'Ещё! Ещё!', 'Привет-привет! 👋'],
    poke2: ['Ой! Ты чего? 😮', 'Ай, ну хватит)', 'Тише, тише!'],
    pokeAngry: ['Эй! Хватит щекотать! 😤', 'Ну всё, раздуваюсь! 🔥💢', 'Я жгучий, аккуратнее!'],
    love: ['Обнимаю! 💗', 'Ты мой любимый человек 💛', 'Взаимно! ❤️'],
    tips: ['Совет: большие задачи дели на шаги ✦', 'Маленькие шаги — большие результаты 🔥', 'Выполни одну задачу — серия продолжится!', 'Планируй вечер вечером — утро скажет спасибо ✦'],
    welcomeBack: ['С возвращением! Я скучал 👀', 'Ты ушёл, а я грел твой план 🔥', 'Опять ты! Отлично!'],
    notifOn: ['Теперь я смогу кричать громче! 🔔', 'Уведомления включены!'],
    notifOff: ['Бывает... Я буду тихонько светить тут.', 'Ладно, обойдёмся баннером 🙂'],
    sortChanged: ['Разложим по полочкам!', 'Хм, новый порядок...'],
    reminderOff: ['Убрал уведомление — я не в обиде 🙂'],
  };

  const bags = new Map();
  function pick(poolName) {
    const src = PHRASES[poolName];
    if (!src) return '';
    let bag = bags.get(poolName);
    if (!bag || bag.length === 0) {
      bag = src.slice();
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      bags.set(poolName, bag);
    }
    return bag.pop();
  }

  const rand = (min, max) => min + Math.random() * (max - min);
  const randInt = (min, max) => Math.floor(rand(min, max + 1));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  // russian plural: plural(3, 'день', 'дня', 'дней') → 'дня'
  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function milestoneMessage(type, value) {
    if (type === 'streak') {
      const p = plural(value, 'день', 'дня', 'дней');
      return pick('milestoneStreak').replace('{n}', String(value)).replace('{p}', p);
    }
    if (value === 1) return pick('milestoneFirst');
    return pick('milestoneTasks').replace('{n}', String(value));
  }

  /* ---------- speech bubble ---------- */

  let bubbleTimer = null;
  function say(text, hold = 3800) {
    if (!text || !bubble) return;
    bubble.textContent = text;
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove('show'), hold);
  }

  /* ---------- effects layer ---------- */

  const FX = {
    stars:    { emojis: ['✨', '⭐', '✨'], count: 4, mode: 'rise' },
    confetti: { emojis: ['🎉', '✨', '🌟', '🎊', '⭐'], count: 7, mode: 'fall' },
    hearts:   { emojis: ['💗', '💕', '❤️'], count: 3, mode: 'heart' },
    steam:    { emojis: ['💨', '💢'], count: 2, mode: 'pop' },
    thought:  { emojis: ['💭'], count: 1, mode: 'pop' },
    question: { emojis: ['❓', '⁉️'], count: 2, mode: 'pop' },
    alert:    { emojis: ['❗', '❗'], count: 2, mode: 'pop' },
    zzz:      { emojis: ['💤'], count: 2, mode: 'zzz' },
    zzzLoop:  { emojis: ['💤'], count: 1, mode: 'loop' },
    dust:     { emojis: ['·', '•'], count: 3, mode: 'pop' },
  };

  let loopTimer = null;

  function spawnFx(kind) {
    if (REDUCED() || !effects) return;
    const cfg = FX[kind];
    if (!cfg) return;
    for (let i = 0; i < cfg.count; i++) {
      const el = document.createElement('span');
      el.className = 'fx fx-' + cfg.mode;
      el.textContent = cfg.emojis[randInt(0, cfg.emojis.length - 1)];
      el.style.left = `${rand(26, 68)}%`;
      el.style.top = `${rand(22, 44)}%`;
      if (cfg.mode === 'fall') {
        el.style.setProperty('--fx-dx', `${rand(-24, 24)}px`);
        el.style.top = '8%';
      }
      el.style.animationDelay = `${i * rand(0.09, 0.18)}s`;
      el.style.fontSize = `${rand(14, 22)}px`;
      effects.appendChild(el);
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }
  }

  function startZzzLoop() {
    stopZzzLoop();
    if (REDUCED()) return;
    loopTimer = setInterval(() => {
      if (!effects) return;
      const el = document.createElement('span');
      el.className = 'fx fx-zzz';
      el.textContent = '💤';
      el.style.left = `${rand(58, 72)}%`;
      el.style.top = `${rand(14, 26)}%`;
      el.style.fontSize = `${rand(14, 20)}px`;
      effects.appendChild(el);
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }, 2300);
  }

  function stopZzzLoop() {
    clearInterval(loopTimer);
    loopTimer = null;
  }

  /* ---------- sprite management ---------- */

  let currentSprite = 'front';
  function setSprite(name, { blip = true } = {}) {
    if (name === currentSprite) return;
    currentSprite = name;
    if (REDUCED()) blip = false;
    img.src = ART + name + '.png';
    if (blip) {
      img.classList.remove('is-blip');
      void img.offsetWidth; // restart animation
      img.classList.add('is-blip');
    }
  }

  function setEyesVisible(visible) {
    eyesBox.classList.toggle('hidden-eyes', !visible);
  }

  function setShadowAir(on) {
    shadow.classList.toggle('air', on);
  }

  /* ============================================================
     Central state machine
     ============================================================ */

  let current = { name: 'idle', def: STATES.idle };
  let endTimer = null;
  let stateTimers = [];
  let idleAnticTimer = null;
  let scanTimer = null;
  let greeted = false;

  function clearStateTimers() {
    stateTimers.forEach((t) => clearTimeout(t));
    stateTimers = [];
    clearInterval(scanTimer);
    scanTimer = null;
    stopZzzLoop();
    setShadowAir(false);
  }

  function later(fn, ms) {
    const t = setTimeout(fn, ms);
    stateTimers.push(t);
    return t;
  }

  function allowedToInterrupt(def, opts) {
    if (opts.force) return true;
    const activeDef = current.def;
    if (activeDef.sticky) return opts.prio >= 5;      // only user actions wake sleep
    return (opts.prio || 0) > (activeDef.prio || 0);
  }

  function play(name, opts = {}) {
    const def = STATES[name];
    if (!def) return;

    if (!allowedToInterrupt(def, { prio: def.prio, ...opts })) return;

    clearTimeout(endTimer);
    clearStateTimers();

    current = { name, def, endsAt: def.dur ? Date.now() + (opts.duration || def.dur) : null };

    // sprite + movement
    setSprite(def.sprite);
    motion.className = 'mascot-motion ' + def.anim;
    if (!REDUCED()) void motion.offsetWidth;

    setEyesVisible(!!def.eyes && !def.sticky);

    if (def.fx) {
      if (def.fx === 'zzzLoop') startZzzLoop();
      else spawnFx(def.fx);
    }

    // shadow squash during big jumps (approx apex timing)
    if (def.anim === 'anim-jump' && !REDUCED()) {
      later(() => setShadowAir(true), 260);
      later(() => setShadowAir(false), 780);
      later(() => setShadowAir(true), 1210);
      later(() => setShadowAir(false), 1730);
    }

    // auto look-around while curious (yield to live pointer tracking)
    if (def.scan && !REDUCED()) {
      scanTimer = setInterval(() => {
        if (pointerNear) return;
        const dir = Math.random() < 0.5 ? -1 : 1;
        setPupils(dir * rand(3, 4.2), rand(-1.5, 1.5));
        if (Math.random() < 0.35) flashGaze(dir > 0 ? 'right' : 'left', 900);
      }, 950);
    }

    if (opts.message) say(opts.message);

    if (current.endsAt) {
      endTimer = setTimeout(() => goIdle(), opts.duration || def.dur);
    }
    scheduleBlink();
  }

  function goIdle() {
    clearTimeout(endTimer);
    clearStateTimers();
    current = { name: 'idle', def: STATES.idle, endsAt: null };
    setSprite('front', { blip: false });
    motion.className = 'mascot-motion anim-breathe';
    setEyesVisible(true);
    setPupils(0, 0);
    setLean(0);
    scheduleBlink();
    scheduleIdleAntic();
    // NB: таймер бездействия здесь НЕ пересоздаётся — отсчёт «30 c до сна»
    // привязан к последней АКТИВНОСТИ ПОЛЬОВАТЕЛЯ (scheduleInactivity в
    // обработчиках событий), иначе внутренние переходы состояний вечно
    // отодвигали бы сон. Если в момент срабатывания таймера играет
    // transient-анимация, trySleep деликатно дождётся её конца.
  }

  /* ============================================================
     Gaze layer (pupil tracking + side-view flash)
     ============================================================ */

  let gazeSpriteTimer = null;
  let gazeSprite = null; // 'left' | 'right' while flashing
  let gazeResetTimer = null;
  let pointerNear = false;

  function setPupils(px, py) {
    pupilEls.forEach((el) => {
      el.style.setProperty('--px', `${px.toFixed(1)}px`);
      el.style.setProperty('--py', `${py.toFixed(1)}px`);
    });
  }

  function setLean(deg) {
    art.style.transform = `rotate(${deg.toFixed(2)}deg)`;
  }

  const FRONT_EYE_STATES = ['idle', 'calm', 'curious'];

  function flashGaze(side, ms = 1100) {
    if (!FRONT_EYE_STATES.includes(current.name) || current.name === 'sleeping') return;
    gazeSprite = side;
    setSprite(side === 'left' ? 'left' : 'right', { blip: false });
    setEyesVisible(false);
    clearTimeout(gazeSpriteTimer);
    gazeSpriteTimer = setTimeout(() => {
      gazeSprite = null;
      setSprite(current.def.sprite, { blip: false });
      setEyesVisible(!!current.def.eyes && current.name !== 'sleeping');
    }, ms);
  }

  function gazeReset() {
    setPupils(0, 0);
    setLean(0);
  }

  function handlePointer(x, y) {
    if (REDUCED()) return;
    if (current.name === 'sleeping' || current.name === 'sleepy' || current.name === 'bored') return;

    const rect = art.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.hypot(dx, dy);

    pointerNear = dist < 340;

    // side-view glance works at any distance (front-view states only)
    if (Math.abs(dx) > 120 && current.def.eyes && !gazeSprite) {
      flashGaze(dx > 0 ? 'right' : 'left', 1300);
    }

    if (pointerNear) {
      // pupils (only when overlay eyes are on screen)
      if (current.def.eyes) {
        const unit = rect.width / 170; // scale-independent travel
        setPupils(clamp(dx * 0.012, -4, 4) * unit, clamp(dy * 0.014, -2.6, 2.6) * unit);
      }
      // subtle whole-body lean
      setLean(clamp(dx * 0.006, -5, 5));
      clearTimeout(gazeResetTimer);
      gazeResetTimer = setTimeout(gazeReset, 1600);
    } else {
      clearTimeout(gazeResetTimer);
      gazeResetTimer = setTimeout(gazeReset, 1400);
    }
  }

  let rafPending = false;
  let lastPointer = { x: 0, y: 0 };
  window.addEventListener('mousemove', (e) => {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      handlePointer(lastPointer.x, lastPointer.y);
    });
  }, { passive: true });

  // look toward click targets (buttons, inputs) — «реагирует на действия»
  document.addEventListener('click', (e) => {
    if (REDUCED()) return;
    if (art.contains(e.target)) return;
    const rect = art.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    if (current.def.eyes && current.name !== 'sleeping') {
      const unit = rect.width / 170;
      setPupils(clamp(dx * 0.01, -3.6, 3.6) * unit, clamp(dy * 0.012, -2.4, 2.4) * unit);
    }
    setLean(clamp(dx * 0.005, -4, 4));
    clearTimeout(gazeResetTimer);
    gazeResetTimer = setTimeout(gazeReset, 1500);
  }, true);

  /* ============================================================
     Blink scheduler
     ============================================================ */

  let blinkTimer = null;
  let blinking = false;

  function scheduleBlink() {
    clearTimeout(blinkTimer);
    const [lo, hi] = REDUCED() ? [6000, 9500] : [2800, 6800];
    blinkTimer = setTimeout(doBlink, rand(lo, hi));
  }

  function doBlink() {
    if (!blinking && FRONT_EYE_STATES.includes(current.name) && currentSprite === 'front' && !gazeSprite) {
      blinking = true;
      setEyesVisible(false);
      setSprite('front-blink', { blip: false });
      setTimeout(() => {
        setSprite('front', { blip: false });
        setEyesVisible(!!current.def.eyes && current.name !== 'sleeping');
        blinking = false;
      }, 145);
    }
    scheduleBlink();
  }

  /* ============================================================
     Idle antic scheduler (random life when nothing happens)
     ============================================================ */

  function scheduleIdleAntic() {
    clearTimeout(idleAnticTimer);
    if (current.name !== 'idle') return;
    idleAnticTimer = setTimeout(idleAntic, rand(6500, 14000));
  }

  function idleAntic() {
    if (current.name !== 'idle' || document.hidden) { scheduleIdleAntic(); return; }
    const roll = Math.random();
    if (roll < 0.30) {
      // look around
      later(() => setPupils(rand(2.5, 4), rand(-2, 1)), 0);
      later(() => setPupils(rand(-4, -2.5), rand(-1, 2)), 750);
      later(() => setPupils(0, 0), 1500);
      if (Math.random() < 0.4) flashGaze(Math.random() < 0.5 ? 'left' : 'right', 1000);
    } else if (roll < 0.50) {
      motion.className = 'mascot-motion anim-bob';
      later(() => { if (current.name === 'idle') motion.className = 'mascot-motion anim-breathe'; }, 2850);
    } else if (roll < 0.60) {
      play('sit', { message: Math.random() < 0.3 ? pick('tips') : undefined });
      return; // sit returns to idle via its own duration
    } else if (roll < 0.70) {
      motion.className = 'mascot-motion anim-stretch';
      later(() => { if (current.name === 'idle') motion.className = 'mascot-motion anim-breathe'; }, 2150);
    } else if (roll < 0.80) {
      play('happy', { duration: 1800 });
      return;
    } else if (roll < 0.88) {
      play('playful', { duration: 2600 });
      return;
    } else if (roll < 0.94) {
      say(pick('tips'), 4200);
    } else {
      motion.className = 'mascot-motion anim-breathe-deep';
      later(() => { if (current.name === 'idle') motion.className = 'mascot-motion anim-breathe'; }, 4600);
    }
    scheduleIdleAntic();
  }

  /* ============================================================
     Inactivity monitor: ровно 30 c бездействия → sleeping → wake.
     Короткая реплика «заскучал» на 18-й секунде сохраняет старый
     характер, но сну не мешает. Важные анимации (celebrating,
     greeting, reminder…) не прерываются: таймер сна деликатно ждёт
     их штатного завершения и уводит в сон сразу после.
     ============================================================ */

  const INACTIVITY_SLEEP_MS = 30000;
  const INACTIVITY_BORED_MS = 18000;
  let sleepTimer = null;
  let boredTimer = null;
  let sleepGraceTimer = null;

  function clearInactivityTimers() {
    clearTimeout(sleepTimer);
    clearTimeout(boredTimer);
    clearTimeout(sleepGraceTimer);
    sleepTimer = boredTimer = sleepGraceTimer = null;
  }

  // единственный таймер сна: пересоздаётся при любой активности,
  // параллельных таймеров не бывает
  function scheduleInactivity() {
    clearInactivityTimers();
    sleepTimer = setTimeout(trySleep, INACTIVITY_SLEEP_MS);
    boredTimer = setTimeout(() => {
      if (current.name === 'idle') play('bored', { message: pick('bored') });
    }, INACTIVITY_BORED_MS);
  }

  function trySleep() {
    sleepTimer = null;
    if (current.name === 'sleeping') return;           // уже спит — не перезапускаем
    if (current.name === 'idle') return enterSleep();
    // состояние с важной анимацией — ждём его конца и засыпаем следом
    const remain = current.endsAt ? current.endsAt - Date.now() : 1200;
    sleepGraceTimer = setTimeout(trySleep, Math.max(400, remain + 150));
  }

  function enterSleep() {
    play('sleeping', { force: true });
    say('💤 zzz...', 2400);
  }

  function wakeUp() {
    if (['bored', 'sleepy', 'sleeping'].includes(current.name)) {
      // плавное пробуждение: удивление → авто-возврат в idle → обычное поведение
      play('surprised', { force: true, duration: 2200, message: pick('wake') });
      return true;
    }
    return false;
  }

  const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  let moveThrottle = 0;
  activityEvents.forEach((ev) =>
    window.addEventListener(ev, () => {
      wakeUp();
      scheduleInactivity();
    }, { passive: true }));
  // мышь и скролл: пробуждение — на каждое событие, перезапуск таймера —
  // с троттлингом, чтобы не пересоздавать таймеры на каждый тик
  window.addEventListener('mousemove', () => {
    wakeUp();
    const now = Date.now();
    if (now - moveThrottle > 2000) {
      moveThrottle = now;
      scheduleInactivity();
    }
  }, { passive: true });
  window.addEventListener('scroll', () => {
    wakeUp();
    const now = Date.now();
    if (now - moveThrottle > 1000) {
      moveThrottle = now;
      scheduleInactivity();
    }
  }, { passive: true });

  /* ============================================================
     Interactions with the mascot itself
     ============================================================ */

  let pokeCount = 0;
  let pokeWindowTimer = null;
  let pokeCooldownUntil = 0;

  function poke() {
    const now = Date.now();
    if (now < pokeCooldownUntil) return;
    pokeCount += 1;
    clearTimeout(pokeWindowTimer);
    pokeWindowTimer = setTimeout(() => { pokeCount = 0; }, 2400);

    if (pokeCount === 1) {
      const choice = Math.random();
      if (choice < 0.4) play('playful', { message: pick('poke1') });
      else if (choice < 0.7) play('happy', { message: pick('poke1') });
      else play('surprised', { message: pick('poke1') });
    } else if (pokeCount === 2) {
      play('surprised', { force: true, message: pick('poke2') });
    } else {
      play('angry', { force: true, message: pick('pokeAngry') });
      pokeCount = 0;
      pokeCooldownUntil = now + 6000;
    }
  }

  art.addEventListener('click', poke);
  art.addEventListener('dblclick', () => {
    play('love', { message: pick('love') });
  });
  art.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      poke();
    }
  });

  let hoverTipAt = 0;
  art.addEventListener('mouseenter', () => {
    if (REDUCED()) return;
    if (Math.random() < 0.3 && Date.now() - hoverTipAt > 45000 && current.name === 'idle') {
      hoverTipAt = Date.now();
      say(pick('tips'), 3600);
    }
  });

  /* ============================================================
     Event bus — reactions to application events
     ============================================================ */

  function onBus(name, handler) {
    document.addEventListener('mascot:' + name, (e) => handler(e.detail || {}));
  }

  onBus('greet', (d) => {
    greeted = true;
    if (!REDUCED()) {
      art.classList.add('entering');
      setTimeout(() => art.classList.remove('entering'), 800);
    }
    const name = d.name ? String(d.name).trim() : '';
    const pool = d.isNew ? 'greetNew'
      : (d.taskCount || 0) === 0 ? 'greetEmpty'
      : (d.activeCount || 0) === 0 ? 'greetTasks' : 'greetActive';
    let msg = pick(pool).replace('{n}', String(d.taskCount ?? ''));
    if (name) msg = msg.replace('{name}', name);
    else msg = msg.replace('{name}, ', '').replace('{name}', 'друг');
    setTimeout(() => {
      play('greeting', { force: true, message: msg });
      scheduleInactivity();
      scheduleIdleAntic();
      // encouragement for unfinished work (v3: user-aware)
      if ((d.activeCount || 0) > 0 && !d.isNew) {
        setTimeout(() => {
          if (current.name === 'idle' && Math.random() < 0.7) {
            play('happy', { duration: 2200, message: pick('encourage').replace('{n}', String(d.activeCount)) });
          }
        }, 6000);
      }
    }, REDUCED() ? 250 : 720);
  });

  onBus('task-added', (d) => {
    if (d.priority === 'high') play('confident', { message: pick('taskAddedHigh') });
    else play('happy', { message: Math.random() < 0.7 ? pick('taskAdded') : undefined });
  });

  onBus('task-completed', (d) => {
    if (d.milestone) return; // the dedicated 'milestone' event handles the celebration
    const useExcited = Math.random() < 0.35;
    play(useExcited ? 'excited' : 'happy', {
      message: Math.random() < 0.75 ? pick('completed') : undefined,
    });
  });

  function celebrate(message) {
    if (Math.random() < 0.4) play('celebratingFly', { force: true, message });
    else play('celebrating', { force: true, message });
  }

  onBus('milestone', (d) => {
    celebrate(milestoneMessage(d.type, d.value));
    if (!REDUCED()) setTimeout(() => spawnFx('confetti'), 1400);
  });

  onBus('task-reopened', () => {
    play('confused', { message: Math.random() < 0.7 ? pick('reopened') : undefined });
  });

  onBus('task-deleted', (d) => {
    if (d.priority === 'high') play('shocked', { message: pick('deletedHigh') });
    else play('sad', { duration: 3200, message: Math.random() < 0.7 ? pick('deleted') : undefined });
  });

  onBus('task-edited', () => {
    play('thinking', { duration: 2200 });
  });

  onBus('validation-error', () => {
    play('embarrassed', { message: Math.random() < 0.85 ? pick('mistake') : undefined });
  });

  const FILTER_NAMES = { all: 'Входящие', active: 'Активные', completed: 'Выполненные' };

  onBus('filter-changed', (d) => {
    const fname = FILTER_NAMES[d.filter] || '';
    play('run', { message: Math.random() < 0.4 ? pick('filter').replace('{f}', fname) : undefined });
  });

  onBus('sort-changed', () => {
    play('thinking', { duration: 1800, message: Math.random() < 0.35 ? pick('sortChanged') : undefined });
  });

  onBus('dialog-open', (d) => {
    play(d.mode === 'edit' ? 'thinking' : 'curious', {
      message: Math.random() < 0.8 ? pick(d.mode === 'edit' ? 'dialogEdit' : 'dialogNew') : undefined,
    });
  });

  onBus('dialog-cancelled', () => {
    if (Math.random() < 0.4) play('sleepy', { duration: 2600, message: pick('dialogCancel') });
  });

  onBus('reminder', () => {
    play('shocked', { message: pick('reminder') });
  });

  onBus('reminder-dismissed', () => {
    play('calm', { duration: 2600, message: Math.random() < 0.5 ? pick('reminderOff') : undefined });
  });

  onBus('empty-state', (d) => {
    const pool = d.filter === 'active' ? 'emptyActive'
      : d.filter === 'completed' ? 'emptyCompleted' : 'emptyAll';
    if (Math.random() < 0.8) play('curious', { message: pick(pool) });
  });

  onBus('notifications-on', (d) => {
    if (d.ok) play('excited', { message: pick('notifOn') });
    else play('sad', { duration: 2800, message: pick('notifOff') });
  });

  /* ============================================================
     Visibility: pause life when hidden, welcome back on return
     ============================================================ */

  let hiddenAt = null;

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      clearTimeout(idleAnticTimer);
      clearInactivityTimers(); // в скрытой вкладке отсчёт бездействия на паузе
      clearTimeout(blinkTimer);
    } else {
      const away = hiddenAt ? (Date.now() - hiddenAt) / 1000 : 0;
      hiddenAt = null;
      if (away > 90) {
        play('surprised', { force: true, duration: 2000 });
        setTimeout(() => play('happy', { message: pick('welcomeBack') }), 2100);
      } else if (current.name !== 'idle' && current.endsAt && current.endsAt < Date.now()) {
        goIdle();
      }
      scheduleBlink();
      scheduleIdleAntic();
      scheduleInactivity();
    }
  });

  /* ---------- public API ---------- */

  window.Mascot = {
    play,
    say,
    fx: spawnFx,
    state: () => current.name,
  };
})();
