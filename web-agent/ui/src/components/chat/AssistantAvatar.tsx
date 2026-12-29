// ui/src/components/chat/AssistantAvatar.tsx —— 对话页助手头像
// 与首页贴纸共用同一张图：用户挑的照片会直接成为值班助手在对话里的头像；
// 未选择时保留原品牌标记；双击拍一拍的行为保持不变。
import BrandMark, { BRAND_MARK_SRC } from '@/brand/BrandMark';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { MessageAvatar } from '@/components/ui/message';
import { cn } from '@/lib/utils';
import { useStickerSrc } from '@/sticker';

export default function AssistantAvatar({ patted, onPat, patId = '' }: { patted?: boolean; onPat?: (id: string) => void; patId?: string }) {
  const sticker = useStickerSrc();
  const src = sticker || BRAND_MARK_SRC;
  const custom = Boolean(sticker && sticker !== BRAND_MARK_SRC);
  return (
    <MessageAvatar
      data-testid="assistant-avatar"
      data-sticker={custom ? 'custom' : 'default'}
      className={cn(
        'chat-assistant-avatar mt-0.5 size-7 min-w-7 self-start rounded-full bg-card transition-transform group-has-data-[slot=message-footer]/message:translate-y-0',
        patted && 'animate-bounce',
      )}
      onDoubleClick={onPat ? () => onPat(patId) : undefined}
      title="双击拍一拍"
    >
      <Avatar size="sm" className="size-full">
        <AvatarImage src={src} alt="" className={custom ? 'size-full object-cover' : 'bg-transparent p-0'} />
        <AvatarFallback className="bg-transparent">
          <BrandMark size={14} />
        </AvatarFallback>
      </Avatar>
    </MessageAvatar>
  );
}
