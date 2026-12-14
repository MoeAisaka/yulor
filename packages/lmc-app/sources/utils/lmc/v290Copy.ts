/**
 * v2.9.0 compute-cluster copy (device cluster mode, cluster overview, member
 * cluster access, auto-cluster picker, session rebalance indicator) in all 11
 * app languages. `Record<SupportedLanguage, …>` makes a missing locale a type
 * error. No emojis; Latin and Cyrillic locales carry no CJK.
 */
import type { SupportedLanguage } from '@/text/_all';

export type ClusterBreakerCopyReason =
    | 'host_unreachable'
    | 'start_failed'
    | 'concurrency_limit'
    | 'cli_unavailable'
    | 'egress_unreachable'
    | 'region_restricted'
    | 'auth_failed'
    | 'quota_exhausted'
    | 'rate_limited';

export interface V290Copy {
    mode: {
        title: string;
        pinned: string;
        cluster: string;
        pinnedHint: string;
        clusterHint: string;
        badge: string;
        saveFailed: string;
    };
    overview: {
        title: string;
        nodes: (online: number, total: number) => string;
        activeSessions: (count: number) => string;
        busyRequests: (count: number) => string;
        empty: string;
        rebalanceTitle: string;
        rebalanceHint: string;
        adminOnly: string;
        breakersTitle: (count: number) => string;
        breakersNone: string;
        reset: string;
        resetDone: string;
        resetFailed: string;
        settingsFailed: string;
        loadFailed: string;
        retry: string;
        breakerMachine: (machine: string) => string;
        breakerEngine: (machine: string, engine: string) => string;
        breakerPool: (engine: string, pool: string) => string;
        breakerRemaining: (seconds: number) => string;
        reasons: Record<ClusterBreakerCopyReason, string>;
        egressTitle: string;
        egressOk: string;
        egressDegraded: string;
        egressUnreachable: string;
        egressRegionRestricted: string;
        egressUnknown: string;
    };
    access: {
        title: string;
        description: string;
        enabledSummary: string;
        engines: string;
        pinnedHeading: string;
        badge: string;
    };
    picker: {
        title: string;
        shortTitle: string;
        onlineNodes: (online: number) => string;
        noOnlineNodes: string;
        noEngines: string;
        offlineTitle: string;
        offlineHint: string;
    };
    session: {
        node: (name: string) => string;
        rebalanced: string;
        rebalancedFrom: (name: string) => string;
    };
}

const en: V290Copy = {
    mode: {
        title: 'Scheduling mode',
        pinned: 'Pinned',
        cluster: 'Cluster',
        pinnedHint: 'Only members you grant this device to can use it.',
        clusterHint: 'Joins the compute cluster: new and idle cluster sessions are balanced onto it automatically.',
        badge: 'Cluster',
        saveFailed: 'Could not update the scheduling mode.',
    },
    overview: {
        title: 'Compute cluster',
        nodes: (online, total) => `${online} / ${total} nodes online`,
        activeSessions: (count) => (count === 1 ? '1 active session' : `${count} active sessions`),
        busyRequests: (count) => (count === 1 ? '1 request running' : `${count} requests running`),
        empty: 'No device is in the cluster yet. Expand a device and switch it to Cluster.',
        rebalanceTitle: 'Rebalance idle sessions',
        rebalanceHint: 'Move idle cluster sessions when another node has clearly more quota or capacity.',
        adminOnly: 'Only administrators can change cluster settings.',
        breakersTitle: (count) => (count === 1 ? '1 circuit breaker open' : `${count} circuit breakers open`),
        breakersNone: 'No circuit breakers open',
        reset: 'Reset breakers',
        resetDone: 'Circuit breakers reset',
        resetFailed: 'Could not reset the circuit breakers.',
        settingsFailed: 'Could not save the cluster settings.',
        loadFailed: 'Cluster status is unavailable.',
        retry: 'Retry',
        breakerMachine: (machine) => `Node ${machine}`,
        breakerEngine: (machine, engine) => `${engine} on ${machine}`,
        breakerPool: (engine, pool) => `${engine} subscription pool ${pool}`,
        breakerRemaining: (seconds) => `${seconds}s left`,
        reasons: {
            host_unreachable: 'Host unreachable',
            start_failed: 'Failed to start',
            concurrency_limit: 'Concurrency limit reached',
            cli_unavailable: 'CLI unavailable',
            egress_unreachable: 'Network egress unreachable',
            region_restricted: 'Egress region restricted',
            auth_failed: 'Sign-in failed',
            quota_exhausted: 'Quota exhausted',
            rate_limited: 'Rate limited',
        },
        egressTitle: 'Network egress',
        egressOk: 'Connected',
        egressDegraded: 'Degraded',
        egressUnreachable: 'Unreachable',
        egressRegionRestricted: 'Region blocked',
        egressUnknown: 'Checking',
    },
    access: {
        title: 'Dynamic compute cluster access',
        description: 'Let this member run on any cluster node without granting devices one by one.',
        enabledSummary: 'New sessions are balanced across all cluster nodes by quota and concurrency. Below, grant only the pinned devices that need their own access.',
        engines: 'Allowed CLIs',
        pinnedHeading: 'Pinned devices',
        badge: 'Cluster access',
    },
    picker: {
        title: 'Compute Cluster · Auto',
        shortTitle: 'Auto cluster',
        onlineNodes: (online) => (online === 1 ? '1 node online' : `${online} nodes online`),
        noOnlineNodes: 'No node online',
        noEngines: 'No CLI available',
        offlineTitle: 'The compute cluster is unavailable',
        offlineHint: 'No cluster node is online. Try again shortly or pick a specific device.',
    },
    session: {
        node: (name) => `Cluster node: ${name}`,
        rebalanced: 'Recently rebalanced',
        rebalancedFrom: (name) => `Recently moved from ${name}`,
    },
};

