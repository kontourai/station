// Shared navigation and presentation. No analytics values or credentials are persisted.
const logo = `<svg width="33" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
<rect x="1" y="1" width="34" height="34" rx="9" fill="#fff6e6" stroke="#b8c7cc"/>
<path fill="#236e96" d="M21 1h7q4 1 5 4c-3 5-13 5-11 10 1 3 8 6 6 12-1 4-4 6-7 8H8c3-6 13-6 11-11-1-4-9-5-7-12 1-5 5-8 9-11Z"/>
<path d="M15 2C-2 18 16 19 15 24M3 24Q6 29 11 27M34 11Q20 15 33 21M25 35Q32 31 31 25" stroke="#d69b50" stroke-width=".7"/>
<path d="m10 18 .8 3.4L14 22l-3.2.7L10 26l-.7-3.3L6 22l3.3-.6Z" fill="#b97418"/></svg>`;

const icons = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  reports: 'M3 20h18M5 16V9m7 7V4m7 12v-5',
  explorer: 'M10 18a7 7 0 1 1 .01 0M16 16l5 5',
  downloads: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  guide: 'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14',
  theme: 'M20 14a9 9 0 0 1-10-11A9 9 0 1 0 20 14Z',
  refresh: 'M20 10A8 8 0 1 0 19 16M20 5v5h-5',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
};
function icon(key: keyof typeof icons) {
  return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
}
export function dashboardHeader(owner: boolean, explorer = false) {
  const tab = (key: keyof typeof icons, label: string, short = label) => {
    const caption =
      label === short
        ? label
        : `<span class="wide-name">${label}</span><span class="short-name">${short}</span>`;
    return `<button type="button" data-view="${key}" aria-controls="view-${key}" aria-pressed="${key === 'overview'}">${icon(key)}${caption}</button>`;
  };
  return `<header class="mast"><div class="wrap brandrow">
 <div class="brand">${logo} Station <span class="slash">/</span> <span>${owner ? 'Insights' : 'Usage'}</span></div>
 <span class="scope">${owner ? `${icon('lock')} Private` : 'Public'}</span>
 <div class="tools"><span id="updated"></span><button id="refresh" title="Refresh data" aria-label="Refresh data">${icon('refresh')}</button>
 <button id="theme" title="Switch theme" aria-label="Switch theme">${icon('theme')}</button>
 ${owner ? '<a href="/cdn-cgi/access/logout">Sign out</a>' : '<a href="/insights">Private insights ↗</a>'}</div></div>
 <nav aria-label="Analytics" class="wrap pages">${tab('overview', 'Overview')}${owner ? tab('reports', 'Anonymous reports', 'Reports') : tab('downloads', 'Distribution')}${explorer ? tab('explorer', 'Explorer') : ''}${tab('guide', 'Methodology', 'Guide')}</nav></header>`;
}
export const LAYOUT_JS = `
(function(){
  var q=function(id){return document.getElementById(id)};
  var nav=document.querySelector('.pages');
  function show(id){
    if(!q('view-'+id))return;
    document.querySelectorAll('[data-panel]').forEach(function(el){el.hidden=el.id!=='view-'+id});
    nav.querySelectorAll('button').forEach(function(el){el.setAttribute('aria-pressed',String(el.dataset.view===id))});
    if(id==='explorer')q('report-explorer').open=true;
    var active=nav.querySelector('[aria-pressed="true"]');
    if(active&&active.scrollIntoView&&nav.scrollWidth>nav.clientWidth)active.scrollIntoView({block:'nearest',inline:'nearest'});
    window.dispatchEvent(new CustomEvent('dashboard-view',{detail:id}));
  }
  document.addEventListener('click',function(event){
    var control=event.target.closest('[data-view]');
    if(control)show(control.dataset.view);
  });
  q('theme').onclick=function(){
    var root=document.documentElement;
    root.dataset.theme=getComputedStyle(root).colorScheme==='dark'?'light':'dark';
  };
  q('refresh').onclick=function(){window.location.reload()};
  if(location.hash.startsWith('#reports='))show('explorer');
})();`;

