export const EXPLORER_HTML = `<details class="sheet" id="report-explorer">
<style>#report-explorer{margin:1rem 0}#report-explorer summary{font-weight:620;font-size:1rem}#report-explorer p{max-width:52rem;color:var(--ink2)}#explorer-form{background:var(--soft);padding:1rem;border-radius:10px}#explorer-form{display:flex;flex-wrap:wrap;gap:.75rem;align-items:end}#report-explorer label{display:inline-flex;flex-direction:column;gap:.3rem;max-width:100%;margin:.3rem 0}#report-explorer input,#report-explorer select{font:inherit;background:var(--surface);color:var(--ink);border:1px solid var(--axis);border-radius:6px;padding:.4rem;min-width:0;max-width:100%}#report-explorer button{margin:.3rem 0}#explorer-results{overflow:auto}</style>
<summary>Filters and saved views · Feature Preview</summary>
<p>Explore received report counts by one dimension and UTC arrival window. These are separate daily totals: platform and version cannot be cross-filtered, and reports cannot identify returning installations or people. The controls below affect this explorer only.</p>
<form id="explorer-form">
<label>From <input id="explorer-from" type="date" required></label>
<label>Through <input id="explorer-through" type="date" required></label>
<label>Group dates <select id="explorer-period"><option value="day">Day</option><option value="week">ISO week</option><option value="month">Month</option></select></label>
<label>Dimension <select id="explorer-dimension"></select></label>
<label>Value <select id="explorer-value"></select></label>
<button class="primary" type="submit">Apply</button>
</form>
<p id="explorer-status" role="status"></p>
<p><button id="explorer-copy" type="button">Put view in address bar</button> <button id="explorer-export" type="button">Download CSV</button></p>
<label>View name <input id="explorer-name" maxlength="80"></label>
<button id="explorer-save" type="button">Save view on this browser</button>
<label>Saved views <select id="explorer-saved"><option value="">Choose a view</option></select></label>
<button id="explorer-delete" type="button">Delete selected view</button>
<p id="explorer-storage" role="status">Saved views store filters only, not analytics data or credentials. Shared view links still require owner sign-in.</p>
<div id="explorer-results"></div>
</details>`;

