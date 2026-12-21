import type { Translation } from './language';

export default {
  messages: {
    'theme.light': 'Cambiar al modo claro',
    'theme.dark': 'Cambiar al modo oscuro',
    'route.loading': 'Cargando vista',
    'route.pending.title': 'Esta vista está tardando en cargar.',
    'route.pending.connectionTitle': 'Comprueba tu conexión a Station.',
    'route.chunk.title': 'No se pudo descargar esta vista.',
    'route.chunk.description':
      'Es posible que {product} se haya actualizado desde que abriste esta pestaña. Vuelve a cargarla para obtener la versión actual.',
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
    'citation.pending': 'Citando…',
    'citation.selectedText': 'Texto seleccionado',
  },
  settings: {
    paletteTitle: 'Ajustes: {target}',
    paletteGroup: 'Ajustes',
    scopeStation: 'Se guarda en esta Station.',
    scopeDefaults: 'Se guarda como valor predeterminado de Station.',
    scopeAccount:
      'Se guarda en tu cuenta de esta Station si iniciaste sesión. Si no, se guarda en este dispositivo.',
    scopePersonal: 'Lo gestiona el operador de Station.',
    scopeDevice: 'Se guarda en este dispositivo.',
    scopeMixed:
      'La importación y la exportación incluyen esta Station y este dispositivo.',
    scopeTemporary: 'Solo está disponible en esta sesión.',
    scopeInformational: 'Estado y orientación para esta Station.',
    unavailableHaptics:
      'Disponible en dispositivos móviles con respuesta háptica.',
    unavailableMobile: 'Disponible en la aplicación móvil.',
    unavailableDesktop: 'Disponible en la aplicación de escritorio.',
    unavailableStatus: 'No disponible',
    targetUnavailable: 'Ese ajuste ya no está disponible.',
    targetTimedOut:
      'Este control aún no está disponible. Inténtalo de nuevo o busca en Ajustes.',
    revealed: 'Se muestra {target} en Ajustes.',
    languageDescription:
      'Traduce partes de Ajustes, las citas y la recuperación de vistas.',
    deviceLanguages: 'Usar idiomas del dispositivo',
    sections: 'Secciones de ajustes',
    section: 'Sección de ajustes',
    allSections: 'Todas las secciones',
    overview: 'Resumen',
    search: 'Buscar en ajustes…',
    filter: 'Filtrar ajustes',
    clear: 'Borrar búsqueda',
    noMatches: 'Ningún ajuste coincide con «{query}».',
    openAppearance: 'Abrir Apariencia',
    chooseAccent: 'Elegir color',
    reset: 'Restablecer',
    resetTextSize: 'Restablecer el tamaño del texto',
    accountLabel: 'Cuenta',
    deviceLabel: 'Este dispositivo',
    accountHint: 'Se guarda en tu cuenta de esta Station.',
    deviceHint: 'Se guarda solo en este dispositivo.',
    stationHint: 'Se guarda en la Station conectada.',
    themeHelp: 'Elige colores, fuentes y densidad en Apariencia.',
    sizeHelp: 'Ajusta el tamaño del texto en toda la aplicación.',
    hapticHelp:
      'Vibra al recibir respuestas, copiar, vincular dispositivos o confirmar una acción destructiva.',
    terminalHelp:
      'Conserva una copia de texto de cada terminal para lectores de pantalla y anuncia la salida nueva.',
    accentHelp: 'Elige el color de los botones, enlaces e indicadores de foco.',
  },
  pages: {
    general: 'General',
    permissions: 'Permisos y seguridad',
    appearance: 'Apariencia',
    chat: 'Chat y voz',
    alerts: 'Notificaciones',
    'keyboard-shortcuts': 'Atajos de teclado',
    devices: 'Dispositivos',
    privacy: 'Privacidad y uso compartido',
    knowledge: 'Tu conocimiento',
    advanced: 'Avanzado',
    about: 'Acerca de',
  },
  matches: {
    one: '{count} ajuste encontrado',
    other: '{count} ajustes encontrados',
  },
  targets: {
    theme: 'Tema',
    'text-size': 'Tamaño del texto',
    'haptic-feedback': 'Respuesta háptica',
    'terminal-screen-reader': 'Modo de lector de pantalla del terminal',
    'accent-color': 'Color de acento',
    'experimental-language': 'Vista previa del idioma',
  },
} satisfies Translation;