export const LAYOUT_STYLE = `
:root{--page:#f5f6f6;--surface:#fff;--ink:#172d3c;--ink2:#465d6c;--muted:#5f7180;--axis:#cad5dd;--ring:#dce3e7;--grid:#e7ecef;--wash:#eaf3f8;--s1:#216f9d;--s2:#b86429;--s3:#208679;--accent:#185d87;--soft:#f0f5f8;--amber:#91521b;--cream:#fff5e5}
@media(prefers-color-scheme:dark){:root:where(:not([data-theme=light])){--page:#101921;--surface:#17242e;--ink:#edf5fa;--ink2:#c3d2de;--muted:#9bb0c0;--axis:#465b69;--ring:#30414e;--grid:#2b3e4b;--wash:#1b374b;--s1:#6bb9e8;--s2:#ffb66f;--s3:#62c9b0;--accent:#86cdf5;--soft:#1d303e;--amber:#ffc687;--cream:#382c21}}
:root[data-theme=dark]{--page:#101921;--surface:#17242e;--ink:#edf5fa;--ink2:#c3d2de;--muted:#9bb0c0;--axis:#465b69;--ring:#30414e;--grid:#2b3e4b;--wash:#1b374b;--s1:#6bb9e8;--s2:#ffb66f;--s3:#62c9b0;--accent:#86cdf5;--soft:#1d303e;--amber:#ffc687;--cream:#382c21}
[hidden]{display:none!important}
body{font-size:14px;line-height:1.55;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
.wrap,main{max-width:78rem;padding-inline:2.25rem;margin:auto}
main{padding-block:1.85rem 4rem}
.mast{background:var(--surface);border-bottom:1px solid var(--ring)}
.brandrow,.brand,.tools,.pages,.scope,.controls,.intro,.heading,.ranges,.pair,.legendrow{display:flex;align-items:center;gap:.65rem}
.brandrow{height:4.4rem}
.brand{font-size:1.17rem;font-weight:700;letter-spacing:-.04em}
.slash{color:var(--axis);font-weight:400}
.brand span:last-child{font-weight:540}
.scope,.tag,.eyebrow{font:600 .69rem/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase}
.scope,.tag{display:inline-flex;align-items:center;gap:.32rem;color:var(--accent);background:var(--wash);border-radius:5px;padding:.22rem .46rem}
.scope svg{width:.84rem;height:.84rem}
.tools{margin-left:auto;color:var(--muted);font-size:.8rem;gap:.35rem}
.tools a{margin-left:.55rem;text-decoration:none;color:var(--ink2);font-weight:560}
.tools span{margin-right:.5rem}
.tools button{display:grid;place-items:center;width:2.15rem;height:2.15rem;padding:0;border-color:transparent;color:var(--ink2)}
.pages{gap:clamp(.75rem,2.1vw,1.8rem);overflow:auto;scrollbar-width:thin}
.pages .short-name{display:none}
.pages button{display:flex;align-items:center;gap:.5rem;color:var(--ink2);padding:.76rem .1rem .82rem;white-space:nowrap;border:0;border-bottom:2px solid transparent;border-radius:0;font-weight:540;background:none}
.pages button[aria-pressed=true]{color:var(--accent);border-color:var(--s1);font-weight:650}
a{color:var(--accent);text-underline-offset:.2em}
button,select,input{font:inherit;font-size:.85rem;font-weight:520;border:1px solid var(--axis);border-radius:7px;background:var(--surface);padding:.52rem .82rem;color:var(--ink);min-height:2.25rem}
select,summary{cursor:pointer}
button:hover,select:hover{background:var(--soft);color:var(--accent)}
button:disabled{opacity:.55;cursor:wait}
button:focus-visible,summary:focus-visible,a:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--s1);outline-offset:2px}
.pages button:focus-visible{outline-offset:-3px}
.intro,.heading{justify-content:space-between;flex-wrap:wrap;gap:1rem;margin:0 0 1.4rem}
h1,.intro h2{font-size:clamp(1.65rem,3vw,2.05rem);letter-spacing:-.045em;line-height:1.17;margin:0;font-weight:660}
h2,h3{letter-spacing:-.025em;line-height:1.35}
.sub,.caption,.muted,#status,#publication{color:var(--muted);font-size:.85rem}
#status:empty,#publication:empty,.tiles:empty{display:none}
#status{margin:0 0 1rem;color:var(--ink2)}
.controls{flex-wrap:wrap;gap:.75rem}
.controls label{display:flex;align-items:center;gap:.4rem;color:var(--muted);font-size:.81rem}
.controls select{max-width:100%;min-width:0;height:2.4rem;padding-block:.4rem}
.intro .ranges{height:2.4rem;align-items:stretch}
.intro .ranges button{flex:1;white-space:nowrap}
.intro>div:first-child{min-width:0}
#view-reports .intro>div:first-child{flex:1 1 28rem}
.ranges{display:inline-flex;background:var(--soft);border:1px solid var(--ring);border-radius:8px;gap:.15rem;padding:3px}
.ranges button{font-size:.8rem;min-height:1.8rem;line-height:1;padding:.46rem .74rem;border:1px solid transparent;background:none;color:var(--muted);border-radius:5px}
.ranges [aria-pressed=true]{background:var(--surface);color:var(--ink);border-color:var(--ring);box-shadow:0 1px 2px #11263212}
.card,.tile,.sheet{border:1px solid var(--ring);border-radius:14px;background:var(--surface);box-shadow:0 2px 3px #172d3c03}
.card,.sheet{padding:1.32rem 1.45rem;min-width:0}
.card h2,.sheet h2{font-size:1.07rem;letter-spacing:-.025em;margin:0;font-weight:640}
.card .caption{margin:.3rem 0 1.15rem;line-height:1.5}
.tiles{grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:1rem;margin-bottom:1rem}
@supports(grid-template-rows:subgrid){
  .tiles>.tile{display:grid;grid-row:span 3;grid-template-rows:subgrid;row-gap:0}
  .tiles .label{align-self:start}
}
#view-reports .tiles{grid-template-columns:repeat(4,minmax(0,1fr))}
#view-reports .tile.hero{grid-column:span 2}
.tile,.tile.hero{grid-column:auto;padding:1.16rem 1.28rem}
.tile .label{font-size:.84rem;font-weight:550}
.tile .value,.tile.hero .value{font-size:2.12rem;font-weight:620;letter-spacing:-.045em;margin:.55rem 0 .35rem;overflow-wrap:anywhere}
.tile .value.quiet{font-size:1.35rem}
.tile .note{font-size:.78rem;line-height:1.5}
.metric{display:flex;align-items:center;gap:.48rem}
.metric:before,.key:before{flex:none;content:"";display:inline-block;border-radius:50%;width:.55rem;height:.55rem;background:var(--series,var(--s1))}
.tile:nth-child(2){--series:var(--s3)}.tile:nth-child(3){--series:var(--s2)}.tile:nth-child(4){--series:var(--s7)}
.pair{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:1rem;margin-bottom:1rem;align-items:stretch}
.pair.equal{grid-template-columns:repeat(2,minmax(0,1fr))}
.pair .card{grid-column:auto}
.heading{margin:0 0 1rem;gap:.6rem}
.heading .sub{font-size:.8rem}
.eyebrow{color:var(--accent);margin-bottom:.6rem}
.key,.legendrow{display:flex;gap:.5rem;align-items:center;font-size:.78rem;color:var(--muted)}
.legendrow{gap:1.1rem;flex-wrap:wrap;margin:.55rem 0}
.track,.seg{border-radius:4px;overflow:hidden;background:var(--grid)}
.bars .track,.track{height:7px}
.bars{gap:.95rem .7rem;grid-template-columns:minmax(4.6rem,32%) minmax(1rem,1fr) auto}
.bars .fill,.track i{display:block;height:100%;background:var(--series,var(--s1));border-radius:4px}
.bars .val{font-weight:570;text-align:right;white-space:nowrap}
.bars .name{color:var(--ink2)}
.bars .val small{font-weight:400;display:inline-block;min-width:3.2em}
details.table :is(td,th):first-child{padding-left:0}
details.table :is(td,th):last-child{padding-right:0}
#plot table :nth-child(2),#explorer-results table :is(th,td):nth-child(n+4){text-align:right}
details.table{margin-top:1rem;border-top:1px solid var(--grid);padding-top:.75rem}
details.table summary{color:var(--accent);font-weight:540}
details.table td,details.table th{padding:.62rem .45rem;white-space:nowrap}
details.table th{font-weight:550;color:var(--muted)}
details.table tr:last-child td{border-bottom:0}
details.table tr:hover td{background:var(--soft)}
.gridline{stroke-dasharray:3 3}
.line{stroke-width:2.6}
#cohort-charts .body{overflow:visible}
.prose{max-width:52rem;line-height:1.7}.prose h2{margin-top:1.7rem}.prose p{color:var(--ink2)}
.prose nav{display:flex;gap:.8rem 1.4rem;flex-wrap:wrap;margin-top:1rem}
.note-strip{display:flex;align-items:flex-start;gap:.8rem;padding:.98rem 1.12rem;border:1px solid var(--ring);background:var(--surface);border-radius:11px;color:var(--ink2);font-size:.84rem;margin-bottom:1rem}
.note-strip strong{color:var(--ink)}
.note-strip button,.text-button{border:none;padding:0;background:transparent;color:var(--accent);min-height:0;font-weight:600}
.note-strip .tag{flex:none;background:var(--cream);color:var(--amber)}
.foot{font-size:.8rem;color:var(--muted);margin:1rem 0}
@media(max-width:900px){.pair,.pair.equal{grid-template-columns:1fr}#view-reports .tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.wrap,main{padding-inline:1.3rem}}
@media(max-width:600px){.wrap,main{padding-inline:1rem}.brandrow{height:3.85rem;gap:.45rem}.brand{gap:.4rem;font-size:1rem}.brand svg{width:28px}.tools span,.tools a,.scope svg{display:none}.tools{gap:0}main{padding-top:1.35rem}.card,.sheet{padding:1.05rem}.tile,.tile.hero{padding:.85rem}.tile .value,.tile.hero .value{font-size:1.75rem}.tiles,.grid,.pair{gap:.65rem}.controls{gap:.42rem}.intro{gap:.85rem;margin-bottom:1.15rem}.note-strip{flex-direction:column;gap:.5rem}.ranges button{padding:.46rem .6rem}.pair .heading{align-items:flex-start}.legendrow{row-gap:.3rem}.scope{font-size:.6rem}.bars .val small{margin-left:.15rem}
  .intro .controls{width:100%;display:grid;grid-template-columns:1fr;gap:.6rem}
  .intro .controls label{display:grid;grid-template-columns:3rem minmax(0,1fr);gap:.5rem}
  .intro .controls select{width:100%}
  #view-overview #tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
  #view-overview #tiles .hero:first-child:last-child,#view-overview #tiles .hero:first-child:nth-last-child(3){grid-column:1/-1}
}
@media(max-width:700px){
  .pages{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:0}
  .pages button{flex-direction:column;justify-content:center;gap:.3rem;font-size:clamp(.68rem,3.1vw,.8rem);padding:.55rem 0}
  .pages .wide-name{display:none}.pages .short-name{display:inline!important}
}
`;
