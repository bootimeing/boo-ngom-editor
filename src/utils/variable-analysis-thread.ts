import { parentPort, Worker } from 'worker_threads';
import type { EngineId } from '../types';
import { analyzeNestedVariables, NestedVariableAnalysis } from './nested-variable-analysis';
import { personalFlagRangeForEngine } from './variable-candidates';
import { createVariableData, VariableDependencies } from './variable-data';

interface Job { text: string; file: string; engine: EngineId; omitNamedTargets?: boolean }
interface Result { nested: NestedVariableAnalysis; dependencies: VariableDependencies; warnings: string[] }

// A scan owns one resolver cache. Never send VS Code objects or draft data to the worker.
function savedAnalyzer() {
  const warnings: string[] = [];
  const data = createVariableData(message => warnings.push(message));
  return ({ file, text, engine, omitNamedTargets }: Job): Result => {
    const dependencies: VariableDependencies = new Map();
    const { references, personalFlags } = analyzeNestedVariables(text, {
      ...data.options(file, { dependencies }),
      engine, omitNamedTargets, personalFlagRange: personalFlagRangeForEngine(engine),
    });
    // The list and candidate collector only consume resolved references, not the solver's value map.
    return { nested: { references, personalFlags, inferredValues: new Map() }, dependencies, warnings: warnings.splice(0) };
  };
}

if (require.main === module && parentPort) {
  const port = parentPort;
  const analyze = savedAnalyzer();
  port.on('message', (job: Job) => port.postMessage(analyze(job)));
}

/** The scanner submits files sequentially. Its thread lives only until this scan ends or is cancelled. */
export class VariableAnalysisThread {
  private worker?: Worker;
  private pending?: { resolve: (result?: Result) => void; reject: (error: Error) => void };
  private fallback?: ReturnType<typeof savedAnalyzer>;
  private stopped = false;
  constructor(private readonly log?: (message: string) => void) {}

  private start(): Worker {
    const worker = new Worker(__filename);
    worker.on('message', (result: Result) => {
      this.pending?.resolve(result);
      this.pending = undefined;
    });
    worker.on('error', error => this.pending?.reject(error));
    worker.on('exit', code => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.pending?.reject(new Error('变量分析线程退出 ' + code));
    });
    return worker;
  }

  async analyze(job: Job): Promise<Result | undefined> {
    if (this.stopped) return;
    if (!this.fallback) {
      try {
        const worker = this.worker ??= this.start();
        return await new Promise<Result | undefined>((resolve, reject) => {
          this.pending = { resolve, reject };
          worker.postMessage(job);
        });
      } catch (error) {
        if (this.stopped) return;
        this.pending = undefined;
        void this.worker?.terminate();
        this.worker = undefined;
        this.log?.('后台变量分析不可用，改用本地分析 ' + String(error));
        this.fallback = savedAnalyzer();
      }
    }
    return this.fallback(job);
  }

  stop(): void {
    this.stopped = true;
    this.pending?.resolve();
    this.pending = undefined;
    void this.worker?.terminate();
    this.worker = undefined;
  }
}
