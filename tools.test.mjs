import {test} from 'node:test';
import assert from 'node:assert/strict';
import {taskTools} from './tools.mjs';

function fixture(){
  const p = {chainId:31337, postTask:async()=>({taskId:1n}),readTask:async()=>({statusName:'Open'})};
  return taskTools(p,{chainId:31337},100n);
}
test('no production networks',()=>{
  assert.throws(()=>taskTools({chainId:8453},{chainId:31337},1n), /Local/);
});
test('worker cannot accept or claim before post',async()=>{
  const {worker}=fixture();
  assert.equal(worker.accept,undefined);
  await assert.rejects(worker.claim.execute({}),/sequence/);
});
test('reject model-supplied amount and concurrent duplicates',async()=>{
  const {poster}=fixture();
  await assert.rejects(poster.post.execute({spec:'job',amount:100}));
  const one=poster.post.execute({spec:'job'});
  await assert.rejects(poster.post.execute({spec:'job'}),/sequence/);
  assert.equal((await one).status,'Open');
});
test('a mismatched receipt halts the session',async()=>{
  const {poster}=taskTools({chainId:31337,postTask:async()=>({taskId:2n}),
    readTask:async()=>({statusName:'Cancelled'})},{chainId:31337},1n);
  await assert.rejects(poster.post.execute({spec:'job'}),/receipt/);
  await assert.rejects(poster.post.execute({spec:'job'}),/halted/);
});
