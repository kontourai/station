export const INSTALLATION_HTML = `<section id="participation" hidden>
<h2>Participating installations</h2>
<p>Each code represents an opted-in Station home. A successful turn makes a day active. Clones, resets, missing reports and self-selected groups affect counts.</p>
<div class="filters">
<label>Group <select id="population"><option value="external">Regular use</option><option value="internal">Kontour internal</option><option value="test">Testing</option></select></label>
<label>Trend <select id="window"><option>7</option><option selected>28</option><option>42</option></select> days</label>
<label>Measure <select id="measure"><option value="active">Active installations</option><option value="completed">Completed turns</option><option value="failed">Failed turns</option><option value="aborted">Canceled turns</option><option value="enrollments">Enrollments</option></select></label>
<label>Display <select id="display"><option>Line</option><option>Bars</option><option>Table</option></select></label>
</div>
<div id="cohort-stats" class="tiles"></div><div id="cohort-charts" class="grid"></div>
</section>
<style>.filters{display:flex;flex-wrap:wrap;gap:.8rem;margin:1rem 0}.filters select{font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--axis);padding:.55rem;border-radius:6px}#cohort-charts .body{overflow:auto}</style>`;

export const INSTALLATION_JS = `
function drawParticipation(data){
  var root=document.getElementById('participation');
  if(!data)return;
  root.hidden=false;
  function control(id){return root.querySelector('#'+id)}
  function renderGroup(){
    var population=control('population').value, metric=control('measure'), key=metric.value;
    var current=data.cohorts.find(function(c){return c.population===population});
    var tiles=control('cohort-stats'),grid=control('cohort-charts');
    tiles.replaceChildren();grid.replaceChildren();
    C.stat(tiles,'Returning in 7 days',C.full(current.returning),'Successful turns on 2+ of the last 7 UTC days',true);
    C.stat(tiles,'Weekly active',C.full(current.active),'Distinct codes with successful turns · last 7 days');
    C.stat(tiles,'Activated',current.enrolled?current.activated+' / '+current.enrolled:'No enrollments','At least one success since enrollment · retained window');
    current.retention.forEach(function(row){
      C.stat(tiles,'Day '+row.offset+' return',row.eligible?row.returned+' / '+row.eligible:'Pending',
        'Successful turn exactly '+row.offset+' days after enrollment · mature cohorts only');
    });
    var length=Number(control('window').value),label=metric.selectedOptions[0].textContent;
    var values=new Map(data.daily.filter(function(row){return row.population===population}).map(function(row){return [row.day,row]}));
    var dates=Array.from({length:length},function(_,i){return addDays(data.today,i-length)});
    var counts=dates.map(function(d){return (values.get(d)||{})[key]||0});
    var totals={completed:0,failed:0,aborted:0},prior=0;
    dates.forEach(function(d){var row=values.get(d);if(row)Object.keys(totals).forEach(function(k){totals[k]+=row[k]});
      prior+=(values.get(addDays(d,-length))||{})[key]||0;
    });
    var trend=C.card(grid,label,'UTC activity days · dates after '+data.through+' can still receive retries. Missing reports count as zero received.','wide');
    var unit=key==='active'?' active installation-days':key==='enrollments'?' enrollments':' turns';
    C.h('p','',C.full(counts.reduce(function(a,b){return a+b},0))+unit+' · '+C.full(prior)+' in the preceding '+length+' days',trend.body);
    var display=control('display').value;
    if(display==='Line')C.lineChart(trend.body,{labels:dates,series:[{name:label,values:counts,cls:'s1'}],height:210,ariaLabel:label});
    if(display==='Bars')C.columnChart(trend.body,{labels:dates,values:counts,labelCount:6,unit:label,ariaLabel:label});
    C.table(trend.body,['Day',label],dates.map(function(d,i){return [d,counts[i]]}).reverse());
    trend.body.querySelector('details').open=display==='Table';
    var outcomes=C.card(grid,'Turn outcomes','Last '+length+' UTC days · reported turns','half');
    var all=totals.completed+totals.failed+totals.aborted;
    C.table(outcomes.body,['Outcome','Turns','Share'],['completed','failed','aborted'].map(function(k){return [k,totals[k],all?(totals[k]*100/all).toFixed(1)+'%':'—']}));
    outcomes.body.querySelector('details').open=true;
    var adoption=C.card(grid,'Builds reporting','Reports by build over the last 7 days. '+(data.truncated?'Only the top 200 combinations are available.':''),'half');
    C.table(adoption.body,['Version','Channel','OS','Reports'],data.adoption.filter(function(r){return r.population===population}).map(function(r){return [r.version,r.channel,r.platform,r.reports]}));
    adoption.body.querySelector('details').open=true;
  }
  root.querySelectorAll('select').forEach(function(el){el.onchange=renderGroup});
  renderGroup();
}
`;
