/**
 * Copy for the desktop workspace stage, context anatomy and Markdown review,
 * in all 11 app languages. `Record<SupportedLanguage, …>` makes a missing
 * locale a type error.
 */
import type { SupportedLanguage } from '@/text/_all';

export interface V280CopyB {
    stage: {
        toggle: string;
        tabFiles: string;
        tabDiff: string;
        tabWorkers: string;
        openTab: (name: string) => string;
        closeTab: (name: string) => string;
        quickOpen: string;
        sessionFiles: string;
        noFileTitle: string;
        noFileBody: string;
    };
    workers: {
        emptyTitle: string;
        emptyBody: string;
        working: string;
        attention: string;
        idle: string;
        offline: string;
        archived: string;
        running: (duration: string) => string;
        lastRun: (duration: string) => string;
        split: string;
        open: string;
    };
    anatomy: {
        title: string;
        cached: string;
        conversation: string;
        tools: string;
        other: string;
        headroom: string;
        note: string;
        input: string;
        output: string;
        cacheRead: string;
        cacheWrite: string;
        inventory: string;
        pinnedContexts: (count: number) => string;
        skills: (count: number) => string;
        workflows: (count: number) => string;
        mcpServers: (count: number) => string;
        mcpTools: (count: number) => string;
        remaining: (percent: number, tokens: string) => string;
    };
    review: {
        annotate: string;
        done: string;
        addComment: (lines: string) => string;
        placeholder: string;
        save: string;
        cancel: string;
        edit: string;
        remove: string;
        clear: string;
        outdated: string;
        pending: (count: number) => string;
        send: (count: number) => string;
        sent: string;
        empty: string;
        promptIntro: (filePath: string, count: number) => string;
        promptSection: (heading: string) => string;
        promptComment: string;
        promptOutdated: string;
    };
}

const zhHans: V280CopyB = {
    stage: {
        toggle: '工作台',
        tabFiles: '文件',
        tabDiff: '改动',
        tabWorkers: '执行节点',
        openTab: (name) => `打开${name}`,
        closeTab: (name) => `关闭${name}`,
        quickOpen: '快速打开',
        sessionFiles: '本会话文件',
        noFileTitle: '尚未选择文件',
        noFileBody: '从上方选择本会话涉及的文件，或使用快速打开。',
    },
    workers: {
        emptyTitle: '暂无执行节点',
        emptyBody: '本会话派出的执行节点和分支会话会显示在这里。',
        working: '工作中',
        attention: '等待处理',
        idle: '在线空闲',
        offline: '离线',
        archived: '已归档',
        running: (duration) => `已运行 ${duration}`,
        lastRun: (duration) => `上轮用时 ${duration}`,
        split: '分屏',
        open: '打开',
    },
    anatomy: {
        title: '上下文构成',
        cached: '缓存前缀',
        conversation: '对话文本',
        tools: '工具调用与结果',
        other: '其他输入',
        headroom: '剩余空间',
        note: '缓存前缀为引擎上报值，已包含较早的对话与工具结果。对话与工具只统计本次新增部分，按本机消息记录估算；其他输入为未归类部分（如系统提示与工具定义）。',
        input: '输入',
        output: '输出',
        cacheRead: '缓存读取',
        cacheWrite: '缓存写入',
        inventory: '已启用的上下文来源',
        pinnedContexts: (count) => `固定上下文 ${count}`,
        skills: (count) => `技能 ${count}`,
        workflows: (count) => `工作流 ${count}`,
        mcpServers: (count) => `MCP 服务 ${count}`,
        mcpTools: (count) => `MCP 工具 ${count}`,
        remaining: (percent, tokens) => `剩余 ${percent}% · ${tokens}`,
    },
    review: {
        annotate: '批注评审',
        done: '返回阅读',
        addComment: (lines) => `批注第 ${lines} 行`,
        placeholder: '写下对这一段的意见',
        save: '保存批注',
        cancel: '取消',
        edit: '编辑',
        remove: '删除',
        clear: '清空',
        outdated: '原段落已变更',
        pending: (count) => `${count} 条待发送批注`,
        send: (count) => `发送 ${count} 条批注给 Agent`,
        sent: '批注已放入输入框',
        empty: '文档没有可批注的内容',
        promptIntro: (filePath, count) => `请根据我对文档 \`${filePath}\` 的 ${count} 条段落批注逐条修改或回复：`,
        promptSection: (heading) => `章节「${heading}」`,
        promptComment: '批注',
        promptOutdated: '原段落已变更，请按引文定位',
    },
};