const zhHans: V290Copy = {
    mode: {
        title: '调度模式',
        pinned: '固定机器',
        cluster: '动态集群',
        pinnedHint: '仅单独授权过的成员可以使用本机。',
        clusterHint: '加入算力集群：新建和空闲的集群会话会自动均衡调度到本机。',
        badge: '动态集群',
        saveFailed: '更新调度模式失败。',
    },
    overview: {
        title: '动态算力集群',
        nodes: (online, total) => `在线节点 ${online} / ${total}`,
        activeSessions: (count) => `${count} 个活跃会话`,
        busyRequests: (count) => `${count} 个请求执行中`,
        empty: '还没有机器加入集群。展开某台设备并切换为「动态集群」即可。',
        rebalanceTitle: '空闲会话自动再均衡',
        rebalanceHint: '当其他节点的额度或容量明显更充裕时，迁移空闲的集群会话。',
        adminOnly: '仅管理员可以修改集群设置。',
        breakersTitle: (count) => `${count} 个熔断已触发`,
        breakersNone: '当前没有熔断',
        reset: '重置熔断',
        resetDone: '已重置熔断',
        resetFailed: '重置熔断失败。',
        settingsFailed: '保存集群设置失败。',
        loadFailed: '暂时无法读取集群状态。',
        retry: '重试',
        breakerMachine: (machine) => `节点 ${machine}`,
        breakerEngine: (machine, engine) => `${machine} 上的 ${engine}`,
        breakerPool: (engine, pool) => `${engine} 订阅池 ${pool}`,
        breakerRemaining: (seconds) => `剩余 ${seconds} 秒`,
        reasons: {
            host_unreachable: '主机不可达',
            start_failed: '启动失败',
            concurrency_limit: '并发已满',
            cli_unavailable: 'CLI 不可用',
            egress_unreachable: '网络出口不可达',
            region_restricted: '出口地区受限',
            auth_failed: '订阅认证失败',
            quota_exhausted: '额度耗尽',
            rate_limited: '触发限流',
        },
        egressTitle: '节点网络出口',
        egressOk: '出口正常',
        egressDegraded: '出口波动',
        egressUnreachable: '出口不可达',
        egressRegionRestricted: '地区受限',
        egressUnknown: '待探测',
    },
    access: {
        title: '动态算力集群接入',
        description: '无需逐台勾机器，即可让成员使用全部集群节点。',
        enabledSummary: '成员新建会话将自动在所有集群节点间按额度与并发均衡调度，无需逐台勾机器；下方仅需为特殊固定机器单独授权。',
        engines: '可用 CLI',
        pinnedHeading: '固定机器授权',
        badge: '集群接入',
    },
    picker: {
        title: '动态算力集群 · 自动均衡',
        shortTitle: '自动均衡',
        onlineNodes: (online) => `${online} 个节点在线`,
        noOnlineNodes: '暂无在线节点',
        noEngines: '暂无可用 CLI',
        offlineTitle: '算力集群暂不可用',
        offlineHint: '当前没有在线的集群节点，请稍后重试或选择具体机器。',
    },
    session: {
        node: (name) => `集群节点：${name}`,
        rebalanced: '刚刚自动均衡过',
        rebalancedFrom: (name) => `已从 ${name} 迁移`,
    },
};

