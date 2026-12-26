import ApprovalList from './ApprovalList';
import SessionCards from './SessionCards';
import type { ApprovalItem } from '../../types';
import type { CardActionInput, CardViewWire } from '../../cards-api';

interface Props {
  approvals: ApprovalItem[];
  cards: CardViewWire[];
  nowTick: number;
  onApproval: (id: string, approved: boolean) => void;
  onCardRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>;
}

/** 聊天底部阻断区：审批卡 + 通用交互卡片（question / secret）。 */
export default function ChatWaitingArea({ approvals, cards, nowTick, onApproval, onCardRespond }: Props) {
  if (!approvals.length && !cards.length) return null;
  if (!cards.length) return <ApprovalList approvals={approvals} nowTick={nowTick} onApproval={onApproval} />;
  if (!approvals.length) return <SessionCards cards={cards} nowTick={nowTick} onRespond={onCardRespond} />;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="chat-waiting-area">
      <ApprovalList approvals={approvals} nowTick={nowTick} onApproval={onApproval} />
      <SessionCards cards={cards} nowTick={nowTick} onRespond={onCardRespond} />
    </div>
  );
}
