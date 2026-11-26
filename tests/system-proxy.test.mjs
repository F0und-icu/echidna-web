import assert from 'node:assert/strict';
import test from 'node:test';
import {proxyEnvironment} from '../dist/server/system-proxy.js';

const system='<dictionary> {\n  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 6152\n  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 6152\n}';
test('macOS system proxies reach native OAuth and model subprocesses without proxying loopback',()=>{
  const env=proxyEnvironment({PATH:'/fixture',NO_PROXY:'internal.test'},system);
  assert.equal(env.HTTP_PROXY,'http://127.0.0.1:6152');assert.equal(env.HTTPS_PROXY,env.HTTP_PROXY);
  assert.equal(env.PATH,'/fixture');assert.equal(env.no_proxy,'internal.test,127.0.0.1,localhost,::1');assert.equal(env.NO_PROXY,env.no_proxy);
});
test('explicit proxy configuration takes precedence and disabled system proxies remain absent',()=>{
  const explicit={https_proxy:'http://explicit.test:80',HTTP_PROXY:'http://http.test:81'};
  const env=proxyEnvironment(explicit,system);assert.equal(env.https_proxy,explicit.https_proxy);assert.equal(env.HTTPS_PROXY,undefined);assert.equal(env.HTTP_PROXY,explicit.HTTP_PROXY);
  assert.equal(proxyEnvironment({ALL_PROXY:'http://all.test:82'},system).HTTPS_PROXY,undefined);
  assert.equal(proxyEnvironment({},system.replaceAll('Enable : 1','Enable : 0')).HTTPS_PROXY,undefined);
  assert.throws(()=>proxyEnvironment({},system.replace('HTTPSPort : 6152','HTTPSPort : 0')),/invalid host or port/);
});
