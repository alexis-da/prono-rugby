// Service worker minimal : il rend l'appli installable sur téléphone.
// Volontairement sans cache : les scores doivent toujours venir du réseau,
// et une nouvelle version du site est prise en compte dès le rechargement.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  // Hors connexion : message clair au lieu de la page d'erreur du navigateur
  if (event.request.mode !== 'navigate') return
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>Prono Rugby</title><body style="font-family:system-ui;background:#f3efe6;color:#1c2420;' +
            'display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:1rem">' +
            '<div><h1 style="font-size:1.3rem">Pas de connexion 📵</h1>' +
            '<p>Prono Rugby a besoin d’internet pour afficher les scores.</p>' +
            '<button onclick="location.reload()" style="padding:.7rem 1.2rem;border:0;border-radius:10px;' +
            'background:#0b3d2e;color:#fff;font-size:1rem">Réessayer</button></div>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        ),
    ),
  )
})
