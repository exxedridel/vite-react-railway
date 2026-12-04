# Pokémon Master Trainer

Frontend del juego con React, TypeScript y Vite. `mysql-restapi` autentica y
administra usuarios; `nest-mongo-pokedex` comunica jugadores y conserva las
batallas PvP, las carteras y los recibos del Poké Mart. El motor de combate se
ejecuta en el panel administrador y, para encuentros individuales, en el frontend
del jugador. Versión de la aplicación: **2.27.0**.

## Regalo de casilla

El icono de regalo de la navbar del jugador, junto al selector de tema, abre un
diálogo con una Poké Ball sin color. **Confirmar y recibir regalo** confirma
manualmente que el jugador está en una casilla de regalo. Se entrega una unidad
y se permite **un regalo por turno registrado**. Cancelar antes de confirmar
no tira el dado ni entrega objetos. Se muestra el resultado y el objeto en Bag.

La tirada tiene veinte resultados, numerados del **0 al 19**, con esta tabla:

| Resultado | Objeto |
| --- | --- |
| 0–6 | Poké Ball |
| 7–10 | Great Ball |
| 11–13 | Ultra Ball |
| 14–15 | Max Ether |
| 16–17 | Max Elixir |
| 18–19 | Full Restore |

Nest realiza y guarda la tirada junto con el incremento del inventario central,
sin gastar Pokedollars. La cuenta, generación de partida y número de turno
identifican el regalo: doble clic, recarga o varios navegadores recuperan el
mismo resultado. La confirmación se guarda localmente antes de pedir el regalo;
si falla la conexión, se recupera esa solicitud. El juego no se bloquea con una
pantalla de espera. Los regalos nuevos requieren conexión, servidor compatible,
estar fuera de combate y no tener otra operación pendiente.

El regalo se registra una sola vez en el historial. Desde2.27 el historial
conserva las **30 últimas acciones**, combinando actividades, turnos y regalos.
El contador de turnos permanece local e independiente de Party; este endpoint
sólo autoriza la entrega correspondiente al número de turno confirmado.
Actualizar **Nest primero y React después**; no requiere MySQL, variables,
seed ni reiniciar partidas. Ver [ITEM_GIFTS_PROTOCOL.md](../ITEM_GIFTS_PROTOCOL.md).

## Registro de turnos del jugador

El accordion **Turno X**, al extremo derecho de la navbar del jugador, empieza
en 1. Permite marcar varias acciones realizadas: Encuentro salvaje, Encuentro
trainer, Obtuve item, Gym lider, Poke Center o Poke Shop. **Ninguna acción** es
exclusiva. Se requiere al menos una selección para **Terminar turno**; al guardar,
se registran todas las opciones en el historial de actividad, se limpia la
selección y el contador aumenta una vez. Las casillas sólo registran acciones;
no crean encuentros, entregan objetos ni efectúan compras o curaciones.

Contador, selección pendiente y últimos 30 resultados se guardan por cuenta en
este navegador y sobreviven a recargar o cerrar sesión. El historial combina
estos resultados con las otras actividades y muestra las últimas 30 entradas.
Reiniciar la partida mediante el flujo confirmado vuelve a Turno 1 y limpia la
selección, conservando el historial. Cancelar el reinicio no modifica los turnos.

El registro usa una clave local separada (`pokemon-player-turns:v1:user:<id>`),
sin escribir Party, su revisión, snapshots ni planes pendientes. Sólo observa
la generación de partida (`bag.rewardEpoch`) para reconocer un reinicio;
adopta la primera sincronización sin borrar progreso y rechaza retrocesos.
No envía eventos WebSocket ni sincroniza turnos entre dispositivos. Otras
pestañas del mismo navegador comparten el registro mediante almacenamiento
local y un bloqueo propio, independiente de compras o batallas.

Es una implementación nueva y simple, sin restaurar los flotantes ni cambios
de Party de las versiones retiradas 2.25/2.25.1. Requiere desplegar únicamente
React y recargar los frontends; no necesita cambios Nest, MySQL ni variables
para registrar turnos. La actualización de regalos de2.27 sí requiere Nest
antes de React, como se indica en la sección anterior.
Validación: `npm run test:game-turns` y `npm run test:game-turns:browser`.

## Recompensas automáticas de combate

Desde 2.21, cada KO premia al Pokémon que lo causó con **dos niveles si el rival
era del mismo nivel o mayor**, y uno si era menor. Capturar también premia al
Pokémon activo. Se aplican al guardar el encuentro, con máximo 100,
conservando HP proporcional, estados y PP. En
nuevas batallas JcJ/Trainer del admin suben durante el combate, tras resolver
el turno del KO, y actualizan las estadísticas para las siguientes acciones.
Al salir se guarda el nivel final sin volver a sumarlo. Las batallas guardadas
con reglas anteriores conservan sus niveles diferidos.

Los nuevos eventos guardan `levelRuleVersion:2`. Los eventos anteriores sin esa
marca conservan sus recompensas originales: no se recalculan niveles ya ganados
ni se modifican hashes o resultados pendientes al recuperar una partida.

Los controles manuales para subir/bajar el nivel del Pokémon propio y del
oponente ya activo siguen comentados; sus niveles se muestran como información.
Al preparar un encuentro sí se puede elegir el nivel del rival entre 1 y 100,
mediante el campo numérico o sus botones. El nivel elegido recalcula sus
estadísticas antes de iniciar. Rare Candy conserva su uso fuera de combate
para subir un nivel.

Las victorias contra entrenadores individuales dan200/300/400/500/600Pokedollars
en casillas rosa/verde/azul/amarilla/roja. Se elige y conserva el color al crear
el encuentro, incluso personalizado. Dorada es sólo para captura. Los presets
Kanto tienen los premios acordados para gimnasios, Alto Mando y rival. JcJ no
paga dinero ni incorpora apuestas. Huida, rendición y empate no pagan.

Desde2.19, vencer al rival en su primer encuentro del laboratorio entrega
**250 Pokedollars y una Great Ball** para cualquiera de las tres variantes de
inicial. Dinero y objeto se guardan juntos en Nest y aparecen en Bag al guardar
el resultado y salir. Reintentos/recargas no duplican la entrega. El campeón
conserva 6660 PD; no se concede TM ni medalla al rival. Batallas ya guardadas con
reglas anteriores mantienen sus 500 PD sin objeto.

