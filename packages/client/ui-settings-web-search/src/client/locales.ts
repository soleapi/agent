/** Locale bundles for the web search and fetch settings page. */

/** Locale keys the page renders. */
export type WebSearchSettingsLocaleKey =
  | 'title' | 'description'
  | 'searchName' | 'searchProvider' | 'searchDetail'
  | 'fetchName' | 'fetchProvider' | 'fetchDetail'

/** English copy. */
export const en: Record<WebSearchSettingsLocaleKey, string> = {
  title: 'Web search and fetch',
  description: 'Web search runs on SoleAPI, and the computer running SoleAPI Agent fetches web pages itself.',
  searchName: 'Web search',
  searchProvider: 'SoleAPI',
  searchDetail: "Uses the current model's built-in web search, or a search-capable model on your SoleAPI account when the current model can't search. Each search is billed as one model request.",
  fetchName: 'Web fetch',
  fetchProvider: 'This computer',
  fetchDetail: 'The computer running SoleAPI Agent opens web pages itself, without going through any server. Free, and can reach intranet and local addresses. Does not support pages that need JavaScript or sign-in, or PDFs.',
}

/** Simplified Chinese copy. */
export const zh: Record<WebSearchSettingsLocaleKey, string> = {
  title: '网页搜索与获取',
  description: '联网搜索走 SoleAPI，网页由运行 SoleAPI Agent 的电脑直接获取。',
  searchName: '网页搜索',
  searchProvider: 'SoleAPI',
  searchDetail: '使用当前模型自带的联网搜索；当前模型不支持时，改用你 SoleAPI 账户中支持搜索的模型。每次搜索按一次模型请求计费。',
  fetchName: '网页获取',
  fetchProvider: '本机',
  fetchDetail: '由运行 SoleAPI Agent 的电脑直接打开网页，不经过任何服务端。免费，可访问内网和本机；不支持需要 JavaScript 或登录的页面，也不支持 PDF。',
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'Web 検索と取得',
  'description': 'Web 検索は SoleAPI で行い、Web ページは SoleAPI Agent を実行しているコンピューターが直接取得します。',
  'searchName': 'Web 検索',
  'searchProvider': 'SoleAPI',
  'searchDetail': '現在のモデルに組み込まれた Web 検索を使います。現在のモデルが検索できない場合は、SoleAPI アカウントで検索に対応したモデルを使います。検索 1 回ごとにモデルリクエスト 1 回分が課金されます。',
  'fetchName': 'Web 取得',
  'fetchProvider': 'このコンピューター',
  'fetchDetail': 'SoleAPI Agent を実行しているコンピューターが Web ページを直接開き、サーバーを経由しません。無料で、イントラネットやローカルのアドレスにもアクセスできます。JavaScript やログインが必要なページ、PDF には対応しません。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  title: 'Búsqueda y obtención web',
  description: 'La búsqueda web usa SoleAPI y el equipo que ejecuta SoleAPI Agent obtiene las páginas web directamente.',
  searchName: 'Búsqueda web',
  searchProvider: 'SoleAPI',
  searchDetail: 'Usa la búsqueda web integrada del modelo actual o, si este no puede buscar, un modelo con búsqueda de su cuenta de SoleAPI. Cada búsqueda se factura como una solicitud de modelo.',
  fetchName: 'Obtención web',
  fetchProvider: 'Este equipo',
  fetchDetail: 'El equipo que ejecuta SoleAPI Agent abre las páginas web directamente, sin pasar por ningún servidor. Gratis y puede acceder a direcciones de la intranet y locales. No admite páginas que requieran JavaScript o inicio de sesión, ni PDF.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Recherche et récupération web',
  description: "La recherche web passe par SoleAPI et l'ordinateur qui exécute SoleAPI Agent récupère directement les pages web.",
  searchName: 'Recherche web',
  searchProvider: 'SoleAPI',
  searchDetail: "Utilise la recherche web intégrée du modèle actuel ou, s'il ne peut pas chercher, un modèle compatible de votre compte SoleAPI. Chaque recherche est facturée comme une requête de modèle.",
  fetchName: 'Récupération web',
  fetchProvider: 'Cet ordinateur',
  fetchDetail: "L'ordinateur qui exécute SoleAPI Agent ouvre directement les pages web, sans passer par un serveur. Gratuit, et accède aux adresses intranet et locales. Ne prend pas en charge les pages nécessitant JavaScript ou une connexion, ni les PDF.",
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  title: 'Websuche und Webabruf',
  description: 'Die Websuche läuft über SoleAPI, Webseiten ruft der Computer mit SoleAPI Agent direkt ab.',
  searchName: 'Websuche',
  searchProvider: 'SoleAPI',
  searchDetail: 'Nutzt die integrierte Websuche des aktuellen Modells oder, wenn dieses nicht suchen kann, ein suchfähiges Modell Ihres SoleAPI-Kontos. Jede Suche wird als eine Modellanfrage abgerechnet.',
  fetchName: 'Webabruf',
  fetchProvider: 'Dieser Computer',
  fetchDetail: 'Der Computer mit SoleAPI Agent öffnet Webseiten direkt, ohne Umweg über einen Server. Kostenlos und erreicht auch Intranet- und lokale Adressen. Keine Seiten, die JavaScript oder eine Anmeldung erfordern, und keine PDFs.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'Веб-поиск и загрузка страниц',
  description: 'Веб-поиск выполняется через SoleAPI, а веб-страницы компьютер с SoleAPI Agent загружает напрямую.',
  searchName: 'Веб-поиск',
  searchProvider: 'SoleAPI',
  searchDetail: 'Использует встроенный веб-поиск текущей модели, а если она не умеет искать — модель с поиском из вашего аккаунта SoleAPI. Каждый поиск оплачивается как один запрос к модели.',
  fetchName: 'Загрузка веб-страниц',
  fetchProvider: 'Этот компьютер',
  fetchDetail: 'Компьютер с SoleAPI Agent открывает веб-страницы напрямую, без промежуточного сервера. Бесплатно, доступны адреса интрасети и локальные адреса. Не поддерживает страницы, требующие JavaScript или входа, а также PDF.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  title: 'Pesquisa e obtenção na web',
  description: 'A pesquisa na web usa o SoleAPI e o computador que executa o SoleAPI Agent obtém as páginas da web diretamente.',
  searchName: 'Pesquisa na web',
  searchProvider: 'SoleAPI',
  searchDetail: 'Usa a pesquisa na web integrada do modelo atual ou, se ele não puder pesquisar, um modelo com pesquisa da sua conta SoleAPI. Cada pesquisa é cobrada como uma solicitação de modelo.',
  fetchName: 'Obtenção na web',
  fetchProvider: 'Este computador',
  fetchDetail: 'O computador que executa o SoleAPI Agent abre as páginas da web diretamente, sem passar por nenhum servidor. Gratuito e acessa endereços da intranet e locais. Não oferece suporte a páginas que exigem JavaScript ou login, nem a PDFs.',
} satisfies Record<keyof typeof en, string>
