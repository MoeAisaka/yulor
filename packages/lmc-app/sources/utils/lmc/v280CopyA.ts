/**
 * v2.8.0 UX copy (welcome stage, rich previews, concise view, delivery card,
 * pinned mini-apps) in all 11 app languages. `Record<SupportedLanguage, …>`
 * makes a missing locale a type error. No emojis; Latin locales carry no CJK.
 */
import type { SupportedLanguage } from '@/text/_all';

export type WelcomeStarterId = 'explore' | 'plan' | 'review' | 'debug' | 'draft' | 'research';

export interface V280CopyA {
    welcome: {
        title: string;
        subtitle: string;
        noWorkspace: string;
        startersLabel: string;
        created: (relative: string) => string;
        starters: Record<WelcomeStarterId, { title: string; prompt: string }>;
    };
    preview: {
        sheets: string;
        zoom: string;
        zoomFit: string;
        backdropLight: string;
        backdropDark: string;
        backdropNeutral: string;
        canvasLight: string;
        canvasDark: string;
        viewportDesktop: string;
        viewportMobile: string;
        jsonTree: string;
        jsonRaw: string;
        expandAll: string;
        collapseAll: string;
        items: (count: number) => string;
        truncated: string;
        emptyDocument: string;
        mediaUnsupported: string;
    };
    viewMode: {
        label: string;
        description: string;
        engineering: string;
        concise: string;
        conciseSummary: (steps: number) => string;
        showDetails: string;
    };
    delivery: {
        title: string;
        elapsed: (text: string) => string;
        files: string;
        created: string;
        modified: string;
        verified: string;
        soundTitle: string;
        soundDescription: string;
    };
    miniApps: {
        shelfTitle: string;
        save: string;
        saved: string;
        open: string;
        remove: string;
        limit: string;
    };
}

const en: V280CopyA = {
    welcome: {
        title: 'Ready when you are',
        subtitle: 'Pick a starter or type your own request below.',
        noWorkspace: 'No workspace folder',
        startersLabel: 'Suggested starters',
        created: (relative) => `Created ${relative}`,
        starters: {
            explore: { title: 'Map this project', prompt: 'Give me a concise overview of this project: its structure, key modules, and how to run it.' },
            plan: { title: 'Plan a change', prompt: 'Help me plan a change. Ask me what I want to build, then outline the files and steps involved.' },
            review: { title: 'Review recent work', prompt: 'Review the most recent changes in this workspace and list any bugs, risks, or missing tests.' },
            debug: { title: 'Track down a bug', prompt: 'Help me track down a bug. Ask for the symptom first, then reproduce it and find the root cause.' },
            draft: { title: 'Draft a document', prompt: 'Help me draft a clear, well-structured document. Ask me about the audience and goal first.' },
            research: { title: 'Research a topic', prompt: 'Research a topic for me and summarize the key findings with sources. Ask me which topic first.' },
        },
    },
    preview: {
        sheets: 'Sheets', zoom: 'Zoom', zoomFit: 'Fit', backdropLight: 'Light', backdropDark: 'Dark', backdropNeutral: 'Neutral',
        canvasLight: 'Light canvas', canvasDark: 'Dark canvas', viewportDesktop: 'Desktop', viewportMobile: 'Mobile',
        jsonTree: 'Tree', jsonRaw: 'Raw', expandAll: 'Expand all', collapseAll: 'Collapse all',
        items: (count) => (count === 1 ? '1 item' : `${count} items`),
        truncated: 'Showing a sample of this file.', emptyDocument: 'This document has no readable content.',
        mediaUnsupported: 'This media format cannot be played here.',
    },
    viewMode: {
        label: 'Work view',
        description: 'Engineering shows full tool calls; Concise shows clean step summaries until expanded.',
        engineering: 'Engineering', concise: 'Concise',
        conciseSummary: (steps) => (steps === 1 ? 'Worked through 1 step' : `Worked through ${steps} steps`),
        showDetails: 'Show details',
    },
    delivery: {
        title: 'Delivered', elapsed: (text) => `Took ${text}`, files: 'Files', created: 'New', modified: 'Edited', verified: 'Verified',
        soundTitle: 'Completion chime', soundDescription: 'Play a soft two-note chime when a task completes.',
    },
    miniApps: { shelfTitle: 'Mini-apps', save: 'Save mini-app', saved: 'Saved', open: 'Open', remove: 'Remove', limit: 'Up to 12 mini-apps can be saved.' },
};