const zhTW: V290Copy = {
    mode: {
        title: '排程模式',
        pinned: '固定機器',
        cluster: '動態叢集',
        pinnedHint: '僅單獨授權過的成員可以使用本機。',
        clusterHint: '加入運算叢集：新建和閒置的叢集工作階段會自動均衡排程到本機。',
        badge: '動態叢集',
        saveFailed: '更新排程模式失敗。',
    },
    overview: {
        title: '動態運算叢集',
        nodes: (online, total) => `線上節點 ${online} / ${total}`,
        activeSessions: (count) => `${count} 個活躍工作階段`,
        busyRequests: (count) => `${count} 個請求執行中`,
        empty: '尚無機器加入叢集。展開某台裝置並切換為「動態叢集」即可。',
        rebalanceTitle: '閒置工作階段自動再均衡',
        rebalanceHint: '當其他節點的額度或容量明顯更充裕時，遷移閒置的叢集工作階段。',
        adminOnly: '僅管理員可以修改叢集設定。',
        breakersTitle: (count) => `${count} 個熔斷已觸發`,
        breakersNone: '目前沒有熔斷',
        reset: '重設熔斷',
        resetDone: '已重設熔斷',
        resetFailed: '重設熔斷失敗。',
        settingsFailed: '儲存叢集設定失敗。',
        loadFailed: '暫時無法讀取叢集狀態。',
        retry: '重試',
        breakerMachine: (machine) => `節點 ${machine}`,
        breakerEngine: (machine, engine) => `${machine} 上的 ${engine}`,
        breakerPool: (engine, pool) => `${engine} 訂閱池 ${pool}`,
        breakerRemaining: (seconds) => `剩餘 ${seconds} 秒`,
        reasons: {
            host_unreachable: '主機無法連線',
            start_failed: '啟動失敗',
            concurrency_limit: '並行數已滿',
            cli_unavailable: 'CLI 無法使用',
            egress_unreachable: '網路出口無法連線',
            region_restricted: '出口地區受限',
            auth_failed: '訂閱認證失敗',
            quota_exhausted: '額度用盡',
            rate_limited: '觸發限流',
        },
        egressTitle: '節點網路出口',
        egressOk: '出口正常',
        egressDegraded: '出口波動',
        egressUnreachable: '出口無法連線',
        egressRegionRestricted: '地區受限',
        egressUnknown: '待偵測',
    },
    access: {
        title: '動態運算叢集接入',
        description: '無需逐台勾選機器，即可讓成員使用全部叢集節點。',
        enabledSummary: '成員新建工作階段將自動在所有叢集節點間依額度與並行數均衡排程，無需逐台勾選機器；下方僅需為特殊固定機器單獨授權。',
        engines: '可用 CLI',
        pinnedHeading: '固定機器授權',
        badge: '叢集接入',
    },
    picker: {
        title: '動態運算叢集 · 自動均衡',
        shortTitle: '自動均衡',
        onlineNodes: (online) => `${online} 個節點在線`,
        noOnlineNodes: '暫無線上節點',
        noEngines: '暫無可用 CLI',
        offlineTitle: '運算叢集暫時無法使用',
        offlineHint: '目前沒有線上的叢集節點，請稍後重試或選擇具體機器。',
    },
    session: {
        node: (name) => `叢集節點：${name}`,
        rebalanced: '剛剛自動均衡過',
        rebalancedFrom: (name) => `已從 ${name} 遷移`,
    },
};

