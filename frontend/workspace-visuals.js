/* Native charts and local interaction; no chart library or polling of metric previews. */
(() => {
  const colors=['#0b57d0','#78a9fa','#c5dafc','#e98200','#9299a6'];
  const rankBands=['Rank 1','Ranks 2–3','Ranks 4–5','Not in top 5','Unavailable'];
  const incidentsPerPage=25;
  const runLabel=run=>run.scope && run.name.startsWith(run.scope+' · ')
    ? run.name.slice(run.scope.length+3).replace(/ · Primary$/, '') : run.name;
  const rank=c=>{
    if(c.outcome!=='fault')return null;
    if(!['diagnosed','partial_unexplained','partial_timeout'].includes(c.status))return Infinity;
    const places=c.truth.map(name=>c.predicted.indexOf(name)+1);
    return places.length && places.every(n=>n>0) ? Math.max(...places) : Infinity;
  };
  const quantile=(values,q)=>{
    if(!values.length)return null;
    const a=[...values].sort((a,b)=>a-b),i=(a.length-1)*q;
    return a[Math.floor(i)]+(a[Math.ceil(i)]-a[Math.floor(i)])*(i%1);
  };
  function stats(cases){
    const faults=cases.filter(c=>c.outcome==='fault'),times=cases.map(c=>c.seconds).filter(n=>Number.isFinite(n)&&n>=0);
    const bins=[0,0,0,0,0];
    const setTotals={precision:0,recall:0,f1:0,complete:0};
    for(const c of faults){
      const predicted=['diagnosed','partial_unexplained','partial_timeout'].includes(c.status)?c.predicted:[],hits=c.truth.filter(s=>predicted.includes(s)).length;
      const precision=predicted.length?hits/predicted.length:0,recall=c.truth.length?hits/c.truth.length:0;
      setTotals.precision+=precision;setTotals.recall+=recall;setTotals.f1+=precision+recall?2*precision*recall/(precision+recall):0;
      setTotals.complete+=c.status==='diagnosed'&&predicted.length===c.truth.length&&hits===c.truth.length?1:0;
    }
    for(const c of faults){const r=rank(c);bins[!['diagnosed','partial_unexplained','partial_timeout','no_significant_anomaly'].includes(c.status) || (!c.predicted.length && c.status!=='no_significant_anomaly') ? 4 : r===1 ? 0 : r<=3 ? 1 : r<=5 ? 2 : 3]++;}
    return {faults,times,bins,n:faults.length,setTotals,top1:faults.filter(c=>rank(c)<=1).length,top3:faults.filter(c=>rank(c)<=3).length,miss:faults.filter(c=>rank(c)>5).length,median:quantile(times,.5),p90:quantile(times,.9)};
  }
  function comparable(a,b){
    const labels=r=>JSON.stringify(r.cases.map(c=>[c.case_id,c.outcome,[...c.truth].sort(),c.fault_type]).sort((a,b)=>a[0].localeCompare(b[0])));
    return !!a.dataset_id && a.dataset_id===b.dataset_id && a.scope===b.scope && a.evidence_kind===b.evidence_kind && labels(a)===labels(b);
  }
  function interval(hits,n){
    if(!n)return 'Not measured';
    const z=1.96,p=hits/n,d=1+z*z/n,mid=(p+z*z/(2*n))/d,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
    return `95% Wilson range ${(Math.max(0,mid-half)*100).toFixed(0)}–${(Math.min(1,mid+half)*100).toFixed(0)}%`;
  }
  function declaredTargets(gates){
    const targets={};
    for(const gate of gates||[]){
      const rate=gate.name.match(/^Top-([13]) hit rate\s*(?:at least|≥|>=)\s*(\d+(?:\.\d+)?)\s*%$/i);
      const time=gate.name.match(/^Median time to result\s*(?:at most|≤|<=)\s*(\d+(?:\.\d+)?)\s*s$/i);
      if(rate&&Number(rate[2])<=100)targets['top'+rate[1]]=Number(rate[2])/100;
      if(time&&Number.isFinite(Number(time[1]))&&Number(time[1])>0)targets.seconds=Number(time[1]);
    }
    return targets;
  }
  const evaluationRuns=runs=>runs.filter(r=>r.cases?.length).sort((a,b)=>(Date.parse(b.completed_at)||0)-(Date.parse(a.completed_at)||0));
  function evaluationHistory(runs,run){
    const peers=evaluationRuns(runs).filter(r=>r===run||comparable(run,r)),index=peers.indexOf(run);
    return peers.slice(index,index+8).reverse();
  }
  function comparisonHistory(h,runs,openPair){
    const groups=[];
    for(const run of runs){
      if(!run.dataset_id)continue;
      const group=groups.find(item=>comparable(item.latest,run));
      if(group)group.earlier.push(run);
      else groups.push({latest:run,earlier:[]});
    }
    return groups.filter(group=>group.earlier.length).map(({latest,earlier})=>{
      const latestStats=stats(latest.cases);
      const date=latest.completed_at?new Date(latest.completed_at).toLocaleDateString([], {dateStyle:'medium'}):'';
      const rows=earlier.map(run=>{
        const previous=stats(run.cases);
        const change=(key,format)=>previous.n&&latestStats.n
          ? `${format(previous.setTotals[key]/previous.n)} → ${format(latestStats.setTotals[key]/latestStats.n)}`
          : 'Not measured';
        return h('tr',{},h('th',{scope:'row'},runLabel(run)),
          h('td',{},change('f1',v=>v.toFixed(3))),h('td',{},change('complete',v=>(v*100).toFixed(1)+'%')),
          h('td',{},h('button',{type:'button',class:'link-button','aria-label':`Compare ${runLabel(latest)} with ${runLabel(run)} · ${latest.scope}`,
            onclick:()=>openPair(latest,run)},'Compare')));
      });
      return h('section',{class:'ref-comparison-group'},h('h3',{},latest.scope),
        h('p',{class:'hint'},`Earlier runs → ${runLabel(latest)}`,date?' · '+date:null),
        h('div',{class:'table-wrap'},h('table',{},h('caption',{class:'sr'},`Comparison history for ${latest.scope}`),
          h('thead',{},h('tr',{},['Earlier run','Cause-set F1','Exact match rate','Details'].map(label=>h('th',{scope:'col'},label)))),h('tbody',{},rows))));
    });
  }
  function evaluationScope(h,run,hasChecks){
    const descriptions={
      controlled_drill:['Controlled fault test','These scores measure performance on known, injected faults. Production accuracy needs separate validation.'],
      synthetic:['Simulated cases','Use this run to check the workflow on simulated inputs. Real incident accuracy needs separate evidence.'],
      real_incident:['Recorded incidents','These scores describe the reviewed incidents with confirmed outcomes.'],
    };
    const [label,interpretation]=descriptions[run.evidence_kind]||['Reviewed cases','These scores describe the cases included in this run.'];
    const overview=h('div',{class:'ref-scope-summary'},
      h('section',{},h('h3',{},'Cases covered'),h('p',{},run.scope),h('p',{class:'hint'},label)),
      h('section',{},h('h3',{},'How to read the results'),h('p',{},interpretation),
        hasChecks?null:h('p',{class:'hint'},'This run has no pass/fail target.')));
    const notes=run.limitations||[];
    if(!notes.length&&!run.dataset_id)return overview;
    const detailsLabel=notes.length?(run.dataset_id?'Method notes and dataset ID':'Method notes'):'Dataset ID';
    const details=h('details',{class:'ref-scope-details'},
      h('summary',{},detailsLabel),
      notes.length?h('ul',{},...notes.map(note=>h('li',{},note))):null,
      run.dataset_id?h('dl',{class:'ref-facts'},h('dt',{},'Dataset ID'),h('dd',{class:'mono'},run.dataset_id)):null);
    return h('div',{},overview,details);
  }
  function evaluations({host,h,runs,openDiagnosis,openTools,onRefresh,state={}}){
    host.className='reference-layout ref-evaluations';
    const usable=evaluationRuns(runs);
    const refresh=h('button',{type:'button',class:'btn',disabled:!onRefresh,onclick:onRefresh},'Refresh evaluations');
    if(!usable.length){host.replaceChildren(h('div',{class:'pagehead'},h('h1',{},'Evaluations'),h('div',{class:'ref-eval-controls'},h('button',{type:'button',class:'btn',onclick:()=>openTools?.()},'Pipeline tools'),refresh)),h('section',{class:'card'},h('h2',{},'No scored incidents'),h('p',{class:'hint'},'Review a diagnosis or publish an evaluation report.')));return;}
    const runOption=run=>{
      const label=runLabel(run);
      return h('option',{value:String(run.id)},label===run.name?label:`${label} · ${run.scope}`);
    };
    const runSelect=h('select',{'aria-label':'Evaluation run'},...usable.map(runOption));
    if(usable.some(r=>String(r.id)===state.runId))runSelect.value=state.runId;
    const compare=h('select',{'aria-label':'Compare evaluation with'}),body=h('div',{});
    const runDescription=h('span',{}),runDate=h('span',{}),pipeline=h('span',{});
    const disclosure=(label,...children)=>h('details',{class:'card setup-section',open:state.sections?.[label],ontoggle:e=>{if(e.currentTarget.isConnected)(state.sections??={})[label]=e.currentTarget.open;}},h('summary',{},label),...children);
    const comparisons=comparisonHistory(h,usable,(run,baseline)=>{
      state.runId=runSelect.value=String(run.id);
      state.compareId=String(baseline.id);
      prepare(true);
      compare.focus();
    });
    const savedComparisons=comparisons.length?disclosure('Comparison history',...comparisons):null;
    const browse=savedComparisons?h('button',{type:'button',class:'link-button',onclick:()=>{
      savedComparisons.open=true;
      savedComparisons.querySelector('summary').focus();
    }},'Open comparison history'):null;
    const header=h('header',{class:'ref-eval-heading'},
      h('div',{class:'pagehead'},h('h1',{},'Evaluations'),h('div',{class:'ref-eval-controls'},pipeline,refresh)),
      h('div',{class:'card ref-eval-selection'},
        h('div',{class:'ref-eval-filters'},
          h('label',{},h('span',{},'Evaluation run'),runSelect),
          h('label',{},h('span',{},'Compare with'),compare)),
        h('div',{class:'ref-run-meta'},runDescription,runDate,browse)));
    host.replaceChildren(header,body);
    let selectedCase=state.caseId||null,page=state.page||0;
    function prepare(resetPage=false){
      const run=usable.find(r=>String(r.id)===runSelect.value),saved=state.runId===runSelect.value&&Object.hasOwn(state,'compareId'),old=saved?state.compareId:'';
      const peers=usable.filter(r=>r!==run&&comparable(run,r));
      compare.disabled=!peers.length;
      compare.replaceChildren(h('option',{value:''},peers.length?'No comparison':'No run covers the same incidents'),...peers.map(runOption));
      const previous=usable.slice(usable.indexOf(run)+1).find(r=>comparable(run,r));
      compare.value=saved&&old==='' || peers.some(r=>String(r.id)===old) ? old : previous?String(previous.id):'';
      if(resetPage||state.runId!==runSelect.value){page=0;selectedCase=null;state.caseRunId=null;}render();
    }
    function render(){
      const run=usable.find(r=>String(r.id)===runSelect.value),previous=usable.find(r=>String(r.id)===compare.value),s=stats(run.cases),before=previous ? stats(previous.cases) : null;
      page=Math.max(0,Math.min(page,Math.max(0,Math.ceil(s.n/incidentsPerPage)-1)));
      Object.assign(state,{runId:runSelect.value,compareId:compare.value,page});
      const targets=declaredTargets(run.gates),failedTimings=run.cases.some(c=>Number.isFinite(c.seconds)&&['failed','insufficient_evidence'].includes(c.status));
      const pct=(n,d)=>d ? (100*n/d).toFixed(1)+'%' : 'Not measured';
      const delta=(a,b,den,oldDen,score=false)=>{
        if(!before||!den||!oldDen)return 'No comparison';
        const change=a/den-b/oldDen;
        return (change>=0?'+':'')+(score?change.toFixed(3):(100*change).toFixed(1)+' pt');
      };
      const range=(hits,n,prior,den=n,target=null)=>{
        const bounds=n?interval(hits,n).match(/[\d.]+/g).slice(1).map(Number):[0,0];
        return h('div',{class:'ref-mini-range','aria-label':n?`${pct(hits,n)}; ${interval(hits,n)}${target!=null?'; declared target '+target*100+'%':''}`:'Not measured'},h('span',{class:'ref-range-band',style:`left:${bounds[0]||0}%;width:${(bounds[1]||0)-(bounds[0]||0)}%`}),n?h('i',{class:'ref-range-point',style:`left:${100*hits/n}%`}):null,target!=null?h('i',{class:'ref-range-prior',style:`left:${100*target}%`,title:'Declared target '+target*100+'%'}):prior!=null&&den?h('i',{class:'ref-range-prior',style:`left:${100*prior/den}%`,title:'Previous run'}):null);
      };
      const kpi=(name,value,detail,change,chart,foot)=>h('section',{class:'card eval-kpi'},h('div',{class:'ref-kpi-label'},h('span',{},name),h('span',{class:'ref-kpi-change'},change)),h('strong',{class:'ref-kpi-value'},value),h('p',{},detail),chart,foot?h('small',{},foot):null);
      const timingLow=s.times.length?Math.min(...s.times):0,timingHigh=s.times.length?Math.max(timingLow+1,...s.times):1,timingX=t=>Math.max(0,Math.min(100,100*(t-timingLow)/(timingHigh-timingLow)));
      const durationRange=s.times.length?h('div',{class:'ref-mini-range','aria-label':`Median ${s.median.toFixed(1)} seconds, interquartile range ${quantile(s.times,.25).toFixed(1)}–${quantile(s.times,.75).toFixed(1)} seconds`},h('span',{class:'ref-range-band',style:`left:${timingX(quantile(s.times,.25))}%;width:${timingX(quantile(s.times,.75))-timingX(quantile(s.times,.25))}%`}),h('i',{class:'ref-range-point',style:`left:${timingX(s.median)}%`}),targets.seconds!=null?h('i',{class:'ref-range-prior',style:`left:${timingX(targets.seconds)}%`,title:'Declared limit '+targets.seconds+' s'}):before?.median!=null?h('i',{class:'ref-range-prior',style:`left:${timingX(before.median)}%`}):null):h('div',{class:'ref-mini-range'});
      const metrics=h('div',{class:'eval-kpis'},kpi('Top-1 hit rate',pct(s.top1,s.n),`${s.top1} of ${s.n} incidents`,delta(s.top1,before?.top1,s.n,before?.n),range(s.top1,s.n,before?.top1,before?.n,targets.top1),interval(s.top1,s.n)+(targets.top1!=null?' · target '+targets.top1*100+'%':'')),kpi('Top-3 hit rate',pct(s.top3,s.n),`${s.top3} of ${s.n} incidents`,delta(s.top3,before?.top3,s.n,before?.n),range(s.top3,s.n,before?.top3,before?.n,targets.top3),interval(s.top3,s.n)+(targets.top3!=null?' · target '+targets.top3*100+'%':'')),kpi('True cause not found',s.n?`${s.miss} of ${s.n}`:'Not measured','Not all causes in the top 5 candidates',before?`${s.miss-before.miss>=0?'+':''}${s.miss-before.miss}`:'No comparison',range(s.miss,s.n,before?.miss,before?.n),'Lower is better · unavailable results included'),kpi('Median time to result',s.median===null?'Not measured':s.median.toFixed(1)+' s',s.times.length?`p90 ${s.p90.toFixed(1)} s · ${s.times.length} runs`:'No recorded timings',before?.median!=null&&s.median!=null?`${s.median-before.median>=0?'+':''}${(s.median-before.median).toFixed(1)} s`:'No comparison',durationRange,(targets.seconds!=null?'Limit '+targets.seconds+' s':'Measured timings only')+(failedTimings?' · Recorded completion times include failures.':'')));
      runDescription.textContent=`${run.cases.length} labelled · ${run.evidence_kind.replaceAll('_',' ')}`;
      runDate.textContent=run.completed_at?new Date(run.completed_at).toLocaleString([], {dateStyle:'medium',timeStyle:'short'}):'';
      runSelect.title=run.name;
      compare.title=previous?.name||(compare.disabled?'No run covers the same incidents':'No comparison');
      pipeline.replaceChildren(run.pipeline_url?h('a',{class:'btn',href:run.pipeline_url,target:'_blank',rel:'noopener noreferrer'},'Open pipeline ↗'):h('button',{type:'button',class:'btn',onclick:()=>openTools?.()},'Pipeline tools'));
      const checks=run.gates||[],failed=checks.filter(g=>g.status==='fail').length;
      const setMetrics=h('div',{class:'eval-kpis ref-set-metrics'},
        ...[['complete','Exact match','All causes, no extras.'],['precision','Precision','Share of candidates that were causes.'],['recall','Recall','Share of confirmed causes found.']].map(([key,name,detail])=>
          kpi(name,pct(s.setTotals[key],s.n),detail,delta(s.setTotals[key],before?.setTotals[key],s.n,before?.n))));
      const banner=checks.length?h('div',{class:'ref-gate-banner'},h('span',{class:'ref-gate-pill '+(failed?'fail':'')},failed?'Gate failed':'Checks reported'),h('span',{},`${checks.filter(g=>g.status==='pass').length} of ${checks.length} checks pass. ${checks.filter(g=>g.status==='fail').map(g=>g.name).join('; ')}`)):null;
      const result=h('section',{class:'card setup-section'},h('h2',{},s.n?`Exact cause matches: ${s.setTotals.complete} of ${s.n} fault incident${s.n===1?'':'s'}`:'No labelled fault incidents'),
        h('p',{},h('strong',{},`Cause-set F1: ${s.n?(s.setTotals.f1/s.n).toFixed(3):'Not measured'}`),before?.n?` vs ${(before.setTotals.f1/before.n).toFixed(3)} for ${runLabel(previous)} (${delta(s.setTotals.f1,before.setTotals.f1,s.n,before.n,true)})`:' · No comparison'),banner);
      const history=evaluationHistory(usable,run);
      const multi=history.length>1&&s.n>0;
      const legend=()=>h('div',{class:'quality-legend eval-legend'},...rankBands.map((label,i)=>
        h('span',{},h('i',{class:'quality-swatch',style:`background:${colors[i]}`}),label)));
      const trend=h('section',{class:'card'},h('h3',{},'Where the true cause landed'),h('p',{class:'hint'},`Each column is one run of ${s.n} labelled fault incidents.`));
      if(multi){
      const columns=h('div',{class:'rank-columns'});
      for(const r of history){const st=stats(r.cases);const stack=h('div',{class:'rank-stack'});st.bins.forEach((count,i)=>stack.append(h('span',{style:`height:${st.n?count/st.n*100:0}%;background:${colors[i]}`,title:`${rankBands[i]}: ${count}`})));columns.append(h('button',{type:'button',class:'rank-run','aria-pressed':String(r===run),'aria-label':`${r.name}: ${st.top3} of ${st.n} within top 3`,title:r.name,onclick:()=>{runSelect.value=String(r.id);prepare();}},stack,h('small',{},runLabel(r))));}
      trend.append(columns,legend());
      }
      const changes=previous?h('section',{class:'card ref-changes'},h('h2',{},'Changed since '+runLabel(previous))):null;
      if(previous){const rows=s.faults.map(c=>({c,old:previous.cases.find(o=>o.case_id===c.case_id)})).filter(r=>r.old&&rank(r.old)!==rank(r.c));
        for(const better of [true,false]){const items=rows.filter(r=>(rank(r.c)<rank(r.old))===better);changes.append(h('h3',{class:better?'ref-blue':'ref-amber'},`${better?'Got better':'Got worse'} · ${items.length}`));for(const {c,old} of items.slice(0,6))changes.append(h('div',{class:'case-change '+(better?'better':'worse')},h('span',{},h('span',{class:'mono'},c.case_id),' '+c.fault_type),h('strong',{},`${Number.isFinite(rank(old))?rank(old):'miss'} → ${Number.isFinite(rank(c))?rank(c):'miss'}`)));if(!items.length)changes.append(h('p',{class:'hint'},'No incidents '+(better?'improved.':'worsened.')));}
      }
      const grid=h('section',{class:'card setup-section'},h('h3',{},multi?'Every incident, every run':'Incident results'));
      if(s.n){
        const caseSelect=h('select',{'aria-label':'Inspect incident'},...s.faults.map((c,i)=>
          h('option',{value:c.case_id},`#${i+1} · ${c.fault_type} · ${c.truth.join(', ')}`)));
        const details=h('div',{class:'case-history','aria-live':'polite'});
        const caseByRun=new Map(history.map(r=>[r,new Map(r.cases.map(c=>[c.case_id,c]))]));
        const band=item=>stats([item]).bins.findIndex(n=>n>0);
        const rankText=item=>Number.isFinite(rank(item))?'rank '+rank(item):band(item)===4?'unavailable':'not found';
        const markStyle=index=>`background:${colors[index]};color:${index===0?'#fff':'#1f1f1f'}`;
        let cells=[];
        function markSelection(){
          for(const {button,id,report} of cells){
            button.setAttribute('aria-pressed',String(id===selectedCase&&String(report.id)===state.caseRunId));
          }
        }
        function showCase(id,report){
          selectedCase=state.caseId=caseSelect.value=id;
          state.caseRunId=String(report.id);
          markSelection();
          const item=caseByRun.get(report).get(id);
          const number=s.faults.findIndex(c=>c.case_id===id)+1;
          details.replaceChildren(h('div',{class:'ref-case-name'},
            h('strong',{},`Incident #${number} · ${item.fault_type}`),
            h('p',{},runLabel(report)),
            h('small',{class:'mono'},id)),
            h('div',{class:'ref-case-result'},
              h('dl',{class:'ref-facts'},
                h('dt',{},'Result'),h('dd',{class:'ref-case-ranks'},rankText(item)),
                h('dt',{},'Confirmed causes'),h('dd',{},item.truth.join(', ')),
                h('dt',{},'Reported candidates'),h('dd',{},item.predicted.join(', ')||'None')),
              item.diagnosis_id?h('button',{type:'button',class:'btn',onclick:()=>openDiagnosis(item.diagnosis_id)},'Open selected diagnosis'):null));
        }
        if(multi)grid.append(h('p',{class:'hint'},'Each row is a run and each column is an incident. A 3 means the run found all confirmed causes within its first three candidates.'));
        if(s.n>1)grid.append(h('label',{class:'ref-case-picker'},'Inspect incident ',caseSelect));
        const initial=s.faults.find(c=>c.case_id===selectedCase)||s.faults.find(c=>c.diagnosis_id)||s.faults[0];
        showCase(initial.case_id,history.find(r=>String(r.id)===state.caseRunId)||run);
        if(multi){
          const pageSize=Math.min(s.n,incidentsPerPage);
          const head=h('thead',{}),body=h('tbody',{});
          const table=h('table',{class:'case-grid',style:`width:calc(var(--run-column) + ${pageSize} * 1.875rem)`},
            h('caption',{class:'sr'},'Rank of all confirmed causes by incident and run'),
            h('colgroup',{},h('col',{class:'case-grid-run'}),h('col',{span:pageSize})),head,body);
          const tableWrap=h('div',{class:'table-wrap case-grid-scroll',tabindex:0,role:'region','aria-label':'Incident overview grid'},table);
          const count=h('p',{class:'hint','aria-live':'polite'});
          const back=h('button',{type:'button',class:'btn',onclick:()=>showPage(page-1)},'Previous incidents');
          const next=h('button',{type:'button',class:'btn',onclick:()=>showPage(page+1)},'Next incidents');
          function showPage(index){
            page=state.page=index;
            const start=page*incidentsPerPage,visible=s.faults.slice(start,start+incidentsPerPage);
            cells=[];
            head.replaceChildren(h('tr',{},h('th',{scope:'col'},'Run'),
              ...visible.map((_,i)=>h('th',{scope:'col'},'#'+(start+i+1)))));
            const rows=history.map(r=>h('tr',{'aria-current':r===run?'true':null},h('th',{scope:'row',title:r.name},runLabel(r)),
              ...visible.map((c,i)=>{
                const item=caseByRun.get(r).get(c.case_id),index=band(item);
                const label=`Incident #${start+i+1}, ${c.fault_type}, ${runLabel(r)}: ${rankText(item)}`;
                const button=h('button',{type:'button',class:'case-cell','aria-label':label,title:label,
                  style:markStyle(index),
                  onclick:()=>showCase(c.case_id,r)},index<3?String(rank(item)):index===4?'×':'–');
                cells.push({button,id:c.case_id,report:r});
                return h('td',{},button);
              })));
            body.replaceChildren(...rows);
            tableWrap.scrollLeft=0;
            count.textContent=`Showing ${start+1}–${start+visible.length} of ${s.n} fault cases`;
            back.disabled=page===0;
            next.disabled=start+visible.length>=s.n;
            markSelection();
          }
          const key=h('div',{class:'eval-legend case-grid-key'},...rankBands.map((label,index)=>
            h('span',{},h('b',{style:markStyle(index),'aria-hidden':'true'},['1','2–3','4–5','–','×'][index]),label)));
          grid.append(key,tableWrap,h('p',{class:'hint'},'Select a cell to see its result below. On narrow screens, scroll the chart sideways.'),
            h('div',{class:'case-grid-footer'},count,s.n>incidentsPerPage?h('div',{class:'actions'},back,next):null));
          showPage(page);
          caseSelect.addEventListener('change',()=>{
            showCase(caseSelect.value,run);
            const index=s.faults.findIndex(c=>c.case_id===selectedCase);
            const targetPage=Math.floor(index/incidentsPerPage);
            if(targetPage!==page)showPage(targetPage);
            if(tableWrap.scrollWidth>tableWrap.clientWidth){
              const cell=cells.find(entry=>entry.report===run&&entry.id===selectedCase).button.getBoundingClientRect();
              const viewport=tableWrap.getBoundingClientRect();
              const left=viewport.left+head.querySelector('th').offsetWidth;
              if(cell.left<left||cell.right>viewport.right)tableWrap.scrollLeft+=cell.left-left-2;
            }
          });
        }else caseSelect.addEventListener('change',()=>showCase(caseSelect.value,run));
        grid.append(details);
      }else{
        state.caseId=state.caseRunId=null;
        grid.append(h('p',{class:'hint'},'No confirmed fault incidents.'));
      }
      const types=h('section',{class:'card'},h('h3',{},'Top-3 hit rate by fault type'),h('p',{class:'hint ref-amber'},'Small cohorts · do not judge a fault type alone'));
      const groups=new Map();for(const c of s.faults){if(!groups.has(c.fault_type))groups.set(c.fault_type,[]);groups.get(c.fault_type).push(c);}
      for(const [name,items] of groups){const hits=items.filter(c=>rank(c)<=3).length;types.append(h('div',{class:'fault-bar'},h('span',{},name),h('div',{class:'quality-track',role:'img','aria-label':`${name}: ${hits} of ${items.length} in top 3`},h('div',{class:'quality-fill',style:`width:${100*hits/items.length}%`}),targets.top3!=null?h('i',{class:'ref-fault-target',style:`left:${targets.top3*100}%`,title:'Declared top-3 target '+targets.top3*100+'%'}):null),h('span',{class:'mono'},`${hits}/${items.length}`)));}
      const duration=h('section',{class:'card ref-duration'},h('h2',{},'Time to result'));
      if(s.times.length===1)duration.append(h('p',{},`One recorded timing: ${s.times[0]} s.`+(failedTimings?' Recorded completion times include failures.':'')));
      else
      if(s.times.length){const low=Math.floor(Math.min(...s.times)/10)*10,high=Math.ceil(Math.max(low+10,...s.times)/10)*10,bins=Array(12).fill(0);for(const value of s.times)bins[Math.min(11,Math.floor((value-low)/(high-low)*12))]++;const max=Math.max(...bins),x=t=>30+(t-low)/(high-low)*390,y=n=>170-n/max*125,chart=svg('svg',{viewBox:'0 0 440 215',role:'img','aria-label':`Time to result distribution: ${s.times.length} measured runs, median ${s.median.toFixed(1)} seconds, p90 ${s.p90.toFixed(1)} seconds`});chart.append(svg('rect',{x:Math.max(30,Math.min(420,x(targets.seconds??s.median))),y:20,width:420-Math.max(30,Math.min(420,x(targets.seconds??s.median))),height:150,fill:'#fef7e0'}));bins.forEach((n,i)=>{const left=low+i*(high-low)/12;chart.append(svg('rect',{x:x(left)+2,y:y(n),width:390/12-3,height:170-y(n),fill:left>=(targets.seconds??s.median)?'#e98200':'#78a9fa'},svg('title',{},`${left.toFixed(1)}–${(left+(high-low)/12).toFixed(1)} s: ${n} runs`)));});if(targets.seconds!=null&&targets.seconds>=low&&targets.seconds<=high)chart.append(svg('line',{x1:x(targets.seconds),x2:x(targets.seconds),y1:14,y2:172,stroke:'#b3261e'}),svg('text',{x:x(targets.seconds)+4,y:14,'font-size':10,fill:'#b3261e'},'limit '+targets.seconds+' s'));for(const [value,label] of [[s.median,'median'],[s.p90,'p90']])chart.append(svg('line',{x1:x(value),x2:x(value),y1:30,y2:172,stroke:'#1f1f1f','stroke-dasharray':'3 3'}),svg('text',{x:Math.min(330,x(value)+4),y:label==='median'?30:55,'font-size':10,fill:'#1f1f1f'},`${label} ${value.toFixed(1)} s`));for(let i=0;i<=4;i++){const t=low+(high-low)*i/4;chart.append(svg('text',{x:x(t),y:193,'text-anchor':'middle','font-size':10,fill:'#5f6368'},number(t)));}duration.append(chart,h('p',{class:'hint'},(targets.seconds!=null?'Amber shows runs at or above the declared limit.':'Blue: below median · amber: at or above median.')+(failedTimings?' Recorded completion times include failures.':'')));
      }else duration.append(h('div',{class:'ref-empty'},'Timing was not captured for these cases.'));
      const checkPanel=disclosure('Acceptance checks and thresholds');
      for(const check of checks){const top=check.name.toLowerCase().includes('top-3'),time=check.name.toLowerCase().includes('time');checkPanel.append(h('div',{class:'ref-check-row'},h('span',{class:'ref-check-pill '+check.status},check.status==='pass'?'Pass':check.status==='fail'?'Fail':'Not run'),h('strong',{},check.name),top?range(s.top3,s.n,before?.top3,before?.n,targets.top3):time?durationRange.cloneNode(true):h('span',{}),h('p',{},check.criterion)));}
      const definitions=h('p',{class:'hint'},'An exact match requires a completed diagnosis with all causes and no extras. F1 balances misses and extra candidates. Failed fault cases count in both.');
      body.replaceChildren(result,...(savedComparisons?[savedComparisons]:[]),...(checks.length?[checkPanel]:[]),
        disclosure('Incident history and diagnoses',grid,multi&&changes?h('div',{class:'eval-split'},trend,changes):multi?trend:changes),
        disclosure('Detailed metrics and charts',definitions,setMetrics,metrics,h('div',{class:'eval-split equal'},types,duration)),
        disclosure('Evaluation scope and limitations',evaluationScope(h,run,checks.length>0)));

    }
    runSelect.addEventListener('change',()=>prepare(true));compare.addEventListener('change',render);prepare();
  }
  const svg=(tag,attrs={},...children)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [key,value] of Object.entries(attrs))e.setAttribute(key,String(value));for(const c of children)e.append(typeof c==='string'?document.createTextNode(c):c);return e;};
  let signalNumber=0;
  function signalChart(item,job,cursor,fmtClock){
    const points=item.points,values=points.map(p=>p[1]).filter(Number.isFinite),band=item.baseline||[],all=[...values,...band];
    const low=all.length?Math.min(...all):0,high=all.length?Math.max(low+1e-12,...all):1,start=job.window[0],end=job.window[1];
    const x=t=>12+(t-start)/(end-start)*606,y=v=>72-(v-low)/(high-low)*54;
    const chart=svg('svg',{viewBox:'0 0 630 104',role:'img','aria-label':`${item.service} ${item.metric}. Captured metric preview, with incident start and missing-data intervals.`});
    const pattern='signal-gap-'+signalNumber++;
    chart.append(svg('defs',{},svg('pattern',{id:pattern,width:7,height:7,patternUnits:'userSpaceOnUse'},svg('rect',{width:7,height:7,fill:'#fef7e0'}),svg('path',{d:'M-1,1 L1,-1 M0,7 L7,0 M6,8 L8,6',stroke:'#e98200','stroke-width':.8}))));
    if(band.length)chart.append(svg('rect',{x:12,y:y(band[1]),width:606,height:Math.max(1,y(band[0])-y(band[1])),fill:'#d3e3fd'}));
    for(const [a,b] of item.gaps||[]){chart.append(svg('rect',{x:x(a),y:10,width:Math.max(3,x(b)-x(a)),height:68,fill:`url(#${pattern})`,stroke:'#e98200','stroke-dasharray':'3 3'}));if(x(b)-x(a)>40)chart.append(svg('text',{x:(x(a)+x(b))/2,y:45,'text-anchor':'middle','font-size':10,fill:'#8a5300'},'no data'));}
    let d='',last=null;
    for(const [t,v] of points){
      if(!Number.isFinite(v)){last=null;continue;}
      const newRun=last===null||(item.gaps||[]).some(([a,b])=>a<=t&&b>=last);
      // A round-capped zero-length segment makes even an isolated sample visible.
      d+=(newRun?'M':'L')+x(t).toFixed(2)+','+y(v).toFixed(2)+(newRun?'h0 ':' ');last=t;
    }
    chart.append(svg('path',{d,fill:'none',stroke:'#0b57d0','stroke-width':2,'stroke-linecap':'round'}),svg('line',{x1:x(job.inject_time),x2:x(job.inject_time),y1:8,y2:79,stroke:'#5f6368','stroke-dasharray':'3 3'}),svg('line',{x1:x(cursor),x2:x(cursor),y1:8,y2:79,stroke:'#1f1f1f','data-replay-cursor':'','data-start':start,'data-end':end}),svg('text',{x:12,y:98,fill:'#5f6368','font-size':11},fmtClock(start)),svg('text',{x:618,y:98,fill:'#5f6368','font-size':11,'text-anchor':'end'},fmtClock(end)));
    return chart;
  }
  const number=value=>Number.isFinite(value)?Number(value.toPrecision(3)).toString():'Not recorded';
  function metricSummary(item){
    if(!item)return 'Metric preview not captured';
    const values=item.points.filter(p=>Number.isFinite(p[1])).map(p=>p[1]);
    return `${item.metric} ${values.length?number(Math.max(...values)):'unavailable'}${item.baseline?' · baseline '+item.baseline.map(number).join('–'):''}`;
  }
  function dependencyPath(edges,start,end){
    const queue=[[start]],seen=new Set();
    while(queue.length){const path=queue.shift(),node=path.at(-1);if(node===end)return path;if(seen.has(node))continue;seen.add(node);for(const [a,b] of edges)if(a===node&&!seen.has(b))queue.push([...path,b]);}
    return [];
  }
  function evidenceCoverage(data,incident){
    const series=data.series||[],scope=new Set([...(data.scope||[]),...series.map(s=>s.service),...(data.edges||[]).flat()]);
    const captured=new Set(series.filter(s=>s.points.some(p=>Number.isFinite(p[1]))).map(s=>s.service));
    const gaps=series.filter(s=>s.gaps?.length),after=gaps.filter(s=>s.gaps.some(([,end])=>end>=incident));
    return {captured:captured.size,total:scope.size,gaps:new Set(gaps.map(s=>s.service)).size,after:new Set(after.map(s=>s.service)).size,truncated:gaps.some(s=>s.gaps_truncated)};
  }
  function diagnosisState(job){
    if(job.status==='cancelled')return {badge:'Cancelled',title:'Diagnosis was cancelled',description:'Analysis was cancelled before a result was available. This run cannot tell whether an anomaly occurred.',incomplete:true};
    if(job.status==='failed')return {badge:'Failed',title:'Analysis did not complete',description:'This run cannot provide a diagnosis. Review the error and retry.',incomplete:true};
    if(job.result?.status==='partial_timeout')return {badge:'Partial: timed out',title:'Analysis reached its time limit',description:'The search stopped before it could rule in or rule out other causes.',incomplete:true};
    if(job.result?.status==='partial_unexplained')return {badge:'Partial: unexplained symptoms',title:'Some symptoms remain unexplained',description:'The available evidence did not explain every affected service.',incomplete:true};
    if(job.result?.status==='insufficient_evidence')return {badge:'Insufficient data',title:'Too little data to identify a cause',description:'More usable telemetry is needed before CoRCA can rank likely causes.'};
    if(job.result?.status==='no_significant_anomaly')return {badge:'No anomaly',title:'No anomaly crossed the threshold',description:'CoRCA did not identify a likely cause in this window. This does not confirm the services are healthy.'};
    if(job.result?.root_causes?.length)return {badge:'Diagnosis ready'};
    return {badge:'Incomplete',title:'No diagnosis available',description:'Analysis stopped without a conclusive result. Review diagnosis details before running again.',incomplete:true};
  }
  async function diagnosis({host,h,job,api,fmtTime,fmtClock,review,logs,copyText,share,download,ask,rerun,back,draftText}){
    host.className='reference-layout ref-diagnosis';
    host.replaceChildren(h('p',{class:'hint'},'Loading saved evidence…'));
    let data,outcomeReview,uncertainty;
    try{const replies=await Promise.all([api('/v1/diagnoses/'+encodeURIComponent(job.id)+'/evidence'),api('/v1/diagnoses/'+encodeURIComponent(job.id)+'/review'),api('/v1/diagnoses/'+encodeURIComponent(job.id)+'/uncertainty').catch(()=>({available:false,reason:'Calibration could not be loaded.'}))]);data=replies[0];outcomeReview=replies[1].review;uncertainty=replies[2];}catch(error){if(host.isConnected)host.replaceChildren(h('p',{class:'error',role:'alert'},error.message),h('button',{type:'button',class:'btn',onclick:()=>diagnosis({host,h,job,api,fmtTime,fmtClock,review,logs,copyText,share,download,ask,rerun,back,draftText})},'Retry'));return;}
    if(!host.isConnected)return;
    const result=job.result||{},state=diagnosisState(job),roots=result.root_causes||[],rounds=result.rounds||[],unexplained=result.unexplained_services||[],series=data.series||[],edges=data.edges||[],alerts=data.alerts||[];
    const counts=new Map();for(const [caller] of edges)counts.set(caller,(counts.get(caller)||0)+1);
    const entry=alerts[0]?.service||[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||roots[0]||series[0]?.service;
    const root=roots[0],gaps=series.filter(s=>s.gaps?.length),missing=result.dropped_metrics||[],scope=[...new Set([...series.map(s=>s.service),...(data.scope||[]),...edges.flat()])];
    const gapServices=[...new Set(gaps.map(s=>s.service))];
    let focused=entry,trace=entry?[entry]:[],mapOnly=new URLSearchParams(location.search).get('panel')==='map',cursor=job.inject_time;
    const first=series.find(s=>s.service===root),path=dependencyPath(edges,entry,root),latest=alerts[0];
    const fixture=!!result.fixture||alerts.some(a=>a.name.includes('Synthetic'));
    const title=root?`Likely ${roots.length===1?'service':'services'}: ${roots.join(', ')}`:state.title;
    const heading=h('h1',{},title),subtitle=h('p',{class:'ref-subtitle'},'Select a service to see its metrics and dependencies.');
    const badge=h('strong',{class:'ref-badge'+(state.incomplete?' red':'')},state.badge);
    const metadata=h('div',{class:'ref-incident-meta'},badge,alerts.some(a=>a.status==='firing')?h('span',{class:'ref-badge red'},'Alert firing'):null,h('span',{},'Started '+fmtTime(job.inject_time)),h('span',{class:'mono'},'Diagnosis #'+job.id.slice(0,8)),fixture?h('span',{class:'ref-badge'},'Synthetic fixture'):null);
    const draft=h('textarea',{'aria-label':'Incident status draft'});draft.value=`${entry||'Incident'} · ${fmtTime(job.inject_time)}. ${root?'CoRCA points to '+root+' first. '+(path.length?'Dependency path: '+path.join(' → ')+'. ':''):'No candidate cause was named. '}${unexplained.length?'Still unexplained: '+unexplained.join(', ')+'. ':''}${gaps.length?'Missing samples: '+gapServices.join(', ')+'. ':''}Next: ${root?'inspect '+root+' metrics and recent changes':'verify incident timing and service coverage'}. Findings need independent confirmation.`;
    if(typeof draftText==='string')draft.value=draftText;
    const tools=h('div',{class:'ref-incident-tools'},h('button',{type:'button',class:'btn',onclick:()=>copyText(draft.value)},'Copy update'),h('button',{type:'button',class:'btn',onclick:ask},'Ask CoRCA'));
    const tabButtons=[h('button',{type:'button',onclick:()=>switchView(false)},'Summary'),h('button',{type:'button',onclick:()=>switchView(true)},'Service map')];
    const tabs=h('div',{class:'ref-segment',role:'group','aria-label':'Diagnosis view'},...tabButtons);
    const pagehead=h('div',{class:'ref-diagnosis-heading'},h('div',{},heading,metadata,subtitle),h('div',{class:'ref-heading-right'},tabs,tools));
    const takeaway=h('dl',{class:'ref-facts'});
    const strip=h('section',{class:'card','aria-label':'Diagnosis takeaway'},takeaway);
    if(root){
      const explained=rounds.find(r=>r.service===root)?.explained||[];
      if(explained.length||first)takeaway.append(h('dt',{},'Why'),h('dd',{},
        explained.length?`Linked symptoms at ${explained[0]}${explained.length>1?' and '+(explained.length-1)+' more':''}. `:'',first?metricSummary(first)+'.':''));
      takeaway.append(h('dt',{},'Next check'),h('dd',{},`Check ${root} for recent changes.`));
    }
    if(!root){
      const coverage=()=>{investigation.open=true;blind.scrollIntoView({block:'start'});},insufficient=result.status==='insufficient_evidence';
      takeaway.append(h('dt',{},'Why'),h('dd',{},state.description),
        h('dt',{},'Next check'),h('dd',{},state.incomplete?'Review the run details before retrying.':insufficient?'Check for missing streams and verify the incident window.':'Compare the incident window with the affected service’s logs.'));
      strip.append(h('div',{class:'actions'},h('button',{type:'button',class:'link-button',onclick:coverage},'Review data coverage'),state.incomplete?h('button',{type:'button',class:'btn',onclick:rerun},'Run again'):!insufficient?h('button',{type:'button',class:'btn',onclick:()=>logs(latest?.service||'')},'Analyze logs'):null));
    }
    const graph=h('div',{class:'ref-graph'}),traceBar=h('div',{class:'ref-trace'}),inspector=h('aside',{class:'card ref-inspector'});
    const graphTitle=h('h2',{},root?'How it spread':'Service dependencies'),traceLink=h('button',{type:'button',class:'link-button',onclick:()=>switchView(true)},'Trace it step by step');
    const mapHead=h('div',{class:'ref-card-head'},graphTitle,h('span',{class:'hint'},'Arrows point from caller to callee.'),traceLink);
    const replay=h('input',{type:'range',min:job.window[0],max:job.window[1],step:1,value:cursor,'aria-label':'Replay incident evidence'}),clock=h('output',{},fmtClock(cursor));
    const replayBar=h('div',{class:'ref-replay'},h('span',{},'Replay'),replay,clock);
    const legend=h('div',{class:'ref-legend'},...[[colors[0],'Candidate cause'],['#d93025','Alerting symptom'],['#e98200','Missing data / unexplained'],['#9aa0a6','No candidate designation']].map(([color,text])=>h('span',{},h('i',{style:`--legend:${color}`}),text)));
    const graphCard=h('section',{class:'card ref-map-card'},mapHead,traceBar,graph,replayBar,legend);
    const evidence=h('section',{class:'card ref-evidence'},h('div',{class:'ref-card-head'},h('h2',{},'Evidence on one clock'),h('span',{class:'hint'},'Use Replay to inspect all signals at one time.')));
    const priority=[...new Set([root,...roots.slice(1).filter(name=>!gaps.some(s=>s.service===name)),entry,...roots.filter(name=>gaps.some(s=>s.service===name)),...unexplained,...series.map(s=>s.service)])],ordered=priority.flatMap(name=>series.filter(s=>s.service===name)),readouts=[];
    const valueAt=(item,t)=>{if((item.gaps||[]).some(([a,b])=>a<=t&&t<=b))return 'no data';const point=item.points.reduce((best,p)=>Math.abs(p[0]-t)<Math.abs(best[0]-t)?p:best,item.points[0]);return Number.isFinite(point?.[1])?number(point[1]):'not recorded';};
    const signals=h('div',{}),moreSignals=h('details',{class:'ref-more-signals'},h('summary',{},`More signals · ${Math.max(0,ordered.length-5)}`));
    ordered.forEach((item,i)=>{const value=h('output',{},valueAt(item,cursor)),chart=signalChart(item,job,cursor,fmtClock);chart.classList.add('ref-signal-chart');const tone=alerts.some(a=>a.service===item.service)?'#d93025':unexplained.includes(item.service)?'#e98200':'#0b57d0';chart.querySelector('path[stroke="#0b57d0"]')?.setAttribute('stroke',tone);if(unexplained.includes(item.service))chart.querySelector('path[stroke="#e98200"]')?.setAttribute('stroke-dasharray','4 3');const row=h('div',{class:'ref-signal-row'},h('div',{},h('strong',{class:'mono'},item.service),h('small',{},item.metric+' · ',value)),chart);readouts.push({item,value});(i<5?signals:moreSignals).append(row);});
    evidence.append(signals);if(ordered.length>5)evidence.append(moreSignals);
    if(!series.length)evidence.append(h('div',{class:'ref-empty'},'No captured metric samples for this diagnosis. Run a new diagnosis to capture its evidence.'));
    const taskCount=h('span',{class:'hint'}),tasks=[root?'Check '+root+' '+(first?.metric.includes('connection')?'connection pool':'metrics'):'Verify incident timing',root?'Look for recent changes to '+root:'Verify service coverage',unexplained.length?'Analyze '+unexplained[0]+' logs':'Review data gaps','Prepare a status update'];
    let checked;try{checked=JSON.parse(localStorage.getItem('corca:steps:'+job.id)||'[]');if(!Array.isArray(checked))checked=[];}catch{checked=[];}
    const next=h('section',{class:'card ref-next'},h('div',{class:'ref-card-head'},h('h2',{},'Next steps'),taskCount));
    const updateCount=()=>taskCount.textContent=checked.filter(i=>i>=0&&i<4).length+' of 4 done';updateCount();
    tasks.forEach((text,i)=>{const box=h('input',{type:'checkbox','aria-label':text});box.checked=checked.includes(i);box.addEventListener('change',()=>{checked=box.checked?[...new Set([...checked,i])]:checked.filter(n=>n!==i);try{localStorage.setItem('corca:steps:'+job.id,JSON.stringify(checked));}catch{}updateCount();});next.append(h('label',{class:'ref-task'},box,h('strong',{},text)));});next.append(h('button',{type:'button',class:'btn primary',onclick:()=>logs(unexplained[0]||entry)},unexplained.length?'Analyze '+unexplained[0]+' logs':'Analyze a log file'));
    const blind=h('section',{class:'card '+(gaps.length||unexplained.length||missing.length?'ref-blind':'ref-coverage-card')},h('h2',{},'Data coverage'));
    const gapDetails=h('details',{class:'ref-gap-details'},h('summary',{},'Affected services & times'));
    for(const item of gaps)gapDetails.append(h('p',{},h('strong',{class:'mono'},item.service+' · '+item.metric),': no samples '+item.gaps.map(([a,b])=>a===b?fmtClock(a):fmtClock(a)+'–'+fmtClock(b)).join(', ')+(item.gaps_truncated?' (additional gaps not shown)':'')));
    for(const name of unexplained)gapDetails.append(h('p',{},h('strong',{class:'mono'},name),' · unexplained symptom'));
    if(gaps.length||unexplained.length)blind.append(h('p',{},`Gaps: ${gapServices.length} service${gapServices.length===1?'':'s'} · Unexplained symptoms: ${unexplained.length}`),gapDetails);
    if(!gaps.length&&!unexplained.length)blind.append(h('p',{},missing.length?`${missing.length} metric streams were dropped.`:'No gaps or unexplained services were reported.'));
    const covered=new Set(series.filter(s=>s.points.some(p=>p[1]!==null)).map(s=>s.service)).size,total=scope.length;
    blind.append(h('div',{class:'ref-coverage'},h('span',{},'Captured data'),h('span',{class:'mono'},`${covered} / ${total} services`)),h('div',{class:'quality-track'},h('div',{class:'quality-fill',style:`width:${total?covered/total*100:0}%`})));
    const status=h('section',{class:'card ref-status'},h('div',{class:'ref-card-head'},h('h2',{},'Status update'),h('span',{class:'hint'},'Draft · edit before copying')),draft,h('div',{class:'actions'},h('button',{type:'button',class:'btn',onclick:()=>copyText(draft.value)},'Copy text'),h('button',{type:'button',class:'btn',onclick:share},'Copy link'),h('button',{type:'button',class:'btn',onclick:download,'aria-label':'Download diagnosis evidence'},'↓')));
    const main=h('div',{class:'ref-investigation-main'},graphCard,evidence);
    const side=h('aside',{class:'ref-investigation-side'},blind,
      h('details',{class:'card ref-optional'},h('summary',{},'Investigation checklist'),next),
      h('details',{class:'card ref-optional'},h('summary',{},'Draft a status update'),status));
    const columns=h('div',{class:'ref-investigation-columns'},main,side);
    const analysisCards=h('details',{class:'card ref-optional'},h('summary',{},'Analysis details'));
    if(result.fusion){
      const f=result.fusion,t=f.topology||{},fusionCard=h('section',{class:'card'},h('h2',{},'Combined telemetry'),h('p',{},'Used: '+(f.used_modalities||[]).join(', ')),h('p',{},String(f.span_count||0)+' spans · '+String(f.log_count||0)+' log records · '+String(f.linked_log_count||0)+' logs linked to spans'));
      fusionCard.append(h('p',{},String((t.added||[]).length)+' dependencies newly observed during the incident. '+String((t.not_observed_during_incident||[]).length)+' normal-window dependencies were not observed again; this does not prove removal.'));
      for(const note of f.notes||[])fusionCard.append(h('p',{class:'hint'},note));
      if(f.discarded_columns?.length)fusionCard.append(h('p',{class:'hint'},f.discarded_columns.length+' sparse streams excluded by the quality filter.'));
      analysisCards.append(fusionCard);
    }
    if(roots.length){
      const calibrated=h('section',{class:'card'},h('h2',{},'Candidate reliability'));
      if(uncertainty?.available){
        for(const candidate of uncertainty.candidates||[])calibrated.append(h('p',{},h('strong',{class:'mono'},candidate.service),': '+(Number.isFinite(candidate.probability)?Math.round(candidate.probability*100)+'% estimated correctness':candidate.reason)));
        calibrated.append(h('p',{class:'hint'},uncertainty.validation.training_incidents+' training incidents · '+uncertainty.validation.incidents+' held-out incidents · Brier score '+uncertainty.validation.brier_score.toFixed(3)),h('p',{class:'hint'},uncertainty.scope));
      }else calibrated.append(h('p',{},uncertainty?.reason||'Confirmed outcomes are needed to estimate reliability.'),h('p',{class:'hint'},String(uncertainty?.eligible_incidents||0)+' eligible earlier incidents.'),h('button',{type:'button',class:'btn',onclick:()=>review()},'Review this outcome'));
      analysisCards.append(calibrated);
    }
    if(result.structural_model){
      const model=result.structural_model,card=h('section',{class:'card'},h('h2',{},'Estimated effect of repair'));
      if(!model.available)card.append(h('p',{},model.reason||'Insufficient evidence for a repair estimate.'));
      for(const repair of model.repairs||[]){
        card.append(h('h3',{},'If '+repair.service+' returns to its normal level'));
        const effects=[...repair.effects].sort((a,b)=>Math.abs(b.estimated_reduction)-Math.abs(a.estimated_reduction)).slice(0,6);
        for(const effect of effects)card.append(h('p',{},h('strong',{class:'mono'},effect.service),' · '+effect.metric+': '+number(effect.observed)+' → '+number(effect.after_repair)));
      }
      card.append(h('p',{class:'hint'},model.note),h('details',{},h('summary',{},'Model assumptions'),h('p',{},(model.assumptions||[]).join('; '))));
      analysisCards.append(card);
    }
    if(result.fusion||roots.length||result.structural_model)main.append(analysisCards);
    const candidates=h('section',{class:'card ref-candidates'},h('div',{class:'ref-card-head'},h('h2',{},root?'Candidates':'Outcome review'),root?h('span',{class:'hint'},'Relative scores, not probabilities.'):null));
    const table=h('table',{},h('caption',{class:'sr'},'Candidate causes and independent outcome review'),h('thead',{},h('tr',{},...['#','Service','Relative score','Evidence','Explains the alert?','Your call'].map(text=>h('th',{scope:'col'},text))))),tbody=h('tbody',{}),maxScore=Math.max(0,...rounds.map(r=>Number.isFinite(r.score)?r.score:0));
    roots.forEach((name,i)=>{const round=rounds.find(r=>r.service===name),item=series.find(s=>s.service===name),score=round?.score,dep=dependencyPath(edges,entry,name);tbody.append(h('tr',{},h('td',{},String(i+1)),h('td',{},h('strong',{class:'mono'},name),h('small',{},item?metricSummary(item):'No captured metric')),h('td',{},h('div',{class:'ref-score'},h('div',{class:'quality-track'},h('div',{class:'quality-fill',style:`width:${maxScore&&Number.isFinite(score)?Math.max(0,score)/maxScore*100:0}%`})),h('span',{class:'mono'},number(score)))),h('td',{class:item?.gaps?.length?'ref-amber':'ref-blue'},item?.gaps?.length?'Data gap':item?'Captured signal':'Not captured'),h('td',{},round?.explained?.includes(entry)?'Yes'+(dep.length>2?', via '+dep[1]:', directly'):'Not reported'),h('td',{},h('div',{class:'ref-review-actions'},h('button',{type:'button',class:'btn ref-confirm',onclick:()=>review(name,'confirm')},outcomeReview?.outcome==='fault'&&outcomeReview.root_causes.includes(name)?'Confirmed':'Confirm'),h('button',{type:'button',class:'btn',onclick:()=>review(name,'rule_out')},outcomeReview&&outcomeReview.outcome!=='unconfirmed'&&!outcomeReview.root_causes.includes(name)?'Ruled out':'Rule out')))));});table.append(tbody);
    if(roots.length)candidates.append(h('div',{class:'ref-table-scroll'},table));else candidates.append(h('div',{class:'ref-empty'},'Confirm whether this was an incident or a healthy window.',job.status==='cancelled'?h('p',{class:'hint'},'Cancelled runs are not scored in evaluations. Run a completed analysis before reviewing its outcome.'):h('button',{type:'button',class:'btn',onclick:()=>review()},'Review outcome')));
    candidates.append(h('p',{class:'ref-card-foot'},root?'Confirm causes only with independent evidence.':'Only independently verified outcomes are included in evaluations.'));
    const technical=h('details',{class:'ref-technical'},h('summary',{},'Diagnosis details & evidence'),h('p',{class:'hint'},data.note),h('p',{class:'mono hint'},`Window ${fmtClock(job.window[0])}–${fmtClock(job.window[1])} · ${job.method.toUpperCase()} · ${result.processing_seconds?.toFixed(2)??'unknown'} s processing`),h('div',{class:'actions'},h('button',{type:'button',class:'btn',onclick:download},'Download evidence'),h('button',{type:'button',class:'btn',onclick:rerun},'Re-run diagnosis')));
    function inspect(name,reset=false){focused=name;trace=reset?[name]:trace.includes(name)?trace.slice(0,trace.indexOf(name)+1):[...trace,name];drawMap();}
    function drawMap(){
      traceBar.replaceChildren(h('span',{class:'hint'},'Your trace'),...trace.map(name=>h('button',{type:'button',class:'trace-chip',onclick:()=>inspect(name)},name)),h('button',{type:'button',class:'link-button',onclick:()=>inspect(entry,true)},'Start over'));
      const active=mapOnly?focused:entry,parents=[...new Set(edges.filter(e=>e[1]===active).map(e=>e[0]))],children=[...new Set(edges.filter(e=>e[0]===active).map(e=>e[1]))],grandchildren=[...new Set(edges.filter(e=>children.includes(e[0])).map(e=>e[1]))].filter(n=>n!==active&&!children.includes(n));
      const extras=mapOnly?[]:[...new Set(edges.filter(([a,b])=>grandchildren.includes(b)&&!children.includes(a)&&a!==active).map(([a])=>a))];
      const height=mapOnly?Math.max(430,Math.min(10,Math.max(parents.length,children.length))*70+90):Math.max(300,Math.min(10,Math.max(children.length,grandchildren.length+extras.length))*70+70),canvas=svg('svg',{viewBox:`0 0 800 ${height}`,role:'group','aria-label':'Configured service dependencies'}),pattern='map-gap-'+signalNumber++;
      canvas.append(svg('defs',{},svg('pattern',{id:pattern,width:8,height:8,patternUnits:'userSpaceOnUse'},svg('rect',{width:8,height:8,fill:'#fef7e0'}),svg('path',{d:'M0,8 L8,0',stroke:'#e98200','stroke-width':1}))));
      const coords=new Map();if(active)coords.set(active,[mapOnly?290:40,height/2-26]);
      const place=(names,x)=>names.slice(0,10).forEach((name,i)=>{if(!coords.has(name))coords.set(name,[x,50+i*70]);});
      if(mapOnly){place(parents,25);place(children,555);canvas.append(svg('text',{x:30,y:22,'font-size':10,fill:'#5f6368'},'ENTRY'),svg('text',{x:300,y:22,'font-size':10,fill:'#5f6368'},'SERVICES'),svg('text',{x:565,y:22,'font-size':10,fill:'#5f6368'},'DEPENDENCIES'));}
      else{place(children,295);place([...grandchildren,...extras],555);}
      for(const [a,b] of edges){if(!coords.has(a)||!coords.has(b))continue;const from=coords.get(a),to=coords.get(b),vertical=from[0]===to[0],x1=vertical?from[0]+85:from[0]+170,x2=vertical?to[0]+85:to[0],y1=vertical?from[1]:from[1]+25,y2=vertical?to[1]+50:to[1]+25,blue=!mapOnly&&path.includes(a)&&path[path.indexOf(a)+1]===b;canvas.append(svg('path',{d:`M${x1},${y1} L${x2},${y2}`,stroke:blue?'#0b57d0':'#a5a8ad','stroke-width':blue?2:1.4,fill:'none'}));const angle=Math.atan2(y2-y1,x2-x1),size=8;canvas.append(svg('path',{d:`M${x2-size*Math.cos(angle-.5)},${y2-size*Math.sin(angle-.5)} L${x2},${y2} L${x2-size*Math.cos(angle+.5)},${y2-size*Math.sin(angle+.5)}`,stroke:blue?'#0b57d0':'#a5a8ad',fill:'none'}));}
      for(const [name,[x,y]] of coords){const gap=gaps.some(s=>s.service===name),unknown=unexplained.includes(name),alerting=alerts.some(a=>a.service===name),candidate=roots.includes(name),caution=gap||unknown,tone=caution?'#e98200':alerting?'#d93025':candidate?'#0b57d0':'#bdc1c6',fill=gap?`url(#${pattern})`:unknown?'#fff':alerting?'#f9dedc':candidate?'#d3e3fd':'#fff';const node=svg('g',{role:'button',tabindex:0,'aria-label':'Inspect service '+name,class:'service-node'});if(mapOnly&&name===focused)node.append(svg('rect',{x:x-5,y:y-5,width:180,height:60,rx:13,fill:'none',stroke:'#1f1f1f','stroke-width':2}));node.append(svg('rect',{x,y,width:170,height:50,rx:10,fill,stroke:tone,'stroke-width':1.7,...(caution?{'stroke-dasharray':'5 3'}:{})}),svg('text',{x:x+12,y:y+21,'font-size':15,fill:'#1f1f1f'},name.length>21?name.slice(0,19)+'…':name),svg('text',{x:x+12,y:y+39,'font-size':12,fill:gap||unknown?'#8a5300':'#5f6368'},gap?'data gap':unknown?'unexplained':alerting?'alerting symptom':candidate?'#'+(roots.indexOf(name)+1)+' candidate':'not ranked'));node.addEventListener('click',()=>{if(!mapOnly)switchView(true);inspect(name);});node.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();if(!mapOnly)switchView(true);inspect(name);}});canvas.append(node);}
      graph.replaceChildren(canvas);if(!active)graph.replaceChildren(h('div',{class:'ref-empty'},'No saved service topology for this diagnosis.'));
      const item=series.find(s=>s.service===focused),deps=edges.filter(e=>e[0]===focused).map(e=>e[1]);
      inspector.replaceChildren(h('p',{class:'eyebrow'},`Step ${trace.length} · inspecting`),h('h2',{class:'mono'},focused||'No service'),h('span',{class:'ref-badge '+(focused===entry&&alerts.length?'red':'')},focused===entry&&alerts.length?'Alerting · start here':roots.includes(focused)?'Candidate cause':'Service dependency'));
      if(item){const spark=signalChart(item,job,cursor,fmtClock);spark.querySelector('path[stroke="#0b57d0"]')?.setAttribute('stroke',focused===entry&&alerts.length?'#d93025':unexplained.includes(focused)?'#e98200':'#0b57d0');inspector.append(h('p',{class:'ref-metric-description'},metricSummary(item)),spark);}else inspector.append(h('p',{class:'ref-empty'},'No captured metric preview.'));
      inspector.append(h('div',{class:'ref-inspector-note'},focused===entry?'Start here. Follow a dependency and compare its signal. The map alone does not confirm the cause.':'Compare this service with its callers. A candidate still needs independent confirmation.'),h('p',{class:'eyebrow'},'It depends on'));
      for(const name of deps)inspector.append(h('div',{class:'ref-dependency'},h('div',{},h('span',{class:'mono'},name),h('small',{},gaps.some(s=>s.service===name)?'Missing metric samples':roots.includes(name)?'#'+(roots.indexOf(name)+1)+' candidate':'Not ranked as a cause')),h('button',{type:'button',class:'btn '+(name===path[path.indexOf(focused)+1]?'primary':''),onclick:()=>inspect(name)},'Follow')));
      if(!deps.length)inspector.append(h('p',{class:'hint'},'No downstream dependency configured. This does not confirm a root cause.'));
      if(parents.length>10||children.length>10)inspector.append(h('p',{class:'hint'},'Map preview shows up to 10 neighbors per column. All direct dependencies are listed above.'));
      inspector.append(h('div',{class:'ref-inspector-actions'},h('button',{type:'button',class:'btn',onclick:()=>{switchView(false);investigation.open=true;evidence.scrollIntoView({block:'start'});}},'Full evidence'),h('button',{type:'button',class:'btn',onclick:()=>logs(focused)},'Analyze its logs')));
    }
    replay.addEventListener('input',()=>{cursor=Number(replay.value);clock.textContent=fmtClock(cursor);replay.setAttribute('aria-valuetext',fmtTime(cursor));for(const {item,value} of readouts)value.textContent=valueAt(item,cursor);for(const line of host.querySelectorAll('[data-replay-cursor]')){const x=12+(cursor-Number(line.dataset.start))/(Number(line.dataset.end)-Number(line.dataset.start))*606;line.setAttribute('x1',x);line.setAttribute('x2',x);}});
    function switchView(value){
      mapOnly=value;investigation.hidden=value;candidateReview.hidden=value||job.status==='cancelled';
      if(value)investigation.after(columns);else investigation.append(columns);
      analysisCards.hidden=value;host.classList.toggle('is-map',value);heading.textContent=value?'Explore service dependencies':title;subtitle.hidden=!value;strip.hidden=value;side.hidden=value;evidence.hidden=value;technical.hidden=value;replayBar.hidden=value;mapHead.hidden=value;traceBar.hidden=!value;inspector.hidden=!value;tools.hidden=value;for(const [i,button] of tabButtons.entries())button.setAttribute('aria-pressed',String(value===(i===1)));if(value)main.append(inspector);else inspector.remove();drawMap();
      if(!host.isConnected||host.closest('[hidden]'))return;
      const crumb=document.getElementById('breadcrumb-page');if(crumb)crumb.replaceChildren(h('button',{type:'button',class:'link-button',onclick:back},'Diagnoses'),h('span',{},' / #'+job.id.slice(0,8)+(value?' / Service map':'')));
      const url=new URL(location.href);if(value)url.searchParams.set('panel','map');else url.searchParams.delete('panel');history.replaceState(null,'',url);
    }
    const investigation=h('details',{class:'card setup-section'},h('summary',{},'Charts, data coverage & investigation'));
    const candidateReview=h('details',{class:'card setup-section'},h('summary',{},root?'Candidate scores & outcome review':'Outcome review'),candidates);
    host.replaceChildren(pagehead,strip,investigation,candidateReview,technical);switchView(mapOnly);
  }
  globalThis.CoRCAVisuals={rank,stats,comparable,interval,declaredTargets,runLabel,evaluationRuns,evaluationHistory,dependencyPath,metricSummary,evidenceCoverage,diagnosisState,evaluations,diagnosis};
})();
