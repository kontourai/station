/** The overview always uses one population and one event clock at a time. */
export const INSTALLATION_HTML = `<section id="view-overview" data-panel>
<div id="participation" hidden>
<div class="intro"><div><h1>Usage overview</h1><p id="period-label" class="sub"></p></div>
<div class="controls">
<label id="population-label">Group <select id="population"><option value="external">Regular use</option><option value="internal">Kontour internal</option><option value="test">Testing</option></select></label>
<div id="window" class="ranges" role="group" aria-label="Activity window"><button data-days="7">7 days</button><button data-days="28" aria-pressed="true">28 days</button><button data-days="42">42 days</button></div>
</div></div>
<div id="cohort-stats" class="tiles"></div>
<div id="cohort-charts">
<div class="pair">
<section class="sheet"><div class="heading"><div><h2 id="trend-title">Daily activity</h2><p class="sub" id="trend-date"></p></div>
<div class="controls">
<select id="measure" aria-label="Daily measure"></select>
<select id="display" aria-label="Chart type"><option>Line</option><option>Bars</option><option>Table</option></select>
</div></div>
<div id="plot"></div><div class="legendrow" id="comparison"></div></section>
<section id="returning" class="sheet"></section>
</div>
<div class="note-strip"><span class="tag" id="quality"></span><div><strong id="question"></strong> <span id="scope-explanation"></span> <button data-view="guide">How this works ↗</button></div></div>
<div id="detail-grid" class="pair equal"></div>
</div></div></section>
<style>
.rate{margin-top:1.15rem}#returning .rate+.sub{margin-top:1rem}
.rate .heading{margin:0 0 .48rem;font-size:.86rem}
.rate b{font-size:.94rem;font-weight:600}
.rate small{color:var(--muted);font-size:.8rem;margin-left:.5rem}
.rate .track{--series:var(--s3)}
#plot .missing{fill:var(--grid)!important;opacity:.48}
#plot .table[open] {max-height:17rem}
#plot .table[open] th{position:sticky;top:0;background:var(--surface)}
#plot .table summary{display:none}
#plot .table:not([open]){display:none}
#plot .table{padding:0;margin:0;border:0}
#cohort-stats{grid-template-columns:repeat(4,minmax(0,1fr))}
#cohort-stats .tile:first-child{background:#185d87;color:#fff;border-color:transparent}
#cohort-stats .tile:first-child :is(.label,.note){color:inherit}
#cohort-stats .tile:first-child .metric:before{background:currentColor}
#detail-grid table{width:100%}
#detail-grid .bars,#returning .bars{margin:1.4rem 0}
#detail-grid .tile{margin:0}
#cohort-charts .key{color:var(--ink2)}
#comparison{padding-top:.7rem;margin-bottom:0;border-top:1px solid var(--grid)}
#comparison b{font-weight:620;color:var(--ink)}
#cohort-charts .empty{padding:2.8rem .5rem}
#cohort-charts .s4{fill:var(--s2);stroke:var(--s2);color:var(--s2)}
#cohort-charts .line.s4{stroke-dasharray:4 5;stroke-width:1.7}
#cohort-charts svg text.end{display:none}
@media(max-width:830px){#cohort-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:520px){#cohort-charts .heading .controls{width:100%;display:grid;grid-template-columns:minmax(0,1fr) auto}#cohort-charts select{font-size:.8rem;padding:.5rem}#cohort-stats .note{font-size:.75rem}}
</style>`;