const zhHant: V280CopyB = {
    stage: {
        toggle: '工作台',
        tabFiles: '檔案',
        tabDiff: '變更',
        tabWorkers: '執行節點',
        openTab: (name) => `開啟${name}`,
        closeTab: (name) => `關閉${name}`,
        quickOpen: '快速開啟',
        sessionFiles: '本會話檔案',
        noFileTitle: '尚未選擇檔案',
        noFileBody: '從上方選擇本會話涉及的檔案，或使用快速開啟。',
    },
    workers: {
        emptyTitle: '暫無執行節點',
        emptyBody: '本會話派出的執行節點和分支會話會顯示在這裡。',
        working: '工作中',
        attention: '等待處理',
        idle: '在線閒置',
        offline: '離線',
        archived: '已封存',
        running: (duration) => `已執行 ${duration}`,
        lastRun: (duration) => `上輪耗時 ${duration}`,
        split: '分割檢視',
        open: '開啟',
    },
    anatomy: {
        title: '上下文構成',
        cached: '快取前綴',
        conversation: '對話文字',
        tools: '工具呼叫與結果',
        other: '其他輸入',
        headroom: '剩餘空間',
        note: '快取前綴為引擎回報值，已包含較早的對話與工具結果。對話與工具只統計本次新增部分，依本機訊息紀錄估算；其他輸入為未歸類部分（如系統提示與工具定義）。',
        input: '輸入',
        output: '輸出',
        cacheRead: '快取讀取',
        cacheWrite: '快取寫入',
        inventory: '已啟用的上下文來源',
        pinnedContexts: (count) => `固定上下文 ${count}`,
        skills: (count) => `技能 ${count}`,
        workflows: (count) => `工作流程 ${count}`,
        mcpServers: (count) => `MCP 服務 ${count}`,
        mcpTools: (count) => `MCP 工具 ${count}`,
        remaining: (percent, tokens) => `剩餘 ${percent}% · ${tokens}`,
    },
    review: {
        annotate: '批註審閱',
        done: '返回閱讀',
        addComment: (lines) => `批註第 ${lines} 行`,
        placeholder: '寫下對這一段的意見',
        save: '儲存批註',
        cancel: '取消',
        edit: '編輯',
        remove: '刪除',
        clear: '清空',
        outdated: '原段落已變更',
        pending: (count) => `${count} 則待傳送批註`,
        send: (count) => `傳送 ${count} 則批註給 Agent`,
        sent: '批註已放入輸入框',
        empty: '文件沒有可批註的內容',
        promptIntro: (filePath, count) => `請依據我對文件 \`${filePath}\` 的 ${count} 則段落批註逐條修改或回覆：`,
        promptSection: (heading) => `章節「${heading}」`,
        promptComment: '批註',
        promptOutdated: '原段落已變更，請依引文定位',
    },
};

