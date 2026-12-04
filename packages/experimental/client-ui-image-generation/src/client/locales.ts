/** Locale-owned copy for the image gallery page and the image tool card. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Dictionary namespace for every image generation control. */
export const NS = 'image-generation'

/** English dictionary and key source. */
export const en = {
  panel: 'Gallery',
  title: 'Gallery',
  count: '{count} images',
  newImage: 'Draw an image',
  newPrompt: 'Draw an image: ',
  emptyTitle: 'No images yet',
  emptyBody: 'Ask the agent to draw something in a conversation. Generated images are kept here on this computer.',
  disconnected: 'Reconnecting to the gallery…',
  copyPrompt: 'Copy prompt',
  copied: 'Prompt copied',
  download: 'Download',
  openSession: 'Open conversation',
  remove: 'Delete',
  removeTitle: 'Delete this image?',
  removeBody: 'The image is removed from the gallery on this computer and cannot be restored.',
  cancel: 'Cancel',
  removeFailed: 'The image could not be deleted.',
  preview: 'Image preview',
  close: 'Close',
  generating: 'Generating image…',
  generated: 'Generated {count} images with {model}',
  failed: 'Image generation failed',
} as const

/** One dictionary key. */
export type ImageGenerationKey = keyof typeof en

/** Chinese dictionary. */
export const zh: Record<ImageGenerationKey, string> = {
  panel: '画廊',
  title: '画廊',
  count: '{count} 张图片',
  newImage: '画一张',
  newPrompt: '帮我画一张图：',
  emptyTitle: '还没有图片',
  emptyBody: '在对话里让智能体画图，生成的图片会保存在这台电脑上的画廊里。',
  disconnected: '正在重新连接画廊…',
  copyPrompt: '复制提示词',
  copied: '已复制提示词',
  download: '下载',
  openSession: '打开所在对话',
  remove: '删除',
  removeTitle: '删除这张图片？',
  removeBody: '图片会从这台电脑上的画廊中删除，无法恢复。',
  cancel: '取消',
  removeFailed: '图片删除失败。',
  preview: '图片预览',
  close: '关闭',
  generating: '正在生成图片…',
  generated: '已用 {model} 生成 {count} 张图片',
  failed: '图片生成失败',
}

/** Japanese dictionary. */
export const ja: Record<ImageGenerationKey, string> = {
  panel: 'ギャラリー',
  title: 'ギャラリー',
  count: '{count} 枚の画像',
  newImage: '画像を描く',
  newPrompt: '画像を描いてください：',
  emptyTitle: 'まだ画像がありません',
  emptyBody: '会話でエージェントに画像を描くよう頼んでください。生成された画像はこのコンピューターに保存されます。',
  disconnected: 'ギャラリーに再接続しています…',
  copyPrompt: 'プロンプトをコピー',
  copied: 'プロンプトをコピーしました',
  download: 'ダウンロード',
  openSession: '会話を開く',
  remove: '削除',
  removeTitle: 'この画像を削除しますか？',
  removeBody: 'このコンピューターのギャラリーから画像が削除され、元に戻せません。',
  cancel: 'キャンセル',
  removeFailed: '画像を削除できませんでした。',
  preview: '画像プレビュー',
  close: '閉じる',
  generating: '画像を生成しています…',
  generated: '{model} で {count} 枚の画像を生成しました',
  failed: '画像の生成に失敗しました',
}

/** Spanish dictionary. */
export const es: Record<ImageGenerationKey, string> = {
  panel: 'Galería',
  title: 'Galería',
  count: '{count} imágenes',
  newImage: 'Dibujar una imagen',
  newPrompt: 'Dibuja una imagen: ',
  emptyTitle: 'Aún no hay imágenes',
  emptyBody: 'Pide al agente que dibuje algo en una conversación. Las imágenes generadas se guardan aquí, en este equipo.',
  disconnected: 'Reconectando con la galería…',
  copyPrompt: 'Copiar indicación',
  copied: 'Indicación copiada',
  download: 'Descargar',
  openSession: 'Abrir conversación',
  remove: 'Eliminar',
  removeTitle: '¿Eliminar esta imagen?',
  removeBody: 'La imagen se elimina de la galería de este equipo y no se puede recuperar.',
  cancel: 'Cancelar',
  removeFailed: 'No se pudo eliminar la imagen.',
  preview: 'Vista previa de la imagen',
  close: 'Cerrar',
  generating: 'Generando imagen…',
  generated: '{count} imágenes generadas con {model}',
  failed: 'No se pudo generar la imagen',
}

