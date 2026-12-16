import type { PersonaInfo } from '../../types';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

interface Props {
  persona: PersonaInfo;
  index: number;
  onToggle: (persona: PersonaInfo) => void;
  onEdit: (persona: PersonaInfo) => void;
  onRemove: (persona: PersonaInfo) => void;
}

export default function PersonaCard({ persona, index, onToggle, onEdit, onRemove }: Props) {
  return (
    <Card className="settings-card settings-persona-card" data-on={!!persona.enabled}>
      <CardHeader className="settings-persona-head">
        <span className="settings-persona-index" aria-hidden="true">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="settings-state-dot" data-on={!!persona.enabled} aria-hidden="true" />
        <div className="min-w-0">
          <CardTitle className="truncate">{persona.name}</CardTitle>
          <CardDescription>{persona.enabled ? '启用中' : '已停用'}</CardDescription>
        </div>
        <CardAction>
          <Switch
            checked={!!persona.enabled}
            aria-label={`${persona.enabled ? '停用' : '启用'}人设 ${persona.name}`}
            onCheckedChange={() => onToggle(persona)}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        <p className="settings-persona-quote line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">{persona.content}</p>
      </CardContent>
      <CardFooter className="settings-persona-actions justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => onEdit(persona)}>
          编辑
        </Button>
        <Button variant="destructive" size="sm" onClick={() => onRemove(persona)}>
          删除
        </Button>
      </CardFooter>
    </Card>
  );
}