const en: V280CopyB = {
    stage: {
        toggle: 'Workspace stage',
        tabFiles: 'Files',
        tabDiff: 'Changes',
        tabWorkers: 'Workers',
        openTab: (name) => `Open ${name}`,
        closeTab: (name) => `Close ${name}`,
        quickOpen: 'Quick open',
        sessionFiles: 'Session files',
        noFileTitle: 'No file selected',
        noFileBody: 'Pick a file from this session above, or use quick open.',
    },
    workers: {
        emptyTitle: 'No workers yet',
        emptyBody: 'Workers and branched sessions started from this session appear here.',
        working: 'Working',
        attention: 'Needs you',
        idle: 'Idle',
        offline: 'Offline',
        archived: 'Archived',
        running: (duration) => `Running ${duration}`,
        lastRun: (duration) => `Last turn ${duration}`,
        split: 'Split',
        open: 'Open',
    },
    anatomy: {
        title: 'Context anatomy',
        cached: 'Cached prefix',
        conversation: 'Conversation text',
        tools: 'Tool calls and results',
        other: 'Other input',
        headroom: 'Remaining headroom',
        note: 'Cached prefix is reported by the engine and already holds earlier conversation and tool results. Conversation and tools cover only the newly sent part, estimated from the local transcript. Other input is what cannot be attributed, such as system prompt and tool definitions.',
        input: 'Input',
        output: 'Output',
        cacheRead: 'Cache read',
        cacheWrite: 'Cache write',
        inventory: 'Active context sources',
        pinnedContexts: (count) => `Pinned contexts ${count}`,
        skills: (count) => `Skills ${count}`,
        workflows: (count) => `Workflows ${count}`,
        mcpServers: (count) => `MCP servers ${count}`,
        mcpTools: (count) => `MCP tools ${count}`,
        remaining: (percent, tokens) => `${percent}% left · ${tokens}`,
    },
    review: {
        annotate: 'Annotate',
        done: 'Back to reading',
        addComment: (lines) => `Comment on lines ${lines}`,
        placeholder: 'Write a comment on this block',
        save: 'Save comment',
        cancel: 'Cancel',
        edit: 'Edit',
        remove: 'Delete',
        clear: 'Clear',
        outdated: 'The original block has changed',
        pending: (count) => `Pending comments: ${count}`,
        send: (count) => (count === 1 ? 'Send 1 comment to Agent' : `Send ${count} comments to Agent`),
        sent: 'Comments added to the composer',
        empty: 'Nothing to annotate in this document',
        promptIntro: (filePath, count) => `Please address each of my review comments on \`${filePath}\` (${count} total):`,
        promptSection: (heading) => `section "${heading}"`,
        promptComment: 'Comment',
        promptOutdated: 'block has changed since this comment, locate it by the quote',
    },
};

