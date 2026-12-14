# Chivato DAS

Avisos de escritorio y sonoros sobre el wallboard 936 de Diabolocom: % de abandono, llamadas en espera, ningún RE activo y tablero cerrado.

## Instalar (en cada perfil de Chrome)

1. Instalar **Tampermonkey** desde la Chrome Web Store.
2. `chrome://extensions` → Tampermonkey → **Detalles** → activar **«Permitir scripts de usuario»**.
3. Abrir este enlace y pulsar **Instalar**:
   https://raw.githubusercontent.com/vjrm1/Chivato-DAS/main/chivato_DAS.user.js
4. Chrome → Configuración → **Al iniciar** → «Abrir una página o un conjunto de páginas específico» → añadir
   `https://fr6.engage.diabolocom.com/app/wallboards/view/936`
5. Abrir el 936, hacer clic en **«Clic para activar sonido»** y pulsar **«Probar sonido»**.

## Cambiar umbrales, horario o festivos

1. Editar `chivato_DAS.user.js` aquí en GitHub (icono del lápiz), bloque `CONFIGURACIÓN`.
2. Subir el número de versión en **dos sitios**: `@version` (cabecera) y `VERSION` (dentro del código).
3. Guardar («Commit changes»).

Los equipos lo reciben en la siguiente comprobación de actualizaciones de Tampermonkey. Para forzarlo en un equipo: Tampermonkey → Panel → seleccionar el script → «Buscar actualizaciones».

## Requisito

El widget «Agentes parados» del wallboard 936 debe mostrar **solo a los REs**: cualquier persona que aparezca en él cuenta como RE.
