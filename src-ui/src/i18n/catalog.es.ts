import interfaceMessages from './interface.es.json';
import type { Translation } from './language';

export default {
  messages: {
    'route.loading': 'Cargando vista',
    'route.pending.title': 'Esta vista está tardando en cargar.',
    'route.pending.connectionTitle': 'Comprueba tu conexión a Station.',
    'route.chunk.title': 'No se pudo descargar esta vista.',
    'route.chunk.description': 'Es posible que {product} se esté reiniciando.',
    'route.chunk.goneDescription':
      'Se actualizó {product}. Recarga la página para continuar.',
    'route.chunk.action': 'Volver a cargar Station',
    'route.chunk.offlineTitle':
      'Esta vista no está guardada en este dispositivo.',
    'route.chunk.offlineDescription':
      'No tienes conexión y no has abierto esta vista desde la última actualización de {product}. Vuelve a cargarla cuando recuperes la conexión.',
    'route.authority.title': 'Esta vista no está disponible para ti.',
    'route.authority.description':
      'No tienes acceso a esta vista. Comprueba qué conexión estás usando.',
    'route.authority.reviewAction': 'Revisar conexión',
    'route.generic.title': 'Esta vista dejó de funcionar.',
    'route.generic.description':
      'Al reintentar, solo se vuelve a cargar esta vista. El resto no cambia.',
    'route.retryAction': 'Reintentar',
    'route.troubleshootAction': 'Solucionar problemas',
    'route.moreActions': 'Más acciones para esta vista',
    'citation.cite': 'Citar',
    'citation.citeSelection': 'Citar selección',
  },
  interface: interfaceMessages.sentences,
} satisfies Translation;