const ja: V280CopyB = {
    stage: {
        toggle: 'ワークスペース',
        tabFiles: 'ファイル',
        tabDiff: '変更',
        tabWorkers: '実行ノード',
        openTab: (name) => `${name}を開く`,
        closeTab: (name) => `${name}を閉じる`,
        quickOpen: 'クイックオープン',
        sessionFiles: 'このセッションのファイル',
        noFileTitle: 'ファイルが選択されていません',
        noFileBody: '上の一覧からファイルを選ぶか、クイックオープンを使ってください。',
    },
    workers: {
        emptyTitle: '実行ノードはありません',
        emptyBody: 'このセッションから開始した実行ノードと分岐セッションがここに表示されます。',
        working: '実行中',
        attention: '対応待ち',
        idle: '待機中',
        offline: 'オフライン',
        archived: 'アーカイブ済み',
        running: (duration) => `実行時間 ${duration}`,
        lastRun: (duration) => `前回の所要時間 ${duration}`,
        split: '分割表示',
        open: '開く',
    },
    anatomy: {
        title: 'コンテキストの内訳',
        cached: 'キャッシュ済みプレフィックス',
        conversation: '会話テキスト',
        tools: 'ツール呼び出しと結果',
        other: 'その他の入力',
        headroom: '残り容量',
        note: 'キャッシュ済みプレフィックスはエンジンの報告値で、以前の会話とツール結果を含みます。会話とツールは今回新たに送られた分のみで、ローカルの履歴からの推定値です。その他は分類できない入力（システムプロンプトやツール定義など）です。',
        input: '入力',
        output: '出力',
        cacheRead: 'キャッシュ読み取り',
        cacheWrite: 'キャッシュ書き込み',
        inventory: '有効なコンテキストソース',
        pinnedContexts: (count) => `固定コンテキスト ${count}`,
        skills: (count) => `スキル ${count}`,
        workflows: (count) => `ワークフロー ${count}`,
        mcpServers: (count) => `MCP サーバー ${count}`,
        mcpTools: (count) => `MCP ツール ${count}`,
        remaining: (percent, tokens) => `残り ${percent}% · ${tokens}`,
    },
    review: {
        annotate: '注釈を付ける',
        done: '閲覧に戻る',
        addComment: (lines) => `${lines} 行目にコメント`,
        placeholder: 'この段落へのコメントを入力',
        save: 'コメントを保存',
        cancel: 'キャンセル',
        edit: '編集',
        remove: '削除',
        clear: 'すべて消去',
        outdated: '元の段落は変更されています',
        pending: (count) => `未送信コメント ${count} 件`,
        send: (count) => `${count} 件のコメントを Agent に送る`,
        sent: 'コメントを入力欄に追加しました',
        empty: '注釈を付けられる内容がありません',
        promptIntro: (filePath, count) => `ドキュメント \`${filePath}\` への ${count} 件のレビューコメントに、一件ずつ対応してください。`,
        promptSection: (heading) => `セクション「${heading}」`,
        promptComment: 'コメント',
        promptOutdated: '段落が変更されています。引用を手がかりに特定してください',
    },
};

const de: V280CopyB = {
    stage: {
        toggle: 'Arbeitsbereich',
        tabFiles: 'Dateien',
        tabDiff: 'Änderungen',
        tabWorkers: 'Worker',
        openTab: (name) => `${name} öffnen`,
        closeTab: (name) => `${name} schließen`,
        quickOpen: 'Schnell öffnen',
        sessionFiles: 'Dateien dieser Sitzung',
        noFileTitle: 'Keine Datei ausgewählt',
        noFileBody: 'Wähle oben eine Datei dieser Sitzung oder nutze Schnell öffnen.',
    },
    workers: {
        emptyTitle: 'Noch keine Worker',
        emptyBody: 'Worker und abgezweigte Sitzungen aus dieser Sitzung erscheinen hier.',
        working: 'Arbeitet',
        attention: 'Wartet auf dich',
        idle: 'Bereit',
        offline: 'Offline',
        archived: 'Archiviert',
        running: (duration) => `Läuft seit ${duration}`,
        lastRun: (duration) => `Letzter Durchlauf ${duration}`,
        split: 'Teilen',
        open: 'Öffnen',
    },
    anatomy: {
        title: 'Aufbau des Kontexts',
        cached: 'Zwischengespeichertes Präfix',
        conversation: 'Gesprächstext',
        tools: 'Werkzeugaufrufe und Ergebnisse',
        other: 'Sonstige Eingabe',
        headroom: 'Freier Platz',
        note: 'Das Präfix meldet die Engine; es enthält bereits frühere Gespräche und Werkzeugergebnisse. Gespräch und Werkzeuge umfassen nur den neu gesendeten Teil und sind aus dem lokalen Verlauf geschätzt. Sonstige Eingabe lässt sich nicht zuordnen, etwa Systemprompt und Werkzeugdefinitionen.',
        input: 'Eingabe',
        output: 'Ausgabe',
        cacheRead: 'Cache gelesen',
        cacheWrite: 'Cache geschrieben',
        inventory: 'Aktive Kontextquellen',
        pinnedContexts: (count) => `Angeheftete Kontexte ${count}`,
        skills: (count) => `Skills ${count}`,
        workflows: (count) => `Workflows ${count}`,
        mcpServers: (count) => `MCP-Server ${count}`,
        mcpTools: (count) => `MCP-Werkzeuge ${count}`,
        remaining: (percent, tokens) => `${percent}% frei · ${tokens}`,
    },
    review: {
        annotate: 'Kommentieren',
        done: 'Zurück zum Lesen',
        addComment: (lines) => `Zeilen ${lines} kommentieren`,
        placeholder: 'Kommentar zu diesem Abschnitt schreiben',
        save: 'Kommentar speichern',
        cancel: 'Abbrechen',
        edit: 'Bearbeiten',
        remove: 'Löschen',
        clear: 'Alle verwerfen',
        outdated: 'Der ursprüngliche Abschnitt wurde geändert',
        pending: (count) => `Offene Kommentare: ${count}`,
        send: (count) => (count === 1 ? '1 Kommentar an Agent senden' : `${count} Kommentare an Agent senden`),
        sent: 'Kommentare in das Eingabefeld übernommen',
        empty: 'Nichts zu kommentieren in diesem Dokument',
        promptIntro: (filePath, count) => `Bitte bearbeite jeden meiner Kommentare zu \`${filePath}\` (insgesamt ${count}):`,
        promptSection: (heading) => `Abschnitt "${heading}"`,
        promptComment: 'Kommentar',
        promptOutdated: 'Abschnitt wurde seither geändert, bitte anhand des Zitats suchen',
    },
};