Perder o rendirse contra un entrenador descuenta hasta el saldo disponible,
sin deuda: rosa0, verde100, azul200, amarilla300 y roja400PD. Los presets cobran
Brock50, Misty100, Lt. Surge200, Erika300, Koga/Sabrina400 y Blaine/Giovanni/
Elite Four/rival campeón500; rival laboratorio50. No se penalizan salvajes,
empates ni JcJ. Quitar o reemplazar un entrenador vivo cuenta como rendirse y
lo advierte antes de confirmar. Las batallas guardadas anteriores no reciben
cargos nuevos. Se conservan los niveles ganados, Bag, estados y PP resultantes.

Cada líder de gimnasio vencido entrega también su medalla y una TM. La medalla
es única; cada nueva victoria entrega otra TM. Dinero, TM y medalla se guardan
juntos en Nest y se muestran automáticamente en Bag. Se conservan las medallas
manuales antiguas y ahora se muestran de sólo lectura.

Antes de iniciar el combate, el admin puede elegir el **Pokémon inicial A/B**
de los equipos humanos con HP. La selección se guarda sin alterar el equipo
reservado y sobrevive a recargar. El NPC mantiene el orden del preset.

El dinero permanece central en Nest; una cola guardada reintenta los premios
locales en segundo plano sin bloquear juego/música. Identificadores y recibos
evitan cobros duplicados al recargar. Reiniciar cambia la generación de premios
y descarta reclamaciones de partidas anteriores. Ver reglas, compatibilidad y
validación en [BATTLE_REWARDS_PROTOCOL.md](../BATTLE_REWARDS_PROTOCOL.md).

La regla de niveles 2.21 requiere Nest antes de React y recargar ambos
frontends a 2.24.0. Sin variables nuevas,
cambios MySQL, seed ni borrar partidas. `npm run test:rewards` comprueba niveles,
dinero y guardado; `npm run test:rewards:browser` valida premios y JcJ en Chrome
local, y `npm run test:penalties:browser` comprueba derrotas, rendición y reconexión.

## Liberar Pokémon

Desde 2.23.1, **Acciones → Liberar Pokémon** entrega **nivel × 10 Pokedollars**:
por ejemplo, nivel 20 da 200 PD y nivel 100 da 1000 PD. Se usa el nivel real
que tenga al confirmar y guardar su liberación. Requiere conexión sincronizada, fuera de combate y sin otra
operación pendiente; se mantiene la prohibición de liberar el último Pokémon.
El diálogo explica el premio y permite cancelar. La eliminación y el intento
de cobro se guardan juntos antes de pedir el crédito central; un fallo de
almacenamiento conserva el Pokémon y no genera dinero. El pago se confirma
en segundo plano sin cubrir la pantalla y actualiza también al administrador.

La identidad de captura y la generación de partida evitan pagar otra vez por
doble clic, recarga, respuesta perdida o dos dispositivos con la misma captura.
El nivel queda guardado junto al intento antes de quitar al Pokémon; reintentar
no vuelve a calcularlo. Las liberaciones anteriores sin ese dato conservan sus
150 PD originales. Si ya existe un recibo para esa captura y partida, prevalece
ese primer resultado sin volver a pagar ni aumentar retroactivamente el premio.
Reiniciar descarta los intentos anteriores; Nest rechaza reclamaciones de una
partida anterior. El reinicio y otras eliminaciones internas no pagan por sí
solos. Se exige la capacidad del servidor antes de liberar; actualizar React
sin Nest compatible no elimina el Pokémon. Se exige `releaseRewardsVersion:2`
para la fórmula nueva; los intentos antiguos siguen recuperándose. Desplegar
Nest antes de React y recargar a 2.23.1. Ver [SHOP_PROTOCOL.md](../SHOP_PROTOCOL.md).
`npm run test:release:browser` comprueba el flujo en Chrome.

## Exp. Share

Exp. Share cuesta inicialmente **2000 Pokedollars** en Tienda. También se puede
regalar y editar su precio desde Back office. Funciona automáticamente al tener
al menos uno en la Bag: es permanente, no se consume y varias copias no suman
efectos. La Bag lo muestra como **Activo**, sin botón de uso ni objeto equipado.

Por cada Pokémon enemigo derrotado o capturado, el vencedor conserva su premio
normal de uno o dos niveles y **cada uno de los demás Pokémon de su Party gana
un nivel**. Incluye reservas y debilitados; los debilitados conservan HP0.
Máximo100, HP proporcional, estados y PP conservados. El Pokémon recién
capturado mantiene su nivel y no recibe este premio de la captura.

Se aplica en encuentros individuales, JcJ y Trainer Battle. Los encuentros
individuales guardan los niveles al terminar; en las batallas del administrador
se aplican después del turno del KO y se exportan al salir, sin repetirlos.
Cada evento guarda los destinatarios antes de la derrota/captura. En admin,
Nest fija quién posee Exp. Share al recibir los equipos y valida el reparto;
el motor y la IA continúan ejecutándose en React. No se aplican premios
retrospectivos a eventos o batallas guardados con contratos anteriores.

Desplegar Nest antes de React y recargar ambos frontends a **2.24.0**.
Sin cambios de MySQL, variables nuevas, seed ni reinicios de partidas.
`npm run test:exp-share:browser` verifica compra, Bag, KO, captura y combates
administrativos en Chrome. Ver [BATTLE_REWARDS_PROTOCOL.md](../BATTLE_REWARDS_PROTOCOL.md).

## Desarrollo y comprobaciones

```bash
npm ci
npm run dev
npm run typecheck
npm run build
npm run test:future-sight
```

`npm run typecheck` revisa aplicación y pruebas con TypeScript estricto.
`npm run audit:source` muestra el grafo de imports y posibles módulos huérfanos;
no elimina archivos automáticamente. Las referencias dinámicas a assets deben
revisarse antes de eliminar recursos. `npm run test:arena-status` ejecuta las
pruebas de estados/sprites de la arena con React Test Renderer.

