# Nexora Host

Panel web para alojar y controlar bots de WhatsApp hechos en Node.js. Funciona en Termux, en un VPS o en cualquier equipo con Node.js 18 o mayor.

## Variables de entorno

| Variable | Por defecto | Qué hace |
|---|---|---|
| `PORT` | `3000` | Puerto del panel |
| `MAX_SERVERS` | `5` | Bots encendidos a la vez en el host |
| `MAX_PER_USER` | `2` | Servidores por cliente |
| `RAM_MB` | `256` | Memoria máxima de cada bot |
| `LOG_LINES` | `500` | Líneas de consola que se guardan |
| `OPEN_REGISTRATION` | `true` | `false` cierra el registro |

## Uso

    npm install
    node server.js

Abre `http://localhost:3000`. La primera cuenta que se registra es la administradora.

## Cómo funciona

1. Creas una cuenta. Guardas un servidor con el link de un repositorio de GitHub y el archivo de inicio (`index.js`).
2. Pulsas **Iniciar**. El panel clona el repo, instala las dependencias y arranca el bot con `node`.
3. Abres **Consola** y ves los logs en vivo. Puedes escribir al bot, por ejemplo para pasarle el número o el código de vinculación.
4. El panel vigila el proceso. Si el bot se cae, el estado pasa a **Error** o **Detenido**.

## Estructura

    server.js          Arranque de Express y cierre ordenado
    src/config.js      Variables de entorno y límites
    src/store.js       Base de datos JSON con escritura atómica
    src/auth.js        Contraseñas con scrypt y sesiones con cookie
    src/manager.js     Clonar, instalar, arrancar, detener y logs
    src/routes.js      Rutas de la API
    public/index.html  Estructura del panel
    public/app.css     Tema azul y rojo
    public/app.js      Lógica de la interfaz

## Rendimiento

- La caché de npm es compartida por todos los bots (`data/.npm-cache`).
- Si `package.json` y `package-lock.json` no cambian, se omite `npm install`.
- La actualización usa `git fetch` y `git reset`: menos pasos que un pull completo.
- Los comandos de instalación no bloquean el panel: la API responde al instante.
- La base se escribe de forma atómica y agrupada, sin bloquear cada petición.

## Datos

Todo vive en `data/` (ignorado por git):

- `data/db.json`: usuarios, sesiones y servidores.
- `data/servers/<id>/`: código instalado de cada bot.

El estado de los procesos está en memoria. Si reinicias el panel, los bots siguen corriendo pero el panel los muestra como detenidos.
