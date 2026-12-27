# Publicar @hyouka73/qap-cli

Es el único paquete que se publica: su `dist` ya incluye los `@qap/*` que usa, y `@qap/mcp` es privado. Una versión nueva se publica primero con la etiqueta `next` y, una vez comprobada, pasa a `latest`.

1. Desde `main`, sin cambios pendientes:

   ```bash
   pnpm install --frozen-lockfile
   pnpm build
   pnpm release:check
   ```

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

**Mientras la 3.0.0 esté solo en `next`,** `qap mcp register` no sirve tal cual: escribe `npx -y @hyouka73/qap-cli mcp --project <carpeta>`, que descarga `latest`, y la 2.1.2 no conoce `--project`. Para probarla, cambia en la configuración del cliente `@hyouka73/qap-cli` por `@hyouka73/qap-cli@next`, y deshazlo cuando pase a `latest`.