export const INSTALLATION_JS = `
function drawParticipation(data){
  var q=function(id){return document.getElementById(id)};
  var linked=data.installations, root=q('participation');
  var metric=q('measure'), period=q('window'), population=q('population');
  var choices=linked?{active:'Active installations',completed:'Completed turns',failed:'Failed turns',aborted:'Canceled turns',enrollments:'New enrollments'}:
    {reports:'Reports received',turns:'Reports with turns',fresh:'New histories'};
  if(!metric.options.length)Object.keys(choices).forEach(function(k){metric.add(new Option(choices[k],k))});
  q('population-label').hidden=!linked;
  root.hidden=false;
  if(!linked)root.insertBefore(root.querySelector('.note-strip'),q('cohort-stats'));
  function platformName(key){return key==='darwin'?'macOS':key==='win32'?'Windows':key==='linux'?'Linux':key}
  var sum=function(rows){return rows.reduce(function(s,n){return s+n},0)};
  var rate=function(parent,name,n,base,color){
    var line=C.h('div','rate',null,parent),head=C.h('div','heading',null,line);
    C.h('span','',name,head);
    var value=C.h('b','',base?C.pct(n/base):'Pending',head);
    if(base)C.h('small','',C.full(n)+' / '+C.full(base),value);
    var bar=C.h('div','track',null,line),part=C.h('i','',null,bar);
    part.style.width=(base?100*n/base:0)+'%';
    if(color)part.style.background=color;
  };
  function renderGroup(){
    var length=Number(period.querySelector('[aria-pressed="true"]').dataset.days);
    var end=addDays(data.today,-1),start=addDays(data.today,-length);
    var unit=linked?'activity':'arrival';
    q('period-label').textContent=C.shortDay(start)+' – '+C.shortDay(end)+' · '+length+' closed UTC '+unit+' days';
    var tiles=q('cohort-stats'),grid=q('detail-grid'),aside=q('returning');
    [tiles,grid,aside,q('plot'),q('comparison')].forEach(function(el){el.replaceChildren()});
    function stat(label,value,note){C.stat(tiles,label,value,note).querySelector('.label').classList.add('metric')}
    var dates=Array.from({length:length},function(_,i){return addDays(start,i)});
    var values=new Map(),key=metric.value;
    if(linked){
      linked.daily.forEach(function(row){if(row.population===population.value)values.set(row.day,row)});
    }else{
      var noTurn=series(data,'engines_used_today','none'),age=series(data,'install_age_bucket','0d');
      data.days.forEach(function(day,i){
        values.set(day,{reports:data.totals[i],turns:data.totals[i]-noTurn[i],fresh:age[i]});
      });
    }
    function count(day,k){return values.has(day)?values.get(day)[k]:null}
    function shown(value){return value===null?'No report':C.full(value)}
    function status(day){return (linked?day>linked.through:data.provisionalDays.includes(day))?'Provisional':'Closed'}
    function total(k){return sum(dates.map(function(day){return count(day,k)}))}
    var current=dates.map(function(d){return count(d,key)});
    var prior=dates.map(function(d){return count(addDays(d,-length),key)});
    var line=q('display').value, label=choices[key];
    q('trend-title').textContent=linked?'Daily activity':'Daily reports';
    q('trend-date').textContent=linked?'A successful turn makes an installation active.':'Grouped by UTC arrival date.';
    var plot=q('plot');
    if(line==='Line')C.lineChart(plot,{labels:dates,series:[{name:'Selected period',values:current,cls:'s1'},{name:'Previous period',values:prior,cls:'s4'}],height:224,ariaLabel:label+' compared with the prior period',titleFormat:function(day){return C.shortDay(day)+' vs '+C.shortDay(addDays(day,-length))}});
    if(line==='Bars')C.columnChart(plot,{labels:dates,values:current,markZero:true,labelCount:6,height:224,unit:label,ariaLabel:label});
    if(line==='Table'){
      C.table(plot,['Day',label,'Status','Comparison day','Prior value','Status'],dates.map(function(d,i){var before=addDays(d,-length);return [d,shown(current[i]),status(d),before,shown(prior[i]),status(before)]}).reverse());
      plot.querySelector('details').open=true;
    }
    var unitName=key==='active'?'active installation-days':label.toLowerCase();
    var paired=dates.map(function(d,i){return i}).filter(function(i){return current[i]!==null&&prior[i]!==null});
    var comparison=q('comparison');
    if(paired.length){
      var matched=function(series){return C.full(sum(paired.map(function(i){return series[i]})))};
      C.h('b','',matched(current)+' '+unitName+' vs '+matched(prior),comparison);
    }else C.h('b','','No paired days to compare',comparison);
    C.h('span','',paired.length+' of '+length+' days paired · '+current.filter(function(v){return v!==null}).length+' reported in selection',comparison);
    if(paired.length<length)C.h('span','','Gaps mean no report. Only dates with both values count toward the comparison.',comparison);
    function panel(title,caption){return C.card(grid,title,caption).body}
    if(linked){
      var cohort=linked.cohorts.find(function(c){return c.population===population.value});
      var observed=current.some(function(v){return v!==null});
      var successes=total('completed'), fail=total('failed'), abort=total('aborted'),all=successes+fail+abort;
      var weekReported=dates.slice(-7).some(function(day){return values.has(day)});
      stat('Weekly active',weekReported?C.full(cohort.active):'No report','Distinct installations · 7 days');
      stat('Returning',weekReported?C.full(cohort.returning):'No report','Active on 2+ days out of 7');
      stat('Completed turns',observed?C.full(successes):'No report',length+' days · '+(all?C.pct(successes/all)+' of turns':'no turns reported'));
      stat('New enrollments',observed?C.full(total('enrollments')):'No report','First opt-ins · '+length+' days');
      C.h('h2','','Activation & return',aside);
      C.h('p','sub','Enrollments since '+C.shortDay(linked.from)+' · completed turns',aside);
      rate(aside,'Activated',cohort.activated,cohort.enrolled,'var(--s1)');
      cohort.retention.forEach(function(row){rate(aside,'Day '+row.offset+' return',row.returned,row.eligible)});
      C.h('p','sub','Return rates wait for the seven-day retry window.',aside);
      q('quality').textContent=population.selectedOptions[0].textContent;
      q('question').textContent=cohort.active?C.full(cohort.active)+' participating installation'+(cohort.active===1?' was':'s were')+' active in the last seven days.':'No successful turns were reported in the last seven days.';
      q('scope-explanation').textContent='Groups are self-selected. One code represents a Station home and may include automation. Dates after '+linked.through+' are provisional.';
      var outcomes=panel('Turn outcomes','Reported turns · '+length+' closed days');
      if(all){
        rate(outcomes,'Completed',successes,all);
        rate(outcomes,'Failed',fail,all,'var(--s2)');
        rate(outcomes,'Canceled',abort,all,'var(--muted)');
      }else C.h('div','empty','No reported turns for this group.',outcomes);
      var builds=panel('Builds reporting','Last 7 days · one report per installation-day'+(linked.truncated?' · top 200 combinations across groups':''));
      var rows=linked.adoption.filter(function(r){return r.population===population.value});
      if(rows.length){
        C.table(builds,['Version','Channel','OS','Reports'],rows.map(function(r){return [r.version,r.channel,platformName(r.platform),r.reports]}));
        builds.querySelector('details').open=true;
      }else C.h('div','empty','No builds to display for this group.',builds);
    }else{
      var n=total('reports'),turns=total('turns');
      stat('Reports received',C.full(n),length+' closed days');
      stat('With engine turns',C.full(turns),'Includes failed turns');
      stat('Reporting days',dates.filter(function(d){return count(d,'reports')}).length+' / '+length,'Days with a delivery');
      stat('New histories',C.full(total('fresh')),'Includes resets');
      function breakdown(parent,dimension){
        var d=data.dimensions[dimension]||{};
        var rows=Object.keys(d).map(function(k){return {label:dimension==='platform'?platformName(k):k,value:sum(d[k].slice(-length-1,-1))}}).filter(function(r){return r.value>0&&r.label!=='none'}).sort(function(a,b){return b.value-a.value});
        C.barList(parent,withShare(topWithOther(rows,7),n),{share:true,unit:'reports',empty:'No reports for this breakdown.'});
      }
      C.h('h2','','Platforms',aside);
      C.h('p','sub','Share of received reports · '+length+' days',aside);
      breakdown(aside,'platform');
      q('quality').textContent='Anonymous';
      q('question').textContent='Use outside your own testing is unknown.';
      q('scope-explanation').textContent='These reports cannot distinguish internal activity, repeat installations or people.';
      breakdown(panel('Harnesses used','Share of reports · a report can include several harnesses'),'engines_used_today');
      breakdown(panel('Versions','Share of received reports · '+length+' days'),'version');
    }
  }
  period.onclick=function(event){
    var target=event.target.closest('[data-days]');if(!target)return;
    period.querySelectorAll('button').forEach(function(b){b.setAttribute('aria-pressed',String(b===target))});
    renderGroup();
  };
  root.querySelectorAll('select').forEach(function(el){el.onchange=renderGroup});
  renderGroup();
}
`;