const zhHans: V280CopyA = {
    welcome: {
        title: '随时可以开始',
        subtitle: '选择一个起步建议，或在下方直接输入需求。',
        noWorkspace: '未指定工作目录',
        startersLabel: '起步建议',
        created: (relative) => `创建于 ${relative}`,
        starters: {
            explore: { title: '梳理项目结构', prompt: '请简要介绍这个项目：目录结构、关键模块以及如何运行。' },
            plan: { title: '规划一次改动', prompt: '帮我规划一次改动。先问我想做什么，再列出涉及的文件和步骤。' },
            review: { title: '审查近期改动', prompt: '请审查这个工作区最近的改动，列出潜在缺陷、风险和缺失的测试。' },
            debug: { title: '定位一个问题', prompt: '帮我定位一个问题。先问我现象，再复现并找到根因。' },
            draft: { title: '起草一份文档', prompt: '帮我起草一份结构清晰的文档。先问我读者和目标。' },
            research: { title: '调研一个主题', prompt: '帮我调研一个主题，并附来源总结关键结论。先问我具体主题。' },
        },
    },
    preview: {
        sheets: '工作表', zoom: '缩放', zoomFit: '适应', backdropLight: '浅色', backdropDark: '深色', backdropNeutral: '中性',
        canvasLight: '浅色画布', canvasDark: '深色画布', viewportDesktop: '桌面', viewportMobile: '手机',
        jsonTree: '树形', jsonRaw: '原文', expandAll: '全部展开', collapseAll: '全部收起',
        items: (count) => `${count} 项`,
        truncated: '仅显示文件的部分内容。', emptyDocument: '该文档没有可读取的内容。',
        mediaUnsupported: '此媒体格式无法在这里播放。',
    },
    viewMode: {
        label: '过程视图',
        description: '工程视图展示完整工具与日志；简洁视图默认折叠为通俗步骤摘要，点按可展开详情。',
        engineering: '工程', concise: '简洁',
        conciseSummary: (steps) => `已完成 ${steps} 个步骤`,
        showDetails: '查看详情',
    },
    delivery: {
        title: '已交付', elapsed: (text) => `用时 ${text}`, files: '文件', created: '新建', modified: '修改', verified: '已验证',
        soundTitle: '完成提示音', soundDescription: '任务完成时播放轻柔的双音提示。',
    },
    miniApps: { shelfTitle: '小应用', save: '保存小应用', saved: '已保存', open: '打开', remove: '移除', limit: '最多可保存 12 个小应用。' },
};

const zhHant: V280CopyA = {
    welcome: {
        title: '隨時可以開始',
        subtitle: '選擇一個起步建議，或在下方直接輸入需求。',
        noWorkspace: '未指定工作目錄',
        startersLabel: '起步建議',
        created: (relative) => `建立於 ${relative}`,
        starters: {
            explore: { title: '梳理專案結構', prompt: '請簡要介紹這個專案：目錄結構、關鍵模組以及如何執行。' },
            plan: { title: '規劃一次改動', prompt: '幫我規劃一次改動。先問我想做什麼，再列出涉及的檔案和步驟。' },
            review: { title: '審查近期改動', prompt: '請審查這個工作區最近的改動，列出潛在缺陷、風險和缺少的測試。' },
            debug: { title: '定位一個問題', prompt: '幫我定位一個問題。先問我現象，再重現並找到根因。' },
            draft: { title: '起草一份文件', prompt: '幫我起草一份結構清晰的文件。先問我讀者和目標。' },
            research: { title: '研究一個主題', prompt: '幫我研究一個主題，並附來源總結關鍵結論。先問我具體主題。' },
        },
    },
    preview: {
        sheets: '工作表', zoom: '縮放', zoomFit: '適應', backdropLight: '淺色', backdropDark: '深色', backdropNeutral: '中性',
        canvasLight: '淺色畫布', canvasDark: '深色畫布', viewportDesktop: '桌面', viewportMobile: '手機',
        jsonTree: '樹狀', jsonRaw: '原文', expandAll: '全部展開', collapseAll: '全部收合',
        items: (count) => `${count} 項`,
        truncated: '僅顯示檔案的部分內容。', emptyDocument: '此文件沒有可讀取的內容。',
        mediaUnsupported: '此媒體格式無法在這裡播放。',
    },
    viewMode: {
        label: '過程檢視',
        description: '工程檢視顯示完整工具與日誌；簡潔檢視預設摺疊為通俗步驟摘要，點按可展開詳情。',
        engineering: '工程', concise: '簡潔',
        conciseSummary: (steps) => `已完成 ${steps} 個步驟`,
        showDetails: '查看詳情',
    },
    delivery: {
        title: '已交付', elapsed: (text) => `用時 ${text}`, files: '檔案', created: '新建', modified: '修改', verified: '已驗證',
        soundTitle: '完成提示音', soundDescription: '任務完成時播放輕柔的雙音提示。',
    },
    miniApps: { shelfTitle: '小應用', save: '儲存小應用', saved: '已儲存', open: '開啟', remove: '移除', limit: '最多可儲存 12 個小應用。' },
};