/** French dictionary. */
export const fr: Record<ImageGenerationKey, string> = {
  panel: 'Galerie',
  title: 'Galerie',
  count: '{count} images',
  newImage: 'Dessiner une image',
  newPrompt: 'Dessine une image : ',
  emptyTitle: 'Aucune image pour l’instant',
  emptyBody: 'Demandez à l’agent de dessiner quelque chose dans une conversation. Les images générées sont conservées ici, sur cet ordinateur.',
  disconnected: 'Reconnexion à la galerie…',
  copyPrompt: 'Copier l’invite',
  copied: 'Invite copiée',
  download: 'Télécharger',
  openSession: 'Ouvrir la conversation',
  remove: 'Supprimer',
  removeTitle: 'Supprimer cette image ?',
  removeBody: 'L’image est supprimée de la galerie de cet ordinateur et ne peut pas être restaurée.',
  cancel: 'Annuler',
  removeFailed: 'Impossible de supprimer l’image.',
  preview: 'Aperçu de l’image',
  close: 'Fermer',
  generating: 'Génération de l’image…',
  generated: '{count} images générées avec {model}',
  failed: 'Échec de la génération de l’image',
}

/** German dictionary. */
export const de: Record<ImageGenerationKey, string> = {
  panel: 'Galerie',
  title: 'Galerie',
  count: '{count} Bilder',
  newImage: 'Bild zeichnen',
  newPrompt: 'Zeichne ein Bild: ',
  emptyTitle: 'Noch keine Bilder',
  emptyBody: 'Bitten Sie den Agenten in einer Unterhaltung, etwas zu zeichnen. Erzeugte Bilder werden hier auf diesem Computer gespeichert.',
  disconnected: 'Verbindung zur Galerie wird wiederhergestellt…',
  copyPrompt: 'Prompt kopieren',
  copied: 'Prompt kopiert',
  download: 'Herunterladen',
  openSession: 'Unterhaltung öffnen',
  remove: 'Löschen',
  removeTitle: 'Dieses Bild löschen?',
  removeBody: 'Das Bild wird aus der Galerie auf diesem Computer entfernt und kann nicht wiederhergestellt werden.',
  cancel: 'Abbrechen',
  removeFailed: 'Das Bild konnte nicht gelöscht werden.',
  preview: 'Bildvorschau',
  close: 'Schließen',
  generating: 'Bild wird erzeugt…',
  generated: '{count} Bilder mit {model} erzeugt',
  failed: 'Bilderzeugung fehlgeschlagen',
}

/** Russian dictionary. */
export const ru: Record<ImageGenerationKey, string> = {
  panel: 'Галерея',
  title: 'Галерея',
  count: 'Изображений: {count}',
  newImage: 'Нарисовать изображение',
  newPrompt: 'Нарисуй изображение: ',
  emptyTitle: 'Изображений пока нет',
  emptyBody: 'Попросите агента нарисовать что-нибудь в разговоре. Созданные изображения хранятся здесь, на этом компьютере.',
  disconnected: 'Повторное подключение к галерее…',
  copyPrompt: 'Копировать запрос',
  copied: 'Запрос скопирован',
  download: 'Скачать',
  openSession: 'Открыть разговор',
  remove: 'Удалить',
  removeTitle: 'Удалить это изображение?',
  removeBody: 'Изображение будет удалено из галереи на этом компьютере без возможности восстановления.',
  cancel: 'Отмена',
  removeFailed: 'Не удалось удалить изображение.',
  preview: 'Просмотр изображения',
  close: 'Закрыть',
  generating: 'Создание изображения…',
  generated: 'Создано изображений: {count} ({model})',
  failed: 'Не удалось создать изображение',
}

/** Portuguese dictionary. */
export const pt: Record<ImageGenerationKey, string> = {
  panel: 'Galeria',
  title: 'Galeria',
  count: '{count} imagens',
  newImage: 'Desenhar uma imagem',
  newPrompt: 'Desenhe uma imagem: ',
  emptyTitle: 'Ainda não há imagens',
  emptyBody: 'Peça ao agente para desenhar algo numa conversa. As imagens geradas ficam guardadas aqui, neste computador.',
  disconnected: 'A restabelecer a ligação à galeria…',
  copyPrompt: 'Copiar pedido',
  copied: 'Pedido copiado',
  download: 'Transferir',
  openSession: 'Abrir conversa',
  remove: 'Eliminar',
  removeTitle: 'Eliminar esta imagem?',
  removeBody: 'A imagem é removida da galeria deste computador e não pode ser recuperada.',
  cancel: 'Cancelar',
  removeFailed: 'Não foi possível eliminar a imagem.',
  preview: 'Pré-visualização da imagem',
  close: 'Fechar',
  generating: 'A gerar imagem…',
  generated: '{count} imagens geradas com {model}',
  failed: 'Falha ao gerar a imagem',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Image gallery page and image tool card copy. */
    'image-generation': ImageGenerationKey
  }
}
