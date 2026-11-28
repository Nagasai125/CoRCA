const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');

function fixture(){
  const nodes=[],urls=[];
  function h(tag,props={},...children){
    const node={tag,props,children,classList:{add(){},toggle(){}},addEventListener(){},remove(){},after(){},querySelector(){},
      append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(k,v){props[k]=v;}};
    nodes.push(node);return node;
  }
  const host=h('div'),crumb=h('strong',{},'Home'),view={hidden:false};
  host.isConnected=true;host.closest=selector=>selector==='[hidden]'&&view.hidden?view:null;
  const context=vm.createContext({URL,URLSearchParams,location:new URL('https://console.test/?view=diagnoses#abc'),
    history:{replaceState:(_state,_title,url)=>urls.push(url.href)},document:{createElementNS:(_,tag)=>h(tag),createTextNode:s=>s,getElementById:id=>id==='breadcrumb-page'?crumb:null}});
  vm.runInContext(readFileSync('frontend/workspace-visuals.js','utf8'),context);
  const render=evidence=>context.CoRCAVisuals.diagnosis({host,h,fmtClock:String,fmtTime:String,job:{id:'abc',window:[0,10],inject_time:5,method:'baro'},
    api:async url=>url.endsWith('/evidence')?evidence:{}});
  return {render,nodes,urls,crumb,view,context};
}

test('coverage lists separate gaps; isolated samples remain visible without bridging gaps',async()=>{
  const {render,nodes,crumb,urls}=fixture();
  await render({series:[{service:'api',metric:'latency',points:[[0,1],[3,null],[5,4],[9,3],[10,4]],gaps:[[2,4],[7,7]],gaps_truncated:true}]});
  const details=nodes.find(n=>n.props.class==='ref-gap-details');
  assert.match(JSON.stringify(details.children),/no samples 2\u20134, 7 \(additional gaps not shown\)/);
  const signal=nodes.find(n=>n.tag==='path'&&n.props.stroke==='#0b57d0');
  assert.equal(signal.props['stroke-linecap'],'round');
  assert.deepEqual(signal.props.d.match(/[MLh]/g),['M','h','M','h','M','h','L']);
  nodes.find(n=>n.tag==='button'&&n.children.includes('Service map')).props.onclick();
  assert.match(JSON.stringify(crumb.children),/#abc \/ Service map/);
  assert.match(urls.at(-1),/panel=map/);
});

test('late evidence cannot replace another view\'s breadcrumb or URL',async()=>{
  const {render,view,context,crumb,urls}=fixture();
  let finish;
  const rendering=render(new Promise(resolve=>{finish=resolve;}));
  view.hidden=true;context.location=new URL('https://console.test/?view=overview');
  finish({series:[]});await rendering;
  assert.deepEqual(crumb.children,['Home']);assert.deepEqual(urls,[]);
});