const ja: V280CopyA = {
    welcome: {
        title: '準備ができています',
        subtitle: '提案を選ぶか、下に依頼を入力してください。',
        noWorkspace: '作業フォルダーなし',
        startersLabel: 'おすすめの始め方',
        created: (relative) => `作成 ${relative}`,
        starters: {
            explore: { title: 'プロジェクトを把握', prompt: 'このプロジェクトの構成、主要モジュール、実行方法を簡潔に説明してください。' },
            plan: { title: '変更を計画', prompt: '変更の計画を手伝ってください。まず作りたいものを聞いてから、関係するファイルと手順をまとめてください。' },
            review: { title: '最近の変更をレビュー', prompt: 'このワークスペースの最近の変更をレビューし、不具合、リスク、不足しているテストを挙げてください。' },
            debug: { title: '不具合を調査', prompt: '不具合の調査を手伝ってください。まず症状を聞き、再現して根本原因を特定してください。' },
            draft: { title: '文書を下書き', prompt: '分かりやすい構成の文書の下書きを手伝ってください。まず読者と目的を聞いてください。' },
            research: { title: 'テーマを調査', prompt: 'テーマを調査し、出典付きで要点をまとめてください。まずテーマを聞いてください。' },
        },
    },
    preview: {
        sheets: 'シート', zoom: 'ズーム', zoomFit: '全体', backdropLight: 'ライト', backdropDark: 'ダーク', backdropNeutral: 'ニュートラル',
        canvasLight: 'ライト背景', canvasDark: 'ダーク背景', viewportDesktop: 'デスクトップ', viewportMobile: 'モバイル',
        jsonTree: 'ツリー', jsonRaw: '原文', expandAll: 'すべて展開', collapseAll: 'すべて折りたたむ',
        items: (count) => `${count} 件`,
        truncated: 'ファイルの一部のみを表示しています。', emptyDocument: 'この文書には読み取れる内容がありません。',
        mediaUnsupported: 'このメディア形式はここでは再生できません。',
    },
    viewMode: {
        label: '作業表示',
        description: 'エンジニアリングは詳細なツール履歴を表示、シンプルは要点のみ表示しタップで展開します。',
        engineering: 'エンジニアリング', concise: 'シンプル',
        conciseSummary: (steps) => `${steps} ステップを実行しました`,
        showDetails: '詳細を表示',
    },
    delivery: {
        title: '完了', elapsed: (text) => `所要時間 ${text}`, files: 'ファイル', created: '新規', modified: '編集', verified: '検証済み',
        soundTitle: '完了チャイム', soundDescription: 'タスク完了時に控えめな通知音を鳴らします。',
    },
    miniApps: { shelfTitle: 'ミニアプリ', save: 'ミニアプリを保存', saved: '保存済み', open: '開く', remove: '削除', limit: '保存できるミニアプリは最大 12 件です。' },
};