`test:future-sight` comprueba Future Sight y Doom Desire en los adaptadores
salvaje/Trainer y el motor local anterior: lanzamiento sin daño inmediato,
impacto al final del segundo turno posterior, recargas, cambios, daño único y
fallos de precisión. El resumen muestra el impacto como una acción propia con
HP reales; el motor nativo conserva su cálculo y PRNG originales.

El NPC evita usar otro ataque futuro mientras haya uno pendiente sobre la
posición objetivo, incluso si cambia el Pokémon. Elige otra acción legal y
vuelve a considerar esos ataques después del impacto. Los movimientos forzados
y los casos sin alternativa conservan las reglas nativas para poder avanzar.
En encuentros locales no salvajes, sólo **Finalizar turno** reduce el contador
del ataque pendiente; corregir manualmente el número de turno no aplica daño.

Railway ejecuta `npm start` para servir `dist` con soporte de rutas SPA y el
puerto `PORT`. Variables locales de ejemplo en `.env.example`; las variables
`VITE_*` se incorporan al compilar. Las instrucciones de cada flujo siguen abajo.

## Usuarios: `/users`

El panel administrador incluye **Usuarios** para listar, buscar, crear, editar
y eliminar cuentas. Permite asignar roles `player` o `admin` y cambiar contraseñas.
Las operaciones requieren autorización del servidor; un jugador no puede usar
el CRUD aunque escriba la ruta manualmente. La sesión se verifica con
`GET /api/auth/me` antes de mostrar las pantallas protegidas.

Cada usuario inicia sesión con su propio correo. El administrador inicial es
`najerad2223@gmail.com`, asignado una sola vez por la migración MySQL. No hay alta
pública ni verificación de correo. Cambiar correo, contraseña o rol exige iniciar
sesión nuevamente; no se permite eliminar la propia cuenta o retirarse su rol admin.

El equipo e inventario persistidos por Redux se guardan por ID de usuario en
`persist:root:user:<id>`; el apodo también se separa por cuenta. Cerrar sesión
conserva la partida de esa cuenta en este dispositivo. Esto no incorpora guardado
remoto ni sincroniza la partida entre dispositivos.

Una partida previa en la clave compartida `persist:root` se ofrece para importar
solo con confirmación de su dueño. Se conserva el original y un respaldo; una
reserva impide asignarla a varias cuentas del mismo navegador. La importación
requiere Web Locks (navegador compatible y contexto seguro). Si no está disponible
o falla el guardado, se muestra el error y se conserva la partida original.
Los datos del escenario administrador siguen siendo locales al dispositivo.
Importar una partida antigua conserva la cartera actual; no recupera su saldo
antiguo. Tampoco se importa mientras hay una batalla o compra pendiente.

## Objetos inmediatos y sincronización central

Full Restore, Max Revive, Max Ether, Max Elixir, Rare Candy, TM y pokebolas del frontend del jugador
guardan su efecto y consumo al instante. La app envía los consumos por lotes en
segundo plano y permite continuar jugando, sin diálogo de validación por uso.
Nest sigue siendo la autoridad del inventario y de los Pokedollars. La Bag
descuenta también los consumos pendientes para que reconectar no reponga objetos.

La primera sincronización habilita el flujo; una interrupción posterior de Nest
conserva los consumos en este navegador hasta poder enviarlos. Esto no añade una
PWA ni elimina las dependencias iniciales de autenticación, assets o PokéAPI.
Si varios dispositivos gastan las mismas existencias, el servidor resuelve el
conflicto y la app ajusta la Bag con un aviso, conservando los turnos y capturas
ya guardados. No se impone un navegador dueño de la cuenta.

Compras, regalos, Poké Center, reinicio y snapshots de batalla esperan a que la
cola se sincronice. Los objetos de JcJ/Trainer del administrador conservan su
validación central; reciben el stock actualizado antes de iniciar la batalla.
Las operaciones antiguas pendientes conservan su recuperación y sus hashes.

Desplegar **Nest primero y React después**, y recargar ambos a2.12.0. Sin nuevas
variables, MySQL, seed ni reinicio de partidas. Ver
[LOCAL_ITEM_SYNC_PROTOCOL.md](../LOCAL_ITEM_SYNC_PROTOCOL.md).

```bash
npm run test:local-items
npm run test:local-items:browser
```

## Regalar objetos desde Back office

**Back office → Regalar objetos** permite elegir un jugador conectado, objeto
y cantidad1–99 y confirmar la entrega. Muestra sus existencias en Bag y el total
resultante. El regalo conserva Pokedollars y precios de Tienda, y se refleja
automáticamente en el frontend del jugador. Sólo fuera de batalla y sin otras
operaciones pendientes. El frontend del jugador debe estar actualizado.

Cancelar antes de confirmar conserva el inventario. Tras enviar, la recuperación
usa la misma solicitud y conserva los objetos ya entregados, incluso al recargar
o fallar Storage. Los regalos pendientes y los últimos resultados se consultan
en Back office. Los recibos de compra anteriores siguen funcionando.

Desplegar Nest primero y React después, recargar ambos a2.11.0. Sin variables
nuevas, MySQL, seed ni reinicio de partidas. Ver
[ITEM_GIFTS_PROTOCOL.md](../ITEM_GIFTS_PROTOCOL.md).

```bash
npm run test:gifts
npm run test:gifts:browser
```

## Rivales automáticos

En **Back office → Control de los rivales**, activa **Rivales automáticos** y
pulsa **Guardar modo**. Está desactivado por defecto. Los encuentros nuevos
salvajes o de entrenador del frontend del jugador reutilizan la IA de Trainer
Battle: el jugador elige su propia acción y el rival responde automáticamente.
Al preparar un encuentro puedes elegir **Salvaje** o **Entrenador (un Pokémon)**.

El encuentro conserva su modo aunque cambie el interruptor o se recargue. Los
guardados anteriores siguen manuales. PP, Struggle, continuaciones, reemplazos
por KO y objetos respetan las reglas existentes; recuperar un objeto o recargar
no repite la respuesta. Las capturas fallidas mantienen su respuesta automática
también en modo manual. PvP y Trainer Battle del administrador no cambian.

