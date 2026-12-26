import { Coins as IconCoin, LockKeyhole as IconLock, ArrowLeftRight as IconSwitch } from 'lucide-react';
import { AGENT_NAME, money } from '../../voice';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface Props {
  providerAuthFailed?: { label: string; lastError: string } | null;
  role?: string;
  budgetHit?: { cost: number; budget: number } | null;
  onOpenSettings?: () => void;
  onRoleReset?: () => void;
}

/** 聊天顶部提示条：线路凭据失效 / 角色接管 / 预算用完。 */
export default function ChatBanners({ providerAuthFailed, role, budgetHit, onOpenSettings, onRoleReset }: Props) {
  if (!providerAuthFailed && !role && !budgetHit) return null;
  return (
    <div className="mx-auto flex max-h-[min(18dvh,10rem)] w-full max-w-3xl min-w-0 shrink-0 flex-col gap-2 overflow-y-auto px-5 pt-3 sm:px-8">
      {providerAuthFailed && (
        <Alert title={providerAuthFailed.lastError}>
          <IconLock />
          <AlertTitle>线路凭据失效</AlertTitle>
          <AlertDescription>
            {AGENT_NAME}的一条线路钥匙过期了（{providerAuthFailed.label}），请在模型设置中检查。
          </AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onOpenSettings}>
              去换钥匙
            </Button>
          </AlertAction>
        </Alert>
      )}
      {role && (
        <Alert data-testid="role-banner">
          <IconSwitch />
          <AlertTitle>角色接管</AlertTitle>
          <AlertDescription>这件事现在由「{role}」接手。</AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onRoleReset}>
              换回{AGENT_NAME}
            </Button>
          </AlertAction>
        </Alert>
      )}
      {budgetHit && (
        <Alert data-testid="budget-banner">
          <IconCoin />
          <AlertTitle>预算用完了</AlertTitle>
          <AlertDescription>
            已用 {money(budgetHit.cost)} / 预算 {money(budgetHit.budget)}，做完的事都留在上面了。
          </AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onOpenSettings}>
              去调预算
            </Button>
          </AlertAction>
        </Alert>
      )}
    </div>
  );
}