const de: V280CopyA = {
    welcome: {
        title: 'Bereit, wenn Sie es sind',
        subtitle: 'Wählen Sie einen Vorschlag oder schreiben Sie unten Ihre Anfrage.',
        noWorkspace: 'Kein Arbeitsordner',
        startersLabel: 'Vorschläge zum Start',
        created: (relative) => `Erstellt ${relative}`,
        starters: {
            explore: { title: 'Projekt erfassen', prompt: 'Gib mir einen knappen Überblick über dieses Projekt: Aufbau, wichtige Module und wie man es startet.' },
            plan: { title: 'Änderung planen', prompt: 'Hilf mir, eine Änderung zu planen. Frag zuerst, was ich bauen will, und skizziere dann Dateien und Schritte.' },
            review: { title: 'Letzte Arbeit prüfen', prompt: 'Prüfe die letzten Änderungen in diesem Arbeitsbereich und nenne Fehler, Risiken oder fehlende Tests.' },
            debug: { title: 'Fehler aufspüren', prompt: 'Hilf mir, einen Fehler aufzuspüren. Frag zuerst nach dem Symptom, reproduziere es und finde die Ursache.' },
            draft: { title: 'Dokument entwerfen', prompt: 'Hilf mir, ein klar gegliedertes Dokument zu entwerfen. Frag zuerst nach Zielgruppe und Ziel.' },
            research: { title: 'Thema recherchieren', prompt: 'Recherchiere ein Thema und fasse die wichtigsten Ergebnisse mit Quellen zusammen. Frag zuerst nach dem Thema.' },
        },
    },
    preview: {
        sheets: 'Tabellen', zoom: 'Zoom', zoomFit: 'Einpassen', backdropLight: 'Hell', backdropDark: 'Dunkel', backdropNeutral: 'Neutral',
        canvasLight: 'Heller Hintergrund', canvasDark: 'Dunkler Hintergrund', viewportDesktop: 'Desktop', viewportMobile: 'Mobil',
        jsonTree: 'Baum', jsonRaw: 'Rohtext', expandAll: 'Alle aufklappen', collapseAll: 'Alle zuklappen',
        items: (count) => (count === 1 ? '1 Eintrag' : `${count} Einträge`),
        truncated: 'Es wird ein Ausschnitt der Datei angezeigt.', emptyDocument: 'Dieses Dokument enthält keinen lesbaren Inhalt.',
        mediaUnsupported: 'Dieses Medienformat kann hier nicht abgespielt werden.',
    },
    viewMode: {
        label: 'Arbeitsansicht',
        description: 'Technisch zeigt alle Werkzeugaufrufe; Kompakt fasst Schritte zusammen und klappt Details bei Bedarf auf.',
        engineering: 'Technisch', concise: 'Kompakt',
        conciseSummary: (steps) => (steps === 1 ? '1 Schritt erledigt' : `${steps} Schritte erledigt`),
        showDetails: 'Details anzeigen',
    },
    delivery: {
        title: 'Erledigt', elapsed: (text) => `Dauer ${text}`, files: 'Dateien', created: 'Neu', modified: 'Bearbeitet', verified: 'Geprüft',
        soundTitle: 'Abschlusston', soundDescription: 'Spielt einen sanften Zweiklang ab, wenn eine Aufgabe abgeschlossen ist.',
    },
    miniApps: { shelfTitle: 'Mini-Apps', save: 'Mini-App speichern', saved: 'Gespeichert', open: 'Öffnen', remove: 'Entfernen', limit: 'Es können bis zu 12 Mini-Apps gespeichert werden.' },
};