const zhHK: V290Copy = {
    ...zhTW,
    mode: { ...zhTW.mode, clusterHint: '加入運算叢集：新建及閒置的叢集對話會自動均衡分配到本機。' },
    overview: {
        ...zhTW.overview,
        activeSessions: (count) => `${count} 個活躍對話`,
        rebalanceTitle: '閒置對話自動再均衡',
        rebalanceHint: '當其他節點的額度或容量明顯更充裕時，遷移閒置的叢集對話。',
    },
    access: {
        ...zhTW.access,
        enabledSummary: '成員新建對話會自動在所有叢集節點之間按額度及並行數均衡分配，毋須逐部勾選機器；下方只需為特殊固定機器另行授權。',
    },
};

const zhMO: V290Copy = {
    ...zhHK,
    picker: { ...zhHK.picker, offlineHint: '目前沒有在線的叢集節點，請稍後再試或揀選指定機器。' },
};

const zhSG: V290Copy = {
    ...zhHans,
    overview: { ...zhHans.overview, empty: '还没有机器加入集群。展开某台设备并切换至「动态集群」即可。' },
};

const ja: V290Copy = {
    mode: {
        title: 'スケジュールモード',
        pinned: '固定マシン',
        cluster: 'クラスター',
        pinnedHint: '個別に許可したメンバーだけがこのデバイスを使えます。',
        clusterHint: '計算クラスターに参加します。新規およびアイドル状態のクラスターセッションが自動的に分散されます。',
        badge: 'クラスター',
        saveFailed: 'スケジュールモードを更新できませんでした。',
    },
    overview: {
        title: '計算クラスター',
        nodes: (online, total) => `オンラインノード ${online} / ${total}`,
        activeSessions: (count) => `稼働中セッション ${count} 件`,
        busyRequests: (count) => `実行中リクエスト ${count} 件`,
        empty: 'クラスターに参加しているデバイスはありません。デバイスを開いて「クラスター」に切り替えてください。',
        rebalanceTitle: 'アイドルセッションの再分散',
        rebalanceHint: '他のノードの残量や空き容量が明らかに多い場合、アイドル状態のクラスターセッションを移動します。',
        adminOnly: 'クラスター設定を変更できるのは管理者のみです。',
        breakersTitle: (count) => `遮断中のブレーカー ${count} 件`,
        breakersNone: '遮断中のブレーカーはありません',
        reset: 'ブレーカーをリセット',
        resetDone: 'ブレーカーをリセットしました',
        resetFailed: 'ブレーカーをリセットできませんでした。',
        settingsFailed: 'クラスター設定を保存できませんでした。',
        loadFailed: 'クラスターの状態を取得できません。',
        retry: '再試行',
        breakerMachine: (machine) => `ノード ${machine}`,
        breakerEngine: (machine, engine) => `${machine} の ${engine}`,
        breakerPool: (engine, pool) => `${engine} サブスクリプションプール ${pool}`,
        breakerRemaining: (seconds) => `残り ${seconds} 秒`,
        reasons: {
            host_unreachable: 'ホストに接続できません',
            start_failed: '起動に失敗しました',
            concurrency_limit: '同時実行の上限',
            cli_unavailable: 'CLI を利用できません',
            egress_unreachable: '出口ネットワークに接続できません',
            region_restricted: '出口地域が制限されています',
            auth_failed: '認証に失敗しました',
            quota_exhausted: '利用枠を使い切りました',
            rate_limited: 'レート制限中',
        },
        egressTitle: 'ノード出口接続',
        egressOk: '接続正常',
        egressDegraded: '不安定',
        egressUnreachable: '接続不可',
        egressRegionRestricted: '地域制限',
        egressUnknown: '確認中',
    },
    access: {
        title: '計算クラスターの利用',
        description: 'デバイスを一台ずつ許可しなくても、すべてのクラスターノードを利用できます。',
        enabledSummary: '新規セッションは残量と同時実行数に応じて全クラスターノードへ自動分散されます。下の一覧は個別に固定するデバイスのみ許可してください。',
        engines: '利用できる CLI',
        pinnedHeading: '固定デバイスの許可',
        badge: 'クラスター利用',
    },
    picker: {
        title: '計算クラスター · 自動分散',
        shortTitle: '自動分散',
        onlineNodes: (online) => `オンラインノード ${online} 台`,
        noOnlineNodes: 'オンラインのノードがありません',
        noEngines: '利用できる CLI がありません',
        offlineTitle: '計算クラスターを利用できません',
        offlineHint: 'オンラインのクラスターノードがありません。しばらくして再試行するか、デバイスを指定してください。',
    },
    session: {
        node: (name) => `クラスターノード：${name}`,
        rebalanced: '直近に再分散されました',
        rebalancedFrom: (name) => `${name} から移動しました`,
    },
};

