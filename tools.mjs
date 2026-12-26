import {tool} from 'ai';
import {z} from 'zod';

// Bind each role to a single local task. No keys, addresses or amounts in model inputs.
export function taskTools(poster, worker, deadline) {
  if (poster.chainId !== 31337 || worker.chainId !== 31337) throw Error('Local Anvil only');
  let id, stage = 'new';
  function step(from, to, inputSchema, run) {
    return tool({description: from + ' -> ' + to, inputSchema, async execute(input) {
      if (stage !== from) throw Error('Out of sequence: ' + stage);
      const args = inputSchema.parse(input);
      stage = 'pending';
      try {
        await run(args);
        const task = await poster.readTask(id);
        if (task.statusName !== to) throw Error('Unexpected receipt state');
        stage = to;
        return {task: String(id), status: stage};
      } catch (e) {
        stage = 'halted'; // do not retry an ambiguous write
        throw e;
      }
    }});
  }
  const empty = z.object({}).strict();
  const text = z.string().trim().min(1).max(1024);
  return {
    poster: {
      post: step('new', 'Open', z.object({spec:text}).strict(), async ({spec}) => {
        id = (await poster.postTask(25000000n, deadline, spec)).taskId;
      }),
      accept: step('Submitted', 'Accepted', empty, () => poster.acceptTask(id))
    },
    worker: {
      claim: step('Open', 'Assigned', empty, () => worker.claimTask(id)),
      submit: step('Assigned', 'Submitted', z.object({result:text}).strict(),
                   ({result}) => worker.submitResult(id, result))
    }
  };
}
