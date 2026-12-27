/** 个人事项创建幂等指纹。 */
export function createFingerprint(args: Record<string, unknown>, sourceSessionId?: string): string {
  return JSON.stringify([
    args.title,
    args.note ?? '',
    args.due ?? '',
    args.dueTime ?? '',
    args.timeZone ?? 'Asia/Shanghai',
    args.prio ?? 3,
    args.projectId ?? '',
    args.repeat ?? '',
    args.blockedBy ?? [],
    args.materials ?? [],
    sourceSessionId ?? '',
  ]);
}