Nest guarda sólo el ajuste global; la IA y el motor siguen en React. Desplegar
Nest primero y React después, recargar ambos a2.10.0, sin nuevas variables,
MySQL, seed ni reinicio de partidas. Ver
[OPPONENT_AUTOMATION_PROTOCOL.md](../OPPONENT_AUTOMATION_PROTOCOL.md).

```bash
npm run test:opponent-auto
npm run test:opponent-auto:browser
```

## Pokebolas y captura

Desde2.9.0, **Back office → Dificultad de captura** permite sumar un entero
entre0 y20 al mínimo D20 de todos los jugadores. 0 conserva la dificultad
normal; +2 convierte un mínimo7+ en9+. Se suma después del mínimo base y sus
bonos. El valor se guarda globalmente en Nest y se actualiza por WebSocket.
Un mínimo superior a20 muestra la bola como imposible y no permite gastarla.

Desde2.16.0, **Lanzar pokebola** muestra Poké Ball, Great Ball y Ultra Ball con
sus existencias. Elegir una abre una resortera: **tira hacia atrás y suelta**.
La bola sale en dirección contraria con fuerza ×3; ajusta el tiro para caer
en el círculo más pequeño. Fallar consume una bola sin D20 y el salvaje responde.
Acertar tira el D20 y anima vuelo, sacudidas y captura o
escapada. Desde2.18.0, el éxito muestra el nombre en negritas y con inicial
mayúscula. La música de batalla se detiene y suena **Wild Pokémon Captured**
durante los dos pasos: el primer **Continuar** muestra la ficha guardada del
Pokémon (nivel, tipos, estadísticas, movimientos y PP); el segundo cierra el
diálogo y detiene la música de captura. Los fallos conservan la música de batalla.
La preferencia de silenciar también se respeta en la pista de captura.
También admite flechas y
Enter con teclado. Cancelar antes de lanzar conserva la bola. El dado y su
mínimo sólo se muestran al terminar; antes se ven instrucciones breves.

Captura cuando el dado iguala o supera el mínimo. Conserva nivel, HP, estados
principales y PP del Pokémon. Si falla, consume tu acción y el salvaje responde
automáticamente sin gastar PP propios. Cada intento gasta una bola. Stock0,
equipo lleno, rival debilitado, mínimo>20 y acciones obligatorias impiden lanzar.
No se utilizan contra jugadores o entrenadores.

Dado, mínimo, resultado y consumo se guardan juntos antes de mostrarse. Recargar
no vuelve a tirar, cobrar ni repetir el ataque salvaje. La dificultad utilizada
es la última recibida del admin, también guardada para interrupciones de Nest.
Un intento antiguo ya pagado conserva su bola, mínimo y semilla, guarda una
tirada automática una vez y termina sin cobrar otra unidad.

Ver [LOCAL_ITEM_SYNC_PROTOCOL.md](../LOCAL_ITEM_SYNC_PROTOCOL.md) y la
compatibilidad anterior en [POKEBALL_PROTOCOL.md](../POKEBALL_PROTOCOL.md).

```bash
npm run test:capture
npm run test:capture:browser
npm run test:capture-throw
npm run test:capture-throw:browser
npm run test:music
```

Este ajuste2.18 sólo requiere desplegar React y recargar a2.18.0; no cambia
Nest/MySQL, variables ni guardados. Fuente y reproducción del audio en
[public/audio/README.md](public/audio/README.md).

## Poké Center

**Poké Center**, junto a Tienda en la barra admin, muestra a los jugadores
conectados sobre el interior original de FireRed. Selecciona un jugador,
marca uno o dos Pokémon y confirma. Revive debilitados, restaura HP y PP al
máximo y elimina estados, contadores y cambios temporales de estadísticas.
La atención es gratuita y se puede repetir de inmediato para el resto del equipo.
No modifica nivel, movimientos, progreso, objetos ni Pokedollars. El color de
cada jugador comparte las preferencias del Poké Mart y puede cambiarse siempre.

Sólo se atiende fuera de batalla y sin otras operaciones pendientes. El jugador
se bloquea brevemente mientras guarda el plan confirmado, antes del ACK a Nest.
Una recarga recupera la misma operación sin curar otra vez. **Cancelar
recuperación**, en el diálogo jugador o en la lista de pendientes del Center,
cierra una operación fallida; conserva cualquier recuperación que ya se guardó.
No se borran equipos ni reservas para liberar un bloqueo.

Desplegar **Nest primero y React después**, y recargar ambos frontends a2.7.0.
Los clientes antiguos deben actualizarse antes de recibir una atención. No hay
variables nuevas ni cambios MySQL; no ejecutar seed o reiniciar partidas.
El protocolo está en [POKE_CENTER_PROTOCOL.md](../POKE_CENTER_PROTOCOL.md) y la
fuente del fondo en [public/admin-center/README.md](public/admin-center/README.md).

```bash
npm run test:center:browser
```

## Poké Mart y Pokedollars

### Back office: `/back-office`

El administrador abre **Back office** desde su panel para cambiar el precio de
cualquiera de los once objetos. Son precios globales persistidos en Nest/Mongo,
actualizados por WebSocket y conservados al reiniciar. Se permiten enteros desde
**0 Pokedollars**; los objetos gratis siguen limitados a99 unidades por compra.
La Tienda y sus cotizaciones leen esos precios. Si cambia el catálogo con una
compra abierta, hay que actualizar la cotización antes de aceptar; las compras
ya confirmadas conservan su precio original.

La misma página lista automáticamente los jugadores conectados, su saldo y
disponibilidad. Ingresa una cantidad y elige **Agregar** o **Quitar**; el diálogo
muestra el saldo resultante antes de confirmar. No se permiten saldos negativos,
fracciones, jugadores desconectados o en batalla, ni otra operación pendiente.
El jugador recibe el saldo automáticamente; Pokémon, objetos y PP se conservan.
El ajuste usa bloqueo previo y guardado comprobado antes del ACK. Un fallo de
red o almacenamiento se recupera con el mismo recibo, sin sumar o restar otra vez.

