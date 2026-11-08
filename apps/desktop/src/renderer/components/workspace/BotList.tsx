import { useEffect, useState } from 'react'
import type { AccountRecord, BotRecord } from '../../data/types'
import { relativeTime } from '../../lib/format'
import type { WindowControls } from '../window/WindowShell'
import { Avatar } from '../ui/Avatar'
import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { TrafficLights } from '../ui/TrafficLights'

export interface Props {
  readonly bots: readonly BotRecord[]
  readonly selectedId: string | null
  readonly pendingByBot: Readonly<Record<string, number>>
  readonly account: AccountRecord
  readonly planDetail: string
  readonly botsUsed: number
  readonly botLimit: number
  readonly readOnlyBotIds: ReadonlySet<string>
  readonly pluginsCount: number
  readonly online: boolean
  readonly locked: boolean
  readonly lockedReason: string | null
  readonly profileOpen: boolean
  readonly menuBotId: string | null
  readonly now: number
  readonly controls: WindowControls
  readonly onSelect: (botId: string) => void
  readonly onNewBot: () => void
  readonly onOpenPlugins: () => void
  readonly onToggleProfile: () => void
  readonly onOpenMenu: (botId: string) => void
  readonly onEditBot: (bot: BotRecord) => void
  readonly onDeleteBot: (bot: BotRecord) => void
  readonly onManagePlan: () => void
  readonly onManageComputers: () => void
  readonly onSignOut: () => void
}

interface Group {
  readonly id: string
  readonly title: string
  readonly bots: readonly BotRecord[]
}

/**
 * Left rail: window controls, wordmark, search, one primary action, then bots
 * grouped by what they need from you. Plan and account live in the profile
 * menu at the bottom, never in a top bar.
 */
