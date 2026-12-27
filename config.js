// Configuración pública de la app (no contiene secretos).
window.PI_CONFIG = {
  // ID de cliente de Google (público). Se completa al crearlo en Google Cloud.
  googleClientId: '',
  // Canal donde el servicio del PC anuncia su dirección, firmada.
  ntfyTopic: 'pi-aa295f71456f832f24e5',
  // Clave pública (JWK) con la que se verifica la firma del anuncio. La genera el servicio en el primer arranque.
  announceKey: null
};
