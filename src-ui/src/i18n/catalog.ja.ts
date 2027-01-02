import interfaceMessages from './interface.ja.json';
import type { Translation } from './language';

export default {
  messages: {
    'route.loading': 'ビューを読み込み中',
    'route.pending.title': '読み込みに時間がかかっています。',
    'route.pending.connectionTitle': 'Station への接続を確認してください。',
    'route.chunk.title': 'このビューをダウンロードできませんでした。',
    'route.chunk.description': '{product} は再起動中の可能性があります。',
    'route.chunk.goneDescription':
      '{product} が更新されました。続けるには再読み込みしてください。',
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
  },
  interface: interfaceMessages.sentences,
} satisfies Translation;