Desde2.6.1, **Recuperar ajuste** también reconoce un saldo ya acreditado por un
frontend anterior, aunque se haya perdido su bloqueo local. Adopta el saldo
canónico sin volver a sumar y conserva el equipo, los objetos y los PP. Los
recibos terminados se recuerdan al recargar para que un mensaje atrasado no vuelva
a bloquear la partida.

Si un ajuste sigue pendiente, el jugador tiene **Abortar ajuste** en la pantalla
de bloqueo. El administrador lo tiene en **Back office → Ajustes pendientes de
guardar**, incluso si el jugador se desconectó. Confirmar cancela el ajuste y
restablece el saldo anterior mediante una compensación registrada, sin borrar
la partida. Si ya estaba confirmado, mantiene ese resultado y no lo revierte.
Una confirmación o cancelación repetida no mueve dinero otra vez.

El servidor exige que el frontend del jugador soporte este protocolo antes de
crear otro ajuste. Actualiza **Nest primero, React después**, y recarga el
frontend del administrador y del jugador para usar la versión2.6.1. Los ajustes
pendientes existentes se pueden recuperar o cancelar desde esa versión.

Para esta versión se despliegan **Nest primero y React después**, sin cambios
en MySQL ni variables nuevas. Nest añade `shop_catalog` y el historial opcional
de ajustes en `shop_wallets`; no ejecutar seed ni borrar partidas o reservas.

```bash
npm run test:back-office:browser
```

**Tienda** abre directamente el Poké Mart y muestra las cuentas de jugador
conectadas por WebSocket, su saldo y su disponibilidad. No hay que crear fichas
de jugadores ni configurar el grupo. El color se puede cambiar en cualquier
momento y se conserva como preferencia local del administrador.

1. Selecciona un jugador disponible y después un objeto del catálogo.
2. El diálogo limita la cantidad al saldo actual (máximo 99 por compra) y muestra
   precio unitario, total y saldo restante. Por ejemplo, 600 Pokedollars permiten
   comprar dos Great Balls de 300. Cancelar no descuenta fondos.
3. Aceptar solicita autorización a Nest. El servidor fija el precio, comprueba
   identidad, saldo, revisión y ausencia de batalla. El jugador guarda primero
   un bloqueo de compra; el cobro y las cantidades se registran juntos en Mongo.
4. El navegador del jugador guarda el nuevo saldo y los objetos antes de
   confirmar la entrega. Ambos paneles se actualizan automáticamente. Una
   operación pendiente muestra **Esperando guardado** y se recupera al reconectar
   el mismo navegador, sin volver a cobrar ni duplicar objetos.

Cada cuenta comienza con **500 Pokedollars** una sola vez al crear su cartera en
Mongo. Esta versión sustituye los saldos locales anteriores por ese saldo inicial;
conserva Pokémon y progreso. Recargar, cerrar sesión o importar una partida
conserva el saldo confirmado. La Bag muestra saldo y cantidades en modo
lectura; los jugadores no pueden editar sus Pokedollars desde la interfaz.

### Reiniciar partida desde el jugador

El menú de la cuenta incluye **Reiniciar juego**. La confirmación informa que se
eliminarán el equipo, el inicial, el oponente y las medallas. Desde 2.22.0 el
saldo queda en **500 Pokedollars** y la Bag con **6 Poké Balls normales**;
se eliminan los demás objetos. Exige conexión y
sincronización; no se permite durante una batalla ni una compra pendiente.

El dispositivo guarda primero la solicitud de reinicio. Nest valida la operación
del propio jugador y guarda saldo 500, `items:{'poke-ball':6}` y un recibo pendiente de
forma atómica. El navegador guarda entonces la nueva partida y confirma ese
recibo. La Tienda recibe automáticamente el saldo actualizado: abrir la Tienda
no inicia ni reinicia partidas. La cartera pertenece a la cuenta; el resto de
la partida continúa guardándose por navegador.

Si falla la red o el guardado, **Recuperar reinicio** continúa la misma solicitud
desde el navegador original. Los reintentos no vuelven a entregar dinero o bolas ni borran
un nuevo equipo. Las compras y reservas de batalla esperan su confirmación.
Un rechazo se resuelve con una cancelación persistida antes de retirar el bloqueo;
un evento antiguo o la ausencia de recibo no prueban que el reinicio se canceló.
El historial y los recibos anteriores se conservan. Cancelar el diálogo antes de
confirmar no cambia la partida ni el saldo.

La solicitud, el bloqueo y el recibo nuevos llevan `starterItemsVersion:1`;
las operaciones anteriores sin esa marca conservan su inventario original.
El servidor anuncia `resetStarterItemsVersion:1`. Si todavía no lo soporta,
el frontend avisa antes de guardar un bloqueo. No se regalan bolas al recargar,
iniciar sesión o abrir Tienda, ni se modifica una partida existente por actualizar.
Desplegar Nest antes de React y recargar a 2.22.0. Sin MySQL, variables nuevas ni
reinicios obligatorios. `npm run test:reset:browser` comprueba el flujo en Chrome.

No se permite comprar durante PvP, Trainer Battle ni un encuentro local activo.
Una compra en curso también bloquea temporalmente las acciones de la Party y
una nueva reserva de batalla. Una respuesta antigua no retira ese bloqueo. Si
falla el guardado local, la pantalla ofrece **Recuperar compra** y conserva el
recibo pendiente. Los objetos consumibles descuentan sus existencias al usarse;
Bicycle conserva su cantidad sin una acción de uso implementada.

### Max Revive y Rare Candy

Desde2.20.0, ambos se compran en Tienda y se regalan desde Back office, con
precio inicial de **300 Pokedollars** por unidad. Sus precios se pueden editar
en cualquier momento como los demás, incluido0. Agregarlos no reinicia precios
personalizados ni el inventario de las partidas.

**Acciones → Max Revive** sólo se habilita para un Pokémon debilitado y lo
revive con todos sus HP. Conserva sus PP, estados y progreso. En los encuentros
del jugador y en JcJ/Trainer del admin aparece en **Items**, con selector del
Pokémon debilitado; consume una unidad y la acción del turno. Requiere una acción
libre: primero se atienden reemplazos, recargas y continuaciones obligatorias.

