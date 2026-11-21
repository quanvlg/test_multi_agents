(function () {
  var root = document.documentElement;
  try {
    var t = localStorage.getItem('theme');
    if (t) root.setAttribute('data-theme', t);
  } catch (e) {}
  document.getElementById('theme').onclick = function () {
    var dark =
      root.getAttribute('data-theme') === 'dark' ||
      (!root.getAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches);
    var next = dark ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try {
      localStorage.setItem('theme', next);
    } catch (e) {}
    location.reload();
  };
  document.getElementById('menu').onclick = function () {
    document.getElementById('side').classList.toggle('open');
  };

  if (window.mermaid) {
    var dark =
      root.getAttribute('data-theme') === 'dark' ||
      (!root.getAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches);
    mermaid.initialize({ startOnLoad: true, theme: dark ? 'dark' : 'default', securityLevel: 'strict' });
  }

  var idx = null,
    q = document.getElementById('q'),
    box = document.getElementById('results');
  function load() {
    if (idx) return Promise.resolve(idx);
    return fetch('search.json')
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        idx = j;
        return j;
      });
  }
  function esc(s) {
    return s.replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  q.addEventListener('input', function () {
    var term = q.value.trim().toLowerCase();
    if (term.length < 2) {
      box.hidden = true;
      return;
    }
    load().then(function (data) {
      var hits = data
        .map(function (p) {
          var i = p.text.toLowerCase().indexOf(term);
          return { p: p, i: i, t: p.title.toLowerCase().indexOf(term) };
        })
        .filter(function (h) {
          return h.i >= 0 || h.t >= 0;
        })
        .slice(0, 8);
      box.innerHTML = hits.length
        ? hits
            .map(function (h) {
              var s = h.i >= 0 ? '…' + esc(h.p.text.slice(Math.max(0, h.i - 40), h.i + 80)) + '…' : '';
              return '<a href="' + h.p.url + '"><b>' + esc(h.p.title) + '</b><span>' + s + '</span></a>';
            })
            .join('')
        : '<em>Không có kết quả</em>';
      box.hidden = false;
    });
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('.search')) box.hidden = true;
  });
})();
