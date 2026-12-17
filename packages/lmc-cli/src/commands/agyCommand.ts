import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning';
import { inspectAgyCli } from '@/agy/preflight';
import { runAgy } from '@/agy/runAgy';

export async function handleAgyCommand(args: string[]): Promise<void> {
  if (args.includes('-h') || args.includes('--help')) {
    console.log([
      'yulor agy - Start or check an Antigravity agent session',
      '',
      'Usage:',
      '  yulor agy [--check] [--model <id>] [--effort <level>] [--permission-mode <mode>] [--resume <id>] [--verbose]',
      '',
      'Options:',
      '  --check                   Inspect local Antigravity CLI installation and readiness (JSON)',
      '  --model <id>              Override initial model',
      '  --effort <level>          Override initial reasoning effort',
      '  --permission-mode <mode>  Set initial permission mode',
      '  --resume <id>             Resume an existing Antigravity conversation',
      '  --verbose                 Enable verbose logging',
      '  -h, --help                Show this help message',
    ].join('\n'));
    return;
  }

  if (args[0] === '--check') {
    const result = inspectAgyCli();
    console.log(JSON.stringify(result, null, 2));
    if (!result.readyForSignIn) process.exitCode = 1;
    return;
  }

  let startedBy: 'daemon' | 'terminal' | undefined = undefined;
  let verbose = false;
  let model: string | undefined;
  let effort: string | undefined;
  let permissionMode: string | undefined;
  let resume: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--started-by') {
      startedBy = args[++i] as 'daemon' | 'terminal';
    } else if (args[i] === '--model') {
      model = args[++i];
    } else if (args[i] === '--effort') {
      effort = args[++i];
    } else if (args[i] === '--permission-mode') {
      permissionMode = args[++i];
    } else if (args[i] === '--resume') {
      resume = args[++i];
    } else if (args[i] === '--verbose') {
      verbose = true;
    }
  }

  const { credentials } = await authAndSetupMachineIfNeeded();
  await ensureDaemonRunning();

  const result = await runAgy({
    credentials,
    startedBy,
    verbose,
    model,
    effort,
    permissionMode,
    resume,
  });

  // A refresh replacement or idle-detach exit cannot leave a lingering PID
  // behind (otherwise daemon isRunning() treats it as alive and blocks 1-click
  // resume). Normal Node handle draining is insufficient when HTTPS keep-alive
  // pools or sidecar sockets retain handles after cleanup has completed.
  if (result === 'crashed') process.exit(1);
  if (result === 'refresh-handoff' || result === 'killed' || result === 'stopped') process.exit(0);
}