const es: V280CopyA = {
    welcome: {
        title: 'Listo cuando quieras',
        subtitle: 'Elige una sugerencia o escribe tu petición abajo.',
        noWorkspace: 'Sin carpeta de trabajo',
        startersLabel: 'Sugerencias para empezar',
        created: (relative) => `Creada ${relative}`,
        starters: {
            explore: { title: 'Conocer el proyecto', prompt: 'Dame un resumen breve de este proyecto: su estructura, los módulos clave y cómo ejecutarlo.' },
            plan: { title: 'Planificar un cambio', prompt: 'Ayúdame a planificar un cambio. Pregúntame primero qué quiero construir y luego resume archivos y pasos.' },
            review: { title: 'Revisar lo reciente', prompt: 'Revisa los cambios recientes de este espacio de trabajo y enumera errores, riesgos o pruebas que falten.' },
            debug: { title: 'Localizar un error', prompt: 'Ayúdame a localizar un error. Pregunta primero por el síntoma, reprodúcelo y encuentra la causa raíz.' },
            draft: { title: 'Redactar un documento', prompt: 'Ayúdame a redactar un documento claro y bien estructurado. Pregúntame primero por el público y el objetivo.' },
            research: { title: 'Investigar un tema', prompt: 'Investiga un tema y resume las conclusiones principales con fuentes. Pregúntame primero el tema.' },
        },
    },
    preview: {
        sheets: 'Hojas', zoom: 'Zoom', zoomFit: 'Ajustar', backdropLight: 'Claro', backdropDark: 'Oscuro', backdropNeutral: 'Neutro',
        canvasLight: 'Fondo claro', canvasDark: 'Fondo oscuro', viewportDesktop: 'Escritorio', viewportMobile: 'Móvil',
        jsonTree: 'Árbol', jsonRaw: 'Texto', expandAll: 'Expandir todo', collapseAll: 'Contraer todo',
        items: (count) => (count === 1 ? '1 elemento' : `${count} elementos`),
        truncated: 'Se muestra una muestra del archivo.', emptyDocument: 'Este documento no tiene contenido legible.',
        mediaUnsupported: 'Este formato multimedia no se puede reproducir aquí.',
    },
    viewMode: {
        label: 'Vista de trabajo',
        description: 'Técnica muestra las herramientas completas; Concisa muestra un resumen breve hasta que lo despliegas.',
        engineering: 'Técnica', concise: 'Concisa',
        conciseSummary: (steps) => (steps === 1 ? '1 paso completado' : `${steps} pasos completados`),
        showDetails: 'Ver detalles',
    },
    delivery: {
        title: 'Entregado', elapsed: (text) => `Duración ${text}`, files: 'Archivos', created: 'Nuevo', modified: 'Editado', verified: 'Verificado',
        soundTitle: 'Sonido al finalizar', soundDescription: 'Reproduce un tono suave de dos notas cuando termina una tarea.',
    },
    miniApps: { shelfTitle: 'Miniapps', save: 'Guardar miniapp', saved: 'Guardada', open: 'Abrir', remove: 'Quitar', limit: 'Se pueden guardar hasta 12 miniapps.' },
};

const fr: V280CopyA = {
    welcome: {
        title: 'Prêt quand vous l’êtes',
        subtitle: 'Choisissez une suggestion ou saisissez votre demande ci-dessous.',
        noWorkspace: 'Aucun dossier de travail',
        startersLabel: 'Suggestions pour démarrer',
        created: (relative) => `Créée ${relative}`,
        starters: {
            explore: { title: 'Découvrir le projet', prompt: 'Donne-moi un aperçu concis de ce projet : sa structure, ses modules clés et comment le lancer.' },
            plan: { title: 'Planifier un changement', prompt: 'Aide-moi à planifier un changement. Demande-moi d’abord ce que je veux construire, puis liste fichiers et étapes.' },
            review: { title: 'Relire le travail récent', prompt: 'Relis les changements récents de cet espace de travail et liste les bugs, risques ou tests manquants.' },
            debug: { title: 'Traquer un bug', prompt: 'Aide-moi à traquer un bug. Demande d’abord le symptôme, reproduis-le puis trouve la cause racine.' },
            draft: { title: 'Rédiger un document', prompt: 'Aide-moi à rédiger un document clair et bien structuré. Demande-moi d’abord le public et l’objectif.' },
            research: { title: 'Explorer un sujet', prompt: 'Fais une recherche sur un sujet et résume les points clés avec sources. Demande-moi d’abord le sujet.' },
        },
    },
    preview: {
        sheets: 'Feuilles', zoom: 'Zoom', zoomFit: 'Ajuster', backdropLight: 'Clair', backdropDark: 'Sombre', backdropNeutral: 'Neutre',
        canvasLight: 'Fond clair', canvasDark: 'Fond sombre', viewportDesktop: 'Bureau', viewportMobile: 'Mobile',
        jsonTree: 'Arbre', jsonRaw: 'Brut', expandAll: 'Tout déplier', collapseAll: 'Tout replier',
        items: (count) => (count <= 1 ? `${count} élément` : `${count} éléments`),
        truncated: 'Un extrait du fichier est affiché.', emptyDocument: 'Ce document ne contient aucun contenu lisible.',
        mediaUnsupported: 'Ce format multimédia ne peut pas être lu ici.',
    },
    viewMode: {
        label: 'Vue du travail',
        description: 'Technique affiche tous les outils ; Concise résume les étapes jusqu’à ouverture.',
        engineering: 'Technique', concise: 'Concise',
        conciseSummary: (steps) => (steps <= 1 ? `${steps} étape effectuée` : `${steps} étapes effectuées`),
        showDetails: 'Voir les détails',
    },
    delivery: {
        title: 'Livré', elapsed: (text) => `Durée ${text}`, files: 'Fichiers', created: 'Nouveau', modified: 'Modifié', verified: 'Vérifié',
        soundTitle: 'Son de fin de tâche', soundDescription: 'Joue un discret carillon à deux notes lorsqu’une tâche se termine.',
    },
    miniApps: { shelfTitle: 'Mini-apps', save: 'Enregistrer la mini-app', saved: 'Enregistrée', open: 'Ouvrir', remove: 'Retirer', limit: 'Jusqu’à 12 mini-apps peuvent être enregistrées.' },
};

