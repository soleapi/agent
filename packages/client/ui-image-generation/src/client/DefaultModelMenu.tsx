/** Header menu that chooses the model `generate_image` uses when a call names none. */
import { useCallback, useEffect, useId, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ImageFamily } from '@deepseek-ai/dsh-image-generation/types'
import type { DefaultModelSnapshot } from './default-model.ts'
import type { NS } from './locales.ts'
import css from './DefaultModelMenu.module.css'

/** Menu shares: the current choice, its actions, and copy. */
export type DefaultModelMenuProps = PropsLocale<typeof NS> & {
  readonly state: DefaultModelSnapshot
  /** Load the model list; repeated calls while it is loading or loaded do nothing. */
  readonly loadModels: () => void
  /** Write a chosen model id. */
  readonly select: (id: string) => void
}

const FAMILIES: readonly ImageFamily[] = ['openai', 'gemini']
const RETRY = 'retry'
const MODEL_PREFIX = 'model:'
const modelKey = (id: string): string => `${MODEL_PREFIX}${id}`

/**
 * Render the default model as a menu button that lists the image models by family. A default the catalog no longer
 * offers stays listed under its own heading; a failed list offers a retry. Nothing renders while the Host does not
 * serve the setting.
 * @param props - the setting, the model list, the actions, and copy.
 * @returns the menu, or null.
 */
export function DefaultModelMenu({ state, loadModels, select, t }: DefaultModelMenuProps) {
  const id = useId()
  const [open, setOpen] = useState(false)
  useEffect(() => { loadModels() }, [loadModels])
  const { current, editable, catalog } = state
  const close = useCallback((): void => { setOpen(false) }, [])
  const choose = useCallback((key: string): void => {
    setOpen(false)
    const modelId = key.startsWith(MODEL_PREFIX) ? key.slice(MODEL_PREFIX.length) : undefined
    if (key === RETRY) loadModels()
    else if (modelId !== undefined && modelId !== current) select(modelId)
  }, [loadModels, select, current])
  if (open && !editable) setOpen(false)
  if (current === undefined) return null
  const items: MenuEntry[] = []
  // Menu keys are prefixed so a model id can never equal the retry or loading row.
  const addModel = (modelId: string, label: string): void => {
    items.push({ id: modelKey(modelId), label })
  }
  let currentName = current
  if (catalog.status === 'ready') {
    for (const family of FAMILIES) {
      const models = catalog.models.filter(model => model.family === family)
      if (models.length === 0) continue
      items.push({ type: 'label', id: `family:${family}`, text: family === 'openai' ? t('familyOpenai') : t('familyGemini') })
      for (const model of models) {
        addModel(model.id, model.name)
        if (model.id === current) currentName = model.name
      }
    }
    if (!catalog.models.some(model => model.id === current)) {
      items.push({ type: 'label', id: 'unavailable', text: t('modelUnavailable') })
      addModel(current, current)
    }
  } else if (catalog.status === 'failed') {
    items.push({ id: RETRY, label: t('modelsRetry') })
  } else {
    items.push({ id: 'loading', label: t('modelsLoading'), disabled: true })
  }
  return (
    <Menu
      portal align="end" autoFocus minWidthFromAnchor
      open={open} onClose={close}
      items={items} selectedId={modelKey(current)}
      onSelect={choose}
      anchor={(
        <button type="button" className={css.select} disabled={!editable}
          aria-haspopup="menu" aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}
          onClick={() => { setOpen(!open) }}>
          <span id={`${id}-label`} className={css.label}>{t('defaultModel')}</span>
          <span id={`${id}-value`} className={css.value} title={current}>{currentName}</span>
          <IconChevronDownOutlineRegular size={12} className={css.chevron} />
        </button>
      )}
    />
  )
}
