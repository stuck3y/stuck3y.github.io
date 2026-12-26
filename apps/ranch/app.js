(() => {
  const pages = [...document.querySelectorAll('.page')];
  const sel = document.getElementById('jump');
  const names = [
    'Cover',
    'The Hidden Valley',
    'Lord of Ranch',
    'Halo Night, 2009',
    'Red Ranch of Death',
    'The Singularity',
    'Character dossier',
  ];
  let n = 0;
  function show(i, scroll = true) {
    n = Math.max(0, Math.min(pages.length - 1, i));
    pages.forEach((p, k) => {
      p.classList.toggle('active', k === n);
      p.setAttribute('aria-hidden', k !== n ? 'true' : 'false');
    });
    sel.value = String(n);
    document.getElementById('counter').textContent = names[n] + ' · ' + (n + 1) + ' of ' + pages.length;
    document.getElementById('progress').style.width = ((n + 1) / pages.length) * 100 + '%';
    ['prev', 'prev-bottom'].forEach((id) => (document.getElementById(id).disabled = n === 0));
    ['next', 'next-bottom'].forEach((id) => (document.getElementById(id).disabled = n === pages.length - 1));
    try {
      history.replaceState(null, '', '#page-' + (n + 1));
    } catch (e) {}
    if (scroll) window.scrollTo({ top: 0, behavior: 'instant' });
  }
  ['prev', 'prev-bottom'].forEach((id) =>
    document.getElementById(id).addEventListener('click', () => show(n - 1)),
  );
  ['next', 'next-bottom'].forEach((id) =>
    document.getElementById(id).addEventListener('click', () => show(n + 1)),
  );
  sel.addEventListener('change', () => show(Number(sel.value)));
  document.getElementById('print').addEventListener('click', () => window.print());
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('select,input,textarea,button') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      show(n + 1);
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      show(n - 1);
    }
  });
  const saved = location.hash.match(/^#page-([1-7])$/);
  show(saved ? Number(saved[1]) - 1 : 0, false);
})();