const ru: V280CopyA = {
    welcome: {
        title: 'Можно начинать',
        subtitle: 'Выберите вариант ниже или введите свой запрос.',
        noWorkspace: 'Рабочая папка не задана',
        startersLabel: 'С чего начать',
        created: (relative) => `Создано ${relative}`,
        starters: {
            explore: { title: 'Изучить проект', prompt: 'Кратко опиши этот проект: структуру, ключевые модули и как его запустить.' },
            plan: { title: 'Спланировать изменение', prompt: 'Помоги спланировать изменение. Сначала спроси, что я хочу сделать, затем перечисли файлы и шаги.' },
            review: { title: 'Проверить последние правки', prompt: 'Проверь последние изменения в этом рабочем пространстве и перечисли ошибки, риски и недостающие тесты.' },
            debug: { title: 'Найти ошибку', prompt: 'Помоги найти ошибку. Сначала спроси о симптоме, затем воспроизведи её и найди первопричину.' },
            draft: { title: 'Подготовить документ', prompt: 'Помоги подготовить понятный и хорошо структурированный документ. Сначала спроси об аудитории и цели.' },
            research: { title: 'Изучить тему', prompt: 'Исследуй тему и кратко изложи главные выводы с источниками. Сначала спроси, какая тема.' },
        },
    },
    preview: {
        sheets: 'Листы', zoom: 'Масштаб', zoomFit: 'Вписать', backdropLight: 'Светлый', backdropDark: 'Тёмный', backdropNeutral: 'Нейтральный',
        canvasLight: 'Светлый фон', canvasDark: 'Тёмный фон', viewportDesktop: 'Компьютер', viewportMobile: 'Телефон',
        jsonTree: 'Дерево', jsonRaw: 'Текст', expandAll: 'Развернуть всё', collapseAll: 'Свернуть всё',
        items: (count) => `Элементов: ${count}`,
        truncated: 'Показана часть файла.', emptyDocument: 'В документе нет читаемого содержимого.',
        mediaUnsupported: 'Этот формат нельзя воспроизвести здесь.',
    },
    viewMode: {
        label: 'Вид работы',
        description: 'Подробный показывает все вызовы инструментов; Краткий сворачивает их в сводку шагов.',
        engineering: 'Подробный', concise: 'Краткий',
        conciseSummary: (steps) => `Выполнено шагов: ${steps}`,
        showDetails: 'Подробнее',
    },
    delivery: {
        title: 'Готово', elapsed: (text) => `Заняло ${text}`, files: 'Файлы', created: 'Новый', modified: 'Изменён', verified: 'Проверено',
        soundTitle: 'Звук завершения', soundDescription: 'Проигрывает мягкий двойной сигнал по завершении задачи.',
    },
    miniApps: { shelfTitle: 'Мини-приложения', save: 'Сохранить мини-приложение', saved: 'Сохранено', open: 'Открыть', remove: 'Удалить', limit: 'Можно сохранить до 12 мини-приложений.' },
};

export const V280_COPY_A: Record<SupportedLanguage, V280CopyA> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhHans,
    'zh-TW': zhHant,
    'zh-HK': zhHant,
    'zh-MO': zhHant,
    ja,
    es,
    de,
    fr,
    ru,
};

export function getV280CopyA(language: SupportedLanguage): V280CopyA {
    return V280_COPY_A[language] ?? en;
}

/** Compact duration such as `45s`, `3m 12s` or `1h 4m`; language neutral. */
export function formatCompactDuration(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    if (total < 60) return `${total}s`;
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return `${minutes}m ${total % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