const de: V290Copy = {
    mode: {
        title: 'Planungsmodus',
        pinned: 'Fest',
        cluster: 'Cluster',
        pinnedHint: 'Nur Mitglieder mit ausdrücklicher Freigabe können dieses Gerät nutzen.',
        clusterHint: 'Gehört zum Rechen-Cluster: Neue und inaktive Cluster-Sitzungen werden automatisch hierher verteilt.',
        badge: 'Cluster',
        saveFailed: 'Der Planungsmodus konnte nicht geändert werden.',
    },
    overview: {
        title: 'Rechen-Cluster',
        nodes: (online, total) => `${online} / ${total} Knoten online`,
        activeSessions: (count) => (count === 1 ? '1 aktive Sitzung' : `${count} aktive Sitzungen`),
        busyRequests: (count) => (count === 1 ? '1 laufende Anfrage' : `${count} laufende Anfragen`),
        empty: 'Noch kein Gerät im Cluster. Gerät aufklappen und auf Cluster umstellen.',
        rebalanceTitle: 'Inaktive Sitzungen umverteilen',
        rebalanceHint: 'Inaktive Cluster-Sitzungen verschieben, wenn ein anderer Knoten deutlich mehr Kontingent oder Kapazität hat.',
        adminOnly: 'Nur Administratoren können Cluster-Einstellungen ändern.',
        breakersTitle: (count) => (count === 1 ? '1 Schutzschalter ausgelöst' : `${count} Schutzschalter ausgelöst`),
        breakersNone: 'Kein Schutzschalter ausgelöst',
        reset: 'Schutzschalter zurücksetzen',
        resetDone: 'Schutzschalter zurückgesetzt',
        resetFailed: 'Die Schutzschalter konnten nicht zurückgesetzt werden.',
        settingsFailed: 'Die Cluster-Einstellungen konnten nicht gespeichert werden.',
        loadFailed: 'Cluster-Status nicht verfügbar.',
        retry: 'Erneut versuchen',
        breakerMachine: (machine) => `Knoten ${machine}`,
        breakerEngine: (machine, engine) => `${engine} auf ${machine}`,
        breakerPool: (engine, pool) => `${engine}-Abonnementpool ${pool}`,
        breakerRemaining: (seconds) => `noch ${seconds} s`,
        reasons: {
            host_unreachable: 'Host nicht erreichbar',
            start_failed: 'Start fehlgeschlagen',
            concurrency_limit: 'Parallelitätsgrenze erreicht',
            cli_unavailable: 'CLI nicht verfügbar',
            egress_unreachable: 'Netzwerk-Egress nicht erreichbar',
            region_restricted: 'Egress-Region gesperrt',
            auth_failed: 'Anmeldung fehlgeschlagen',
            quota_exhausted: 'Kontingent aufgebraucht',
            rate_limited: 'Ratenbegrenzt',
        },
        egressTitle: 'Netzwerk-Egress',
        egressOk: 'Verbunden',
        egressDegraded: 'Instabil',
        egressUnreachable: 'Nicht erreichbar',
        egressRegionRestricted: 'Region gesperrt',
        egressUnknown: 'Prüfung läuft',
    },
    access: {
        title: 'Zugriff auf den Rechen-Cluster',
        description: 'Dieses Mitglied kann alle Cluster-Knoten nutzen, ohne einzelne Geräte freizugeben.',
        enabledSummary: 'Neue Sitzungen werden nach Kontingent und Parallelität auf alle Cluster-Knoten verteilt. Unten nur feste Geräte mit eigener Freigabe auswählen.',
        engines: 'Erlaubte CLIs',
        pinnedHeading: 'Feste Geräte',
        badge: 'Cluster-Zugriff',
    },
    picker: {
        title: 'Rechen-Cluster · Automatisch',
        shortTitle: 'Auto-Cluster',
        onlineNodes: (online) => (online === 1 ? '1 Knoten online' : `${online} Knoten online`),
        noOnlineNodes: 'Kein Knoten online',
        noEngines: 'Keine CLI verfügbar',
        offlineTitle: 'Der Rechen-Cluster ist nicht verfügbar',
        offlineHint: 'Kein Cluster-Knoten ist online. Bitte später erneut versuchen oder ein bestimmtes Gerät wählen.',
    },
    session: {
        node: (name) => `Cluster-Knoten: ${name}`,
        rebalanced: 'Kürzlich umverteilt',
        rebalancedFrom: (name) => `Kürzlich von ${name} verschoben`,
    },
};