const es: V280CopyB = {
    stage: {
        toggle: 'Espacio de trabajo',
        tabFiles: 'Archivos',
        tabDiff: 'Cambios',
        tabWorkers: 'Workers',
        openTab: (name) => `Abrir ${name}`,
        closeTab: (name) => `Cerrar ${name}`,
        quickOpen: 'Apertura rápida',
        sessionFiles: 'Archivos de la sesión',
        noFileTitle: 'Ningún archivo seleccionado',
        noFileBody: 'Elige arriba un archivo de esta sesión o usa la apertura rápida.',
    },
    workers: {
        emptyTitle: 'Aún no hay workers',
        emptyBody: 'Aquí aparecen los workers y las sesiones ramificadas desde esta sesión.',
        working: 'Trabajando',
        attention: 'Te necesita',
        idle: 'Libre',
        offline: 'Sin conexión',
        archived: 'Archivada',
        running: (duration) => `En marcha ${duration}`,
        lastRun: (duration) => `Último turno ${duration}`,
        split: 'Dividir',
        open: 'Abrir',
    },
    anatomy: {
        title: 'Composición del contexto',
        cached: 'Prefijo en caché',
        conversation: 'Texto de conversación',
        tools: 'Llamadas a herramientas y resultados',
        other: 'Otras entradas',
        headroom: 'Espacio restante',
        note: 'El prefijo en caché lo informa el motor e incluye la conversación y los resultados anteriores. Conversación y herramientas cubren solo lo recién enviado y se estiman a partir del historial local. Otras entradas es lo que no se puede atribuir, como el prompt de sistema y las definiciones de herramientas.',
        input: 'Entrada',
        output: 'Salida',
        cacheRead: 'Lectura de caché',
        cacheWrite: 'Escritura en caché',
        inventory: 'Fuentes de contexto activas',
        pinnedContexts: (count) => `Contextos fijados ${count}`,
        skills: (count) => `Skills ${count}`,
        workflows: (count) => `Flujos de trabajo ${count}`,
        mcpServers: (count) => `Servidores MCP ${count}`,
        mcpTools: (count) => `Herramientas MCP ${count}`,
        remaining: (percent, tokens) => `${percent}% libre · ${tokens}`,
    },
    review: {
        annotate: 'Anotar',
        done: 'Volver a leer',
        addComment: (lines) => `Comentar las líneas ${lines}`,
        placeholder: 'Escribe un comentario sobre este bloque',
        save: 'Guardar comentario',
        cancel: 'Cancelar',
        edit: 'Editar',
        remove: 'Eliminar',
        clear: 'Vaciar',
        outdated: 'El bloque original ha cambiado',
        pending: (count) => `Comentarios pendientes: ${count}`,
        send: (count) => (count === 1 ? 'Enviar 1 comentario al Agent' : `Enviar ${count} comentarios al Agent`),
        sent: 'Comentarios añadidos al cuadro de texto',
        empty: 'No hay nada que anotar en este documento',
        promptIntro: (filePath, count) => `Atiende cada uno de mis comentarios de revisión sobre \`${filePath}\` (${count} en total):`,
        promptSection: (heading) => `sección "${heading}"`,
        promptComment: 'Comentario',
        promptOutdated: 'el bloque cambió después del comentario, localízalo por la cita',
    },
};