export function BotList(props: Props) {
  const [query, setQuery] = useState('')
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)

  useEffect(() => {
    if (!props.profileOpen) setConfirmingSignOut(false)
  }, [props.profileOpen])

  const normalised = query.trim().toLowerCase()
  const matches = props.bots.filter(
    (bot) =>
      normalised === '' ||
      `${bot.name} ${bot.lastActivity} ${bot.workspaceDir}`.toLowerCase().includes(normalised),
  )
  const needsIds = new Set(
    props.bots.filter((bot) => bot.status === 'needs_you' || (props.pendingByBot[bot.id] ?? 0) > 0).map((bot) => bot.id),
  )
  const groups: Group[] = [
    { id: 'needs', title: 'Needs you', bots: matches.filter((bot) => needsIds.has(bot.id)) },
    {
      id: 'running',
      title: 'Running',
      bots: matches.filter((bot) => !needsIds.has(bot.id) && bot.status === 'running'),
    },
    {
      id: 'idle',
      title: 'Idle',
      bots: matches.filter((bot) => !needsIds.has(bot.id) && bot.status !== 'running'),
    },
  ].filter((group) => group.bots.length > 0)

  return (
    <aside className="pane rail" aria-label="Bots" tabIndex={-1} data-region="bots">
      <div className="rail__head">
        <TrafficLights controls={props.controls} />
        <span className="rail__head-spacer" />
        <span
          className={`conn-dot${props.online ? '' : ' conn-dot--off'}`}
          role="img"
          aria-label={props.online ? 'Local runtime connected' : 'Local runtime offline'}
          title={props.online ? 'Local runtime connected' : 'Local runtime offline'}
        />
      </div>

      <div className="rail__logo">
        <Logo />
      </div>

      <div className="rail__controls">
        <div className="search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search bots"
            aria-label="Search bots"
          />
          {query === '' ? null : (
            <button type="button" className="icon-btn icon-btn--tiny" aria-label="Clear search" onClick={() => setQuery('')}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="btn btn--primary btn--wide btn--sm"
          onClick={props.onNewBot}
          disabled={props.locked}
          title={props.locked ? (props.lockedReason ?? undefined) : 'New bot'}
        >
          <Icon name="plus" size={15} />
          New bot
        </button>
      </div>

      <div className="rail__scroll">
        {groups.length === 0 ? (
          <p className="bots__empty">
            {normalised === '' ? 'No bots yet. Create your first bot.' : 'No bots match your search.'}
          </p>
        ) : null}

        {groups.map((group) => (
          <section key={group.id} className="bots__group" aria-labelledby={`group-${group.id}`}>
            <h2 id={`group-${group.id}`} className="bots__group-title">
              {group.title}
              <span className="bots__group-count">{group.bots.length}</span>
            </h2>
            <ul className="bots__list">
              {group.bots.map((bot) => {
                const pending = props.pendingByBot[bot.id] ?? 0
                const approvalLabel = `${pending} approval${pending === 1 ? '' : 's'} needed`
                const selected = bot.id === props.selectedId
                const readOnly = props.readOnlyBotIds.has(bot.id)
                return (
                  <li key={bot.id} className="bot-row-wrap">
                    <div className={`bot-row${selected ? ' bot-row--active' : ''}`}>
                      <button
                        type="button"
                        className="bot-row__main"
                        onClick={() => props.onSelect(bot.id)}
                        aria-current={selected ? 'page' : undefined}
                        aria-label={`${bot.name}. ${pending > 0 ? `${approvalLabel}. ` : ''}${readOnly ? 'Read-only. ' : ''}${bot.lastActivity}. ${relativeTime(bot.lastActivityAt, props.now)}${bot.unread > 0 ? `, ${bot.unread} unread` : ''}`}
                      >
                        <Avatar
                          name={bot.name}
                          initials={bot.initials}
                          tint={bot.tint}
                          size="sm"
                          live={bot.unread > 0}
                        />
                        <span className="bot-row__text">
                          <span className="bot-row__name">
                            {bot.name}
                            {readOnly ? (
                              <span
                                className="bot-row__lock"
                                title="Read-only on the Free allowance. History stays available."
                              >
                                <Icon name="lock" size={12} />
                              </span>
                            ) : null}
                          </span>
                          <span className="bot-row__line">{bot.lastActivity}</span>
                        </span>
                        <span className="bot-row__meta">
                          <span className="bot-row__time">{relativeTime(bot.lastActivityAt, props.now)}</span>
                          {pending > 0 ? (
                            <span className="bot-row__badge" aria-label={approvalLabel}>
                              {pending}
                            </span>
                          ) : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--tiny bot-row__more"
                        aria-label={`More actions for ${bot.name}`}
                        aria-expanded={props.menuBotId === bot.id}
                        onClick={() => props.onOpenMenu(bot.id)}
                      >
                        <Icon name="more" size={15} />
                      </button>
                    </div>

                    {props.menuBotId === bot.id ? (
                      <div className="row-menu" role="menu" aria-label={`${bot.name} actions`} data-keep-overlay="true">
                        <button type="button" role="menuitem" className="row-menu__item" onClick={() => props.onEditBot(bot)}>
                          <Icon name="pencil" size={14} />
                          Edit bot
                        </button>
                        <button type="button" role="menuitem" className="row-menu__item" onClick={() => props.onDeleteBot(bot)}>
                          <Icon name="trash" size={14} />
                          Delete bot
                        </button>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>

      <div className="rail__foot">
        <button type="button" className="nav-entry" onClick={props.onOpenPlugins}>
          <Icon name="plug" size={16} />
          <span>Plugins</span>
          <span className="nav-entry__count">{props.pluginsCount}</span>
        </button>

        <div className="profile-wrap" data-keep-overlay="true">
          <button
            type="button"
            className="profile"
            onClick={props.onToggleProfile}
            aria-expanded={props.profileOpen}
            aria-label={`Account: ${props.account.email}. ${props.planDetail}`}
          >
            <Avatar name={props.account.name} initials={props.account.initials} tint="sky" size="sm" />
            <span className="profile__text">
              <span className="profile__email">{props.account.email}</span>
              <span className="profile__plan">{props.planDetail}</span>
            </span>
            <Icon name="chevron-down" size={14} />
          </button>

          {props.profileOpen ? (
            <div className="profile-pop" role="dialog" aria-label="Account">
              <div className="profile-pop__head">
                <Avatar name={props.account.name} initials={props.account.initials} />
                <div>
                  <p className="profile-pop__name">{props.account.name}</p>
                  <p className="profile-pop__email">{props.account.email}</p>
                </div>
              </div>
              <p className="profile-pop__line">{props.planDetail}</p>
              <p className="profile-pop__line">
                {props.botsUsed} {props.botsUsed === 1 ? 'bot' : 'bots'} · {props.botLimit} allowed
              </p>
              <p className="profile-pop__line">
                {props.account.computers <= 1
                  ? 'This computer'
                  : `This computer and ${props.account.computers - 1} other`}
              </p>
              <div className="profile-pop__actions">
                <button type="button" className="row-menu__item" onClick={props.onManagePlan}>
                  <Icon name="external" size={14} />
                  Manage plan
                </button>
                <button type="button" className="row-menu__item" onClick={props.onManageComputers}>
                  <Icon name="monitor" size={14} />
                  Manage computers
                </button>
              </div>
              {confirmingSignOut ? (
                <div className="profile-pop__confirm">
                  <p>Signing out keeps local task history on this computer.</p>
                  <div className="profile-pop__confirm-actions">
                    <button type="button" className="btn btn--danger btn--sm" onClick={props.onSignOut}>
                      Sign out
                    </button>
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirmingSignOut(false)}>
                      Stay signed in
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="row-menu__item" onClick={() => setConfirmingSignOut(true)}>
                  <Icon name="lock" size={14} />
                  Sign out
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  )
}
