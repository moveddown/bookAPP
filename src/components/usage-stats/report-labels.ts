import type { UsageReport, UsageReportFields, UsageReportKind } from '../../shared/usage-report'

type Label = readonly [zh: string, en: string, ja: string]
type FieldName = { [Kind in UsageReportKind]: keyof UsageReportFields<Kind> }[UsageReportKind]

export const REPORT_TITLES: Record<UsageReportKind, Label> = {
  weekly: ['每周一份', 'Weekly report', '週に1回'],
  newcomer_step: ['新用户进度', 'New user progress', '新規ユーザーの進み具合'],
  first_connection_failure: ['第一次连接测试失败', 'First failed connection test', '最初の接続テストの失敗'],
}

export const ENVELOPE_LABELS: Record<Exclude<keyof UsageReport, 'fields'>, Label> = {
  formatVersion: ['格式版本', 'Format version', '形式のバージョン'],
  kind: ['报告种类', 'Report kind', 'レポートの種類'],
  id: ['去重用的一次性随机号', 'One-time random number for removing duplicates', '重複を除くための使い捨ての乱数'],
}

export const FIELD_LABELS: Record<FieldName, Label> = {
  week: ['哪一周', 'Which week', '対象の週'],
  appVersion: ['书童版本', 'Pagekin version', '書童のバージョン'],
  platform: ['系统', 'System', 'OS'],
  statsAge: ['开启统计多久', 'How long statistics have been on', '統計を有効にしてからの期間'],
  daysOpened: ['这一周打开了几天', 'Days opened this week', 'この週に開いた日数'],
  longestWorkChapters: ['定稿最多的作品有几章', 'Finalized chapters in your longest book', '定稿が最も多い作品の章数'],
  modelEndpoint: ['模型地址在云端还是本机', 'Cloud or local model address', 'モデルの接続先（クラウドかローカルか）'],
  usedSingleChapter: ['用过单章写作', 'Used single-chapter writing', '1章ずつの執筆を使った'],
  usedBatchWriting: ['用过批量创作', 'Used batch writing', '一括執筆を使った'],
  usedSelectionAi: ['用过选区 AI', 'Used AI on a selection', '選択範囲へのAIを使った'],
  usedAnnotationRewrite: ['用过批注改写', 'Used annotation rewriting', '注釈による書き直しを使った'],
  usedReview: ['用过审稿', 'Used review', 'レビューを使った'],
  usedRevision: ['用过修稿', 'Used revision', '改稿を使った'],
  usedKnowledgeSearch: ['搜索过知识库', 'Searched the knowledge base', 'ナレッジベースを検索した'],
  usedKnowledgeImport: ['导入过资料到知识库', 'Imported material into the knowledge base', 'ナレッジベースに資料を取り込んだ'],
  usedPlotTree: ['用过情节树', 'Used the plot tree', 'プロットツリーを使った'],
  usedExport: ['导出过作品', 'Exported a book', '作品を書き出した'],
  usedReopenFinalized: ['重新打开过定稿', 'Reopened a finalized chapter', '定稿を開き直した'],
  usedCloudBackup: ['用过云备份', 'Used cloud backup', 'クラウドバックアップを使った'],
  hasArchitecture: ['打开的作品里有架构', 'An opened book has an architecture', '開いた作品に構成がある'],
  hasBlueprint: ['打开的作品里有蓝图', 'An opened book has blueprints', '開いた作品に章の設計図がある'],
  hasImitation: ['打开的作品里有拆书仿写', 'An opened book uses imitation', '開いた作品で分析と模倣を使っている'],
  hasImportedManuscript: ['打开的作品里有导入的原稿', 'An opened book has an imported manuscript', '開いた作品に取り込んだ原稿がある'],
  hasStageModels: ['设置了分工模型', 'Uses models per stage', '工程ごとのモデルを設定している'],
  hasCustomPrompts: ['设置了自定义提示词', 'Uses custom prompts', 'プロンプトを変更している'],
  hasWritingSkills: ['设置了写作 Skills', 'Uses writing Skills', '執筆スキルを設定している'],
  step: ['走到哪一步', 'Step reached', '到達した段階'],
  failure: ['失败的类别', 'Kind of failure', '失敗の種類'],
}
