import { useState } from 'react';
import { mutate, newId, type Params } from './lib-api.ts';
import { t as tr } from './lib-i18n.ts';
import { isSwarmOpen, type SwarmBoardMessage, type SwarmSnapshot } from './lib-swarm.ts';
import { toggleSwarmSubscribers } from './lib-swarm-core.ts';
import { Button, Dialog, ErrorNote, Field, useAction } from './ui-kit.tsx';

type ChannelAction = Params<'swarm.channel'>['action'];
type Channel = NonNullable<SwarmSnapshot['channels']>[number];

interface ChannelsProps {
  data: SwarmSnapshot;
  messages: SwarmBoardMessage[];
  groups: ReadonlyMap<string, readonly string[]>;
  filter: string | null;
  onFilter: (name: string | null) => void;
  onFilterMember: (name: string) => void;
  onChanged: () => void;
}

export function SwarmChannels(props: ChannelsProps) {
  const { data, messages, filter, onFilter, onFilterMember } = props;
  const [editing, setEditing] = useState<ChannelAction | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const channels = data.channels ?? [];
  const byName = new Map(channels.map((channel) => [channel.name, channel]));
  const current = filter ? byName.get(filter) : undefined;
  const counts = new Map<string, number>([['general', 0]]);
  for (const channel of channels) counts.set(channel.name, 0);
  for (const message of messages) {
    if (message.sender_name === null && message.kind === 'directive') continue;
    const name = message.channel ?? 'general';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const editable = !!data.channels && isSwarmOpen(data.swarm);
  const archived = channels.filter((channel) => channel.archived);
  if (!editable && counts.size === 1) return null;
  return (
    <div className="swarm-channels">
      <div
        className="swarm-channel-strip"
        role="group"
        aria-label={tr('按频道筛选', 'Filter by channel')}
      >
        {counts.size > 1 ? (
          <button type="button" aria-pressed={!filter} onClick={() => onFilter(null)}>
            {tr('全部频道', 'All channels')}
          </button>
        ) : null}
        {Array.from(counts, ([name, count]) => {
          const channel = byName.get(name);
          if (channel?.archived && !showArchived && filter !== name) return null;
          return (
            <button
              key={name}
              type="button"
              aria-pressed={filter === name}
              onClick={() => onFilter(filter === name ? null : name)}
              title={
                channel
                  ? tr(
                      `${channel.subscribers.length} 位订阅成员`,
                      `${channel.subscribers.length} subscribers`,
                    )
                  : undefined
              }
            >
              #{name} <small>{channel?.archived ? tr('已归档', 'Archived') : count}</small>
            </button>
          );
        })}
        {archived.length ? (
          <button
            type="button"
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
          >
            {showArchived
              ? tr('收起归档', 'Hide archived')
              : tr(`已归档 (${archived.length})`, `Archived (${archived.length})`)}
          </button>
        ) : null}
        {editable ? (
          <Button small variant="quiet" onClick={() => setEditing('create')}>
            {tr('+ 新频道', '+ Channel')}
          </Button>
        ) : null}
      </div>
      {current ? (
        <div className="swarm-channel-meta">
          {current.name === 'general' ? (
            <span>{tr('全员默认订阅', 'All members subscribe by default')}</span>
          ) : (
            <>
              <details>
                <summary>
                  {tr(
                    `${current.subscribers.length} 位订阅成员`,
                    `${current.subscribers.length} subscribers`,
                  )}
                </summary>
                {current.subscribers.map((name) => (
                  <button
                    type="button"
                    key={name}
                    className="swarm-post-mention"
                    onClick={() => onFilterMember(name)}
                  >
                    {' '}
                    @{name}{' '}
                  </button>
                ))}
              </details>
              {editable && !current.archived ? (
                <>
                  <Button small variant="quiet" onClick={() => setEditing('subscribe')}>
                    {tr('添加订阅', 'Subscribe')}
                  </Button>
                  {current.subscribers.length ? (
                    <Button small variant="quiet" onClick={() => setEditing('unsubscribe')}>
                      {tr('取消订阅', 'Unsubscribe')}
                    </Button>
                  ) : null}
                  <Button small variant="quiet" onClick={() => setEditing('archive')}>
                    {tr('归档', 'Archive')}
                  </Button>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {editing && (current || editing === 'create') ? (
        <ChannelDialog
          {...props}
          action={editing}
          channel={current}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function ChannelDialog({
  data,
  groups,
  action,
  channel,
  onFilter,
  onChanged,
  onClose,
}: ChannelsProps & { action: ChannelAction; channel?: Channel; onClose: () => void }) {
  const request = useAction();
  const [draft, setDraft] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const name = action === 'create' ? draft.trim().replace(/^#/, '') : channel!.name;
  const adding = action === 'subscribe';
  const choices = data.members.filter((member) => {
    if (action === 'unsubscribe') return channel!.subscribers.includes(member.name);
    return (
      member.member_state !== 'killed' && (!adding || !channel!.subscribers.includes(member.name))
    );
  });
  const eligible = new Set(choices.map((member) => member.name));
  const selected = checked.filter((member) => eligible.has(member));
  const toggle = (names: readonly string[]) =>
    setChecked((previous) => toggleSwarmSubscribers(previous, names));
  const label = {
    create: tr('新建频道', 'Create channel'),
    subscribe: tr('添加订阅', 'Subscribe members'),
    unsubscribe: tr('取消订阅', 'Unsubscribe members'),
    archive: tr('归档频道', 'Archive channel'),
  }[action];
  const hint = !name
    ? tr('请输入频道名', 'Enter a channel name')
    : (adding || action === 'unsubscribe') && !selected.length
      ? choices.length
        ? tr('请选择成员', 'Select members')
        : tr('没有可选成员', 'No eligible members')
      : null;
  const submit = async () => {
    if (request.busy || hint) return;
    const result = await request.run(action, () =>
      mutate(
        'swarm.channel',
        {
          swarm_id: data.swarm.id,
          action,
          channel: name,
          ...(selected.length ? { member_names: selected } : {}),
          idempotency_key: newId('swchannel'),
        },
        label,
        { project_id: data.swarm.project_id },
      ),
    );
    onChanged();
    if (result) {
      onFilter(action === 'archive' ? null : name);
      onClose();
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={action === 'create' ? label : `${label} · #${name}`}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {tr('取消', 'Cancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            title={hint ?? label}
            disabled={!!hint}
            busy={!!request.busy}
          >
            {label}
          </Button>
        </>
      }
    >
      <ErrorNote error={request.error} />
      {action === 'archive' ? (
        <p>
          {tr(
            '归档后保留历史消息，频道停止接收新消息。',
            'Archiving preserves history and closes the channel to new posts.',
          )}
        </p>
      ) : (
        <div className="swarm-switch-form">
          {action === 'create' ? (
            <Field label={tr('频道名', 'Channel name')}>
              <input
                className="input"
                placeholder="#design"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </Field>
          ) : null}
          <Field
            group
            label={tr(
              `选择成员 · 已选 ${selected.length}`,
              `Members · ${selected.length} selected`,
            )}
          >
            <div className="swarm-channel-picker">
              {Array.from(groups, ([prefix, names]) => {
                const targets = names.filter((target) => eligible.has(target));
                return targets.length ? (
                  <button
                    key={prefix}
                    type="button"
                    className="swarm-effort-pill"
                    aria-pressed={targets.every((m) => checked.includes(m))}
                    title={targets.map((m) => '@' + m).join(' ')}
                    onClick={() => toggle(targets)}
                  >
                    @{prefix} ({targets.length})
                  </button>
                ) : null;
              })}
            </div>
            <div className="swarm-channel-picker">
              {choices.map(({ name: target }) => (
                <label key={target} className="swarm-switch-check">
                  <input
                    type="checkbox"
                    checked={checked.includes(target)}
                    onChange={() => toggle([target])}
                  />
                  @{target}
                </label>
              ))}
            </div>
          </Field>
          {hint ? <span className="hint">{hint}</span> : null}
        </div>
      )}
    </Dialog>
  );
}
