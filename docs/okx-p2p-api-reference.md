# OKX P2P API — referencia real (dic 2026)

Fuente: documento privado que OKX envió al usuario tras aprobar su solicitud de
"P2P API para comerciantes Super/Diamond" (no está en la documentación pública
de docs-v5 — se confirmó buscando a fondo que docs-v5 NO tiene sección P2P/C2C).
Acceso restringido: solo comerciantes aprobados, requiere alta manual por el
Merchant Management Team de OKX (ver AGENTS.md, sección "si ya aplique y ya me
aprobaron").

**NO INVENTAR endpoints/campos fuera de este documento.** Si falta algo, pedirle
al usuario que confirme con OKX (soporte de comerciante) antes de asumir.

Todas las rutas son relativas a la base de OKX v5 ya usada en el resto del
proyecto (mismo esquema de auth: headers `OK-ACCESS-KEY` / `OK-ACCESS-SIGN` /
`OK-ACCESS-TIMESTAMP` / `OK-ACCESS-PASSPHRASE`, HMAC-SHA256). El Passphrase es
OBLIGATORIO en TODAS las llamadas autenticadas — sin él, cualquier request
falla (confirmado, no es opcional pese a que el panel lo deja vacío).

## 1. Ads

| # | Método | Endpoint | Request params clave | Notas |
|---|--------|----------|----------------------|-------|
| 1.1 | POST | `/api/v5/p2p/ad/create` | `side` (buy/sell), `cryptoCurrency`, `fiatCurrency`, `cryptoAmount`, `minOrderLimit`, `maxOrderLimit`, `type` (limit/floating_market), `unitPrice` (si limit) o `priceFloor`+`priceMargin` (si floating_market), `targetGroup` (common/certified/diamond/all), `paymentMethodIds` (sell) / `paymentMethods` (buy), `minKycLevel`, `minCompletedOrders`, `minCompletionRate`, `minSellOrders`, `minAccountAge`, `maxPaymentDurationInMinutes`, `whitelistedCountries`, `isPublic`, `remark`, `automatedMessage` | Devuelve `adId` nuevo |
| 1.2 | GET | `/api/v5/p2p/ad` | `adId` | Devuelve el anuncio completo: `availableAmount`, `unitPrice`, `status`, `isHidden`, `hiddenCategory`/`hiddenReason`, `configuredPaymentMethodDetails`, `creator{...}` |
| 1.3 | POST | `/api/v5/p2p/ad/update` | `adId` + cualquiera de: `online`, `minOrderLimit`, `maxOrderLimit`, `type`, `priceMargin`, `unitPrice`, `cryptoAmount`, `priceFloor`, `paymentMethodIds`/`paymentMethods`, `minCompletedOrders`, `minKycLevel`, etc. | **OJO: "cancela el anuncio existente y crea uno nuevo"** — la respuesta trae `oldAdId` + `newAdId` (el adId CAMBIA tras un update, a diferencia de Binance). Los campos no enviados quedan con el valor viejo. |
| 1.4 | POST | `/api/v5/p2p/ad/update-active-status` | `adId`, `status` (`hidden`/`show`) | Prender/apagar el anuncio (online/offline), sin tocar precio/cantidad |
| 1.5 | POST | `/api/v5/p2p/ad/cancel` | `adId` | Cancela el anuncio |
| 1.6 | GET | `/api/v5/p2p/ad/optimal-price` | `cryptoCurrency`, `fiatCurrency` | `currentHighestBuyAdPrice`, `currentLowestSellAdPrice` — equivalente al "mejor precio" que ya usamos para Binance |
| 1.7 | GET | `/api/v5/p2p/ad/marketplace-list` | `side` (buy/sell/all), `cryptoCurrency`, `fiatCurrency`, `paymentMethod`, `minFiatAmount`/`maxFiatAmount`, `minFiatAmountPerOrder`/`maxFiatAmountPerOrder`, `sortType` (price_asc/price_desc/...), `limit` | **Este es el equivalente al fetch de competidores (`market-explore`)** — devuelve `sellAds`/`buyAds`, cada uno con `creator{nickName, type, completedOrders, completionRate,...}`, `unitPrice`, `availableAmount`, `minOrderSize`/`maxOrderSize`, `paymentMethods` |
| 1.8 | GET | `/api/v5/p2p/ad/share-info` | `adId` (opcional) | QR/share info, no relevante para el bot |
| 1.9 | GET | `/api/v5/p2p/ad/active-list` | `side`, `cryptoCurrency`, `fiatCurrency` | **Lista los anuncios PROPIOS activos del usuario** — esto es lo que hace falta para que el anuncio "aparezca en pantalla" (equivalente a lo que hoy trae `/api/p2p/bot/ads` de Binance) |
| 1.10 | GET | `/api/v5/p2p/ad/config` | `side`, `cryptoCurrency`, `fiatCurrency`, `isPublic` (opcional) | Valores válidos para crear anuncio: `orderLimits{min,max}`, `optimalPrices{currentHighestBuyAdPrice, currentLowestSellAdPrice}`, `maxPaymentDurationAllowedValues`, `tradableFiatCurrencies` |

## 2. Order

| # | Método | Endpoint | Request params clave | Notas |
|---|--------|----------|----------------------|-------|
| 2.1 | POST | `/api/v5/p2p/order/create` | `adId`, `cryptoAmount`, `cryptoCurrency`, `fiatCurrency`, `paymentMethod`, `makerPaymentMethodId` (opc), `totalFiatAmount` (opc) | Crear una orden como TAKER (no aplica al rol del bot de ONZE, que siempre es maker) |
| 2.2 | GET | `/api/v5/p2p/order` | `orderId` | Detalle completo de una orden: `orderStatus`, `paymentStatus`, `unitPrice`, `cryptoAmount`/`fiatAmount`, `counterpartyDetail{...}`, `disputeStatus` |
| 2.3 | GET | `/api/v5/p2p/order/list` | `side` (buy/sell/all), `pageIndex`, `pageSize`, `start`/`end` (ms), `completionStatus` (all/pending/completed), `searchKeyword` | **Equivalente al historial de órdenes** (como `listUserOrderHistory` de Binance) — últimos 6 meses |
| 2.4 | GET | `/api/v5/p2p/order/counterparty-user-info` | `orderId` | Info de la contraparte de una orden puntual |
| 2.7 | GET | `/api/v5/p2p/order/pending-order` | `adId` | **Detalle de la orden pendiente de un anuncio** — útil para el chequeo de "hay algo sin resolver antes de cerrar ciclo" (equivalente al `hasPending`/`FINAL_ORDER_STATUSES` de Binance) |
| 2.8 | POST | `/api/v5/p2p/order/mark-as-paid` | `orderId`, `paymentProofFileUrls` (opc), `makerPaymentMethodId` (opc), `rrnCode` (opc) | Rol comprador: marcar como pagado |
| 2.9 | POST | `/api/v5/p2p/order/cancel` | `orderId`, `verificationType` (usar "2"), `amount` (opc) | Cancelar orden |
| 2.11 | POST | `/api/v5/p2p/order/release-crypto` | `orderId`, `verificationType` (usar "2"), `paymentProofFileUrls` (opc), `amount` (opc) | Rol vendedor: liberar cripto tras confirmar el pago — equivalente a lo que el flujo de chat-agent hace manualmente hoy para Binance |
| 2.12 | GET | `/api/v5/p2p/order/cancel-reason-list` | `orderId` | Lista de motivos de cancelación |
| 2.13 | GET | `/api/v5/p2p/order/unreleased-orders` | (ninguno) | Órdenes propias sin procesar hace rato — alerta operativa |

## 3. Payment Method

| # | Método | Endpoint | Notas |
|---|--------|----------|-------|
| 3.1 | GET | `/api/v5/p2p/payment-method/add` | `currency`, `type` (BANK/ALIPAY/WXPAY/...), `isEnabled`, `applicationType` (1=depósito/recibir, 2=retiro/pagar), `details{accountNo,...}` |
| 3.2 | GET | `/api/v5/p2p/payment-method` | `paymentMethodId` — detalle de un método |
| 3.3 | GET | `/api/v5/p2p/payment-method/list` | Todos los métodos propios |
| 3.4 | POST | `/api/v5/p2p/payment-method/update` | Igual que `add` + `paymentMethodId` |
| 3.5 | GET | `/api/v5/p2p/payment-method/delete` | `paymentMethodId` |
| 3.6 | GET | `/api/v5/p2p/payment-method/update-status` | `paymentMethodId`, `disable` |
| 3.7 | GET | `/api/v5/p2p/payment-method/supported-list` | `currencies` (coma-separado) |

## 4. P2P Ticker

| # | Método | Endpoint | Notas |
|---|--------|----------|-------|
| 4.1 | GET | `/api/v5/p2p/p2p-ticker/swap` | `cryptoCurrency`, `fiatCurrency`, `usdtAmount` |
| 4.2 | GET | `/api/v5/p2p/p2p-ticker/all` | `fiatCurrency` → mapa moneda cripto → precio |
| 4.3 | GET | `/api/v5/p2p/p2p-ticker/platform-ticker` | `price` |
| 4.4 | GET | `/api/v5/p2p/p2p-ticker/estimated-price` | `cryptoCurrency`, `fiatCurrency`, `side`, `depositName` (opc, ej "OKEX P2P"), `paymentMethod` (opc) |

## 5. User

| # | Método | Endpoint | Notas |
|---|--------|----------|-------|
| 5.1 | GET | `/api/v5/p2p/user/basic-info` | Datos del propio usuario |
| 5.3 | GET | `/api/v5/p2p/user/balance` | `currencySymbol` → `availableAmount`, `onHoldAmount` — **equivalente al `getBalance` de Binance, clave para el sync de cantidad** |
| 5.4-5.6 | GET/POST | `/api/v5/p2p/user/blacklist-users`, `/add-user-to-blacklist`, `/remove-user-from-blacklist` | Lista negra de comerciantes |
| 5.7 | GET | `/api/v5/p2p/user/statistics` | Badges: `newOrders`, `newAds`, `waitPaidOrders`, `waitReleaseOrder`, etc. |
| 5.8 | POST | `/api/v5/p2p/user/update-online-status` | `status` (`hidden`/`show`) — online/offline GLOBAL del usuario (no de un anuncio puntual) |

## 6. Merchant

Info del comerciante (perfil, seguidores, anuncios de OTRO comerciante vía
`GET /api/v5/p2p/merchant/ads?userId=`) — no crítico para el bot, pero
`6.4 GET /api/v5/p2p/merchant/profile` sirve para leer métricas propias
(`completionRate30Day`, `positiveReviews`, etc.) si hace falta mostrarlas.

## 7. Currency

- `GET /api/v5/p2p/currency/fiat-currency-list` — monedas fiat soportadas
- `GET /api/v5/p2p/currency/currency-pair-list?fiatCurrency=` — pares cripto/fiat soportados

## 8. Dispute

- `GET /api/v5/p2p/dispute/types?orderId=` — tipos de disputa disponibles
- `POST /api/v5/p2p/dispute/create` — `orderId`, `disputeType`, `subDisputeType` (opc), `messageText` (opc), `imageUrls`/`videoUrls` (opc)
- `GET /api/v5/p2p/dispute/dispute-details?orderId=` — mensajes de la disputa
- `POST /api/v5/p2p/dispute/sendMessage` — enviar mensaje en la disputa
- `POST /api/v5/p2p/dispute/cancel` — `orderId`

## 9. Chat

- `GET /api/v5/p2p/chat/history` — `orderId` (opcional, si no se manda trae todo con esa contraparte), `lastMessageSequence` (paginar hacia atrás), `pageSize`. Mensajes del sistema NO se devuelven.
- `POST /api/v5/p2p/chat/send-message` — `orderId`, `content` o `contentUrl`, `contentType` (101=texto, 102=imagen, 112=video)

**Esto es el equivalente directo al `chat-agent.ts`/`ves-kyc-chat.ts` que ya existe
para Binance** — mismo concepto (historial + enviar mensaje), path distinto.

## 10. File

- `POST /api/v5/p2p/file/upload` — multipart, campo `file` → devuelve `path` (URL), usado para `contentUrl` del chat o `paymentProofFileUrls` de órdenes.

---

## Mapeo rápido: qué de esto reemplaza qué función existente de Binance

| Binance (`binance-adapter.ts`/`engine.ts`) | OKX equivalente |
|---|---|
| `getAdDetail` | `GET /api/v5/p2p/ad` |
| `updateAd` (precio) | `POST /api/v5/p2p/ad/update` (¡OJO: cambia el `adId`!) |
| `updateAdQuantity` | `POST /api/v5/p2p/ad/update` (`cryptoAmount`) |
| `setAdOnline` | `POST /api/v5/p2p/ad/update-active-status` |
| `getOnlineAds` (competidores) | `GET /api/v5/p2p/ad/marketplace-list` |
| Mis propios anuncios (`myAds`) | `GET /api/v5/p2p/ad/active-list` |
| `getBalance` | `GET /api/v5/p2p/user/balance` |
| `listUserOrderHistory` | `GET /api/v5/p2p/order/list` |
| Chat (enviar/leer) | `GET /api/v5/p2p/chat/history` + `POST /api/v5/p2p/chat/send-message` |

## Diferencia de arquitectura MÁS IMPORTANTE vs. Binance (leer antes de tocar `engine.ts`)

`POST /api/v5/p2p/ad/update` dice explícitamente: **"This operation would
cancel the existing order and create a new one"** — devuelve `oldAdId` +
`newAdId`. A diferencia de Binance (donde `updateAd` mantiene el MISMO `adId`
para siempre), en OKX cada actualización de precio/cantidad genera un `adId`
NUEVO. Esto significa que el motor NO puede guardar el `adId` de forma estática
en `P2PBotAd.adId` y asumir que sigue siendo válido después del primer update —
hay que leer `newAdId` de la respuesta y actualizar el registro en Neon en el
mismo momento, cada vez. Si esto no se maneja bien, el siguiente ciclo intentará
actualizar un `adId` que ya no existe y fallará. **Diseñar esto con cuidado
antes de escribir el adapter real — es el mismo tipo de detalle que costó días
descubrir con el 187049 de Binance.**
