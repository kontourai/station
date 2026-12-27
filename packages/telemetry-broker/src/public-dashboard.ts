// The public /public/ page: Kontour's noisy weekly aggregates as a few
// headline charts. Usage reads every page of GET /v1/public/aggregates.
// Distribution reads public download snapshots separately when opened.
//
// Every cell is a separately noised count clipped at zero, so the page never
// adds cells together: clipping turns zero-mean noise into a positive bias
// (about +140 per empty cell at the published noise scale), and a sum of six
// channels would report hundreds of network-days that never happened.
//
// One rule decides every number the page shows: a card (the weekly chart,
// or one dimension's bars) shows a cell only above that card's threshold;
// anything else reads "within noise". Naming a leader compares two noisy
// cells, so it uses a bound for their difference. All of this is
// post-processing of the published output, so the privacy guarantee is
// unchanged.
//
// The thresholds. Each cell carries two-sided geometric noise X with
// alpha = exp(-epsilon): P(X >= k) = alpha^k / (1 + alpha) for k >= 1.
// - A card with m candidate cells (weeks for the chart, a dimension's
//   values otherwise) shows a false bar for a true zero only if some cell's
//   noise exceeds the threshold t. By the union (Bonferroni) bound that
//   chance is at most m alpha^t / (1 + alpha); setting it to 5% gives
//   t = ln(m / (0.05 (1 + alpha))) / epsilon. At epsilon = 1/280 that is
//   about 645 for one cell, 1,033 for four and 1,692 for 42.
// - At epsilon = 1/280 the noise is closely approximated by a Laplace
//   distribution with scale b = 1/epsilon = 280. The difference of two
//   independent Laplace(b) variables, whose tail is
//   P(|X - Y| > t) = (1 + t/(2b)) exp(-t/b). Solving for 5% gives
//   t = u b with (1 + u/2) exp(-u) = 0.05, so u is about 4.11 and t is about
//   1,151 network-days. The page solves for u numerically.
import { DASHBOARD_KIT_JS, DASHBOARD_STYLE } from './dashboard-kit.js';

import {
  dashboardHeader,
  LAYOUT_JS,
  LAYOUT_STYLE,
} from './dashboard-layout.js';

