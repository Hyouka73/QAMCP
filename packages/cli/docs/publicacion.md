# Publicar @hyouka73/qap-cli

Es el único paquete que se publica: su `dist` ya incluye los `@qap/*` que usa, y `@qap/mcp` es privado. Una versión nueva se publica primero con la etiqueta `next` y, una vez comprobada, pasa a `latest`.

1. Desde `main`, sin cambios pendientes:

   ```bash
   pnpm install --frozen-lockfile
   pnpm release:check
   ```

   `release:check` compila antes de comprobar nada y falla si el paquete lleva algún archivo que no esté previsto (`scripts/release-package.mjs`).

2. Publica con pnpm. Con `npm publish`, el manifiesto conservaría las referencias `workspace:`.

   ```bash
   pnpm --filter @hyouka73/qap-cli publish --tag next
   ```

3. Comprueba la versión publicada en una carpeta vacía:

   ```bash
   npm install @hyouka73/qap-cli@next
   npx qap --version
   ```

4. Pásala a `latest`:

   ```bash
   npm dist-tag add @hyouka73/qap-cli@<versión> latest
   ```

`qap mcp register` escribe la versión exacta del CLI que lo ejecuta, así que también sirve con una versión que solo esté en `next`. Con una versión sin publicar, el cliente no podría descargarla: desde este repositorio usa `qap mcp register --local`.
