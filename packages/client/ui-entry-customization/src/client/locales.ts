/** Copy for the entry action rows: navigation actions, and Creator draft prompts per region. */
export const en = {
  install: 'Plugin center',
  create: 'Create your plugin',
  'createPrompt.sidebar': 'Create a DSH plugin with a left sidebar entry.',
  'createPrompt.conversation': 'Create a DSH conversation view plugin.',
  'createPrompt.rightbar': 'Create a DSH plugin with a right sidebar entry.',
} as const

/** Chinese counterpart of the entry-customization dictionary. */
export const zh: Record<keyof typeof en, string> = {
  install: '插件中心',
  create: '创建你的插件',
  'createPrompt.sidebar': '创建一个带左侧栏入口的 DSH 插件。',
  'createPrompt.conversation': '创建一个 DSH 会话视图插件。',
  'createPrompt.rightbar': '创建一个带右侧栏入口的 DSH 插件。',
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'install': 'プラグインセンター',
  'create': 'プラグインを作成',
  'createPrompt.sidebar': '左サイドバーにエントリを持つ DSH プラグインを作成します。',
  'createPrompt.conversation': 'DSH 会話ビュープラグインを作成します。',
  'createPrompt.rightbar': '右サイドバーにエントリを持つ DSH プラグインを作成します。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  install: 'Centro de complementos',
  create: 'Crea tu complemento',
  'createPrompt.sidebar': 'Cree un complemento DSH con una entrada en la barra lateral izquierda.',
  'createPrompt.conversation': 'Cree un complemento de vista de conversación DSH.',
  'createPrompt.rightbar': 'Cree un complemento DSH con una entrada en la barra lateral derecha.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  install: 'Centre de plugins',
  create: 'Créez votre plugin',
  'createPrompt.sidebar': 'Créez un plugin DSH avec une entrée dans la barre latérale gauche.',
  'createPrompt.conversation': "Créez un plugin d'affichage de conversation DSH.",
  'createPrompt.rightbar': 'Créez un plugin DSH avec une entrée dans la barre latérale droite.',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  install: 'Plugin-Center',
  create: 'Erstellen Sie Ihr Plugin',
  'createPrompt.sidebar': 'Erstellen Sie ein DSH-Plugin mit einem Eintrag in der linken Seitenleiste.',
  'createPrompt.conversation': 'Erstellen Sie ein DSH-Plugin für die Konversationsansicht.',
  'createPrompt.rightbar': 'Erstellen Sie ein DSH-Plugin mit einem Eintrag in der rechten Seitenleiste.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  install: 'Центр плагинов',
  create: 'Создать свой плагин',
  'createPrompt.sidebar': 'Создай плагин SoleAPI Agent с пунктом на левой боковой панели.',
  'createPrompt.conversation': 'Создай плагин SoleAPI Agent с представлением диалога.',
  'createPrompt.rightbar': 'Создай плагин SoleAPI Agent с пунктом на правой боковой панели.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  install: 'Central de plug-ins',
  create: 'Crie seu plug-in',
  'createPrompt.sidebar': 'Crie um plug-in DSH com uma entrada na barra lateral esquerda.',
  'createPrompt.conversation': 'Crie um plug-in de visualização de conversa DSH.',
  'createPrompt.rightbar': 'Crie um plug-in DSH com uma entrada na barra lateral direita.',
} satisfies Record<keyof typeof en, string>
