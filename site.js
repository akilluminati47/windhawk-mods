(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  document.documentElement.classList.add('js');

  // ---------- home: search and filters
  const grid = $('#mods');
  if (grid) {
    const q = $('#q');
    const count = $('#count');
    const empty = $('#empty');
    const buttons = $$('[data-filter]');
    let filter = 'all';
    const apply = () => {
      const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const card of $$('.card', grid)) {
        const ok = (filter === 'all' || card.dataset.status === filter) &&
          words.every(w => card.dataset.search.includes(w));
        card.hidden = !ok;
        if (ok) shown++;
      }
      count.textContent = shown === 1 ? '1 mod' : `${shown} mods`;
      empty.hidden = shown !== 0;
    };
    q.addEventListener('input', apply);
    buttons.forEach(b => b.addEventListener('click', () => {
      filter = b.dataset.filter;
      buttons.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      apply();
    }));
    document.addEventListener('keydown', ev => {
      if (ev.key === '/' && document.activeElement !== q && !ev.ctrlKey && !ev.metaKey) {
        ev.preventDefault();
        q.focus();
      } else if (ev.key === 'Escape' && document.activeElement === q) {
        q.value = '';
        apply();
      }
    });
    apply();
  }

  // ---------- mod page
  const main = $('[data-source]');
  if (!main) return;
  const srcUrl = main.dataset.source;
  let sourceText = null;
  let sourcePromise = null;
  const getSource = () => sourcePromise ||= fetch(srcUrl)
    .then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
    .then(t => (sourceText = t))
    .catch(err => { sourcePromise = null; throw err; });

  // tabs
  const tabs = $$('[role=tab]');
  const panelOf = t => document.getElementById(t.getAttribute('aria-controls'));
  const show = (tab, focus) => {
    tabs.forEach(t => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      panelOf(t).hidden = !on;
    });
    if (focus) tab.focus();
    if (tab.dataset.name === 'source') renderSource();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => {
      show(t);
      history.replaceState(null, '', t.dataset.name === 'details' ? location.pathname : '#' + t.dataset.name);
    });
    t.addEventListener('keydown', ev => {
      const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      ev.preventDefault();
      const next = tabs[(i + step + tabs.length) % tabs.length];
      show(next, true);
      history.replaceState(null, '', next.dataset.name === 'details' ? location.pathname : '#' + next.dataset.name);
    });
  });
  const fromHash = () => tabs.find(t => '#' + t.dataset.name === location.hash) || tabs[0];
  show(fromHash());
  addEventListener('hashchange', () => show(fromHash()));

  // source viewer
  let rendered = false;
  function renderSource() {
    if (rendered) return;
    const code = $('.src code');
    const gutter = $('.gutter');
    getSource().then(text => {
      if (rendered) return;
      rendered = true;
      code.textContent = text;
      const n = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
      let nums = '';
      for (let i = 1; i <= n; i++) nums += i + '\n';
      gutter.textContent = nums;
    }).catch(() => {
      code.innerHTML = '';
      const p = document.createElement('span');
      p.className = 'loading';
      p.textContent = 'The source could not be loaded here. Use Download instead.';
      code.append(p);
    });
  }

  // copy source
  const toast = $('.toast');
  let toastTimer;
  const say = (msg, bad) => {
    toast.textContent = msg;
    toast.classList.toggle('bad', !!bad);
    toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('on'), 2600);
  };
  const copyBtn = $('[data-copy]');
  // fetch ahead so the copy happens inside the click
  const warm = () => getSource().catch(() => {});
  copyBtn.addEventListener('pointerenter', warm, { once: true });
  copyBtn.addEventListener('focus', warm, { once: true });
  if ('requestIdleCallback' in window) requestIdleCallback(warm); else setTimeout(warm, 1200);

  // older copy path: works where the async clipboard API is refused
  const copyWithSelection = text => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    copyBtn.focus({ preventScroll: true });
    return ok;
  };

  copyBtn.addEventListener('click', async () => {
    let ok = false;
    if (sourceText !== null) {
      ok = copyWithSelection(sourceText);
      if (!ok) {
        try { await navigator.clipboard.writeText(sourceText); ok = true; } catch { ok = false; }
      }
    } else {
      try {
        if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
          const blob = getSource().then(t => new Blob([t], { type: 'text/plain' }));
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
        } else {
          await navigator.clipboard.writeText(await getSource());
        }
        ok = true;
      } catch {
        try { ok = copyWithSelection(await getSource()); } catch { ok = false; }
      }
    }
    if (ok) {
      const lines = sourceText ? sourceText.split('\n').length : 0;
      say(lines ? `Copied ${lines.toLocaleString()} lines. Paste them into Windhawk's editor.` : 'Copied. Paste it into Windhawk\'s editor.');
    } else {
      say('Your browser blocked copying. Use Download instead.', true);
    }
  });
})();
