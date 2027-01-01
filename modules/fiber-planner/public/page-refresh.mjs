// Keep the owned view on a shell/SSE refresh, but never retain revoked access.
// The server still authorizes every read/write and checks record revisions.
export function createPageRefresh({state,page,request,E,btn,L,reopen}){
 let current=null,pending=null,blocked=null,events=null,ownsEvents=false,generation=0;
 const owned=view=>view?.root.isConnected&&state.view==='module'&&state.currentModuleId==='fiber-planner';
 function discard(view,message){
  if(current!==view||!owned(view))return;
  generation++;current=null;pending=null;
  blocked=E('section',{class:'fp-shell',id:'fpAccessChanged'},E('h2',{text:L('Fiber Planner','طراحی فیبر')}),
   E('p',{role:'alert',text:message}),btn(L('Reload Fiber','بازخوانی فیبر'),()=>{blocked=null;return reopen();},{id:'fpAccessReload'}));
  // Disconnect the old owner, including modal dialogs and pending UI responses.
  page.replaceChildren(blocked);
 }
 async function revalidate(){
  const view=current;if(!owned(view))return;
  const ticket=++generation,scope=view.scope(),userId=state.bootstrap?.user?.id;
  const changed=L('Access changed. The previous view and unsaved form were closed. Reload to continue with current permissions.','دسترسی تغییر کرده است. نمای قبلی و فرم ذخیره‌نشده بسته شدند؛ برای ادامه با مجوز فعلی بازخوانی کنید.');
  if(view.userId!==userId){discard(view,changed);return;}
  try{
   const data=await request('/api/fiber-planner/companies');
   if(ticket!==generation||current!==view||!owned(view))return;
   if(state.bootstrap?.user?.id!==userId){discard(view,changed);return;}
   // A response for an abandoned scope cannot replace or clear the next scope.
   if(view.scope()!==scope){await revalidate();return;}
   if(!Array.isArray(data.items)||typeof data.canEdit!=='boolean')throw new Error('Invalid access response');
   if(data.canEdit!==view.canEdit||(scope&&!data.items.some(c=>c.id===scope))){discard(view,changed);return;}
   const empty=view.company.options[0].cloneNode(true);
   view.company.replaceChildren(empty,...data.items.map(c=>E('option',{value:c.id,text:c.name})));
   view.company.value=scope;
  }catch(error){
   if(ticket!==generation||current!==view||!owned(view))return;
   if(view.scope()!==scope){await revalidate();return;}
   discard(view,[401,403].includes(error.status)?changed:L('Access could not be verified. The previous view and unsaved form were closed. Reload to retry.','بررسی دسترسی ممکن نشد. نمای قبلی و فرم ذخیره‌نشده بسته شدند؛ برای تلاش دوباره بازخوانی کنید.'));
  }
 }
 const sensitive=view=>owned(view)&&!!view.root.querySelector('[data-handoff-sensitive]');
 const accessMessage=()=>L('Access changed. The previous trace was closed. Reload to continue with current permissions.','دسترسی تغییر کرده است. ردیابی قبلی بسته شد؛ با مجوز فعلی بازخوانی کنید.');
 const onChange=event=>{
  let type;try{type=JSON.parse(event.data).type;}catch{}
  // Cross-company results (including requests in flight) cannot survive a
  // user/company permission event or a neutral handoff change notification.
  if(sensitive(current)&&['user','company','fiber-handoff'].includes(type)){discard(current,accessMessage());return;}
  if(owned(pending)){pending.dirty=true;return;}void revalidate();
 };
 const onStreamError=()=>{if(sensitive(current))discard(current,L('Access could not be verified. Reload to continue.','بررسی دسترسی ممکن نشد؛ برای ادامه بازخوانی کنید.'));};
 function stopListening(){
  events?.removeEventListener('change',onChange);events?.removeEventListener('error',onStreamError);if(ownsEvents)events?.close();events=null;ownsEvents=false;
 }
 function listen(){
  if(events&&(events===state.events||(!state.events&&ownsEvents)))return;
  stopListening();
  // On a direct URL load the shell starts its EventSource after openPage.
  // Use a temporary module-owned stream so early revocation is still observed.
  events=state.events||new EventSource('/api/events');ownsEvents=events!==state.events;
  // This also handles module revocation: the shell can reject navigation before
  // calling this module's openPage after removing it from its module catalog.
  events?.addEventListener('change',onChange);events?.addEventListener('error',onStreamError);
 }
 new MutationObserver(()=>{if(!owned(current)&&!owned(pending)&&!blocked?.isConnected)stopListening();}).observe(page,{childList:true});
 // A subsection takes ownership synchronously, before its first access read.
 // Shell refreshes arriving while that read is pending must not reopen the
 // default geographic view and discard navigation to the new subsection.
 function begin(root){
  if(!root.isConnected)return;
  generation++;current=null;blocked=null;
  pending={root,route:JSON.stringify(state.currentModuleRouteParts||[]),userId:state.bootstrap?.user?.id,dirty:false};
  listen();
 }
 function mount({root,company,scope,canEdit}){
  if(!root.isConnected||pending?.root!==root)return;
  const initial=pending;pending=null;
  generation++;blocked=null;current={root,company,scope,canEdit,userId:initial.userId,route:initial.route};listen();
  if(initial.dirty||initial.userId!==state.bootstrap?.user?.id)void revalidate();
 }
 async function open({fromRoute=false,routeParts=[]}={}){
  listen();
  if(fromRoute&&blocked?.isConnected)return;
  if(fromRoute&&owned(pending)&&pending.route===JSON.stringify(routeParts)){pending.dirty=true;return;}
  if(fromRoute&&owned(current)&&current.route===JSON.stringify(routeParts)){await revalidate();return;}
  generation++;current=null;pending=null;blocked=null;await reopen();
 }
 return {begin,mount,open};
}

