// 由系统分配回环端口，子进程确认两份写库均在内存后才允许发请求。
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';

const root=fileURLToPath(new URL('../../',import.meta.url));

export async function startTestServer({bank=root,password=''}={}) {
  const child=fork(fileURLToPath(new URL('../../server.mjs',import.meta.url)),['0','--test-in-memory'],{
    cwd:root, silent:true, execArgv:[],
    env:{...process.env, AI_CONFIG_DB:':memory:', SHANGAN_TEST_BANK:bank, SHANGAN_LOCAL_PASSWORD:password},
  });
  child.stdout.resume();
  let errors='';
  child.stderr.on('data',part=>{errors=(errors+String(part)).slice(-1000);});
  async function close() {
    if(child.exitCode!=null || child.signalCode) return;
    const exited=once(child,'exit');
    child.kill();
    await exited;
  }
  let timer;
  try {
    const base=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('测试服务启动超时')),30000);
      child.once('error',reject);
      child.once('exit',code=>reject(Error('测试服务异常退出 '+code+' '+errors)));
      child.once('message',m=>{
        if(!m?.inMemory || !Number.isInteger(m.port) || m.port<1 || m.port>65535) return reject(Error('测试库未隔离'));
        resolve('http://127.0.0.1:'+m.port);
      });
    });
    return {base,close};
  } catch(error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export const browserOptions=()=>process.env.SHANGAN_BROWSER ?
  {executablePath:process.env.SHANGAN_BROWSER,headless:true} : {channel:'msedge',headless:true};
