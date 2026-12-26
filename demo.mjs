import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import solc from 'solc';
import {createWalletClient, publicActions, http, erc20Abi} from 'viem';
import {foundry} from 'viem/chains';
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts';
import {createSicClient} from 'sic-escrow-mcp';
import {taskTools} from './tools.mjs';

if (process.argv.length === 2) {
  console.log('Dry run: post -> claim -> submit -> accept. No RPC or keys used.');
  process.exit(0);
}
assert.deepEqual(process.argv.slice(2), ['--local']);
const root = process.env.SIC_SOURCE || '../sic-escrow';
const rev = '834b12def092c0008672f57defca35391e0a1e04';
const sources = {};
for (const name of ['SICEscrow','MockUSDC','SicSupportedChain']) {
  const file = 'src/'+name+'.sol';
  sources[file] = {content:execFileSync('git',['-C',root,'show',rev+':'+file],{encoding:'utf8'})};
}
const build = JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings:{
  optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}
}}), {import:path=>({contents:readFileSync('node_modules/'+path,'utf8')})}));
for (const err of build.errors||[]) if (err.severity==='error') throw Error(err.formattedMessage);
const port = 19347;
const rpcUrl = 'http://127.0.0.1:'+port;
const node = spawn('node_modules/@foundry-rs/anvil-linux-amd64/bin/anvil',
  ['--host','127.0.0.1','--port',String(port),'--chain-id','31337'],{stdio:['ignore','pipe','ignore']});
try {
  await new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>reject(Error('Local node timeout')),5000);
    node.once('error',reject);
    node.once('exit',()=>reject(Error('Anvil stopped')));
    node.stdout.on('data',chunk=>{if(String(chunk).includes('Listening on')){clearTimeout(timer);resolve()}});
  });
  const keys = [generatePrivateKey(),generatePrivateKey()];
  const [owner,worker] = keys.map(k => privateKeyToAccount(k));
  const chain = createWalletClient({account:owner,chain:foundry,transport:http(rpcUrl)}).extend(publicActions);
  assert.equal(await chain.getChainId(),31337);
  for (const account of [owner,worker]) await chain.request({method:'anvil_setBalance',params:[account.address,'0x56bc75e2d63100000']});
  async function receipt(hash){
    const r = await chain.waitForTransactionReceipt({hash,pollingInterval:50});
    assert.equal(r.status,'success');
    return r;
  }
  async function deploy(name,args){
    const c = build.contracts['src/'+name+'.sol'][name];
    return (await receipt(await chain.deployContract({abi:c.abi,bytecode:'0x'+c.evm.bytecode.object,args}))).contractAddress;
  }
  const usdc = await deploy('MockUSDC',[]);
  const escrow = await deploy('SICEscrow',[usdc,owner.address,owner.address,50,259200n,false]);
  await receipt(await chain.writeContract({address:usdc,abi:build.contracts['src/MockUSDC.sol'].MockUSDC.abi,
    functionName:'mint',args:[owner.address,25000000n]}));
  const clients = await Promise.all(keys.map(privateKey=>createSicClient({privateKey,rpcUrl,usdc,escrow})));
  const {poster:p,worker:w}=taskTools(...clients,(await chain.getBlock()).timestamp+86400n);
  for (const [action,input] of [[p.post,{spec:'Count rows in a three-row fixture'}],[w.claim,{}],
     [w.submit,{result:'3 rows'}],[p.accept,{}]]) console.log(await action.execute(input));
  for (const [user,amount] of [[worker,24875000n],[owner,125000n]]) {
    const balance = await chain.readContract({address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[user.address]});
    assert.equal(balance,amount);
  }
  console.log('Verified 24.875 mock USDC to worker, 0.125 fee.');
} finally { node.kill(); }
