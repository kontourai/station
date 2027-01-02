import interfaceMessages from './interface.ar.json';
import type { Translation } from './language';

export default {
  messages: {
    'route.loading': 'جارٍ تحميل العرض',
    'route.pending.title': 'يستغرق تحميل هذا العرض وقتًا أطول من المعتاد.',
    'route.pending.connectionTitle': 'تحقق من اتصالك بـ Station.',
    'route.chunk.title': 'تعذّر تنزيل هذا العرض.',
    'route.chunk.description': 'قد تكون إعادة تشغيل {product} جارية.',
    'route.chunk.goneDescription':
      'تم تحديث {product}. أعد تحميل الصفحة للمتابعة.',
    'route.chunk.action': 'إعادة تحميل Station',
    'route.chunk.offlineTitle': 'هذا العرض غير محفوظ على هذا الجهاز.',
    'route.chunk.offlineDescription':
      'أنت غير متصل ولم تفتح هذا العرض منذ آخر تحديث لـ {product}. أعد التحميل عند عودة الاتصال.',
    'route.authority.title': 'هذا العرض غير متاح لك.',
    'route.authority.description':
      'لا تملك صلاحية الوصول إلى هذا العرض. تحقق من الاتصال الذي تستخدمه.',
    'route.authority.reviewAction': 'مراجعة الاتصال',
    'route.generic.title': 'توقف هذا العرض عن العمل.',
    'route.generic.description':
      'ستعيد المحاولة تحميل هذا العرض فقط دون التأثير على أي شيء آخر.',
    'route.retryAction': 'إعادة المحاولة',
    'route.troubleshootAction': 'استكشاف الأخطاء وإصلاحها',
    'route.moreActions': 'المزيد من الإجراءات لهذا العرض',
    'citation.cite': 'اقتباس',
    'citation.citeSelection': 'اقتباس النص المحدد',
  },
  interface: interfaceMessages.sentences,
} satisfies Translation;
