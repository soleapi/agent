/**
 * The General section: feature-owned item contributions grouped into cards by
 * registration order (general-groups.ts), each card under a section heading.
 */
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { groupGeneralItems, type GeneralItem } from './general-groups.ts'
import css from './GeneralSection.module.css'

/** Registered rows supplied by the section owner. */
export interface GeneralSectionInjected {
  hooks: {
    /** `settings.general.item` ledger projected into id and order. */
    items: HostObservable<readonly GeneralItem[]>
  }
}

/** Full component props: section owner share, item render share, copy and the row ledger. */
export type GeneralSectionComponentProps =
  PropsRuntime<'settings.section'> & PropsRenderSlots<'settings.general.item'> & PropsLocale<'settings'>
  & InjectFace<GeneralSectionInjected>

/**
 * Render the General section content column.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the section element tree.
 */
export function GeneralSection({ renderSlot, useItems, t }: GeneralSectionComponentProps) {
  const groups = groupGeneralItems(useItems(items => items))
  return (
    <div className={css.section}>
      {groups.map(group => (
        <section key={group.id} className={css.group} aria-labelledby={`settings-general-${group.id}`}>
          <h3 id={`settings-general-${group.id}`} className={css.heading}>{t(`general.group.${group.id}`)}</h3>
          <div className={css.card}>
            {group.items.map(id => <RowSlot key={id} id={id} renderSlot={renderSlot} />)}
          </div>
        </section>
      ))}
    </div>
  )
}

/**
 * One row of a card, rendered through the item slot filtered to its id.
 * @param props - row id and the section's render function.
 * @returns the row's slot outlet.
 */
function RowSlot({ id, renderSlot }: { id: string; renderSlot: GeneralSectionComponentProps['renderSlot'] }) {
  return <>{renderSlot('settings.general.item', {}, { only: id })}</>
}
