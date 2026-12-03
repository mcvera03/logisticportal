# SPP Pumps Proxy — Logistics Portal

Servidor Node.js que hace login en el extranet de SPP Pumps y devuelve el Order Status por número de OA.

## Despliegue en Railway (gratis, 5 minutos)

1. Ve a https://railway.app y crea una cuenta gratis
2. Click en **New Project → Deploy from GitHub repo**
3. Sube esta carpeta a un repo de GitHub (o usa **Deploy from local** con el CLI)
4. Railway detecta el `package.json` y despliega automáticamente
5. En la pestaña **Settings → Domains**, genera un dominio público
6. Copia la URL (ej. `https://spp-proxy-production.up.railway.app`)
7. Pégala en el campo **"URL del proxy"** del portal, en la sección SPP Sync

## Variables de entorno opcionales

```
PORT=3000                              # Railway la asigna automáticamente
PORTAL_ORIGIN=https://artifact.claude.ai   # Para restringir CORS
```

## Endpoint

```
POST /spp-sync
Content-Type: application/json

{
  "username": "monica.benavides@gts.com.mx",
  "password": "tu_contrasena",
  "orderRefs": ["260901-20", "260731-22", "261002-21"]
}
```

Respuesta:
```json
{
  "260901-20": {
    "sppStatus": "SHIPPED",
    "date": "2026-12-01",
    "note": "Equipment shipped via carrier."
  },
  "260731-22": { ... }
}
```

## Ajuste de selectores

Si SPP cambia su interfaz, edita `fetchOrderStatus()` en `server.js`.
Los selectores CSS/cheerio están en la sección claramente marcada:
```js
$('table tbody tr').each(...)
```

## Notas de seguridad

- Cambia la contraseña de SPP después del demo
- No expongas este endpoint públicamente sin auth — agrega un API key si es necesario:
  ```js
  // En server.js, agrega antes de la ruta:
  app.use('/spp-sync', (req,res,next) => {
    if(req.headers['x-api-key'] !== process.env.API_KEY) return res.status(401).json({error:'No autorizado'});
    next();
  });
  ```
