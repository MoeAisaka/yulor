import { describe,it,expect } from 'vitest';
import { validateRelease, engineCapabilities } from './managedRuntime';
describe('dual engine runtime contract',()=>{
 for(const engine of ['claude','codex'] as const) it(engine+' supports shared lifecycle and isolated release validation',()=>{
  expect(engineCapabilities(engine)).toMatchObject({authentication:true,refresh:true,resume:true,resourceFiles:true,resourceSearch:true,persistentFiles:true,model:true,effort:true});
  expect(()=>validateRelease({engine,version:'1.2.3',directory:'/tmp/release'})).not.toThrow();
  expect(()=>validateRelease({engine,version:'latest;bad',directory:'/tmp/release'})).toThrow();
 });
 it('does not advertise Codex-only settings for Claude',()=>{
  expect(engineCapabilities('claude').context).toBe(false);
  expect(engineCapabilities('codex').context).toBe(true);
 });
 it('advertises shared resource and persistent-file capabilities for Antigravity without Codex-only flags',()=>{
  expect(engineCapabilities('agy')).toMatchObject({
   authentication:true,
   authenticationRecovery:true,
   refresh:true,
   cancelRefresh:true,
   engineHandoff:true,
   resume:true,
   resourceFiles:true,
   resourceSearch:true,
   fileInbox:true,
   largeFiles:true,
   persistentFiles:true,
   model:true,
   effort:true,
   modelDiscovery:true,
   turnQueue:true,
   turnQueueLifecycle:true,
   automaticGoals:false,
   turnSteer:false,
   context:false,
   serviceTier:false,
   runtimeConfiguration:false,
  });
 });
});

it('recognizes the existing Codex refresh protocol without enabling legacy Claude', async()=>{
 const {refreshSupported}=await import('./managedRuntime');
 expect(refreshSupported({flavor:'codex',sessionConfiguration:true})).toBe(true);
 expect(refreshSupported({flavor:'claude',sessionConfiguration:true})).toBe(false);
 expect(refreshSupported({flavor:'codex',sessionConfiguration:true,sessionCapabilities:{refresh:false}})).toBe(false);
});
