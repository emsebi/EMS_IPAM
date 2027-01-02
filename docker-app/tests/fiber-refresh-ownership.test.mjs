import test from 'node:test';
import assert from 'node:assert/strict';
import {createPageRefresh} from '../../modules/fiber-planner/public/page-refresh.mjs';

test('SSE during initial access load keeps navigation owner and revalidates after mount',async()=>{
 const OriginalObserver=globalThis.MutationObserver;
 globalThis.MutationObserver=class{observe(){}};
 try{
  const events=new EventTarget(),state={view:'module',currentModuleId:'fiber-planner',currentModuleRouteParts:[],bootstrap:{user:{id:'u'}},events};
  let reopen=0,read=0,discard=0;
  const opts=[{cloneNode:()=>({})}];
  const company={options:opts,replaceChildren(...v){this.options=v;},value:'a'};
  const refresh=createPageRefresh({state,page:{replaceChildren(){discard++;}},request:async()=>{read++;return {items:[{id:'a',name:'A'}],canEdit:true};},E:()=>({isConnected:true}),btn:()=>({}),L:en=>en,reopen:async()=>{reopen++;}});
  const old={isConnected:true},next={isConnected:true};
  refresh.begin(old);refresh.mount({root:old,company,scope:()=>'a',canEdit:true});
  old.isConnected=false;refresh.begin(next);
  events.dispatchEvent(new Event('change'));
  await refresh.open({fromRoute:true,routeParts:[]});
  assert.equal(reopen,0);assert.equal(read,0);
  refresh.mount({root:next,company,scope:()=>'a',canEdit:true});await Promise.resolve();
  assert.equal(read,1);assert.equal(company.value,'a');assert.equal(discard,0);
  // A late mount from the previous disconnected subsection can't seize ownership.
  refresh.mount({root:old,company,scope:()=>'a',canEdit:true});
  await refresh.open({fromRoute:true,routeParts:[]});assert.equal(reopen,0);assert.equal(read,2);
 }finally{globalThis.MutationObserver=OriginalObserver;}
});