const fr: V280CopyB = {
    stage: {
        toggle: 'Espace de travail',
        tabFiles: 'Fichiers',
        tabDiff: 'Modifications',
        tabWorkers: 'Workers',
        openTab: (name) => `Ouvrir ${name}`,
        closeTab: (name) => `Fermer ${name}`,
        quickOpen: 'Ouverture rapide',
        sessionFiles: 'Fichiers de la session',
        noFileTitle: 'Aucun fichier sélectionné',
        noFileBody: 'Choisissez ci-dessus un fichier de cette session ou utilisez l’ouverture rapide.',
    },
    workers: {
        emptyTitle: 'Aucun worker pour l’instant',
        emptyBody: 'Les workers et les sessions dérivées de cette session apparaissent ici.',
        working: 'En cours',
        attention: 'Vous attend',
        idle: 'Disponible',
        offline: 'Hors ligne',
        archived: 'Archivée',
        running: (duration) => `En cours depuis ${duration}`,
        lastRun: (duration) => `Dernier tour ${duration}`,
        split: 'Scinder',
        open: 'Ouvrir',
    },
    anatomy: {
        title: 'Composition du contexte',
        cached: 'Préfixe en cache',
        conversation: 'Texte de conversation',
        tools: 'Appels d’outils et résultats',
        other: 'Autres entrées',
        headroom: 'Marge restante',
        note: 'Le préfixe en cache est rapporté par le moteur et contient déjà les échanges et résultats antérieurs. La conversation et les outils ne couvrent que la partie nouvellement envoyée, estimée à partir de l’historique local. Les autres entrées ne peuvent pas être attribuées, par exemple le prompt système et les définitions d’outils.',
        input: 'Entrée',
        output: 'Sortie',
        cacheRead: 'Lecture du cache',
        cacheWrite: 'Écriture du cache',
        inventory: 'Sources de contexte actives',
        pinnedContexts: (count) => `Contextes épinglés ${count}`,
        skills: (count) => `Skills ${count}`,
        workflows: (count) => `Workflows ${count}`,
        mcpServers: (count) => `Serveurs MCP ${count}`,
        mcpTools: (count) => `Outils MCP ${count}`,
        remaining: (percent, tokens) => `${percent}% libre · ${tokens}`,
    },
    review: {
        annotate: 'Annoter',
        done: 'Revenir à la lecture',
        addComment: (lines) => `Commenter les lignes ${lines}`,
        placeholder: 'Rédigez un commentaire sur ce bloc',
        save: 'Enregistrer le commentaire',
        cancel: 'Annuler',
        edit: 'Modifier',
        remove: 'Supprimer',
        clear: 'Tout effacer',
        outdated: 'Le bloc d’origine a changé',
        pending: (count) => `Commentaires en attente : ${count}`,
        send: (count) => (count === 1 ? 'Envoyer 1 commentaire à l’Agent' : `Envoyer ${count} commentaires à l’Agent`),
        sent: 'Commentaires ajoutés à la zone de saisie',
        empty: 'Rien à annoter dans ce document',
        promptIntro: (filePath, count) => `Merci de traiter chacun de mes commentaires de relecture sur \`${filePath}\` (${count} au total) :`,
        promptSection: (heading) => `section "${heading}"`,
        promptComment: 'Commentaire',
        promptOutdated: 'le bloc a changé depuis le commentaire, repérez-le grâce à la citation',
    },
};

