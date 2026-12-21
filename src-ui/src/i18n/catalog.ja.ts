import type { Translation } from './language';

export default {
  messages: {
    'route.loading': 'ビューを読み込み中',
    'route.pending.title': '読み込みに時間がかかっています。',
    'route.pending.connectionTitle': 'Station への接続を確認してください。',
    'route.chunk.title': 'このビューをダウンロードできませんでした。',
    'route.chunk.description':
      'このタブを開いた後に {product} が更新された可能性があります。再読み込みして最新版を取得してください。',
    'route.chunk.action': 'Station を再読み込み',
    'route.chunk.offlineTitle':
      'このビューはこのデバイスに保存されていません。',
    'route.chunk.offlineDescription':
      '現在オフラインです。前回の {product} の更新後、このビューを開いていません。接続が戻ったら再読み込みしてください。',
    'route.authority.title': 'このビューはご利用いただけません。',
    'route.authority.description':
      'このビューへのアクセス権がありません。使用中の接続を確認してください。',
    'route.authority.reviewAction': '接続を確認',
    'route.generic.title': 'このビューが応答しなくなりました。',
    'route.generic.description':
      '再試行すると、このビューだけが再読み込みされます。他のビューには影響しません。',
    'route.retryAction': '再試行',
    'route.troubleshootAction': 'トラブルシューティング',
    'route.moreActions': 'このビューのその他の操作',
    'citation.cite': '引用',
    'citation.citeSelection': '選択範囲を引用',
    'citation.pending': '引用中…',
    'citation.selectedText': '選択したテキスト',
  },
  settings: {
    paletteTitle: '設定：{target}',
    paletteGroup: '設定',
    scopeStation: 'この Station に保存されます。',
    scopeDefaults: 'Station の既定値として保存されます。',
    scopeAccount:
      'ログイン中はこの Station のアカウントに、それ以外はこのデバイスに保存されます。',
    scopePersonal: 'Station の管理者が管理します。',
    scopeDevice: 'このデバイスに保存されます。',
    scopeMixed:
      'インポートとエクスポートには、この Station とこのデバイスの設定が含まれます。',
    scopeTemporary: 'このセッションでのみ利用できます。',
    scopeInformational: 'この Station の状態とガイダンスです。',
    unavailableHaptics: '触覚フィードバック対応のモバイル端末で利用できます。',
    unavailableMobile: 'モバイルアプリで利用できます。',
    unavailableDesktop: 'デスクトップアプリで利用できます。',
    unavailableStatus: '利用不可',
    targetUnavailable: 'この設定は利用できなくなりました。',
    targetTimedOut:
      'この設定はまだ利用できません。再試行するか、設定を検索してください。',
    revealed: '設定で「{target}」を表示しました。',
    languageDescription: '設定の一部、引用操作、ビューの復旧画面を翻訳します。',
    deviceLanguages: 'デバイスの言語を使用',
    sections: '設定のセクション一覧',
    section: '設定のセクション',
    allSections: 'すべてのセクション',
    overview: '概要',
    search: '設定を検索…',
    filter: '設定を絞り込む',
    clear: '検索をクリア',
    noMatches: '「{query}」に一致する設定はありません。',
    themeHelp: '外観で色、フォント、表示密度を選択できます。',
    sizeHelp: 'Station 全体の文字サイズを変更します。',
    hapticHelp:
      '応答の受信中やコピー、ペアリング、削除などの確認時に振動します。',
    terminalHelp:
      '各ターミナルのテキストをスクリーンリーダー用に保持し、新しい出力を読み上げます。',
    accentHelp: 'ボタン、リンク、フォーカス枠の色を設定します。',
  },
  pages: {
    general: '一般',
    permissions: '権限と安全性',
    appearance: '外観',
    chat: 'チャットと音声',
    alerts: '通知',
    'keyboard-shortcuts': 'キーボードショートカット',
    devices: 'デバイス',
    privacy: 'プライバシーと共有',
    knowledge: '自分のナレッジ',
    advanced: '詳細設定',
    about: 'このアプリについて',
  },
  matches: {
    other: '一致する設定は{count}件です',
  },
  targets: {
    theme: 'テーマ',
    'text-size': '文字サイズ',
    'haptic-feedback': '触覚フィードバック',
    'terminal-screen-reader': 'ターミナルのスクリーンリーダーモード',
    'accent-color': 'アクセントカラー',
    'experimental-language': '言語プレビュー',
  },
} satisfies Translation;
