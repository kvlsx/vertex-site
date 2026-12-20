/* Releases page: the latest version with a download button, every file and
   its size, the release notes, and the SHA-256 checksums folded away under
   "Verify download". It reuses the one request site.js already
   makes (releases/latest); older versions are linked on GitHub, so no other
   API endpoint is ever called. Needs site.js (window.VX). */
(function () {
  'use strict';
  var VX = window.VX;
  var box = document.getElementById('rel');
  if (!VX || !box) { return; }
  var t = VX.t, esc = VX.esc;

  // Inline Markdown on already escaped text: code, bold, https links only.
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code translate="no">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)"<>]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
  }
  // Only the part that describes the changes: no title line, no install block.
  function notesOf(body) {
    var text = String(body || '').replace(/\r\n/g, '\n');
    var cut = text.search(/^##\s+Install/m);
    if (cut >= 0) { text = text.slice(0, cut); }
    text = text.replace(/^Vertex [^\n]*\n+/, '').trim();
    // The page already has its own "Changes" heading; drop the one in the notes.
    return text.replace(/^#{1,6}\s+(changes|what'?s changed|changelog|änderungen|изменения|зміни)\s*\n+/i, '').trim();
  }
  function markdown(src) {
    var out = [], para = [], items = null;
    var flushPara = function () { if (para.length) { out.push('<p>' + inline(esc(para.join(' '))) + '</p>'); para = []; } };
    var flushList = function () { if (items) { out.push('<ul>' + items.map(function (i) { return '<li>' + inline(esc(i)) + '</li>'; }).join('') + '</ul>'); items = null; } };
    src.split('\n').forEach(function (line) {
      var m;
      if ((m = line.match(/^#{1,6}\s+(.*)$/))) { flushPara(); flushList(); out.push('<h3>' + inline(esc(m[1])) + '</h3>'); return; }
      if ((m = line.match(/^\s*[*-]\s+(.*)$/))) { flushPara(); (items = items || []).push(m[1]); return; }
      if (!line.trim()) { flushPara(); flushList(); return; }
      if (items) { items[items.length - 1] += ' ' + line.trim(); return; }
      para.push(line.trim());
    });
    flushPara(); flushList();
    return out.join('');
  }

  // The button offers the first main build present, in this order.
  var MAIN = [['mac-arm64', 'dl.btn.macArm'], ['mac-x64', 'dl.btn.mac'], ['win-x64', 'dl.btn.win'], ['linux-x64', 'dl.btn.linux']];

  function render() {
    var rel = VX.state.release;
    var older = document.getElementById('relOlder');
    if (!rel) {
      // The GitHub button below says it all; the "older versions" line would repeat it.
      if (older) { older.hidden = true; }
      box.innerHTML = '<p class="rel-state">' + esc(t('rel.error')) + '</p>' +
        '<p><a class="pill pill-ink" href="' + VX.releasesPage + '" rel="noopener noreferrer">' + esc(t('rel.github')) + '</a></p>';
      return;
    }
    if (older) { older.hidden = false; }
    var found = VX.filesOf(rel);
    var present = VX.builds.filter(function (b) { return found[b.id]; });
    var main = MAIN.filter(function (m) { return found[m[0]]; })[0];
    var rows = present.map(function (b) {
      var f = found[b.id];
      return '<tr><th scope="row"><a href="' + esc(f.url) + '" rel="noopener noreferrer">' + esc(VX.buildLabel(b)) + '</a>' +
        '<span class="rel-name" translate="no">' + esc(f.name) + '</span></th>' +
        '<td class="rel-size">' + esc(VX.sizeOf(f.size)) + '</td></tr>';
    }).join('');
    var sums = present.map(function (b) {
      var f = found[b.id];
      return '<li><span class="rel-name" translate="no">' + esc(f.name) + '</span>' +
        (f.sha256 ? '<span class="rel-sha"><code translate="no">' + esc(f.sha256) + '</code>' +
          (canCopy ? '<button type="button" class="lg lg--pill lg-act btn-sm copy-sha" data-sha="' + esc(f.sha256) + '" aria-label="' + esc(t('rel.copySha') + ': ' + f.name) + '">' + esc(t('ui.copy')) + '</button>' : '') + '</span>'
          : '<span class="rel-nosha">' + esc(t('rel.noSha')) + '</span>') + '</li>';
    }).join('');
    var notes = markdown(notesOf(rel.body));
    var cta = '';
    if (main) {
      var mf = found[main[0]];
      cta = '<div class="rel-cta"><a class="pill pill-ink" href="' + esc(mf.url) + '" rel="noopener noreferrer">' + esc(t(main[1])) + '</a>' +
        '<p class="rel-meta">' + esc([VX.sizeOf(mf.size), VX.fill(t('dl.ver'), { v: rel.version })].join(' · ')) + '</p></div>';
    }
    box.innerHTML =
      '<div class="rel-head"><h2 class="rel-v"><a href="' + esc(rel.page) + '" rel="noopener noreferrer">' + esc(rel.tag) + '</a></h2>' +
      (rel.date ? '<p class="rel-d"><time datetime="' + esc(rel.date.toISOString()) + '">' + esc(VX.dateOf(rel.date)) + '</time></p>' : '') + '</div>' +
      cta +
      (notes ? '<h3 class="rel-sub">' + esc(t('rel.notes')) + '</h3><div class="rel-notes">' + notes + '</div>' : '') +
      (rows ? '<h3 class="rel-sub">' + esc(t('rel.files')) + '</h3><div class="rel-table"><table><thead><tr>' +
        '<th scope="col"><span class="sr-only">' + esc(t('rel.files')) + '</span></th><th scope="col">' + esc(t('rel.size')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
      (sums ? '<details class="rel-verify"><summary>' + esc(t('rel.verify')) + '</summary><p>' + esc(t('rel.verifyP')) + '</p><ul>' + sums + '</ul></details>' : '');
  }

  // Glass copy buttons for each checksum, only where the clipboard works.
  var canCopy = !!(navigator.clipboard && window.isSecureContext);
  box.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.copy-sha');
    if (!b) { return; }
    navigator.clipboard.writeText(b.dataset.sha).then(function () {
      b.textContent = t('ui.copied');
      setTimeout(function () { b.textContent = t('ui.copy'); }, 1600);
    }, function () {});
  });

  VX.ready.then(render);
  document.addEventListener('vx:lang', function () { if (VX.state.release || VX.state.failed) { render(); } });
})();
