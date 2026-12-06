// Team reports: mail volume, response times and backlog per inbox and per person.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Clock, Inbox, MailWarning, Send, UsersRound } from 'lucide-react';
import { errorText, get, post } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { useToast } from '../../components/ui/overlay';
import { Card, CardHeader, PageHeader, PageSpinner } from '../../components/ui/misc';
import { SegmentedControl } from '../../components/ui/form';
import { cn } from '../../lib/utils';

interface InboxReport {
  mailboxId: number;
  address: string;
  kind: string;
  received: number;
  sent: number;
  conversations: number;
  answered: number;
  medianResponseMs: number | null;
  averageResponseMs: number | null;
  unansweredNow: number;
  unreadNow: number;
}
interface PersonReport {
  userId: number;
  name: string;
  email: string;
  sent: number;
  replies: number;
  medianResponseMs: number | null;
}

// "45 min", "3.5 h", "2 d".
export function duration(ms: number | null): string {
  if (ms === null) return '—';
  const min = ms / 60_000;
  if (min < 1) return '< 1 min';
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 36) return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
  return `${(h / 24).toFixed(h / 24 < 10 ? 1 : 0)} d`;
}

const th = 'px-3 py-2 text-left text-[11.5px] font-medium tracking-wide text-faint uppercase whitespace-nowrap';
const td = 'px-3 py-2.5 text-[13px] tabular-nums whitespace-nowrap';

export function ReportsPage() {
  const [days, setDays] = useState('30');
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const sendNow = async () => {
    setSending(true);
    try {
      const r = await post<{ sent: number }>('/admin/reports/send');
      toast.success(r.sent ? `Sent to ${r.sent} admin${r.sent === 1 ? '' : 's'} (Intercom)` : 'Nobody to send it to.');
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const q = useQuery({ queryKey: ['admin-reports', days], queryFn: () => get<{ inboxes: InboxReport[]; people: PersonReport[] }>(`/admin/reports?days=${days}`), staleTime: 60_000 });
  const total = q.data?.inboxes.reduce(
    (a, b) => ({ received: a.received + b.received, sent: a.sent + b.sent, unanswered: a.unanswered + b.unansweredNow, conversations: a.conversations + b.conversations, answered: a.answered + b.answered }),
    { received: 0, sent: 0, unanswered: 0, conversations: 0, answered: 0 },
  );
  const allTimes = q.data?.inboxes.filter((b) => b.medianResponseMs !== null) ?? [];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        description="How fast mail gets answered, and how much is waiting. A response is the first message sent in a conversation after a new incoming one. Every Monday, the last 7 days arrive as an Intercom message for admins (Admin → Settings)."
        actions={
          <Button size="sm" icon={<Send className="h-4 w-4" />} loading={sending} onClick={sendNow}>
            Send the weekly report now
          </Button>
        }
      />
      <SegmentedControl
        value={days}
        onChange={setDays}
        options={[
          { value: '7', label: 'Last 7 days' },
          { value: '30', label: '30 days' },
          { value: '90', label: '90 days' },
        ]}
      />
      {q.isLoading && <PageSpinner />}
      {q.data && total && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="report-totals">
            {[
              { label: 'Received', value: String(total.received), Icon: Inbox },
              { label: 'Sent', value: String(total.sent), Icon: BarChart3 },
              { label: 'Typical response', value: duration(allTimes.length ? Math.round(allTimes.reduce((a, b) => a + (b.medianResponseMs ?? 0), 0) / allTimes.length) : null), Icon: Clock },
              { label: 'Waiting for an answer', value: String(total.unanswered), Icon: MailWarning, warn: total.unanswered > 0 },
            ].map(({ label, value, Icon, warn }) => (
              <Card key={label} className="p-4">
                <div className="flex items-center gap-2 text-[12.5px] text-muted">
                  <Icon className="h-4 w-4" /> {label}
                </div>
                <div className={cn('mt-1.5 text-2xl font-semibold tabular-nums', warn && 'text-warning')}>{value}</div>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader icon={<Inbox className="h-5 w-5" />} title="Per inbox" description={`${total.answered} of ${total.conversations} new conversations got a response.`} />
            <div className="overflow-x-auto">
              <table className="w-full" data-testid="report-inboxes">
                <thead className="border-b border-border">
                  <tr>
                    <th className={th}>Inbox</th>
                    <th className={th}>Received</th>
                    <th className={th}>Sent</th>
                    <th className={th}>Answered</th>
                    <th className={th}>Median response</th>
                    <th className={th}>Unread now</th>
                    <th className={th}>Waiting &gt; 1 day</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {q.data.inboxes.map((b) => (
                    <tr key={b.mailboxId}>
                      <td className={cn(td, 'font-medium')}>
                        {b.address}
                        {b.kind === 'shared' && <span className="ml-1.5 rounded-[5px] bg-surface-2 px-1.5 py-px text-[10.5px] font-medium text-faint">Shared</span>}
                      </td>
                      <td className={td}>{b.received}</td>
                      <td className={td}>{b.sent}</td>
                      <td className={td}>{b.conversations ? `${b.answered} / ${b.conversations}` : '—'}</td>
                      <td className={td}>{duration(b.medianResponseMs)}</td>
                      <td className={td}>{b.unreadNow}</td>
                      <td className={cn(td, b.unansweredNow > 0 && 'font-semibold text-warning')}>{b.unansweredNow}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card>
            <CardHeader icon={<UsersRound className="h-5 w-5" />} title="Per person" description="Messages each person sent, and the conversations they answered first." />
            <div className="overflow-x-auto">
              <table className="w-full" data-testid="report-people">
                <thead className="border-b border-border">
                  <tr>
                    <th className={th}>Person</th>
                    <th className={th}>Sent</th>
                    <th className={th}>First responses</th>
                    <th className={th}>Median response</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {q.data.people.map((p) => (
                    <tr key={p.userId}>
                      <td className={cn(td, 'font-medium')}>
                        {p.name} <span className="font-normal text-faint">{p.email}</span>
                      </td>
                      <td className={td}>{p.sent}</td>
                      <td className={td}>{p.replies}</td>
                      <td className={td}>{duration(p.medianResponseMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