**Acciones → Rare Candy** sube un nivel automáticamente, sólo fuera de combate.
Tiene máximo100 y no consume objeto al alcanzarlo. Conserva HP proporcional,
estados y PP; un debilitado sigue con0HP. Respeta los bloqueos de compras y
batallas reservadas. Los efectos del jugador se guardan al instante con su
consumo local y se sincronizan en segundo plano, sin esperar confirmación de red.

```bash
npm run test:new-items
npm run test:new-items:browser
```

Sprites de [PokeAPI/sprites](https://github.com/PokeAPI/sprites/tree/master/sprites/items),
servidos localmente en `public/admin-shop/`.

### Full Restore desde la Bag

En la Party, **Acciones → Full Restore** muestra las existencias y consume una
unidad para recuperar todo el HP, retirar estados/contadores negativos y dejar
los modificadores de combate a0. Desde 2.21.1 sólo se permite con HP mayor que 0:
**Full Restore no revive; para un Pokémon debilitado se usa Max Revive**.
Un intento inválido no gasta objeto ni turno. No cambia niveles, movimientos
ni PP. Sin existencias, sin la primera sincronización o con una compra, reinicio,
operación antigua o batalla administrada pendiente no se puede usar. Un objetivo que no necesita curación
no gasta el objeto.

En el combate individual aparece en el acordeón **Items**. En un encuentro
salvaje ocupa la acción del jugador y se resuelve junto con la acción rival en
la cola nativa. No permite atacar además ni cancelar el objeto ya confirmado.
En el encuentro local antiguo, bloquea la acción hasta **Finalizar turno**.

En PvP y Trainer Battle, el administrador sólo puede elegir Full Restore con
existencias del jugador de ese lado y un objetivo vivo. Nest también rechaza
nuevos comandos de Full Restore sobre objetivos con HP 0. Puede cancelar la elección antes de que se
resuelva; el consumo se confirma cuando el motor ejecuta la curación. Rendirse
antes de ejecutar un objeto pendiente tampoco lo gasta. El NPC no utiliza la
mochila de ningún jugador.

Nest conserva las existencias. Desde2.12.0 el uso individual guarda cura/acción,
descuento y cola juntos; no espera validación de red. Reconectar confirma el
consumo sin volver a ejecutar el turno. Las reservas de versiones anteriores
conservan **Recuperar Full Restore** hasta completar su operación. Para los combates
admin, un checkpoint pendiente se guarda antes del débito; la recuperación
completa ese mismo checkpoint y deduplica por batalla/comando. Se conserva el
motor y su azar en React. No se traslada la Party general al servidor.

### PP, Max Ether y Max Elixir

Cada movimiento aprendido conserva sus **PP restantes** al salir del combate,
recargar y entrar en otra batalla. `moves[].pp` es el máximo del catálogo y
`moves[].currentPp` es el recurso de ese Pokémon. Los movimientos nuevos y los
guardados antiguos sin PP restantes comienzan al máximo; si existe un encuentro
nativo guardado, se recuperan sus PP gastados antes de retirar ese encuentro.
Los PP0 se conservan. No hay PP Ups ni reinicio general de partidas.

Usar un movimiento descuenta PP según el motor Pokémon: una unidad por
lanzamiento normal, sin repetir el descuento en una continuación, recarga o
golpe de un ataque múltiple. Los ataques agotados no pueden seleccionarse;
si todos están agotados aparece **Struggle**, sin añadirlo al moveset.

- **Max Ether — precio inicial350 Pokedollars:** restaura todos los PP de un movimiento que
  se selecciona explícitamente.
- **Max Elixir — precio inicial700 Pokedollars:** restaura los PP de todos los movimientos
  del Pokémon seleccionado.

Ambos están en Poké Mart y en las acciones de la Party y del combate individual.
En PvP/Trainer los selecciona el administrador usando la Bag del lado humano.
Se puede elegir cualquier miembro propio, incluso debilitado, sin curarle HP.
Si no faltan PP, no se consume objeto ni turno. En batalla gastan la acción del
turno y respetan los reemplazos y continuaciones obligatorios. Mantienen los
mismos bloqueos, guardado comprobado y recuperación idempotente que Full Restore.
Full Restore continúa sin restaurar PP. El NPC conserva su elección automática
entre movimientos legales y no utiliza objetos de jugadores.

Desde2.4.1, los objetos de combate están en **Items**, un acordeón independiente
debajo de **Battle moves**, tanto para el jugador como en el panel admin.
Los usos nuevos se aplican localmente sin el diálogo de validación. El combate
y su música permanecen montados. El modal compacto anterior se conserva para
recuperar operaciones antiguas pendientes, con sus planes y recibos originales.

### TM: aprender movimientos fuera de combate

Las TM tienen un precio inicial de **500 Pokedollars**, editable en Back office, y se compran en Poké Mart con
el administrador. En el panel **Movimientos** del Pokémon, **Aprender con TM**
consume una unidad de la Bag al confirmar un movimiento compatible. Si ya
hay cuatro movimientos, **Sustituir con TM** reemplaza el elegido por una unidad.
El nuevo movimiento comienza con todos sus PP; los restantes conservan los suyos.

Las dos elecciones gratuitas del Pokémon inicial siguen siendo gratuitas y no
gastan TM. Sustituir después uno de esos movimientos sí cuesta una TM; no vuelve
a conceder elecciones gratis. Los movimientos ya aprendidos permanecen intactos.

Sin TM, sin la primera sincronización o con una batalla u operación pendiente, el canje
no está disponible. Las TM **sólo se usan fuera de combate** y no aparecen entre
los objetos de turno del jugador o administrador. Cancelar el selector no consume.
El inventario, movimiento y consumo pendiente se guardan juntos. La red se
sincroniza en segundo plano y un reintento no vuelve a aprender ni gastar.
Para habilitar este flujo, desplegar **Nest primero y React después**;
sin cambios en MySQL, variables ni reinicio de partidas.

La cartera es la autoridad para saldo y objetos comprados; el resto de la partida
sigue en el navegador. No hay sondeo periódico de saldos: se publican cambios por
Socket.IO. Se mantiene una sola réplica Nest. Protocolo: `../SHOP_PROTOCOL.md`.

Desplegar **Nest primero y React después**. No hay cambios en MySQL ni variables
nuevas; `/shop` usa el mismo origen WebSocket ya configurado. Nest crea
`shop_wallets` y sus índices. La actualización no borra batallas ni sus reservas.

```bash
npm run test:shop:wallet
npm run test:shop:ui
npm run test:pp
npm run test:tm
npm run test:shop:browser
```

Las pruebas de navegador usan Chrome y servicios locales aislados, sin bases
de datos reales ni despliegues en Railway.

## Batallas PvP con jugadores conectados

En **Panel batalla → Jugadores conectados · PvP**, el administrador selecciona
dos cuentas de jugador que estén conectadas. La conexión PvP se mantiene desde
las páginas de la aplicación; no hace falta dejar abierto `/mensajes-prueba`.
El administrador elige las acciones de ambos equipos; los jugadores observan.
La pestaña **Trainer Battle** enfrenta a un jugador con un NPC de Kanto.

### Trainer Battle: jugador contra NPC

1. Abre **Panel batalla → Trainer Battle** y selecciona al jugador conectado.
2. Elige categoría y Trainer. Hay ocho líderes de gimnasio, cuatro del Alto
   Mando y dos encuentros del rival con tres variantes cada uno: **18 presets**.
   En Rival selecciona el tipo del inicial original del **jugador**; se carga
   el equipo contrario correspondiente. La vista previa muestra niveles y movesets.
3. Pulsa **Solicitar equipo y preparar Trainer**. El lado A recibe la Party
   actual completa (1–6); el lado B recibe el preset, sano y con el multiplicador
   de HP del jugador. Se reserva únicamente la cuenta real del jugador.
4. Pulsa **Iniciar Trainer Battle**. El administrador maneja las acciones del
   jugador A. El NPC decide sus movimientos y reemplazos automáticamente en el
   navegador del administrador, respetando solicitudes legales, PP y recargas.
   Las decisiones usan el estado visible del combate, sin consultar la elección
   pendiente del jugador. El motor sigue funcionando en React.
5. Si falta el jugador original, el combate se pausa y conserva su reserva.
   Al terminar, **Salir y actualizar Party** publica HP/condiciones finales;
   la reserva se libera tras guardar y confirmar ese único resultado. El NPC
   no necesita cuenta, conexión ni ACK. Se conserva mochila/progreso restante.

Los presets reproducen el listado proporcionado por el usuario, incluidos los
movimientos del primer rival a nivel 5. El catálogo es local, no consulta
PokeAPI para preparar Trainers. El mapa disponible es Kanto; no se añaden
recompensas, experiencia o medallas automáticas en este flujo. La pestaña manual
anterior se sustituyó; sus datos locales antiguos no se borran.

El panel valida el checkpoint recibido antes de mostrar controles o procesar
acciones. Si está incompleto, muestra un aviso y permite **Actualizar conexión**;
los equipos conservan sus reservas. Para corregir el fallo de pantalla negra
causado por objetos vacíos eliminados al guardar, desplegar primero la corrección
de Nest (schema `minimize: false` y recuperación de documentos anteriores), luego
este frontend y recargar los navegadores originales. No requiere variables nuevas.

1. Cada jugador inicia sesión con su correo en su navegador/dispositivo. Su
   Party debe contener de 1 a 6 Pokémon, al menos uno con HP, con 1–4 movimientos
   válidos de Gen III por Pokémon y sin otro encuentro local activo.
2. El administrador selecciona **Jugador A / Jugador B** y pulsa **Solicitar ambos
   equipos**. Se guardan las reservas antes de enviar los snapshots. Se importa
   todo el equipo con HP, estados, niveles, movimientos y stats actuales; los
   dos usuarios pueden tener multiplicadores de HP distintos.
3. Cuando ambos equipos están recibidos y sus propietarios están conectados,
   pulsa **Iniciar batalla PvP**. El panel maneja movimientos, cambios, acciones
   obligatorias y **Rendirse**. La rendición requiere confirmación y solo se
   acepta cuando ese lado tiene una solicitud de acción propia disponible.
4. Tras declarar ganador, **Salir y actualizar Partys** publica el resultado.
   Cada navegador guarda HP y condiciones finales junto con un recibo de resultado;
   ambos confirman ese guardado y entonces se liberan los equipos. Los estados
   temporales y modificadores se limpian al finalizar. Pokedollars, medallas, especie,
   nivel y movimientos permanecen en sus respectivas partidas.

La mochila conserva cantidades de objetos comprados. Full Restore, Max Revive,
Max Ether y Max Elixir requieren existencias y consumen la acción de ese lado. Los PP restantes
se conservan al salir mediante `movesPp`; `moves[].pp` sigue siendo el máximo del catálogo.
No se añade XP, premios o intercambio de Pokémon en este flujo.

Durante la reserva se bloquean globalmente las acciones `party/*`: curación,
edición, captura, evolución, cambios de mochila, reinicio y resultados asíncronos
del juego local. El bloqueo y los recibos se guardan por cuenta; cerrar sesión,
recargar o desconectarse no los elimina. Un equipo distinto en otro dispositivo
se conserva y queda bloqueado con un aviso: debe recuperarse el navegador que
envió el equipo. No se sobreescribe una partida divergente.

Al detectar que falta un propietario, el panel pausa las acciones hasta que
vuelva. Si el admin recarga, recupera el checkpoint confirmado y el azar del
motor. Una pestaña admin diferente debe reclamar el control explícitamente;
los mensajes de un anfitrión anterior se rechazan. Solo se puede cancelar la
preparación: una batalla activa termina por resultado o rendición. Si un jugador
no vuelve para guardar su resultado, ambos equipos siguen reservados.

El navegador necesita HTTPS (localhost también funciona), Web Crypto y Web Locks
para las operaciones PvP. Tras el primer chequeo de reservas, una partida sin
batalla pendiente puede seguir usándose localmente si se pierde la conexión.
Una partida con reserva exige reconectar y completar el cierre.

### Desplegar esta etapa

Desplegar **Nest primero y React después**. Se reutilizan `JWT_SECRET`,
`AUTH_API_URL`, `FRONTEND_ORIGINS`, `MONGODB` y las URLs `VITE_*` ya configuradas.
No añadir `/pvp` a la variable: el cliente construye el namespace desde el origen.
Nest crea la colección `pvp_battles` y sus índices de reservas al arrancar. Los
checkpoints/resultados de combate se guardan en Mongo; el guardado general del
jugador continúa en su navegador. Usar una sola réplica Nest en esta etapa.

### Pruebas PvP

```bash
npm run test:pvp:engine
npm run test:pvp:party
npm run test:pvp:browser
npm run test:trainer:catalog
```

La prueba Chrome requiere compilar primero Nest. Usa Express con repositorio en
memoria, Nest aislado sin servidor Mongo y tres sesiones reales de navegador.
MongoPvpRepository ejecuta consultas y serialización Mongoose con una colección
simulada: prueba objetos vacíos y recuperación de documentos anteriores. Cubre
estado incompleto sin pantalla negra, importación 1/6, bloqueo, desconexión y
recargas, un turno, rendición, salida, guardado de ambos e idempotencia.
No modifica Railway ni bases reales.
La misma prueba Chrome también cubre Trainer Battle: variante del rival, preset
de Brock, turno automático, reserva de un usuario, pausa/recarga, rendición,
entrega offline y liberación tras su único ACK. `test:trainer:browser` ejecuta
esa prueba conjunta. Los tests de motor incluyen PP agotados/Struggle y recarga
nativa de Hyper Beam; el catálogo comprueba los 18 equipos completos.

## Cierre de sesión

`/logout` está disponible aunque falle la verificación del perfil. React captura
el token actual, solicita `POST /api/logout`, elimina la identidad local, vacía
el estado en memoria y desconecta el chat al salir de su pantalla. Conserva la
partida guardada por cuenta. MySQL revoca únicamente ese token; otros logins del
mismo usuario siguen funcionando. Los tokens nuevos llevan un `jti` distinto.

La solicitud tiene un límite de cinco segundos. Si el servidor no confirma el
cierre, la aplicación sale igualmente de la cuenta en este navegador y muestra
una advertencia; no afirma que el token remoto haya sido revocado. Una respuesta
401 indica que la sesión ya no era válida y permite completar el cierre local.
La inactividad conserva el límite de quince minutos y reconoce actividad táctil;
al volver del segundo plano comprueba el tiempo transcurrido.

Desplegar primero la actualización MySQL (tabla aditiva `revoked_tokens`) y luego
React. Nest ya consulta la identidad vigente: rechaza la sesión cerrada al
reconectar o en la siguiente operación/comprobación, sin una migración del chat.

La prueba Chrome de usuarios incluye logout desde la interfaz, revocación
comprobada por HTTP/Nest, independencia de otro login de la misma cuenta,
conservación de la partida y salida con fallo de perfil o red. Se usan cuentas
y servidores locales de prueba, sin modificar los servicios desplegados.

## Mensajería: `/mensajes-prueba`

Página protegida para cualquier cuenta registrada. Permite elegir otro usuario
del directorio y enviar mensajes privados; **Actualizar contactos** incorpora
cuentas creadas o editadas durante la sesión. Se accede mediante **Mensajes** del
jugador o **Mensajes de prueba** del administrador.

| Variable de compilación | Servicio |
| --- | --- |
| `VITE_BASE_MIDDLEWARE` | URL base de `mysql-restapi`, que emite el `bearer_token`. |
| `VITE_BASE_SERVICES` | URL base HTTP de `nest-mongo-pokedex`. |
| `VITE_WEBSOCKET_URL` | Opcional: origen HTTP/HTTPS de Nest para Socket.IO. Si falta, se usa el origen de `VITE_BASE_SERVICES`. |

Usar la URL de Nest sin `/api/v2` para `VITE_WEBSOCKET_URL`; la página añade el
namespace `/mensajes-prueba`. El token se envía en la autenticación Socket.IO y
Nest verifica su firma y consulta la identidad vigente en MySQL. **No configurar `JWT_SECRET` en React**: debe existir solo
en MySQL y Nest con el mismo valor privado.

La configuración actual de `VITE_BASE_SERVICES` puede reutilizarse. En Railway,
las variables `VITE_*` se aplican al compilar: reconstruir el frontend si cambian.
Hay un ejemplo local sin secretos en `.env.example`.

Para comprobar el intercambio, abrir las dos cuentas en perfiles o dispositivos
distintos, o una en una ventana privada. Dos pestañas normales comparten el login
por `localStorage`. Ambos usuarios deben mantener abierta la página de mensajes.

La página muestra conexión, presencia, mensajes y confirmación de envío. Conserva
hasta 200 mensajes en memoria y permite reintentar si falta confirmación. No hay
historial persistente ni entrega posterior al destinatario desconectado.

Para desplegar esta versión: primero MySQL (CRUD y migración de roles), después
Nest con `AUTH_API_URL` apuntando al origen público de MySQL, y finalmente este
frontend. Se conservan las URLs anteriores; no intercambiar los dos servicios.
Las instrucciones de configuración están en los README de ambos servidores.

Para comprobar automáticamente usuarios y mensajes con sesiones aisladas:

1. Instalar dependencias y ejecutar `npm run build` en `nest-mongo-pokedex`.
2. Ejecutar `npm run test:users:browser` en este frontend (`test:messages:browser`
   se conserva como alias compatible).

La herramienta levanta la API Express con usuarios en memoria, Nest sin MongoDB
y Vite con URLs locales. Abre Chrome headless con un perfil temporal y usa el
login real de la interfaz con credenciales de prueba. No conecta a Railway ni
a bases de datos reales.
Requiere Chrome instalado; si no está en la ruta habitual de Windows, indicar el
ejecutable mediante `CHROME_PATH`. Cierra los procesos temporales al terminar.

`npm run test:accounts` comprueba el guardado por cuenta y la importación anterior
con almacenamiento simulado, incluyendo errores de escritura y datos corruptos;
no abre el navegador ni realiza peticiones de red.

La etapa de saneamiento retira módulos de seguros, APIs y componentes sin
consumidores, dependencias sobrantes y configuración Next/ES5. La aplicación
usa el proveedor de tema local y conserva los recursos y herramientas del juego.