const es: V290Copy = {
    mode: {
        title: 'Modo de planificación',
        pinned: 'Fijo',
        cluster: 'Clúster',
        pinnedHint: 'Solo los miembros con permiso explícito pueden usar este equipo.',
        clusterHint: 'Forma parte del clúster de cómputo: las sesiones nuevas e inactivas se reparten aquí automáticamente.',
        badge: 'Clúster',
        saveFailed: 'No se pudo cambiar el modo de planificación.',
    },
    overview: {
        title: 'Clúster de cómputo',
        nodes: (online, total) => `${online} / ${total} nodos en línea`,
        activeSessions: (count) => (count === 1 ? '1 sesión activa' : `${count} sesiones activas`),
        busyRequests: (count) => (count === 1 ? '1 solicitud en curso' : `${count} solicitudes en curso`),
        empty: 'Ningún equipo está en el clúster. Despliega un equipo y cámbialo a Clúster.',
        rebalanceTitle: 'Reequilibrar sesiones inactivas',
        rebalanceHint: 'Mueve las sesiones inactivas del clúster cuando otro nodo tenga claramente más cuota o capacidad.',
        adminOnly: 'Solo los administradores pueden cambiar los ajustes del clúster.',
        breakersTitle: (count) => (count === 1 ? '1 cortacircuitos abierto' : `${count} cortacircuitos abiertos`),
        breakersNone: 'Ningún cortacircuitos abierto',
        reset: 'Restablecer cortacircuitos',
        resetDone: 'Cortacircuitos restablecidos',
        resetFailed: 'No se pudieron restablecer los cortacircuitos.',
        settingsFailed: 'No se pudieron guardar los ajustes del clúster.',
        loadFailed: 'El estado del clúster no está disponible.',
        retry: 'Reintentar',
        breakerMachine: (machine) => `Nodo ${machine}`,
        breakerEngine: (machine, engine) => `${engine} en ${machine}`,
        breakerPool: (engine, pool) => `Grupo de suscripción ${pool} de ${engine}`,
        breakerRemaining: (seconds) => `quedan ${seconds} s`,
        reasons: {
            host_unreachable: 'Equipo inaccesible',
            start_failed: 'Error al iniciar',
            concurrency_limit: 'Límite de concurrencia alcanzado',
            cli_unavailable: 'CLI no disponible',
            egress_unreachable: 'Salida de red inaccesible',
            region_restricted: 'Región de salida restringida',
            auth_failed: 'Error de autenticación',
            quota_exhausted: 'Cuota agotada',
            rate_limited: 'Limitado por frecuencia',
        },
        egressTitle: 'Salida de red',
        egressOk: 'Conectado',
        egressDegraded: 'Inestable',
        egressUnreachable: 'Inaccesible',
        egressRegionRestricted: 'Región bloqueada',
        egressUnknown: 'Comprobando',
    },
    access: {
        title: 'Acceso al clúster de cómputo',
        description: 'Permite a este miembro usar todos los nodos del clúster sin autorizar equipos uno a uno.',
        enabledSummary: 'Las sesiones nuevas se reparten entre todos los nodos según la cuota y la concurrencia. Abajo, autoriza solo los equipos fijos que lo necesiten.',
        engines: 'CLI permitidas',
        pinnedHeading: 'Equipos fijos',
        badge: 'Acceso al clúster',
    },
    picker: {
        title: 'Clúster de cómputo · Automático',
        shortTitle: 'Clúster auto',
        onlineNodes: (online) => (online === 1 ? '1 nodo en línea' : `${online} nodos en línea`),
        noOnlineNodes: 'Ningún nodo en línea',
        noEngines: 'Ninguna CLI disponible',
        offlineTitle: 'El clúster de cómputo no está disponible',
        offlineHint: 'No hay nodos en línea. Inténtalo más tarde o elige un equipo concreto.',
    },
    session: {
        node: (name) => `Nodo del clúster: ${name}`,
        rebalanced: 'Reequilibrada recientemente',
        rebalancedFrom: (name) => `Movida recientemente desde ${name}`,
    },
};

