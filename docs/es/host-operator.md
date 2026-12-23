# Mini-guía del operador de host (es)

Guía breve para quien ejecuta un host de Charter por primera vez. Los nombres de comandos, rutas y parámetros se mantienen en inglés, byte a byte.

## Qué es un host

Un host es una máquina siempre encendida que sirve su propia oferta y recibe arrendamientos pagados. Charter no lo veta: el operador ve lo que corre en su máquina y puede leer el disco de un home.

## Requisitos

- Máquina siempre encendida con HTTPS público (el host sirve su oferta por su propia dirección HTTPS).
- USDC en Base para el cobro; la puerta paga al host por su propio canal x402 `batch-settlement`.
- Para un home: SSH público (`ssh -p <port> tenant@<host>`) y salida de red solo por el cliente Anyone del host, como hace `deploy/host/`.

## Registro, probe y listing

1. **Oferta.** El host sirve `GET /v1/offer` (gratis) en su dirección HTTPS pública: tamaño, intervalo, tick price, imágenes, slots de home y su `payTo` en Base. Su URL es su identidad: `hostId` es el sha256 de la URL normalizada.
2. **Registro.** En el boot el host manda su URL a la puerta con `POST /v1/hosts`.
3. **Probe.** La puerta encola un probe: un arriendo pagado de `charter-job-python` que hashea un nonce elegido por la puerta. Los probes corren como máximo una vez al día por host; un probe paga como máximo 0.02 USDC por su tick, así que un host con precio mayor lo falla.
4. **Listing.** El host queda listado cuando el probe pasa. Tres probes fallidos seguidos lo descartan y debe registrarse de nuevo; dos arrendamientos fallidos seguidos lo ocultan hasta que un probe pase.

## Intervalos de pago

El arrendatario paga a la puerta por x402 en Base; la puerta paga al host un voucher por tick pagado, al tick price con el que abrió el arriendo. `tickPrice` en `/v1/offers` ya incluye la comisión de la puerta (`CHARTER_DOOR_FEE`). 30 días son 720 horas, o 60 horas dormido. Un home con `home.sleep` vive 12 veces más lento por hora pagada. La documentación de precios y estados vive en el README del repo y en https://charterhome.dev/llms.txt.

## Antes de operar en serio

- Verifica que tu oferta responde y que el probe pasa de forma estable.
- Revisa `/v1/offers` y el estado de tu host en `GET /v1/hosts` de la puerta (`probing`, `listed`, `hidden`, `dropped`).
- Mantén respaldo de las claves y de la configuración del host.

## Enlaces canónicos

- Registro de oferta: `GET /v1/offer` y `POST /v1/hosts` (ver docs de registration).
- Probe: puerto alcanzable publicado en el offer; límite 0.02 USDC por tick, una vez al día; tres fallos seguidos te sacan del door.
- Pagos: intervalos 720 h / 30 d, casas dormidas cobran 60 horas; ver docs de payments.
- Índice en español: esta guía vive en `docs/es/`, enlázala desde el README de docs.
