import type { AutomationDraft } from '../../automation-form';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

function OnceField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-at">运行时间</Label>
      <Input id="automation-at" type="datetime-local" value={form.at} onChange={(event) => onChange({ ...form, at: event.target.value })} />
    </div>
  );
}

function WeekdaySelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>星期</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((label, index) => (
            <SelectItem key={label} value={String(index)}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function MonthDayField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-day">每月日期</Label>
      <Input
        id="automation-day"
        type="number"
        min={1}
        max={31}
        value={form.dayOfMonth}
        onChange={(event) => onChange({ ...form, dayOfMonth: event.target.value })}
      />
    </div>
  );
}

function RecurrenceSelect({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>周期</Label>
      <Select value={form.recurrence} onValueChange={(value) => onChange({ ...form, recurrence: value as AutomationDraft['recurrence'] })}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="daily">每天</SelectItem>
          <SelectItem value="weekdays">工作日</SelectItem>
          <SelectItem value="weekly">每周</SelectItem>
          <SelectItem value="monthly">每月</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

function ScheduleFields({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <RecurrenceSelect form={form} onChange={onChange} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-time">运行时间</Label>
        <Input id="automation-time" type="time" value={form.time} onChange={(event) => onChange({ ...form, time: event.target.value })} />
      </div>
      {form.recurrence === 'weekly' && <WeekdaySelect value={form.dayOfWeek} onChange={(dayOfWeek) => onChange({ ...form, dayOfWeek })} />}
      {form.recurrence === 'monthly' && <MonthDayField form={form} onChange={onChange} />}
      <div className="flex flex-col gap-1.5 sm:col-span-2">
        <Label htmlFor="automation-zone">时区</Label>
        <Input
          id="automation-zone"
          value={form.timeZone}
          onChange={(event) => onChange({ ...form, timeZone: event.target.value })}
          placeholder="Asia/Shanghai"
        />
      </div>
    </div>
  );
}

function TargetField({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  if (form.kind === 'file')
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-file">工作区相对路径</Label>
        <Input
          id="automation-file"
          value={form.path}
          onChange={(event) => onChange({ ...form, path: event.target.value })}
          placeholder="资料/报告.csv"
        />
      </div>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="automation-url">公开网址</Label>
      <Input
        id="automation-url"
        type="url"
        value={form.url}
        onChange={(event) => onChange({ ...form, url: event.target.value })}
        placeholder="https://example.com/feed"
      />
    </div>
  );
}

export default function TriggerFields({ form, onChange }: { form: AutomationDraft; onChange: (next: AutomationDraft) => void }) {
  if (form.kind === 'manual') return <p className="text-sm text-muted-foreground">保存后在自动化页面点击“立即运行”。</p>;
  if (form.kind === 'once') return <OnceField form={form} onChange={onChange} />;
  if (form.kind === 'schedule') return <ScheduleFields form={form} onChange={onChange} />;
  return <TargetField form={form} onChange={onChange} />;
}
