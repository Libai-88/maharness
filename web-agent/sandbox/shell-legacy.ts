export type ShellKindLike = 'powershell' | 'cmd' | 'bash' | 'auto';
export type ShellExecResolver = (
  command: string,
  shell: ShellKindLike,
) => { command: string; args: string[] } | undefined;