export const EXPLORER_JS = String.raw`
(function () {
  window.StationReportExplorer = function (data) {
    var root = document.getElementById('report-explorer');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = 'true';
    var C = window.StationCharts, storageKey = 'station-report-views-v1';
    var from = document.getElementById('explorer-from'), through = document.getElementById('explorer-through');
    var period = document.getElementById('explorer-period'), dimension = document.getElementById('explorer-dimension');
    var value = document.getElementById('explorer-value'), status = document.getElementById('explorer-status');
    var results = document.getElementById('explorer-results'), saved = document.getElementById('explorer-saved');
    var name = document.getElementById('explorer-name'), storage = document.getElementById('explorer-storage');
    var rows = [], views = [], storageAvailable = true;
    var first = data.days[0], last = data.days[data.days.length - 1];
    from.min = through.min = first; from.max = through.max = last;
    from.value = first; through.value = last;
    Object.keys(data.dimensions).sort().forEach(function (key) { dimension.add(new Option(key.replace(/_/g, ' '), key)); });
    if (data.dimensions.platform) dimension.value = 'platform';
    function fillValues() {
      value.replaceChildren(new Option('All values', '*'));
      Object.keys(data.dimensions[dimension.value] || {}).sort().forEach(function (key) { value.add(new Option(key, key)); });
    }
    fillValues();
    function current() { return { from: from.value, through: through.value, period: period.value, dimension: dimension.value, value: value.value }; }
    function apply(view) {
      if (!view || typeof view !== 'object') return false;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(view.from) || !/^\d{4}-\d{2}-\d{2}$/.test(view.through) ||
          view.from < first || view.through > last || view.from > view.through ||
          !['day', 'week', 'month'].includes(view.period) || !Object.hasOwn(data.dimensions, view.dimension) ||
          (view.value !== '*' && !Object.hasOwn(data.dimensions[view.dimension], view.value))) return false;
      from.value = view.from; through.value = view.through; period.value = view.period; dimension.value = view.dimension;
      fillValues(); value.value = view.value;
      return true;
    }
    function group(day) {
      if (period.value === 'month') return day.slice(0, 7);
      if (period.value !== 'week') return day;
      var date = new Date(day + 'T00:00:00Z');
      date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
      return date.toISOString().slice(0, 10);
    }
    function render() {
      results.replaceChildren(); rows = [];
      if (!from.value || !through.value || from.value > through.value || from.value < first || through.value > last) {
        status.textContent = 'Choose an ordered date range within the retained window.'; return;
      }
      var groups = new Map(), selected = value.value === '*' ? Object.keys(data.dimensions[dimension.value] || {}).sort() : [value.value];
      var reportTotal = 0;
      data.days.forEach(function (day, i) {
        if (day < from.value || day > through.value) return;
        var key = group(day), entry = groups.get(key);
        if (!entry) { entry = { total: 0, counts: new Map() }; groups.set(key, entry); }
        entry.total += data.totals[i]; reportTotal += data.totals[i];
        selected.forEach(function (label) { entry.counts.set(label, (entry.counts.get(label) || 0) + data.dimensions[dimension.value][label][i]); });
      });
      groups.forEach(function (entry, date) {
        entry.counts.forEach(function (count, label) {
          rows.push([date, dimension.value, label, count, entry.total, entry.total ? (100 * count / entry.total).toFixed(1) : '']);
        });
      });
      var provisional = (data.provisionalDays || []).some(function (day) { return day >= from.value && day <= through.value; });
      status.textContent = C.full(reportTotal) + ' received reports in ' + from.value + ' through ' + through.value +
        '. Shares use all reports in each date group; multi-value dimensions can sum above 100%. Zero means no retained reports for that value, not verified inactivity.' +
        (through.value === data.today ? ' Today is partial.' : '') + (provisional ? ' Unfinalized daily counts are included.' : '') +
        (rows.length > 2000 ? ' Showing the first 2,000 rows; CSV includes all rows.' : '');
      C.table(results, ['UTC group start', 'Dimension', 'Value', 'Reports', 'All reports', 'Share (%)'], rows.slice(0, 2000));
      results.querySelector('details').open = true;
    }
    function refreshSaved() {
      saved.replaceChildren(new Option('Choose a view', ''));
      views.forEach(function (view, i) { saved.add(new Option(view.name, String(i))); });
    }
    try {
      var stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (Array.isArray(stored)) views = stored.filter(function (view) { return view && typeof view.name === 'string' && view.name.length <= 80 && view.query && typeof view.query === 'object'; }).slice(0, 20);
    } catch { storageAvailable = false; storage.textContent = 'Browser storage is unavailable or saved views are unreadable. Filtering, view links and CSV still work.'; }
    refreshSaved();
    function persist() {
      try { localStorage.setItem(storageKey, JSON.stringify(views)); refreshSaved(); storage.textContent = 'Saved filters on this browser only. No analytics data or credentials are stored.'; }
      catch { storage.textContent = 'Could not save the view in this browser. Filtering, view links and CSV still work.'; }
    }
    document.getElementById('explorer-form').addEventListener('submit', function (event) { event.preventDefault(); render(); });
    dimension.addEventListener('change', fillValues);
    root.addEventListener('toggle', function () { if (root.open) render(); });
    document.getElementById('explorer-save').addEventListener('click', function () {
      if (!storageAvailable) return;
      var label = name.value.trim();
      if (!label) { storage.textContent = 'Enter a view name.'; return; }
      var index = views.findIndex(function (view) { return view.name === label; });
      if (index < 0 && views.length >= 20) { storage.textContent = 'Delete a saved view before adding another (limit 20).'; return; }
      var view = { name: label, query: current() };
      if (index < 0) views.push(view); else views[index] = view;
      persist();
    });
    saved.addEventListener('change', function () {
      var view = saved.value === '' ? null : views[Number(saved.value)];
      if (!view) return;
      name.value = view.name;
      if (apply(view.query)) render(); else storage.textContent = 'This view is outside the retained window or uses a value no longer available. Choose updated filters.';
    });
    document.getElementById('explorer-delete').addEventListener('click', function () { if (saved.value !== '') { views.splice(Number(saved.value), 1); persist(); } });
    document.getElementById('explorer-copy').addEventListener('click', function () {
      var params = new URLSearchParams(current());
      history.replaceState(null, '', '#reports=' + encodeURIComponent(params.toString()));
      status.textContent = 'View settings are in the address bar. Copy that URL; analytics data is not included.';
    });
    document.getElementById('explorer-export').addEventListener('click', function () {
      render();
      if (!rows.length) return;
      function quote(cell) { var text = String(cell); if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text; return '"' + text.replace(/"/g, '""') + '"'; }
      var csv = [['UTC group start', 'Dimension', 'Value', 'Reports', 'All reports', 'Share (%)']].concat(rows).map(function (row) { return row.map(quote).join(','); }).join('\r\n');
      var url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      var link = document.createElement('a'); link.href = url; link.download = 'station-reports.csv'; link.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 0);
    });
    if (root.open) render();
    if (location.hash.startsWith('#reports=')) {
      try {
        var params = new URLSearchParams(decodeURIComponent(location.hash.slice(9)));
        if (apply(Object.fromEntries(params))) render();
        else status.textContent = 'The linked filters are invalid or outside the retained window. Choose updated filters.';
      } catch { status.textContent = 'The linked filters could not be read.'; }
    }
  };
})();
`;