const ru: V280CopyB = {
    stage: {
        toggle: 'Рабочая область',
        tabFiles: 'Файлы',
        tabDiff: 'Изменения',
        tabWorkers: 'Исполнители',
        openTab: (name) => `Открыть: ${name}`,
        closeTab: (name) => `Закрыть: ${name}`,
        quickOpen: 'Быстрое открытие',
        sessionFiles: 'Файлы сеанса',
        noFileTitle: 'Файл не выбран',
        noFileBody: 'Выберите выше файл этого сеанса или используйте быстрое открытие.',
    },
    workers: {
        emptyTitle: 'Исполнителей пока нет',
        emptyBody: 'Здесь появятся исполнители и ветки, запущенные из этого сеанса.',
        working: 'Работает',
        attention: 'Ждет вас',
        idle: 'Свободен',
        offline: 'Не в сети',
        archived: 'В архиве',
        running: (duration) => `Работает ${duration}`,
        lastRun: (duration) => `Последний ход ${duration}`,
        split: 'Разделить',
        open: 'Открыть',
    },
    anatomy: {
        title: 'Состав контекста',
        cached: 'Кешированный префикс',
        conversation: 'Текст диалога',
        tools: 'Вызовы инструментов и результаты',
        other: 'Прочий ввод',
        headroom: 'Свободное место',
        note: 'Кешированный префикс сообщает движок, в нем уже есть прежний диалог и результаты инструментов. Диалог и инструменты учитывают только новую часть и оцениваются по локальной истории. Прочий ввод нельзя распределить, например системный промпт и описания инструментов.',
        input: 'Ввод',
        output: 'Вывод',
        cacheRead: 'Чтение кеша',
        cacheWrite: 'Запись в кеш',
        inventory: 'Активные источники контекста',
        pinnedContexts: (count) => `Закрепленные контексты: ${count}`,
        skills: (count) => `Навыки: ${count}`,
        workflows: (count) => `Сценарии: ${count}`,
        mcpServers: (count) => `Серверы MCP: ${count}`,
        mcpTools: (count) => `Инструменты MCP: ${count}`,
        remaining: (percent, tokens) => `Свободно ${percent}% · ${tokens}`,
    },
    review: {
        annotate: 'Комментировать',
        done: 'Вернуться к чтению',
        addComment: (lines) => `Комментарий к строкам ${lines}`,
        placeholder: 'Напишите комментарий к этому фрагменту',
        save: 'Сохранить комментарий',
        cancel: 'Отмена',
        edit: 'Изменить',
        remove: 'Удалить',
        clear: 'Очистить',
        outdated: 'Исходный фрагмент изменился',
        pending: (count) => `Неотправленные комментарии: ${count}`,
        send: (count) => `Отправить агенту комментарии: ${count}`,
        sent: 'Комментарии добавлены в поле ввода',
        empty: 'В этом документе нечего комментировать',
        promptIntro: (filePath, count) => `Обработайте каждый из моих комментариев к \`${filePath}\` (всего ${count}):`,
        promptSection: (heading) => `раздел "${heading}"`,
        promptComment: 'Комментарий',
        promptOutdated: 'фрагмент изменился после комментария, найдите его по цитате',
    },
};

export const V280_COPY_B: Record<SupportedLanguage, V280CopyB> = {
    'en': en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    'ja': ja,
    'fr': fr,
    'de': de,
    'es': es,
    'ru': ru,
};

/** `zh-Hant` is accepted as an alias of `zh-TW`; unknown languages read English. */
export function getV280CopyB(language: string): V280CopyB {
    if (language === 'zh-Hant') return zhHant;
    return (V280_COPY_B as Record<string, V280CopyB>)[language] ?? en;
}