const fr: V290Copy = {
    mode: {
        title: 'Mode de planification',
        pinned: 'Fixe',
        cluster: 'Grappe',
        pinnedHint: 'Seuls les membres autorisés explicitement peuvent utiliser cet appareil.',
        clusterHint: 'Rejoint la grappe de calcul : les sessions nouvelles et inactives y sont réparties automatiquement.',
        badge: 'Grappe',
        saveFailed: 'Impossible de modifier le mode de planification.',
    },
    overview: {
        title: 'Grappe de calcul',
        nodes: (online, total) => `${online} / ${total} nœuds en ligne`,
        activeSessions: (count) => (count === 1 ? '1 session active' : `${count} sessions actives`),
        busyRequests: (count) => (count === 1 ? '1 requête en cours' : `${count} requêtes en cours`),
        empty: 'Aucun appareil dans la grappe. Dépliez un appareil et passez-le en mode Grappe.',
        rebalanceTitle: 'Rééquilibrer les sessions inactives',
        rebalanceHint: 'Déplacer les sessions inactives quand un autre nœud dispose nettement de plus de quota ou de capacité.',
        adminOnly: 'Seuls les administrateurs peuvent modifier les réglages de la grappe.',
        breakersTitle: (count) => (count === 1 ? '1 disjoncteur ouvert' : `${count} disjoncteurs ouverts`),
        breakersNone: 'Aucun disjoncteur ouvert',
        reset: 'Réarmer les disjoncteurs',
        resetDone: 'Disjoncteurs réarmés',
        resetFailed: 'Impossible de réarmer les disjoncteurs.',
        settingsFailed: 'Impossible d’enregistrer les réglages de la grappe.',
        loadFailed: 'État de la grappe indisponible.',
        retry: 'Réessayer',
        breakerMachine: (machine) => `Nœud ${machine}`,
        breakerEngine: (machine, engine) => `${engine} sur ${machine}`,
        breakerPool: (engine, pool) => `Pool d’abonnement ${pool} de ${engine}`,
        breakerRemaining: (seconds) => `encore ${seconds} s`,
        reasons: {
            host_unreachable: 'Hôte injoignable',
            start_failed: 'Échec du démarrage',
            concurrency_limit: 'Limite de parallélisme atteinte',
            cli_unavailable: 'CLI indisponible',
            egress_unreachable: 'Sortie réseau injoignable',
            region_restricted: 'Région de sortie restreinte',
            auth_failed: 'Échec d’authentification',
            quota_exhausted: 'Quota épuisé',
            rate_limited: 'Débit limité',
        },
        egressTitle: 'Sortie réseau',
        egressOk: 'Connecté',
        egressDegraded: 'Instable',
        egressUnreachable: 'Injoignable',
        egressRegionRestricted: 'Région bloquée',
        egressUnknown: 'Vérification',
    },
    access: {
        title: 'Accès à la grappe de calcul',
        description: 'Ce membre peut utiliser tous les nœuds sans autoriser les appareils un par un.',
        enabledSummary: 'Les nouvelles sessions sont réparties sur tous les nœuds selon le quota et le parallélisme. Ci-dessous, autorisez seulement les appareils fixes qui l’exigent.',
        engines: 'CLI autorisées',
        pinnedHeading: 'Appareils fixes',
        badge: 'Accès grappe',
    },
    picker: {
        title: 'Grappe de calcul · Automatique',
        shortTitle: 'Grappe auto',
        onlineNodes: (online) => (online === 1 ? '1 nœud en ligne' : `${online} nœuds en ligne`),
        noOnlineNodes: 'Aucun nœud en ligne',
        noEngines: 'Aucune CLI disponible',
        offlineTitle: 'La grappe de calcul est indisponible',
        offlineHint: 'Aucun nœud n’est en ligne. Réessayez bientôt ou choisissez un appareil précis.',
    },
    session: {
        node: (name) => `Nœud de grappe : ${name}`,
        rebalanced: 'Rééquilibrée récemment',
        rebalancedFrom: (name) => `Déplacée récemment depuis ${name}`,
    },
};

