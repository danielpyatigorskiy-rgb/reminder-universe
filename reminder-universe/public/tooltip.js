/* ============================================================
   Reminder Universe — tooltip.js
   Touch support for the CSS [data-tip] tooltips.
   On desktop the pure-CSS :hover / :focus-visible rules work as
   before. On touch screens (where hover does not exist or sticks
   after a tap) a tap toggles the .tip-open class for ~3 seconds;
   a tap elsewhere, scrolling or Escape closes it immediately.
   ============================================================ */(() => {
  'use strict';

  let hideTimer = null;

  function closeTips() {
    clearTimeout(hideTimer);
    document.querySelectorAll('[data-tip].tip-open').forEach((el) => el.classList.remove('tip-open'));
  }

  document.addEventListener('touchstart', (e) => {
    // touchstart бывает только на тач-экранах, поэтому отдельная проверка
    // (hover: none) не нужна: на десктопе работает чистый CSS :hover
    const holder = e.target.closest('[data-tip]');
    const wasOpen = holder && holder.classList.contains('tip-open');
    closeTips();
    if (holder && !wasOpen) {
      holder.classList.add('tip-open');
      hideTimer = setTimeout(closeTips, 3000);
    }
  }, { passive: true });

  window.addEventListener('scroll', closeTips, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTips(); });
})();