const contours = Array.from(
  { length: 20 },
  (_, i) =>
    `<path d="M${i * 10 - 100} 260C${i * 12 - 85} 132 ${i * 9 + 190} 220 ${i * 10 + 120} 94S${i * 12 + 190} -2 ${i * 10 + 240} -42"/>`,
).join('');
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Station usage</title><style>${DASHBOARD_STYLE}${LAYOUT_STYLE}
.publication-banner{position:relative;overflow:hidden;background:var(--wash);padding:clamp(1.4rem,4vw,3rem);border-radius:18px}
.publication-banner h2,.publication-banner .caption,.publication-banner .body{position:relative;max-width:35rem}
.publication-banner h2{font-size:clamp(1.55rem,3.5vw,2.35rem);letter-spacing:-.045em;line-height:1.15}
.publication-banner .caption{color:var(--accent);margin-top:.95rem;font-size:.98rem}
.publication-banner p{color:var(--ink2)}
.terrain{position:absolute;height:100%;width:46%;right:-3%;top:0;color:var(--s1);opacity:.32}
.publish-log{grid-column:span 12;display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.85rem}
.week-entry{padding:1.15rem;background:var(--surface);border:1px solid var(--ring);border-radius:12px}
.week-entry b{font-size:1rem;display:block;margin:.55rem 0 .25rem}
.week-entry .tag{background:var(--soft);color:var(--ink2)}
#downloads .sheet{margin-bottom:1rem}
.resource-links{display:flex;flex-wrap:wrap;gap:1.3rem}
#tiles .hero{background:var(--wash)}
#tiles .label{font-weight:580}
#download-history .empty{text-align:left;padding:1.5rem 0}
#publication{margin:.3rem 0 0}
@media(max-width:950px){.terrain{opacity:.13}.publication-banner .body{max-width:80%}}
@media(max-width:640px){.terrain{display:none}.publication-banner .body{max-width:100%}.publish-log{grid-template-columns:repeat(2,minmax(0,1fr))}.week-entry{padding:.85rem}}
</style>
<script src="/public/dashboard.js" defer></script></head><body>${dashboardHeader(false)}<main>
<template id="terrain"><svg class="terrain" aria-hidden="true" viewBox="0 0 400 220" preserveAspectRatio="xMidYMid slice" fill="none" stroke="currentColor" stroke-width="1.25">${contours}</svg></template>
<section data-panel id="view-overview">
<div class="intro"><div><h1>Weekly usage</h1><p id="publication"></p></div>
<div class="controls">
<label id="week-label" hidden>Week <select id="public-week"></select></label>
<label id="chart-filter" hidden>Show <select id="public-view"><option value="all">All charts</option><option value="weekly">Weekly activity</option><option value="breakdown">Breakdowns</option></select></label></div></div>
<p id="status" role="status">Loading…</p>
<div id="tiles" class="tiles"></div>
<div id="charts" class="grid"></div>
<p class="foot">Estimates include privacy noise. <span id="count-note"></span> <button class="text-button" data-view="guide">How we count ↗</button></p>
</section>
<section data-panel id="view-downloads" hidden><div class="intro"><div><h1>Distribution</h1>
<p class="sub">Public download requests can include automation, updates and repeat downloads.</p></div></div>
<div id="downloads"><section class="sheet"><h2>Command line downloads</h2><p class="sub">Daily npm requests for the Station CLI · UTC</p>
<div id="download-history" role="status"></div></section>
<div class="sheet"><h2>Nightly desktop installers</h2><p class="sub">Lifetime GitHub counters by asset ID. A replacement starts a new series.</p>
<div id="asset-history"></div></div>
<nav class="resource-links" aria-label="Distribution sources"><a href="https://github.com/kontourai/station/releases" rel="noreferrer">GitHub releases ↗</a><a href="https://api.npmjs.org/downloads/range/last-month/@kontourai/station-cli" rel="noreferrer">npm download data ↗</a></nav></div></section>
<section id="view-guide" class="sheet prose" data-panel hidden>
<h1>How we count</h1><h2>One estimate per closed week</h2>
<p>Only the small daily reports contribute here. Opt-in linked reports stay private. <span id="count-guide"></span> Station publishes the current week after it closes on Monday UTC.</p>
<h2>Why some estimates are hidden</h2>
<p>Privacy noise applies even to empty categories. Each chart uses a fixed cutoff for the published data. A hidden result cannot distinguish between low activity and no activity. Estimates are never added across categories.</p>
<p class="muted">Estimates with privacy noise added, not counts of people. Small estimates cannot be reliably separated from the added noise.</p>
<p class="muted">Even a displayed estimate or leading platform can be a noise false positive. The 5% false-bar bound applies to each card separately, not the entire dashboard. Use private insights for exact received reports; these estimates do not measure downloads, completed upgrades or unique people.</p>
<nav><a href="/v1/public/aggregates">Aggregate JSON ↗</a><a href="/insights">Private insights ↗</a></nav></section></main></body></html>`;

const PAGE_JS = `
(function () {
  var C = window.StationCharts;
  var status = document.getElementById('status'), tiles = document.getElementById('tiles'), charts = document.getElementById('charts');
  var LABELS = { engines_used_today: 'Harnesses used', platform: 'Platform', arch: 'Architecture', surfaces_today: 'Surfaces used', version: 'Versions', channel: 'Release channel', distribution: 'Distribution', public_plugins_enabled: 'Public plugins' };
  // What the receiver counts: distinct daily networks, or reports where it
  // keeps nothing that comes from an address.
  var UNITS = {
    'network-days': { unit: 'network-days', active: 'Weekly active networks', estimates: 'Network estimates',
      sub: 'Network-days that were a first activity of the ISO week', note: 'One network can cover many installations.',
      guide: 'The weekly measure counts network-days marked as first activity that week. One network can cover many installations.' },
    reports: { unit: 'reports', active: 'Weekly active installations', estimates: 'Report estimates',
      sub: 'Daily reports that were a first activity of the ISO week', note: 'An installation sends at most one report a day. Older weeks counted networks.',
      guide: 'The weekly measure counts daily reports marked as first activity that week. An installation sends at most one report a day. The receiver keeps nothing that comes from a network address, so it cannot tell whether two reports came from one network. Older weeks counted networks.' },
  };
  function load() {
    var cells = [], epsilon = 0, databaseDay, deliveryCoverage, countUnit;
    function page(cursor) {
      return fetch('/v1/public/aggregates' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), { credentials: 'omit' })
        .then(function (r) { if (!r.ok) throw new Error('unavailable'); return r.json(); })
        .then(function (data) {
          cells.push.apply(cells, data.cells);
          epsilon = data.epsilonPerCount;
          databaseDay = data.databaseDay; deliveryCoverage = data.deliveryCoverage; countUnit = data.countUnit;
          return data.nextCursor ? page(data.nextCursor) : { cells: cells, epsilon: epsilon, databaseDay: databaseDay, deliveryCoverage: deliveryCoverage, countUnit: countUnit };
        });
    }
    return page(null);
  }
  function render(data) {
    var words = UNITS[data.countUnit] || UNITS['network-days'];
    document.getElementById('count-note').textContent = words.note;
    document.getElementById('count-guide').textContent = words.guide;
    var cells = data.cells;
    var alpha = Math.exp(-data.epsilon);
    // The card threshold for m candidate cells (see the module comment).
    function threshold(m) {
      return data.epsilon > 0 && m > 0 ? Math.log(m / (0.05 * (1 + alpha))) / data.epsilon : Infinity;
    }
    var leadBound = data.epsilon > 0 ? differenceTail95() / data.epsilon : Infinity;
    tiles.replaceChildren(); charts.replaceChildren();
    var weeks = Array.from(new Set(cells.map(function (c) { return c.week; }))).sort();
    if (!weeks.length) { status.textContent = 'No week has been published yet.'; return; }
    status.textContent = '';
    var picker=document.getElementById('public-week');
    if(!picker.options.length)weeks.slice().reverse().forEach(function(w){picker.add(new Option('Starting '+C.shortDay(w),w))});
    picker.onchange=function(){render(data)};
    var latest=picker.value;
    document.getElementById('week-label').hidden=weeks.length<2;
    document.getElementById('chart-filter').hidden=true;
    var through = new Date(Date.parse(latest + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    document.getElementById('publication').textContent = 'Week ending ' + through + ' · UTC · ' + words.estimates+(data.deliveryCoverage==='unknown'?' · Coverage unknown':'');
    function values(week, dimension) {
      return cells.filter(function (c) { return c.week === week && c.dimension === dimension; });
    }
    function cell(week, dimension, value) {
      var found = values(week, dimension).filter(function (c) { return c.value === value; })[0];
      return found ? found.estimate : 0;
    }
    // One cell per week, never a sum: what reported that day for the first
    // time in the ISO week. The headline is the chart's selected week, so it
    // uses the chart's threshold.
    var active = weeks.map(function (w) { return cell(w, 'first_active_this_week', 'true'); });
    var weekBound = threshold(weeks.length);
    function aboveNoise(estimate) { return estimate > weekBound; }
    function shown(estimate) { return aboveNoise(estimate) ? '≈ ' + C.compact(estimate) : 'Too few to show'; }
    var index=weeks.indexOf(latest),current=active[index];
    var prior = index>0 && Date.parse(latest)-Date.parse(weeks[index-1])===7*86400000 ?active[index-1]:null;
    var dimensions = ['engines_used_today', 'platform', 'surfaces_today', 'version', 'arch', 'channel'];
    var hasSignal = active.some(aboveNoise) || dimensions.some(function (dimension) {
      var rows = values(latest, dimension).filter(function (c) { return c.value !== 'none'; });
      return rows.some(function (c) { return c.estimate > threshold(rows.length); });
    });
    if (!hasSignal) {
      var empty = C.card(charts, 'No reliable public estimates yet', 'The published estimates are too uncertain to interpret.', 'wide publication-banner');
      C.h('p', '', 'This does not mean there was no activity. Privacy noise can overwhelm small counts, and the current week is not included yet.', empty.body);
      var art=document.getElementById('terrain').content.cloneNode(true);
      empty.node.prepend(art);
      var link=C.h('button','primary','See distribution history',empty.body);
      link.dataset.view='downloads';
      var log=C.h('div','publish-log',null,charts);
      weeks.slice().reverse().forEach(function(w){
        var entry=C.h('div','week-entry',null,log);
        C.h('span','tag','Published',entry);
        C.h('b','','Week of '+C.shortDay(w),entry);
        C.h('span','muted','Activity within noise',entry);
        if(w===latest)entry.style.borderColor='var(--s1)';
      });
      return;
    }
    var filter=document.getElementById('public-view');
    document.getElementById('chart-filter').hidden=false;
    filter.onchange=function(){
      Array.from(charts.children).forEach(function(node,i){
        node.style.display=(filter.value==='all'||filter.value===(i===0?'weekly':'breakdown'))?'':'none';
      });
    };
    var hero = C.stat(tiles, words.active + ', week of ' + C.shortDay(latest), shown(current),
      prior !== null && aboveNoise(prior) ? 'Previous week ≈ ' + C.compact(prior) : '', true);
    if (!aboveNoise(current)) hero.querySelector('.value').classList.add('quiet');
    function leader(label, dimension) {
      var ranked = values(latest, dimension).filter(function (c) { return c.value !== 'none'; })
        .sort(function (a, b) { return b.estimate - a.estimate; });
      var top = ranked[0], next = ranked[1] ? ranked[1].estimate : 0;
      if (top && top.estimate > threshold(ranked.length) && top.estimate - next > leadBound)
        C.stat(tiles, label, top.value, '≈ ' + C.compact(top.estimate) + ' ' + words.unit);
    }
    leader('Most used harness', 'engines_used_today');
    leader('Top platform', 'platform');

    var trend = C.card(charts, words.active, words.sub + ' · one noisy estimate per closed week', 'wide');
    var masked = active.map(function (v, i) { return aboveNoise(v) ? -1 : i; }).filter(function (i) { return i >= 0; });
    C.columnChart(trend.body, { labels: weeks, values: active, masked: masked, labelCount: 4, titleFormat: function (w) { return 'Week of ' + C.shortDay(w); }, unit: words.unit, ariaLabel: words.active });
    C.table(trend.body, ['Week of', 'Estimate'], weeks.map(function (w, i) { return [w, aboveNoise(active[i]) ? C.full(active[i]) : 'within noise']; }));

    dimensions.forEach(function (dimension) {
      // A dimension with no published cells (an empty version catalog) gets no card.
      if (!values(latest, dimension).length) return;
      var listed = values(latest, dimension).filter(function (c) { return c.value !== 'none'; })
        .sort(function (a, b) { return b.estimate - a.estimate || (a.value < b.value ? -1 : 1); });
      var cardBound = threshold(listed.length);
      var rows = listed.filter(function (c) { return c.estimate > cardBound; })
        .map(function (c) { return { label: c.value, value: c.estimate }; });
      var quiet = listed.filter(function (c) { return !(c.estimate > cardBound); });
      var card = C.card(charts, LABELS[dimension], 'Week of ' + C.shortDay(latest) + ' · each bar is its own estimate', 'third');
      C.barList(card.body, rows, { unit: words.unit, folded: quiet.length });
      C.table(card.body, ['Value', 'Estimate'], rows.map(function (r) { return [r.label, C.full(r.value)]; })
        .concat(quiet.map(function (c) { return [c.value, 'within noise']; })));
    });
    if(charts.children.length===1){filter.value='all';document.getElementById('chart-filter').hidden=true}
    filter.onchange();
  }
  // u with (1 + u/2) exp(-u) = 0.05: the 95% tail of the difference of two
  // independent Laplace variables, in units of their scale (see the module comment).
  function differenceTail95() {
    var lo = 0, hi = 20;
    for (var i = 0; i < 60; i++) {
      var mid = (lo + hi) / 2;
      if ((1 + mid / 2) * Math.exp(-mid) > 0.05) lo = mid; else hi = mid;
    }
    return hi;
  }
  var snapshots, loading=false;
  function distribution(){
    var body=document.getElementById('download-history'),assets=document.getElementById('asset-history');
    if(loading)return;
    if(!snapshots){
      loading=true;
      body.textContent='Loading…';
      fetch('/v1/public/downloads',{credentials:'omit',redirect:'error'}).then(function(r){
        if(r.status===404)return {snapshots:[]};
        if(!r.ok)throw new Error();
        return r.json();
      }).then(function(data){snapshots=data.snapshots;loading=false;distribution()}).catch(function(){
        loading=false;
        body.textContent='Distribution history is unavailable. ';
        C.h('button','text-button','Try again',body).onclick=distribution;
        assets.textContent='See the latest public sources below.';
      });
      return;
    }
    body.replaceChildren();assets.replaceChildren();
    if(!snapshots.length){
      C.h('p','empty','No complete snapshots are available yet. Check npm for daily downloads.',body);
      C.h('p','empty','Check GitHub releases for current installer counts.',assets);return;
    }
    var latest=snapshots.slice(-28);
    C.h('p','muted','Last '+latest.length+' complete snapshots. Missing days are omitted.',body);
    C.columnChart(body,{labels:latest.map(function(s){return s.cliDay}),values:latest.map(function(s){return s.cli}),labelCount:7,unit:'requests',ariaLabel:'CLI downloads on observed days'});
    C.table(body,['CLI day','npm requests'],snapshots.slice().reverse().map(function(row){return [row.cliDay,C.full(row.cli)]}));
    var last=snapshots[snapshots.length-1];
    C.barList(assets,last.assets.map(function(a){return {label:a.platform,value:a.downloads}}),{unit:'requests'});
    C.h('p','muted','Snapshot on '+last.day+' UTC',assets);
    C.table(assets,['Snapshot','OS','GitHub asset ID','Lifetime downloads'],snapshots.slice().reverse().flatMap(function(row){
      return row.assets.map(function(a){return [row.day,a.platform,a.id,C.full(a.downloads)]});
    }));
  }
  window.addEventListener('dashboard-view',function(e){if(e.detail==='downloads')distribution()});
  C.onResize(function(){if(snapshots&&!document.getElementById('view-downloads').hidden)distribution()});
  load().then(function (data) {
    document.getElementById('updated').textContent='Loaded '+new Date().toISOString().slice(11,16)+' UTC';
    render(data);
    window.addEventListener('dashboard-view',function(e){if(e.detail==='overview')render(data)});
    C.onResize(function () { render(data); });
  })
    .catch(function () { status.textContent = 'Weekly estimates are unavailable. Try again later.'; });
})();
`;

export const DASHBOARD_JS = DASHBOARD_KIT_JS + LAYOUT_JS + PAGE_JS;
