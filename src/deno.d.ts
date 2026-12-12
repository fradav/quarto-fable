// Ambient Deno surface for editor type-checking only. Quarto runs engine
// scripts with its own bundled Deno; the plain TypeScript server otherwise
// cannot see those globals. Runtime truth stays with Deno itself.
declare namespace Deno {
  const args: string[];
  const env: {
    get(key: string): string | undefined;
    set(key: string, value: string): void;
  };

  interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  interface FileInfo {
    isFile: boolean;
    isDirectory: boolean;
    size: number;
  }

  function statSync(path: string | URL): FileInfo;
  function readDirSync(path: string | URL): Iterable<DirEntry>;
  function readDir(path: string | URL): AsyncIterable<DirEntry>;
  function readTextFileSync(path: string | URL): string;
  function readTextFile(path: string | URL): Promise<string>;
  function writeTextFile(path: string | URL, data: string): Promise<void>;
  function mkdir(path: string | URL, options?: { recursive?: boolean }): Promise<void>;
  function remove(path: string | URL, options?: { recursive?: boolean }): Promise<void>;
  function copyFile(from: string | URL, to: string | URL): Promise<void>;

  interface CommandOptions {
    args?: string[];
    cwd?: string | URL;
    env?: Record<string, string>;
    stdin?: "inherit" | "piped" | "null";
    stdout?: "inherit" | "piped" | "null";
    stderr?: "inherit" | "piped" | "null";
    timeout?: number;
  }

  interface CommandOutput {
    success: boolean;
    code: number;
    stdout: Uint8Array;
    stderr: Uint8Array;
  }

  interface CommandStatus {
    success: boolean;
    code: number;
    signal: string | null;
  }

  interface ChildProcess {
    readonly pid: number;
    readonly stdin: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    readonly status: Promise<CommandStatus>;
    output(): Promise<CommandOutput>;
    kill(signal?: string): void;
  }

  class Command {
    constructor(command: string | URL, options?: CommandOptions);
    readonly stdin: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    spawn(): ChildProcess;
    output(): Promise<CommandOutput>;
    kill(signal?: string): void;
  }
}