const ru: V290Copy = {
    mode: {
        title: 'Режим планирования',
        pinned: 'Закреплён',
        cluster: 'Кластер',
        pinnedHint: 'Устройство доступно только участникам с отдельным разрешением.',
        clusterHint: 'Входит в вычислительный кластер: новые и простаивающие сессии распределяются сюда автоматически.',
        badge: 'Кластер',
        saveFailed: 'Не удалось изменить режим планирования.',
    },
    overview: {
        title: 'Вычислительный кластер',
        nodes: (online, total) => `Узлы в сети: ${online} / ${total}`,
        activeSessions: (count) => `Активных сессий: ${count}`,
        busyRequests: (count) => `Выполняется запросов: ${count}`,
        empty: 'В кластере пока нет устройств. Раскройте устройство и переключите его в режим «Кластер».',
        rebalanceTitle: 'Перебалансировка простаивающих сессий',
        rebalanceHint: 'Переносить простаивающие сессии, когда у другого узла заметно больше квоты или ресурсов.',
        adminOnly: 'Изменять настройки кластера могут только администраторы.',
        breakersTitle: (count) => `Сработавших предохранителей: ${count}`,
        breakersNone: 'Предохранители не срабатывали',
        reset: 'Сбросить предохранители',
        resetDone: 'Предохранители сброшены',
        resetFailed: 'Не удалось сбросить предохранители.',
        settingsFailed: 'Не удалось сохранить настройки кластера.',
        loadFailed: 'Состояние кластера недоступно.',
        retry: 'Повторить',
        breakerMachine: (machine) => `Узел ${machine}`,
        breakerEngine: (machine, engine) => `${engine} на узле ${machine}`,
        breakerPool: (engine, pool) => `Пул подписки ${engine}: ${pool}`,
        breakerRemaining: (seconds) => `осталось ${seconds} с`,
        reasons: {
            host_unreachable: 'Хост недоступен',
            start_failed: 'Не удалось запустить',
            concurrency_limit: 'Достигнут предел параллельности',
            cli_unavailable: 'CLI недоступен',
            egress_unreachable: 'Сетевой выход недоступен',
            region_restricted: 'Регион выхода ограничен',
            auth_failed: 'Ошибка авторизации',
            quota_exhausted: 'Квота исчерпана',
            rate_limited: 'Ограничение частоты',
        },
        egressTitle: 'Сетевой выход',
        egressOk: 'Доступен',
        egressDegraded: 'Нестабилен',
        egressUnreachable: 'Недоступен',
        egressRegionRestricted: 'Регион ограничен',
        egressUnknown: 'Проверка',
    },
    access: {
        title: 'Доступ к вычислительному кластеру',
        description: 'Участник может работать на всех узлах кластера без выдачи устройств по одному.',
        enabledSummary: 'Новые сессии распределяются по всем узлам с учётом квоты и параллельности. Ниже разрешайте только закреплённые устройства.',
        engines: 'Разрешённые CLI',
        pinnedHeading: 'Закреплённые устройства',
        badge: 'Доступ к кластеру',
    },
    picker: {
        title: 'Кластер · Авто',
        shortTitle: 'Авто-кластер',
        onlineNodes: (online) => `Узлов в сети: ${online}`,
        noOnlineNodes: 'Нет узлов в сети',
        noEngines: 'Нет доступных CLI',
        offlineTitle: 'Вычислительный кластер недоступен',
        offlineHint: 'Ни один узел не в сети. Повторите позже или выберите конкретное устройство.',
    },
    session: {
        node: (name) => `Узел кластера: ${name}`,
        rebalanced: 'Недавно перебалансирована',
        rebalancedFrom: (name) => `Недавно перенесена с узла ${name}`,
    },
};

export const V290_COPY: Record<SupportedLanguage, V290Copy> = {
    en,
    'zh-Hans': zhHans,
    'zh-SG': zhSG,
    'zh-TW': zhTW,
    'zh-HK': zhHK,
    'zh-MO': zhMO,
    ja,
    de,
    es,
    fr,
    ru,
};

export function getV290Copy(language: string | null | undefined): V290Copy {
    // `zh-Hant` is the script tag some platforms report for Traditional Chinese.
    if (language === 'zh-Hant') return zhTW;
    return (language && V290_COPY[language as SupportedLanguage]) || en;
}
