import {spawn} from 'node:child_process';
const server=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{env:{...process.env,EMS_TEST_PORT:'18927'},stdio:['ignore','pipe','pipe']});
let output='';
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Fixture startup timed out')),40000);
  for(const s of [server.stdout,server.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  server.on('exit',code=>{clearTimeout(timer);reject(new Error('Fixture startup failed '+code));});
 });
 await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['tests/fiber-installed-kind-conversion-browser.mjs'],{env:{...process.env,FIBER_BROWSER_APP:'fixture',FIBER_BROWSER_PHASE:'fixture'},stdio:'inherit'});
  child.on('exit',code=>code===0?resolve():reject(new Error('Installed acceptance fixture failed '+code)));
 });
}finally{server.kill('SIGTERM');}
